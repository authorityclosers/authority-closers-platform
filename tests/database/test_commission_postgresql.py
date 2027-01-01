"""Commission on money received, on PostgreSQL through the app's own API: the example to the
paisa, a refund, a second report of the same payment, who may see what, a customer who went to
another seller, "Paid" by hand, money that came by a payment link, before the lead was won or
for a later order, and what the owner puts right. Made-up people and orders."""

from __future__ import annotations

import asyncio
import base64
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, func, select, update

from ac_platform.audit.models import AuditEvent
from ac_platform.lead_desk.models import Lead, LeadDealAmount
from ac_platform.lead_desk.money.commission import RESOURCE
from ac_platform.tenancy.models import Membership
from tests.database import test_company_razorpay_postgresql as rp
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_account_library_postgresql import _session
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_lead_desk_merge_undo_postgresql import merge
from tests.database.test_lead_desk_permission_postgresql import be_owner
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, World, later, world
from tests.database.test_money_to_collect_postgresql import ask, days, install, owes


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def set_up(here: World, seller: UUID | None = None) -> None:
    here.as_admin()
    await ask(here, "PUT", "/commission", on=True)
    await ask(
        here,
        "PUT",
        f"/commission/{seller or here.seller.person_id}/rule",
        first_percent=10,
        repeat_percent=5,
        start=days(-30).isoformat(),
        pay_day=5,
    )
    here.as_seller()


async def sell(here: World, name: str, phone: str, amount: int | None = 9950) -> str:
    lead = await here.add(name, phone)
    more = {"amount": amount} if amount is not None else {}
    done = await here.move(lead, "won", **more)
    assert done.status_code == 200, done.text
    return lead


async def pays(here: World, lead: str, amount: float, status: int = 200, **more: Any) -> Any:
    body = {"command_id": str(uuid4()), "amount": amount, **more}
    return await ask(here, "POST", f"/{lead}/paid", status, **body)


async def mine(here: World) -> Any:
    return (await ask(here, "GET", "/commission"))["mine"]


async def written(here: World) -> int:
    async with here.setup.sessions() as db:
        return int(
            await db.scalar(
                select(func.count())
                .select_from(AuditEvent)
                .where(AuditEvent.tenant_id == here.tenant_id, AuditEvent.resource_type == RESOURCE)
            )
            or 0
        )


def test_off_writes_and_shows_nothing(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            lead = await sell(here, "Fictional Asha", "+919811100021")
            await owes(here, lead_id=lead, amount=9950, source="sale")
            await pays(here, lead, 4975)
            assert await written(here) == 0
            page = await ask(here, "GET", "/commission")
            assert (page["on"], page["mine"], page["can_set"]) == (False, None, False)
            await ask(here, "GET", f"/commission/{here.seller.person_id}", 404)
            await ask(here, "PUT", "/commission", 403, on=True)
            here.as_admin()  # an admin isn't the owner
            await ask(here, "PUT", "/commission", 403, on=True)

    run(exercise())


def test_the_example_a_refund_and_the_same_payment_twice(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            await be_owner(here)
            await set_up(here)
            lead = await sell(here, "Fictional Asha", "+919811100022")
            await owes(here, lead_id=lead, amount=9950, source="sale")
            # Won, and no money yet: ₹0 earned.
            before = await mine(here)
            assert (before["to_pay"], before["waiting"], before["lines"]) == (0, 995, [])

            twice = str(uuid4())
            for _ in range(2):
                await pays(here, lead, 4975, command_id=twice)
            assert [line["commission"] for line in (await mine(here))["lines"]] == [497.5]
            await pays(here, lead, 4975)
            await owes(here, lead_id=lead, amount=4975)
            again = await pays(here, lead, 4975)
            shown = await mine(here)
            assert sorted(line["commission"] for line in shown["lines"]) == [248.75, 497.5, 497.5]
            assert {line["order"] for line in shown["lines"]} == {"first", "repeat"}
            assert (shown["to_pay"], shown["waiting"]) == (1243.75, 0)

            # Every payment taken back: the total is exactly 0, by lines of their own.
            for payment in again["pays"]:
                for _ in range(2):
                    await ask(
                        here,
                        "POST",
                        f"/{lead}/paid/{payment['pay_id']}/undo",
                        command_id=str(uuid4()),
                    )
            shown = await mine(here)
            assert shown["to_pay"] == 0 and len(shown["lines"]) == 6
            assert {line["state"] for line in shown["lines"]} == {"back"}
            assert await written(here) == 6

    run(exercise())


def test_paid_by_hand_and_a_refund_after_it(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            await be_owner(here)
            await set_up(here)
            person = here.seller.person_id
            lead = await sell(here, "Fictional Asha", "+919811100023")
            await owes(here, lead_id=lead, amount=9950)
            first = await pays(here, lead, 4975)
            body = {"command_id": str(uuid4()), "day": days(0).isoformat(), "reference": "UTR 1"}
            await ask(here, "POST", f"/commission/{person}/paid", 403, amount=497.5, **body)
            here.as_admin()
            await ask(here, "POST", f"/commission/{person}/paid", 409, amount=497, **body)
            for _ in range(2):
                done = await ask(here, "POST", f"/commission/{person}/paid", amount=497.5, **body)
            assert (done["to_pay"], done["paid"], len(done["payouts"])) == (0, 497.5, 1)
            assert done["lines"][0]["state"] == "paid"
            assert done["payouts"][0]["reference"] == "UTR 1"

            # The buyer gets the money back: it comes off the next payment, and is shown.
            await ask(
                here,
                "POST",
                f"/{lead}/paid/{first['pays'][0]['pay_id']}/undo",
                command_id=str(uuid4()),
            )
            owed = await ask(here, "GET", f"/commission/{person}")
            assert (owed["to_pay"], owed["paid"]) == (-497.5, 497.5)
            body["command_id"] = str(uuid4())
            await ask(here, "POST", f"/commission/{person}/paid", 409, amount=497.5, **body)
            await pays(here, lead, 9950)
            assert (await ask(here, "GET", f"/commission/{person}"))["to_pay"] == 497.5

            # "Paid" by mistake stays in the list, struck out.
            back = await ask(
                here, "POST", f"/commission/payouts/{done['payouts'][0]['payout_id']}/undo"
            )
            assert back["payouts"][0]["undone"] and (back["to_pay"], back["paid"]) == (995, 0)

    run(exercise())


def test_a_seller_sees_only_their_own(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            await be_owner(here)
            await set_up(here)
            lead = await sell(here, "Fictional Asha", "+919811100024")
            await owes(here, lead_id=lead, amount=9950)
            await pays(here, lead, 4975)
            for role in ("member", "manager", "admin", "finance", "viewer"):
                other = await seed(here.setup.engine, tenant_id=here.tenant_id, role=role)
                here.client.cookies.set(
                    here.setup.settings.session_cookie_name, await _session(here.setup, other)
                )
                page = await ask(here, "GET", "/commission")
                assert page["mine"]["lines"] == [] and page["mine"]["to_pay"] == 0
                assert page["sellers"] == [] and page["questions"] == []
                refused = await ask(here, "GET", f"/commission/{here.seller.person_id}", 403)
                assert refused["detail"] == "You see your own commission here."
            here.as_seller()
            assert (await ask(here, "GET", f"/commission/{here.seller.person_id}"))["to_pay"]
            here.as_admin()
            await ask(here, "GET", f"/commission/{uuid4()}", 404)

    run(exercise())


def test_a_customer_with_another_seller_by_now(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            await be_owner(here)
            await set_up(here)
            lead = await sell(here, "Fictional Asha", "+919811100025")
            await owes(here, lead_id=lead, amount=9950)
            await pays(here, lead, 4975)
            other = await seed(here.setup.engine, tenant_id=here.tenant_id, role="member")
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(lead))
                    .values(owner_person_id=other.person_id)
                )
            here.as_admin()
            second = await pays(here, lead, 4975)
            assert second["person"]["left"] == 0
            page = await ask(here, "GET", "/commission")
            [question] = page["questions"]
            assert question["received"] == 4975 and len(question["people"]) == 2
            [row] = [one for one in page["sellers"] if one["to_pay"]]
            assert row["to_pay"] == 497.5  # the first half stands, the second waits
            who = {"lead_id": lead, "due_id": question["due_id"]}
            await ask(here, "POST", "/commission/decide", 422, person_id=str(uuid4()), **who)
            page = await ask(
                here, "POST", "/commission/decide", person_id=str(here.seller.person_id), **who
            )
            assert page["questions"] == []
            [row] = [one for one in page["sellers"] if one["to_pay"]]
            assert (row["person_id"], row["to_pay"]) == (str(here.seller.person_id), 995)
            await ask(here, "POST", "/commission/decide", 409, person_id=None, **who)

    run(exercise())


def test_a_new_rule_leaves_what_was_earned(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            await be_owner(here)
            # Money that came in before this was switched on, and since the start day, counts.
            lead = await sell(here, "Fictional Asha", "+919811100026")
            await owes(here, lead_id=lead, amount=9950)
            await pays(here, lead, 4975)
            await set_up(here)
            assert (await mine(here))["to_pay"] == 497.5
            here.as_admin()
            path = f"/commission/{here.seller.person_id}/rule"
            rule = {"first_percent": 20, "repeat_percent": 1, "pay_day": 31}
            await ask(here, "PUT", path, 422, start=days(-40).isoformat(), **rule)
            await ask(here, "PUT", path, 422, **{**rule, "first_percent": 7.125})
            await ask(here, "PUT", path, start=days(0).isoformat(), **rule)
            here.as_seller()
            assert (await mine(here))["to_pay"] == 497.5
            await pays(here, lead, 4975)
            assert (await mine(here))["to_pay"] == 1492.5
            # Two payments at one moment: a line each, never one twice.
            await owes(here, lead_id=lead, amount=2000)
            await asyncio.gather(*(pays(here, lead, 1000) for _ in range(2)))
            assert (await mine(here))["to_pay"] == 1512.5
            assert await written(here) == 4

    run(exercise())


def test_a_seller_who_left_is_still_paid(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            await be_owner(here)
            await set_up(here)
            person = here.seller.person_id
            lead = await sell(here, "Fictional Asha", "+919811100027")
            await owes(here, lead_id=lead, amount=9950)
            await pays(here, lead, 4975)
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Membership)
                    .where(Membership.person_id == person)
                    .values(status="inactive", ended_at=func.now())
                )
            here.as_admin()
            [row] = [
                one
                for one in (await ask(here, "GET", "/commission"))["sellers"]
                if one["person_id"] == str(person)
            ]
            assert row["to_pay"] == 497.5
            done = await ask(
                here,
                "POST",
                f"/commission/{person}/paid",
                amount=497.5,
                command_id=str(uuid4()),
                day=days(0).isoformat(),
            )
            assert (done["to_pay"], done["paid"]) == (0, 497.5)

    run(exercise())


@pytest.fixture
def razorpay(monkeypatch: pytest.MonkeyPatch) -> rp.Razorpay:
    monkeypatch.setenv("AC_INTEGRATIONS_SEAL_KEY", base64.urlsafe_b64encode(b"f" * 32).decode())
    return rp.Razorpay()


async def ready(here: World, razorpay: rp.Razorpay | None = None) -> None:
    if razorpay is None:
        install(here)
    else:
        rp.install(here, razorpay)
    await be_owner(here)
    await set_up(here)


def sums(view: Any) -> list[tuple[str, float]]:
    return [(line["order"], line["commission"]) for line in reversed(view["lines"])]


def test_a_later_win_is_a_repeat_order(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here)
            lead = await sell(here, "Fictional Asha", "+919811100031", 4975)
            await owes(here, lead_id=lead, amount=4975)
            await pays(here, lead, 4975)
            revision = (await here.detail(lead))["lead"]["revision"]
            here.as_admin()
            opened = await here.client.post(
                f"{BASE}/leads/{lead}/reopen",
                json={
                    "command_id": str(uuid4()),
                    "expected_revision": revision,
                    "step": "interested",
                    "next_action_at": f"{days(1).isoformat()}T10:00:00+05:30",
                },
                headers=WRITE,
            )
            assert opened.status_code == 200, opened.text
            assert (await here.move(lead, "won", amount=9950)).status_code == 200
            here.as_seller()
            await owes(here, lead_id=lead, amount=9950)
            await pays(here, lead, 9950)
            # 10 % of the first order's ₹4,975 and 5 % of the later ₹9,950.
            assert sums(await mine(here)) == [("first", 497.5), ("repeat", 497.5)]

    run(exercise())


def test_a_link_nobody_wrote_an_entry_for(
    postgres_harness: Any, tmp_path: Path, razorpay: rp.Razorpay
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here, razorpay)
            hook = await rp.connected(here)
            lead = await here.add("Fictional Asha", "+919811100032")
            made = await rp.link(here, lead, 9950, words="50 copies")
            paid = razorpay.pay(made["link_id"])
            for _ in range(2):  # the same message twice
                await hook.says(paid)
            shown = await mine(here)
            assert (shown["to_pay"], sums(shown)) == (995, [("first", 995)])
            assert (shown["lines"][0]["name"], shown["lines"][0]["what"]) == (
                "Fictional Asha",
                "50 copies",
            )
            assert await written(here) == 1
            # A part goes back: the rest earns as before.
            [payment] = razorpay.payments
            await hook.says(razorpay.refund(payment, 495_000))
            assert (await mine(here))["to_pay"] == 500
            await hook.says(razorpay.refund(payment, 500_000))
            assert (await mine(here))["to_pay"] == 0

    run(exercise())


def test_a_second_link_is_a_repeat_order(
    postgres_harness: Any, tmp_path: Path, razorpay: rp.Razorpay
) -> None:
    """What a link adds to the sale never makes the first order bigger."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here, razorpay)
            hook = await rp.connected(here)
            lead = await sell(here, "Fictional Asha", "+919811100033", 4975)
            for amount in (4975, 9950):
                await owes(here, lead_id=lead, amount=amount)
                made = await rp.link(here, lead, amount)
                await hook.says(razorpay.pay(made["link_id"]))
            shown = await mine(here)
            assert shown["to_pay"] == 995
            assert sums(shown) == [("first", 497.5), ("repeat", 497.5)]
            assert await written(here) == 2
            # Taken back to the paisa.
            first, second = razorpay.payments
            await hook.says(razorpay.refund(second, 33_333))
            assert (await mine(here))["to_pay"] == 978.33
            await hook.says(razorpay.refund(second, 961_667))
            await hook.says(razorpay.refund(first, 497_500))
            assert (await mine(here))["to_pay"] == 0

    run(exercise())


@pytest.mark.parametrize("same", [True, False])
def test_a_link_and_a_typed_payment_that_may_be_one(
    postgres_harness: Any, tmp_path: Path, razorpay: rp.Razorpay, same: bool
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here, razorpay)
            hook = await rp.connected(here)
            lead = await here.add("Fictional Asha", "+919811100034")
            made = await rp.link(here, lead, 9950)
            await hook.says(razorpay.pay(made["link_id"]))
            # Written down by hand as well, a little later.
            await owes(here, lead_id=lead, amount=9950)
            await pays(here, lead, 9950)
            shown = await ask(here, "GET", "/commission")
            assert (shown["mine"]["to_pay"], shown["same"]) == (995, [])  # never twice
            here.as_admin()
            [asked] = (await ask(here, "GET", "/commission"))["same"]
            assert (asked["name"], asked["amount"]) == ("Fictional Asha", 9950)
            body = {"lead_id": lead, "pay_id": asked["pay_id"], "same": same}
            here.as_seller()
            await ask(here, "POST", "/commission/same", 403, **body)
            here.as_admin()
            page = await ask(here, "POST", "/commission/same", **body)
            assert page["same"] == []
            await ask(here, "POST", "/commission/same", 409, **body)
            here.as_seller()
            assert (await mine(here))["to_pay"] == (995 if same else 1492.5)
            # The same answer in Money to collect: one payment of the two stands there.
            now = await ask(here, "GET", f"/{lead}")
            assert (now["person"]["left"], now["person"]["same"]) == (0, [])
            struck = [pay["undone_at"] is not None for pay in now["pays"]]
            assert sorted(struck) == ([False, True] if same else [False])
            # So what goes back of it is owed again, and earns nothing.
            [payment] = razorpay.payments
            await hook.says(razorpay.refund(payment, 295_000))
            now = await ask(here, "GET", f"/{lead}")
            assert (now["person"]["left"], now["person"]["same"]) == (2950 if same else 0, [])
            assert (await mine(here))["to_pay"] == (700 if same else 1197.5)

    run(exercise())


async def says_same(here: World, lead: str, same: bool) -> Any:
    """The question of Money to collect, answered there."""
    [asked] = (await ask(here, "GET", f"/{lead}"))["person"]["same"]
    body = {"command_id": str(uuid4()), "same": same}
    return await ask(here, "POST", f"/{lead}/paid/{asked['pay_id']}/same", **body)


async def stands(here: World, lead: str) -> tuple[int, int, float]:
    """What is left to collect, how often somebody is asked "one payment or two?" in all, and
    what the seller earned."""
    person = (await ask(here, "GET", f"/{lead}"))["person"]
    here.as_admin()
    asked = (await ask(here, "GET", "/commission"))["same"]
    here.as_seller()
    return person["left"], len(person["same"]) + len(asked), (await mine(here))["to_pay"]


async def both(
    here: World, razorpay: rp.Razorpay, hook: rp.Hook, lead: str, link_first: bool
) -> tuple[str, str]:
    """₹4,975 by a link and ₹4,975 typed, of ₹9,950: the link's payment and the typed one."""
    await owes(here, lead_id=lead, amount=9950, source="sale")
    made = await rp.link(here, lead, 4975)
    if link_first:
        await hook.says(razorpay.pay(made["link_id"]))
        known = {pay["pay_id"] for pay in (await ask(here, "GET", f"/{lead}"))["pays"]}
        shown = await pays(here, lead, 4975)
        [typed] = [pay["pay_id"] for pay in shown["pays"] if pay["pay_id"] not in known]
    else:
        [typed] = [pay["pay_id"] for pay in (await pays(here, lead, 4975))["pays"]]
        await hook.says(razorpay.pay(made["link_id"]))
    [payment] = razorpay.payments
    return payment, typed


@pytest.mark.parametrize("same", [True, False])
@pytest.mark.parametrize("link_first", [True, False])
def test_a_part_goes_back_while_money_to_collect_asks(
    postgres_harness: Any, tmp_path: Path, razorpay: rp.Razorpay, link_first: bool, same: bool
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here, razorpay)
            hook = await rp.connected(here)
            lead = await sell(here, "Fictional Asha", "+919811100041")
            payment, _ = await both(here, razorpay, hook, lead, link_first)
            assert await stands(here, lead) == (4975, 1, 497.5)
            # Still one question, and what counts until its answer is the payment before it.
            await hook.says(razorpay.refund(payment, 100_000))
            assert await stands(here, lead) == (
                (5975, 1, 397.5) if link_first else (4975, 1, 497.5)
            )
            await says_same(here, lead, same)
            assert await stands(here, lead) == ((5975, 0, 397.5) if same else (1000, 0, 895))
            await hook.says(razorpay.refund(payment, 397_500))
            assert await stands(here, lead) == ((9950, 0, 0) if same else (4975, 0, 497.5))

    run(exercise())


@pytest.mark.parametrize("link_first", [True, False])
def test_the_typed_one_of_two_is_taken_back(
    postgres_harness: Any, tmp_path: Path, razorpay: rp.Razorpay, link_first: bool
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here, razorpay)
            hook = await rp.connected(here)
            lead = await sell(here, "Fictional Asha", "+919811100042")
            payment, typed = await both(here, razorpay, hook, lead, link_first)
            undo = f"/{lead}/paid/{typed}/undo"
            await ask(here, "POST", undo, command_id=str(uuid4()))
            # Nothing is left to ask: the link's payment stands alone, once.
            assert await stands(here, lead) == (4975, 0, 497.5)
            await hook.says(razorpay.refund(payment, 100_000))
            assert await stands(here, lead) == (5975, 0, 397.5)

    run(exercise())


@pytest.mark.parametrize("same", [True, False])
def test_the_question_goes_along_with_a_merge(
    postgres_harness: Any, tmp_path: Path, razorpay: rp.Razorpay, same: bool
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here, razorpay)
            hook = await rp.connected(here)
            kept = await here.add("Fictional Asha", "+919811100043")
            other = await sell(here, "Fictional Asha B", "+919811100044")
            payment, _ = await both(here, razorpay, hook, other, False)
            assert await stands(here, other) == (4975, 1, 497.5)
            await merge(here, kept, other)
            assert await stands(here, kept) == (4975, 1, 497.5)
            await hook.says(razorpay.refund(payment, 100_000))
            assert await stands(here, kept) == (4975, 1, 497.5)
            await says_same(here, kept, same)
            assert await stands(here, kept) == ((5975, 0, 397.5) if same else (1000, 0, 895))

    run(exercise())


@pytest.mark.parametrize("same", [True, False])
def test_a_merge_brings_the_two_together(
    postgres_harness: Any, tmp_path: Path, razorpay: rp.Razorpay, same: bool
) -> None:
    """Typed on one lead, by a link on the other one that owed nothing: only the owner is
    asked, and that answer settles Money to collect too."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here, razorpay)
            hook = await rp.connected(here)
            kept = await sell(here, "Fictional Asha", "+919811100045")
            await owes(here, lead_id=kept, amount=9950, source="sale")
            await pays(here, kept, 4975)
            other = await here.add("Fictional Asha B", "+919811100046")
            made = await rp.link(here, other, 4975)
            await hook.says(razorpay.pay(made["link_id"]))
            assert (await mine(here))["to_pay"] == 995  # two customers, two payments
            # It was one sale, so one of them goes out of Won first, as the app says.
            here.as_admin()
            moved = await here.move(other, "interested", nextActionAt=later(days=2))
            assert moved.status_code == 200, moved.text
            here.as_seller()
            await merge(here, kept, other, owner_person_id=str(here.seller.person_id))
            # Asked once, and nothing is taken back before the answer.
            assert await stands(here, kept) == (4975, 1, 995)
            here.as_admin()
            [asked] = (await ask(here, "GET", "/commission"))["same"]
            body = {"lead_id": kept, "pay_id": asked["pay_id"], "same": same}
            await ask(here, "POST", "/commission/same", **body)
            here.as_seller()
            assert await stands(here, kept) == (4975, 0, 497.5 if same else 995)
            [payment] = razorpay.payments
            await hook.says(razorpay.refund(payment, 100_000))
            assert await stands(here, kept) == ((5975, 0, 397.5) if same else (4975, 0, 895))

    run(exercise())


def test_a_test_lead_earns_nothing(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here)
            lead = await sell(here, "Fictional Asha", "+919811100035")
            await owes(here, lead_id=lead, amount=9950)
            async with here.setup.sessions() as db, db.begin():
                await db.execute(update(Lead).where(Lead.id == UUID(lead)).values(test_data=True))
            await pays(here, lead, 4975)
            shown = await mine(here)
            assert (shown["to_pay"], shown["waiting"], shown["lines"]) == (0, 0, [])
            assert await written(here) == 0

    run(exercise())


def test_money_from_before_the_win_is_written_with_it(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here)
            lead = await here.add("Fictional Asha", "+919811100036")
            await owes(here, lead_id=lead, amount=9950)
            await pays(here, lead, 4975)
            assert (await mine(here))["lines"] == [] and await written(here) == 0
            assert (await here.move(lead, "won", amount=9950)).status_code == 200
            assert await written(here) == 1
            # So it stands, whoever the customer goes to and wherever the lead lies.
            here.as_admin()
            gone = await here.client.post(
                f"{BASE}/leads/bin",
                json={"command_id": str(uuid4()), "lead_ids": [lead]},
                headers=WRITE,
            )
            assert gone.status_code == 200, gone.text
            here.as_seller()
            shown = await mine(here)
            assert (shown["to_pay"], shown["lines"][0]["name"]) == (497.5, "Fictional Asha")

    run(exercise())


def test_the_owner_turns_a_line_round(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here)
            lead = await sell(here, "Fictional Asha", "+919811100037")
            await owes(here, lead_id=lead, amount=9950)
            await pays(here, lead, 4975)
            [line] = (await mine(here))["lines"]
            path = f"/commission/lines/{line['line_id']}/order"
            await ask(here, "POST", path, 403, order="repeat")
            here.as_admin()
            await ask(here, "POST", f"/commission/lines/{uuid4().hex}/order", 404, order="repeat")
            shown = await ask(here, "POST", path, order="repeat")
            # Nothing is edited: the old line, the one that takes it back, and the new one.
            assert sorted(one["commission"] for one in shown["lines"]) == [-497.5, 248.75, 497.5]
            assert shown["to_pay"] == 248.75 and await written(here) == 3
            await ask(here, "POST", path, 409, order="first")
            # The other half of the same order follows.
            await pays(here, lead, 4975)
            shown = await ask(here, "GET", f"/commission/{here.seller.person_id}")
            assert shown["to_pay"] == 497.5
            # And back again, for a payment that was paid out by then.
            await ask(
                here,
                "POST",
                f"/commission/{here.seller.person_id}/paid",
                command_id=str(uuid4()),
                day=days(0).isoformat(),
                amount=497.5,
            )
            line = next(one for one in shown["lines"] if one["state"] == "earned")
            path = f"/commission/lines/{line['line_id']}/order"
            shown = await ask(here, "POST", path, order="first")
            assert (shown["to_pay"], shown["paid"]) == (248.75, 497.5)

    run(exercise())


def test_nobody_earns_can_be_changed(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here)
            lead = await sell(here, "Fictional Asha", "+919811100038")
            await owes(here, lead_id=lead, amount=9950)
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(lead))
                    .values(owner_person_id=None, assigned_at=None)
                )
            here.as_admin()
            await pays(here, lead, 4975)
            [question] = (await ask(here, "GET", "/commission"))["questions"]
            who = {"lead_id": lead, "due_id": question["due_id"]}
            page = await ask(here, "POST", "/commission/decide", person_id=None, **who)
            assert page["questions"] == [] and page["nobody"] == [question]
            seller = str(here.seller.person_id)
            page = await ask(here, "POST", "/commission/decide", person_id=seller, **who)
            assert page["nobody"] == []
            [row] = [one for one in page["sellers"] if one["to_pay"]]
            assert (row["person_id"], row["to_pay"]) == (seller, 497.5)
            await ask(here, "POST", "/commission/decide", 409, person_id=None, **who)

    run(exercise())


@pytest.mark.parametrize("way", ["typed", "link"])
def test_a_customer_first_won_before_the_percent_began(
    postgres_harness: Any, tmp_path: Path, razorpay: rp.Razorpay, way: str
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here, razorpay)
            hook = await rp.connected(here)
            lead = await sell(here, "Fictional Asha", "+919811100051", 4975)
            old = datetime.now(UTC) - timedelta(days=200)
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(LeadDealAmount)
                    .where(LeadDealAmount.lead_id == UUID(lead))
                    .values(won_at=old, created_at=old)
                )
                await db.execute(
                    update(Lead).where(Lead.id == UUID(lead)).values(stage_at=old, assigned_at=old)
                )

            async def buys(amount: int) -> None:
                if way == "link":
                    made = await rp.link(here, lead, amount)
                    await hook.says(razorpay.pay(made["link_id"]))
                else:
                    await owes(here, lead_id=lead, amount=amount)
                    await pays(here, lead, amount)

            await buys(9950)
            assert (await mine(here))["to_pay"] == 0  # never unasked
            here.as_admin()
            [asked] = (await ask(here, "GET", "/commission"))["questions"]
            assert (asked["why"], asked["received"], len(asked["people"])) == ("early", 9950, 1)
            decide = {
                "lead_id": lead,
                "due_id": asked["due_id"],
                "person_id": str(here.seller.person_id),
            }
            page = await ask(here, "POST", "/commission/decide", **decide)
            assert page["questions"] == []
            here.as_seller()
            shown = await mine(here)
            assert (shown["to_pay"], sums(shown)) == (995, [("first", 995)])
            # It is no first order at all: the owner can say that too, and back.
            here.as_admin()
            for order, earned in (("repeat", 497.5), ("first", 995)):
                shown = await ask(here, "GET", f"/commission/{here.seller.person_id}")
                line = next(one for one in shown["lines"] if one["state"] == "earned")
                turned = await ask(
                    here, "POST", f"/commission/lines/{line['line_id']}/order", order=order
                )
                assert turned["to_pay"] == earned

    run(exercise())
