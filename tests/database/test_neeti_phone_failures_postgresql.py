"""Redmi phone failures: row 245 is a new call, and every call surface reads measured evidence."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, select

from ac_platform.lead_desk.models import LeadEvent
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def test_app_row_244_then_dialer_row_245_are_distinct_even_with_a_stale_pin(
    postgres_harness: Any,
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Redmi Sequence", "98760 73001")
            device, pin = str(uuid4()), str(uuid4())
            start = datetime.now(UTC) - timedelta(minutes=3)
            browser = await here.client.post(
                f"{BASE}/leads/{lead}/calls/phone",
                json={"command_id": pin, "tracked_started_at": start.isoformat()},
                headers=WRITE,
            )
            assert browser.status_code == 200
            first = {
                "log_id": "244",
                "number": "9876073001",
                "started_at": start.isoformat(),
                "duration_seconds": 0,
                "direction": "outgoing",
                "in_app": True,
                "app_call_id": pin,
                "lead_id": lead,
                "confirmation": "call_log",
                "ring_seconds": 39,
                "raw_type": 2,
            }

            async def send(row: dict[str, Any]) -> Any:
                return await here.client.post(
                    f"{BASE}/phone-log", json={"device_id": device, "calls": [row]}, headers=WRITE
                )

            assert (await send(first)).status_code == 200
            second = dict(
                first,
                log_id="245",
                started_at=(start + timedelta(seconds=87)).isoformat(),
                ring_seconds=None,
            )
            rejected = await send(second)
            assert rejected.status_code == 200
            assert rejected.json()["skipped"] == 1 and rejected.json()["tracked_ids"] == []
            # Correct replay preserves the provider start and sends row 245 as its own call.
            standalone = {
                key: value for key, value in second.items() if key not in {"app_call_id", "lead_id"}
            }
            standalone["in_app"] = False
            for _ in range(2):
                separate = await send(standalone)
                assert separate.status_code == 200
            assert (await send(first)).status_code == 200
            detail = await here.detail(lead)
            calls = [event for event in detail["events"] if event["kind"] == "call"]
            assert len(calls) == 2 and detail["lead"]["calls"] == 2
            original = next(event for event in calls if event["app_call_id"] == pin)
            assert original["confirmation"] == "call_log" and original["connected"] is False
            assert original["ring_seconds"] == 39 and original["duration_seconds"] == 0
            assert len({event["event_id"] for event in calls}) == 2
            too_late = await send(
                dict(first, started_at=(start + timedelta(minutes=4)).isoformat())
            )
            assert too_late.json()["skipped"] == 1
            async with here.setup.sessions() as db:
                raw = await db.scalar(select(LeadEvent).where(LeadEvent.command_id == UUID(pin)))
                assert (
                    raw.data["confirmation"] == "not_confirmed"
                )  # Immutable base; projected evidence only.

    run(exercise())


def test_zero_talk_and_ring_reach_detail_activity_and_touches_without_null_regression(
    postgres_harness: Any,
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Measured Ring", "98760 73002")
            device, pin = str(uuid4()), str(uuid4())
            start = datetime.now(UTC) - timedelta(minutes=2)
            browser = await here.client.post(
                f"{BASE}/leads/{lead}/calls/phone",
                json={"command_id": pin, "tracked_started_at": start.isoformat()},
                headers=WRITE,
            )
            before_revision = browser.json()["lead"]["revision"]
            row = {
                "log_id": "243",
                "number": "9876073002",
                "started_at": start.isoformat(),
                "duration_seconds": 0,
                "direction": "outgoing",
                "in_app": True,
                "app_call_id": pin,
                "lead_id": lead,
                "confirmation": "call_log",
                "ring_seconds": 39,
                "raw_type": 2,
            }
            for ring in (39, None):
                sent = await here.client.post(
                    f"{BASE}/phone-log",
                    json={"device_id": device, "calls": [dict(row, ring_seconds=ring)]},
                    headers=WRITE,
                )
                assert sent.status_code == 200
            detail = await here.detail(lead)
            assert detail["lead"]["revision"] > before_revision
            event = next(event for event in detail["events"] if event["kind"] == "call")
            for key, value in {
                "confirmation": "call_log",
                "connected": False,
                "outcome": "not_connected",
                "duration_seconds": 0,
                "ring_seconds": 39,
                "raw_type": 2,
            }.items():
                assert event[key] == value
            activity = await here.client.get(f"{BASE}/activity", params={"kind": "call"})
            assert activity.status_code == 200, activity.text
            item = next(
                item for item in activity.json()["items"] if item["event_id"] == event["event_id"]
            )
            assert (
                item["event"]["outcome"] == "not_connected" and item["event"]["ring_seconds"] == 39
            )
            touches = await here.client.get(f"{BASE}/leads/{lead}/touches")
            assert touches.status_code == 200, touches.text
            touch = next(
                touch
                for touch in touches.json()["touches"]
                if touch["event_id"] == event["event_id"]
            )
            assert (
                touch["status"] == "sent"
            )  # Delivery ledger unchanged; outcome is separate evidence.
            assert touch["call"] == {
                "outcome": "not_connected",
                "confirmation": "call_log",
                "duration_seconds": 0,
                "ring_seconds": 39,
            }

    run(exercise())


def test_legacy_in_app_hint_cannot_reuse_an_already_timed_dial(
    postgres_harness: Any,
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Legacy Dial", "98760 73003")
            device = str(uuid4())
            browser = await here.client.post(
                f"{BASE}/leads/{lead}/calls/phone",
                json={"command_id": str(uuid4()), "duration_seconds": 39},
                headers=WRITE,
            )
            assert browser.status_code == 200
            event = next(event for event in browser.json()["events"] if event["kind"] == "call")
            start = datetime.fromisoformat(event["at"]) - timedelta(seconds=39)
            first = {
                "log_id": "244",
                "number": "9876073003",
                "started_at": start.isoformat(),
                "duration_seconds": 0,
                "direction": "outgoing",
                "in_app": True,
                "ring_seconds": 39,
                "raw_type": 2,
            }
            for row in (
                first,
                dict(
                    first,
                    log_id="245",
                    started_at=(start + timedelta(seconds=87)).isoformat(),
                    ring_seconds=None,
                ),
            ):
                sent = await here.client.post(
                    f"{BASE}/phone-log", json={"device_id": device, "calls": [row]}, headers=WRITE
                )
                assert sent.status_code == 200, sent.text
            detail = await here.detail(lead)
            calls = [event for event in detail["events"] if event["kind"] == "call"]
            assert len(calls) == 2 and detail["lead"]["calls"] == 2
            original = next(call for call in calls if call["event_id"] == event["event_id"])
            assert original["confirmation"] == "call_log" and original["ring_seconds"] == 39
            assert original["outcome"] == "not_connected" and original["duration_seconds"] == 0

    run(exercise())


def test_apk214_predial_pause_is_excluded_from_projected_times_without_rewriting_audit(
    postgres_harness: Any,
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Predial Pause", "98760 73004")
            device, pin = str(uuid4()), str(uuid4())
            # APK 214 intervals: tap 20:25:56, dial 20:26:17, end 20:26:42 IST.
            tap = datetime.now(UTC).replace(microsecond=0) - timedelta(minutes=3)
            dial = tap + timedelta(seconds=21)
            browser = await here.client.post(
                f"{BASE}/leads/{lead}/calls/phone",
                json={"command_id": pin, "tracked_started_at": tap.isoformat()},
                headers=WRITE,
            )
            assert browser.status_code == 200
            row = {
                "log_id": "254",
                "number": "9876073004",
                "started_at": dial.isoformat(),
                "duration_seconds": 0,
                "direction": "outgoing",
                "in_app": True,
                "app_call_id": pin,
                "lead_id": lead,
                "confirmation": "call_log",
                "ring_seconds": 25,
                "raw_type": 2,
            }
            for _ in range(2):
                sent = await here.client.post(
                    f"{BASE}/phone-log",
                    json={"device_id": device, "calls": [row]},
                    headers=WRITE,
                )
                assert sent.status_code == 200
            detail = await here.detail(lead)
            calls = [event for event in detail["events"] if event["kind"] == "call"]
            assert len(calls) == 1
            call = calls[0]
            assert datetime.fromisoformat(call["at"]) == dial
            assert call["ring_seconds"] == 25 and call["duration_seconds"] == 0
            activity = await here.client.get(f"{BASE}/activity", params={"kind": "call"})
            item = next(
                item for item in activity.json()["items"] if item["event_id"] == call["event_id"]
            )
            assert datetime.fromisoformat(item["event"]["at"]) == dial
            touches = await here.client.get(f"{BASE}/leads/{lead}/touches")
            touch = next(
                touch
                for touch in touches.json()["touches"]
                if touch["event_id"] == call["event_id"]
            )
            assert datetime.fromisoformat(touch["sent_at"]) == dial
            assert touch["call"]["ring_seconds"] == 25
            async with here.setup.sessions() as db:
                raw = await db.scalar(select(LeadEvent).where(LeadEvent.command_id == UUID(pin)))
                assert abs((raw.created_at - tap).total_seconds()) < 0.001
                assert "started_at" not in raw.data and raw.data["confirmation"] == "not_confirmed"
                from ac_platform.lead_desk.call_evidence import project_rows
                from ac_platform.lead_desk.store import CallRow

                projected = await project_rows(
                    db,
                    raw.tenant_id,
                    [
                        CallRow(raw.id, raw.actor_person_id, raw.lead_id, raw.created_at, raw.data),
                    ],
                )
                assert projected[0].at == dial

    run(exercise())
