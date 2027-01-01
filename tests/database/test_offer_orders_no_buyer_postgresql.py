"""Money of somebody in a list that is not Sales, by an offer or a link, on PostgreSQL: it stays on
their own page, is in no number and earns nobody commission, and back in Sales it counts as if they
had never left. It rings all the same, as money and never as a sale. Made-up people."""

from __future__ import annotations

from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import select

from ac_platform.lead_desk import paid_push
from ac_platform.lead_desk.models import LeadDeskSettings
from tests.database import test_company_razorpay_postgresql as rp
from tests.database.test_commission_profit_postgresql import of_profit, spend, wants
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import World, world
from tests.database.test_lists_no_buyers_postgresql import stands_in
from tests.database.test_money_links_merged_postgresql import (  # noqa: F401
    earned,
    left,
    razorpay,
)
from tests.database.test_money_to_collect_postgresql import ask
from tests.database.test_offer_orders_merged_postgresql import BOOK, HALF, opened
from tests.database.test_paid_push_postgresql import (
    boss,
    desk_of,
    got_paid,
    lines,
    owes,
    phones,
    pushes,
    titles,
    win,
)
from tests.database.test_whatsapp_budget_postgresql import postgres_harness  # noqa: F401


async def opens_to(here: World, person: UUID) -> None:
    """The lists that are not Sales are open to this person too."""
    async with here.setup.sessions() as db, db.begin():
        row = await db.scalar(
            select(LeadDeskSettings)
            .where(LeadDeskSettings.tenant_id == here.tenant_id)
            .with_for_update()
        )
        assert row is not None
        lists = {key: {**one, "people": [str(person)]} for key, one in row.config["lists"].items()}
        row.config = {**row.config, "lists": lists}


async def page(here: World) -> tuple[float, float]:
    found = await ask(here, "GET", "")
    return found["total"], found["came_in"]


@pytest.mark.parametrize("of", ["received", "profit"])
def test_an_order_leaves_sales_and_comes_back(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
    of: str,
) -> None:
    half, less, whole = (497.5, 397.5, 895.0) if of == "received" else (247.5, 197.75, 445.25)

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            hook = await opened(here, tmp_path, razorpay)
            lead = await here.add("Fictional Asha 95", "+919811600095")
            if of == "profit":
                await of_profit(here)
                here.as_admin()
                await spend(here, BOOK, [(1, 100)])
                here.as_seller()
                await wants(here, lead, BOOK, 50)
            first = razorpay.pay(await rp.offered(here, lead, 50, HALF))
            await hook.says(first)
            assert await page(here) == (HALF, HALF)
            assert await earned(here) == half
            assert len(await titles(here)) == 1
            await phones(here)

            async def goes(purpose: str | None) -> None:
                await stands_in(here.setup, here.tenant_id, lead, purpose)

            await goes("partners")
            assert await page(here) == (0, 0) and await earned(here) == 0
            assert await left(here, lead) == HALF
            # What came in before still goes to the owner's phone; the seller sees them no more.
            assert [alert.person_id for alert in await pushes(here)] == [boss(here)]
            # Money goes back and comes in while they are no buyer.
            await hook.says(razorpay.refund(rp.payment_of(first), 100_000))
            assert await earned(here) == 0
            await goes(None)
            assert await earned(here) == less
            await goes("suppliers")
            rest = razorpay.pay((await rp.link(here, lead, HALF))["link_id"])
            await hook.says(rest)
            assert await page(here) == (0, 0) and await earned(here) == 0
            assert await left(here, lead) == 0
            assert await titles(here) == ["₹4,975 received"] * 2
            await goes(None)
            assert await page(here) == (0, 2 * HALF - 1000)
            assert await earned(here) == whole

    run(exercise())


def test_money_rings_from_whoever_pays_and_is_a_sale_only_in_sales(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            hook = await opened(here, tmp_path, razorpay)
            await phones(here)
            seller = here.seller.person_id
            here.as_seller()
            buyer = await here.add("Fictional Asha 96", "+919811600096")
            other = await here.add("Fictional Ravi 96", "+919811700096")
            link = (await rp.link(here, other, 300))["link_id"]
            here.as_admin()
            # Sold a moment ago, then they are put with the partners: their money is news by itself.
            await win(here, other, 300)
            assert await titles(here, seller) == ["You won ₹300"]
            await stands_in(here.setup, here.tenant_id, other, "partners")
            assert await pushes(here) == []
            await hook.says(razorpay.pay(link))
            (line,) = await lines(here)
            assert line.title == "₹300 received" and line.body.startswith("Fictional Ravi 96")
            assert "sale" not in f"{line.title} {line.body}".lower() and "won" not in line.body
            assert await titles(here, seller) == ["You won ₹300"]
            (push,) = await pushes(here)
            assert (push.person_id, push.did) == (boss(here), "paid")
            async with here.setup.sessions() as db:
                said = await paid_push.words(desk_of(here, db), UUID(other))
                assert said is not None and said.title == "₹300 received"
                mark = [(line.id, line.dedupe_key, line.href)]
                assert not await paid_push.stale(db, here.tenant_id, boss(here), mark)
                assert await paid_push.stale(db, here.tenant_id, seller, mark) == {line.id}

            # Their own person may open the list: they hear it too, and it stands for them.
            await opens_to(here, seller)
            here.as_admin()
            await hook.says(razorpay.pay((await rp.link(here, other, 200))["link_id"]))
            assert await titles(here, seller) == ["You won ₹300", "₹200 received"]
            assert {(alert.person_id, alert.did) for alert in await pushes(here)} == {
                (boss(here), "paid"),
                (seller, "paid"),
            }
            async with here.setup.sessions() as db:
                mine = (await lines(here, seller))[-1]
                mark = [(mine.id, mine.dedupe_key, mine.href)]
                assert not await paid_push.stale(db, here.tenant_id, seller, mark)

            # Moved to Won there, nobody bought.
            third = await here.add("Fictional Mina 96", "+919811800096")
            await stands_in(here.setup, here.tenant_id, third, "partners")
            here.as_admin()
            await win(here, third, 900)
            assert len(await titles(here, seller)) == 2
            await win(here, buyer, 800)
            assert (await titles(here, seller))[-1] == "You won ₹800"

    run(exercise())


def test_money_a_person_typed_rings_too(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await opened(here, tmp_path, razorpay)
            here.as_seller()
            lead = await here.add("Fictional Ravi 97", "+919811700097")
            await owes(here, lead, 5000)
            await stands_in(here.setup, here.tenant_id, lead, "suppliers")
            await opens_to(here, here.seller.person_id)
            here.as_seller()
            await got_paid(here, lead, 1200)
            assert await titles(here) == ["₹1,200 received"]
            assert await titles(here, here.seller.person_id) == []  # who typed it knows

    run(exercise())
