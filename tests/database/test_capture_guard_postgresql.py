"""Real PostgreSQL HTTP contract: missing calls, attachments, scope and privacy."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, select, update

from ac_platform.conversation_intelligence.guest_models import ConversationGuestSubmission
from ac_platform.conversation_intelligence.models import (
    ConversationProcessingPlan,
    ConversationRecording,
    ConversationReportDraft,
    ConversationRun,
)
from ac_platform.lead_desk.models import LeadDeskSettings, LeadEvent
from ac_platform.lead_desk.store import PHONES_KEY, TIMED_CALL
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import _upload_for_read_test
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def test_capture_guard_scope_missing_attachment_and_privacy(postgres_harness: Any, tmp_path: Path):
    async def exercise():
        async with world(postgres_harness, tmp_path) as here:
            lead = UUID(await here.add("Alex Example", "+12025550123"))
            now = datetime.now(UTC)
            old, waiting, other, attachment, simulated = [uuid4() for _ in range(5)]
            async with here.setup.sessions() as db, db.begin():
                for eid, actor, data, at in [
                    (
                        old,
                        here.seller.person_id,
                        {"via": "phone", "duration_seconds": 45},
                        now - timedelta(minutes=31),
                    ),
                    (waiting, here.seller.person_id, {"via": "phone", "duration_seconds": 20}, now),
                    (other, here.setup.state.person_id, {"via": "phone"}, now),
                    (
                        attachment,
                        here.seller.person_id,
                        {"recording": True, "for_call": str(old), "submission_id": str(uuid4())},
                        now,
                    ),
                    (simulated, here.seller.person_id, {"simulated": True}, now),
                ]:
                    db.add(
                        LeadEvent(
                            id=eid,
                            tenant_id=here.tenant_id,
                            lead_id=lead,
                            kind="call",
                            actor_person_id=actor,
                            command_id=uuid4(),
                            data=data,
                            created_at=at,
                        )
                    )
            here.as_seller()
            result = await here.client.get(f"{BASE}/capture-guard")
            assert result.status_code == 200, result.text
            calls = {row["event_id"]: row for row in result.json()["calls"]}
            assert set(calls) == {str(old), str(waiting)}
            assert (
                calls[str(old)]["state"] == "missing"
            )  # A claimed attachment isn't a server receipt.
            assert calls[str(waiting)]["state"] == "waiting"
            # Rates are India days: near midnight the two calls fall on two of them.
            rates = result.json()["rates"]
            assert sum(rate["calls"] for rate in rates) == 2
            assert sum(rate["received"] for rate in rates) == 0
            hidden = await here.client.get(f"{BASE}/capture-guard?event_id={other}")
            assert hidden.json()["calls"] == []
            assert (await here.client.get(f"{BASE}/capture-guard?days=32")).status_code == 422
            here.as_admin()
            assert len((await here.client.get(f"{BASE}/capture-guard")).json()["calls"]) == 3
            # A real synthetic source upload, linked twice, counts as one received call.
            _, submission = await _upload_for_read_test(here.setup, here.client)
            for _ in range(2):
                attached = await here.client.post(
                    f"{BASE}/leads/{lead}/recordings",
                    json={
                        "command_id": str(uuid4()),
                        "submission_id": str(submission),
                        "call_event_id": str(old),
                    },
                    headers=WRITE,
                )
                assert attached.status_code == 200, attached.text
            captured = (await here.client.get(f"{BASE}/capture-guard?event_id={old}")).json()
            assert captured["calls"][0]["state"] in {"uploaded", "analysing"}
            assert captured["rates"][0]["calls"] == captured["rates"][0]["received"] == 1
            async with here.setup.sessions() as db, db.begin():
                recording_id = await db.scalar(
                    select(ConversationGuestSubmission.recording_id).where(
                        ConversationGuestSubmission.tenant_id == here.tenant_id,
                        ConversationGuestSubmission.submission_id == submission,
                    )
                )
                await db.execute(
                    update(ConversationRun)
                    .where(ConversationRun.recording_id == recording_id)
                    .values(state="failed")
                )
            failed = (await here.client.get(f"{BASE}/capture-guard?event_id={old}")).json()[
                "calls"
            ][0]
            assert failed["state"] == "uploaded"  # Failure never claims a report.
            assert failed["attention"] is True
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(ConversationRun)
                    .where(ConversationRun.recording_id == recording_id)
                    .values(state="running")
                )
            assert (await here.client.get(f"{BASE}/capture-guard?event_id={old}")).json()["calls"][
                0
            ]["state"] == "analysing"
            # The short-call rule held the plan: done with its transcript, no report, not stuck.
            # Relational fixture only, like the report below: no provider request or scoring.
            async with here.setup.sessions() as db, db.begin():
                held_recording = await db.get(ConversationRecording, recording_id)
                assert held_recording is not None
                db.add(
                    ConversationProcessingPlan(
                        id=uuid4(),
                        tenant_id=here.tenant_id,
                        person_id=held_recording.person_id,
                        recording_id=recording_id,
                        session_id=here.setup.state.session_id,
                        generation=held_recording.generation,
                        plan_sha256="a" * 64,
                        state="held",
                        progress={"failure_code": "ai_no_conversation"},
                        next_check_at=now,
                        created_at=now,
                        expires_at=now + timedelta(hours=1),
                    )
                )
                await db.execute(
                    update(ConversationRun)
                    .where(ConversationRun.recording_id == recording_id)
                    .values(state="completed")
                )
            short = (await here.client.get(f"{BASE}/capture-guard?event_id={old}")).json()
            assert short["calls"][0]["state"] == "short_call"
            assert short["calls"][0]["attention"] is False
            assert (short["rates"][0]["received"], short["rates"][0]["analysed"]) == (1, 0)
            # Relational fixture only: no provider request, scoring or certified report evidence.
            report_id = uuid4()
            async with here.setup.sessions() as db, db.begin():
                run_row = await db.scalar(
                    select(ConversationRun).where(ConversationRun.recording_id == recording_id)
                )
                recording_row = await db.get(ConversationRecording, recording_id)
                assert run_row is not None and recording_row is not None
                run_row.state = "completed"
                db.add(
                    ConversationReportDraft(
                        id=report_id,
                        tenant_id=here.tenant_id,
                        person_id=run_row.person_id,
                        recording_id=recording_id,
                        run_id=run_row.id,
                        source_revision=1,
                        source_sha256=recording_row.source_sha256,
                        report_sha256="c" * 64,
                        transcript_sha256="d" * 64,
                        profile_sha256="e" * 64,
                        evidence_receipt_sha256="f" * 64,
                        payload={},
                        transcript={},
                        evidence_receipt={"fixture": "capture-state-only"},
                        created_at=now,
                    )
                )
            ready = (await here.client.get(f"{BASE}/capture-guard?event_id={old}")).json()
            assert ready["calls"][0]["state"] == "report_ready"
            assert ready["rates"][0]["analysed"] == 1
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(ConversationReportDraft)
                    .where(ConversationReportDraft.id == report_id)
                    .values(erased_at=now, payload=None, transcript=None, evidence_receipt=None)
                )
            assert (await here.client.get(f"{BASE}/capture-guard?event_id={old}")).json()["rates"][
                0
            ]["analysed"] == 0
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(ConversationRecording)
                    .where(ConversationRecording.id == recording_id)
                    .values(state="deleted", deleted_at=datetime.now(UTC))
                )
            erased = (await here.client.get(f"{BASE}/capture-guard?event_id={old}")).json()
            assert erased["calls"][0]["state"] == "missing"
            assert erased["rates"][0]["received"] == 0
            here.as_seller()
            private = await here.client.post(
                f"{BASE}/calls/{old}/private",
                json={"command_id": str(uuid4()), "private": True},
                headers=WRITE,
            )
            assert private.status_code == 200, private.text
            here.as_admin()
            assert str(old) not in {
                c["event_id"]
                for c in (await here.client.get(f"{BASE}/capture-guard")).json()["calls"]
            }
            here.client.cookies.clear()
            assert (await here.client.get(f"{BASE}/capture-guard")).status_code in {401, 403}

    run(exercise())


def test_capture_guard_leaves_out_a_dial_never_placed(postgres_harness: Any, tmp_path: Path):
    """Phone personas ph2-31 (v1.22, 1 Nov 2026): a dial backed out of, which the phone's call
    log never showed, read "No recording after 30 minutes" with Fix recording. It was never
    placed (store.dial_placed), so it never waits for a recording."""

    async def exercise():
        async with world(postgres_harness, tmp_path) as here:
            lead = UUID(await here.add("Alex Example", "+12025550123"))
            other = UUID(await here.add("Sam Example", "+12025550124"))
            now = datetime.now(UTC)
            unplaced, timed, talked, later = [uuid4() for _ in range(4)]
            dial = {"duration_seconds": 12, "simulated": False, "estimated": True}
            async with here.setup.sessions() as db, db.begin():
                for eid, on, data, kind, at in [
                    (unplaced, lead, dial, "call", now - timedelta(hours=3)),
                    (timed, lead, dial, "call", now - timedelta(hours=2)),
                    # The phone's call log matched this dial later, with its own seconds.
                    (
                        uuid4(),
                        lead,
                        {TIMED_CALL: str(timed), "duration_seconds": 30},
                        "edited",
                        now - timedelta(hours=1),
                    ),
                    (talked, other, dial, "call", now - timedelta(hours=2)),
                    # Its seller said "We talked" right after.
                    (
                        uuid4(),
                        other,
                        {"connected": True},
                        "result",
                        now - timedelta(hours=2) + timedelta(minutes=1),
                    ),
                    # Dialled after the phone's last look: it counts, as before.
                    (later, other, dial, "call", now - timedelta(minutes=40)),
                ]:
                    db.add(
                        LeadEvent(
                            id=eid,
                            tenant_id=here.tenant_id,
                            lead_id=on,
                            kind=kind,
                            actor_person_id=here.seller.person_id,
                            command_id=uuid4(),
                            data=data,
                            created_at=at,
                        )
                    )
                phones = {
                    str(here.seller.person_id): {
                        "device_id": str(uuid4()),
                        "synced_at": (now - timedelta(minutes=41)).isoformat(),
                    }
                }
                settings = await db.get(LeadDeskSettings, here.tenant_id)
                if settings is None:
                    db.add(
                        LeadDeskSettings(
                            tenant_id=here.tenant_id,
                            revision=1,
                            config={PHONES_KEY: phones},
                            updated_by_person_id=None,
                            updated_at=now,
                        )
                    )
                else:
                    settings.config = {**settings.config, PHONES_KEY: phones}
            here.as_seller()
            guard = (await here.client.get(f"{BASE}/capture-guard")).json()
            states = {row["event_id"]: row["state"] for row in guard["calls"]}
            assert states == {str(timed): "missing", str(talked): "missing", str(later): "missing"}
            assert sum(rate["calls"] for rate in guard["rates"]) == 3
            alone = await here.client.get(f"{BASE}/capture-guard?event_id={unplaced}")
            assert alone.json()["calls"] == []

    run(exercise())


def test_capture_guard_projects_measured_outcome_without_changing_rates(
    postgres_harness: Any, tmp_path: Path
):
    async def exercise():
        async with world(postgres_harness, tmp_path) as here:
            lead = UUID(await here.add("Taylor Example", "+12025550124"))
            unknown, missed, connected = [uuid4() for _ in range(3)]
            now = datetime.now(UTC)
            async with here.setup.sessions() as db, db.begin():
                for eid, data in [
                    (unknown, {"via": "phone", "confirmation": "not_confirmed"}),
                    (missed, {"via": "phone", "confirmation": "not_confirmed"}),
                    (
                        connected,
                        {
                            "via": "phone",
                            "confirmation": "call_log",
                            "connected": True,
                            "duration_seconds": 45,
                        },
                    ),
                ]:
                    db.add(
                        LeadEvent(
                            id=eid,
                            tenant_id=here.tenant_id,
                            lead_id=lead,
                            kind="call",
                            actor_person_id=here.seller.person_id,
                            command_id=uuid4(),
                            data=data,
                            created_at=now - timedelta(minutes=10),
                        )
                    )
                # Late immutable evidence, rather than a rewrite of the original intent.
                db.add(
                    LeadEvent(
                        id=uuid4(),
                        tenant_id=here.tenant_id,
                        lead_id=lead,
                        kind="edited",
                        actor_person_id=here.seller.person_id,
                        command_id=uuid4(),
                        created_at=now,
                        data={
                            "phone_evidence_for": str(missed),
                            "confirmation": "call_log",
                            "connected": False,
                            "duration_seconds": 0,
                        },
                    )
                )
            here.as_seller()
            result = await here.client.get(f"{BASE}/capture-guard")
            assert result.status_code == 200
            rows = {row["event_id"]: row for row in result.json()["calls"]}
            assert rows[str(unknown)]["recording_expected"] is None
            assert rows[str(missed)]["recording_expected"] is False
            assert rows[str(connected)]["recording_expected"] is True
            assert sum(row["calls"] for row in result.json()["rates"]) == 3
            assert sum(row["received"] for row in result.json()["rates"]) == 0

    run(exercise())
