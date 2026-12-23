"""A file import puts a number on a lead already here (owner, 20 Dec 2026: "So solve this"),
on PostgreSQL. A row found by its own id brings its number: Fill blanks gives an empty
phone the number; Replace makes it the main number and keeps the old one among the lead's
more numbers, never twice, never dropped (a full list says so and changes nothing). The
edit screen's rule decides: a number on another lead (main or more) stays off, with that
lead's name to those who may see it. A row found by its number or its email changes no
number. Undo import puts the old numbers and details back, unless someone changed them
since. Two imports at once never put one number on two leads. Two lists whose own ids both
count from 1 keep everyone in both. Made-up people only."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Iterator
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk.contracts import ImportCommand, ImportResult
from ac_platform.lead_desk.intake import Intake
from ac_platform.lead_desk.models import Lead, LeadEvent
from ac_platform.lead_desk.store import LeadDesk, Viewer
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, World, world

MAPPING = {"name": "name", "phone": "phone", "email": "email", "city": "city"}


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def number(tail: str) -> str:
    return f"+9198760{tail}"


async def file_in(
    here: World,
    rows: list[dict[str, str]],
    *,
    duplicates: str = "skip",
    refs: list[str | None] | None = None,
    command_id: str | None = None,
) -> dict[str, Any]:
    """The app's file import, as the signed-in person."""
    done = await here.client.post(
        f"{BASE}/imports",
        json={
            "command_id": command_id or str(uuid4()),
            "file_name": "list.csv",
            "mapping": MAPPING,
            "rows": rows,
            "side": "cold",
            "assign": "none",
            "duplicates": duplicates,
            **({"refs": refs} if refs else {}),
        },
        headers=WRITE,
    )
    assert done.status_code == 200, done.text
    result: dict[str, Any] = done.json()
    return result


async def lead_by_ref(here: World, ref: str) -> Lead:
    async with here.setup.sessions() as db:
        lead = await db.scalar(
            select(Lead).where(Lead.tenant_id == here.tenant_id, Lead.source_ref == f"ref:{ref}")
        )
        assert lead is not None
        return lead


async def edits(here: World, lead_id: UUID) -> list[dict[str, Any]]:
    async with here.setup.sessions() as db:
        return [
            event.data
            for event in (
                await db.scalars(
                    select(LeadEvent)
                    .where(LeadEvent.lead_id == lead_id, LeadEvent.kind == "edited")
                    .order_by(LeadEvent.created_at)
                )
            ).all()
        ]


def reasons(result: dict[str, Any], key: str = "skipped_rows") -> list[tuple[int, str]]:
    return [(item["row"], item["reason"]) for item in result[key]]


async def edit(here: World, lead_id: UUID | str, **body: Any) -> Any:
    found = await here.client.get(f"{BASE}/leads/{lead_id}")
    assert found.status_code == 200, found.text
    return await here.client.patch(
        f"{BASE}/leads/{lead_id}",
        json={
            "command_id": str(uuid4()),
            "expected_revision": found.json()["lead"]["revision"],
            **body,
        },
        headers=WRITE,
    )


def test_fill_and_replace_bring_a_lead_found_by_its_id_its_number(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            # Meera is already here with a main number and one more number.
            meera = await here.client.post(
                f"{BASE}/leads",
                json={
                    "command_id": str(uuid4()),
                    "name": "Meera Demo",
                    "phone": "98760 71009",
                    "phone_numbers": ["98760 71008"],
                },
                headers=WRITE,
            )
            assert meera.status_code == 201, meera.text
            first = await file_in(
                here,
                [
                    {"name": "Asha Example", "email": "asha@example.com"},
                    {"name": "Ravi Sample", "phone": "98760 71002"},
                    {"name": "Kiran One"},
                    {"name": "Kiran Two"},
                ],
                refs=["a-1", "r-2", "k-1", "k-2"],
            )
            assert first["created"] == 4

            # Fill blanks: Asha (no number) gets the row's number and city; Ravi keeps his
            # own number (Fill never replaces) and takes the city.
            filled = await file_in(
                here,
                [
                    {"name": "Asha Example", "phone": "98760 71001", "city": "Pune"},
                    {"name": "Ravi Sample", "phone": "98760 71003", "city": "Mumbai"},
                ],
                duplicates="fill",
                refs=["a-1", "r-2"],
            )
            assert (filled["created"], filled["updated"]) == (0, 2)
            assert filled["phone_held"] == [] and filled["skipped_rows"] == []
            asha = await lead_by_ref(here, "a-1")
            assert (asha.phone, asha.city) == (number("71001"), "Pune")
            assert "phone_numbers" not in asha.payload
            ravi = await lead_by_ref(here, "r-2")
            assert (ravi.phone, ravi.city) == (number("71002"), "Mumbai")
            line = (await edits(here, asha.id))[-1]
            assert line["changed"] == ["phone", "city"]
            assert line["before"] == {"phone": None, "city": None}
            assert line["after"] == {"phone": number("71001"), "city": "Pune"}
            assert line["import_edit"] and "by_app" not in line

            # The same file again: nothing changes, and says so.
            again = await file_in(
                here,
                [{"name": "Asha Example", "phone": "98760 71001", "city": "Pune"}],
                duplicates="fill",
                refs=["a-1"],
            )
            assert again["updated"] == 0
            assert reasons(again) == [(0, "Already a lead with these details")]

            # Replace: the row's number is Ravi's main one; his old one is kept.
            replaced = await file_in(
                here,
                [{"name": "Ravi Sample", "phone": "98760 71003"}],
                duplicates="replace",
                refs=["r-2"],
            )
            assert replaced["updated"] == 1
            ravi = await lead_by_ref(here, "r-2")
            assert ravi.phone == number("71003")
            assert ravi.payload["phone_numbers"] == [number("71002")]
            line = (await edits(here, ravi.id))[-1]
            assert line["changed"] == ["phone", "phone_numbers"]
            assert line["replaced"] == {"phone": number("71002"), "phone_numbers": None}
            detail = (await here.client.get(f"{BASE}/leads/{ravi.id}")).json()
            assert detail["phone_numbers"] == [number("71003"), number("71002")]

            # Back to the old number: it changes places, never twice.
            back = await file_in(
                here,
                [{"name": "Ravi Sample", "phone": "98760 71002"}],
                duplicates="replace",
                refs=["r-2"],
            )
            assert back["updated"] == 1
            ravi = await lead_by_ref(here, "r-2")
            assert (ravi.phone, ravi.payload["phone_numbers"]) == (
                number("71002"),
                [number("71003")],
            )

            # Meera's number (main, then more): the number stays off Ravi; his other
            # details still change, and the row says why, with her name.
            taken = await file_in(
                here,
                [
                    {"name": "Ravi Sample", "phone": "98760 71009", "city": "Delhi"},
                    {"name": "Kiran One", "phone": "98760 71008"},
                ],
                duplicates="replace",
                refs=["r-2", "k-1"],
            )
            meera_taken = "That number is already on another lead (Meera Demo)."
            assert taken["updated"] == 1
            assert reasons(taken, "phone_held") == [(0, meera_taken)]
            # A row whose only change was its number is a skip with why.
            assert reasons(taken) == [(1, meera_taken)]
            ravi = await lead_by_ref(here, "r-2")
            assert (ravi.phone, ravi.city) == (number("71002"), "Delhi")
            assert (await lead_by_ref(here, "k-1")).phone is None

            # Two rows with one number: the first gets it, the second says whose it is.
            twice = await file_in(
                here,
                [
                    {"name": "Kiran One", "phone": "98760 71005"},
                    {"name": "Kiran Two", "phone": "98760 71005"},
                ],
                duplicates="replace",
                refs=["k-1", "k-2"],
            )
            assert twice["updated"] == 1
            assert reasons(twice) == [(1, "That number is already on another lead (Kiran One).")]
            assert (await lead_by_ref(here, "k-1")).phone == number("71005")
            assert (await lead_by_ref(here, "k-2")).phone is None

            # Asha's list is full (main + 5 more): Replace changes nothing about her number.
            full = await edit(
                here,
                asha.id,
                phone_numbers=[f"98760 7102{n}" for n in range(5)],
            )
            assert full.status_code == 200, full.text
            no_room = await file_in(
                here,
                [{"name": "Asha Example", "phone": "98760 71030"}],
                duplicates="replace",
                refs=["a-1"],
            )
            assert no_room["updated"] == 0
            assert reasons(no_room) == [
                (0, "No room to keep the lead's old number: it has 6 numbers")
            ]
            asha = await lead_by_ref(here, "a-1")
            assert asha.phone == number("71001")
            assert len(asha.payload["phone_numbers"]) == 5

            # Found by its number: the number is the lead's own; only the name changes.
            by_phone = await file_in(
                here, [{"name": "Asha Renamed", "phone": "98760 71001"}], duplicates="replace"
            )
            assert by_phone["updated"] == 1
            line = (await edits(here, asha.id))[-1]
            assert line["changed"] == ["name"]
            # Found by its email (a row with no number): nothing about the number.
            by_email = await file_in(
                here,
                [{"name": "Asha Example", "email": "asha@example.com"}],
                duplicates="replace",
            )
            assert by_email["updated"] == 1
            asha = await lead_by_ref(here, "a-1")
            assert (asha.name, asha.phone) == ("Asha Example", number("71001"))

    run(exercise())


def test_the_edit_screen_refuses_a_number_another_lead_has_and_names_it_to_those_who_see_it(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            meera = await here.client.post(
                f"{BASE}/leads",
                json={
                    "command_id": str(uuid4()),
                    "name": "Meera Demo",
                    "phone": "98760 73009",
                    "phone_numbers": ["98760 73008"],
                    "assign": "me",
                },
                headers=WRITE,
            )
            assert meera.status_code == 201, meera.text
            # New leads go to the seller (the world's lead rules).
            mine = await here.add("Ravi Sample", "98760 73001")
            here.as_admin()
            for taken in ("98760 73009", "98760 73008"):
                refused = await edit(here, mine, phone=taken)
                assert refused.status_code == 409, refused.text
                assert "That number is already on another lead (Meera Demo)." in refused.text
            # The seller can't see Meera: the same refusal, without her name.
            here.as_seller()
            refused = await edit(here, mine, phone="98760 73009")
            assert refused.status_code == 409, refused.text
            assert "That number is already on another lead." in refused.text
            assert "Meera" not in refused.text
            # A free number is fine.
            moved = await edit(here, mine, phone="98760 73002")
            assert moved.status_code == 200, moved.text
            assert moved.json()["phone"] == number("73002")

    run(exercise())


def test_undo_puts_the_old_numbers_and_details_back_unless_changed_since(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            first = await file_in(
                here,
                [
                    {"name": "Yash Sample", "phone": "98760 72001"},
                    {"name": "Xena Example"},
                    {"name": "Zoya Demo"},
                    {"name": "Wasim Fill"},
                ],
                refs=["y-1", "x-1", "z-1", "w-1"],
            )
            assert first["created"] == 4
            # Replace: Yash's number and city, Xena's and Zoya's empty numbers, and one new lead.
            second = await file_in(
                here,
                [
                    {"name": "Yash Sample", "phone": "98760 72002", "city": "Pune"},
                    {"name": "Xena Example", "phone": "98760 72003"},
                    {"name": "Zoya Demo", "phone": "98760 72004"},
                    {"name": "Nina New", "phone": "98760 72009"},
                ],
                duplicates="replace",
                refs=["y-1", "x-1", "z-1", "n-1"],
            )
            assert (second["created"], second["updated"]) == (1, 3)
            assert second["import_id"] and second["undo_until"]
            # Fill blanks, a lead changed and none made: Undo stores what it needs too.
            fill_id = str(uuid4())
            third = await file_in(
                here,
                [{"name": "Wasim Fill", "phone": "98760 72005", "city": "Goa"}],
                duplicates="fill",
                refs=["w-1"],
                command_id=fill_id,
            )
            assert (third["created"], third["updated"]) == (0, 1)
            # Someone changes Zoya's number after the import.
            zoya = await lead_by_ref(here, "z-1")
            changed = await edit(here, zoya.id, phone="98760 72006")
            assert changed.status_code == 200, changed.text

            command = {"command_id": str(uuid4())}
            undone = await here.client.post(
                f"{BASE}/imports/{second['import_id']}/undo", json=command, headers=WRITE
            )
            assert undone.status_code == 200, undone.text
            answer = undone.json()
            assert (answer["removed"], answer["restored"], answer["left"]) == (1, 2, 1)
            yash = await lead_by_ref(here, "y-1")
            assert (yash.phone, yash.city) == (number("72001"), None)
            assert "phone_numbers" not in yash.payload
            assert (await lead_by_ref(here, "x-1")).phone is None
            # Zoya keeps the number someone gave her since.
            assert (await lead_by_ref(here, "z-1")).phone == number("72006")
            line = (await edits(here, yash.id))[-1]
            assert line["source"] == "import_undo"
            assert set(line["changed"]) == {"phone", "phone_numbers", "city"}
            # The same confirm again answers the same, and changes nothing twice.
            again = await here.client.post(
                f"{BASE}/imports/{second['import_id']}/undo", json=command, headers=WRITE
            )
            assert again.json() == answer

            # The Fill blanks import is undone too, though it made no lead.
            fill_undone = await here.client.post(
                f"{BASE}/imports/{fill_id}/undo",
                json={"command_id": str(uuid4())},
                headers=WRITE,
            )
            assert fill_undone.status_code == 200, fill_undone.text
            assert (fill_undone.json()["removed"], fill_undone.json()["restored"]) == (0, 1)
            wasim = await lead_by_ref(here, "w-1")
            assert (wasim.phone, wasim.city) == (None, None)

    run(exercise())


def test_two_lists_that_both_count_from_one_keep_everyone(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            expo = [
                {"name": "Asha Expo", "phone": "98760 76001", "city": "Pune"},
                {"name": "Bina Expo", "email": "bina@example.com"},
            ]
            fair = [
                {"name": "Chetan Fair", "phone": "98760 76003", "city": "Nashik"},
                {"name": "Divya Fair", "phone": "98760 76004"},
            ]
            assert (await file_in(here, expo, refs=["1", "2"]))["created"] == 2
            # The second list's people are leads of their own, and change nobody else.
            second = await file_in(here, fair, refs=["1", "2"], duplicates="replace")
            assert (second["created"], second["updated"]) == (2, 0)
            asha = await lead_by_ref(here, "1")
            assert (asha.name, asha.phone, asha.city) == ("Asha Expo", number("76001"), "Pune")
            assert (await lead_by_ref(here, "2")).name == "Bina Expo"

            # Either list again: the same leads, and Replace reaches the right one.
            for rows in (expo, fair):
                again = await file_in(here, rows, refs=["1", "2"])
                assert again["created"] == 0
                assert reasons(again) == [(0, "Already a lead"), (1, "Already a lead")]
            fair[0]["city"] = "Nagpur"
            fair[1]["phone"] = "98760 76005"
            changed = await file_in(here, fair, refs=["1", "2"], duplicates="replace")
            assert (changed["created"], changed["updated"]) == (0, 2)
            # A third list: another Chetan, by phone and email, and someone with a name only.
            more = [
                {"name": "Chetan Fair", "phone": "98760 76006", "email": "chetan@example.com"},
                {"name": "Esha Meet"},
            ]
            fair[0]["email"] = "fair@example.com"
            await file_in(here, fair, refs=["1", "2"], duplicates="fill")
            for created in (2, 0):
                assert (await file_in(here, more, refs=["1", "2"]))["created"] == created
            async with here.setup.sessions() as db:
                found = await db.execute(
                    select(Lead.name, Lead.phone, Lead.city)
                    .where(Lead.tenant_id == here.tenant_id, Lead.source == "csv")
                    .order_by(Lead.name, Lead.phone)
                )
                assert found.tuples().all() == [
                    ("Asha Expo", number("76001"), "Pune"),
                    ("Bina Expo", None, None),
                    ("Chetan Fair", number("76003"), "Nagpur"),
                    ("Chetan Fair", number("76006"), None),
                    ("Divya Fair", number("76005"), None),
                    ("Esha Meet", None, None),
                ]

    run(exercise())


def filing(
    here: World, rows: list[dict[str, str]], refs: list[str], **choices: Any
) -> Callable[[AsyncSession], Awaitable[ImportResult]]:
    """The same import by an admin, in a transaction the test saves itself."""
    admin = Viewer(
        person_id=here.setup.state.person_id, tenant_id=here.tenant_id, role="admin", name=""
    )
    command = ImportCommand(
        command_id=uuid4(),
        file_name="list.csv",
        mapping=MAPPING,
        rows=tuple(rows),
        refs=tuple(refs),
        side="cold",
        assign="none",
        **choices,
    )
    return lambda db: Intake(LeadDesk(db, admin), app_url=ORIGIN).commit(command)


async def one_after_the_other(
    here: World,
    first: Callable[[AsyncSession], Awaitable[Any]],
    second: Callable[[AsyncSession], Awaitable[ImportResult]],
) -> ImportResult:
    """The second begins before the first is saved: it waits, then answers."""
    one = here.setup.sessions()
    two = here.setup.sessions()
    try:
        await one.begin()
        await first(one)
        await two.begin()
        waiting = asyncio.ensure_future(second(two))
        await asyncio.sleep(1)
        assert not waiting.done()
        await one.commit()
        later = await waiting
        await two.commit()
    finally:
        await one.close()
        await two.close()
    return later


def test_two_lists_at_once_that_both_count_from_one_keep_everyone(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            expo = [{"name": "Farah Expo", "phone": "98760 76011"}, {"name": "Gopal Expo"}]
            fair = [{"name": "Hema Fair", "phone": "98760 76013"}, {"name": "Ishaan Fair"}]
            later = await one_after_the_other(
                here, filing(here, expo, ["1", "2"]), filing(here, fair, ["1", "2"])
            )
            assert (later.created, later.repeats) == (2, 0)
            async with here.setup.sessions() as db:
                names = await db.scalars(
                    select(Lead.name).where(Lead.tenant_id == here.tenant_id).order_by(Lead.name)
                )
                assert names.all() == ["Farah Expo", "Gopal Expo", "Hema Fair", "Ishaan Fair"]

    run(exercise())


@pytest.mark.parametrize("first_by", ["import", "edit"])
def test_two_at_once_never_put_one_number_on_two_leads(
    postgres_harness: Any, tmp_path: Path, first_by: str
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            first = await file_in(
                here, [{"name": "Uma One"}, {"name": "Vik Two"}], refs=["u-1", "v-2"]
            )
            assert first["created"] == 2
            uma, vik = (
                filing(here, [{"name": name, "phone": "98760 74001"}], [ref], duplicates="fill")
                for name, ref in (("Uma One", "u-1"), ("Vik Two", "v-2"))
            )
            uma_id = (await lead_by_ref(here, "u-1")).id

            async def edited(db: AsyncSession) -> None:
                lead = await db.get(Lead, uma_id)
                assert lead is not None
                lead.phone = number("74001")
                await db.flush()

            # The import's check can't see the number just given to Uma: it waits until that
            # is saved (for its turn, or on the unique index), then says whose it is.
            later = await one_after_the_other(here, uma if first_by == "import" else edited, vik)
            assert later.updated == 0
            assert [(skip.row, skip.reason) for skip in later.skipped_rows] == [
                (0, "That number is already on another lead (Uma One).")
            ]
            assert (await lead_by_ref(here, "u-1")).phone == number("74001")
            assert (await lead_by_ref(here, "v-2")).phone is None

    run(exercise())
