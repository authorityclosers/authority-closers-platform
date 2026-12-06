"""Visits: durable reasons, chosen stages, calendar permissions and honest counts."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, update

from ac_platform.lead_desk.models import Lead, LeadMeeting
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, later, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def test_visit_cancellation_requires_reason_and_preserves_history(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Visit Buyer", "98760 31001")
            booked = await here.move(
                lead,
                "meeting_scheduled",
                meeting={
                    "startsAt": later(days=1),
                    "mode": "in_person",
                    "location": "Fictional office",
                },
            )
            meeting = booked.json()["meetingId"]
            path = f"/meetings/{meeting}/not-held"
            missing = await here.post(
                path, lead, status="cancelled", step="interested", next_action_at=later(days=2)
            )
            assert missing.status_code == 422
            assert (await here.detail(lead))["meeting"] is not None
            other = await here.post(
                path,
                lead,
                status="cancelled",
                step="interested",
                next_action_at=later(days=2),
                cancel_reason="other",
            )
            assert other.status_code == 422
            cancelled = await here.post(
                path,
                lead,
                status="cancelled",
                step="interested",
                next_action_at=later(days=2),
                cancel_reason="buyer_unavailable",
                note="Asked for next week",
            )
            assert cancelled.status_code == 200, cancelled.text
            assert cancelled.json()["meeting"] is None
            events = [event for event in await here.events(lead) if event.kind == "meeting"]
            assert [event.data["action"] for event in events] == ["scheduled", "cancelled"]
            assert events[-1].data["cancel_reason"] == "buyer_unavailable"
            assert events[-1].data["note"] == "Buyer unavailable: Asked for next week"

    run(exercise())


def test_visit_completion_stage_calendar_scope_and_counted_tiles(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Calendar Buyer", "98760 31002")
            booked = await here.move(
                lead,
                "meeting_scheduled",
                meeting={
                    "startsAt": later(days=1),
                    "mode": "in_person",
                    "location": "Fictional office, Pune",
                },
            )
            assert booked.status_code == 200, booked.text
            meeting = booked.json()["meetingId"]
            export = await here.client.get(f"{BASE}/meetings/{meeting}/calendar")
            assert export.status_code == 200, export.text
            assert "BEGIN:VCALENDAR\r\n" in export.json()["ics"]
            assert "calendar.google.com/calendar/render?" in export.json()["google_url"]
            assert "no-store" in export.headers["cache-control"]
            assert (await here.client.get(f"{BASE}/meetings/{uuid4()}/calendar")).status_code == 404
            before = (await here.client.get(f"{BASE}/reports/visits?period=7")).json()
            assert before["visits_done"] == 0
            complete = f"/meetings/{meeting}/done"
            missing = await here.post(complete, lead, outcome="other", next_action_at=later(days=2))
            assert missing.status_code == 422
            refused = await here.post(
                complete, lead, outcome="interested", step="won", next_action_at=later(days=2)
            )
            assert refused.status_code == 422
            still_booked = await here.post(
                complete,
                lead,
                outcome="interested",
                step="meeting_scheduled",
                next_action_at=later(days=2),
            )
            assert still_booked.status_code in (409, 422)
            assert (await here.detail(lead))["meeting"] is not None
            command = {
                "command_id": str(uuid4()),
                "expected_revision": (await here.detail(lead))["lead"]["revision"],
                "outcome": "needs_time",
                "step": "interested",
                "note": "F" * 1000,
                "next_action_at": later(days=2),
            }
            done = await here.client.post(f"{BASE}{complete}", json=command, headers=WRITE)
            assert done.status_code == 200, done.text
            assert done.json()["lead"]["step"] == "interested"
            # Retry the same command: one completion, one counted visit.
            assert (
                await here.client.post(f"{BASE}{complete}", json=command, headers=WRITE)
            ).is_success
            events = [
                event
                for event in await here.events(lead)
                if event.kind == "meeting" and event.data["action"] == "done"
            ]
            assert len(events) == 1 and events[0].data["outcome"] == "needs_time"
            assert events[0].data["note"] == "Needs time: " + command["note"]
            async with here.setup.sessions() as db:
                stored_meeting = await db.get(LeadMeeting, UUID(meeting))
                assert stored_meeting is not None and stored_meeting.outcome_note == command["note"]
            assert (await here.client.get(f"{BASE}/reports/visits?period=7")).json()[
                "visits_done"
            ] == 1
            # A second real visit can be booked and completed before the permitted Won move.
            second = await here.move(
                lead, "meeting_scheduled", meeting={"startsAt": later(days=3), "mode": "in_person"}
            )
            assert second.is_success, second.text
            second_done = await here.post(
                f"/meetings/{second.json()['meetingId']}/done",
                lead,
                outcome="interested",
                next_action_at=later(days=4),
            )
            assert second_done.is_success, second_done.text
            assert (await here.client.get(f"{BASE}/reports/visits?period=7")).json()[
                "visits_done"
            ] == 2
            assert (await here.move(lead, "won", amount=10000)).is_success
            assert (await here.client.get(f"{BASE}/reports/visits?period=7")).json()[
                "bookings"
            ] == 1
            # Production-style reports exclude flagged test leads from every tile.
            async with here.setup.sessions() as db, db.begin():
                await db.execute(update(Lead).where(Lead.id == UUID(lead)).values(test_data=True))
            hidden = (await here.client.get(f"{BASE}/reports/visits?period=7")).json()
            assert hidden["visits_done"] == 0 and hidden["bookings"] == 0
            # A different seller cannot export this buyer's private event.
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(lead))
                    .values(owner_person_id=here.setup.state.person_id)
                )
            assert (await here.client.get(f"{BASE}/meetings/{meeting}/calendar")).status_code == 404
            assert (await here.client.get(f"{BASE}/reports/visits?period=bogus")).status_code == 422

    run(exercise())
