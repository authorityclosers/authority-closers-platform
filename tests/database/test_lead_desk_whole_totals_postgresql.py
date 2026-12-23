"""A total is of every row: a team's calls, moves and leads all count, however many there are.

The made-up teams here are small, so a page of rows is made smaller still."""

from __future__ import annotations

from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine

from ac_platform.lead_desk import reports, revenue, store
from ac_platform.lead_desk.models import Lead, LeadEvent
from ac_platform.lead_desk.store import LeadDesk, Viewer
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import ROOT, world

LEADS = 5
TALK = {"via": "phone", "direction": "outgoing", "connected": True, "duration_seconds": 30}


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


@pytest.fixture(autouse=True)
def two_rows_at_a_time(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(store, "CALL_ROWS", 2)
    monkeypatch.setitem(cast(Any, LeadDesk._call_rows).__kwdefaults__, "limit", 2)
    monkeypatch.setattr(revenue, "AT_A_TIME", 2, raising=False)


@asynccontextmanager
async def team(harness: Any, tmp_path: Path) -> AsyncIterator[tuple[Any, Any, list[UUID], Any]]:
    """An owner's desk over a seller with five leads; ``wrote`` adds a line to one's history."""
    async with world(harness, tmp_path) as here:
        leads = [
            UUID(await here.add(f"Fictional Whole {n}", f"98760 8200{n}")) for n in range(LEADS)
        ]
        async with here.setup.sessions() as db, db.begin():
            now = datetime.now(UTC)
            owner = Viewer(here.setup.state.person_id, here.tenant_id, "admin", "Fictional Owner")

            def wrote(lead: UUID, kind: str, data: dict[str, Any], ago: timedelta) -> None:
                db.add(
                    LeadEvent(
                        id=uuid4(),
                        tenant_id=here.tenant_id,
                        lead_id=lead,
                        kind=kind,
                        actor_person_id=here.seller.person_id,
                        data=data,
                        created_at=now - ago,
                    )
                )

            yield here, LeadDesk(db, owner, now=now), leads, wrote


def test_every_call_of_a_period_counts(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with team(postgres_harness, tmp_path) as (here, desk, leads, wrote):
            for n, lead in enumerate(leads):
                # Three of them at one moment, across two pages; and the month before.
                wrote(lead, "call", TALK, timedelta(days=2 if n < 3 else n))
                wrote(lead, "call", TALK, timedelta(days=35 + n))
            await desk.db.flush()
            seller = here.seller.person_id

            month = await desk.effort(30)
            mine = next(row for row in month.sellers if row.person_id == seller).inbound
            assert (mine.attempted, mine.connected, mine.talk_seconds) == (LEADS, LEADS, 150)
            assert mine.leads_attempted == mine.reached == LEADS

            result = await desk.performance(30)
            assert (result.current.calls, result.previous.calls) == (LEADS, LEADS)
            assert next(row for row in result.sellers if row.person_id == seller).calls == LEADS

            quarter = await desk.pipeline_report(days=90)
            row = next(row for row in quarter.sellers if row.key == str(seller))
            assert (row.calls, row.connected_calls, row.talk_seconds) == (10, 10, 300)

            rates = await revenue._counts(
                desk, desk.now - revenue.LOOKBACK, desk.now + timedelta(seconds=1)
            )
            assert (rates.calls, rates.connected) == (10, 10)

    run(exercise())


def test_every_lead_and_move_of_a_period_counts(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(reports, "MAX_LEADS", 2, raising=False)
    monkeypatch.setattr(revenue, "EVENT_ROWS", 2, raising=False)

    async def exercise() -> None:
        async with team(postgres_harness, tmp_path) as (here, desk, leads, wrote):
            for n, lead in enumerate(leads):
                row = await desk.db.get_one(Lead, lead)
                row.first_contact_at = row.created_at + timedelta(minutes=10 * (n + 1))
                wrote(lead, "stage", {"stage": "interested", "from_stage": "new"}, timedelta())
                wrote(lead, "meeting", {"action": "scheduled"}, timedelta())
            await desk.db.flush()

            month = await desk.effort(30)
            mine = next(row for row in month.sellers if row.person_id == here.seller.person_id)
            assert (mine.inbound.interested, mine.inbound.meetings) == (LEADS, LEADS)
            # The middle one of 10, 20, 30, 40 and 50 minutes.
            assert mine.inbound.first_call_minutes == 30
            assert (await desk.team()).first_call_minutes == 30

            report = await desk.pipeline_report(days=30)
            assert report.total == sum(stage.count for stage in report.stages) == LEADS

            rates = await revenue._counts(
                desk, desk.now - revenue.LOOKBACK, desk.now + timedelta(seconds=1)
            )
            assert (rates.interested, rates.meetings) == (LEADS, LEADS)

    run(exercise())
