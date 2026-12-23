"""B07 and G2 (Dipak's calls, 10 Dec 2026) on PostgreSQL.

B07: a call that reached the carrier's voicemail lasts a few seconds and read Connected.
When the AI holds its recording as no conversation, the call gets one machine marker: Home
counts it not connected, the lead's history says so, the call's own event and the lead's
revision stay as they were, and a second run adds nothing.

G2: a recording the server refuses leaves a trail: a log line with its reason (never the
number) and a marker on the one lead its number names, or that holds the seller's call at
that time when nobody owns it yet, so missing recordings and capture health say "found, not
attached". Fictional leads and numbers only.
"""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, func, select, update
from structlog.testing import capture_logs

from ac_platform.audit.models import AuditEvent
from ac_platform.call_ai.capture_setup_http import install_capture_setup_http
from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.call_evidence import (
    OUTCOME,
    OUTCOME_ACTION,
    held_no_conversation,
    mark_no_conversation,
)
from ac_platform.lead_desk.capture_refusals import REFUSED
from ac_platform.lead_desk.models import Lead, LeadEvent
from ac_platform.lead_desk.store import LeadDesk, Viewer
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, world

CAPTURE = "/v1/sales-xray/call-ai/capture-setup"


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def _numbers(here: Any) -> Any:
    async with here.setup.sessions() as db:
        desk = LeadDesk(
            db,
            Viewer(
                person_id=here.seller.person_id, tenant_id=here.tenant_id, role="member", name=""
            ),
        )
        now = datetime.now(UTC)
        return await desk._numbers(now - timedelta(hours=1), now + timedelta(minutes=1))


async def _recorded_call(here: Any, lead: str, number: str, seconds: int) -> tuple[str, str]:
    """The phone's dialler recording, logged and attached to its call: (call, submission)."""
    logged = await here.client.post(
        f"{BASE}/recording-call",
        json={
            "command_id": str(uuid4()),
            "number": number,
            "started_at": (datetime.now(UTC) - timedelta(milliseconds=1)).isoformat(),
            "duration_seconds": seconds,
        },
        headers=WRITE,
    )
    assert logged.status_code == 200, logged.text
    call = logged.json()["event_id"]
    submission = str(uuid4())
    attached = await here.client.post(
        f"{BASE}/leads/{lead}/recordings",
        json={"command_id": str(uuid4()), "submission_id": submission, "call_event_id": call},
        headers=WRITE,
    )
    assert attached.status_code == 200, attached.text
    return call, submission


def test_a_voicemail_call_reads_not_connected_once(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Voicemail", "+12025550141")
            talked = await here.add("Fictional Talker", "+12025550142")
            voicemail, submission = await _recorded_call(here, lead, "+12025550141", 9)
            _, long_submission = await _recorded_call(here, talked, "+12025550142", 300)
            before = await _numbers(here)
            assert (before.calls, before.connected) == (2, 2)
            revision = (await here.stored(lead)).revision
            recording = uuid4()
            async with here.setup.sessions() as db, db.begin():
                marked = await mark_no_conversation(
                    db,
                    tenant_id=here.tenant_id,
                    recording_id=recording,
                    submission_ids=[UUID(submission), UUID(long_submission)],
                    now=datetime.now(UTC),
                    max_seconds=60,
                )
            # Only the short call: the phone measured five minutes on the other.
            assert marked == [UUID(voicemail)]
            async with here.setup.sessions() as db, db.begin():
                again = await mark_no_conversation(
                    db,
                    tenant_id=here.tenant_id,
                    recording_id=recording,
                    submission_ids=[UUID(submission)],
                    now=datetime.now(UTC),
                    max_seconds=60,
                )
            assert again == []
            after = await _numbers(here)
            assert (after.calls, after.connected, after.not_connected) == (2, 1, 1)
            assert after.unknown == 0
            # The after-call sheet's revision is untouched; the call's own event too.
            assert (await here.stored(lead)).revision == revision
            async with here.setup.sessions() as db:
                stored = await db.get(LeadEvent, UUID(voicemail))
                assert stored is not None and stored.data["connected"] is True
                markers = (
                    await db.scalars(
                        select(LeadEvent).where(LeadEvent.data[OUTCOME].as_string() == voicemail)
                    )
                ).all()
                assert len(markers) == 1 and markers[0].actor_person_id is None
                assert markers[0].data["reason"] == "voicemail"
                audits = await db.scalar(
                    select(func.count()).where(
                        AuditEvent.tenant_id == here.tenant_id,
                        AuditEvent.action == OUTCOME_ACTION,
                    )
                )
                assert audits == 1
            detail = await here.detail(lead)
            call = next(e for e in detail["events"] if e.get("event_id") == voicemail)
            assert call["connected"] is False and call["outcome"] == "not_connected"
            assert not any(
                e["kind"] == "edited" and e.get("changed") == ["call_outcome"]
                for e in detail["events"]
            )
            # The after-call sheet still saves on the revision it opened with.
            saved = await here.client.post(
                f"{BASE}/leads/{lead}/dispose",
                json={
                    "command_id": str(uuid4()),
                    "expected_revision": revision,
                    "connected": False,
                    "reason": "did_not_pick",
                    "follow_up_at": (datetime.now(UTC) + timedelta(hours=1)).isoformat(),
                },
                headers=WRITE,
            )
            assert saved.status_code == 200, saved.text

    run(exercise())


def test_the_hold_marks_only_a_voicemail_length_call(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            recording = uuid4()
            long_silence = {"duration_ms": 240_000, "segments": []}
            greeting = {
                "duration_ms": 12_000,
                "segments": [{"speaker_id": "A", "start_ms": 0, "end_ms": 9_000}],
            }
            async with here.setup.sessions() as db, db.begin():
                for transcript in (long_silence, greeting):
                    # No submission names this recording: nothing to mark, nothing fails.
                    assert (
                        await held_no_conversation(
                            db,
                            tenant_id=here.tenant_id,
                            recording_id=recording,
                            transcript=transcript,
                            now=datetime.now(UTC),
                        )
                        == []
                    )

    run(exercise())


def test_a_refused_recording_leaves_a_trail(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Early Caller", "+12025550151")
            # The lead came in an hour ago; the seller called it ten minutes ago.
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(lead))
                    .values(created_at=datetime.now(UTC) - timedelta(hours=1))
                )
            start = datetime.now(UTC) - timedelta(minutes=10)
            logged = await here.client.post(
                f"{BASE}/phone-log",
                json={
                    "device_id": str(uuid4()),
                    "calls": [
                        {
                            "log_id": "fictional-early-1",
                            "number": "+12025550151",
                            "started_at": start.isoformat(),
                            "duration_seconds": 30,
                            "direction": "outgoing",
                        }
                    ],
                },
                headers=WRITE,
            )
            assert logged.status_code == 200, logged.text
            stored = await here.stored(lead)
            revision, created = stored.revision, stored.created_at
            # The phone's recording arrives while the server reads the lead as newer than the
            # call: refused with its own words ("before_lead").
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(lead))
                    .values(created_at=datetime.now(UTC) + timedelta(minutes=5))
                )
            command = {
                "command_id": str(uuid4()),
                "number": "+12025550151",
                "started_at": (start + timedelta(seconds=5)).isoformat(),
                "duration_seconds": 30,
            }
            with capture_logs() as logs:
                for _ in range(2):
                    refused = await here.client.post(
                        f"{BASE}/recording-call", json=command, headers=WRITE
                    )
                    assert refused.status_code == 409, refused.text
                    assert refused.json()["detail"] == (
                        "This call was made before this lead was added."
                    )
                unknown = await here.client.post(
                    f"{BASE}/recording-call",
                    json=command | {"command_id": str(uuid4()), "number": "+12025550159"},
                    headers=WRITE,
                )
                assert unknown.status_code == 409
                assert unknown.json()["detail"] == (
                    "This number must match exactly one of your leads."
                )
            lines = [line for line in logs if line["event"] == "recording_call_refused"]
            assert [line["reason"] for line in lines] == [
                "before_lead",
                "before_lead",
                "lead_not_unique",
            ]
            assert [line["lead_id"] for line in lines] == [lead, lead, None]
            assert [line["trail"] for line in lines] == [True, False, False]
            assert all(line["seconds"] == 30 and line["status"] == 409 for line in lines)
            assert not any("2025550" in str(value) for line in lines for value in line.values())
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead).where(Lead.id == UUID(lead)).values(created_at=created)
                )
            # One marker on the lead (the retry added none); the lead itself is unchanged.
            async with here.setup.sessions() as db:
                markers = (
                    await db.scalars(
                        select(LeadEvent).where(
                            LeadEvent.lead_id == UUID(lead),
                            LeadEvent.data[REFUSED].as_string().is_not(None),
                        )
                    )
                ).all()
            assert len(markers) == 1 and str(markers[0].lead_id) == lead
            assert markers[0].data["reason"] == "before_lead"
            assert "number" not in markers[0].data
            assert (await here.stored(lead)).revision == revision
            detail = await here.detail(lead)
            assert not any(e.get("changed") == ["capture_refused"] for e in detail["events"])
            # Missing recordings, capture health and the team say "found, not attached".
            settings = here.setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
            install_capture_setup_http(
                here.setup.app,
                RouteContext(settings, here.setup.require_actor, here.setup.sessions),
            )
            missing = await here.client.get(f"{CAPTURE}/missing")
            assert missing.status_code == 200, missing.text
            body = missing.json()
            assert body["calls"] == 1 and body["refused"] == 1
            assert [item["refused"] for item in body["items"]] == [True]
            coverage = await here.client.get(f"{CAPTURE}/coverage")
            assert coverage.status_code == 200, coverage.text
            assert coverage.json()["notes"]["refused_recordings"] == 1
            here.as_admin()
            team = await here.client.get(f"{CAPTURE}/team")
            assert team.status_code == 200, team.text
            assert team.json()["refused_today"] == 1
            seller = next(
                person
                for person in team.json()["people"]
                if person["person_id"] == str(here.seller.person_id)
            )
            assert seller["refused_today"] == 1 and seller["missing_today"] == 1

    run(exercise())


def test_a_refused_recording_marks_the_lead_that_holds_the_call(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """A lead the seller added that nobody owns yet: the phone logs the call on it, the
    recording is refused, and the mark stands on the lead that holds that call."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Unowned", "+12025550161")
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(lead))
                    .values(
                        owner_person_id=None,
                        assigned_at=None,
                        created_by_person_id=here.seller.person_id,
                        created_at=datetime.now(UTC) - timedelta(hours=2),
                    )
                )
            start = datetime.now(UTC) - timedelta(minutes=10)
            logged = await here.client.post(
                f"{BASE}/phone-log",
                json={
                    "device_id": str(uuid4()),
                    "calls": [
                        {
                            "log_id": "fictional-unowned-1",
                            "number": "+12025550161",
                            "started_at": start.isoformat(),
                            "duration_seconds": 30,
                            "direction": "outgoing",
                        }
                    ],
                },
                headers=WRITE,
            )
            assert logged.status_code == 200, logged.text
            assert (await here.stored(lead)).owner_person_id is None

            async def refuse(at: datetime) -> list[dict[str, Any]]:
                with capture_logs() as logs:
                    refused = await here.client.post(
                        f"{BASE}/recording-call",
                        json={
                            "command_id": str(uuid4()),
                            "number": "+12025550161",
                            "started_at": at.isoformat(),
                            "duration_seconds": 30,
                        },
                        headers=WRITE,
                    )
                assert refused.status_code == 409, refused.text
                assert refused.json()["detail"] == (
                    "This number must match exactly one of your leads."
                )
                return [dict(line) for line in logs if line["event"] == "recording_call_refused"]

            # No call of theirs at that time: no lead is named.
            [other] = await refuse(start - timedelta(hours=1))
            assert (other["lead_id"], other["trail"]) == (None, False)
            [line] = await refuse(start + timedelta(seconds=5))
            assert (line["reason"], line["lead_id"], line["trail"]) == (
                "lead_not_unique",
                lead,
                True,
            )
            settings = here.setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
            install_capture_setup_http(
                here.setup.app,
                RouteContext(settings, here.setup.require_actor, here.setup.sessions),
            )
            missing = await here.client.get(f"{CAPTURE}/missing")
            assert missing.status_code == 200, missing.text
            assert missing.json()["refused"] == 1
            assert [item["refused"] for item in missing.json()["items"]] == [True]

    run(exercise())
