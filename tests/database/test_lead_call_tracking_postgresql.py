"""P0-1 API acceptance: worker/browser arrival order, retries, immutable picks and privacy."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import Engine, select, update

from ac_platform.call_ai.capture_setup_http import install_capture_setup_http
from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.call_evidence import confirmation_rates
from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.models import LeadEvent
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def test_native_and_browser_retries_share_one_call_and_save_ring(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Native Pin", "98760 72001")
            device = str(uuid4())
            for worker_first in (True, False):
                pin = str(uuid4())
                start = datetime.now(UTC) - timedelta(seconds=120 if worker_first else 60)
                row = {
                    "log_id": "log-" + pin,
                    "number": "9876072001",
                    "started_at": start.isoformat(),
                    "duration_seconds": 42,
                    "direction": "outgoing",
                    "in_app": True,
                    "app_call_id": pin,
                    "lead_id": lead,
                    "confirmation": "call_log",
                    "ring_seconds": 9,
                    "raw_type": 2,
                }

                async def native(row: dict[str, Any] = row) -> Any:
                    return await here.client.post(
                        f"{BASE}/phone-log",
                        json={"device_id": device, "calls": [row]},
                        headers=WRITE,
                    )

                async def browser(pin: str = pin, start: datetime = start) -> Any:
                    return await here.client.post(
                        f"{BASE}/leads/{lead}/calls/phone",
                        json={"command_id": pin, "tracked_started_at": start.isoformat()},
                        headers=WRITE,
                    )

                first, second = (native, browser) if worker_first else (browser, native)
                for response in (await first(), await second(), await native(), await browser()):
                    assert response.status_code == 200, response.text
                # Concurrent lost-response retries use the lead lock, not a read-then-insert race.
                for response in await asyncio.gather(native(), browser(), native()):
                    assert response.status_code == 200, response.text
            detail = await here.detail(lead)
            calls = [event for event in detail["events"] if event["kind"] == "call"]
            assert len(calls) == 2 and detail["lead"]["calls"] == 2
            assert all(
                call["duration_seconds"] == 42
                and call["ring_seconds"] == 9
                and call["confirmation"] == "call_log"
                for call in calls
            )
            async with here.setup.sessions() as db:
                rates = await confirmation_rates(
                    db, here.tenant_id, datetime.now(UTC) - timedelta(days=30)
                )
                assert rates[here.seller.person_id]["automatic"] == 2
                assert rates[here.seller.person_id]["rate"] == 100

    run(exercise())


def test_unknown_oem_manual_pick_and_confirmation_rate_are_persisted(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Unknown OEM", "98760 72002")
            pin, device = str(uuid4()), str(uuid4())
            row = {
                "log_id": "oem-1",
                "number": "9876072002",
                "started_at": datetime.now(UTC).isoformat(),
                "duration_seconds": 45,
                "direction": "outgoing",
                "in_app": True,
                "app_call_id": pin,
                "lead_id": lead,
                "confirmation": "not_confirmed",
                "raw_type": 1001,
            }
            sent = await here.client.post(
                f"{BASE}/phone-log", json={"device_id": device, "calls": [row]}, headers=WRITE
            )
            assert sent.status_code == 200, sent.text
            event = sent.json()["calls"][0]["event_id"]
            detail = await here.detail(lead)
            call = next(e for e in detail["events"] if e.get("event_id") == event)
            assert call["confirmation"] == "not_confirmed" and call["outcome"] == "unknown"
            command = {"command_id": str(uuid4()), "connected": True}
            for _ in range(2):
                picked = await here.client.post(
                    f"{BASE}/leads/{lead}/calls/{event}/confirmation", json=command, headers=WRITE
                )
                assert picked.status_code == 200, picked.text
            # An offline retry of the original unknown result preserves the pick.
            again = await here.client.post(
                f"{BASE}/phone-log", json={"device_id": device, "calls": [row]}, headers=WRITE
            )
            assert again.status_code == 200
            detail = await here.detail(lead)
            call = next(e for e in detail["events"] if e.get("event_id") == event)
            assert call["confirmation"] == "manual" and call["connected"] is True
            async with here.setup.sessions() as db:
                rates = await confirmation_rates(
                    db, here.tenant_id, datetime.now(UTC) - timedelta(days=30)
                )
                assert rates[here.seller.person_id]["manual"] == 1
                stored = await db.scalar(select(LeadEvent).where(LeadEvent.id == UUID(event)))
                assert stored.data["confirmation"] == "not_confirmed"  # audit history immutable
            # The real Phones HTTP contract returns the rep's rate, and another
            # caller cannot replace this seller's manual pick.
            settings = here.setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
            install_capture_setup_http(
                here.setup.app,
                RouteContext(settings, here.setup.require_actor, here.setup.sessions),
            )
            here.as_admin()
            team = await here.client.get("/v1/sales-xray/call-ai/capture-setup/team")
            assert team.status_code == 200, team.text
            rep = next(
                person
                for person in team.json()["people"]
                if person["person_id"] == str(here.seller.person_id)
            )
            assert rep["call_confirmation"]["manual"] == 1
            assert rep["call_confirmation"]["rate"] == 0
            denied = await here.client.post(
                f"{BASE}/leads/{lead}/calls/{event}/confirmation",
                json={"command_id": str(uuid4()), "connected": False},
                headers=WRITE,
            )
            assert denied.status_code == 403
            here.as_seller()
            switched = await here.client.post(
                f"{BASE}/phone-log",
                json={"device_id": device, "calls": [row]},
                headers={**WRITE, "X-Auto-Capture-Identity": f"{uuid4()}:{here.seller.person_id}"},
            )
            assert switched.status_code == 409
            wrong = dict(row, number="9876072999", app_call_id=str(uuid4()))
            refused = await here.client.post(
                f"{BASE}/phone-log", json={"device_id": device, "calls": [wrong]}, headers=WRITE
            )
            assert refused.status_code == 200
            assert refused.json()["skipped"] == 1 and refused.json()["timed"] == []

    run(exercise())


def test_late_oem_duration_repairs_same_provider_row(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Late Log", "98760 72003")
            device = str(uuid4())
            row = {
                "log_id": "late-1",
                "number": "9876072003",
                "started_at": datetime.now(UTC).isoformat(),
                "duration_seconds": 0,
                "direction": "outgoing",
                "confirmation": "call_log",
            }
            refs = []
            for seconds in (0, 32, 32):
                response = await here.client.post(
                    f"{BASE}/phone-log",
                    json={"device_id": device, "calls": [dict(row, duration_seconds=seconds)]},
                    headers=WRITE,
                )
                assert response.status_code == 200, response.text
                refs.append(response.json()["calls"][0]["event_id"])
                if seconds == 0:
                    # Simulate an event written by the pre-P0-1 server: no confirmation metadata.
                    async with here.setup.sessions() as db, db.begin():
                        original = await db.scalar(
                            select(LeadEvent).where(LeadEvent.id == UUID(refs[-1]))
                        )
                        legacy = {
                            key: value
                            for key, value in original.data.items()
                            if key not in {"confirmation", "raw_type", "log_id", "ring_seconds"}
                        }
                        await db.execute(
                            update(LeadEvent).where(LeadEvent.id == original.id).values(data=legacy)
                        )
            assert len(set(refs)) == 1
            calls = [
                event for event in (await here.detail(lead))["events"] if event["kind"] == "call"
            ]
            assert len(calls) == 1 and calls[0]["duration_seconds"] == 32
            async with here.setup.sessions() as db:
                rates = await confirmation_rates(
                    db, here.tenant_id, datetime.now(UTC) - timedelta(days=30)
                )
                assert here.seller.person_id not in rates

    run(exercise())


def test_reassigned_pin_cannot_block_other_calls_in_batch(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Replay Batch", "98760 72004")
            row = {
                "log_id": "valid",
                "number": "9876072004",
                "started_at": datetime.now(UTC).isoformat(),
                "duration_seconds": 12,
                "direction": "outgoing",
                "in_app": True,
                "app_call_id": str(uuid4()),
                "lead_id": lead,
            }
            stale = dict(row, log_id="stale", lead_id=str(uuid4()), app_call_id=str(uuid4()))
            response = await here.client.post(
                f"{BASE}/phone-log",
                json={"device_id": str(uuid4()), "calls": [stale, row]},
                headers=WRITE,
            )
            assert response.status_code == 200, response.text
            assert response.json()["logged"] == 1 and response.json()["skipped"] == 1
            assert response.json()["timed"] == ["valid"]
            assert response.json()["tracked_ids"] == [row["app_call_id"]]
            assert (await here.detail(lead))["lead"]["calls"] == 1

    run(exercise())


def test_phone_evidence_while_the_sheet_is_open_never_blocks_save(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """SX-AFTERCALL (19 Dec 2026): the phone's call log measures the call between opening
    the after-call sheet and Save. The seller's answer saves over it (result, stage and
    follow-up), the phone's connected and talk time stay in the counts, and a second
    call to the same lead goes the same way."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            now = datetime.now(UTC)
            if (now - timedelta(minutes=10)).astimezone(IST).date() != now.astimezone(IST).date():
                pytest.skip("the calls would be yesterday's, just after midnight")
            lead = await here.add("Fictional Late Evidence", "98760 72005")
            device = str(uuid4())
            follow = (now + timedelta(days=1)).isoformat()

            async def phone_log(pin: str, start: datetime, **row: Any) -> None:
                sent = await here.client.post(
                    f"{BASE}/phone-log",
                    json={
                        "device_id": device,
                        "calls": [
                            {
                                "number": "9876072005",
                                "started_at": start.isoformat(),
                                "direction": "outgoing",
                                "in_app": True,
                                "app_call_id": pin,
                                "lead_id": lead,
                                **row,
                            }
                        ],
                    },
                    headers=WRITE,
                )
                assert sent.status_code == 200, sent.text

            async def call_in_flight(seconds: int) -> tuple[str, dict[str, Any]]:
                """A dial the phone can't measure yet, the sheet opened on it, then the
                phone's call log measures it: the sheet still holds the old lead."""
                pin, start = str(uuid4()), datetime.now(UTC) - timedelta(seconds=30)
                await phone_log(
                    pin,
                    start,
                    log_id=f"app-{pin}",
                    duration_seconds=0,
                    confirmation="not_confirmed",
                )
                opened = await here.detail(lead)
                event = next(
                    e["event_id"]
                    for e in opened["events"]
                    if e["kind"] == "call" and e.get("app_call_id") == pin
                )
                assert next(e for e in opened["events"] if e.get("event_id") == event)[
                    "confirmation"
                ] == ("not_confirmed")
                await phone_log(
                    pin,
                    start,
                    log_id=f"log-{pin}",
                    duration_seconds=seconds,
                    confirmation="call_log",
                    ring_seconds=8,
                )
                return event, opened

            async def save(
                event: str, opened: dict[str, Any], talked: bool, **answer: Any
            ) -> httpx.Response:
                """Save on the sheet: the answer for the call, then the result, with the
                revision the sheet opened with."""
                said = await here.client.post(
                    f"{BASE}/leads/{lead}/calls/{event}/confirmation",
                    json={"command_id": str(uuid4()), "connected": talked},
                    headers=WRITE,
                )
                assert said.status_code == 200, said.text
                return await here.client.post(
                    f"{BASE}/leads/{lead}/dispose",
                    json={
                        "command_id": str(uuid4()),
                        "expected_revision": opened["lead"]["revision"],
                        "connected": talked,
                        **answer,
                    },
                    headers=WRITE,
                )

            # 1. The phone heard 375 s of talk; the seller says "No answer".
            first, opened = await call_in_flight(375)
            saved = await save(first, opened, False, reason="did_not_pick", follow_up_at=follow)
            assert saved.status_code == 200, saved.text
            lead_now = saved.json()["lead"]
            assert lead_now["last_result"] == "did_not_pick"
            assert lead_now["next_action_at"] is not None
            call = next(e for e in saved.json()["events"] if e.get("event_id") == first)
            assert call["confirmation"] == "call_log" and call["connected"] is True
            assert call["duration_seconds"] == 375

            # 2. The same lead again: the phone says nobody answered; the seller says
            # "We talked" and picks Interested with a follow-up.
            second, opened = await call_in_flight(0)
            saved = await save(
                second, opened, True, step="interested", follow_up_at=follow, remark="Call back"
            )
            assert saved.status_code == 200, saved.text
            lead_now = saved.json()["lead"]
            assert lead_now["step"] == "interested" and lead_now["next_action_at"] is not None
            call = next(e for e in saved.json()["events"] if e.get("event_id") == second)
            assert call["confirmation"] == "call_log" and call["connected"] is False

            # The phone's word stays: no manual answer was written over either call.
            async with here.setup.sessions() as db:
                manual = (
                    await db.scalars(
                        select(LeadEvent.id).where(
                            LeadEvent.tenant_id == here.tenant_id,
                            LeadEvent.data["call_confirmation_for"]
                            .as_string()
                            .in_([first, second]),
                        )
                    )
                ).all()
            assert manual == []
            numbers = (await here.client.get(BASE)).json()["numbers"]
            assert numbers["calls"] == 2, numbers
            assert numbers["connected"] == 1 and numbers["talk_seconds"] == 375, numbers
            assert numbers["not_connected"] == 1, numbers

            # Still refused: an unknown call, an answer id used for something else, and a
            # Save over a person's change.
            missing = await here.client.post(
                f"{BASE}/leads/{lead}/calls/{uuid4()}/confirmation",
                json={"command_id": str(uuid4()), "connected": True},
                headers=WRITE,
            )
            assert missing.status_code == 404
            used = json.loads(saved.request.content)["command_id"]
            reused = await here.client.post(
                f"{BASE}/leads/{lead}/calls/{second}/confirmation",
                json={"command_id": used, "connected": True},
                headers=WRITE,
            )
            assert reused.status_code == 409
            third, opened = await call_in_flight(42)
            moved = await here.move(lead, "lost", reason="price")
            assert moved.is_success, moved.text
            stale = await save(third, opened, True, step="interested", follow_up_at=follow)
            assert stale.status_code == 409

    run(exercise())
