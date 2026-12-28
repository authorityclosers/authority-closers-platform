"""A newer list says that nothing is left on a bill, on PostgreSQL: the entry an earlier list made
for that bill of that customer is closed, not deleted, and is back when the newer list is taken
back. Made-up people and amounts."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine

from ac_platform.lead_desk.models import Lead
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import ROOT, World, world
from tests.database.test_money_to_collect_postgresql import ask, check, days, install, take

JOSHI, KIRAN = "Joshi Dairy,9811100041", "Kiran Stores,9811100042"


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def bills(*rows: str) -> bytes:
    return "\n".join(("Party,Mobile,Bill No,Pending Amount,Due on", *rows, "")).encode()


async def put(here: World, *rows: str) -> tuple[Any, Any]:
    """The rows as they are shown before, and what the list did."""
    data = bills(*rows)
    seen = await check(here, data)
    took = await take(here, data, seen["digest"])
    assert took.status_code == 201, took.text
    return seen["rows"], took.json()


async def undo(here: World, file_id: str) -> Any:
    return await ask(here, "POST", f"/list/{file_id}/undo", command_id=str(uuid4()))


async def total(here: World) -> float:
    return float((await ask(here, "GET", ""))["total"])


async def who(here: World, name: str) -> str:
    page = await ask(here, "GET", "")
    return next(str(row["lead_id"]) for row in page["rows"] if row["name"] == name)


async def dues(here: World, lead: str) -> list[dict[str, Any]]:
    async with here.setup.sessions() as db:
        row = await db.get(Lead, UUID(lead))
        assert row is not None
        return list(row.payload["_money"]["dues"])


def test_a_newer_list_closes_the_bill_and_can_be_taken_back(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            here.as_admin()
            late = f"{days(-9):%d/%m/%Y}"
            await put(here, f"{JOSHI},A-1,5000,{late}", f"{JOSHI},A-2,700,", f"{KIRAN},A-1,900,")
            joshi = await who(here, "Joshi Dairy")
            assert await total(here) == 6600

            # Another customer has a bill of the same number: theirs stays.
            rows, done = await put(here, f"{JOSHI},a-1,0,{late}", f"{JOSHI},A-2,700,")
            assert [(row["fate"], row["before"], row["amount"]) for row in rows] == [
                ("changed", 5000, None),
                ("same", None, 700),
            ]
            assert rows[0]["note"] == "Nothing is left on this bill"
            assert (done["added"], done["changed"]) == (0, 1)
            page = await ask(here, "GET", "")
            assert (page["total"], page["came_in"], page["late"]) == (1600, 0, 0)
            assert page["last_list"]["file_id"] == done["file_id"]
            # Nothing is deleted, and no payment is made up.
            kept = await dues(here, joshi)
            assert [(due["amount"], bool(due.get("off_at"))) for due in kept] == [
                (500_000, True),
                (70_000, False),
            ]
            # The same list again changes nothing.
            again, _ = await put(here, f"{JOSHI},a-1,0,{late}", f"{JOSHI},A-2,700,")
            assert [row["fate"] for row in again] == ["nothing", "same"]
            assert await total(here) == 1600

            back = await undo(here, done["file_id"])
            assert (back["added"], back["changed"]) == (0, 1)
            page = await ask(here, "GET", "")
            assert (page["total"], page["late"]) == (6600, 1)
            assert not any(due.get("off_at") or due.get("was") for due in await dues(here, joshi))

            # Without the bill's number nobody knows which one is meant.
            rows, _ = await put(here, f"{JOSHI},,0,{late}")
            assert rows[0]["fate"] == "nothing" and await total(here) == 6600
            # A row of the same list that still asks for it goes first.
            rows, _ = await put(here, f"{JOSHI},A-2,0,", f"{JOSHI},A-2,700,")
            assert [row["fate"] for row in rows] == ["nothing", "same"]
            assert await total(here) == 6600

    run(exercise())


def test_what_came_in_stays_and_a_still_newer_list_asks_again(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            here.as_admin()
            _, first = await put(here, f"{JOSHI},B-1,5000,", f"{KIRAN},B-9,900,")
            joshi, kiran = await who(here, "Joshi Dairy"), await who(here, "Kiran Stores")
            await ask(here, "POST", f"/{joshi}/paid", command_id=str(uuid4()), amount=2000)
            day = days(4).isoformat()
            for lead in (joshi, kiran):
                await ask(here, "POST", f"/{lead}/promise", command_id=str(uuid4()), day=day)

            rows, shut = await put(here, f"{JOSHI},B-1,Nil,", f"{KIRAN},B-9,0,")
            assert [(row["fate"], row["before"]) for row in rows] == [
                ("changed", 3000),
                ("changed", 900),
            ]
            page = await ask(here, "GET", "")
            assert (page["total"], page["came_in"]) == (0, 2000)
            for lead in (joshi, kiran):
                person = (await ask(here, "GET", f"/{lead}"))["person"]
                assert (person["left"], person["promised"]) == (0, None)

            # The newest list says otherwise: it wins, with its own amounts.
            rows, opened = await put(here, f"{JOSHI},B-1,1500,", f"{KIRAN},B-9,900,")
            assert [row["fate"] for row in rows] == ["changed", "changed"]
            assert await total(here) == 2400
            assert (await ask(here, "GET", f"/{kiran}"))["person"]["promised"] == day
            # Taken back one after the other, each as it was before it.
            await undo(here, opened["file_id"])
            assert await total(here) == 0
            assert (await ask(here, "GET", f"/{kiran}"))["person"]["promised"] is None
            await undo(here, shut["file_id"])
            assert await total(here) == 3900
            for lead in (joshi, kiran):
                assert (await ask(here, "GET", f"/{lead}"))["person"]["promised"] == day

            # Both taken back, the older one first: nothing comes back by itself.
            _, shut = await put(here, f"{KIRAN},B-9,0,")
            await undo(here, first["file_id"])
            await undo(here, shut["file_id"])
            assert await total(here) == 3000  # money came in for this one

    run(exercise())


def test_what_a_person_did_since_stays(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            here.as_admin()
            await put(here, f"{JOSHI},C-1,5000,")
            joshi = await who(here, "Joshi Dairy")
            [due] = await dues(here, joshi)
            path = f"/{joshi}/dues/{due['id']}/off"
            _, shut = await put(here, f"{JOSHI},C-1,0,")

            async def off(back: bool) -> None:
                await ask(here, "POST", path, command_id=str(uuid4()), back=back)

            # Put back by hand, then taken off by hand: a list doesn't open that again.
            await off(True)
            assert await total(here) == 5000
            await off(False)
            await undo(here, shut["file_id"])
            assert await total(here) == 0
            rows, _ = await put(here, f"{JOSHI},C-1,5000,")
            assert rows[0]["fate"] == "taken_off" and await total(here) == 0

    run(exercise())
