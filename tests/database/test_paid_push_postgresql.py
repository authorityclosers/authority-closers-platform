"""Somebody paid, or a lead was won (paid_push): told once, to the owners and admins and to the
seller whose lead it is, never to who did it; in the bell with its words, on the phone with ids
only. Against PostgreSQL and the made-up Razorpay. Made-up people, products and amounts."""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, delete, func, select, update

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadEvent
from ac_platform.lead_desk.owner_alerts_http import install_owner_alerts_http
from ac_platform.product_updates.models import Notification
from tests.database.conversation_harness import conversation_harness
from tests.database.test_company_payments_postgresql import got_paid, owes, purse, says_same
from tests.database.test_company_razorpay_postgresql import (
    BASE,
    WRITE,
    Razorpay,
    ask,
    connected,
    install,
    link,
)
from tests.database.test_company_razorpay_postgresql import (
    seal as seal,
)
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import ROOT, World, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def boss(here: World) -> UUID:
    return UUID(str(here.setup.state.person_id))


async def lines(here: World, person: UUID | None = None) -> list[Notification]:
    """What the bell of this person (the admin) holds about payments, oldest first."""
    async with here.setup.sessions() as db:
        found = await db.scalars(
            select(Notification)
            .where(
                Notification.person_id == (person or boss(here)),
                Notification.dedupe_key.startswith("paid:"),
            )
            .order_by(Notification.created_at)
        )
        return list(found.all())


async def titles(here: World, person: UUID | None = None) -> list[str]:
    return [line.title for line in await lines(here, person)]


async def phones(here: World) -> None:
    """A phone for the admin and one for the seller."""
    install_owner_alerts_http(
        here.setup.app,
        RouteContext(
            here.setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()}),
            here.setup.require_actor,
            here.setup.sessions,
        ),
    )
    for one, sign_in in (("a", here.as_admin), ("s", here.as_seller)):
        sign_in()
        saved = await here.client.post(
            f"{BASE}/devices",
            json={"token": f"fcm-token-{one}" + one * 40, "app_version": "1.0.24"},
            headers=WRITE,
        )
        assert saved.status_code == 200, saved.text


async def pushes(here: World, at: datetime | None = None) -> list[Any]:
    from ac_platform.lead_desk import paid_push

    async with here.setup.sessions() as db, db.begin():
        return await paid_push.collect(db, at or datetime.now(UTC))


async def choose(here: World, **changes: Any) -> None:
    now = (await here.client.get(f"{BASE}/notifications")).json()
    kept = ("new_enquiry", "follow_up_due", "missed_follow_up", "team_alerts")
    body = {name: now[name] for name in (*kept, "due_lead_minutes", "quiet")}
    saved = await here.client.put(f"{BASE}/notifications", json={**body, **changes}, headers=WRITE)
    assert saved.status_code == 200, saved.text
    assert all(saved.json()[name] == value for name, value in changes.items())


async def win(here: World, lead: str, amount: int = 4800) -> None:
    moved = await here.move(lead, "won", amount=amount)
    assert moved.status_code == 200, moved.text


async def reopen(here: World, lead: str) -> None:
    here.as_admin()
    back = await here.post(
        f"/leads/{lead}/reopen",
        lead,
        next_action_at=(datetime.now(UTC) + timedelta(days=1)).isoformat(),
    )
    assert back.status_code == 200, back.text
    here.as_seller()


def test_a_lead_won_by_hand_is_told_once(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await phones(here)
            lead = await here.add("Fictional Asha Deshpande", "+919811100201")
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead).where(Lead.id == UUID(lead)).values(interest="Blue lamp")
                )
            assert await lines(here) == []
            await win(here, lead)
            (line,) = await lines(here)
            assert line.title.endswith(" won ₹4,800")
            assert line.body == "Fictional Asha Deshpande · Blue lamp"
            assert line.href == f"/leads#lead={lead}&paid=1" and line.urgent
            # Never to who did it.
            assert await lines(here, here.seller.person_id) == []

            (alert,) = await pushes(here)
            assert alert.person_id == boss(here) and len(alert.tokens) == 1
            data = alert.data()
            assert (data["kind"], data["what"], data["lead"]) == ("nudge", "won", lead)
            said = str(data)
            assert "4,800" not in said and "Asha" not in said and "lamp" not in said
            assert await pushes(here) == []

            # The phone reads the words on the person's own session.
            here.as_admin()
            words = (await here.client.get(f"{BASE}/leads/{lead}/alert")).json()
            assert (words["title"], words["body"]) == (line.title, line.body)
            assert words["url"] == line.href
            # A phone of today asks as for a nudge.
            assert (await here.client.get(f"{BASE}/alert?kind=nudge")).json() == words
            await choose(here, hide_amounts=True)
            words = (await here.client.get(f"{BASE}/leads/{lead}/alert")).json()
            assert words["title"].endswith(" made a sale") and "4,800" not in str(words)
            here.as_seller()
            assert (await here.client.get(f"{BASE}/leads/{lead}/alert")).status_code == 404

    run(exercise())


def test_the_seller_hears_of_their_own_lead(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await phones(here)
            lead = await here.add("Fictional Bela", "+919811100202")
            here.as_admin()
            await win(here, lead, 1200)
            (line,) = await lines(here, here.seller.person_id)
            assert line.title == "You won ₹1,200" and " · marked by " in line.body
            assert await lines(here) == []
            # Somebody else's lead is not theirs to hear of.
            other = await here.add("Fictional Chitra", "+919811100203")
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead).where(Lead.id == UUID(other)).values(owner_person_id=boss(here))
                )
            here.as_admin()
            await win(here, other, 900)
            assert len(await lines(here, here.seller.person_id)) == 1

    run(exercise())


def test_a_sale_taken_back_and_marked_again_is_one(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await phones(here)
            lead = await here.add("Fictional Dev", "+919811100204")
            await win(here, lead)
            await reopen(here, lead)
            # Taken back before the pass: nothing rings.
            assert await pushes(here) == []
            await win(here, lead)
            assert len(await lines(here)) == 1
            assert await pushes(here) == []
            # The buyer comes back and buys again: that is another sale.
            await reopen(here, lead)
            async with here.setup.sessions() as db, db.begin():
                db.add(
                    LeadEvent(
                        id=uuid4(),
                        tenant_id=here.tenant_id,
                        lead_id=UUID(lead),
                        kind="repeat",
                        data={"source": "webhook"},
                        created_at=datetime.now(UTC),
                    )
                )
            await win(here, lead, 700)
            assert len(await lines(here)) == 2

    run(exercise())


def test_a_link_payment_rings_once(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            hook = await connected(here)
            assert await lines(here) == []
            lead = await here.add("Fictional Esha", "+919811100205")
            made = (await link(here, lead, 1500, words="Two lamps"))["link_id"]
            message = razorpay.pay(made)
            for _ in range(5):
                assert await hook.says(message) in ("paid", "seen")
            await ask(here, "POST", f"/leads/{lead}/links/{made}/look")
            # Paid, and Won with it: one line each, for the seller too.
            for person in (boss(here), here.seller.person_id):
                (line,) = await lines(here, person)
                assert (line.title, line.body) == ("₹1,500 received", "Fictional Esha · Two lamps")
            # Another payment of the same person is another ring.
            await hook.says(razorpay.pay((await link(here, lead, 300))["link_id"]))
            assert await titles(here) == ["₹1,500 received", "₹300 received"]
            # In another currency its own words.
            far = await here.add("Fictional Far", "+919811100206")
            abroad = razorpay.pay((await link(here, far, 2000))["link_id"], 2500, "USD")
            await hook.says(abroad)
            assert (await titles(here))[-1] == "USD 25.00 received"
            # Money back is no payment, nor is one that was back before we heard of it.
            await hook.says(razorpay.refund(message["payload"]["payment"]["entity"]["id"], 5000))
            gone = await here.add("Fictional Gone", "+919811100207")
            paid = razorpay.pay((await link(here, gone, 400))["link_id"])
            await hook.says(razorpay.refund(paid["payload"]["payment"]["entity"]["id"], 40000))
            await hook.says(paid)
            # One of days ago, heard of only now.
            late = razorpay.pay((await link(here, gone, 500))["link_id"])
            when = int((datetime.now(UTC) - timedelta(days=3)).timestamp())
            late["payload"]["payment"]["entity"]["created_at"] = when
            await hook.says(late)
            assert len(await lines(here)) == 3

    run(exercise())


def test_won_with_its_payment_is_one_ring(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            hook = await connected(here)
            lead = await here.add("Fictional Hema", "+919811100208")
            made = (await link(here, lead, 800))["link_id"]
            await win(here, lead, 800)
            assert await hook.says(razorpay.pay(made)) == "paid"
            assert len(await lines(here)) == 1
            # Who marked it Won heard nothing of that; that its money is there, they do.
            assert await titles(here, here.seller.person_id) == ["₹800 received"]
            # The other way round.
            other = await here.add("Fictional Indu", "+919811100209")
            await owes(here, other, 600)
            await got_paid(here, other, 600)
            await win(here, other, 600)
            assert (await titles(here))[1:] == ["₹600 received"]

    run(exercise())


def test_a_typed_payment_rings_for_the_others(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            hook = await connected(here)
            lead = await here.add("Fictional Jaya", "+919811100210")
            await owes(here, lead, 5000)
            await got_paid(here, lead, 1180.5)
            assert await titles(here) == ["₹1,180.50 received"]
            assert await lines(here, here.seller.person_id) == []
            # A mistake, taken back and typed again.
            pay = (await purse(here, lead))["pays"][0]["pay_id"]
            undone = await here.client.post(
                f"{BASE}/money/{lead}/paid/{pay}/undo",
                json={"command_id": str(uuid4())},
                headers=WRITE,
            )
            assert undone.status_code == 200, undone.text
            await got_paid(here, lead, 1180.5)
            assert len(await lines(here)) == 1
            # The same amount by a link: a person is asked first, then it rings or it doesn't.
            await hook.says(razorpay.pay((await link(here, lead, 1000))["link_id"]))
            assert len(await lines(here)) == 2
            await got_paid(here, lead, 1000)
            assert len(await lines(here)) == 2
            waiting = (await purse(here, lead))["person"]["same"][0]["pay_id"]
            await says_same(here, lead, waiting, False)
            again = "₹1,000 received"
            assert await titles(here) == ["₹1,180.50 received", again, again]

    run(exercise())


def test_test_money_and_test_leads_are_quiet(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            hook = await connected(here, "rzp_test_FICTIONAL0002")
            lead = await here.add("Fictional Kala", "+919811100211")
            await hook.says(razorpay.pay((await link(here, lead, 100))["link_id"]))
            made_up = await here.add("Fictional Lata", "+919811100212")
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead).where(Lead.id == UUID(made_up)).values(test_data=True)
                )
            await win(here, made_up)
            assert await lines(here) == []

    run(exercise())


def test_the_switch_and_the_quiet_hours(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await phones(here)
            here.as_admin()
            start = (await here.client.get(f"{BASE}/notifications")).json()
            assert start["payments"] is True
            assert start["hold_payments"] is False and start["hide_amounts"] is False
            await choose(here, payments=False)
            here.as_seller()
            await win(here, await here.add("Fictional Mina", "+919811100213"))
            assert await lines(here) == []

            async def hours(**work: Any) -> None:
                async with here.setup.sessions() as db, db.begin():
                    row = await db.get(LeadDeskSettings, here.tenant_id, with_for_update=True)
                    row.config = {**row.config, "work_hours": work}

            # Quiet now: one hour the day after tomorrow is the only working time.
            here.as_admin()
            await choose(here, payments=True, quiet=True)
            india = datetime.now(UTC) + timedelta(hours=5, minutes=30)
            await hours(days=[(india.weekday() + 2) % 7], start="10:00", end="11:00")
            here.as_seller()
            await win(here, await here.add("Fictional Nila", "+919811100214"))
            assert [alert.person_id for alert in await pushes(here)] == [boss(here)]

            # Held: nothing at night, then one push for all of it when work starts.
            here.as_admin()
            await choose(here, hold_payments=True)
            here.as_seller()
            await win(here, await here.add("Fictional Oja", "+919811100215"), 700)
            assert await pushes(here) == []
            read = await here.add("Fictional Read", "+919811100219")
            await win(here, read, 800)
            await win(here, await here.add("Fictional Zara", "+919811100220"), 900)
            assert await pushes(here) == []
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Notification)
                    .where(Notification.href.contains(read))
                    .values(read_at=datetime.now(UTC))
                )
            await hours(days=[0, 1, 2, 3, 4, 5, 6], start="00:00", end="23:59:59")
            (alert,) = await pushes(here)
            assert alert.person_id == boss(here) and alert.lines == 2
            assert await pushes(here) == []
            here.as_admin()
            said = (await here.client.get(f"{BASE}/alert?kind=nudge")).json()
            assert said["title"] == "2 new sales" and said["body"].count(" won ₹") == 2
            # An older page saves without the new choices: they stay.
            await choose(here, quiet=False)
            now = (await here.client.get(f"{BASE}/notifications")).json()
            assert now["hold_payments"] is True

    run(exercise())


def test_a_sale_and_a_payment_are_one_line_while_their_amounts_agree(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            hook = await connected(here)
            await phones(here)
            here.as_seller()

            async def told(lead: str) -> list[tuple[str, str]]:
                """What the bell has unread about this lead."""
                found = [line for line in await lines(here) if lead in str(line.href)]
                return [(line.title, line.body) for line in found if line.read_at is None]

            # A small payment, and a sale of far more: both are told.
            small = await here.add("Fictional Small", "+919811100221")
            await owes(here, small, 400)
            await got_paid(here, small, 400)
            await win(here, small, 60000)
            first, second = await told(small)
            assert first[0] == "₹400 received" and second[0].endswith(" won ₹60,000")

            # The first part of an order, then Won for the whole of it: one line says both.
            part = await here.add("Fictional Part", "+919811100222")
            await owes(here, part, 60000)
            await got_paid(here, part, 400)
            ((title, body),) = await told(part)
            assert (title, body) == ("₹400 received", "Fictional Part · part of ₹60,000")
            assert len(await pushes(here)) == 1
            await win(here, part, 60000)
            ((title, body),) = await told(part)
            assert title == "₹400 received"
            assert body.startswith("Fictional Part · part of ₹60,000 · won by ")
            assert await pushes(here) == []

            # The other way round, by a link.
            after = await here.add("Fictional After", "+919811100223")
            made = (await link(here, after, 60000))["link_id"]
            await win(here, after, 60000)
            await hook.says(razorpay.pay(made, 40000))
            ((title, body),) = await told(after)
            assert title == "₹400 received"
            assert body.startswith("Fictional After · part of ₹60,000 · won by ")
            # Neither was on a phone yet: one ring for each, for who marked it Won too.
            rang = await pushes(here)
            assert [alert.lines for alert in rang] == [1, 1]
            assert {alert.person_id for alert in rang} == {boss(here), here.seller.person_id}

            # An amount nobody spoke of, on a sale just told.
            other = await here.add("Fictional Other", "+919811100224")
            made = (await link(here, other, 400))["link_id"]
            await win(here, other, 60000)
            await hook.says(razorpay.pay(made))
            assert [title for title, _ in await told(other)][1:] == ["₹400 received"]

            # An admin wrote the payment down, the seller marks it Won: the admin hears that.
            mixed = await here.add("Fictional Mixed", "+919811100225")
            here.as_admin()
            await owes(here, mixed, 500)
            await got_paid(here, mixed, 500)
            here.as_seller()
            assert await told(mixed) == []
            await win(here, mixed, 500)
            assert [title.endswith(" won ₹500") for title, _ in await told(mixed)] == [True]

    run(exercise())


def desk_of(here: World, db: Any, tenant: UUID | None = None) -> Any:
    from ac_platform.lead_desk.store import LeadDesk, Viewer

    who = Viewer(boss(here), tenant or here.tenant_id, "admin", "Fictional Boss")
    return LeadDesk(db, who, now=datetime.now(UTC))


def test_a_list_from_an_app_is_nobodys_own_act(postgres_harness: Any, tmp_path: Path) -> None:
    """The company's only owner, whose key it is, hears of what the app brings."""

    async def exercise() -> None:
        from ac_platform.integrations.lead_imports import MAPPING
        from ac_platform.lead_desk.contracts import ImportCommand
        from ac_platform.lead_desk.intake import ImportDoor, Intake

        async with world(postgres_harness, tmp_path) as here:

            async def send(names: list[str], phone: int) -> None:
                rows = tuple(
                    {"name": name, "phone": f"+9198222{phone + index:05d}", "stage": "Won"}
                    for index, name in enumerate(names)
                )
                async with here.setup.sessions() as db, db.begin():
                    done = await Intake(desk_of(here, db), app_url="https://example.test").commit(
                        ImportCommand(
                            command_id=uuid4(),
                            file_name="Fictional shop",
                            mapping=MAPPING,
                            rows=rows,
                            assign="none",
                        ),
                        identity=frozenset(MAPPING.values()),
                        door=ImportDoor(label="Fictional shop"),
                    )
                    assert done.staged == len(names)

            # One buyer an app sends is no list of past sales, though it is the first.
            await send(["Fictional Uma"], 100)
            (line,) = await lines(here)
            assert (line.title, line.body) == (
                "Fictional Uma bought",
                "from a list Fictional shop sent",
            )
            # The first long list is.
            await send(["Fictional Old A", "Fictional Old B"], 200)
            assert len(await lines(here)) == 1
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.source == "csv", Lead.tenant_id == here.tenant_id)
                    .values(created_at=func.now() - timedelta(days=9))
                )
            await send(["Fictional New A", "Fictional New B"], 300)
            assert (await titles(here))[-1] == "2 new sales"

    run(exercise())


def test_many_sales_by_an_app_are_one_line(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        from ac_platform.integrations.ai_writes import AiWrites, Door

        async with world(postgres_harness, tmp_path) as here:
            await phones(here)
            ids = [
                UUID(await here.add(f"Fictional Many {index}", f"+9198111003{index:02d}"))
                for index in range(8)
            ]
            # One is Won already: it is not told again.
            await win(here, str(ids[7]), 900)
            assert len(await lines(here)) == 1
            await pushes(here)
            async with here.setup.sessions() as db, db.begin():
                row = await db.get(LeadDeskSettings, here.tenant_id, with_for_update=True)
                row.config = {**row.config, "ai_writes": {"stage": True}}
            door = Door(
                via="app",
                door_id=None,
                label="Fictional ERP",
                scopes=frozenset({"leads:stage", "leads:read"}),
                manager_key=True,
            )
            change = {"stage": {"step": "won", "reason": "Paid in the shop", "amount": 450}}

            async def send(leads: list[UUID], request: str) -> Any:
                async with here.setup.sessions() as db, db.begin():
                    app = AiWrites(desk_of(here, db), door)
                    sha = app.bulk_sha(leads, change)
                    return await app.bulk(leads, change, request_id=request, preview_sha=sha)

            for _ in range(2):  # sent once more: the same request
                done = await send(ids, "req-paid-bulk-1")
                assert done["failed"] == []
            line = (await lines(here))[-1]
            assert len(await lines(here)) == 2
            assert (line.title, line.body) == ("7 new sales", "marked by Fictional ERP")
            assert len(await lines(here, here.seller.person_id)) == 1
            rang = await pushes(here)
            assert {alert.person_id for alert in rang} == {boss(here), here.seller.person_id}
            assert len(rang) == 2
            # One alone says what it is.
            alone = UUID(await here.add("Fictional Alone", "+919811100399"))
            await send([alone], "req-paid-bulk-2")
            line = (await lines(here))[-1]
            assert (line.title, line.body) == (
                "Sale of ₹450",
                "Fictional Alone · marked by Fictional ERP",
            )

    run(exercise())


def test_what_the_phone_says_when_the_lead_is_out_of_sight(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        from ac_platform.lead_desk import paid_push

        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            hook = await connected(here)
            await phones(here)
            here.as_seller()
            lead = await here.add("Fictional Veda", "+919811100226")
            await hook.says(razorpay.pay((await link(here, lead, 300))["link_id"]))
            assert len(await pushes(here)) == 2

            async def said(path: str = f"/leads/{lead}/alert") -> Any:
                answer = await here.client.get(f"{BASE}{path}")
                assert answer.status_code == 200, answer.text
                return answer.json()

            # The seller hears of follow-ups early: the time noted is still ahead.
            soon = datetime.now(UTC) + timedelta(minutes=12)
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(lead))
                    .values(next_action_at=soon, alerted_due_at=soon)
                )
            for sign_in in (here.as_admin, here.as_seller):
                sign_in()
                assert (await said())["title"] == "₹300 received"
            # Two pushes of one pass are one, so the newest words are all of them.
            plain = ("You have a payment", "Tap to open Sales XRay.", "/leads", None)

            def told(words: Any) -> Any:
                return (words["title"], words["body"], words["url"], words["lead_id"])

            # Another company is open on the phone.
            async with here.setup.sessions() as db:
                for about in (UUID(lead), None):
                    away = await paid_push.words(desk_of(here, db, uuid4()), about)
                    assert away is not None and told(away.model_dump()) == plain
            # The lead is somebody else's now.
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead).where(Lead.id == UUID(lead)).values(owner_person_id=boss(here))
                )
            here.as_seller()
            assert told(await said()) == told(await said("/alert?kind=nudge")) == plain
            here.as_admin()
            assert (await said("/alert?kind=nudge"))["title"] == "₹300 received"

    run(exercise())


def test_two_people_at_once_are_one_sale(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            hook = await connected(here)
            await phones(here)
            here.as_seller()
            lead = await here.add("Fictional Wafa", "+919811100227")
            message = razorpay.pay((await link(here, lead, 450))["link_id"])
            revision = (await here.detail(lead))["lead"]["revision"]
            asks = []
            for sign_in in (here.as_admin, here.as_seller, here.as_seller):
                sign_in()
                body = {
                    "commandId": str(uuid4()),
                    "expectedRevision": revision,
                    "step": "won",
                    "via": "board",
                    "amount": 450,
                }
                asks.append(
                    here.client.build_request(
                        "POST", f"{BASE}/leads/{lead}/stage", json=body, headers=WRITE
                    )
                )
            answers = await asyncio.gather(
                *(here.client.send(one) for one in asks), *(hook.says(message) for _ in range(5))
            )
            codes = sorted(one.status_code for one in answers[:3])
            assert set(codes) <= {200, 409} and codes.count(200) <= 1
            # Told once to each: by the payment, by who marked it Won, or both for the one who
            # did that and so heard nothing of it.
            for person in (boss(here), here.seller.person_id):
                assert len(await lines(here, person)) == 1
            assert len(await pushes(here)) == 2

    run(exercise())


def test_a_push_server_that_is_down_stops_no_sale(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        import httpx

        from ac_platform.lead_desk import push

        class Down:
            tries = 0

            async def send(self, *_: Any) -> str:
                self.tries += 1
                return "failed"

        async with world(postgres_harness, tmp_path) as here:
            await phones(here)
            here.as_seller()
            down: Any = Down()
            await win(here, await here.add("Fictional Xena", "+919811100228"), 700)
            async with httpx.AsyncClient() as client:
                for _ in range(3):
                    await push.tick(here.setup.sessions, down, client)
            tried = down.tries
            await win(here, await here.add("Fictional Yash", "+919811100229"), 800)
            assert tried >= 1 and len(await lines(here)) == 2

    run(exercise())


def test_a_list_with_sales_is_one_line_and_the_first_is_quiet(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await phones(here)

            async def bring(names: list[str], **more: Any) -> None:
                here.as_seller()
                body = {
                    "command_id": str(uuid4()),
                    "file_name": "fictional.csv",
                    "mapping": {"name": "Name", "phone": "Phone", "stage": "Stage"},
                    "rows": [
                        {
                            "Name": name,
                            "Phone": f"9822{uuid4().int % 900000 + 100000}",
                            "Stage": "Won",
                        }
                        for name in names
                    ],
                    **more,
                }
                done = await here.client.post(f"{BASE}/imports", json=body, headers=WRITE)
                assert done.status_code in (200, 201), done.text
                assert done.json()["staged"] == len(names)

            await bring(["Fictional Old One", "Fictional Old Two"])
            assert await lines(here) == []
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.source == "csv", Lead.tenant_id == here.tenant_id)
                    .values(created_at=func.now() - timedelta(days=9))
                )
            await bring(["Fictional New One", "Fictional New Two", "Fictional New Three"])
            (line,) = await lines(here)
            assert line.title == "3 new sales" and line.href == "/leads?stage=won"
            (alert,) = await pushes(here)
            assert "lead" not in alert.data()
            here.as_admin()
            said = (await here.client.get(f"{BASE}/alert?kind=nudge")).json()
            assert (said["title"], said["url"]) == ("3 new sales", "/leads?stage=won")
            # One alone says who bought, and never an amount nobody knows.
            await bring(["Fictional Last"])
            assert (await titles(here))[-1] == "Fictional Last bought"

    run(exercise())


def test_an_app_that_marks_a_sale_tells_its_owner_too(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """An app works by itself with somebody's key: that person did nothing."""

    async def exercise() -> None:
        from ac_platform.lead_desk.contracts import StageMove
        from ac_platform.lead_desk.store import LeadDesk, Viewer

        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Pia", "+919811100216")
            revision = (await here.detail(lead))["lead"]["revision"]
            async with here.setup.sessions() as db, db.begin():
                desk = LeadDesk(
                    db,
                    Viewer(boss(here), here.tenant_id, "admin", "Fictional Boss"),
                    now=datetime.now(UTC),
                )
                await desk.move(
                    UUID(lead),
                    StageMove(
                        command_id=uuid4(),
                        expected_revision=revision,
                        step="won",
                        via="api",
                        amount=450,
                    ),
                    by_app={"label": "Fictional shop", "change": str(uuid4())},
                )
            for person in (boss(here), here.seller.person_id):
                (line,) = await lines(here, person)
                assert line.title == "Sale of ₹450"
                assert line.body == "Fictional Pia · marked by Fictional shop"

    run(exercise())


def test_the_bell_shows_it_only_in_its_company_and_while_it_stands(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        from ac_platform.lead_desk import paid_push
        from ac_platform.product_updates.reading import _shown_kind, listed

        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Rani", "+919811100217")
            await win(here, lead)
            async with here.setup.sessions() as db:
                (line,) = [
                    one
                    for one in await listed(db, boss(here), here.tenant_id)
                    if one.dedupe_key.startswith("paid:")
                ]
                assert _shown_kind(line) == "payment"
                assert line.id not in {one.id for one in await listed(db, boss(here), uuid4())}
            mark = [(line.id, line.dedupe_key, line.href)]

            async def history() -> bool:
                async with here.setup.sessions() as db:
                    found = await paid_push.stale(db, here.tenant_id, boss(here), mark)
                    return line.id in found

            assert not await history()
            await reopen(here, lead)
            assert await history()

    run(exercise())


def test_money_for_a_lead_that_is_gone_is_told(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            hook = await connected(here)
            lead = await here.add("Fictional Sara", "+919811100218")
            made = (await link(here, lead, 300))["link_id"]
            async with here.setup.sessions() as db, db.begin():
                await db.execute(delete(LeadEvent).where(LeadEvent.lead_id == UUID(lead)))
                await db.execute(delete(Lead).where(Lead.id == UUID(lead)))
            paid = razorpay.pay(made)
            for _ in range(2):
                assert await hook.says(paid) == "alone"
            (line,) = await lines(here)
            assert (line.title, line.href) == ("₹300 received", "/leads/money")

    run(exercise())
