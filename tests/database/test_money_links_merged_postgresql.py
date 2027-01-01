"""Money by a company's own payment link where leads were merged, on PostgreSQL: with a promised
day on both, with one of them in the Bin or a test lead, answered as one payment or as two, after
an unmerge, and at the same moment as somebody else. The page, the sheet and the seller's
commission count it once. Made-up people."""

from __future__ import annotations

import asyncio
import base64
from collections.abc import Awaitable
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from ac_platform.lead_desk.models import Lead
from tests.database import test_company_razorpay_postgresql as rp
from tests.database.test_commission_postgresql import mine, ready, sell
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import WRITE, World, later, world
from tests.database.test_money_parts_postgresql import HEAD, agree, join, part, post, put_in, shelve
from tests.database.test_money_ties_postgresql import open_tasks, promise, put
from tests.database.test_money_to_collect_postgresql import MONEY, ask, days, owes
from tests.database.test_whatsapp_budget_postgresql import postgres_harness  # noqa: F401


@pytest.fixture
def razorpay(monkeypatch: pytest.MonkeyPatch) -> rp.Razorpay:
    monkeypatch.setenv("AC_INTEGRATIONS_SEAL_KEY", base64.urlsafe_b64encode(b"f" * 32).decode())
    return rp.Razorpay()


async def two(here: World, number: int, one_owes: int = 0, other_owes: int = 0) -> tuple[str, str]:
    """A customer who bought, and the lead that goes into theirs."""
    one = await sell(here, f"Fictional Asha {number}", f"+9198114{number:05d}")
    other = await here.add(f"Fictional Ravi {number}", f"+9198115{number:05d}")
    here.as_admin()
    for lead, amount in ((one, one_owes), (other, other_owes)):
        if amount:
            await owes(here, lead_id=lead, amount=amount)
    return one, other


async def promised(here: World, lead: str, ahead: int) -> None:
    """By its seller: a merged lead goes to whoever worked on it last."""
    here.as_seller()
    await promise(here, lead, ahead)
    here.as_admin()


async def linked(here: World, lead: str, amount: int) -> str:
    return str((await rp.link(here, lead, amount))["link_id"])


async def left(here: World, lead: str) -> float:
    return float((await ask(here, "GET", f"/{lead}"))["person"]["left"])


async def earned(here: World) -> float:
    """What the seller has, by their own page and by the owner's."""
    here.as_seller()
    own = float((await mine(here))["to_pay"])
    here.as_admin()
    rows = (await ask(here, "GET", "/commission"))["sellers"]
    assert sum(row["to_pay"] for row in rows) == own
    return own


def test_a_link_pays_two_promises(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here, razorpay)
            hook = await rp.connected(here)
            one, other = await two(here, 1, 1000, 500)
            its = await linked(here, other, 500)
            await promised(here, one, 3)
            await promised(here, other, 6)
            await join(here, one, other)
            await hook.says(razorpay.pay(its))
            person = (await ask(here, "GET", f"/{one}"))["person"]
            assert (person["left"], person["promised"]) == (1000, days(6).isoformat())
            await hook.says(razorpay.pay(await linked(here, one, 1000)))
            assert await open_tasks(here) == []
            shown = await ask(here, "GET", f"/{one}")
            assert (shown["person"]["left"], shown["person"]["promised"]) == (0, None)
            assert await earned(here) == 150
            # Taken back as a mistake: the day and its task are there again.
            last = next(pay for pay in shown["pays"] if pay["amount"] == 1000)
            await post(here, f"/{one}/paid/{last['pay_id']}/undo")
            person = (await ask(here, "GET", f"/{one}"))["person"]
            assert (person["left"], person["promised"]) == (1000, days(6).isoformat())
            assert len(await open_tasks(here)) == 1
            assert await earned(here) == 50
            await agree(here, [one], 1000)

    run(exercise())


def test_a_link_of_a_merged_lead_in_the_bin(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here, razorpay)
            hook = await rp.connected(here)
            one, other = await two(here, 11, 1000, 700)
            its = await linked(here, other, 700)
            await join(here, one, other)
            await shelve(here, "bin", other)
            await hook.says(razorpay.pay(its))
            # It paid what that lead owed; the customer still owes their own, and it earns once.
            await agree(here, [one], 1000)
            assert await earned(here) == 70
            await shelve(here, "restore", other)
            await agree(here, [one], 1000)
            assert await earned(here) == 70
            await shelve(here, "bin", other)
            [payment] = razorpay.payments
            await hook.says(razorpay.refund(payment, 30_000))
            assert await earned(here) == 40
            await hook.says(razorpay.refund(payment, 40_000))
            await agree(here, [one], 1000)
            assert await earned(here) == 0
            await shelve(here, "restore", other)
            await agree(here, [one], 1700)

            # Nothing was written on that lead: it pays what the customer owes.
            one, other = await two(here, 12, 1000)
            its = await linked(here, other, 700)
            await join(here, one, other)
            await shelve(here, "bin", other)
            await hook.says(razorpay.pay(its))
            assert await left(here, one) == 300
            assert await earned(here) == 70
            # Nobody owes anything: money that came in, once.
            one, other = await two(here, 13)
            its = await linked(here, other, 700)
            await join(here, one, other)
            await shelve(here, "bin", other)
            await hook.says(razorpay.pay(its))
            assert await earned(here) == 140
            await shelve(here, "restore", other)
            assert await earned(here) == 140

    run(exercise())


def test_a_link_of_a_merged_test_lead(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here, razorpay)
            hook = await rp.connected(here)
            for number, owed in ((21, 1000), (22, 0)):
                was = await earned(here)
                one, other = await two(here, number, owed)
                await put(here, other, test_data=True)
                await hook.says(razorpay.pay(await linked(here, other, 300)))  # a trial
                its = await linked(here, other, 400)
                here.as_admin()  # who alone may open a won lead again
                moved = await here.move(other, "interested", nextActionAt=later(days=2))
                assert moved.status_code == 200, moved.text
                here.as_seller()  # and its seller works on
                moved = await here.move(other, "discussion_incomplete", nextActionAt=later(days=2))
                assert moved.status_code == 200, moved.text
                here.as_admin()
                await join(here, one, other)
                assert await earned(here) == was
                assert await left(here, one) == owed
                # Paid since: by the customer.
                await hook.says(razorpay.pay(its))
                assert await left(here, one) == max(0, owed - 400)
                assert await earned(here) == was + 40

            # By test keys nothing moves, whoever it went into.
            hook = await rp.connected(here, "rzp_test_FICTIONAL0002")
            one = await here.add("Fictional Asha 23", "+919811400023")
            other = await here.add("Fictional Ravi 23", "+919811500023")
            await put(here, other, test_data=True)
            here.as_admin()
            await owes(here, lead_id=one, amount=900)
            its = await linked(here, other, 900)
            await join(here, one, other)
            await hook.says(razorpay.pay(its))
            assert await left(here, one) == 900
            assert (await here.stored(one)).stage != "won"

    run(exercise())


@pytest.mark.parametrize("same", [True, False])
@pytest.mark.parametrize("link_first", [True, False])
def test_one_or_two_then_taken_back(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,
    link_first: bool,
    same: bool,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here, razorpay)
            hook = await rp.connected(here)
            one, other = await two(here, 31, 1000, 700)
            its = await linked(here, other, 600)
            await promised(here, other, 5)
            await join(here, one, other)
            typed = uuid4()

            async def by_hand() -> None:
                body = {"command_id": str(typed), "amount": 600}
                await ask(here, "POST", f"/{one}/paid", **body)

            for turn in (link_first, not link_first):
                if turn:
                    await hook.says(razorpay.pay(its))
                else:
                    await by_hand()
                assert await left(here, one) == 1100  # once, until somebody says it
                assert await earned(here) == 60
            page = await ask(here, "GET", "")
            assert (page["came_in"], len(page["asks"])) == (600, 1)
            shown = await ask(here, "GET", f"/{one}")
            # The one who typed it finds their own payment by its request.
            assert typed.hex in {pay["pay_id"] for pay in shown["pays"]}
            [asked] = shown["person"]["same"]
            await post(here, f"/{one}/paid/{asked['pay_id']}/same", same=same)
            assert await left(here, one) == (1100 if same else 500)
            assert await earned(here) == (60 if same else 120)
            await agree(here, [one], 1100 if same else 500)
            for pay in (await ask(here, "GET", f"/{one}"))["pays"]:
                await post(here, f"/{one}/paid/{pay['pay_id']}/undo")
            await agree(here, [one], 1700)
            assert await earned(here) == 0
            [task] = await open_tasks(here)
            assert task.title.startswith("₹1,700 promised by")

    run(exercise())


def test_an_unmerge_after_a_link_payment(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,
) -> None:
    """The money lies with both leads: each keeps its part, it earns once, and what goes back
    is owed again where it had been paid."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here, razorpay)
            hook = await rp.connected(here)
            one, other = await two(here, 41, 500, 700)
            done = await join(here, one, other)
            await hook.says(razorpay.pay(await linked(here, one, 1200)))
            await agree(here, [one], 0)
            assert await earned(here) == 120
            await part(here, done)
            await agree(here, [one, other], 0)
            assert await earned(here) == 120
            # Another payment of either makes nothing twice.
            for lead in (one, other):
                await owes(here, lead_id=lead, amount=10)
                await post(here, f"/{lead}/paid")
            was = await earned(here) - 120
            [payment] = razorpay.payments
            await hook.says(razorpay.refund(payment, 40_000))
            assert [await left(here, lead) for lead in (one, other)] == [0, 400]
            assert await earned(here) == was + 80
            await hook.says(razorpay.refund(payment, 80_000))
            assert [await left(here, lead) for lead in (one, other)] == [500, 700]
            assert await earned(here) == was

            # A merged lead's own link stays with what was written on it.
            one, other = await two(here, 42, 500, 700)
            its = await linked(here, other, 700)
            done = await join(here, one, other)
            await hook.says(razorpay.pay(its))
            await part(here, done)
            assert [await left(here, lead) for lead in (one, other)] == [500, 0]

    run(exercise())


def test_a_link_and_a_person_at_the_same_moment(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here, razorpay)
            hook = await rp.connected(here)
            for number in range(51, 59):  # whichever of the two has the lower id
                was = await earned(here)
                one, other = await two(here, number, 1000, 500)
                its = await linked(here, other, 500)
                await join(here, one, other)
                both: list[Awaitable[Any]] = [
                    hook.says(razorpay.pay(its)),
                    post(here, f"/{one}/paid", amount=300),
                ]
                await asyncio.gather(*(both if number % 2 else reversed(both)))
                assert await left(here, one) == 700
                assert await earned(here) == was + 80

            # The same amount at once is still one question.
            one, other = await two(here, 59, 1000, 500)
            its = await linked(here, other, 500)
            await join(here, one, other)
            await asyncio.gather(
                hook.says(razorpay.pay(its)), post(here, f"/{one}/paid", amount=500)
            )
            person = (await ask(here, "GET", f"/{one}"))["person"]
            assert (person["left"], len(person["same"])) == (1000, 1)

            # Both at once "all of it": who looked before the link paid looks once more.
            one, other = await two(here, 60, 1000)
            its = await linked(here, one, 400)
            await hook.says(razorpay.pay(its))
            body = {"command_id": str(uuid4()), "seen_left": 1000}
            await ask(here, "POST", f"/{one}/paid", 409, **body)
            assert await left(here, one) == 600

    run(exercise())


def test_a_list_while_a_link_is_paid(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here, razorpay)
            hook = await rp.connected(here)
            for number in range(61, 65):
                one, other = await two(here, number)
                phones = (f"98114{number:05d}", f"98115{number:05d}")
                rows = (f"Asha,{phones[0]},A-{number},1000", f"Ravi,{phones[1]},B-{number},500")
                data = HEAD + "".join(f"{row}\n" for row in rows).encode()
                await put_in(here, data)
                its = await linked(here, other, 400)
                await join(here, one, other)
                more = data + f"Ravi,98115{number:05d},C-{number},50\n".encode()
                await asyncio.gather(put_in(here, more), hook.says(razorpay.pay(its)))
                assert await left(here, one) == 1150
                assert (await put_in(here, more))["added"] == 0
                assert await left(here, one) == 1150
            assert await earned(here) == 160

    run(exercise())


def test_who_waits_for_the_lock_is_looked_at_again(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here, razorpay)
            hook = await rp.connected(here)
            one, other = await two(here, 71, 1000, 500)
            await hook.says(razorpay.pay(await linked(here, one, 200)))
            await post(here, f"/{one}/paid", amount=200)
            [asked] = (await ask(here, "GET", f"/{one}"))["person"]["same"]
            here.as_seller()
            for path, body in (
                (f"/{one}/paid/{asked['pay_id']}/same", {"same": False}),
                (f"/{one}/paid/{asked['pay_id']}/undo", {}),
            ):
                await put(here, one, owner_person_id=here.seller.person_id)
                async with here.setup.sessions() as db, db.begin():
                    lead = await db.get(Lead, UUID(one), with_for_update=True)
                    assert lead is not None
                    answer = asyncio.create_task(
                        here.client.post(
                            MONEY + path,
                            json={"command_id": str(uuid4()), **body},
                            headers=WRITE,
                        )
                    )
                    await asyncio.sleep(0.7)
                    assert not answer.done()
                    lead.owner_person_id = here.setup.state.person_id
                assert (await answer).status_code in (403, 404)
            here.as_admin()
            assert await left(here, one) == 800

            # A link's money waits too: the two part meanwhile, and it goes to its own lead.
            await put(here, one, owner_person_id=here.seller.person_id)
            its = await linked(here, other, 900)
            await join(here, one, other)
            async with here.setup.sessions() as db:
                await db.execute(
                    select(Lead.id).where(Lead.id.in_([UUID(one), UUID(other)])).with_for_update()
                )
                paying = asyncio.create_task(hook.says(razorpay.pay(its)))
                await asyncio.sleep(1)
                gone = await db.get(Lead, UUID(other))
                assert gone is not None and not paying.done()
                gone.merged_into_id = gone.merged_at = None
                await db.commit()
            await paying
            assert [await left(here, lead) for lead in (one, other)] == [800, 0]

    run(exercise())
