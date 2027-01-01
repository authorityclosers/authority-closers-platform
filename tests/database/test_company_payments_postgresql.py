"""What a company's own payment links do to a lead and to the money it owes, on PostgreSQL and
against the made-up Razorpay: each message by its name, once; a payment is never lost; a refund
lowers what its link raised; a typed payment and one by link may be the same. Made-up people."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, delete, func, select, update

from ac_platform.lead_desk.models import Lead, LeadDealAmount, LeadEvent
from ac_platform.lead_desk.money import settings as money_settings
from ac_platform.lead_desk.money.book import Book
from ac_platform.lead_desk.money.remind import step_now
from ac_platform.lead_desk.razorpay.links import desk_of
from ac_platform.tenancy.models import Membership
from tests.database.conversation_harness import conversation_harness
from tests.database.test_company_razorpay_postgresql import (
    BASE,
    KEY_ID,
    KEY_SECRET,
    WRITE,
    Hook,
    Razorpay,
    ask,
    connected,
    install,
    link,
    money,
)
from tests.database.test_company_razorpay_postgresql import (
    seal as seal,
)
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import ROOT, World, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def paid_id(message: dict[str, Any]) -> str:
    return str(message["payload"]["payment"]["entity"]["id"])


async def owes(here: World, lead: str, amount: float) -> None:
    body = {"command_id": str(uuid4()), "lead_id": lead, "amount": amount}
    answer = await here.client.post(f"{BASE}/money", json=body, headers=WRITE)
    assert answer.status_code == 201, answer.text


async def purse(here: World, lead: str) -> Any:
    answer = await here.client.get(f"{BASE}/money/{lead}")
    assert answer.status_code == 200, answer.text
    return answer.json()


async def left(here: World, lead: str) -> float:
    return float((await purse(here, lead))["person"]["left"])


async def got_paid(here: World, lead: str, amount: float) -> Any:
    body = {"command_id": str(uuid4()), "amount": amount}
    answer = await here.client.post(f"{BASE}/money/{lead}/paid", json=body, headers=WRITE)
    assert answer.status_code == 200, answer.text
    return answer.json()


async def says_same(here: World, lead: str, pay: str, same: bool, status: int = 200) -> Any:
    answer = await here.client.post(
        f"{BASE}/money/{lead}/paid/{pay}/same",
        json={"command_id": str(uuid4()), "same": same},
        headers=WRITE,
    )
    assert answer.status_code == status, answer.text
    return answer.json()


async def did(here: World, lead: str) -> list[str]:
    async with here.setup.sessions() as db:
        rows = await db.scalars(
            select(LeadEvent.data["sale"]["did"].as_string())
            .where(LeadEvent.lead_id == UUID(lead), LeadEvent.data["sale"].is_not(None))
            .order_by(LeadEvent.created_at)
        )
        return [one for one in rows.all() if one]


async def role(here: World, name: str) -> None:
    async with here.setup.sessions() as db, db.begin():
        await db.execute(
            update(Membership)
            .where(Membership.person_id == here.seller.person_id)
            .values(role=name)
        )


async def put_in_bin(here: World, lead: str, binned: bool = True) -> None:
    async with here.setup.sessions() as db, db.begin():
        await db.execute(
            update(Lead)
            .where(Lead.id == UUID(lead))
            .values(binned_at=func.now() if binned else None)
        )


def test_a_link_ends_once(postgres_harness: Any, tmp_path: Path) -> None:
    """Razorpay's own word after "End this link", and a second look at an expired one."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            hook = await connected(here)
            lead = await here.add("Fictional End", "+919811100102")
            one = (await link(here, lead, 100))["link_id"]
            await ask(here, "POST", f"/leads/{lead}/links/{one}/end")
            before = await here.stored(lead)
            cancelled = razorpay.message("payment_link.cancelled", payment_link=razorpay.links[one])
            assert await hook.says(cancelled) == "ended"
            assert await hook.says(cancelled) == "ended"
            after = await here.stored(lead)
            assert (after.payload, after.updated_at) == (before.payload, before.updated_at)
            assert (await did(here, lead)).count("link_off") == 1

            two = (await link(here, lead, 200))["link_id"]
            razorpay.links[two]["status"] = "expired"
            for _ in range(2):
                looked = await ask(here, "POST", f"/leads/{lead}/links/{two}/look")
                assert looked["links"][0]["state"] == "ended"
            expired = razorpay.message("payment_link.expired", payment_link=razorpay.links[two])
            assert await hook.says(expired) == "ended"
            assert (await did(here, lead)).count("link_off") == 2
            # Paid in the last moment before it ran out, heard of after it.
            assert await hook.says(razorpay.pay(two)) == "paid"
            assert await money(here, lead) == ("won", 200)

    run(exercise())


def test_only_a_refund_that_went_through_counts(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            hook = await connected(here)
            lead = await here.add("Fictional Refund", "+919811100103")
            made = (await link(here, lead, 5000))["link_id"]
            look = f"/leads/{lead}/links/{made}/look"
            paid = razorpay.pay(made)
            await hook.says(paid)
            payment = paid_id(paid)
            assert await hook.says(razorpay.refund(payment, 200000, "failed")) == "other"
            assert await hook.says(razorpay.refund(payment, 100000, "pending")) == "other"
            # The payment's own sum holds the one that is only asked for: a look and a late
            # message take nothing for it.
            assert (await ask(here, "POST", look))["links"][0]["back"] == 0
            late = razorpay.message(
                "payment_link.paid",
                payment_link=razorpay.links[made],
                payment=razorpay.payments[payment],
            )
            await hook.says(late)
            assert await money(here, lead) == ("won", 5000)
            # A name we don't act on, whatever it carries.
            odd = razorpay.message(
                "payment_link.updated",
                payment_link={**razorpay.links[made], "status": "cancelled"},
                payment={**razorpay.payments[payment], "id": "pay_FictionalOdd"},
            )
            assert await hook.says(odd) == "other"
            assert await money(here, lead) == ("won", 5000)
            # Two refunds of one amount are two; seen by a look and heard of, each counts once.
            first = razorpay.refund(payment, 50000)
            second = razorpay.refund(payment, 50000)
            await hook.says(first)
            assert await money(here, lead) == ("won", 4500)
            assert (await ask(here, "POST", look))["links"][0]["back"] == 1000
            await hook.says(second)
            assert await money(here, lead) == ("won", 4000)

    run(exercise())


def test_money_for_a_lead_in_the_bin_or_gone_is_kept(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            hook = await connected(here)
            binned = await here.add("Fictional Bin", "+919811100101")
            gone = await here.add("Fictional Gone", "+919811100120")
            await owes(here, binned, 100)
            one, two = await link(here, binned, 100), await link(here, gone, 300)
            unpaid = await link(here, binned, 70)
            await put_in_bin(here, binned)
            async with here.setup.sessions() as db, db.begin():
                await db.execute(delete(LeadEvent).where(LeadEvent.lead_id == UUID(gone)))
                await db.execute(delete(Lead).where(Lead.id == UUID(gone)))

            assert await hook.says(razorpay.pay(one["link_id"])) == "paid"
            paid = razorpay.pay(two["link_id"])
            assert await hook.says(paid) == "alone"
            assert await hook.says(paid) == "alone"
            assert await hook.says(razorpay.refund(paid_id(paid), 10000)) == "alone"

            here.as_admin()
            page = await ask(here, "GET")
            rows = {row["link"]["link_id"]: row for row in page["links"]}
            assert unpaid["link_id"] not in rows
            first, second = rows[one["link_id"]], rows[two["link_id"]]
            assert (first["place"], first["lead_name"]) == ("bin", "Fictional Bin")
            assert (first["link"]["state"], first["link"]["paid"]) == ("paid", 100)
            assert (second["place"], second["lead_name"]) == ("gone", "")
            assert (second["link"]["state"], second["link"]["paid"]) == ("paid", 300)
            assert (second["link"]["amount"], second["link"]["back"]) == (300, 100)
            here.as_seller()
            assert (await ask(here, "GET"))["links"] == []
            # Who manages but may not open the Bin sees neither here.
            await role(here, "manager")
            assert (await ask(here, "GET"))["links"] == []
            await role(here, "member")

            # Out of the Bin, the lead has its money and owes nothing.
            await put_in_bin(here, binned, False)
            assert await money(here, binned) == ("won", 100)
            assert await left(here, binned) == 0

    run(exercise())


def test_a_refund_lowers_only_what_its_link_raised(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            hook = await connected(here)
            lead = await here.add("Fictional Typed", "+919811100104")
            assert (await here.move(lead, "won", amount=10000)).status_code == 200
            small = razorpay.pay((await link(here, lead, 500))["link_id"])
            await hook.says(small)
            await hook.says(razorpay.refund(paid_id(small), 50000))
            assert await money(here, lead) == ("won", 10000)

            # 12,000 came in for a sale of 10,000: the link raised it by 2,000, and takes back
            # no more than that.
            large = razorpay.pay((await link(here, lead, 12000))["link_id"])
            await hook.says(large)
            assert await money(here, lead) == ("won", 12000)
            await hook.says(razorpay.refund(paid_id(large), 50000))
            assert await money(here, lead) == ("won", 11500)
            await hook.says(razorpay.refund(paid_id(large), 1150000))
            assert await money(here, lead) == ("won", 10000)

            # A person said the amount after the link had raised it: that stands.
            again = razorpay.pay((await link(here, lead, 11000))["link_id"])
            await hook.says(again)
            assert await money(here, lead) == ("won", 11000)
            said = await here.client.put(
                f"{BASE}/leads/{lead}/deal-amount",
                json={"command_id": str(uuid4()), "amount": 15000},
                headers=WRITE,
            )
            assert said.status_code == 200, said.text
            await hook.says(razorpay.refund(paid_id(again), 1100000))
            assert await money(here, lead) == ("won", 15000)

    run(exercise())


def test_a_typed_payment_and_one_by_link_may_be_the_same(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            hook = await connected(here)
            lead = await here.add("Fictional Twice", "+919811100105")
            await owes(here, lead, 10000)
            made = await link(here, lead, 4000)
            await got_paid(here, lead, 4000)
            message = razorpay.pay(made["link_id"])
            await hook.says(message)
            await hook.says(message)  # asked once, however often it is said
            now = await purse(here, lead)
            assert (now["person"]["left"], len(now["pays"])) == (6000, 2)
            (asked,) = now["person"]["same"]
            assert asked["amount"] == 4000
            assert (await here.detail(lead))["sales"]["same"] == [asked]
            page = (await here.client.get(f"{BASE}/money")).json()
            assert (page["total"], page["came_in"]) == (6000, 4000)
            assert [row["lead_id"] for row in page["asks"]] == [lead]

            # Nobody is reminded by itself meanwhile.
            async with here.setup.sessions() as db:
                row = await db.get(Lead, UUID(lead))
                desk = desk_of(db, here.tenant_id, here.setup.state.person_id)
                whole = await Book(desk).whole(row)
                for _, kept in whole.homes:
                    for due in kept["dues"]:
                        due["due"] = Book(desk).today.isoformat()
                since = datetime.now(UTC) - timedelta(days=30)
                setup = money_settings.Settings(steps=("day",), since=since)
                assert step_now(whole, setup, Book(desk).today) is None
                for _, kept in whole.homes:
                    for pay in kept["pays"]:
                        pay.pop("same", None)
                assert step_now(whole, setup, Book(desk).today) is not None

            after = await says_same(here, lead, asked["pay_id"], True)
            assert (after["person"]["left"], after["person"]["same"]) == (6000, [])
            assert [one["undone_at"] is None for one in after["pays"]] == [True, False]
            await says_same(here, lead, asked["pay_id"], False, 409)
            assert (await here.detail(lead))["sales"]["same"] == []
            # It went back: it is owed again, and the typed one stays taken back.
            await hook.says(razorpay.refund(paid_id(message), 400000))
            assert await left(here, lead) == 10000

    run(exercise())


def test_a_part_that_goes_back_leaves_the_question_open(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """The link's payment came first and the typed one waits behind it."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            hook = await connected(here)
            for phone, same, then in (("151", True, 6010), ("152", False, 2010)):
                lead = await here.add(f"Fictional Part {phone}", f"+919811100{phone}")
                await owes(here, lead, 10000)
                paid = razorpay.pay((await link(here, lead, 4000))["link_id"])
                await hook.says(paid)
                (asked,) = (await got_paid(here, lead, 4000))["person"]["same"]
                back = razorpay.refund(paid_id(paid), 1000)
                await hook.says(back)
                await hook.says(back)
                now = await purse(here, lead)
                assert now["person"]["left"] == 6010
                (still,) = now["person"]["same"]
                assert (still["pay_id"], still["amount"]) == (asked["pay_id"], 4000)
                after = await says_same(here, lead, asked["pay_id"], same)
                assert (after["person"]["left"], after["person"]["same"]) == (then, [])

    run(exercise())


def test_another_payment_of_the_same_amount_counts_too(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            hook = await connected(here)
            # Typed after the link's payment.
            lead = await here.add("Fictional After", "+919811100121")
            await owes(here, lead, 10000)
            paid = razorpay.pay((await link(here, lead, 4000))["link_id"])
            await hook.says(paid)
            typed = await got_paid(here, lead, 4000)
            assert typed["person"]["left"] == 6000
            (asked,) = typed["person"]["same"]
            after = await says_same(here, lead, asked["pay_id"], False)
            assert (after["person"]["left"], after["person"]["same"]) == (2000, [])
            assert not any(one["undone_at"] for one in after["pays"])

            # The link's payment goes back while the question is open: the typed one counts.
            other = await here.add("Fictional Back", "+919811100122")
            await owes(here, other, 9000)
            paid = razorpay.pay((await link(here, other, 3000))["link_id"])
            await hook.says(paid)
            assert (await got_paid(here, other, 3000))["person"]["left"] == 6000
            await hook.says(razorpay.refund(paid_id(paid), 300000))
            now = await purse(here, other)
            assert (now["person"]["left"], now["person"]["same"]) == (6000, [])

            # Another amount, or one from long ago, is no question.
            third = await here.add("Fictional Old", "+919811100123")
            await owes(here, third, 9000)
            await got_paid(here, third, 1000)
            await got_paid(here, third, 2000)
            async with here.setup.sessions() as db, db.begin():
                row = await db.get(Lead, UUID(third), with_for_update=True)
                kept = row.payload["_money"]
                old = (datetime.now(UTC) - timedelta(days=15)).isoformat()
                pays = [
                    {**one, "at": old} if sum(one["parts"].values()) == 200000 else one
                    for one in kept["pays"]
                ]
                row.payload = {**row.payload, "_money": {**kept, "pays": pays}}
            for amount in (1500, 2000):
                await hook.says(razorpay.pay((await link(here, third, amount))["link_id"]))
            now = await purse(here, third)
            assert (now["person"]["left"], now["person"]["same"]) == (2500, [])

    run(exercise())


def test_another_currency_is_shown_and_a_part_wins_nothing(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            hook = await connected(here)
            lead = await here.add("Fictional Dollar", "+919811100107")
            await owes(here, lead, 5000)
            made = (await link(here, lead, 5000))["link_id"]
            paid = razorpay.pay(made, 500000, "USD")
            for _ in range(2):
                assert await hook.says(paid) == "open"
            assert (await money(here, lead))[0] == "new"
            assert await left(here, lead) == 5000
            looked = await ask(here, "POST", f"/leads/{lead}/links/{made}/look")
            assert looked["links"][0]["other"] == [{"amount": "USD 5,000.00", "back": False}]
            assert (looked["links"][0]["paid"], looked["links"][0]["state"]) == (0, "open")
            assert (await did(here, lead)).count("other") == 1
            assert await hook.says(razorpay.refund(paid_id(paid), 500000)) == "open"
            shown = (await here.detail(lead))["sales"]["links"][0]
            assert shown["other"][0]["back"] is True and shown["back"] == 0

            part = await here.add("Fictional Part", "+919811100108")
            await owes(here, part, 5000)
            made = (await link(here, part, 5000))["link_id"]
            assert await hook.says(razorpay.pay(made, 100000)) == "part"
            assert (await money(here, part))[0] == "new"
            assert await left(here, part) == 4000
            assert "paid" in await did(here, part)
            assert await hook.says(razorpay.pay(made, 400000)) == "paid"
            assert await money(here, part) == ("won", 5000)
            assert await left(here, part) == 0

    run(exercise())


def test_a_lead_merged_twice_keeps_its_link(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            hook = await connected(here)
            names = {
                name: await here.add(f"Fictional {name}", f"+9198111001{number}")
                for name, number in (("One", 10), ("Two", 11), ("Three", 12))
            }
            made = (await link(here, names["One"], 700))["link_id"]
            async with here.setup.sessions() as db, db.begin():
                for old, new in (("One", "Two"), ("Two", "Three")):
                    await db.execute(
                        update(Lead)
                        .where(Lead.id == UUID(names[old]))
                        .values(merged_into_id=UUID(names[new]), merged_at=func.now())
                    )
            last = names["Three"]
            assert [one["link_id"] for one in (await here.detail(last))["sales"]["links"]] == [made]
            await ask(here, "POST", f"/leads/{last}/links/{made}/look")
            assert await hook.says(razorpay.pay(made)) == "paid"
            assert await money(here, last) == ("won", 700)
            # A second link counts with the first, wherever each lies.
            second = (await link(here, last, 300))["link_id"]
            await hook.says(razorpay.pay(second))
            assert await money(here, last) == ("won", 1000)

    run(exercise())


def test_nothing_is_made_at_razorpay_past_the_limit(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            await connected(here)
            lead = await here.add("Fictional Many", "+919811100113")
            monkeypatch.setattr("ac_platform.lead_desk.products.wants.MOST_LINKS", 2)
            await link(here, lead, 10)
            last = {"command_id": str(uuid4())}
            made = await link(here, lead, 11, **last)
            refused = await ask(
                here, "POST", f"/leads/{lead}/links", 409, command_id=str(uuid4()), amount=12
            )
            assert "too many payment links" in refused["detail"]
            assert razorpay.made == 2
            # The last one asked for once more is still the last one.
            assert (await link(here, lead, 11, **last))["link_id"] == made["link_id"]

            # Full only once Razorpay had made it: that link is taken back there.
            monkeypatch.setattr("ac_platform.lead_desk.razorpay.http.links.room", _room_twice())
            await ask(here, "POST", f"/leads/{lead}/links", 409, command_id=str(uuid4()), amount=13)
            assert razorpay.links["plink_Fictional0003"]["status"] == "cancelled"

    run(exercise())


def _room_twice() -> Any:
    from ac_platform.lead_desk.errors import DeskError

    asked: list[Lead] = []

    def room(lead: Lead) -> None:
        asked.append(lead)
        if len(asked) > 1:
            raise DeskError(409, "Full.")

    return room


def test_test_and_live_keys_have_their_own_address(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            test = await connected(here, "rzp_test_FICTIONAL0002")
            lead = await here.add("Fictional Mode", "+919811100114")
            first, late = await link(here, lead, 100), await link(here, lead, 200)
            await test.says(razorpay.pay(first["link_id"]))
            here.as_admin()
            assert (await ask(here, "GET"))["account"]["heard_at"]
            keys = {"key_id": KEY_ID, "key_secret": KEY_SECRET}
            made = await ask(here, "POST", "/connect", **keys)
            live = Hook(here, made["account"]["webhook"], made["secret"])
            assert made["account"]["heard_at"] is None and not made["account"]["test"]
            assert live.path != test.path and live.secret != test.secret
            # A late word about a test link still comes in, and is no word of the live side.
            assert await test.says(razorpay.pay(late["link_id"])) == "paid"
            assert (await ask(here, "GET"))["account"]["heard_at"] is None
            here.as_seller()
            real = await link(here, lead, 900)
            assert await live.says(razorpay.pay(real["link_id"])) == "paid"
            assert await money(here, lead) == ("won", 900)
            here.as_admin()
            assert (await ask(here, "GET"))["account"]["heard_at"]
            # Live keys again: the address and what was heard stay.
            again = await ask(here, "POST", "/connect", **keys)
            assert again["secret"] is None and again["account"]["heard_at"]
            # Back and forth, the live address from before works until the new one is heard at.
            await ask(
                here, "POST", "/connect", key_id="rzp_test_FICTIONAL0002", key_secret=KEY_SECRET
            )
            back = await ask(here, "POST", "/connect", **keys)
            assert back["secret"] and back["account"]["heard_at"] is None
            assert await live.says({"event": "payment_link.paid"}) == "other"
            newest = Hook(here, back["account"]["webhook"], back["secret"])
            assert await newest.says({"event": "payment_link.paid"}) == "other"
            assert (await live.send({"event": "payment_link.paid"})).status_code == 401

    run(exercise())


def test_wrong_calls_are_few_and_never_in_the_way(postgres_harness: Any, tmp_path: Path) -> None:
    for name in ("a", "b"):
        (tmp_path / name).mkdir()

    async def exercise() -> None:
        async with (
            world(postgres_harness, tmp_path / "a") as here,
            world(postgres_harness, tmp_path / "b") as other,
        ):
            install(here, Razorpay())
            install(other, Razorpay())
            hook = await connected(here)
            said = {"event": "payment_link.paid"}
            # Many right ones are never too many.
            for _ in range(12):
                assert (await hook.send(said)).status_code == 200
            wrong = [(await hook.send(said, secret="not-the-secret")) for _ in range(11)]  # noqa: S106
            assert [one.status_code for one in wrong] == [401] * 10 + [429]
            assert int(wrong[-1].headers["retry-after"]) > 0
            # Addresses of no company count by themselves: another company is still heard.
            here.as_admin()
            anew = await ask(here, "POST", "/hook")
            fresh = Hook(here, anew["account"]["webhook"], anew["secret"])
            nobody = [
                (await here.client.post(f"{BASE}/razorpay/{uuid4()}/webhook", content=b"{}"))
                for _ in range(11)
            ]
            assert [one.status_code for one in nobody] == [401] * 10 + [429]
            assert (await fresh.send(said)).status_code == 200

            # A message without an end is left at the limit.
            sent = 0

            async def endless() -> Any:
                nonlocal sent
                for _ in range(100):
                    sent += 1
                    yield b"x" * 64 * 1024

            long = await here.client.post(fresh.path, content=endless())
            assert long.status_code == 413
            declared = await here.client.post(fresh.path, content=b"x" * (256 * 1024 + 1))
            assert declared.status_code == 413

    run(exercise())


def test_amounts_stay_readable(postgres_harness: Any, tmp_path: Path) -> None:
    """Paise that a link of whole rupees can't meet stay owed; nothing is rounded away."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            hook = await connected(here)
            lead = await here.add("Fictional Paise", "+919811100106")
            await owes(here, lead, 1234.5)
            await hook.says(razorpay.pay((await link(here, lead, 1234))["link_id"]))
            assert await left(here, lead) == 0.5
            await hook.says(razorpay.pay((await link(here, lead, 1))["link_id"]))
            assert await left(here, lead) == 0
            assert await money(here, lead) == ("won", 1235)
            async with here.setup.sessions() as db:
                kept = await db.scalar(
                    select(func.count()).where(LeadDealAmount.lead_id == UUID(lead))
                )
            assert kept == 2

    run(exercise())
