"""Money to collect on PostgreSQL: who owes, what came in, the promised day, a list put in
twice and by two people at once, and who may see what. Made-up companies and amounts."""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, select, update

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.capture import read_csv
from ac_platform.lead_desk.models import Lead, LeadTask
from ac_platform.lead_desk.money import sheet
from ac_platform.lead_desk.money.book import Book, Promise
from ac_platform.lead_desk.money.http import install_money_http
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer
from ac_platform.tenancy.models import Membership
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, World, world

MONEY = f"{BASE}/money"
LIST = (
    "Party's Name,Mobile,Bill No,Pending Amount,Due on\n"
    'Joshi Dairy,9811100031,B-1,"1,20,000.00 Dr",{late}\n'
    "Joshi Dairy,,B-2,5000,{later}\n"
    "Kiran Stores,9811100032,B-3,9000,\n"
    "No Number Shop,,B-4,700,{late}\n"
    "Nobody Amount,9811100033,B-5,soon,\n"
    "Total,,,134700,\n"
)


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def days(count: int) -> date:
    return (datetime.now(UTC) + timedelta(hours=5, minutes=30)).date() + timedelta(days=count)


def a_list(**more: Any) -> bytes:
    text = LIST.format(late=f"{days(-12):%d/%m/%Y}", later=f"{days(9):%d/%m/%Y}")
    for before, after in more.items():
        text = text.replace(before, after)
    return text.encode()


def install(here: World) -> None:
    settings = here.setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
    install_money_http(
        here.setup.app, RouteContext(settings, here.setup.require_actor, here.setup.sessions)
    )


async def ask(here: World, method: str, path: str, status: int = 200, **body: Any) -> Any:
    answer = await here.client.request(method, f"{MONEY}{path}", json=body or None, headers=WRITE)
    assert answer.status_code == status, answer.text
    return answer.json()


async def owes(here: World, status: int = 201, **more: Any) -> Any:
    return await ask(here, "POST", "", status, command_id=str(uuid4()), **more)


async def check(here: World, data: bytes, **more: Any) -> Any:
    answer = await here.client.post(
        f"{MONEY}/list/check", params={"file": "due.csv", **more}, content=data, headers=WRITE
    )
    assert answer.status_code == 200, answer.text
    return answer.json()


async def take(here: World, data: bytes, digest: str, command: UUID | None = None) -> Any:
    return await here.client.post(
        f"{MONEY}/list",
        params={"file": "due.csv", "command_id": str(command or uuid4()), "digest": digest},
        content=data,
        headers=WRITE,
    )


def test_money_put_in_paid_in_parts_undone_and_promised(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            lead = await here.add("Fictional Asha", "+919811100021")
            before = (await here.detail(lead))["lead"]
            first = await owes(
                here, lead_id=lead, amount=80000, due=days(-12).isoformat(), what="Kitchen"
            )
            assert first["person"]["days_late"] == 12 and first["person"]["left"] == 80000
            await owes(here, lead_id=lead, amount=20000, due=days(5).isoformat())

            # A part comes in: on the oldest first; more than is left is refused.
            command = str(uuid4())
            part = await ask(
                here, "POST", f"/{lead}/paid", command_id=command, amount=90000, how="cash"
            )
            assert [due["left"] for due in part["dues"]] == [10000, 0]
            again = await ask(
                here, "POST", f"/{lead}/paid", command_id=command, amount=90000, how="cash"
            )
            assert again == part
            too_much = await ask(
                here, "POST", f"/{lead}/paid", 422, command_id=str(uuid4()), amount=10001
            )
            assert too_much["detail"] == "₹10,000 is left. Type that or less."

            # The promised day is a task of whoever has the customer; a new day moves it.
            for ahead in (3, 6):
                promised = await ask(
                    here,
                    "POST",
                    f"/{lead}/promise",
                    command_id=str(uuid4()),
                    day=days(ahead).isoformat(),
                )
                assert promised["person"]["promised"] == days(ahead).isoformat()
            async with here.setup.sessions() as db:
                [task] = (
                    await db.scalars(select(LeadTask).where(LeadTask.lead_id == UUID(lead)))
                ).all()
            assert (task.status, task.kind) == ("open", "other")
            assert task.title == "₹10,000 promised by Fictional Asha"
            assert task.starts_at.date() == days(6) and task.owner_person_id is not None

            # All paid: off the page, the task goes, and what came in stands with who and when.
            done = await ask(here, "POST", f"/{lead}/paid", command_id=str(uuid4()), how="upi")
            assert done["person"]["left"] == 0 and done["person"]["promised"] is None
            page = await ask(here, "GET", "")
            assert (page["total"], page["rows"], page["came_in"]) == (0, [], 100000)
            assert [(one["amount"], one["how"]) for one in page["came"]] == [
                (10000, "upi"),
                (90000, "cash"),
            ]
            assert all(one["by"] for one in page["came"])
            async with here.setup.sessions() as db:
                gone = await db.get(LeadTask, task.id)
                assert gone is not None and gone.status == "cancelled"

            # One tap was wrong: taken back, it stays in the list, struck out.
            back = await ask(
                here,
                "POST",
                f"/{lead}/paid/{done['pays'][0]['pay_id']}/undo",
                command_id=str(uuid4()),
            )
            assert back["person"]["left"] == 10000 and back["pays"][0]["undone_by"]
            assert (await ask(here, "GET", ""))["came_in"] == 90000

            # A wrong entry comes off and goes back; not while money is on it.
            [open_, paid] = back["dues"]
            held = await ask(
                here, "POST", f"/{lead}/dues/{paid['due_id']}/off", 409, command_id=str(uuid4())
            )
            assert "payment back first" in held["detail"]
            changed = await ask(
                here,
                "PUT",
                f"/{lead}/dues/{open_['due_id']}",
                command_id=str(uuid4()),
                amount=25000,
                due=days(1).isoformat(),
            )
            assert changed["dues"][0]["left"] == 15000

            # The lead itself is as it was, and its history says each step.
            after = await here.detail(lead)
            assert after["lead"]["stage"] == before["stage"]
            assert after["lead"]["next_action_at"] == before["next_action_at"]
            assert not any("oney" in one["label"] for one in after["source_fields"])
            said = [one["money"]["did"] for one in after["events"] if one.get("money")]
            assert sorted(said) == sorted(
                ["added", "added", "paid", "paid", "undone", "promised", "promised", "changed"]
            )

    run(exercise())


def test_a_seller_sees_his_own_customers_and_nobody_elses(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            mine = await here.add("Fictional Mine", "+919811100022")
            theirs = await here.add("Fictional Theirs", "+919811100023")
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(theirs))
                    .values(owner_person_id=here.setup.state.person_id)
                )
            here.as_admin()
            for lead in (mine, theirs):
                await owes(here, lead_id=lead, amount=1000)
            assert (await ask(here, "GET", ""))["people"] == 2

            here.as_seller()
            page = await ask(here, "GET", "")
            assert [one["name"] for one in page["rows"]] == ["Fictional Mine"]
            assert page["total"] == 1000 and page["can_manage"] is False
            body = {"command_id": str(uuid4())}
            await ask(here, "GET", f"/{theirs}", 404)
            for path in ("paid", "promise"):
                await ask(here, "POST", f"/{theirs}/{path}", 404, **body)
            await owes(here, 404, lead_id=theirs, amount=5)
            # Their number typed in by hand is refused, and nothing is left behind.
            taken = await owes(here, 409, name="X", phone="9811100023", amount=5)
            assert "teammate" in taken["detail"]
            # A customer of his own, who is no lead: his, and in none of his lead lists.
            leads = (await here.client.get(f"{BASE}/leads")).json()
            made = await owes(here, name="Fictional New", phone="9811100024", amount=700)
            assert made["person"]["can_change"] is True
            assert (await ask(here, "GET", ""))["people"] == 2
            now = (await here.client.get(f"{BASE}/leads")).json()
            assert [one["lead_id"] for one in now["leads"]] == [
                one["lead_id"] for one in leads["leads"]
            ]
            # Lists and settings are a manager's; the address an owner's or an admin's.
            refused = await here.client.post(
                f"{MONEY}/list/check", params={"file": "a.csv"}, content=a_list(), headers=WRITE
            )
            assert refused.status_code == 403
            view = await ask(here, "GET", "/settings")
            assert view["can_manage"] is False and view["can_set_upi"] is False
            await ask(
                here,
                "PUT",
                "/settings",
                403,
                expected_revision=view["revision"],
                upi="fictional@okbank",
                payee="Me",
            )

            # Another company sees nothing of it, whoever asks there.
            async with here.setup.sessions() as db:
                other = Viewer(person_id=uuid4(), tenant_id=uuid4(), role="owner", name="Other")
                book = Book(LeadDesk(db, other))
                assert (await book.page()).rows == ()
                with pytest.raises(DeskError) as no:
                    await book.person(UUID(mine))
                assert no.value.status == 404

            # A Viewer reads the team's and changes nothing.
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Membership)
                    .where(Membership.person_id == here.seller.person_id)
                    .values(role="viewer")
                )
            page = await ask(here, "GET", "")
            assert page["people"] == 3 and page["can_add"] is False
            assert not any(one["can_change"] for one in page["rows"])
            await ask(here, "POST", f"/{theirs}/paid", 403, command_id=str(uuid4()))

    run(exercise())


def test_two_people_at_the_same_moment_take_one_payment(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            lead = await here.add("Fictional Asha", "+919811100025")
            await owes(here, lead_id=lead, amount=5000)

            async def pay(command: str) -> int:
                answer = await here.client.post(
                    f"{MONEY}/{lead}/paid", json={"command_id": command}, headers=WRITE
                )
                return answer.status_code

            # The same tap twice is one; two people's taps are one payment and one refusal.
            same = str(uuid4())
            assert await asyncio.gather(pay(same), pay(same)) == [200, 200]
            assert (await ask(here, "GET", ""))["came_in"] == 5000
            await owes(here, lead_id=lead, amount=3000)
            both = await asyncio.gather(pay(str(uuid4())), pay(str(uuid4())))
            assert sorted(both) == [200, 409]
            assert (await ask(here, "GET", ""))["came_in"] == 8000

    run(exercise())


def test_a_list_is_shown_first_goes_in_once_and_can_be_taken_back(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            known = await here.add("Kiran Stores", "+919811100032")
            here.as_admin()
            count = await here.leads()
            data = a_list()
            seen = await check(here, data)
            assert seen["columns"] == {
                "name": "Party's Name",
                "phone": "Mobile",
                "amount": "Pending Amount",
                "due": "Due on",
                "ref": "Bill No",
            }
            assert [row["fate"] for row in seen["rows"]] == [
                *["new"] * 4,
                "fault",
                "total",
            ]
            assert seen["rows"][4]["note"] == "Amount not read: soon"
            assert (seen["people"], seen["adds"]) == (3, 134700)
            assert await here.leads() == count  # looked at, nothing saved

            changed = await take(here, data, "0" * 64)
            assert changed.status_code == 409

            # Two managers with the same file at the same moment, and one tapping twice.
            command = uuid4()
            answers = await asyncio.gather(
                take(here, data, seen["digest"], command),
                take(here, data, seen["digest"], command),
                take(here, data, seen["digest"]),
            )
            assert [one.status_code for one in answers] == [201] * 3, [o.text for o in answers]
            page = await ask(here, "GET", "")
            assert (page["total"], page["people"], page["late"]) == (134700, 3, 2)
            assert page["rows"][0]["name"] == "Joshi Dairy" and page["rows"][0]["left"] == 125000
            assert page["last_list"]["rows"] == 4
            assert known in {row["lead_id"] for row in page["rows"]}
            # The two new customers are kept aside: in no list of leads.
            assert await here.leads() == count + 2
            leads = (await here.client.get(f"{BASE}/leads")).json()["leads"]
            assert "Joshi Dairy" not in {one["name"] for one in leads}

            # The same list again changes nothing; another amount is shown before it does.
            again = await check(here, data)
            assert [row["fate"] for row in again["rows"][:4]] == ["same"] * 4
            assert (again["adds"], again["people"]) == (0, 0)
            joshi = page["rows"][0]["lead_id"]
            await ask(here, "POST", f"/{joshi}/paid", command_id=str(uuid4()), amount=20000)
            # Nor does it after a part was paid: what came in is never put back by an old list.
            now = await check(here, data)
            assert (now["rows"][0]["fate"], now["rows"][0]["note"]) == (
                "same",
                "₹1,00,000 is left here",
            )
            newer = a_list(**{'"1,20,000.00 Dr"': "100000"})
            assert (await check(here, newer))["rows"][0]["fate"] == "same"

            # A newer list with another amount and another day changes both, said first; taken
            # back, both are as they were.
            other = a_list(
                **{'"1,20,000.00 Dr"': "90000", ",9000,\n": f",9000,{days(5):%d/%m/%Y}\n"}
            )
            seen_ = await check(here, other)
            assert [(row["fate"], row["before"]) for row in seen_["rows"][:3]] == [
                ("changed", 100000),
                ("same", None),
                ("changed", 9000),
            ]
            took = (await take(here, other, seen_["digest"])).json()
            assert (took["added"], took["changed"], took["people"]) == (0, 2, 0)
            page = await ask(here, "GET", "")
            assert (page["total"], page["last_list"]["rows"]) == (104700, 2)
            assert [row["fate"] for row in (await check(here, other))["rows"][:3]] == ["same"] * 3
            back = await ask(here, "POST", f"/list/{took['file_id']}/undo", command_id=str(uuid4()))
            assert (back["added"], back["changed"]) == (0, 2)
            page = await ask(here, "GET", "")
            assert (page["total"], page["last_list"]["rows"]) == (114700, 4)
            await ask(here, "POST", f"/{joshi}/paid", command_id=str(uuid4()))
            settled = await check(here, newer)
            assert [row["fate"] for row in settled["rows"][:2]] == ["paid", "paid"]
            assert (await ask(here, "GET", ""))["total"] == 9700

            # Taken back: what money came in for stays.
            undone = await ask(
                here,
                "POST",
                f"/list/{page['last_list']['file_id']}/undo",
                command_id=str(uuid4()),
            )
            assert undone["added"] == 2
            page = await ask(here, "GET", "")
            assert (page["total"], page["came_in"]) == (0, 125000)
            # And it can come in once more.
            fresh = await check(here, data)
            assert [row["fate"] for row in fresh["rows"][2:4]] == ["new", "new"]

    run(exercise())


def test_a_list_with_only_days_late_is_the_same_list_tomorrow(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            here.as_admin()
            data = b"Party,Mobile,Outstanding,Overdue days\nJoshi Dairy,9811100051,5000,12\n"
            seen = await check(here, data)
            assert (await take(here, data, seen["digest"])).status_code == 201
            async with here.setup.sessions() as db:
                viewer = Viewer(
                    person_id=here.setup.state.person_id,
                    tenant_id=here.tenant_id,
                    role="admin",
                    name="Admin",
                )
                desk = LeadDesk(db, viewer, now=datetime.now(UTC) + timedelta(days=3))
                table = read_csv(data, find=sheet.headings)
                plan = await Book(desk).check_list(
                    "due.csv", "0" * 64, table, sheet.understand(table)
                )
            assert [row.fate for row in plan.rows] == ["same"]

    run(exercise())


def test_a_test_leads_money_counts_nowhere(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            real = await here.add("Fictional Real", "+919811100071")
            tried = await here.add("Fictional Test", "+919811100072")
            async with here.setup.sessions() as db, db.begin():
                await db.execute(update(Lead).where(Lead.id == UUID(tried)).values(test_data=True))
            here.as_admin()
            await owes(here, lead_id=real, amount=1000, due=days(-1).isoformat())
            await owes(here, lead_id=tried, amount=999000, due=days(-3).isoformat())
            await ask(here, "POST", f"/{tried}/paid", command_id=str(uuid4()), amount=9000)
            for person in (here.as_admin, here.as_seller):
                person()
                page = await ask(here, "GET", "")
                assert [row["lead_id"] for row in page["rows"]] == [real]
                assert (page["total"], page["late_left"], page["late"]) == (1000, 1000, 1)
                assert (page["people"], page["came_in"], page["came"]) == (1, 0, [])
            # The lead itself still shows what was typed there.
            here.as_admin()
            assert (await ask(here, "GET", f"/{tried}"))["person"]["left"] == 990000

    run(exercise())


def test_a_promise_for_tonight_is_never_in_the_past(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            here.as_admin()
            made = await owes(here, name="Fictional Late", phone="9811100073", amount=900)
            lead = UUID(made["person"]["lead_id"])
            viewer = Viewer(
                person_id=here.setup.state.person_id,
                tenant_id=here.tenant_id,
                role="admin",
                name="Admin",
            )
            for hour, minute, starts in ((8, 30, (10, 30)), (13, 30, (14, 30)), (16, 0, (16, 10))):
                now = datetime.combine(days(0), time(hour, minute), tzinfo=UTC)
                async with here.setup.sessions() as db, db.begin():
                    await Book(LeadDesk(db, viewer, now=now)).promise(
                        lead, Promise(command_id=uuid4(), day=days(0))
                    )
                async with here.setup.sessions() as db:
                    task = (
                        await db.scalars(
                            select(LeadTask).where(
                                LeadTask.lead_id == lead, LeadTask.status == "open"
                            )
                        )
                    ).one()
                assert (task.starts_at.hour, task.starts_at.minute) == starts
                assert task.starts_at > now

    run(exercise())


def test_a_sold_lead_is_offered_and_where_the_money_goes_is_kept(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            lead = await here.add("Fictional Buyer", "+919811100026")
            async with here.setup.sessions() as db, db.begin():
                await db.execute(update(Lead).where(Lead.id == UUID(lead)).values(stage="won"))
            here.as_admin()
            [sold] = (await ask(here, "GET", "/sold"))["leads"]
            assert (sold["lead_id"], sold["amount"]) == (lead, None)
            await owes(here, lead_id=lead, amount=40000, source="sale")
            assert (await ask(here, "GET", "/sold"))["leads"] == []

            view = await ask(here, "GET", "/settings")
            assert (view["upi"], view["ladder"], view["whatsapp"]) == (None, False, "no_number")
            for upi in ("not an address", "a@b.example"):
                await ask(
                    here, "PUT", "/settings", 422, expected_revision=view["revision"], upi=upi
                )
            saved = await ask(
                here,
                "PUT",
                "/settings",
                expected_revision=view["revision"],
                upi="fictional@okbank",
                payee="Fictional Homes",
            )
            assert (saved["upi"], saved["payee"]) == ("fictional@okbank", "Fictional Homes")
            stale = {"expected_revision": view["revision"], "payee": "Other"}
            await ask(here, "PUT", "/settings", 409, **stale)
            # Reminders by themselves need a number to go from.
            no = await ask(
                here, "PUT", "/settings", 409, expected_revision=saved["revision"], ladder=True
            )
            assert no["detail"] == "Connect your WhatsApp number first."

            # Two leads that are one person: read as one, and two again after an unmerge.
            other = await here.add("Fictional Buyer Two", "+919811100027")
            here.as_admin()
            await owes(here, lead_id=other, amount=500)
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead).where(Lead.id == UUID(other)).values(merged_into_id=UUID(lead))
                )
            page = await ask(here, "GET", "")
            assert (page["people"], page["total"]) == (1, 40500)
            all_of_it = await ask(here, "POST", f"/{lead}/paid", command_id=str(uuid4()))
            assert all_of_it["person"]["left"] == 0 and len(all_of_it["pays"]) == 1
            assert all_of_it["pays"][0]["amount"] == 40500

    run(exercise())
