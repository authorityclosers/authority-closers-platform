"""Real PostgreSQL: Home, the leakage report and a lead's page say one figure for every kind of
company, and money given back stays given back. Made-up leads, names and amounts only; each
expected figure is worked out by hand beside it."""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, update

from ac_platform.lead_desk.leakage import engine
from ac_platform.lead_desk.models import Lead, LeadDeskSettings
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, WRITE, World, world
from tests.database.test_lead_worth_postgresql import (
    LIST,
    amounts,
    month,
    pages,
    prices,
    refund,
    say,
)
from tests.database.test_leakage_report_postgresql import DAY, HOUR, NOW, loaded, written
from tests.database.test_one_sale_postgresql import sold

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def company(here: World, trade: str, branch: str | None = None, **money: Any) -> None:
    answers: dict[str, Any] = {"sells": {"state": "typed", "value": {"trade": trade}}}
    if branch:
        answers["closest"] = {"state": "typed", "value": {"branch": branch}}
    config = {"company_profile": {"answers": answers}, "revenue": money}
    async with here.setup.sessions() as db, db.begin():
        db.add(
            LeadDeskSettings(tenant_id=here.tenant_id, revision=1, config=config, updated_at=NOW)
        )


async def usual(here: World) -> dict[str, Any]:
    here.as_admin()
    one: dict[str, Any] = (await here.client.get(f"{BASE}/revenue/targets")).json()["one_sale"]
    return one


async def everywhere(here: World, leads: dict[UUID, int | None], stage: str = "new") -> None:
    """These are the open leads of the stage. Home's sum of them, each lead's page and the
    leakage report all say these figures."""
    one = (await usual(here))["amount"]
    page = await pages(here, test="none")
    own = page["stage_worth"].get(stage, {"leads": 0, "amount": 0})
    others = page["stage_counts"][stage] - own["leads"]
    assert page["stage_counts"][stage] == len(leads)
    if None in leads.values():
        assert one is None
        assert own["amount"] == sum(value or 0 for value in leads.values())
        assert others == sum(value is None for value in leads.values())
    else:
        assert own["amount"] + others * (one or 0) == sum(value or 0 for value in leads.values())
    paths = {path.lead_id: path.worth for path in (await loaded(here)).paths}
    for lead, expected in leads.items():
        said = (await here.detail(str(lead))).get("worth")
        # Left out: the company's one price says it.
        assert (said["amount"] if said else one) == expected
        assert (paths[lead] or one) == expected


async def report_says(here: World) -> tuple[Any, Any]:
    found = await loaded(here)
    values = engine.values_of(found.paths, found.rules)
    return values.overall, values.ends


def test_one_very_big_order_among_fifty_small_ones(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await company(here, "gym")
            async with written(here) as desk:
                for number in range(50):
                    await sold(desk, f"Fictional {number}", 329, NOW - (3 + number) * DAY)
                await sold(desk, "Fictional Big", 500_000, NOW - 2 * DAY)
                plain = await desk.lead("Fictional Plain", NOW - DAY, owner_person_id=desk.seller)
            # The average would be 10,126: no sale brought that. The middle of 51 is 329.
            one = await usual(here)
            assert (one["amount"], one["low"], one["high"]) == (329, 329, 500_000)
            assert await report_says(here) == (329, (329, 500_000))
            await everywhere(here, {plain: 329})

            # A seller sees what one sale is usually worth, and nobody else's single sale.
            here.as_seller()
            seen = (await here.client.get(f"{BASE}/revenue/targets")).json()["one_sale"]
            assert seen["amount"] == 329
            assert "low" not in seen and "high" not in seen
            worth = (await here.detail(str(plain)))["worth"]
            assert (worth["amount"], worth["low"], worth["high"]) == (329, None, None)
            team = await here.client.get(
                f"{BASE}/leads", params={"scope": "team", "offset": 100000, "worth": "1"}
            )
            assert team.status_code in (200, 403)
            if team.status_code == 200:
                assert team.json()["stage_counts"].get("new", 0) <= 1

    run(exercise())


def test_every_way_to_say_how_many(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await company(here, "gym", typical_deal=350)
            here.as_admin()
            for wrong in (
                [{"from": 0, "price": 300}],
                [{"from": 1, "price": 0}],
                [{"from": 1, "price": -5}],
                [{"from": 1, "price": 300}, {"from": 1, "price": 240}],
                [{"from": number, "price": 300} for number in range(1, 10)],
            ):
                assert (await prices(here, wrong)).status_code == 422
            # Out of order, with a gap from 25 to 99.
            assert (await prices(here, [LIST[2], LIST[0], LIST[1]])).status_code == 200
            asked = {
                "24": 24 * 300,
                "25": 25 * 240,
                "99": 99 * 240,
                "100": 100 * 200,
                "0": 350,
                "-5": 350,
                "25-30": 25 * 240,
                "30 to 25": 25 * 240,
                "50.0": 50 * 240,
                "2 dozen": 350,
                "50rs": 350,
                "5k": 350,
                # Ten times the last line and no more, until a person says it.
                "1000": 1_000 * 200,
                "1000000": 350,
                "not sure": 350,
            }
            leads: dict[UUID, int | None] = {}
            async with written(here) as desk:
                for number, (words, expected) in enumerate(asked.items()):
                    lead = await desk.lead(
                        f"Fictional {number}",
                        NOW - DAY,
                        owner_person_id=desk.seller,
                        payload={"Quantity": words},
                    )
                    leads[lead] = expected
            await everywhere(here, leads)

            # A person may say a million; less than one, or more, is refused.
            here.as_seller()
            lead = next(iter(leads))
            for wrong_number in (0, -5, 1_000_001):
                assert (await say(here, lead, pieces=wrong_number)).status_code == 422
            assert (await say(here, lead, pieces=1_000_000)).status_code == 200
            leads[lead] = 200_000_000
            await everywhere(here, leads)

    run(exercise())


def test_what_a_person_says_last_counts(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await company(here, "gym", typical_deal=350)
            here.as_admin()
            assert (await prices(here, LIST)).status_code == 200
            async with written(here) as desk:
                mine = {"owner_person_id": desk.seller}
                quoted = await desk.lead("Fictional Quoted", NOW - DAY, **mine)
                await desk.line(
                    quoted,
                    "result",
                    NOW - HOUR,
                    desk.seller,
                    price={"said": "quoted", "amount": 9_000},
                )
                filed = await desk.lead(
                    "Fictional Filed", NOW - DAY, payload={"May bring": "4,500"}, **mine
                )
                other = await desk.lead(
                    "Fictional Abroad", NOW - DAY, payload={"Deal value": "$500"}, **mine
                )
                less = await desk.lead(
                    "Fictional Less", NOW - DAY, payload={"Deal value": "-500"}, **mine
                )
            await everywhere(here, {quoted: 9_000, filed: 4_500, other: 350, less: 350})
            # After the quote they want 30, and the file's own figure is no longer right.
            here.as_seller()
            assert (await say(here, quoted, pieces=30)).json()["worth"]["by"] == "pieces"
            assert (await say(here, filed, pieces=50)).json()["worth"]["amount"] == 12_000
            await everywhere(here, {quoted: 7_200, filed: 12_000, other: 350, less: 350})
            # Taken off, the quote and the file say it again.
            here.as_seller()
            assert (await say(here, quoted)).json()["worth"]["amount"] == 9_000
            assert (await say(here, filed)).json()["worth"]["amount"] == 4_500

    run(exercise())


def test_a_broker_counts_what_he_earns(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await company(here, "property", "broker", typical_deal=160_000)
            here.as_admin()
            # A price of what he sells changes nothing.
            assert (await prices(here, [{"from": 1, "price": 8_000_000}])).status_code == 200
            async with written(here) as desk:
                for number, price in enumerate((900_000, 8_000_000, 8_000_000, 9_000_000, 30_000)):
                    await sold(desk, f"Fictional {number}", price, NOW - (3 + number) * DAY)
                lead = await desk.lead(
                    "Fictional Flat",
                    NOW - DAY,
                    owner_person_id=desk.seller,
                    payload={"Quantity": "2", "Deal value": "80,00,000"},
                )
                await desk.line(
                    lead,
                    "result",
                    NOW - HOUR,
                    desk.seller,
                    price={"said": "quoted", "amount": 8_000_000},
                )
            await everywhere(here, {lead: 160_000})
            assert await report_says(here) == (160_000, None)
            here.as_seller()
            assert (await say(here, lead, amount=200_000)).status_code == 200
            await everywhere(here, {lead: 200_000})

    run(exercise())


def test_a_school_with_three_courses(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await company(here, "gym")
            fees = {"Spoken English": 6_000, "Tally": 18_000, "Full Stack": 90_000}
            leads: dict[UUID, int | None] = {}
            async with written(here) as desk:
                mine = {"owner_person_id": desk.seller}
                for name, fee in fees.items():
                    for number in range(5):
                        ago = NOW - (3 + number) * DAY
                        await sold(desk, f"Fictional {name} {number}", fee, ago, interest=name)
                    # Each course at its own fee; one not named, at the middle of all: 18,000.
                    lead = await desk.lead(f"Fictional {name}", NOW - DAY, interest=name, **mine)
                    leads[lead] = fee
                leads[await desk.lead("Fictional Any", NOW - DAY, **mine)] = 18_000
            page = await pages(here, test="none")
            own = page["stage_worth"]["new"]
            others = page["stage_counts"]["new"] - own["leads"]
            assert own["amount"] + others * 18_000 == 6_000 + 18_000 + 90_000 + 18_000
            for lead, worth in leads.items():
                assert (await here.detail(str(lead)))["worth"]["amount"] == worth
            found = await loaded(here)
            values = engine.values_of(found.paths, found.rules)
            courses = {path.lead_id: path.course for path in found.paths}
            for lead, worth in leads.items():
                assert values.of(courses[lead]) == worth

    run(exercise())


def test_with_nothing_known_there_is_no_amount(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            async with written(here) as desk:
                mine = {"owner_person_id": desk.seller}
                plain = await desk.lead("Fictional Plain", NOW - DAY, **mine)
                quoted = await desk.lead("Fictional Quoted", NOW - DAY, **mine)
                await desk.line(
                    quoted,
                    "result",
                    NOW - HOUR,
                    desk.seller,
                    price={"said": "quoted", "amount": 9_000},
                )
            one = await usual(here)
            assert (one["amount"], one["source"]) == (None, None)
            await everywhere(here, {plain: None, quoted: 9_000})
            assert (await here.detail(str(plain)))["worth"]["by"] is None

    run(exercise())


def test_a_sale_taken_back_never_counts_again(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await company(here, "gym")
            async with written(here) as desk:
                lead = await sold(desk, "Fictional Buyer", 20_000, NOW - HOUR)
                for number in range(4):
                    await sold(desk, f"Fictional {number}", 300, NOW - (3 + number) * DAY)
            here.as_admin()
            assert (await usual(here))["sales"] == 5
            before = await month(here)
            assert (await refund(here, lead)).status_code == 200
            assert (await usual(here))["sales"] == 4
            assert await month(here) == (before[0] - 20_000, before[1] - 1, 0)

            # Won again without an amount, as a file or a merge may place it: its amount is
            # not set, and it is not the money that went back.
            async with here.setup.sessions.begin() as db:
                again_at = datetime.now(UTC)
                values = {"stage": "won", "stage_at": again_at, "next_action_at": None}
                await db.execute(update(Lead).where(Lead.id == lead).values(**values))
            page = await here.detail(str(lead))
            assert page["won_amount"] is None
            assert await month(here) == (before[0] - 20_000, before[1] - 1, 1)
            assert (await usual(here))["sales"] == 4
            report = {path.lead_id: path.amount for path in (await loaded(here)).paths}
            assert not report[lead]
            here.as_admin()
            assert (await refund(here, lead, amount=100)).status_code == 409

            # The second sale, a part of it back, then a part of the rest.
            again = await here.client.put(
                f"{BASE}/leads/{lead}/deal-amount",
                json={"command_id": str(uuid4()), "amount": 5_000},
                headers=WRITE,
            )
            assert again.status_code == 200, again.text
            assert await month(here) == (before[0] - 15_000, before[1], 0)
            assert (await refund(here, lead, amount=1_000)).json()["won_amount"] == 4_000
            assert (await refund(here, lead, amount=1_500)).json()["won_amount"] == 2_500
            assert (await refund(here, lead, amount=2_501)).status_code == 422
            assert await month(here) == (before[0] - 17_500, before[1], 0)
            # Nothing of the story is gone.
            assert await amounts(here, lead) == [140_000, 20_000, 5_000, 4_000, 2_500]

            # The second sale goes back too, and a third one counts as itself.
            assert (await refund(here, lead)).status_code == 200
            assert (await here.move(str(lead), "won", amount=700)).status_code == 200
            assert (await here.detail(str(lead)))["won_amount"] == 700
            assert await month(here) == (before[0] - 19_300, before[1], 0)

    run(exercise())


def test_two_people_saving_at_once(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await company(here, "gym")
            async with written(here) as desk:
                lead = await sold(desk, "Fictional Buyer", 10_000, NOW - HOUR)
                still = await desk.lead("Fictional Open", NOW - DAY, owner_person_id=desk.seller)
            here.as_admin()
            # The same refund twice at once is one; two different ones are two.
            key = str(uuid4())
            both = await asyncio.gather(*(refund(here, lead, key, amount=1_000) for _ in range(2)))
            assert [one.status_code for one in both] == [200, 200]
            assert (await here.detail(str(lead)))["won_amount"] == 9_000
            both = await asyncio.gather(*(refund(here, lead, amount=5_000) for _ in range(2)))
            assert sorted(one.status_code for one in both) == [200, 422]
            assert (await here.detail(str(lead)))["won_amount"] == 4_000

            both = await asyncio.gather(*(say(here, still, key + "", amount=800) for _ in range(1)))
            assert both[0].status_code == 409
            key = str(uuid4())
            both = await asyncio.gather(*(say(here, still, key, amount=800) for _ in range(2)))
            assert [one.status_code for one in both] == [200, 200]
            assert sum("worth" in line.data for line in await here.events(str(still))) == 1

            # Two price lists at once: the second is asked to look again.
            now = (await here.client.get(f"{BASE}/revenue/targets")).json()["revision"]
            lists = await asyncio.gather(
                *(
                    here.client.put(
                        f"{BASE}/revenue/prices",
                        json={"expected_revision": now, "prices": [{"from": 1, "price": price}]},
                        headers=WRITE,
                    )
                    for price in (300, 310)
                )
            )
            assert sorted(one.status_code for one in lists) == [200, 409]

    run(exercise())
