"""Visits: durable reasons, chosen stages, calendar permissions and honest counts."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, update

from ac_platform.lead_desk.models import Lead, LeadMeeting
from ac_platform.tenancy.models import Membership
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_account_library_postgresql import _session
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, World, later, world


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
            next_decade = await here.post(
                complete,
                lead,
                outcome="interested",
                step="interested",
                next_action_at=later(days=3650),
            )
            assert next_decade.status_code == 422
            assert next_decade.json()["detail"] == (
                "Pick a follow-up time in the next year that's still ahead."
            )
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


async def completed_visit(here: World, phone: str) -> tuple[str, str]:
    lead = await here.add("Fictional Scoped Buyer", phone)
    scheduled = await here.move(
        lead,
        "meeting_scheduled",
        meeting={"startsAt": later(days=1), "mode": "in_person"},
    )
    assert scheduled.status_code == 200, scheduled.text
    meeting = str(scheduled.json()["meetingId"])
    done = await here.post(
        f"/meetings/{meeting}/done", lead, outcome="interested", next_action_at=later(days=2)
    )
    assert done.status_code == 200, done.text
    won = await here.move(lead, "won", amount=10000)
    assert won.status_code == 200, won.text
    return lead, meeting


def test_visit_metrics_personal_team_viewer_and_tenant_boundaries(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            admin_lead, _ = await completed_visit(here, "98760 31003")
            seller_lead, _ = await completed_visit(here, "98760 31004")
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(admin_lead))
                    .values(owner_person_id=here.setup.state.person_id)
                )
            # Real counted data in a second tenant must never contribute to these totals.
            async with world(postgres_harness, tmp_path) as elsewhere:
                await completed_visit(elsewhere, "98760 31005")
            viewer = await seed(here.setup.engine, tenant_id=here.tenant_id, role="viewer")
            viewer_token = await _session(here.setup, viewer)

            async def counts(scope: str | None, expected: int) -> None:
                params = {"period": "7"}
                if scope is not None:
                    params["scope"] = scope
                response = await here.client.get(f"{BASE}/reports/visits", params=params)
                assert response.status_code == 200, response.text
                assert response.json() == {
                    "period": "7",
                    "new_leads": expected,
                    "visits_done": expected,
                    "bookings": expected,
                }

            here.as_admin()
            await counts("team", 2)
            await counts("mine", 1)
            await counts(None, 2)
            here.as_seller()
            await counts("team", 1)
            await counts("mine", 1)
            here.client.cookies.set(here.setup.settings.session_cookie_name, viewer_token)
            await counts("team", 2)
            await counts(None, 2)
            await counts("mine", 0)
            invalid = await here.client.get(f"{BASE}/reports/visits?period=7&scope=bogus")
            assert invalid.status_code == 422

            # All three tiles keep the shared test/bin/merge exclusion boundaries.
            for excluded, restored in (
                ({"test_data": True}, {"test_data": False}),
                ({"binned_at": datetime.now(UTC)}, {"binned_at": None}),
                ({"merged_into_id": UUID(admin_lead)}, {"merged_into_id": None}),
            ):
                async with here.setup.sessions() as db, db.begin():
                    await db.execute(
                        update(Lead).where(Lead.id == UUID(seller_lead)).values(**excluded)
                    )
                await counts("team", 1)
                async with here.setup.sessions() as db, db.begin():
                    await db.execute(
                        update(Lead).where(Lead.id == UUID(seller_lead)).values(**restored)
                    )
            # An admin's unassigned creation is team work, not their owned lead.
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(seller_lead))
                    .values(owner_person_id=None, assigned_at=None)
                )
            here.as_admin()
            await counts("team", 2)
            await counts("mine", 1)

    run(exercise())


def test_calendar_read_access_viewer_seller_nonmember_and_cross_tenant(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead, meeting = await completed_visit(here, "98760 31006")
            path = f"{BASE}/meetings/{meeting}/calendar"
            # A normal seller can export their own meeting.
            assert (await here.client.get(path)).status_code == 200
            viewer = await seed(here.setup.engine, tenant_id=here.tenant_id, role="viewer")
            viewer_token = await _session(here.setup, viewer)
            other_seller = await seed(here.setup.engine, tenant_id=here.tenant_id, role="member")
            other_token = await _session(here.setup, other_seller)

            here.client.cookies.set(here.setup.settings.session_cookie_name, other_token)
            assert (await here.client.get(path)).status_code == 404
            here.client.cookies.set(here.setup.settings.session_cookie_name, viewer_token)
            assert (await here.client.get(f"{BASE}/leads/{lead}")).status_code == 200
            exported = await here.client.get(path)
            assert exported.status_code == 200, exported.text
            assert "Fictional Scoped Buyer" in exported.json()["ics"]
            assert "no-store" in exported.headers["cache-control"]
            # Calendar read access never grants a Viewer meeting write access.
            refused = await here.post(
                f"/meetings/{meeting}/not-held",
                lead,
                status="cancelled",
                step="interested",
                cancel_reason="buyer_unavailable",
                next_action_at=later(days=2),
            )
            assert refused.status_code == 403

            # Even an admin who may read the Bin cannot export a binned meeting.
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead).where(Lead.id == UUID(lead)).values(binned_at=datetime.now(UTC))
                )
            assert (await here.client.get(path)).status_code == 404
            here.as_admin()
            assert (await here.client.get(path)).status_code == 404
            async with here.setup.sessions() as db, db.begin():
                await db.execute(update(Lead).where(Lead.id == UUID(lead)).values(binned_at=None))

            # A valid workspace in another tenant cannot export the meeting ID.
            async with world(postgres_harness, tmp_path) as elsewhere:
                elsewhere.as_admin()
                assert (await elsewhere.client.get(path)).status_code == 404
                outsider = await seed(
                    elsewhere.setup.engine, tenant_id=elsewhere.tenant_id, role="viewer"
                )
                outsider_token = await _session(elsewhere.setup, outsider)
                elsewhere.client.cookies.set(
                    elsewhere.setup.settings.session_cookie_name, outsider_token
                )
                assert (await elsewhere.client.get(path)).status_code == 404

            # A signed-in person without membership in the selected workspace is refused.
            here.client.cookies.set(here.setup.settings.session_cookie_name, viewer_token)
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Membership)
                    .where(
                        Membership.tenant_id == here.tenant_id,
                        Membership.person_id == viewer.person_id,
                    )
                    .values(status="inactive", ended_at=datetime.now(UTC))
                )
            assert (await here.client.get(path)).status_code in (401, 403)

    run(exercise())
