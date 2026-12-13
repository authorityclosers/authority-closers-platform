"""A lead holds one recording per call, as many calls as it had (Dipak, 11 Dec 2026).

Rajesh's first call dropped after a minute and the phone captured it. The 30-minute call came
from his other number, so it never reached the lead by itself; Dipak uploaded it by hand and
found no way to add it to Rajesh. Now the seller picks the lead and adds it: a call of its own
with its own recording, whatever number it came from. One recording is still one call
(recording_guard): the same audio again is refused, the same upload again changes nothing. A
seller adds only their own uploads; a manager adds anyone's.
"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
from sqlalchemy import select, update

from ac_platform.conversation_intelligence.acquisition_models import (
    ConversationAcquisitionUsage,
)
from ac_platform.lead_desk import recording_guard
from ac_platform.lead_desk.models import Lead, LeadEvent
from ac_platform.tenancy.models import Membership
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_lead_desk_recording_guard_postgresql import (
    BASE,
    WRITE,
    _digest,
    _organisation,
    _upload,
)
from tests.database.test_lead_desk_recording_guard_postgresql import (
    postgres_harness as postgres_harness,
)


def _recordings(detail: dict[str, Any]) -> list[dict[str, Any]]:
    return [event for event in detail["events"] if event.get("recording")]


async def _upload_by(setup: Any, audio: str, person_id: UUID) -> str:
    """An upload of this audio made by another person in the workspace."""
    submission = uuid4()
    async with setup.sessions() as db, db.begin():
        db.add(
            ConversationAcquisitionUsage(
                id=uuid4(),
                tenant_id=setup.state.tenant_id,
                person_id=person_id,
                visitor_id=None,
                submission_id=submission,
                source_sha256=_digest(audio),
                duration_evidence_sha256=_digest("fictional-duration"),
                reserved_seconds=1800,
                policy_revision="guest-processing-v1",
                created_at=datetime.now(UTC),
            )
        )
    return str(submission)


def test_a_lead_takes_a_second_calls_recording_from_another_number(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                made = await client.post(
                    f"{BASE}/leads",
                    json={
                        "command_id": str(uuid4()),
                        "name": "Rajesh Fictional",
                        "phone": "9800000051",
                        "assign": "me",
                    },
                    headers=WRITE,
                )
                assert made.status_code == 201, made.text
                rajesh = str(made.json()["lead"]["lead_id"])

                async def attach(submission: str, for_call: str | None = None) -> Any:
                    body = {"command_id": str(uuid4()), "submission_id": submission}
                    if for_call is not None:
                        body["call_event_id"] = for_call
                    return await client.post(
                        f"{BASE}/leads/{rajesh}/recordings", json=body, headers=WRITE
                    )

                # The dropped call, logged by the phone, and its recording captured on it.
                called = await client.post(
                    f"{BASE}/leads/{rajesh}/calls/phone",
                    json={"command_id": str(uuid4()), "duration_seconds": 60},
                    headers=WRITE,
                )
                assert called.status_code == 200, called.text
                dropped_call = str(called.json()["events"][0]["event_id"])
                dropped = await _upload(setup, "rajesh-dropped-call")
                first = await attach(dropped, dropped_call)
                assert first.status_code == 200, first.text
                assert len(_recordings(first.json())) == 1

                # The 30-minute call from his other number, uploaded by hand: the seller
                # picks Rajesh and it goes on as a call of its own.
                long_call = await _upload(setup, "rajesh-30-min-other-number")
                second = await attach(long_call)
                assert second.status_code == 200, second.text
                both = _recordings(second.json())
                assert {event["submission_id"] for event in both} == {dropped, long_call}
                assert len({event["event_id"] for event in both}) == 2

                # The same upload sent again changes nothing; the same audio as a new
                # upload is refused (one recording, one call).
                again = await attach(long_call)
                assert again.status_code == 200, again.text
                assert len(_recordings(again.json())) == 2
                copy = await _upload(setup, "rajesh-30-min-other-number")
                refused = await attach(copy)
                assert refused.status_code == 409, refused.text
                assert refused.json()["detail"] == recording_guard.DUPLICATE

                # A third call's recording goes on too.
                third = await attach(await _upload(setup, "rajesh-follow-up"))
                assert third.status_code == 200, third.text
                assert len(_recordings(third.json())) == 3

                # A seller (not a manager) adds only their own uploads.
                other = await seed(setup.engine, tenant_id=setup.state.tenant_id, role="member")
                theirs = await _upload_by(setup, "someone-elses-call", other.person_id)
                async with setup.sessions() as db, db.begin():
                    await db.execute(
                        update(Membership)
                        .where(
                            Membership.tenant_id == setup.state.tenant_id,
                            Membership.person_id == setup.state.person_id,
                        )
                        .values(role="member")
                    )
                not_mine = await attach(theirs)
                assert not_mine.status_code == 403, not_mine.text
                assert not_mine.json()["detail"] == recording_guard.NOT_YOURS
                mine = await attach(await _upload(setup, "rajesh-fourth-call"))
                assert mine.status_code == 200, mine.text
                assert len(_recordings(mine.json())) == 4
                assert theirs not in {e["submission_id"] for e in _recordings(mine.json())}
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_oneplus_after_call_recording_joins_the_confirmed_call(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                made = await client.post(
                    f"{BASE}/leads",
                    json={
                        "command_id": str(uuid4()),
                        "name": "Fictional OnePlus lead",
                        "phone": "9800000052",
                        "assign": "me",
                    },
                    headers=WRITE,
                )
                assert made.status_code == 201, made.text
                lead = made.json()["lead"]["lead_id"]
                device = str(uuid4())
                pin = "392be2b0-0000-4000-8000-000000000001"
                start = datetime.now(UTC) - timedelta(minutes=2)
                async with setup.sessions() as db, db.begin():
                    await db.execute(
                        update(Lead)
                        .where(Lead.id == UUID(lead))
                        .values(created_at=start - timedelta(minutes=5))
                    )
                row = {
                    "log_id": "1530",
                    "number": "9800000052",
                    "started_at": start.isoformat(),
                    "duration_seconds": 35,
                    "direction": "outgoing",
                    "in_app": True,
                    "app_call_id": pin,
                    "lead_id": lead,
                    "confirmation": "call_log",
                    "raw_type": 100,
                }

                async def log(provider_row: dict[str, Any]) -> str:
                    logged = await client.post(
                        f"{BASE}/phone-log",
                        json={"device_id": device, "calls": [provider_row]},
                        headers=WRITE,
                    )
                    assert logged.status_code == 200, logged.text
                    return str(logged.json()["calls"][0]["event_id"])

                async def attach(body: dict[str, Any]) -> httpx.Response:
                    return await client.post(
                        f"{BASE}/leads/{lead}/recordings", json=body, headers=WRITE
                    )

                # The browser intent arrives before the provider supplies the real start.
                intent = await client.post(
                    f"{BASE}/leads/{lead}/calls/phone",
                    json={
                        "command_id": pin,
                        "tracked_started_at": (start - timedelta(seconds=110)).isoformat(),
                    },
                    headers=WRITE,
                )
                assert intent.status_code == 200, intent.text
                call_id = await log(row)
                dial = next(event for event in intent.json()["events"] if event["kind"] == "call")
                assert call_id == dial["event_id"]
                picked = {
                    "command_id": str(uuid4()),
                    "submission_id": await _upload(setup, "oneplus-app-call"),
                    "app_call": {"app_call_id": pin, "started_at": start.isoformat()},
                }
                # Concurrent retries reuse the same attachment and never add a second call row.
                for reply in await asyncio.gather(attach(picked), attach(picked)):
                    assert reply.status_code == 200, reply.text
                    detail = reply.json()
                    assert detail["lead"]["calls"] == 1
                    events = [event for event in detail["events"] if event["kind"] == "call"]
                    assert len(events) == 1
                    assert events[0]["event_id"] == call_id
                    assert events[0]["app_call_id"] == pin
                    assert events[0]["submission_id"] == picked["submission_id"]
                    assert events[0]["duration_seconds"] == 35
                    assert events[0]["confirmation"] == "call_log"
                    assert events[0]["connected"] is True

                # Without a pin, the 90-second match uses provider time, not the intent's time.
                by_time = {
                    **picked,
                    "command_id": str(uuid4()),
                    "app_call": {"started_at": start.isoformat()},
                }
                matched = await attach(by_time)
                assert matched.status_code == 200, matched.text
                assert [event["event_id"] for event in _recordings(matched.json())] == [call_id]

                # A quick redial makes the time-only request ambiguous. A different pin must
                # never claim either call. Both refusals leave the original recording alone.
                redial_pin = str(uuid4())
                redial_start = start + timedelta(seconds=50)
                redial = await log(
                    {
                        **row,
                        "log_id": "1531",
                        "app_call_id": redial_pin,
                        "started_at": redial_start.isoformat(),
                        "duration_seconds": 99,
                    }
                )
                assert redial != call_id
                other_audio = await _upload(setup, "oneplus-different-call")
                for app_call in (
                    {"started_at": start.isoformat()},
                    {"started_at": start.isoformat(), "app_call_id": str(uuid4())},
                    {"started_at": (start - timedelta(minutes=8)).isoformat()},
                ):
                    refused = await attach(
                        {
                            "command_id": str(uuid4()),
                            "submission_id": other_audio,
                            "app_call": app_call,
                        }
                    )
                    assert refused.status_code == 409, refused.text
                async with setup.sessions() as db:
                    attachments = (
                        await db.scalars(
                            select(LeadEvent).where(
                                LeadEvent.lead_id == UUID(lead),
                                LeadEvent.data["recording"].as_boolean().is_(True),
                            )
                        )
                    ).all()
                    assert [
                        (item.data["for_call"], item.data["submission_id"]) for item in attachments
                    ] == [(call_id, picked["submission_id"])]

                replacement = await attach(
                    {**picked, "command_id": str(uuid4()), "submission_id": other_audio}
                )
                assert replacement.status_code == 200, replacement.text
                detail = replacement.json()
                assert detail["lead"]["calls"] == 2
                assert {
                    event["event_id"] for event in detail["events"] if event["kind"] == "call"
                } == {call_id, redial}
                assert [
                    (event["event_id"], event["submission_id"]) for event in _recordings(detail)
                ] == [(call_id, other_audio)]

                # The native scanner and its worker register using the confirmed pin command.
                # Registration returns the same event on a lost-response retry.
                registration = {
                    "command_id": redial_pin,
                    "number": row["number"],
                    "started_at": redial_start.isoformat(),
                    "duration_seconds": 99,
                }

                async def register() -> httpx.Response:
                    return await client.post(
                        f"{BASE}/recording-call", json=registration, headers=WRITE
                    )

                for response in await asyncio.gather(register(), register()):
                    assert response.status_code == 200, response.text
                    assert response.json()["event_id"] == redial
                auto_audio = await _upload(setup, "oneplus-auto-capture")
                automatic = await attach(
                    {
                        "command_id": str(uuid4()),
                        "submission_id": auto_audio,
                        "call_event_id": redial,
                    }
                )
                assert automatic.status_code == 200, automatic.text
                detail = automatic.json()
                assert detail["lead"]["calls"] == 2
                assert {
                    event["event_id"]: event["submission_id"] for event in _recordings(detail)
                } == {call_id: other_audio, redial: auto_audio}
        finally:
            await setup.engine.dispose()

    run(exercise())
