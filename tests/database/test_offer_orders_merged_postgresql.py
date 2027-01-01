"""An order that began with an offer's link, where leads were merged and where commission counts,
on PostgreSQL: what is still owed, what a refund lowers or closes, wherever the entry lies by then,
and what it earns, of the money and of the profit. Made-up people."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import select

from ac_platform.lead_desk.models import LeadDealAmount
from tests.database import test_company_razorpay_postgresql as rp
from tests.database import test_products_postgresql as shop
from tests.database.test_commission_postgresql import ready
from tests.database.test_commission_profit_postgresql import of_profit, spend, wants
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, WRITE, World, world
from tests.database.test_money_links_merged_postgresql import (  # noqa: F401
    earned,
    left,
    linked,
    razorpay,
    two,
)
from tests.database.test_money_parts_postgresql import agree, join, part, post, shelve
from tests.database.test_money_ties_postgresql import open_tasks, promise
from tests.database.test_money_to_collect_postgresql import ask, owes
from tests.database.test_paid_push_postgresql import lines, titles
from tests.database.test_whatsapp_budget_postgresql import postgres_harness  # noqa: F401

BOOK = {"product_id": "a" * 12}
WHOLE, HALF = 9950, 4975  # 50 at ₹199, half of it first


async def opened(here: World, tmp_path: Path, pays: rp.Razorpay) -> rp.Hook:
    await ready(here, pays)
    shop.install(here, tmp_path)
    hook = await rp.connected(here)
    await rp.halves(here)
    return hook


async def unsold(here: World, number: int, one_owes: int, other_owes: int = 0) -> tuple[str, str]:
    """Two leads of one customer, and nobody has said what a sale of theirs is worth."""
    here.as_seller()
    one = await here.add(f"Fictional Asha {number}", f"+9198114{number:05d}")
    other = await here.add(f"Fictional Ravi {number}", f"+9198115{number:05d}")
    here.as_admin()
    for lead, amount in ((one, one_owes), (other, other_owes)):
        if amount:
            await owes(here, lead_id=lead, amount=amount)
    return one, other


def test_an_order_earns_what_came_in_for_it(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            hook = await opened(here, tmp_path, razorpay)
            for number, of in ((1, "received"), (2, "profit")):
                was = await earned(here)
                lead = await here.add(f"Fictional Asha {number}", f"+91981160000{number}")
                if of == "profit":
                    # ₹4,950 of ₹9,950 is profit: 10 % of all of it is ₹495.
                    await of_profit(here)
                    here.as_admin()
                    await spend(here, BOOK, [(1, 100)])
                    here.as_seller()
                    await wants(here, lead, BOOK, 50)
                first = razorpay.pay(await rp.offered(here, lead, 50, HALF))
                await hook.says(first)
                await agree(here, [lead], HALF)
                assert await earned(here) == was + (497.5 if of == "received" else 247.5)
                # A part of it goes back: the order is worth that much less, and earns less.
                await hook.says(razorpay.refund(rp.payment_of(first), 100_000))
                await agree(here, [lead], HALF)
                assert await earned(here) == was + (397.5 if of == "received" else 197.75)
                rest = razorpay.pay((await rp.link(here, lead, HALF))["link_id"])
                await hook.says(rest)
                await agree(here, [lead], 0)
                assert await earned(here) == was + (895 if of == "received" else 445.25)
                await hook.says(razorpay.refund(rp.payment_of(rest), HALF * 100))
                await agree(here, [lead], HALF)
                assert await earned(here) == was + (397.5 if of == "received" else 197.75)
                await hook.says(razorpay.refund(rp.payment_of(first), 397_500))
                await agree(here, [lead], 0)
                assert await earned(here) == was

    run(exercise())


def test_an_order_of_a_merged_lead(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            hook = await opened(here, tmp_path, razorpay)
            # Its order stays with it when the two part, and so does what goes back.
            one, other = await two(here, 71, 1000)
            its = await rp.offered(here, other, 50, HALF)
            done = await join(here, one, other)
            paid = razorpay.pay(its)
            await hook.says(paid)
            assert await left(here, one) == 1000 + HALF
            assert await earned(here) == 497.5
            await part(here, done)
            assert [await left(here, lead) for lead in (one, other)] == [1000, HALF]
            await hook.says(razorpay.refund(rp.payment_of(paid), HALF * 100))
            assert [await left(here, lead) for lead in (one, other)] == [1000, 0]
            assert await earned(here) == 0

            # Paid, then in the Bin: its order is closed there too.
            one, other = await unsold(here, 72, 1000)
            its = await rp.offered(here, other, 50, HALF)
            await join(here, one, other)
            paid = razorpay.pay(its)
            await hook.says(paid)
            await shelve(here, "bin", other)
            assert await left(here, one) == 1000
            assert await earned(here) == 497.5
            await hook.says(razorpay.refund(rp.payment_of(paid), HALF * 100))
            assert await earned(here) == 0
            await shelve(here, "restore", other)
            assert await left(here, one) == 1000

            # Paid while in the Bin: the customer is asked for the rest, and it is closed with
            # the money also once the two have parted.
            one, other = await two(here, 73, 1000)
            its = await rp.offered(here, other, 50, HALF)
            done = await join(here, one, other)
            await shelve(here, "bin", other)
            paid = razorpay.pay(its)
            await hook.says(paid)
            assert await left(here, one) == 1000 + HALF
            assert await earned(here) == 497.5
            await shelve(here, "restore", other)
            await part(here, done)
            await hook.says(razorpay.refund(rp.payment_of(paid), HALF * 100))
            assert await earned(here) == 0
            assert [await left(here, lead) for lead in (one, other)] == [1000, 0]

    run(exercise())


def test_an_order_paid_back_is_not_asked_for_whatever_was_typed(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            hook = await opened(here, tmp_path, razorpay)

            async def typed(number: int, amount: int) -> str:
                """A person says what the sale is worth before the offer is paid."""
                here.as_seller()
                lead = await here.add(f"Fictional Asha {number}", f"+9198118000{number}")
                here.as_admin()
                assert (await here.move(lead, "won", amount=amount)).status_code == 200
                return lead

            async def half(lead: str) -> dict[str, Any]:
                paid = razorpay.pay(await rp.offered(here, lead, 50, HALF))
                await hook.says(paid)
                here.as_admin()
                return paid

            # As large as the order, larger, and smaller, which the order then raised.
            for number, amount in ((11, WHOLE), (12, 20_000), (13, 9000)):
                lead = await typed(number, amount)
                paid = await half(lead)
                assert await rp.money(here, lead) == ("won", max(amount, WHOLE))
                await promise(here, lead, 3)
                assert len(await open_tasks(here)) == 1
                # A part goes back: that part is not asked for again.
                await hook.says(razorpay.refund(rp.payment_of(paid), 100_000))
                assert await rp.money(here, lead) == ("won", amount)
                await agree(here, [lead], HALF)
                # All of it: nothing to collect, no reminder, and the person's word stays.
                for _ in range(2):
                    await hook.says(razorpay.refund(rp.payment_of(paid), 397_500))
                await agree(here, [lead], 0)
                assert (await ask(here, "GET", ""))["rows"] == []
                assert await open_tasks(here) == []
                assert await earned(here) == 0
                assert await rp.money(here, lead) == ("won", amount)
                async with here.setup.sessions() as db:
                    said = await db.scalars(
                        select(LeadDealAmount.amount).where(LeadDealAmount.lead_id == UUID(lead))
                    )
                assert amount in said.all()

                # Paid again later: that is new money, and nothing old is asked for.
                more = razorpay.pay(await linked(here, lead, 500))
                await hook.says(more)
                assert await earned(here) == 50
                assert await left(here, lead) == 0
                assert await rp.money(here, lead) == ("won", amount)
                # A new offer is a new order: its rest is asked for until it goes back too.
                paid = await half(lead)
                assert await left(here, lead) == HALF
                assert await earned(here) == 547.5
                await hook.says(razorpay.refund(rp.payment_of(paid), HALF * 100))
                await hook.says(razorpay.refund(rp.payment_of(more), 50_000))
                assert await left(here, lead) == 0 and await earned(here) == 0
                assert await rp.money(here, lead) == ("won", amount)
                # The sale itself is a manager's to take back, and nobody asks which money.
                body = {"command_id": str(uuid4())}
                done = await here.client.post(
                    f"{BASE}/leads/{lead}/refund", json=body, headers=WRITE
                )
                assert done.status_code == 200, done.text
                assert (await rp.money(here, lead))[1] is None

            # Paid in two parts, which go back in either order.
            for number, turned in ((14, False), (15, True)):
                lead = await typed(number, WHOLE)
                first = await half(lead)
                rest = razorpay.pay(await linked(here, lead, HALF))
                await hook.says(rest)
                assert await left(here, lead) == 0
                for paid in (rest, first) if turned else (first, rest):
                    await hook.says(razorpay.refund(rp.payment_of(paid), HALF * 100))
                assert await left(here, lead) == 0 and await earned(here) == 0

            # The order of a merged lead, also in the Bin: only what the other owes is asked for.
            for number, bin_ in ((16, False), (17, True)):
                one, other = await two(here, number, 1000)
                its = await rp.offered(here, other, 50, HALF)
                await join(here, one, other)
                paid = razorpay.pay(its)
                await hook.says(paid)
                assert await left(here, one) == 1000 + HALF
                if bin_:
                    await shelve(here, "bin", other)
                await hook.says(razorpay.refund(rp.payment_of(paid), HALF * 100))
                assert await left(here, one) == 1000 and await earned(here) == 0
                if bin_:
                    await shelve(here, "restore", other)
                    assert await left(here, one) == 1000

    run(exercise())


def test_an_offer_goes_out_while_a_merged_lead_pays(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            hook = await opened(here, tmp_path, razorpay)
            for number in range(81, 89):  # whichever of the two has the lower id
                one, other = await two(here, number, 1000)
                its = await linked(here, other, 400)
                await rp.offered(here, one, 50, HALF)
                sales = (await here.detail(one))["sales"]
                offer = sales["offers"][0]["offer_id"]
                await join(here, one, other)
                sent = here.client.post(
                    f"{BASE}/products/leads/{one}/offers/{offer}/sent",
                    json={"command_id": str(uuid4())},
                    headers=WRITE,
                )
                answer, _ = await asyncio.gather(sent, hook.says(razorpay.pay(its)))
                assert answer.status_code == 200, answer.text
                assert await left(here, one) == 600

    run(exercise())


def test_money_of_an_order_rings_once(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            hook = await opened(here, tmp_path, razorpay)
            lead = await here.add("Fictional Asha 91", "+919811600091")
            first = razorpay.pay(await rp.offered(here, lead, 50, HALF))
            for _ in range(3):
                await hook.says(first)
            (line,) = await lines(here)  # the order it won is on the same line
            assert line.title == "₹4,975 received"
            assert line.body.endswith("part of ₹9,950")
            rest = razorpay.pay((await rp.link(here, lead, HALF))["link_id"])
            await asyncio.gather(hook.says(rest), hook.says(rest))
            assert await titles(here) == ["₹4,975 received"] * 2
            # Nothing rings when it goes back, in part or whole, and closes the order.
            for paid, back in ((rest, 100_000), (rest, 397_500), (first, HALF * 100)):
                await hook.says(razorpay.refund(rp.payment_of(paid), back))
            assert await left(here, lead) == 0
            assert len(await lines(here)) == len(await lines(here, here.seller.person_id)) == 2

    run(exercise())


def test_money_paid_anew_and_money_of_a_merged_lead_ring(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            hook = await opened(here, tmp_path, razorpay)
            # It went back to the buyer, who then paid in cash: that is other money.
            one, other = await unsold(here, 92, 700)
            paid = razorpay.pay(await linked(here, one, 700))
            await hook.says(paid)
            await hook.says(razorpay.refund(rp.payment_of(paid), 70_000))
            assert await titles(here) == ["₹700 received"]
            here.as_seller()
            await post(here, f"/{one}/paid", how="cash")
            here.as_admin()
            assert await titles(here) == ["₹700 received"] * 2

            # By the link of a merged lead in the Bin: once, for the lead it went into.
            its = await rp.offered(here, other, 50, HALF)
            await join(here, one, other)
            await shelve(here, "bin", other)
            paid = razorpay.pay(its)
            await hook.says(paid)
            await hook.says(paid)
            line = (await lines(here))[-1]
            assert len(await lines(here)) == 3 and one in str(line.href)
            assert line.body.endswith("part of ₹9,950")

            # Written down already by its seller, and nobody has said yet whether it is the same.
            one, other = await unsold(here, 93, 0, 600)
            its = await linked(here, other, 600)
            here.as_seller()
            await post(here, f"/{other}/paid", how="cash")
            here.as_admin()
            assert len(await lines(here)) == 4
            await join(here, one, other)
            await shelve(here, "bin", other)
            await hook.says(razorpay.pay(its))
            assert len(await lines(here)) == 4

    run(exercise())
