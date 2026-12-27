"""Money to collect when the same thing comes a second time, on PostgreSQL: an old list after
payments, two people at one sale or one payment, an amount removed and put back, a full
customer, and a list taken back for people in the Bin. Made-up people."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, time, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from ac_platform.lead_desk.enquiry_dates import IST
from ac_platform.lead_desk.models import Lead, LeadTask
from ac_platform.lead_desk.money import remind
from ac_platform.lead_desk.whatsapp import cloud
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_desk_whatsapp_postgresql import FakeCloud
from tests.database.test_lead_os_acceptance_postgresql import BASE, WRITE, World, world
from tests.database.test_money_parts_postgresql import HEAD, join, pair, part, post, put_in, shelve
from tests.database.test_money_reminders_postgresql import (
    Shop,
    company,
    owe,
    set_up,
    shop,  # noqa: F401 - Meta faked, reminders by hand at any hour
)
from tests.database.test_money_ties_postgresql import more_numbers, open_tasks, promise, put
from tests.database.test_money_to_collect_postgresql import (
    MONEY,
    ask,
    check,
    days,
    install,
    owes,
)
from tests.database.test_whatsapp_budget_postgresql import (
    one_rupee,  # noqa: F401
    postgres_harness,  # noqa: F401
)


async def left(here: World, lead: str) -> float:
    amount: float = (await ask(here, "GET", f"/{lead}"))["person"]["left"]
    return amount


def test_what_a_list_said_once_is_not_asked_for_again(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    kinds = {
        "bill": (HEAD, "INV-1"),
        "day": (b"Party,Mobile,Due date,Pending\n", f"{days(5):%d/%m/%Y}"),
        "plain": (b"Party,Mobile,Notes on it,Pending\n", ""),
    }
    # The amount first listed, what then happens ("=": corrected by hand, "+": came in, "list":
    # a later list), what the last list says; its row, and what is left once it is in.
    table: list[tuple[list[tuple[str, int]], int, str, int]] = [
        ([("=", 8000), ("+", 8000)], 10000, "paid", 0),
        ([("+", 4000), ("list", 5000), ("+", 5000)], 5000, "paid", 0),
        ([("+", 4000), ("list", 5000), ("+", 5000)], 10000, "paid", 0),
        ([("+", 4000), ("list", 6000), ("+", 1000)], 6000, "same", 5000),
        ([("+", 4000), ("list", 6000), ("+", 6000)], 6000, "paid", 0),
        ([("+", 4000)], 6000, "same", 6000),
        ([("+", 4000)], 5000, "changed", 5000),
        ([("+", 10000)], 700, "new", 700),
    ]

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            here.as_admin()
            number = 9811600000
            for kind, (head, cell) in kinds.items():
                for steps, last, fate, stays in table:
                    if kind == "bill" and fate == "new":
                        continue  # that bill is paid, whatever its amount
                    number += 1

                    def says(
                        amount: int, head: bytes = head, cell: str = cell, phone: int = number
                    ) -> bytes:
                        return head + f"Fictional {phone},{phone},{cell},{amount}\n".encode()

                    await put_in(here, says(10000))
                    rows = (await ask(here, "GET", ""))["rows"]
                    [lead] = [row["lead_id"] for row in rows if str(number) in row["name"]]
                    for step, amount in steps:
                        if step == "+":
                            await post(here, f"/{lead}/paid", amount=amount)
                        elif step == "list":
                            await put_in(here, says(amount))
                        else:
                            [due] = (await ask(here, "GET", f"/{lead}"))["dues"]
                            await ask(
                                here,
                                "PUT",
                                f"/{lead}/dues/{due['due_id']}",
                                command_id=str(uuid4()),
                                amount=amount,
                                due=due["due"],
                            )
                    case = (kind, steps, last)
                    [row] = (await check(here, says(last)))["rows"]
                    assert row["fate"] == fate, (case, row)
                    # Only the amount tells it, and it is not simply open: a person is asked.
                    unsure = kind == "plain" and fate in ("paid", "same") and stays != last
                    assert row["maybe_new"] is unsure, (case, row)
                    await put_in(here, says(last))
                    assert await left(here, lead) == stays, case
                    if not unsure:
                        continue
                    today = f"{days(0).day} {days(0):%b}"
                    assert row["note"] == (
                        f"Same amount as one paid on {today}. New?"
                        if fate == "paid"
                        else "₹5,000 of it is left here. New?"
                    )
                    data = says(last)
                    done = await here.client.post(
                        f"{MONEY}/list",
                        params={
                            "file": "due.csv",
                            "command_id": str(uuid4()),
                            "digest": (await check(here, data))["digest"],
                            "new": [row["row"]],
                        },
                        content=data,
                        headers=WRITE,
                    )
                    assert (done.status_code, done.json()["added"]) == (201, 1), done.text
                    assert await left(here, lead) == stays + last
                    [row] = (await check(here, data))["rows"]
                    assert (row["fate"], row["maybe_new"]) == ("same", False)

    run(exercise())


def test_two_people_at_one_sale_or_one_payment_count_it_once(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            lead = await here.add("Fictional Asha", "+919811700001")
            await put(here, lead, stage="won")
            here.as_admin()

            async def together(path: str, **body: Any) -> list[int]:
                def one() -> Awaitable[Any]:
                    return here.client.post(
                        MONEY + path, json={"command_id": str(uuid4()), **body}, headers=WRITE
                    )

                answers = await asyncio.gather(one(), one())
                assert all("once more" in no.text for no in answers if no.status_code == 409)
                return sorted(answer.status_code for answer in answers)

            assert await together("", lead_id=lead, amount=10000, source="sale") == [201, 409]
            assert await left(here, lead) == 10000
            assert await together(f"/{lead}/paid", amount=4000, seen_left=10000) == [200, 409]
            assert await left(here, lead) == 6000
            # An older page says nothing of what it saw. The payment is found by its request.
            command = uuid4()
            paid = await ask(here, "POST", f"/{lead}/paid", command_id=str(command), amount=100)
            assert command.hex in {pay["pay_id"] for pay in paid["pays"]}
            assert paid["person"]["left"] == 5900

    run(exercise())


def test_the_promised_day_comes_back_and_its_task_says_what_is_left(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            lead = await here.add("Fictional Asha", "+919811700011")
            here.as_admin()
            [due] = (await owes(here, lead_id=lead, amount=10000))["dues"]
            await promise(here, lead, 9)

            async def stands(amount: str | None) -> None:
                person = (await ask(here, "GET", f"/{lead}"))["person"]
                assert person["promised"] == (days(9).isoformat() if amount else None)
                titles = [f"{amount} promised by Fictional Asha"] if amount else []
                tasks = await open_tasks(here)
                assert [task.title for task in tasks] == titles
                assert all(task.starts_at.date() == days(9) for task in tasks)

            off = f"/{lead}/dues/{due['due_id']}/off"
            await post(here, off)
            await stands(None)
            await post(here, off, back=True)
            await stands("₹10,000")
            # Its task says what is left after each change.
            part_ = (await post(here, f"/{lead}/paid", amount=4000))["pays"][0]["pay_id"]
            await stands("₹6,000")
            await owes(here, lead_id=lead, amount=500)
            await stands("₹6,500")
            await put_in(here, HEAD + b"Asha,9811700011,B-1,50\n")
            await stands("₹6,550")
            # All paid, then the first part taken back.
            await post(here, f"/{lead}/paid")
            await stands(None)
            await post(here, f"/{lead}/paid/{part_}/undo")
            await stands("₹4,000")
            # A day they took off themselves stays off.
            await post(here, f"/{lead}/promise", day=None)
            await post(here, f"/{lead}/paid", amount=1000)
            await stands(None)

    run(exercise())


def test_a_full_customer_stops_only_his_own_rows(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    def entry(at: int, **more: Any) -> dict[str, Any]:
        moment = datetime.now(UTC).isoformat()
        return {
            "id": f"{at:032x}",
            "amount": 100,
            "due": None,
            "from": "hand",
            "at": moment,
            **more,
        }

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            lead = await here.add("Fictional Asha", "+919811700021")
            here.as_admin()

            async def with_(dues: list[dict[str, Any]]) -> None:
                payload = (await here.stored(lead)).payload
                money = {"v": 1, "dues": dues, "pays": [], "asks": [], "promise": None}
                await put(here, lead, payload={**payload, "_money": money})

            # A hundred that were taken off are no hundred to pay.
            gone = [entry(n, off_at=datetime.now(UTC).isoformat()) for n in range(120)]
            await with_(gone)
            assert (await owes(here, lead_id=lead, amount=5))["person"]["left"] == 5
            await with_([*gone, *(entry(500 + n) for n in range(100))])
            full = await owes(here, 409, lead_id=lead, amount=5)
            assert full["detail"].startswith("Fictional Asha has 100 open entries")
            data = HEAD + b"Asha,9811700021,B-1,50\nFictional Ravi,9811700022,B-2,60\n"
            rows = (await check(here, data))["rows"]
            assert [row["fate"] for row in rows] == ["fault", "new"]
            assert "100 open entries" in rows[0]["note"]
            assert (await put_in(here, data))["added"] == 1
            # Also where the list itself has too many of a new customer.
            many = "".join(f"Fictional Many,9811700023,M-{n},7\n" for n in range(103))
            done = await put_in(here, HEAD + many.encode())
            assert (done["added"], done["rupees"]) == (100, 700)

    run(exercise())


def test_a_list_taken_back_is_gone_for_people_in_the_bin_too(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            one, two = await pair(here, 91)
            three = await here.add("Fictional Third", "+919811400091")
            here.as_admin()
            data = HEAD + (
                b"Asha,9811200091,B-1,50\nRavi,9811300091,B-2,60\nThird,9811400091,B-3,70\n"
            )
            everyone = await put_in(here, data)
            merged = await join(here, one, two)
            for lead in (two, three):
                await shelve(here, "bin", lead)
            back = await post(here, f"/list/{everyone['file_id']}/undo")
            assert (back["added"], back["rupees"]) == (3, 180)
            alone = await put_in(here, HEAD + b"Asha,9811200091,C-1,80\n")
            await shelve(here, "bin", one)
            assert (await post(here, f"/list/{alone['file_id']}/undo"))["added"] == 1
            for lead in (one, two, three):
                await shelve(here, "restore", lead)
            await part(here, merged)
            assert [await left(here, lead) for lead in (one, two, three)] == [0, 0, 0]
            assert (await ask(here, "GET", ""))["total"] == 0

    run(exercise())


def test_a_typed_number_is_the_customer_a_list_would_find(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            one, two = await pair(here, 92)
            merged = await join(here, one, two)
            made = await owes(here, name="Ravi", phone="98113 00092", amount=700)
            assert made["person"]["lead_id"] == one
            await part(here, merged)
            assert [await left(here, lead) for lead in (one, two)] == [0, 700]
            await more_numbers(here, one, "+919811200092", "+919811500092")
            count = await here.leads()
            made = await owes(here, name="Asha", phone="9811500092", amount=30)
            assert made["person"]["lead_id"] == one and await here.leads() == count
            # On a teammate's desk it is said, and nothing is written.
            await put(here, one, owner_person_id=here.setup.state.person_id)
            here.as_seller()
            await owes(here, 409, name="Asha", phone="9811200092", amount=30)
            here.as_admin()
            assert await left(here, one) == 30

    run(exercise())


def test_a_task_waits_for_its_customer_before_it_is_held(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            lead = await here.add("Fictional Asha", "+919811700041")
            here.as_admin()
            await owes(here, lead_id=lead, amount=900)
            await promise(here, lead, 3)
            [task] = await open_tasks(here)
            async with here.setup.sessions() as db, db.begin():
                await db.get(Lead, UUID(lead), with_for_update=True)
                ticked = asyncio.create_task(
                    here.client.post(
                        f"{BASE}/tasks/{task.id}/done",
                        json={"command_id": str(uuid4()), "expected_revision": task.revision},
                        headers=WRITE,
                    )
                )
                await asyncio.sleep(0.7)
                assert not ticked.done()
                # Who marks it paid takes the task after the customer: it must be free.
                await db.execute(
                    select(LeadTask.id).where(LeadTask.id == task.id).with_for_update(nowait=True)
                )
            assert (await ticked).status_code == 200

    run(exercise())


def test_a_pass_of_reminders_stops_when_they_are_switched_off(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as at:
            noon = datetime.combine(days(0), time(12), tzinfo=IST)
            cfg = cloud.config()
            assert cfg is not None
            leads = [await at.person(n) for n in (55, 56, 57)]
            for lead in leads:
                await owe(at, lead, 900, days(0))
                await at.call(
                    "POST",
                    f"/leads/{lead}/whatsapp/opt-in",
                    commandId=str(uuid4()),
                    agreed=True,
                    how="Said yes on a call",
                )
            await set_up(at, ladder=True)
            FakeCloud.sent.clear()
            real: Callable[..., Awaitable[bool]] = remind._one
            tries = 0

            async def one(*args: Any) -> bool:
                nonlocal tries
                tries += 1
                if tries == 2:
                    await set_up(at, ladder=False)
                return await real(*args)

            monkeypatch.setattr(remind, "_one", one)
            api = cast(cloud.Cloud, Shop(cfg))
            assert await remind.ladder_pass(at.setup.sessions, cfg, api, now=noon) == 1
            assert tries == 3 and len(FakeCloud.sent) == 1
            # Deleted from the lists meanwhile, or found to be a test: not asked either.
            await set_up(at, ladder=True)
            async with at.setup.sessions() as db, db.begin():
                for lead, field in zip(leads[1:], ("archived_at", "test_data"), strict=True):
                    row = await db.get(Lead, UUID(str(lead)))
                    assert row is not None
                    setattr(row, field, noon if field == "archived_at" else True)
            for lead in leads[1:]:
                async with at.setup.sessions() as db:
                    later = noon + timedelta(minutes=5)
                    assert not await real(
                        db, cfg, api, at.setup.state.tenant_id, UUID(str(lead)), later
                    )

    run(exercise())
