"""Money through a merge, an unmerge and another merge, on PostgreSQL: the page, the sheet, the
reminder and what came in say the same at every step, and each lead has its own again when the
two part. Made-up people."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from ac_platform.lead_desk.models import Lead, LeadDealAmount
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_desk_merge_undo_postgresql import merge
from tests.database.test_lead_desk_merge_undo_postgresql import undo as unmerge
from tests.database.test_lead_os_acceptance_postgresql import BASE, WRITE, World, world
from tests.database.test_money_ties_postgresql import more_numbers, open_tasks, promise, put
from tests.database.test_money_to_collect_postgresql import (
    MONEY,
    ask,
    check,
    days,
    install,
    owes,
    take,
)
from tests.database.test_whatsapp_budget_postgresql import postgres_harness  # noqa: F401

HEAD = b"Party,Mobile,Bill No,Pending\n"


async def pair(here: World, number: int) -> tuple[str, str]:
    """The lead that stays and the one merged into it."""
    one = await here.add("Fictional Asha", f"+9198112{number:05d}")
    two = await here.add("Fictional Ravi", f"+9198113{number:05d}")
    here.as_admin()
    return one, two


async def post(here: World, path: str, **body: Any) -> Any:
    return await ask(here, "POST", path, command_id=str(uuid4()), **body)


async def join(here: World, keep: str, other: str) -> str:
    done = await merge(here, keep, other)
    here.as_admin()
    return done


async def part(here: World, merge_id: str) -> None:
    done = await unmerge(here, merge_id)
    assert done.status_code == 200, done.text
    here.as_admin()


async def shelve(here: World, action: str, lead: str) -> None:
    done = await here.client.post(
        f"{BASE}/leads/{action}",
        json={
            "command_id": str(uuid4()),
            "lead_ids": [lead],
            **({"from": "bin"} if action == "restore" else {}),
        },
        headers=WRITE,
    )
    assert done.status_code == 200, done.text


async def put_in(here: World, data: bytes) -> dict[str, Any]:
    done = await take(here, data, (await check(here, data))["digest"])
    assert done.status_code == 201, done.text
    body: dict[str, Any] = done.json()
    return body


async def agree(here: World, leads: list[str], total: float) -> None:
    """The page, each sheet and each reminder of these leads, who are all there is."""
    page = await ask(here, "GET", "")
    rows = {row["lead_id"]: row for row in page["rows"]}
    came = 0.0
    for lead in leads:
        sheet = await ask(here, "GET", f"/{lead}")
        left = sheet["person"]["left"]
        assert sum(due["left"] for due in sheet["dues"]) == left
        assert (await ask(here, "GET", f"/{lead}/remind"))["amount"] == left
        assert rows.pop(lead, {"left": 0})["left"] == left
        came += sum(pay["amount"] for pay in sheet["pays"] if not pay["undone_at"])
    assert rows == {} and page["came_in"] == pytest.approx(came)
    assert page["total"] == total == sum(row["left"] for row in page["rows"])


Step = Callable[[World, str, str], Awaitable[Any]]


async def nothing(here: World, one: str, two: str) -> None:
    pass


async def both(here: World, one: str, two: str) -> None:
    await owes(here, lead_id=one, amount=1000)
    await owes(here, lead_id=two, amount=500)


async def paid(here: World, one: str, two: str) -> None:
    await post(here, f"/{one}/paid", amount=1200)


async def take_back(here: World, lead: str) -> None:
    for pay in (await ask(here, "GET", f"/{lead}"))["pays"]:
        if not pay["undone_at"]:
            await post(here, f"/{lead}/paid/{pay['pay_id']}/undo")


async def back_on_one(here: World, one: str, two: str) -> None:
    await take_back(here, one)


async def back_on_both(here: World, one: str, two: str) -> None:
    for lead in (one, two):
        await take_back(here, lead)


async def entries_changed(here: World, one: str, two: str) -> None:
    """One is another amount now, one is taken off, and one was off and is back."""
    more = [(await owes(here, lead_id=two, amount=amount))["dues"] for amount in (70, 90)]
    ids = {due["amount"]: due["due_id"] for due in more[-1]}
    await post(here, f"/{one}/dues/{ids[70]}/off")
    await post(here, f"/{one}/dues/{ids[90]}/off")
    await post(here, f"/{one}/dues/{ids[90]}/off", back=True)
    await ask(here, "PUT", f"/{one}/dues/{ids[500]}", command_id=str(uuid4()), amount=510)


def listed(number: int, bill: str, one: int, two: int) -> bytes:
    rows = ((f"98112{number:05d}", "Fictional Asha", one), (f"98113{number:05d}", "Ravi", two))
    lines = [f"{name},{phone},{bill}-{phone[4]},{sum_}\n" for phone, name, sum_ in rows]
    return HEAD + "".join(lines).encode()


def test_page_sheet_reminder_and_what_came_in_agree_at_every_step(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    files: list[str] = []

    def a_list(number: int, bill: str, one: int, two: int) -> Step:
        async def step(here: World, *_: str) -> None:
            files.append((await put_in(here, listed(number, bill, one, two)))["file_id"])

        return step

    async def list_back(here: World, *_: str) -> None:
        await ask(here, "POST", f"/list/{files[-1]}/undo", command_id=str(uuid4()))

    async def promised(here: World, one: str, two: str) -> None:
        await both(here, one, two)
        await promise(here, one, 2)
        await promise(here, two, 9)

    async def new_day(here: World, one: str, two: str) -> None:
        await promise(here, one, 5)

    async def day_of_the_other(here: World, one: str, two: str) -> None:
        await promise(here, two, 5)

    async def reminded(here: World, one: str, two: str) -> None:
        await post(here, f"/{one}/reminded")

    async def two_owners(here: World, one: str, two: str) -> None:
        await both(here, one, two)
        await put(here, two, owner_person_id=None, assigned_at=None)

    # What is there before the merge, what is done while merged and once parted; what is left
    # after each. Number: of the pair.
    table: list[tuple[int, Step, Step, Step, tuple[float, float, float]]] = [
        (1, both, nothing, nothing, (1500, 1500, 1500)),
        (2, both, paid, nothing, (1500, 300, 300)),
        (3, both, paid, back_on_both, (1500, 300, 1500)),
        (4, both, entries_changed, nothing, (1500, 1600, 1600)),
        (5, a_list(5, "A", 800, 200), nothing, nothing, (1000, 1000, 1000)),
        (6, a_list(6, "B", 800, 200), a_list(6, "B", 850, 250), nothing, (1000, 1100, 1100)),
        (7, a_list(7, "C", 800, 200), a_list(7, "C", 850, 250), list_back, (1000, 1100, 1000)),
        (8, a_list(8, "D", 800, 200), list_back, nothing, (1000, 0, 0)),
        (9, nothing, a_list(9, "E", 800, 200), a_list(9, "E", 800, 200), (0, 1000, 1000)),
        (10, promised, new_day, nothing, (1500, 1500, 1500)),
        (11, promised, paid, day_of_the_other, (1500, 300, 300)),
        (12, both, reminded, reminded, (1500, 1500, 1500)),
        (13, two_owners, paid, nothing, (1500, 300, 300)),
    ]

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            everyone: list[str] = []
            before = 0.0
            for number, start, joined, parted, (first, second, third) in table:
                one, two = await pair(here, number)
                try:
                    await start(here, one, two)
                    await agree(here, [*everyone, one, two], before + first)
                    done = await join(here, one, two)
                    await agree(here, [*everyone, one], before + first)
                    await joined(here, one, two)
                    await agree(here, [*everyone, one], before + second)
                    await part(here, done)
                    await agree(here, [*everyone, one, two], before + second)
                    await parted(here, one, two)
                    await agree(here, [*everyone, one, two], before + third)
                    done = await join(here, one, two)
                    await agree(here, [*everyone, one], before + third)
                    await part(here, done)
                    await agree(here, [*everyone, one, two], before + third)
                    await join(here, one, two)
                except AssertionError as error:
                    raise AssertionError(f"pair {number}: {error}") from error
                everyone, before = [*everyone, one], before + third

            # A payment on both, taken back on one of them, and a third lead that takes all in.
            one, two = await pair(here, 90)
            await both(here, one, two)
            done = await join(here, one, two)
            await paid(here, one, two)
            await part(here, done)
            await back_on_one(here, one, two)
            left = [(await ask(here, "GET", f"/{lead}"))["person"]["left"] for lead in (one, two)]
            third_lead = await here.add("Fictional Third", "+919811400090")
            here.as_admin()
            await owes(here, lead_id=third_lead, amount=40)
            total = before + sum(left) + 40
            await agree(here, [*everyone, one, two, third_lead], total)
            await join(here, one, two)
            last = await join(here, third_lead, one)
            await agree(here, [*everyone, third_lead], total)
            await part(here, last)
            await agree(here, [*everyone, one, third_lead], total)

    run(exercise())


def test_a_merged_lead_in_the_bin_is_not_asked_for_until_it_is_restored(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            one, two = await pair(here, 21)
            await put_in(here, listed(21, "A", 5000, 700))
            await join(here, one, two)
            await shelve(here, "bin", two)
            await agree(here, [one], 5000)
            note = (await ask(here, "GET", f"/{one}"))["note"]
            assert note.startswith("₹700 more is on a merged lead in the Bin.")
            # Its bill in a list again, by its own number or by the other's: said, not doubled.
            for data in (
                listed(21, "A", 5000, 700),
                HEAD + b"Asha,9811200021,A-3,700\n",
            ):
                rows = (await check(here, data))["rows"]
                assert rows[-1]["fate"] == "fault" and "in the Bin" in rows[-1]["note"]
                assert (await put_in(here, data))["added"] == 0
            paid_all = await post(here, f"/{one}/paid")
            assert paid_all["pays"][0]["amount"] == 5000
            await agree(here, [one], 0)
            await shelve(here, "restore", two)
            await agree(here, [one], 700)

            # The lead that stays deleted for good: the other's money comes back as nobody's.
            for action in ("bin", "purge"):
                await shelve(here, action, one)
            page = await ask(here, "GET", "")
            assert (page["rows"], page["total"], page["came_in"]) == ([], 0, 0)
            await ask(here, "GET", f"/{two}", 404)
            [_, row] = (await check(here, listed(21, "B", 10, 20)))["rows"]
            assert row["fate"] == "fault" and "deleted" in row["note"]

    run(exercise())


def test_a_test_leads_money_is_never_a_customers(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            one, two = await pair(here, 31)
            await both(here, one, two)
            await put(here, two, test_data=True)
            done = await join(here, one, two)
            await agree(here, [one], 1000)
            assert "₹500 is on a merged test lead" in (await ask(here, "GET", f"/{one}"))["note"]
            # A new entry by the test lead's number is the real customer's own.
            await put_in(here, HEAD + b"Asha,9811300031,Z-1,30\n")
            await agree(here, [one], 1030)
            await part(here, done)
            await agree(here, [one], 1030)
            await join(here, two, one)
            page = await ask(here, "GET", "")
            assert (page["rows"], page["total"]) == ([], 0)
            assert "test lead" in (await ask(here, "GET", f"/{two}"))["note"]

    run(exercise())


def test_a_promise_made_while_merged_stays_with_both(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)

            async def tasks() -> dict[str, str]:
                return {str(task.lead_id): task.title for task in await open_tasks(here)}

            async def day_of(lead: str) -> Any:
                return (await ask(here, "GET", f"/{lead}"))["person"]["promised"]

            # Only the merged lead had a day, and its task; then only the one that stays.
            for number, first in ((41, 1), (42, 0)):
                leads = await pair(here, number)
                one, two = leads
                await both(here, one, two)
                await promise(here, leads[first], 3)
                done = await join(here, one, two)
                await promise(here, one, 8)
                assert await tasks() == {one: "₹1,500 promised by Fictional Asha"}
                await part(here, done)
                assert await day_of(one) == await day_of(two) == days(8).isoformat()
                assert await tasks() == {
                    one: "₹1,000 promised by Fictional Asha",
                    two: "₹500 promised by Fictional Ravi",
                }
                # Each is settled by itself, by its own seller too.
                await put(here, one, owner_person_id=here.seller.person_id)
                await put(here, two, owner_person_id=here.setup.state.person_id)
                here.as_seller()
                assert (await post(here, f"/{one}/paid"))["person"]["left"] == 0
                here.as_admin()
                assert await tasks() == {two: "₹500 promised by Fictional Ravi"}
                assert (await day_of(one), await day_of(two)) == (None, days(8).isoformat())
                done = await join(here, one, two)
                await post(here, f"/{one}/paid")
                assert await tasks() == {}
                await part(here, done)
                assert await tasks() == {}

            # A day nobody changed while merged is only its own lead's again.
            one, two = await pair(here, 43)
            await both(here, one, two)
            await promise(here, two, 3)
            await part(here, await join(here, one, two))
            assert (await day_of(one), await day_of(two)) == (None, days(3).isoformat())
            assert await tasks() == {two: "₹500 promised by Fictional Ravi"}

    run(exercise())


def test_the_task_of_a_merged_promise_makes_an_old_customer_no_lead(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            here.as_admin()
            one, two = [
                (await owes(here, name=name, phone=phone, amount=900))["person"]["lead_id"]
                for name, phone in (("Old One", "9811200051"), ("Old Two", "9811300051"))
            ]
            await promise(here, two, 3)
            await join(here, one, two)
            [task] = await open_tasks(here)
            assert str(task.lead_id) == one
            done = await here.client.post(
                f"{BASE}/tasks/{task.id}/done",
                json={"command_id": str(uuid4()), "expected_revision": task.revision},
                headers=WRITE,
            )
            assert done.status_code == 200, done.text
            assert (await here.stored(one)).pipeline == "history"

    run(exercise())


def test_a_new_entry_is_the_leads_whose_number_or_sale_it_names(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)

            async def left(*leads: str) -> list[float]:
                return [(await ask(here, "GET", f"/{lead}"))["person"]["left"] for lead in leads]

            # By the merged lead's own number, by one kept beside it, and without earlier money.
            one, two = await pair(here, 61)
            await more_numbers(here, two, "+919811500061")
            done = await join(here, one, two)
            data = (
                HEAD + b"Ravi,9811300061,B-1,700\nRavi,9811500061,B-2,60\nAsha,9811200061,B-3,5\n"
            )
            await put_in(here, data)
            await agree(here, [one], 765)
            await part(here, done)
            assert await left(one, two) == [5, 760]
            assert [row["fate"] for row in (await check(here, data))["rows"]] == ["same"] * 3
            await agree(here, [one, two], 765)
            for lead in (one, two):
                await post(here, f"/{lead}/paid")

            # What is left of the merged lead's sale.
            settled = [one, two]
            one, two = await pair(here, 62)
            won = datetime.now(UTC)
            await put(here, two, stage="won", stage_at=won)
            async with here.setup.sessions() as db, db.begin():
                db.add(
                    LeadDealAmount(
                        id=uuid4(),
                        tenant_id=here.tenant_id,
                        lead_id=UUID(two),
                        amount=50000,
                        currency="INR",
                        side="inbound",
                        won_at=won,
                        actor_person_id=here.setup.state.person_id,
                        command_id=uuid4(),
                        created_at=won,
                    )
                )
            done = await join(here, one, two)
            [offered] = (await ask(here, "GET", "/sold"))["leads"]
            assert (offered["lead_id"], offered["amount"]) == (one, 50000)
            await owes(here, lead_id=one, amount=20000, source="sale")
            await owes(here, lead_id=one, amount=10)
            await agree(here, [*settled, one], 20010)
            assert (await ask(here, "GET", ""))["sold"] == 0
            await part(here, done)
            assert await left(one, two) == [10, 20000]
            assert (await ask(here, "GET", ""))["sold"] == 0

    run(exercise())


def test_a_changed_row_is_the_leads_whose_number_it_has(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            total = 0.0
            older: list[str] = []

            async def left(lead: str) -> float:
                amount: float = (await ask(here, "GET", f"/{lead}"))["person"]["left"]
                return amount

            async def fates(data: bytes) -> list[str]:
                return [row["fate"] for row in (await check(here, data))["rows"]]

            # The same bill number, or the same day, on both of two merged leads.
            for number, head, bill in (
                (71, HEAD, "INV-1"),
                (72, b"Party,Mobile,Due date,Pending\n", days(5)),
            ):
                one, two = await pair(here, number)
                mine, theirs = f"98112{number:05d}", f"98113{number:05d}"

                def rows(
                    *lines: tuple[str, str, int], head: bytes = head, bill: str = bill
                ) -> bytes:
                    return (
                        head
                        + "".join(
                            f"{name},{phone},{bill},{sum_}\n" for name, phone, sum_ in lines
                        ).encode()
                    )

                await put_in(here, rows(("Fictional Asha", mine, 1000)))
                await put_in(here, rows(("Fictional Ravi", theirs, 500)))
                done = await join(here, one, two)
                same = rows(("Fictional Asha", mine, 1000), ("Fictional Ravi", theirs, 500))
                assert await fates(same) == ["same", "same"]
                assert await fates(same.replace(b"Asha", b"Asha K")) == ["same", "same"]
                # Theirs changed, to a new amount and to the very amount of the other.
                for amount in (800, 1000):
                    changed = rows(("Fictional Ravi", theirs, amount))
                    assert await fates(changed) == ["changed"]
                    await put_in(here, changed)
                    await agree(here, [*older, one], total + 1000 + amount)
                    assert await fates(changed) == ["same"]
                # A name both of them are known by says neither.
                for lead in (one, two):
                    await put(here, lead, name="Fictional Twin")
                unsure = await check(here, rows(("Fictional Twin", "", 70)))
                assert [row["fate"] for row in unsure["rows"]] == ["fault"]
                assert "merged" in unsure["rows"][0]["note"]
                await put_in(here, rows(("Fictional Twin", mine, 900)))
                await agree(here, [*older, one], total + 1900)
                await part(here, done)
                assert (await left(one), await left(two)) == (900, 1000)
                older, total = [*older, one, two], total + 1900
                for lead in (one, two):
                    await put(here, lead, name=f"Fictional Settled {number} {lead[:4]}")

    run(exercise())


def test_money_is_the_new_sellers_from_the_moment_the_customer_is_theirs(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            one = await here.add("Fictional Asha", "+919811200081")
            here.as_admin()
            await owes(here, lead_id=one, amount=900)
            await put(here, one, owner_person_id=here.seller.person_id)
            [due] = (await ask(here, "GET", f"/{one}"))["dues"]
            here.as_seller()
            tries = (
                (f"/{one}/paid", {"amount": 100}),
                (f"/{one}/promise", {"day": days(3).isoformat()}),
                (f"/{one}/dues/{due['due_id']}/off", {}),
                ("", {"lead_id": one, "amount": 50}),
            )
            for path, body in tries:
                await put(here, one, owner_person_id=here.seller.person_id)
                async with here.setup.sessions() as db, db.begin():
                    lead = await db.get(Lead, UUID(one), with_for_update=True)
                    assert lead is not None
                    asked = asyncio.create_task(
                        here.client.post(
                            MONEY + path,
                            json={"command_id": str(uuid4()), **body},
                            headers=WRITE,
                        )
                    )
                    await asyncio.sleep(0.7)
                    assert not asked.done()
                    lead.owner_person_id = here.setup.state.person_id
                answer = await asked
                assert answer.status_code in (403, 404), (path, answer.text)
                assert "900" not in answer.text and "Asha" not in answer.text
            here.as_admin()
            await agree(here, [one], 900)

    run(exercise())


def test_all_paid_while_the_two_part_is_only_the_leads_own(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            one, two = await pair(here, 71)
            await both(here, one, two)
            await join(here, one, two)
            async with here.setup.sessions() as db:
                await db.execute(
                    select(Lead.id).where(Lead.id.in_([UUID(one), UUID(two)])).with_for_update()
                )
                waits = asyncio.create_task(post(here, f"/{one}/paid"))
                await asyncio.sleep(1)
                lead = await db.get(Lead, UUID(two))
                assert lead is not None and not waits.done()
                lead.merged_into_id = lead.merged_at = None
                await db.commit()
            assert (await waits)["pays"][0]["amount"] == 1000
            await agree(here, [one, two], 500)

    run(exercise())
