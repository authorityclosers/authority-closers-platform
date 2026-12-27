"""Money to collect at its edges on PostgreSQL: paise, odd input, the same tap twice, a
payment taken back, leads merged, a customer who is no lead, a long list, and one bad reminder
that must not stop the others. Made-up people."""

from __future__ import annotations

import asyncio
import time as clock
from datetime import datetime, time, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select

from ac_platform.lead_desk.enquiry_dates import IST
from ac_platform.lead_desk.models import Lead, LeadTask
from ac_platform.lead_desk.money import remind
from ac_platform.lead_desk.whatsapp import cloud
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_desk_merge_undo_postgresql import merge
from tests.database.test_lead_desk_merge_undo_postgresql import undo as unmerge
from tests.database.test_lead_desk_whatsapp_postgresql import FakeCloud
from tests.database.test_lead_os_acceptance_postgresql import BASE, WRITE, world
from tests.database.test_money_reminders_postgresql import (
    Shop,
    company,
    day,
    owe,
    set_up,
    shop,  # noqa: F401 - Meta faked, reminders by hand at any hour
)
from tests.database.test_money_to_collect_postgresql import MONEY, ask, check, install, owes, take
from tests.database.test_whatsapp_budget_postgresql import (
    one_rupee,  # noqa: F401
    postgres_harness,  # noqa: F401
)


def test_paise_are_kept_from_the_file_to_the_last_payment(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            here.as_admin()
            data = b'Party,Mobile,Pending\nJoshi Dairy,9811100061,"1,180.50 Dr"\nAsha,,0.10\n'
            seen = await check(here, data)
            assert [row["amount"] for row in seen["rows"]] == [1180.5, 0.1]
            assert seen["adds"] == 1180.6
            assert (await take(here, data, seen["digest"])).json()["rupees"] == 1180.6
            page = await ask(here, "GET", "")
            joshi = page["rows"][0]["lead_id"]
            assert (page["total"], page["rows"][0]["left"]) == (1180.6, 1180.5)
            part = await ask(here, "POST", f"/{joshi}/paid", command_id=str(uuid4()), amount=1000.2)
            assert part["person"]["left"] == 180.3
            over = await ask(
                here, "POST", f"/{joshi}/paid", 422, command_id=str(uuid4()), amount=180.31
            )
            assert over["detail"] == "₹180.30 is left. Type that or less."
            for wrong in (0, -5, 1.005, True, "50", 1e12):
                await ask(
                    here, "POST", f"/{joshi}/paid", 422, command_id=str(uuid4()), amount=wrong
                )
            done = await ask(here, "POST", f"/{joshi}/paid", command_id=str(uuid4()), amount=180.3)
            assert done["person"]["left"] == 0
            said = [
                one["money"] for one in (await here.detail(joshi))["events"] if one.get("money")
            ]
            assert {one["amount"] for one in said if one["did"] == "paid"} == {1000.2, 180.3}
            assert (await ask(here, "GET", ""))["came_in"] == 1180.5

    run(exercise())


def test_odd_input_is_refused_or_cleaned_and_never_breaks(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            here.as_admin()
            for due in ("0001-01-01", "9999-12-31", "2026-02-30", "soon"):
                await owes(here, 422, name="Asha", amount=5, due=due)
            await owes(here, 422, name="\x00", amount=5)
            await owes(here, 422, name="Asha", phone="12", amount=5)
            made = await owes(here, name="As\x00ha", amount=5, what="Second\x00 part")
            assert made["person"]["name"] == "Asha" and made["dues"][0]["what"] == "Second part"
            for name, content in (
                ("a.csv", b"\x00\x01\x02"),
                ("a.xlsx", b"PK\x03\x04 broken"),
                ("a.xls", b"old"),
                ("a.csv", b"Name,Pending\n"),
            ):
                answer = await here.client.post(
                    f"{MONEY}/list/check", params={"file": name}, content=content, headers=WRITE
                )
                assert answer.status_code == 422, (name, answer.text)
            big = await here.client.post(
                f"{MONEY}/list/check",
                params={"file": "a.csv"},
                content=b"x" * (900 * 1024 + 1),
                headers=WRITE,
            )
            assert big.status_code == 413
            data = b"Name,Mobile,Pending,For\nA\x00nil,9811100062,700,\x07Bill\n"
            seen = await check(here, data, file="li\x00st.csv")
            answer = await here.client.post(
                f"{MONEY}/list",
                params={
                    "file": "li\x00st.csv",
                    "command_id": str(uuid4()),
                    "digest": seen["digest"],
                },
                content=data,
                headers=WRITE,
            )
            assert answer.status_code == 201, answer.text
            assert (await ask(here, "GET", ""))["last_list"]["name"] == "list.csv"

    run(exercise())


def test_a_new_customer_typed_twice_at_once_is_one(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            here.as_admin()

            async def add(**body: Any) -> int:
                answer = await here.client.post(MONEY, json=body, headers=WRITE)
                return answer.status_code

            one = {"command_id": str(uuid4()), "name": "Fictional Nameonly", "amount": 500}
            assert await asyncio.gather(add(**one), add(**one)) == [201, 201]
            same = {"name": "Fictional Phone", "phone": "9811100063", "amount": 300}
            assert await asyncio.gather(
                *(add(command_id=str(uuid4()), **same) for _ in range(2))
            ) == [201, 201]
            page = await ask(here, "GET", "")
            assert (page["people"], page["total"]) == (2, 1100)
            lead = next(row["lead_id"] for row in page["rows"] if row["left"] == 600)
            # Nobody asked again about anything: two people wrote down two amounts.
            events = (await here.detail(lead))["events"]
            assert not any(one["kind"] == "repeat" for one in events)

    run(exercise())


def test_a_payment_taken_back_brings_the_promised_day_back(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            here.as_admin()
            made = await owes(here, name="Fictional Old", phone="9811100064", amount=900)
            lead = made["person"]["lead_id"]
            # A customer who is no lead, and the number for those who work them.
            assert made["person"]["phone"] == "+919811100064"
            promised = day(4).isoformat()
            await ask(here, "POST", f"/{lead}/promise", command_id=str(uuid4()), day=promised)
            paid = await ask(here, "POST", f"/{lead}/paid", command_id=str(uuid4()))
            assert paid["person"]["promised"] is None
            assert (await here.stored(lead)).payload["_money"]["promise"] is None
            pay = paid["pays"][0]["pay_id"]
            back = await ask(here, "POST", f"/{lead}/paid/{pay}/undo", command_id=str(uuid4()))
            assert (back["person"]["promised"], back["person"]["left"]) == (promised, 900)
            async with here.setup.sessions() as db:
                [task] = (
                    await db.scalars(
                        select(LeadTask).where(
                            LeadTask.lead_id == UUID(lead), LeadTask.status == "open"
                        )
                    )
                ).all()
            # It stands in their list of that day, and ticking it off makes them no lead.
            listed = (await here.client.get(f"{BASE}/tasks", params={"view": "upcoming"})).json()
            assert str(task.id) in str(listed)
            done = await here.client.post(
                f"{BASE}/tasks/{task.id}/done",
                json={"command_id": str(uuid4()), "expected_revision": task.revision},
                headers=WRITE,
            )
            assert done.status_code == 200, done.text
            assert (await here.stored(lead)).pipeline == "history"

    run(exercise())


def test_merged_leads_keep_one_sum_and_part_again(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            one = await here.add("Fictional Asha", "+919811100065")
            two = await here.add("Fictional Asha", "+919811100066")
            await owes(here, lead_id=one, amount=1000)
            await owes(here, lead_id=two, amount=500)
            merge_id = await merge(here, one, two)
            here.as_admin()
            page = await ask(here, "GET", "")
            assert (page["people"], page["total"]) == (1, 1500)
            await ask(here, "POST", f"/{one}/paid", command_id=str(uuid4()), amount=1200)
            # It paid something on both, and came in once.
            page = await ask(here, "GET", "")
            assert [one["amount"] for one in page["came"]] == [1200] and page["came_in"] == 1200
            assert (await unmerge(here, merge_id)).status_code == 200
            here.as_admin()
            page = await ask(here, "GET", "")
            assert (page["total"], page["came_in"]) == (300, 1200)

    run(exercise())


def test_a_payment_half_taken_back_stays_two_lines_after_another_merge(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            one = await here.add("Fictional Asha", "+919811100075")
            two = await here.add("Fictional Asha", "+919811100076")
            await owes(here, lead_id=one, amount=1000)
            await owes(here, lead_id=two, amount=500)
            merge_id = await merge(here, one, two)
            here.as_admin()
            paid = await ask(here, "POST", f"/{one}/paid", command_id=str(uuid4()), amount=1200)
            [whole] = paid["pays"]
            assert (await unmerge(here, merge_id)).status_code == 200
            here.as_admin()
            undo = f"/{two}/paid/{whole['pay_id']}/undo"
            left = (await ask(here, "POST", undo, command_id=str(uuid4())))["person"]["left"]
            back = left - 300  # what this lead had of it, whichever of the two paid first
            assert 0 < back < 1200
            await merge(here, one, two)
            here.as_admin()
            person = await ask(here, "GET", f"/{one}")
            lines = {bool(pay["undone_at"]): pay["amount"] for pay in person["pays"]}
            assert len(person["pays"]) == 2 and lines == {False: 1200 - back, True: back}
            assert person["person"]["left"] == 300 + back
            page = await ask(here, "GET", "")
            assert page["came_in"] == 1200 - back

            # The rest can still be taken back, and the first part only once.
            undo = f"/{one}/paid/{whole['pay_id']}/undo"
            person = await ask(here, "POST", undo, command_id=str(uuid4()))
            assert person["person"]["left"] == 1500
            assert all(pay["undone_at"] for pay in person["pays"])
            assert sum(pay["amount"] for pay in person["pays"]) == 1200

    run(exercise())


def test_a_list_after_a_merge_is_kept_on_the_lead_it_names(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    """Only the lead merged in had money. A new bill for the lead that stays is its own, also
    when the two part again."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            one = await here.add("Fictional Asha", "+919811100067")
            two = await here.add("Fictional Asha", "+919811100068")
            await owes(here, lead_id=two, amount=500)
            merge_id = await merge(here, one, two)
            here.as_admin()
            data = b"Party,Mobile,Bill No,Pending\nFictional Asha,9811100067,B-9,800\n"
            seen = await check(here, data)
            took = await take(here, data, seen["digest"])
            assert took.status_code == 201 and took.json()["added"] == 1
            page = await ask(here, "GET", "")
            assert (page["people"], page["total"]) == (1, 1300)
            assert (await unmerge(here, merge_id)).status_code == 200
            here.as_admin()
            page = await ask(here, "GET", "")
            assert {row["lead_id"]: row["left"] for row in page["rows"]} == {one: 800, two: 500}

    run(exercise())


def test_one_bill_with_two_amounts_comes_in_only_once_it_is_clear(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            here.as_admin()
            head = b"Party,Mobile,Bill No,Pending,Due on\n"
            # The third row has no number of its own: it is the same customer's.
            data = (
                head
                + b"Fictional Shop,9811100071,INV-1,1000,\n"
                + b"Fictional Shop,9811100071,INV-2,300,\n"
                + b"Fictional Shop,,inv-1,800,\n"
                + b"Fictional Shop,9811100071,INV-2,300,\n"
                + b"Other Shop,9811100072,INV-1,50,\n"
            )
            seen = await check(here, data)
            assert [row["fate"] for row in seen["rows"]] == [
                *("fault", "new", "fault", "twice", "new")
            ]
            first, third = seen["rows"][0], seen["rows"][2]
            assert first["note"] == f"Bill INV-1 is different on row {third['row']}. " + (
                "Keep the right one"
            )
            assert seen["adds"] == 350
            assert (await take(here, data, seen["digest"])).json()["rupees"] == 350
            assert (await ask(here, "GET", ""))["total"] == 350

            data = head + b"Fictional Shop,9811100071,INV-1,800,\n"
            seen = await check(here, data)
            assert (await take(here, data, seen["digest"])).json()["rupees"] == 800
            assert (await ask(here, "GET", ""))["total"] == 1150

    run(exercise())


def test_a_long_list_comes_in_whole_and_in_time(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            here.as_admin()
            rows = [f"Fictional {n},98222{n:05d},{n + 1}.25,B-{n}" for n in range(2100)]
            data = ("Name,Mobile,Pending,Bill No\n" + "\n".join(rows)).encode()
            began = clock.monotonic()
            seen = await check(here, data)
            looked = clock.monotonic() - began
            assert seen["truncated"] is True and len(seen["rows"]) == 2000
            took = await take(here, data, seen["digest"])
            assert took.status_code == 201, took.text
            put = clock.monotonic() - began - looked
            page = await ask(here, "GET", "")
            read = clock.monotonic() - began - looked - put
            print(f"2000 rows: look {looked:.1f} s, put {put:.1f} s, page {read:.1f} s")
            assert (page["people"], len(page["rows"]), page["more"]) == (2000, 500, 1500)
            assert page["total"] == 2001500
            again = await check(here, data)
            assert again["counts"] == {"same": 2000} and again["not_in_count"] == 0
            # Next month's list no longer names one of them: said, and nothing done to them.
            rest = ("Name,Mobile,Pending,Bill No\n" + "\n".join(rows[1:2000])).encode()
            fewer = await check(here, rest)
            assert [one["name"] for one in fewer["not_in"]] == ["Fictional 0"]
            back = await ask(
                here, "POST", f"/list/{took.json()['file_id']}/undo", command_id=str(uuid4())
            )
            assert back["added"] == 2000
            assert (await ask(here, "GET", ""))["total"] == 0
            assert put < 60 and read < 10

    run(exercise())


class Bad(Shop):
    """One number WhatsApp refuses, and one that breaks our own code."""

    async def send_template(self, *args: Any, **more: Any) -> str:
        if more["to"].endswith("71"):
            raise cloud.WhatsAppError("This number is not on WhatsApp.")
        if more["to"].endswith("72"):
            raise RuntimeError("odd")
        return await super().send_template(*args, **more)


def test_one_bad_reminder_stops_nobody_else_and_is_not_said_to_have_gone(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as at:
            noon = datetime.combine(day(0), time(12), tzinfo=IST)
            cfg = cloud.config()
            assert cfg is not None
            api = cast(cloud.Cloud, Bad(cfg))
            people = [await at.person(n) for n in (71, 72, 73)]
            for lead in people:
                await owe(at, lead, 900, day(0))
                await at.call(
                    "POST",
                    f"/leads/{lead}/whatsapp/opt-in",
                    commandId=str(uuid4()),
                    agreed=True,
                    how="Said yes on a call",
                )
            view = await set_up(at, ladder=True)
            assert "₹5,000" in view["sample"] and "Asha" in view["sample"]
            FakeCloud.sent.clear()
            assert await remind.ladder_pass(at.setup.sessions, cfg, api, now=noon) == 1
            assert [one["to"][-2:] for one in FakeCloud.sent] == ["73"]
            again = await remind.ladder_pass(
                at.setup.sessions, cfg, api, now=noon + timedelta(minutes=5)
            )
            assert again == 0
            rows = {row["lead_id"]: row for row in (await at.call("GET", "/money"))["rows"]}
            assert rows[str(people[0])]["reminded_at"] is None
            assert rows[str(people[2])]["reminded_at"] is not None
            # So a person may still write to them today.
            view = await at.call("GET", f"/money/{people[0]}/remind")
            assert view["can_send"] is True, view
            async with at.setup.sessions() as db:
                assert await db.scalar(select(func.count()).select_from(Lead)) >= 3

    run(exercise())
