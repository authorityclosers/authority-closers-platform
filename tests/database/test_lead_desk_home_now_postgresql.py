"""Real PostgreSQL: what the team's Home is told about the company before it picks its picture
(26 Dec 2026). Fictional people and amounts only."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, update

from ac_platform.lead_desk import home_now
from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.models import Lead, LeadDealAmount, LeadEvent
from ac_platform.lead_desk.store import LeadDesk, Viewer
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, world

NOW = datetime(2026, 12, 18, 10, 0, tzinfo=UTC)
NOBODY = {"called": False, "leads": 0, "open": 0, "waiting": 0, "warm": 0, "sold": 0}


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def lead(tenant: UUID, name: str, stage: str = "new", **extra: Any) -> Lead:
    return Lead(
        id=extra.pop("id", None) or uuid4(),
        tenant_id=tenant,
        revision=1,
        source="manual",
        payload={"name": name},
        name=name,
        phone=f"+9198760{uuid4().int % 100000:05d}",
        stage=stage,
        attempts=0,
        calls=0,
        repeats=0,
        test_data=extra.pop("test_data", False),
        created_at=extra.pop("created_at", NOW),
        updated_at=NOW,
        **extra,
    )


def deal(tenant: UUID, of: Lead, amount: int, won_at: datetime) -> LeadDealAmount:
    return LeadDealAmount(
        id=uuid4(),
        tenant_id=tenant,
        lead_id=of.id,
        amount=amount,
        currency="INR",
        won_at=won_at,
        side="inbound",
        created_at=won_at,
    )


def test_a_company_from_its_first_minute_to_more_sales_than_steps(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            tenant = here.tenant_id
            other = (await seed(here.setup.engine)).tenant_id
            admin = Viewer(here.setup.state.person_id, tenant, "admin", "Fictional Admin")

            async def read() -> home_now.HomeNow:
                async with here.setup.sessions() as db:
                    return await home_now.home_now(LeadDesk(db, admin, now=NOW))

            # Signed up a minute ago; another company's leads and a test lead are not ours.
            async with here.setup.sessions() as db, db.begin():
                theirs = lead(other, "Other Company", "won")
                tried = lead(tenant, "Test Person", test_data=True)
                db.add_all([theirs, tried])
                await db.flush()
                db.add(deal(other, theirs, 900000, NOW))
                # Trying the phone on a test lead is not the company's first call.
                db.add(
                    LeadEvent(
                        id=uuid4(),
                        tenant_id=tenant,
                        lead_id=tried.id,
                        kind="call",
                        actor_person_id=here.seller.person_id,
                        data={"via": "phone", "direction": "outgoing", "duration_seconds": 9},
                        created_at=NOW - timedelta(hours=1),
                    )
                )
            start = await read()
            assert start.model_dump(include=set(NOBODY)) == NOBODY
            assert (start.sellers, start.trade, start.sales) == (2, None, ())
            assert start.since is not None
            assert [day.day for day in start.week] == [
                date(2026, 12, 12) + timedelta(days=n) for n in range(7)
            ]
            assert not any(day.calls or day.leads or day.won for day in start.week)

            # One lead waits; a second one was called, talked to and bought.
            waits = lead(tenant, "Asha Example")
            bought = lead(tenant, "Ravi Example", "won", created_at=NOW - timedelta(days=2))
            async with here.setup.sessions() as db, db.begin():
                db.add_all([waits, bought])
                await db.flush()
                for days, seconds in ((2, 60), (1, 0), (1, 45)):
                    db.add(
                        LeadEvent(
                            id=uuid4(),
                            tenant_id=tenant,
                            lead_id=bought.id,
                            kind="call",
                            actor_person_id=here.seller.person_id,
                            data={
                                "via": "phone",
                                "direction": "outgoing",
                                "duration_seconds": seconds,
                            },
                            created_at=NOW - timedelta(days=days),
                        )
                    )
                db.add(deal(tenant, bought, 40000, NOW - timedelta(days=1)))
                # Last month's sale is no step of this month.
                old = lead(tenant, "Old Buyer", "won", created_at=NOW - timedelta(days=60))
                db.add(old)
                await db.flush()
                db.add(deal(tenant, old, 70000, NOW - timedelta(days=40)))
            going = await read()
            assert (going.leads, going.open, going.waiting) == (3, 1, 1)
            assert (going.called, going.warm, going.sold) == (True, 2, 2)
            assert [(sale.name, sale.day, sale.amount) for sale in going.sales] == [
                ("Ravi Example", date(2026, 12, 17), 40000)
            ]
            by_day = {day.day.day: day for day in going.week}
            assert (by_day[16].calls, by_day[16].connected, by_day[16].leads) == (1, 1, 1)
            assert (by_day[17].calls, by_day[17].connected, by_day[17].won) == (2, 1, 1)
            assert (by_day[18].calls, by_day[18].leads) == (0, 1)
            # Two phones at once are told the same.
            assert await asyncio.gather(read(), read()) == [going, going]

            # Archived, it waits for nobody; it was here all the same.
            async with here.setup.sessions() as db, db.begin():
                await db.execute(update(Lead).where(Lead.id == waits.id).values(archived_at=NOW))
            put_away = await read()
            assert (put_away.leads, put_away.open, put_away.waiting) == (3, 0, 0)

            # More sales than steps: the month's own days say it, by no name.
            async with here.setup.sessions() as db, db.begin():
                more = [lead(tenant, f"Buyer {n}", "won") for n in range(home_now.SALES)]
                db.add_all(more)
                await db.flush()
                db.add_all(deal(tenant, one, 50000, NOW - timedelta(days=3)) for one in more)
            assert (await read()).sales == ()

    run(exercise())


def test_only_those_who_see_the_team_and_a_busy_week_is_left_out(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.as_seller()
            refused = await here.client.get(f"{BASE}/home/now")
            assert refused.status_code == 403
            assert "leads" not in refused.json()
            here.as_admin()
            told = await here.client.get(f"{BASE}/home/now")
            assert told.status_code == 200, told.text
            assert told.headers["cache-control"].startswith("private")
            assert (told.json()["schema"], told.json()["leads"]) == ("lead-desk/1", 0)
            assert told.json()["week"][-1]["day"] == datetime.now(IST).date().isoformat()
            assert (await here.client.get(f"{BASE}/home/now?x=1")).status_code == 422
            here.client.cookies.clear()
            assert (await here.client.get(f"{BASE}/home/now")).status_code in (401, 403)

            called = lead(here.tenant_id, "Busy Example")
            async with here.setup.sessions() as db, db.begin():
                db.add(called)
                await db.flush()
                db.add_all(
                    LeadEvent(
                        id=uuid4(),
                        tenant_id=here.tenant_id,
                        lead_id=called.id,
                        kind="call",
                        actor_person_id=here.seller.person_id,
                        data={"via": "phone", "direction": "outgoing", "duration_seconds": 5},
                        created_at=datetime.now(UTC) - timedelta(minutes=n),
                    )
                    for n in range(3)
                )
            monkeypatch.setattr(home_now, "WEEK_CALLS", 2)
            here.as_admin()
            busy = (await here.client.get(f"{BASE}/home/now")).json()
            assert busy["week"] == [] and busy["called"] is True

    run(exercise())
