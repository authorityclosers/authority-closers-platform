"""The Performance page's read on PostgreSQL (owner and Dipak, 30 Oct 2026, Leads redesign
section 6 and Dipak's table): Inbound and Cold leads are measured apart, so an uploaded list
never moves an Inbound number; a seller sees their own, owners and admins the team."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, update

from ac_platform.lead_desk.models import Lead, LeadEvent
from ac_platform.lead_desk.store import CallRow, LeadDesk, Viewer
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def test_inbound_and_cold_are_measured_apart(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            inbound = await here.add("Fictional Effort Inbound", "98760 67031")
            cold = await here.add("Fictional Effort Cold", "98760 67032")
            other = await here.add("Fictional Effort Cold Two", "98760 67033")
            # Two leads from an uploaded list are Cold (the test's own rows).
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id.in_([UUID(cold), UUID(other)]))
                    .values(pipeline="cold")
                )
            # Calls from the app's Call button: 95 s away from the app on the Inbound lead
            # (an estimate, never talk time); nobody answered the Cold one.
            for lead_id, seconds in ((inbound, 95), (cold, 0)):
                placed = await here.client.post(
                    f"{BASE}/leads/{lead_id}/calls/phone",
                    json={"command_id": str(uuid4()), "duration_seconds": seconds},
                    headers=WRITE,
                )
                assert placed.status_code == 200, placed.text
            moved = await here.dispose(
                inbound,
                connected=True,
                stage="interested",
                follow_up_at=(datetime.now(UTC) + timedelta(days=1)).isoformat(),
            )
            assert moved.status_code == 200, moved.text

            mine = (await here.client.get(f"{BASE}/performance/sellers?days=1")).json()
            assert mine["team"] is False and len(mine["sellers"]) == 1
            own = mine["sellers"][0]
            assert own["person_id"] == str(here.seller.person_id)
            hot, cool = own["inbound"], own["cold"]
            # Its "We talked" alone connects nothing (3 Nov 2026): unknown, not reached.
            assert (hot["attempted"], hot["connected"], hot["talk_seconds"]) == (1, 0, 0)
            assert (hot["unknown"], hot["talk_estimated_seconds"]) == (1, 0)
            assert (hot["reached"], hot["interested"], hot["worked_interested"]) == (0, 1, 1)
            assert hot["first_call_minutes"] is not None
            assert (cool["attempted"], cool["connected"], cool["leads_attempted"]) == (1, 0, 1)
            # Both Cold leads are still in the first stage, as Leads counts Unworked (a call
            # nobody answered and no answer after it leaves a lead there; ph1-31, 1 Nov 2026);
            # coverage's whole is both Cold leads.
            assert (cool["backlog"], cool["eligible"]) == (2, 2)
            # First-call speed is Inbound's only: a list's import time says nothing.
            assert cool["first_call_minutes"] is None
            assert mine["inbound"] == hot and mine["cold"] == cool

            here.as_admin()
            team = (await here.client.get(f"{BASE}/performance/sellers?days=1")).json()
            assert team["team"] is True
            assert (team["inbound"]["attempted"], team["cold"]["attempted"]) == (1, 1)
            assert str(here.seller.person_id) in {seller["person_id"] for seller in team["sellers"]}
            refused = await here.client.get(f"{BASE}/performance/sellers?days=3")
            assert refused.status_code == 422

    run(exercise())


def test_a_lead_is_in_the_whole_once_open_or_called(postgres_harness: Any, tmp_path: Path) -> None:
    """Contact coverage's whole is a seller's open leads and the ones they called that are
    closed, or someone else's, by now: each once, for a seller and for the team."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            now = datetime(2026, 11, 4, 12, tzinfo=UTC)
            other = await seed(here.setup.engine, tenant_id=here.tenant_id, role="member")
            mine, late, quiet, lost, theirs = [
                UUID(await here.add(f"Fictional Whole {n}", f"98760 6704{n}")) for n in range(1, 6)
            ]
            async with here.setup.sessions() as db, db.begin():
                for lead, values in (
                    (mine, {"stage": "new", "next_action_at": None}),
                    (late, {"stage": "interested", "next_action_at": now - timedelta(hours=3)}),
                    (quiet, {"stage": "new", "next_action_at": now + timedelta(days=2)}),
                    (lost, {"stage": "lost", "next_action_at": None}),
                    (theirs, {"stage": "new", "owner_person_id": other.person_id}),
                ):
                    owner = {"owner_person_id": here.seller.person_id, **values}
                    await db.execute(update(Lead).where(Lead.id == lead).values(**owner))
                for n, lead in enumerate((mine, mine, late, lost, theirs)):
                    db.add(
                        LeadEvent(
                            id=uuid4(),
                            tenant_id=here.tenant_id,
                            lead_id=lead,
                            kind="call",
                            actor_person_id=here.seller.person_id,
                            data={"via": "phone", "direction": "outgoing", "duration_seconds": 0},
                            created_at=now - timedelta(minutes=30 + n),
                        )
                    )
            async with here.setup.sessions() as db, db.begin():
                viewer = Viewer(
                    here.setup.state.person_id, here.tenant_id, "admin", "Fictional Admin"
                )
                seen = await LeadDesk(db, viewer, now=now).effort(1)
            rows = {row.person_id: row.inbound for row in seen.sellers}
            own, hers = rows[here.seller.person_id], rows[other.person_id]
            # Three open leads of their own, one lost and one of a colleague's.
            assert (own.leads_attempted, own.eligible, own.backlog, own.late) == (4, 5, 2, 1)
            assert (hers.leads_attempted, hers.eligible, hers.backlog, hers.late) == (0, 1, 1, 0)
            whole = seen.inbound
            assert (whole.leads_attempted, whole.eligible, whole.backlog, whole.late) == (
                4,
                5,
                3,
                1,
            )

    run(exercise())


def test_a_quarters_dials_are_all_matched_with_their_answers(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """The calls report covers 92 days: its dials' leads are asked about in parts, so any
    number of them is read, and an answer still finds its dial."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Quarter", "98760 67091")
            answered = await here.dispose(
                lead,
                connected=True,
                stage="interested",
                follow_up_at=(datetime.now(UTC) + timedelta(days=1)).isoformat(),
            )
            assert answered.status_code == 200, answered.text
            now = datetime.now(UTC)
            seller = here.seller.person_id
            dials = [CallRow(uuid4(), seller, uuid4(), now, {}) for _ in range(66_000)]
            theirs = CallRow(uuid4(), seller, UUID(lead), now, {})
            async with here.setup.sessions() as db:
                desk = LeadDesk(
                    db,
                    Viewer(
                        person_id=seller, tenant_id=here.tenant_id, role="member", name="Seller"
                    ),
                )
                assert await desk._dials_talked([*dials, theirs]) == {theirs.event_id: True}

    run(exercise())
