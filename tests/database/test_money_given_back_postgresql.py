"""Money given back and written down by a person, on PostgreSQL: the payment, what is left to
collect, Won and the seller's commission follow, a part, a second one and all of it; the same
refund told by Razorpay afterwards counts once. Also where leads were merged, parted, lie in the
Bin or stand in a list that is not sales. Made-up people."""

from __future__ import annotations

from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest

from ac_platform.integrations.ai_writes import AiWriteError, AiWrites, Door
from ac_platform.lead_desk.models import LeadDeskSettings
from tests.database import test_company_razorpay_postgresql as rp
from tests.database.test_commission_postgresql import pays, says_same, sell
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, WRITE, World, world
from tests.database.test_lists_no_buyers_postgresql import stands_in
from tests.database.test_money_links_merged_postgresql import (  # noqa: F401
    earned,
    left,
    linked,
    razorpay,
    two,
)
from tests.database.test_money_parts_postgresql import agree, join, part, shelve
from tests.database.test_money_ties_postgresql import open_tasks, promise
from tests.database.test_money_to_collect_postgresql import ask, owes
from tests.database.test_offer_orders_merged_postgresql import HALF, WHOLE, opened, unsold
from tests.database.test_paid_push_postgresql import desk_of, titles
from tests.database.test_whatsapp_budget_postgresql import postgres_harness  # noqa: F401


async def given(
    here: World,
    lead: str,
    amount: int | None,
    status: int = 200,
    command: str | None = None,
    another: list[str] | None = None,
    rest: str | None = None,
) -> Any:
    more: dict[str, Any] = {} if amount is None else {"amount": amount}
    if another is not None:
        more["another_than"] = another
    if rest is not None:
        more["rest"] = rest
    done = await here.client.post(
        f"{BASE}/leads/{lead}/refund",
        json={"command_id": command or str(uuid4()), **more},
        headers=WRITE,
    )
    assert done.status_code == status, done.text
    return done.json()


async def stands(here: World, lead: str) -> tuple[str, int | None, float, float]:
    """The lead's place and sale, what is left to collect, and what its seller earned."""
    return (*await rp.money(here, lead), await left(here, lead), await earned(here))


def test_a_part_a_second_part_and_all_of_a_typed_payment(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await opened(here, tmp_path, razorpay)
            leads: list[str] = []
            for number, source in ((1, "sale"), (2, "hand")):
                here.as_seller()
                was = await earned(here)
                here.as_seller()
                lead = await sell(here, f"Fictional Asha {number}", f"+91981170000{number}")
                here.as_admin()
                leads.append(lead)
                await owes(here, lead_id=lead, amount=WHOLE, source=source)
                await pays(here, lead, HALF)
                assert await stands(here, lead) == ("won", WHOLE, HALF, was + 497.5)

                twice = str(uuid4())
                for _ in range(2):
                    await given(here, lead, 1000, command=twice)
                assert await stands(here, lead) == ("won", 8950, HALF, was + 397.5)
                await agree(here, leads, HALF)
                sheet = await ask(here, "GET", f"/{lead}")
                assert [one["amount"] for one in sheet["dues"]] == [8950]
                assert [one["amount"] for one in sheet["pays"]] == [3975]

                # The judge's own example: all that came in went back, the sale stands.
                asks = await given(here, lead, 3975, 409)
                assert asks["rest_open"] == {"came_in": 3975, "still_to_pay": HALF}
                assert await stands(here, lead) == ("won", 8950, HALF, was + 397.5)
                await given(here, lead, 3975, rest="still_due")
                assert await stands(here, lead) == ("won", HALF, HALF, was)
                # Paid anew, it earns anew, and rings: that is other money.
                rang = len(await titles(here))
                here.as_seller()
                await pays(here, lead, HALF)
                here.as_admin()
                assert len(await titles(here)) == rang + 1
                assert await stands(here, lead) == ("won", HALF, 0, was + 497.5)

                await given(here, lead, None)
                stage, amount, rest, has = await stands(here, lead)
                assert (stage != "won", amount, rest, has) == (True, None, 0, was)
                await agree(here, leads, 0)
                sheet = await ask(here, "GET", f"/{lead}")
                assert all(one["undone_at"] for one in sheet["pays"])
                await given(here, lead, None, 409)
                # The same amount once more is other money than what went back.
                rang = len(await titles(here))
                await owes(here, lead_id=lead, amount=HALF)
                here.as_seller()
                await pays(here, lead, HALF)
                here.as_admin()
                assert len(await titles(here)) == rang + 1

    run(exercise())


def test_razorpay_tells_of_the_same_refund_later(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            hook = await opened(here, tmp_path, razorpay)
            # An order, half of it paid by its link.
            lead = await here.add("Fictional Asha", "+919811700011")
            paid = razorpay.pay(await rp.offered(here, lead, 50, HALF))
            await hook.says(paid)
            here.as_admin()
            assert await stands(here, lead) == ("won", WHOLE, HALF, 497.5)
            await given(here, lead, 1000)
            part_back = ("won", 8950, HALF, 397.5)
            assert await stands(here, lead) == part_back
            told = razorpay.refund(rp.payment_of(paid), 100_000)
            for _ in range(2):
                await hook.says(told)
                assert await stands(here, lead) == part_back
            # A person said 1,000 more, and 1,500 went back: the 500 beyond it count.
            await given(here, lead, 1000)
            assert await stands(here, lead) == ("won", 7950, HALF, 297.5)
            await hook.says(razorpay.refund(rp.payment_of(paid), 150_000))
            assert await stands(here, lead) == ("won", 7450, HALF, 247.5)
            # All that is left, by hand first.
            await given(here, lead, None)
            stage, amount, rest, has = await stands(here, lead)
            assert (stage != "won", amount, rest, has) == (True, None, 0, 0)
            await hook.says(razorpay.refund(rp.payment_of(paid), 247_500))
            assert await stands(here, lead) == (stage, None, 0, 0)

            # A link that lies on no entry: Razorpay first, then the rest by hand.
            here.as_seller()
            lead = await here.add("Fictional Ravi", "+919811700012")
            here.as_admin()
            paid = razorpay.pay(await linked(here, lead, 700))
            await hook.says(paid)
            assert await stands(here, lead) == ("won", 700, 0, 70)
            await hook.says(razorpay.refund(rp.payment_of(paid), 20_000))
            assert await stands(here, lead) == ("won", 500, 0, 50)
            others = await asked(here, lead, 100)
            await given(here, lead, 100, another=others)
            assert await stands(here, lead) == ("won", 400, 0, 40)
            await hook.says(razorpay.refund(rp.payment_of(paid), 10_000))
            assert await stands(here, lead) == ("won", 400, 0, 40)
            sales = (await here.detail(lead))["sales"]["links"][0]
            assert (sales["paid"], sales["back"]) == (700, 300)

    run(exercise())


async def asked(here: World, lead: str, amount: int | None) -> list[str]:
    """The refund is not written: the page asks about these of Razorpay's."""
    was = await stands(here, lead)
    said = await given(here, lead, amount, 409)
    assert "already came back through Razorpay" in said["detail"]
    assert said["detail"].endswith("Is this another one?")
    assert all(one["at"] for one in said["came_back"])
    assert await stands(here, lead) == was
    return [one["refund_id"] for one in said["came_back"]]


def test_razorpay_first_then_by_hand_is_asked_about(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            hook = await opened(here, tmp_path, razorpay)
            lead = await here.add("Fictional Asha", "+919811700013")
            paid = razorpay.pay(await rp.offered(here, lead, 50, HALF))
            await hook.says(paid)
            here.as_admin()
            pay_id = rp.payment_of(paid)

            await hook.says(razorpay.refund(pay_id, 100_000))
            once = ("won", 8950, HALF, 397.5)
            assert await stands(here, lead) == once
            first = await asked(here, lead, 1000)
            assert len(first) == 1
            await given(here, lead, 1000, 409, another=["rfnd_somebody_elses"])
            assert await stands(here, lead) == once
            # Of another amount it can be a part of it, or hold it: asked as well.
            assert await asked(here, lead, 500) == first
            await given(here, lead, 500, another=first)
            assert await stands(here, lead) == ("won", 8450, HALF, 347.5)

            # Two real ones of one amount: the second is written by hand, then told as well.
            await given(here, lead, 1000, another=first)
            twice = ("won", 7450, HALF, 247.5)
            assert await stands(here, lead) == twice
            told = razorpay.refund(pay_id, 100_000)
            for _ in range(2):
                await hook.says(told)
                assert await stands(here, lead) == twice
            # The second has its line by now; nobody ever wrote the first one down.
            assert await asked(here, lead, 1000) == first
            await given(here, lead, 1000, another=first)
            assert await stands(here, lead) == ("won", 6450, HALF, 147.5)

            # Both told first: one question for both, and a yes that knew only one of them, as
            # the other came meanwhile, is asked again.
            lead = await here.add("Fictional Ravi", "+919811700014")
            paid = razorpay.pay(await rp.offered(here, lead, 50, HALF))
            await hook.says(paid)
            here.as_admin()
            pay_id, was = rp.payment_of(paid), await earned(here)
            await hook.says(razorpay.refund(pay_id, 50_000))
            one = await asked(here, lead, 500)
            await hook.says(razorpay.refund(pay_id, 50_000))
            await given(here, lead, 500, 409, another=one)
            both = await asked(here, lead, 500)
            assert len(both) == 2 and set(one) < set(both)
            await given(here, lead, 500, another=both)
            assert await stands(here, lead) == ("won", 8450, HALF, was - 150)

            # Half of a sale came back, and "all of it" by hand is that same amount.
            lead = await here.add("Fictional Meera", "+919811700015")
            paid = razorpay.pay(await linked(here, lead, 700))
            await hook.says(paid)
            here.as_admin()
            await hook.says(razorpay.refund(rp.payment_of(paid), 35_000))
            half = await asked(here, lead, None)
            assert await asked(here, lead, 350) == half
            await given(here, lead, None, another=half)
            assert (await stands(here, lead))[1:3] == (None, 0)

    run(exercise())


def test_by_hand_first_on_another_payment_than_razorpay_names(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            hook = await opened(here, tmp_path, razorpay)
            for number, cash in ((61, False), (62, True)):
                was = await earned(here)
                lead = await here.add("Fictional Asha", f"+9198117000{number}")
                first = razorpay.pay(await rp.offered(here, lead, 50, HALF))
                await hook.says(first)
                if cash:
                    await pays(here, lead, HALF)
                    await says_same(here, lead, False)
                else:
                    rest = razorpay.pay((await rp.link(here, lead, HALF))["link_id"])
                    await hook.says(rest)
                here.as_admin()
                assert await stands(here, lead) == ("won", WHOLE, 0, was + 995)
                # By hand it lies on the newest payment; Razorpay says it was the first one.
                await given(here, lead, 1000)
                back = ("won", 8950, 0, was + 895)
                assert await stands(here, lead) == back
                told = razorpay.refund(rp.payment_of(first), 100_000)
                for _ in range(2):
                    await hook.says(told)
                    assert await stands(here, lead) == back
                # It has its line, so this one is another, and so is what Razorpay tells next.
                await hook.says(razorpay.refund(rp.payment_of(first), 50_000))
                assert await earned(here) == was + 845
                if not cash:
                    await hook.says(razorpay.refund(rp.payment_of(rest), 25_000))
                    assert await earned(here) == was + 820

    run(exercise())


def test_all_that_came_in_goes_back_while_the_rest_is_to_pay(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            hook = await opened(here, tmp_path, razorpay)
            for number, linked_ in ((71, True), (72, False)):
                here.as_admin()
                was = await earned(here)
                if linked_:
                    lead = await here.add("Fictional Asha", f"+9198117000{number}")
                    paid = razorpay.pay(await rp.offered(here, lead, 50, HALF))
                    await hook.says(paid)
                else:
                    here.as_seller()
                    lead = await sell(here, "Fictional Ravi", f"+9198117000{number}")
                    await owes(here, lead_id=lead, amount=WHOLE, source="sale")
                    await pays(here, lead, HALF)
                here.as_admin()
                won = ("won", WHOLE, HALF, was + 497.5)
                assert await stands(here, lead) == won

                # Nothing is saved until somebody says which of the two it is.
                said = await given(here, lead, HALF, 409)
                assert said["rest_open"] == {"came_in": HALF, "still_to_pay": HALF}
                assert "still pay the rest?" in said["detail"]
                await given(here, lead, HALF, 422, rest="maybe")
                # A part of what came in is no end of a sale, and needs no answer.
                for other in (1000, HALF + 1):
                    await given(here, lead, other, 409, rest="off")
                assert await stands(here, lead) == won
                if not linked_:  # their own seller says the one, never the other
                    here.as_seller()
                    await given(here, lead, HALF, 409)
                    await given(here, lead, HALF, 403, rest="off")
                    here.as_admin()
                    assert await stands(here, lead) == won

                once = str(uuid4())
                for _ in range(2):
                    await given(here, lead, HALF, rest="off", command=once)
                    stage, *rest = await stands(here, lead)
                    assert stage != "won" and rest == [None, 0, was]
                line = next(one for one in (await here.detail(lead))["events"] if one.get("refund"))
                assert line["refund"] == {"amount": HALF, "left": 0}
                sheet = await ask(here, "GET", f"/{lead}")
                assert sheet["dues"] == [] and all(one["undone_at"] for one in sheet["pays"])
                if linked_:  # and told by Razorpay as well, it is the same money
                    await hook.says(razorpay.refund(rp.payment_of(paid), HALF * 100))
                    assert (await stands(here, lead))[1:] == (None, 0, was)

            # They still pay: the sale stands with what is still to come.
            here.as_seller()
            lead = await sell(here, "Fictional Meera", "+919811700073")
            await owes(here, lead_id=lead, amount=WHOLE, source="sale")
            await pays(here, lead, HALF)
            await given(here, lead, HALF, rest="still_due")
            here.as_admin()
            assert (await stands(here, lead))[:3] == ("won", HALF, HALF)

            # All of it was paid: a part that goes back asks nothing.
            here.as_seller()
            lead = await sell(here, "Fictional Tara", "+919811700074")
            await owes(here, lead_id=lead, amount=WHOLE, source="sale")
            await pays(here, lead, WHOLE)
            await given(here, lead, HALF)
            here.as_admin()
            assert (await stands(here, lead))[:3] == ("won", HALF, 0)

    run(exercise())


def test_only_the_money_of_this_sale_goes_back(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            hook = await opened(here, tmp_path, razorpay)
            lead = await here.add("Fictional Asha", "+919811700021")
            here.as_admin()
            # Money typed for something else, then an order of its own.
            await owes(here, lead_id=lead, amount=3000)
            await pays(here, lead, 3000)
            paid = razorpay.pay(await rp.offered(here, lead, 50, HALF))
            await hook.says(paid)
            has = await earned(here)
            await given(here, lead, None)
            sheet = await ask(here, "GET", f"/{lead}")
            assert [one["amount"] for one in sheet["dues"]] == [3000]
            assert sorted((one["amount"], bool(one["undone_at"])) for one in sheet["pays"]) == [
                (3000, False),
                (HALF, True),
            ]
            assert has - await earned(here) == pytest.approx(497.5)

            # More went back than was ever written down here: the sale alone falls, and nobody
            # is asked for more than it is worth.
            here.as_seller()
            lead = await sell(here, "Fictional Ravi", "+919811700022")
            here.as_admin()
            has = await earned(here)
            await owes(here, lead_id=lead, amount=HALF, source="sale")
            await given(here, lead, 1000)
            assert await stands(here, lead) == ("won", 8950, HALF, has)
            await given(here, lead, 6000)
            assert await stands(here, lead) == ("won", 2950, 2950, has)

            # Two payments that may be one: that is said first.
            here.as_seller()
            lead = await sell(here, "Fictional Meera", "+919811700023")
            here.as_admin()
            await owes(here, lead_id=lead, amount=WHOLE, source="sale")
            await pays(here, lead, 600)
            await hook.says(razorpay.pay(await linked(here, lead, 600)))
            await given(here, lead, 600, 409, rest="still_due")
            await says_same(here, lead, True)
            await given(here, lead, 600, rest="still_due")
            assert await stands(here, lead) == ("won", 9350, 9350, has)

    run(exercise())


def test_with_merged_leads_the_bin_and_another_list(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            hook = await opened(here, tmp_path, razorpay)
            # The order lies on the merged lead; what went back stays with it when they part.
            one, other = await unsold(here, 31, 1000)
            paid = razorpay.pay(await rp.offered(here, other, 50, HALF))
            done = await join(here, one, other)
            await hook.says(paid)
            assert await stands(here, one) == ("won", WHOLE, 1000 + HALF, 497.5)
            await given(here, one, 1000)
            assert await stands(here, one) == ("won", 8950, 1000 + HALF, 397.5)
            await part(here, done)
            assert [await left(here, lead) for lead in (one, other)] == [1000, HALF]
            await hook.says(razorpay.refund(rp.payment_of(paid), 100_000))
            assert [await left(here, lead) for lead in (one, other)] == [1000, HALF]
            assert await earned(here) == 397.5
            await hook.says(razorpay.refund(rp.payment_of(paid), 397_500))
            assert await earned(here) == 0

            # The merged lead lies in the Bin: what came in there still goes back.
            one, other = await unsold(here, 32, 1000)
            paid = razorpay.pay(await rp.offered(here, other, 50, HALF))
            await join(here, one, other)
            await hook.says(paid)
            await shelve(here, "bin", other)
            await given(here, one, None)
            assert await earned(here) == 0 and await left(here, one) == 1000
            await shelve(here, "restore", other)
            assert await earned(here) == 0 and await left(here, one) == 1000

            # In the Bin itself nothing is written, and back from it, it is.
            one, _ = await two(here, 33, WHOLE)
            await pays(here, one, HALF)
            await shelve(here, "bin", one)
            await given(here, one, 1000, 404)
            await shelve(here, "restore", one)
            await given(here, one, 1000)
            assert await stands(here, one) == ("won", 8950, HALF, 397.5)

            # Moved to a list that is not sales, it earns nothing, and what went back there is
            # gone when it is back.
            await stands_in(here.setup, here.tenant_id, one, "partners")
            await given(here, one, 1000)
            assert await earned(here) == 0
            await stands_in(here.setup, here.tenant_id, one, None)
            assert await left(here, one) == HALF
            await given(here, one, 1000)
            assert await stands(here, one) == ("won", 6950, HALF, 197.5)

    run(exercise())


def test_a_promised_day_goes_with_the_sale(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await opened(here, tmp_path, razorpay)
            here.as_seller()
            lead = await sell(here, "Fictional Asha", "+919811700041")
            await owes(here, lead_id=lead, amount=WHOLE, source="sale")
            await pays(here, lead, HALF)
            await promise(here, lead, 3)
            assert len(await open_tasks(here)) == 1
            # A seller writes a part of his own sale, never all of it.
            await given(here, lead, 1000)
            await given(here, lead, None, 403)
            assert len(await open_tasks(here)) == 1
            here.as_admin()
            await given(here, lead, None)
            assert await open_tasks(here) == []
            # Taken off, not deleted: a person can put the entry back.
            async with here.setup.sessions() as db:
                kept = (await desk_of(here, db)._lead(UUID(lead))).payload["_money"]
            assert [bool(one["off_at"]) for one in kept["dues"]] == [True]

    run(exercise())


def test_an_app_writes_a_refund_the_same_way(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            hook = await opened(here, tmp_path, razorpay)
            lead = await here.add("Fictional Asha", "+919811700051")
            paid = razorpay.pay(await rp.offered(here, lead, 50, HALF))
            await hook.says(paid)
            async with here.setup.sessions() as db, db.begin():
                row = await db.get(LeadDeskSettings, here.tenant_id, with_for_update=True)
                row.config = {**row.config, "ai_writes": {"stage": True}}
            door = Door(
                via="app",
                door_id=None,
                label="Fictional ERP",
                scopes=frozenset({"leads:stage", "leads:read"}),
                manager_key=True,
            )

            async def say(amount: int | None, request: str, **more: Any) -> None:
                async with here.setup.sessions() as db, db.begin():
                    await AiWrites(desk_of(here, db), door).refund(
                        UUID(lead),
                        amount=amount,
                        reason="Returned in the shop",
                        step=None,
                        request_id=request,
                        **more,
                    )

            for _ in range(2):
                await say(1000, "req-given-1")
                assert await stands(here, lead) == ("won", 8950, HALF, 397.5)
            await hook.says(razorpay.refund(rp.payment_of(paid), 100_000))
            assert await stands(here, lead) == ("won", 8950, HALF, 397.5)
            # Razorpay told of one first: refused with its id, also as a preview, and counted
            # when the app says it is another.
            await hook.says(razorpay.refund(rp.payment_of(paid), 50_000))
            assert await stands(here, lead) == ("won", 8450, HALF, 347.5)
            for preview in (True, False):
                with pytest.raises(AiWriteError) as refused:
                    await say(500, "req-given-3", preview=preview)
                assert (refused.value.status, refused.value.code) == (409, "already_came_back")
                (one,) = (refused.value.more or {})["came_back"]
                assert one["amount"] == 500
            assert await stands(here, lead) == ("won", 8450, HALF, 347.5)
            for _ in range(2):
                await say(500, "req-given-3", another_than=(one["refund_id"],))
                assert await stands(here, lead) == ("won", 7950, HALF, 297.5)
            # All that is left of what came in, while half is still to pay: a person says it.
            for preview in (True, False):
                with pytest.raises(AiWriteError) as refused:
                    await say(2975, "req-given-4", preview=preview)
                assert (refused.value.status, refused.value.code) == (409, "rest_open")
                assert (refused.value.more or {})["rest_open"] == {
                    "came_in": 2975,
                    "still_to_pay": HALF,
                }
            assert await stands(here, lead) == ("won", 7950, HALF, 297.5)
            await say(2975, "req-given-4", rest="off", preview=True)
            assert await stands(here, lead) == ("won", 7950, HALF, 297.5)
            for _ in range(2):
                await say(2975, "req-given-4", rest="off")
                stage, *rest = await stands(here, lead)
                assert stage != "won" and rest == [None, 0, 0]

    run(exercise())
