"""Real PostgreSQL: Home, a month's target and the leakage report count one sale at one figure,
and no test lead is in it. Fictional leads and amounts only."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import datetime
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine

from ac_platform.lead_desk.leakage import engine
from ac_platform.lead_desk.models import LeadDealAmount, LeadDeskSettings
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, WRITE, World, world
from tests.database.test_leakage_report_postgresql import DAY, HOUR, NOW, Desk, loaded, written

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def sold(desk: Desk, name: str, amount: int, at: datetime, **fields: Any) -> UUID:
    lead = await desk.lead(name, at - DAY, owner_person_id=desk.seller, **fields)
    await desk.stage(lead, "won", at)
    # A slip of the finger first: the newest amount stands.
    for value, made in ((amount * 7, at), (amount, at + HOUR)):
        desk.db.add(
            LeadDealAmount(
                id=uuid4(),
                tenant_id=desk.tenant_id,
                lead_id=lead,
                amount=value,
                currency="INR",
                won_at=at,
                credited_person_id=desk.seller,
                side="cold" if fields.get("pipeline") == "cold" else "inbound",
                created_at=made,
            )
        )
    await desk.db.flush()
    return lead


async def shown(here: World) -> dict[str, Any]:
    here.as_admin()
    answer = await here.client.get(f"{BASE}/revenue/targets")
    assert answer.status_code == 200, answer.text
    one: dict[str, Any] = answer.json()["one_sale"]
    return one


async def report(here: World) -> tuple[float | None, str | None, int]:
    found = await loaded(here)
    values = engine.values_of(found.paths, found.rules)
    return values.overall, values.source, values.deals


async def takes(here: World) -> int | None:
    here.as_admin()
    needs = (await here.client.get(f"{BASE}/revenue", params={"scope": "team"})).json()["needs"]
    return needs["average_deal"] if needs else None


def sale(amount: int | None, source: str | None, **more: Any) -> dict[str, Any]:
    """What Home is told of one sale, where the company has not said what it sells."""
    usual = {"sales": 0, "can_type": True, "stays": True, "earned": False}
    return {"amount": amount, "source": source, **usual, **more}


async def sells(here: World, trade: str, branch: str | None = None) -> None:
    answers: dict[str, Any] = {"sells": {"state": "typed", "value": {"trade": trade}}}
    if branch:
        answers["closest"] = {"state": "typed", "value": {"branch": branch}}
    async with here.setup.sessions() as db, db.begin():
        row = await db.get(LeadDeskSettings, here.tenant_id)
        assert row is not None
        row.config = {**row.config, "company_profile": {"answers": answers}}


def test_every_place_counts_one_sale_at_one_figure(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            month = (await here.client.get(f"{BASE}/revenue/targets")).json()["month"]
            target = await here.client.put(
                f"{BASE}/revenue/targets",
                json={"command_id": str(uuid4()), "month": month, "organisation": 90_000_000},
                headers=WRITE,
            )
            assert target.status_code == 200, target.text
            assert await shown(here) == sale(None, None)

            async with written(here) as desk:
                # None of these is a sale of the company.
                await sold(desk, "Test Asha", 9_000_000, NOW - 2 * DAY, test_data=True)
                await sold(desk, "<test lead: dummy data>", 9_000_000, NOW - 2 * DAY)
                await sold(desk, "Binned Asha", 9_000_000, NOW - 2 * DAY, binned_at=NOW)
                back = await sold(desk, "Taken Back", 9_000_000, NOW - 2 * DAY)
                await desk.stage(back, "follow_up", NOW - DAY)
                # Two long ago, two lately.
                for number in range(4):
                    ago = (300 if number < 2 else 9 + number) * DAY
                    await sold(desk, f"Fictional {number}", 40_000, NOW - ago)
            assert await shown(here) == sale(40_000, "few", sales=4)
            assert await report(here) == (None, None, 4)
            assert await takes(here) == 40_000

            # What the company typed goes before so few.
            settings = await here.client.put(
                f"{BASE}/revenue/settings",
                json={
                    "expected_revision": (await here.client.get(f"{BASE}/revenue/targets")).json()[
                        "revision"
                    ],
                    "sellers_set_own": True,
                    "typical_deal": 70_000,
                },
                headers=WRITE,
            )
            assert settings.status_code == 200, settings.text
            assert settings.json()["one_sale"]["amount"] == 70_000
            assert await report(here) == (70_000, "typical", 4)
            assert await takes(here) == 70_000

            # The fifth sale, on a cold lead. The company has not said what it sells, so these
            # may be prices and not what it earns: what it typed counts on, everywhere.
            async with written(here) as desk:
                await sold(desk, "Fictional Cold", 90_000, NOW - 3 * DAY, pipeline="cold")
            assert await shown(here) == sale(70_000, "typed")
            assert await report(here) == (70_000, "typical", 5)
            assert await takes(here) == 70_000

            # It earns the whole sale: from now on the sales themselves say it.
            await sells(here, "gym")
            assert await shown(here) == sale(50_000, "own", sales=5, can_type=False, stays=False)
            assert await report(here) == (50_000, "own", 5)
            assert await takes(here) == 50_000

            # Five lately: older ones are out of it everywhere.
            async with written(here) as desk:
                for number in range(2):
                    await sold(desk, f"Fictional new {number}", 60_000, NOW - (4 + number) * DAY)
            # 90,000 + 2 x 60,000 + 2 x 40,000 over five.
            assert (await shown(here))["amount"] == 58_000
            assert await report(here) == (58_000, "own", 5)
            assert await takes(here) == 58_000

            # A broker: his Won amounts are the price of the flat, he earns what he typed.
            await sells(here, "property", "broker")
            assert await shown(here) == sale(70_000, "typed", earned=True)
            assert (await report(here))[:2] == (70_000, "typical")
            assert await takes(here) == 70_000

    run(exercise())
