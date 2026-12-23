"""Leads given out by a rule can be taken back for the rest of the day (bulk_jobs.given_out):
a seller's late follow-ups handed over go back with their next call and their tasks; a lead
the new seller worked on, or one that moved on, stays where it is and is counted; only who
leads the team may do it, once, on the same day."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, func, select, update

from ac_platform.audit.models import AuditEvent
from ac_platform.audit.service import verify_audit_chain
from ac_platform.lead_desk import bulk_jobs
from ac_platform.lead_desk.models import Lead, LeadTask
from ac_platform.product_updates.models import Notification
from ac_platform.tenancy.models import Membership
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_account_library_postgresql import _session
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, World, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def late_lead(here: World, name: str, phone: str, due: datetime) -> str:
    lead = await here.add(name, phone)
    here.as_seller()
    made = await here.client.post(
        f"{BASE}/leads/{lead}/tasks",
        json={
            "command_id": str(uuid4()),
            "kind": "call_back",
            "starts_at": (datetime.now(UTC) + timedelta(hours=1)).isoformat(),
        },
        headers=WRITE,
    )
    assert made.status_code == 200, made.text
    async with here.setup.sessions() as db, db.begin():
        await db.execute(update(Lead).where(Lead.id == UUID(lead)).values(next_action_at=due))
        await db.execute(
            update(LeadTask).where(LeadTask.lead_id == UUID(lead)).values(starts_at=due)
        )
    return lead


async def stand(here: World, lead: str) -> tuple[UUID | None, datetime | None, set[UUID | None]]:
    """Who has the lead, its next call, and who has its open tasks."""
    async with here.setup.sessions() as db:
        row = (
            await db.execute(
                select(Lead.owner_person_id, Lead.next_action_at).where(Lead.id == UUID(lead))
            )
        ).one()
        tasks = await db.scalars(
            select(LeadTask.owner_person_id).where(LeadTask.lead_id == UUID(lead))
        )
        return row[0], row[1], set(tasks)


async def hand_over(here: World, leads: list[str], to: list[UUID]) -> dict[str, Any]:
    here.as_admin()
    request = str(uuid4())
    done = await here.client.post(
        f"{BASE}/leads/distribute",
        json={
            "command_id": request,
            "lead_ids": leads,
            "rule": "even",
            "sellers": [str(person) for person in to],
            "spread_all": True,
            "preview": False,
        },
        headers=WRITE,
    )
    assert done.status_code == 200, done.text
    return {**done.json(), "id": request}


def test_late_follow_ups_handed_over_go_back(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            tenant = here.tenant_id
            had = here.seller.person_id
            due = datetime.now(UTC).replace(microsecond=0) - timedelta(days=2)
            leads = [
                await late_lead(here, f"Fictional Late {n}", f"98760 71{n:03d}", due)
                for n in range(4)
            ]
            back, called, moved_on, plain = leads
            other = await seed(here.setup.engine, tenant_id=tenant, role="member")
            third = await seed(here.setup.engine, tenant_id=tenant, role="member")
            other_token = await _session(here.setup, other)
            given = await hand_over(here, leads, [other.person_id])
            assert given["moved"] == 4
            until = datetime.fromisoformat(given["undo_until"])
            assert datetime.now(UTC) < until <= datetime.now(UTC) + timedelta(days=1)
            assert await stand(here, back) == (other.person_id, due, {other.person_id})

            # The seller's page finds it; another seller's page does not.
            path = f"{BASE}/leads/bulk-jobs"
            mine = (await here.client.get(f"{path}?given_from={had}")).json()["jobs"]
            assert [(job["job_id"], job["changed"], job["undoable"]) for job in mine] == [
                (given["id"], 4, True)
            ]
            assert mine[0]["from_person_id"] == str(had)
            assert (await here.client.get(f"{path}?given_from={third.person_id}")).json()[
                "jobs"
            ] == []

            # The new seller calls one; a second goes on to somebody else.
            here.client.cookies.set(here.setup.settings.session_cookie_name, other_token)
            note = await here.client.post(
                f"{BASE}/leads/{called}/notes",
                json={"command_id": str(uuid4()), "note": "Spoke, wants the price"},
                headers=WRITE,
            )
            assert note.status_code == 200, note.text
            refused = await here.client.post(f"{path}/{given['id']}/undo", json={}, headers=WRITE)
            assert refused.status_code == 403
            await hand_over(here, [moved_on], [third.person_id])

            here.as_admin()
            async with here.setup.sessions() as db:
                lines = await db.scalar(
                    select(func.count()).where(
                        Notification.tenant_id == tenant, Notification.person_id == had
                    )
                )
            undone = await here.client.post(f"{path}/{given['id']}/undo", json={}, headers=WRITE)
            assert undone.status_code == 200, undone.text
            assert (undone.json()["restored"], undone.json()["skipped"]) == (2, 2)
            for lead in (back, plain):
                assert await stand(here, lead) == (had, due, {had})
            assert (await stand(here, called))[0] == other.person_id
            assert (await stand(here, moved_on))[0] == third.person_id
            # A second tap answers the same and moves nothing.
            again = await here.client.post(f"{path}/{given['id']}/undo", json={}, headers=WRITE)
            assert again.json() == undone.json()
            job = (await here.client.get(f"{path}?given_from={had}")).json()["jobs"]
            seen = next(item for item in job if item["job_id"] == given["id"])
            assert (seen["undoable"], seen["restored"]) == (False, 2)
            async with here.setup.sessions() as db:
                # No "is your lead now" for each lead that came back.
                assert lines == await db.scalar(
                    select(func.count()).where(
                        Notification.tenant_id == tenant, Notification.person_id == had
                    )
                )
                assert (await verify_audit_chain(db, tenant)).valid

    run(exercise())


def test_what_cannot_go_back_stays(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            tenant = here.tenant_id
            had = here.seller.person_id
            due = datetime.now(UTC).replace(microsecond=0) - timedelta(days=1)
            first = await late_lead(here, "Fictional Gone", "98760 72001", due)
            other = await seed(here.setup.engine, tenant_id=tenant, role="member")
            given = await hand_over(here, [first], [other.person_id])
            path = f"{BASE}/leads/bulk-jobs"

            # Whoever had it works here no more: it stays with somebody who does.
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Membership)
                    .where(Membership.tenant_id == tenant, Membership.person_id == had)
                    .values(status="inactive", ended_at=datetime.now(UTC))
                )
            undone = await here.client.post(f"{path}/{given['id']}/undo", json={}, headers=WRITE)
            assert undone.status_code == 200, undone.text
            assert (undone.json()["restored"], undone.json()["skipped"]) == (0, 1)
            assert (await stand(here, first))[0] == other.person_id

            # Over with the day.
            third = await seed(here.setup.engine, tenant_id=tenant, role="member")
            real = bulk_jobs.day_end
            bulk_jobs.day_end = lambda now: now  # type: ignore[assignment]
            try:
                late = await hand_over(here, [first], [third.person_id])
            finally:
                bulk_jobs.day_end = real
            closed = await here.client.post(f"{path}/{late['id']}/undo", json={}, headers=WRITE)
            assert closed.status_code == 409
            assert "earlier day" in closed.json()["detail"]
            async with here.setup.sessions() as db:
                assert (
                    await db.scalar(
                        select(func.count()).where(
                            AuditEvent.tenant_id == tenant,
                            AuditEvent.action == bulk_jobs.APPLIED,
                        )
                    )
                    == 2
                )

    run(exercise())


def test_the_day_ends_at_midnight_in_india_and_never_at_once() -> None:
    morning = datetime(2030, 1, 10, 4, 0, tzinfo=UTC)
    assert bulk_jobs.day_end(morning) == datetime(2030, 1, 10, 18, 30, tzinfo=UTC)
    late = datetime(2030, 1, 10, 18, 25, tzinfo=UTC)
    assert bulk_jobs.day_end(late) == late + timedelta(minutes=30)
