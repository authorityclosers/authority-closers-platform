"""Whose money it is, on PostgreSQL: a list put in twice, customers of one name, leads merged
one into another, the Bin, two people at one entry, and a lead that has no owner. Made-up
people."""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import select, update

from ac_platform.lead_desk.models import Lead, LeadTask
from ac_platform.tenancy.models import Membership
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_desk_merge_undo_postgresql import merge
from tests.database.test_lead_desk_whatsapp_postgresql import FakeCloud
from tests.database.test_lead_os_acceptance_postgresql import World, world
from tests.database.test_money_reminders_postgresql import (
    company,
    owe,
    shop,  # noqa: F401 - Meta faked, reminders by hand at any hour
)
from tests.database.test_money_to_collect_postgresql import ask, check, days, install, owes, take
from tests.database.test_whatsapp_budget_postgresql import (
    one_rupee,  # noqa: F401
    postgres_harness,  # noqa: F401
)


async def put(here: World, lead: str, **values: Any) -> None:
    async with here.setup.sessions() as db, db.begin():
        await db.execute(update(Lead).where(Lead.id == UUID(lead)).values(**values))


async def more_numbers(here: World, lead: str, *numbers: str) -> None:
    payload = (await here.stored(lead)).payload
    await put(here, lead, payload={**payload, "phone_numbers": list(numbers)})


async def open_tasks(here: World) -> list[LeadTask]:
    async with here.setup.sessions() as db:
        return list((await db.scalars(select(LeadTask).where(LeadTask.status == "open"))).all())


async def promise(here: World, lead: str, ahead: int) -> None:
    day = days(ahead).isoformat()
    await ask(here, "POST", f"/{lead}/promise", command_id=str(uuid4()), day=day)


async def twice(here: World, data: bytes, total: float, fates: list[str]) -> None:
    """The list goes in, and once more: the second time nothing is new."""
    for _ in range(2):
        seen = await check(here, data)
        took = await take(here, data, seen["digest"])
        assert took.status_code == 201, took.text
        assert (await ask(here, "GET", ""))["total"] == total
    assert [row["fate"] for row in (await check(here, data))["rows"]] == fates


def test_a_list_taken_twice_changes_nothing_whoever_its_rows_name(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            # Their own number is also kept beside another customer's.
            await here.add("Fictional Asha", "+919811100081")
            other = await here.add("Fictional Ravi", "+919811100082")
            await more_numbers(here, other, "+919811100082", "+919811100081")
            here.as_admin()
            await twice(here, b"Party,Mobile,Pending\nAsha,9811100081,1000\n", 1000, ["same"])

            # The customer was merged into one with another name.
            shop_ = (await owes(here, name="Fictional Dairy", amount=500))["person"]["lead_id"]
            kept = await here.add("Fictional Ramesh", "+919811100083")
            await merge(here, kept, shop_)
            here.as_admin()
            count = await here.leads()
            await twice(here, b"Party,Pending\nM/s Fictional Dairy,500\n", 1500, ["same"])
            assert await here.leads() == count

            # Two customers have the name, and the row no number: the entry tells, else nobody.
            for phone, amount in (("9811100084", 700), ("9811100085", 800)):
                await owes(here, name="Fictional Twin", phone=phone, amount=amount)
            count = await here.leads()
            data = b"Party,Pending\nFictional Twin,800\nFictional Twin,300\n"
            await twice(here, data, 3000, ["same", "fault"])
            note = (await check(here, data))["rows"][1]["note"]
            assert note == "More than one customer can be meant. Add the number of each first"
            assert await here.leads() == count

            # The first list had no numbers, the next one has.
            await twice(here, b"Party,Pending\nFictional Nonum,250\n", 3250, ["same"])
            count = await here.leads()
            data = b"Party,Mobile,Pending\nFictional Nonum,9811100086,250\n"
            await twice(here, data, 3250, ["same"])
            assert await here.leads() == count
            # Two numbers with that name: the entry goes to one, the other says so.
            data += b"Fictional Nonum,9811100087,900\n"
            await twice(here, data, 3250, ["same", "fault"])

    run(exercise())


def test_a_row_of_a_name_and_day_is_the_entry_with_its_amount(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            here.as_admin()
            data = b"Party,Mobile,Pending\nAsha,9811100088,500\nAsha,9811100088,800\n"
            await twice(here, data, 1300, ["same", "same"])
            # The first is no longer on it: the second is not written over it.
            await twice(here, b"Party,Mobile,Pending\nAsha,9811100088,800\n", 1300, ["same"])

    run(exercise())


def test_two_promises_become_the_later_one_and_no_task_is_left(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            for last, new_day in ((91, True), (93, False)):
                one = await here.add("Fictional One", f"+9198111000{last}")
                two = await here.add("Fictional Two", f"+9198111000{last + 1}")
                here.as_admin()
                for lead, ahead in ((one, 2), (two, 9)):
                    await owes(here, lead_id=lead, amount=400)
                    await promise(here, lead, ahead)
                await merge(here, one, two)
                here.as_admin()
                person = (await ask(here, "GET", f"/{one}"))["person"]
                assert person["promised"] == days(9).isoformat()
                assert len(await open_tasks(here)) == 2
                if new_day:
                    await promise(here, one, 5)
                    [task] = await open_tasks(here)
                    assert task.title == "₹800 promised by Fictional One"
                    assert task.starts_at.date() == days(5)
                done = await ask(here, "POST", f"/{one}/paid", command_id=str(uuid4()))
                assert done["person"]["promised"] is None and await open_tasks(here) == []

    run(exercise())


def test_a_promise_goes_on_through_a_second_merge(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            first = await here.add("Fictional First", "+919811100095")
            second = await here.add("Fictional Second", "+919811100096")
            third = await here.add("Fictional Third", "+919811100097")
            here.as_admin()
            await owes(here, lead_id=first, amount=600)
            await merge(here, second, first)
            here.as_admin()
            # Written on the lead that stays, which has no entry of its own.
            await promise(here, second, 4)
            await ask(here, "POST", f"/{second}/reminded", command_id=str(uuid4()))
            await merge(here, third, second)
            here.as_admin()
            person = (await ask(here, "GET", f"/{third}"))["person"]
            assert person["promised"] == days(4).isoformat() and person["reminded_at"]
            await ask(here, "POST", f"/{third}/paid", command_id=str(uuid4()))
            assert await open_tasks(here) == []

    run(exercise())


def test_a_new_day_from_a_list_keeps_what_came_in(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            here.as_admin()
            head = "Party,Mobile,Bill No,Pending,Due on\nAsha,9811100098,B-1,"

            def bill(amount: int, due: str) -> bytes:
                return f"{head}{amount},{due}\n".encode()

            first, moved = (f"{days(n):%d/%m/%Y}" for n in (3, 8))
            await twice(here, bill(10000, first), 10000, ["same"])
            lead = (await ask(here, "GET", ""))["rows"][0]["lead_id"]
            await ask(here, "POST", f"/{lead}/paid", command_id=str(uuid4()), amount=4000)
            await twice(here, bill(10000, ""), 6000, ["same"])
            [row] = (await check(here, bill(10000, moved)))["rows"]
            assert (row["fate"], row["before"], row["note"]) == (
                *("changed", 10000),
                "₹6,000 is left here",
            )
            await twice(here, bill(10000, moved), 6000, ["same"])
            assert (await ask(here, "GET", ""))["rows"][0]["due"] == days(8).isoformat()
            # Another amount is what is left now, as before.
            await twice(here, bill(5500, moved), 5500, ["same"])

    run(exercise())


def test_an_entry_changed_meanwhile_is_not_written_over(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            here.as_admin()
            made = await owes(here, name="Fictional Asha", amount=10000.5, due=days(1).isoformat())
            path = f"/{made['person']['lead_id']}/dues/{made['dues'][0]['due_id']}"
            seen = {"seen_amount": 10000.5, "seen_due": days(1).isoformat()}

            async def change(status: int = 200, **body: Any) -> Any:
                body = {"command_id": str(uuid4()), "due": days(1).isoformat(), **body}
                return await ask(here, "PUT", path, status, **body)

            await change(amount=8000, **seen)
            late = await change(409, amount=10000.5, what="Kitchen", **seen)
            assert "changed meanwhile" in late["detail"]
            assert (await ask(here, "GET", ""))["total"] == 8000
            await change(409, amount=8000, seen_amount=8000, seen_due=None)
            await change(amount=8000, what="Kitchen", seen_amount=8000, seen_due=seen["seen_due"])
            # A page from before this sends neither.
            assert (await change(amount=9000))["person"]["left"] == 9000

    run(exercise())


def test_a_customer_in_the_bin_gets_no_entry_by_any_number(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            lead = await here.add("Fictional Gone", "+919811100101")
            await more_numbers(here, lead, "+919811100101", "+919811100102")
            await put(here, lead, binned_at=datetime.now(UTC))
            here.as_admin()
            data = b"Party,Mobile,Pending\nGone,9811100101,100\nGone,9811100102,200\n"
            seen = await check(here, data)
            assert {(row["fate"], row["note"]) for row in seen["rows"]} == {
                ("fault", "This number is in the Bin. Restore it first")
            }
            assert (await take(here, data, seen["digest"])).json()["added"] == 0
            assert "_money" not in (await here.stored(lead)).payload

    run(exercise())


def test_a_sold_lead_whose_money_came_with_a_merge_is_not_offered(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            sold = await here.add("Fictional Buyer", "+919811100103")
            other = await here.add("Fictional Buyer Two", "+919811100104")
            await put(here, sold, stage="won")
            here.as_admin()
            await owes(here, lead_id=other, amount=300)
            assert (await ask(here, "GET", ""))["sold"] == 1
            await merge(here, sold, other)
            here.as_admin()
            assert (await ask(here, "GET", ""))["sold"] == 0
            assert (await ask(here, "GET", "/sold"))["leads"] == []

    run(exercise())


def test_a_seller_finishes_what_the_page_offers_on_a_lead_he_made(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as at:
            lead = await at.person(47)
            await owe(at, lead, 5000, days(3))
            async with at.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(lead))
                    .values(owner_person_id=None, assigned_at=None)
                )
                await db.execute(
                    update(Membership)
                    .where(Membership.person_id == at.setup.state.person_id)
                    .values(role="member")
                )
            [row] = (await at.call("GET", "/money"))["rows"]
            assert row["can_change"] is True
            path, day = f"/money/{lead}", days(3).isoformat()
            await at.call("POST", f"{path}/promise", command_id=str(uuid4()), day=day)
            FakeCloud.sent.clear()
            sent = await at.call("POST", f"{path}/remind", command_id=str(uuid4()), agreed=True)
            assert sent["sent"] is True and len(FakeCloud.sent) == 1
            done = await at.call("POST", f"{path}/paid", command_id=str(uuid4()))
            assert done["person"]["left"] == 0 and done["person"]["promised"] is None
            # Only there: the lead's other work still waits for an owner.
            task = {"kind": "other", "title": "x", "starts_at": datetime.now(UTC).isoformat()}
            await at.call("POST", f"/leads/{lead}/tasks", 403, command_id=str(uuid4()), **task)

    run(exercise())
