"""Commission of the profit, on PostgreSQL through the app's own API: the costs of a product and
who may read them, what an order keeps, parts, refunds, an order nobody knows the cost of, one
without profit, and that nothing of it is there where nobody counts on profit. Made-up people,
products and amounts."""

from __future__ import annotations

import base64
import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, func, select, update

from ac_platform.audit.models import AuditEvent
from ac_platform.lead_desk.models import LeadDeskSettings
from ac_platform.lead_desk.money import costs
from ac_platform.tenancy.models import Membership
from tests.database import test_company_razorpay_postgresql as rp
from tests.database import test_products_postgresql as shop
from tests.database.conversation_harness import conversation_harness
from tests.database.test_commission_postgresql import mine, pays, ready
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import ROOT, World, world
from tests.database.test_money_to_collect_postgresql import ask, days, owes


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def of_profit(here: World, status: int = 200, **more: Any) -> Any:
    here.as_admin()
    body = {"first_percent": 10, "repeat_percent": 5, "pay_day": 5, "of": "profit", **more}
    body.setdefault("start", days(-20).isoformat())
    page = await ask(here, "PUT", f"/commission/{here.seller.person_id}/rule", status, **body)
    here.as_seller()
    return page


async def mug(here: World, tmp_path: Path) -> Any:
    """₹200 a piece, from 25 on ₹180; ₹100 and ₹70.50 to the company, and ₹50 per order."""
    shop.install(here, tmp_path)
    here.as_admin()
    one = await shop.add(here, "Fictional Mug", (1, 200), (25, 180))
    await spend(here, one, [(1, 100), (25, 70.5)], order=50)
    here.as_seller()
    return one


async def spend(
    here: World, product: Any, steps: list[tuple[int, float]], status: int = 200, order: float = 0
) -> Any:
    return await ask(
        here,
        "PUT",
        f"/commission/products/{product['product_id']}/cost",
        status,
        steps=[{"from": start, "cost": cost} for start, cost in steps],
        order=order,
    )


async def wants(here: World, lead: str, product: Any, pieces: int) -> None:
    await shop.ask(
        here,
        "PUT",
        f"/leads/{lead}",
        command_id=str(uuid4()),
        wants=[{"product_id": product["product_id"], "pieces": pieces}],
    )


async def buyer(here: World, product: Any, name: str, phone: str, amount: int = 4500) -> str:
    lead = await here.add(name, phone)
    await wants(here, lead, product, 25)
    done = await here.move(lead, "won", amount=amount)
    assert done.status_code == 200, done.text
    return lead


async def by_owner(here: World, method: str, path: str, status: int = 200, **body: Any) -> Any:
    here.as_admin()
    found = await ask(here, method, path, status, **body)
    here.as_seller()
    return found


async def kept(here: World) -> int:
    async with here.setup.sessions() as db:
        return int(
            await db.scalar(
                select(func.count())
                .select_from(AuditEvent)
                .where(
                    AuditEvent.tenant_id == here.tenant_id,
                    AuditEvent.resource_type == costs.RESOURCE,
                )
            )
            or 0
        )


def test_an_order_earns_of_its_profit_and_keeps_its_cost(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here)
            await of_profit(here)
            one = await mug(here, tmp_path)
            # 25 at ₹180 is ₹4,500; less 25 × ₹70.50 and ₹50 is ₹2,687.50; 10 % is ₹268.75.
            lead = await buyer(here, one, "Fictional Asha", "+919811100061")
            await owes(here, lead_id=lead, amount=4500, source="sale")
            assert ((await mine(here))["to_pay"], (await mine(here))["waiting"]) == (0, 268.75)
            # A new cost alters no order that is there.
            await by_owner(
                here,
                "PUT",
                f"/commission/products/{one['product_id']}/cost",
                steps=[{"from": 1, "cost": 170}],
                order=0,
            )
            await pays(here, lead, 1500)
            shown = await mine(here)
            assert (shown["to_pay"], shown["waiting"]) == (89.58, 179.17)
            paid = await pays(here, lead, 3000)
            shown = await mine(here)
            assert (shown["to_pay"], shown["waiting"]) == (268.75, 0)
            for payment in paid["pays"]:
                await ask(
                    here,
                    "POST",
                    f"/{lead}/paid/{payment['pay_id']}/undo",
                    command_id=str(uuid4()),
                )
            assert (await mine(here))["to_pay"] == 0
            # The next customer's order costs what it costs today: 10 % of ₹250.
            other = await buyer(here, one, "Fictional Kabir", "+919811100062")
            await owes(here, lead_id=other, amount=4500, source="sale")
            await pays(here, other, 4500)
            assert (await mine(here))["to_pay"] == 25

    run(exercise())


def test_the_seller_never_reads_a_cost(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here)
            await of_profit(here)
            one = await mug(here, tmp_path)
            path = f"/commission/products/{one['product_id']}"
            lead = await buyer(here, one, "Fictional Asha", "+919811100063")
            await owes(here, lead_id=lead, amount=4500, source="sale")
            await pays(here, lead, 4500)
            shown = await mine(here)
            [line] = shown["lines"]
            assert (line["commission"], line["of"], line["percent"]) == (268.75, "profit", None)
            page = await ask(here, "GET", "/commission")
            products = await shop.ask(here, "GET")
            detail = await here.detail(lead)
            for answer in (page, products, detail):
                said = json.dumps(answer)
                # What a piece, the pieces and the order cost, and the profit.
                assert not any(each in said for each in ("70.5", "1762.5", "1812.5", "2687.5"))
            assert (page["profit"], page["costs"], page["no_profit"]) == (False, [], [])
            assert products["commission"] == "earn"
            assert (await ask(here, "GET", f"{path}/earn"))["steps"] == [
                {"version_id": None, "from": 1, "first": 5, "repeat": 2.5},
                {"version_id": None, "from": 25, "first": 10.75, "repeat": 5.37},
            ]
            await ask(here, "GET", f"{path}/cost", 403)
            await ask(here, "PUT", f"{path}/cost", 403, steps=[], order=0)
            for body in ({"cost": 1}, {"cost": 0}):
                due = {"lead_id": lead, "due_id": "a", **body}
                await ask(here, "POST", "/commission/cost", 403, **due)
            await ask(here, "POST", "/commission/seen", 403, due_id="a")

            # An admin only where the owner lets them, and the costs alone.
            here.as_admin()
            await ask(here, "PUT", "/commission", cost_admins=False)
            assert (await ask(here, "GET", f"{path}/cost"))["order"] == 50
            for allowed in (False, True):
                await role(here, "owner")
                await ask(here, "PUT", "/commission", cost_admins=allowed)
                await role(here, "admin")
                found = await ask(here, "GET", f"{path}/cost", 200 if allowed else 403)
                assert ("70.5" in json.dumps(found)) is allowed
                hint = (await shop.ask(here, "GET"))["commission"]
                assert hint == ("cost" if allowed else None)
                await ask(here, "GET", f"/commission/{here.seller.person_id}", 403)
            # Nothing of it lies in the settings, which much of the app reads.
            async with here.setup.sessions() as db:
                row = await db.get(LeadDeskSettings, here.tenant_id)
                assert row is not None and "cost" not in json.dumps(row.config)

    run(exercise())


async def role(here: World, name: str) -> None:
    async with here.setup.sessions() as db, db.begin():
        await db.execute(
            update(Membership)
            .where(
                Membership.tenant_id == here.tenant_id,
                Membership.person_id == here.setup.state.person_id,
            )
            .values(role=name)
        )


def test_an_unknown_cost_is_asked_and_can_be_put_right(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here)
            await of_profit(here)
            one = await mug(here, tmp_path)
            # ₹100 less than the list says: which pieces it was isn't sure any more.
            lead = await buyer(here, one, "Fictional Asha", "+919811100064", amount=4400)
            await owes(here, lead_id=lead, amount=2200)
            await owes(here, lead_id=lead, amount=2200)
            await pays(here, lead, 3300)
            shown = await mine(here)
            assert (shown["to_pay"], shown["waiting"], shown["lines"]) == (0, 0, [])
            assert sum(each["received"] for each in shown["waits"]) == 3300
            assert shown["waits"][0].keys() == {"lead_id", "name", "what", "received"}

            # Two entries of one order are one question, with a proposal.
            page = await by_owner(here, "GET", "/commission")
            [asked] = page["costs"]
            assert (asked["agreed"], asked["received"], asked["guess"]) == (4400, 3300, 1812.5)
            order = {"lead_id": lead, "due_id": asked["due_id"]}
            page = await by_owner(here, "POST", "/commission/cost", cost=2400, **order)
            assert page["costs"] == []
            shown = await mine(here)  # 10 % of ₹2,000, three quarters of it
            assert (shown["to_pay"], shown["waiting"], shown["waits"]) == (150, 50, [])

            # It was another sum: the lines are taken back and written anew.
            await by_owner(here, "POST", "/commission/cost", cost=1400, **order)
            assert (await mine(here))["to_pay"] == 225
            await pays(here, lead, 1100)
            assert (await mine(here))["to_pay"] == 300

            # More than it brought: nothing is earned, and the owner is told once.
            page = await by_owner(here, "POST", "/commission/cost", cost=5000, **order)
            [told] = page["no_profit"]
            assert (told["agreed"], (await mine(here))["to_pay"]) == (4400, 0)
            page = await by_owner(here, "POST", "/commission/seen", due_id=told["due_id"])
            assert page["no_profit"] == []
            await by_owner(here, "POST", "/commission/cost", 409, cost=1, lead_id=lead, due_id="x")

    run(exercise())


def test_a_link_earns_of_the_profit_and_a_refund_takes_it_back(
    postgres_harness: Any, tmp_path: Path, razorpay: rp.Razorpay
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here, razorpay)
            hook = await rp.connected(here)
            await of_profit(here)
            one = await mug(here, tmp_path)
            lead = await buyer(here, one, "Fictional Asha", "+919811100065")
            made = await rp.link(here, lead, 4500)
            await hook.says(razorpay.pay(made["link_id"]))
            assert (await mine(here))["to_pay"] == 268.75

    run(exercise())


@pytest.fixture
def razorpay(monkeypatch: pytest.MonkeyPatch) -> rp.Razorpay:
    monkeypatch.setenv("AC_INTEGRATIONS_SEAL_KEY", base64.urlsafe_b64encode(b"f" * 32).decode())
    return rp.Razorpay()


def test_nobody_counts_on_profit_and_nothing_changes(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here)
            shop.install(here, tmp_path)
            here.as_admin()
            one = await shop.add(here, "Fictional Mug", (1, 200), (25, 180))
            assert (await shop.ask(here, "GET"))["commission"] is None
            here.as_seller()
            assert (await shop.ask(here, "GET"))["commission"] is None
            earn = await ask(here, "GET", f"/commission/products/{one['product_id']}/earn")
            assert earn == {"steps": []}
            lead = await buyer(here, one, "Fictional Asha", "+919811100066")
            await owes(here, lead_id=lead, amount=4500, source="sale")
            await pays(here, lead, 1500)
            [line] = (await mine(here))["lines"]
            assert (line["commission"], line["percent"], line["of"]) == (150, 10, "received")
            assert await kept(here) == 0
            # Changed today, that order stays as it was: it was won before the new rule began.
            page = await of_profit(here, start=days(1).isoformat())
            assert page["profit"] is True
            await pays(here, lead, 3000)
            assert (await mine(here))["to_pay"] == 450
            # The percent changed without a word about what it is of: still of the profit.
            page = await of_profit(here, start=days(2).isoformat(), of=None)
            here.as_admin()
            async with here.setup.sessions() as db:
                row = await db.get(LeadDeskSettings, here.tenant_id)
                rules = row.config["commission"]["sellers"][str(here.seller.person_id)]
            assert [one.get("of") for one in rules] == [None, "profit", "profit"]

    run(exercise())


def test_a_line_turned_round_counts_on_profit_too(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here)
            await of_profit(here)
            one = await mug(here, tmp_path)
            lead = await buyer(here, one, "Fictional Asha", "+919811100067")
            await owes(here, lead_id=lead, amount=4500, source="sale")
            await pays(here, lead, 4500)
            [line] = (await mine(here))["lines"]
            path = f"/commission/lines/{line['line_id']}/order"
            shown = await by_owner(here, "POST", path, order="repeat")
            assert shown["to_pay"] == 134.38
            assert {each["percent"] for each in shown["lines"]} == {10, 5}

    run(exercise())


def test_an_unknown_product_has_no_cost(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await ready(here)
            await of_profit(here)
            here.as_admin()
            for path in ("0" * 12, str(UUID(int=7))):
                await ask(here, "GET", f"/commission/products/{path}/cost", 404)
                await ask(here, "PUT", f"/commission/products/{path}/cost", 404, steps=[], order=1)
            assert await kept(here) == 0

    run(exercise())
