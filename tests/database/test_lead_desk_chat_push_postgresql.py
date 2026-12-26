"""The seller's phone rings when a customer writes on WhatsApp, once, and opens that chat. Who
hears that the AI answers somebody, and that it set a time with them.

Disposable loopback PostgreSQL, fictional people only; no phone and no Meta.
"""

import json
from dataclasses import replace
from datetime import UTC, datetime, time, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select, update

from ac_platform.lead_desk import chat_push
from ac_platform.lead_desk.ai_replies import booking, closing
from ac_platform.lead_desk.chats.models import LeadChatRead
from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.models import (
    Lead,
    LeadAiReply,
    LeadDeskSettings,
    LeadDevice,
    LeadEvent,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.whatsapp import cloud
from ac_platform.lead_desk.whatsapp import inbox as whatsapp
from ac_platform.tenancy.models import Membership
from tests.database.test_ai_replies_trust_postgresql import NUMBER, World
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_lead_desk_ai_replies_postgresql import CALLER
from tests.database.test_lead_desk_chat_send_postgresql import BASE, OTHER, Desk, scene
from tests.database.test_lead_desk_chat_turn_edges_postgresql import (
    NIGHT,
    many_chats,
    old_leads,
    settings,
)
from tests.database.test_lead_desk_chat_turn_postgresql import (
    back_date,
    opens,
    phone,
    play,
    rings,
    says_here,
    turn,
    words,
)
from tests.database.test_lead_desk_whatsapp_postgresql import FakeCloud
from tests.unit.lead_desk_ai_replies.businesses import HOMES


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


async def _phone(desk: Desk) -> None:
    async with desk.setup.sessions() as db, db.begin():
        db.add(
            LeadDevice(
                id=uuid4(),
                tenant_id=desk.tenant,
                person_id=desk.person,
                platform="android",
                token=str(uuid4()),
                token_sha256="a" * 64,
                created_at=desk.now,
                last_seen_at=desk.now,
            )
        )


async def _rings(desk: Desk, minutes: float = 0) -> list[chat_push.ChatAlert]:
    async with desk.setup.sessions() as db, db.begin():
        return await chat_push.collect(db, desk.now + timedelta(minutes=minutes))


def test_a_customers_message_rings_once_and_opens_the_chat(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        number = await desk.number("20001")
        lead = await desk.lead()
        await desk.message(lead, number, 0.5, body="Can I come on Saturday?")
        assert await _rings(desk) == []  # nobody here has a phone
        await _phone(desk)

        [alert] = await _rings(desk)
        assert (alert.person_id, alert.lead_id) == (desk.person, lead)
        assert alert.data()["kind"] == "chat"
        assert "Asha" not in json.dumps(alert.data())
        words = (await desk.client.get(f"{BASE}/leads/{lead}/alert")).json()
        assert words["title"] == "Asha Fictional"
        assert words["body"] == "“Can I come on Saturday?” · agree on a time"
        assert words["url"] == f"/leads#lead={lead}&chat=whatsapp"

        # The same message never rings again; the next line waits out its minute.
        assert await _rings(desk, 2) == []
        await desk.message(lead, number, 0.1, body="Around eleven")
        assert await _rings(desk, 0.2) == []
        assert len(await _rings(desk, 1.5)) == 1

    scene(postgres_harness, tmp_path, monkeypatch, play)


def test_no_ring_for_what_nobody_has_to_answer(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        number = await desk.number("20001")
        await _phone(desk)
        # Answered by a person, a reaction, one read already, and a lead in the Bin.
        answered = await desk.lead()
        await desk.message(answered, number, 3)
        await desk.message(answered, number, 2, direction="out", status="sent")
        faces = await desk.lead("Ravi Fictional", OTHER)
        await desk.message(faces, number, 2, wa=OTHER, kind="reaction", body="👍")
        read = await desk.lead("Meera Fictional", "919000000003")
        await desk.message(read, number, 2, wa="919000000003")
        binned = await desk.lead("Karan Fictional", "919000000004", binned_at=desk.now)
        await desk.message(binned, number, 2, wa="919000000004")
        async with desk.setup.sessions() as db, db.begin():
            db.add(
                LeadChatRead(
                    id=uuid4(),
                    tenant_id=desk.tenant,
                    person_id=desk.person,
                    channel="whatsapp",
                    account_id=number,
                    lead_id=read,
                    read_to=desk.now,
                    created_at=desk.now,
                )
            )
        assert await _rings(desk) == []
        # Older than ten minutes: a late pass tells nobody.
        old = await desk.lead("Old Fictional", "919000000005")
        await desk.message(old, number, 11, wa="919000000005")
        assert await _rings(desk) == []
        # An automatic after-hours reply is no answer.
        late = await desk.lead("Late Fictional", "919000000006")
        await desk.message(late, number, 2, wa="919000000006")
        await desk.message(
            late, number, 1, wa="919000000006", direction="out", status="sent", auto="out_of_hours"
        )
        assert [one.lead_id for one in await _rings(desk)] == [late]

    scene(postgres_harness, tmp_path, monkeypatch, play)


# ----- the AI answers somebody -----------------------------------------------------------------


@pytest.fixture
def ai(postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Any:
    """Leads of some days ago, two phones, and the AI answering: ``ai(story)``."""

    def go(story: Any) -> None:
        async def whole(world: World) -> None:
            await back_date(world, timedelta(hours=6))
            await old_leads(world)
            await phone(world, world.ids.seller, world.ids.me)
            await story(world)

        play(postgres_harness, tmp_path, monkeypatch, whole)

    return go


async def answered(world: World, said: str = "Is parking covered?", on: str = "whatsapp") -> None:
    before = len(await world.rows())
    await world.writes(on, said)
    assert (await world.tick())["sent"] == 1
    assert len(await world.rows()) == before + 1


async def lines(world: World, person: UUID, role: str = "member") -> list[chat_push.InApp]:
    async with world.setup.sessions() as db:
        config = await db.scalar(select(LeadDeskSettings.config)) or {}
        return await chat_push.in_app(world.desk(db, person, role), config, world.now)


def test_the_seller_hears_once_that_the_ai_answers_somebody(ai: Any) -> None:
    async def story(world: World) -> None:
        seller = world.ids.seller
        await answered(world)
        assert (await turn(world)).state == "quiet"
        assert await rings(world) == []  # a moment first: does the answer stand?
        world.later(seconds=30)
        async with world.setup.sessions() as db, db.begin():
            [alert] = await chat_push.collect(db, world.now)
        assert (alert.person_id, alert.lead_id, alert.did) == (seller, world.ids.asha, "start")
        # The push says neither who it is nor what they wrote.
        sent = json.dumps(alert.data())
        assert "Asha" not in sent and "parking" not in sent
        told = await words(world, seller)
        assert told.title == "Asha Fictional"
        assert told.body == "“Is parking covered?” · AI is answering"
        assert told.url == f"/leads#lead={world.ids.asha}&chat=whatsapp"
        # Not again after five minutes, no manager later, and nothing for what follows.
        for minutes in (1, 5, 10, 15):
            assert await rings(world, minutes=minutes) == []
        for said in ("Is there a lift?", "And a garden?"):
            await answered(world, said)
            assert await rings(world, minutes=1) == []
        # After a day of silence it is a new conversation.
        world.later(hours=26)
        await answered(world, "Hello again, is it still free?")
        assert await rings(world, seconds=30) == [seller]

    ai(story)


@pytest.mark.parametrize("has_left", [False, True])
def test_a_lead_nobody_has_is_told_to_who_manages(ai: Any, has_left: bool) -> None:
    async def story(world: World) -> None:
        async with world.setup.sessions() as db, db.begin():
            if has_left:
                await db.execute(
                    update(Membership)
                    .where(Membership.person_id == world.ids.seller)
                    .values(status="inactive", ended_at=world.now)
                )
            else:
                await db.execute(update(Lead).values(owner_person_id=None, assigned_at=None))
        await answered(world)
        assert await rings(world, seconds=30) == [world.ids.me]
        assert (await words(world, world.ids.me, "admin")).body.endswith("AI is answering")
        assert await rings(world, minutes=6) == []

    ai(story)


def test_what_needs_a_person_is_told_and_not_that_the_ai_answers(ai: Any) -> None:
    async def story(world: World) -> None:
        seller = world.ids.seller
        await answered(world)
        # Their next line is for a person, before anybody was told of the first.
        await world.writes("whatsapp", "I want my money back, this is a fraud")
        assert await rings(world) == [seller]
        told = await words(world, seller)
        assert "money back" in told.body and "AI is answering" not in told.body
        await world.phone_writes("I am sorry. Let me look into it.")
        assert await rings(world, minutes=1) == []

    ai(story)


def test_a_chat_that_needs_them_rings_after_the_ais_too(ai: Any) -> None:
    async def story(world: World) -> None:
        seller = world.ids.seller
        await answered(world)
        assert await rings(world, seconds=30) == [seller]
        await world.writes("whatsapp", "I want my money back, this is a fraud")
        # At least a minute between two rings for one chat, then twice as every question.
        assert await rings(world, seconds=10) == []
        assert await rings(world, minutes=1) == [seller]
        assert "money back" in (await words(world, seller)).body
        assert await rings(world, minutes=5) == [seller]
        assert await rings(world, minutes=9) == [world.ids.me]

    ai(story)


def test_nobody_hears_of_the_chat_on_their_screen_or_one_they_opened(ai: Any) -> None:
    async def story(world: World) -> None:
        place = {"lead_id": world.ids.asha, "channel": "whatsapp"}
        await says_here(world, **place)
        await answered(world)
        await says_here(world, **place)
        assert await rings(world, seconds=30) == []
        # They leave it: they know.
        await says_here(world, front=False)
        assert await rings(world, minutes=1) == []
        assert await lines(world, world.ids.seller) == []
        # On another day they open it before the alert goes.
        world.later(hours=26)
        await answered(world, "Is there a gym?")
        await opens(world)
        assert await rings(world, minutes=1) == []

    ai(story)


def test_it_waits_for_the_end_of_a_call(ai: Any) -> None:
    async def story(world: World) -> None:
        await says_here(world, front=False, call=True)
        await answered(world)
        assert await rings(world, minutes=3) == []
        await says_here(world, front=False, call=False)
        assert await rings(world) == [world.ids.seller]

    ai(story)


def test_in_the_app_a_line_says_it_and_the_phone_only_when_nobody_looked(ai: Any) -> None:
    async def story(world: World) -> None:
        seller = world.ids.seller
        await says_here(world)
        await answered(world)
        await says_here(world)
        assert await rings(world, seconds=30) == []
        [line] = await lines(world, seller)
        assert (line.name, line.said, line.note) == (
            "Asha Fictional",
            "Is parking covered?",
            "AI is answering",
        )
        assert not line.can_ai and not line.ready and line.answer is None
        # The screen stood open and nobody came: their phone says it, once.
        world.later(minutes=4, seconds=50)
        await says_here(world)
        assert await rings(world, seconds=15) == [seller]
        assert [one.mark for one in await lines(world, seller)] == [line.mark]
        await opens(world)
        assert await lines(world, seller) == []
        assert await rings(world, minutes=6) == []

    ai(story)


def test_the_night_is_told_in_the_morning_as_one(ai: Any) -> None:
    async def story(world: World) -> None:
        local = (world.now - timedelta(days=2)).astimezone(IST)
        world.now = local.replace(hour=22, minute=0)
        await old_leads(world)
        await settings(world, work_hours=NIGHT)
        await answered(world)
        await answered(world, "Is there a lift?", "messenger")
        assert await rings(world, minutes=1) == []
        assert await rings(world, hours=11) == []
        assert await rings(world, hours=1) == [world.ids.seller]
        assert await rings(world, minutes=1) == []

    ai(story)


def test_what_is_urgent_is_told_at_night_too(ai: Any) -> None:
    async def story(world: World) -> None:
        local = (world.now - timedelta(days=2)).astimezone(IST)
        world.now = local.replace(hour=22, minute=0)
        await old_leads(world)
        await settings(world, work_hours=NIGHT)
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(Lead).values(next_action_at=world.now + timedelta(hours=1)))
        await answered(world)
        assert await rings(world, minutes=1) == [world.ids.seller]

    ai(story)


def test_a_new_lead_is_told_only_as_a_new_lead(ai: Any) -> None:
    async def story(world: World) -> None:
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(Lead).values(created_at=world.now))
        await answered(world)
        assert await rings(world, seconds=30) == []
        await answered(world, "Is there a lift?")
        assert await rings(world, minutes=3) == []

    ai(story)


def test_a_late_look_tells_nobody_what_the_ai_did_long_ago(ai: Any) -> None:
    async def story(world: World) -> None:
        await answered(world)
        # Nothing looked for eleven minutes; and the chat goes on.
        assert await rings(world, minutes=11) == []
        await answered(world, "Is there a lift?")
        assert await rings(world, seconds=30) == []

    ai(story)


@pytest.mark.parametrize(
    ("choice", "start", "needs"),
    [
        ({"ai_chats": False}, False, True),
        ({"chats": False}, False, False),
        ({"chats": False, "ai_chats": True}, True, False),
    ],
)
def test_each_person_chooses_for_themselves(
    ai: Any, choice: dict[str, bool], start: bool, needs: bool
) -> None:
    async def story(world: World) -> None:
        await settings(world, notify={str(world.ids.seller): choice})
        await answered(world)
        assert (await rings(world, seconds=30) == [world.ids.seller]) is start
        world.later(minutes=2)
        await world.writes("whatsapp", "I want my money back, this is a fraud")
        assert (await rings(world) == [world.ids.seller]) is needs

    ai(story)


def test_where_the_ai_only_suggests_nothing_changes(ai: Any) -> None:
    async def story(world: World) -> None:
        await world.configure(replace(HOMES, mode="suggest"))
        await world.writes("whatsapp", "Is parking covered?")
        world.later(seconds=30)
        await world.tick()
        assert FakeCloud.sent == []
        assert await rings(world) == [world.ids.seller]
        assert "AI is answering" not in (await words(world, world.ids.seller)).body

    ai(story)


async def _tap_send(self: Any, *_: Any, **more: Any) -> str:
    FakeCloud.sent.append({"what": "interactive", **more})
    return f"wamid.TAP{len(FakeCloud.sent)}"


def test_a_time_the_ai_set_is_told_once_more(ai: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    async def story(world: World) -> None:
        monkeypatch.setattr(FakeCloud, "send_interactive", _tap_send, raising=False)
        seller = world.ids.seller
        await world.configure(replace(HOMES, reach="leads"))
        await settings(
            world,
            company_profile={
                "answers": {"sells": {"state": "typed", "value": {"trade": "property"}}}
            },
        )
        day = (datetime.now(IST) + timedelta(days=1)).date()
        world.now = datetime.combine(day, time(11), tzinfo=IST).astimezone(UTC)
        world.model.answer = {
            "handoff": False,
            "reason": "ok",
            "reply": "Yes, every day.",
            "step": "offer",
        }
        await answered(world, "Is the 2 BHK ready to move in?")
        assert await rings(world, seconds=30) == [seller]
        async with world.setup.sessions() as db:
            offered = await _offered(db)
        world.later(minutes=2)
        world.count += 1
        tap = cloud.Inbound(
            NUMBER,
            CALLER,
            f"wamid.IN{world.count}",
            "interactive",
            closing.button(offered, "en"),
            {cloud.CHOICE: closing.time_id(offered)},
            world.now,
            None,
        )
        async with world.setup.sessions() as db, db.begin():
            await whatsapp.receive(db, cloud.Delivery(inbound=[tap]), now=world.now)
        assert (await world.tick())["sent"] == 1
        world.later(seconds=30)
        async with world.setup.sessions() as db, db.begin():
            [alert] = await chat_push.collect(db, world.now)
        assert (alert.person_id, alert.did) == (seller, "set")
        told = await words(world, seller)
        assert told.title == "Asha Fictional"
        assert told.body.endswith(f"AI set a visit on {closing.spoken(offered, 'en')}")
        for minutes in (1, 5, 10, 15):
            assert await rings(world, minutes=minutes) == []

    ai(story)


async def _offered(db: Any) -> datetime:
    data = await db.scalar(
        select(LeadEvent.data).where(LeadEvent.data[booking.STEP].as_string() == booking.OFFERED)
    )
    return datetime.fromisoformat(data["times"][0])


# ----- never too often, and never silent --------------------------------------------------------


async def ai_answers_many(world: World, count: int, *, first: int = 0) -> None:
    """This many leads of the seller write in one moment, and the AI answers each of them."""
    leads = await many_chats(world, count, first=first)
    async with world.setup.sessions() as db, db.begin():
        theirs = await db.scalars(
            select(LeadWhatsAppMessage).where(LeadWhatsAppMessage.lead_id.in_(leads))
        )
        for message in theirs.all():
            answer = LeadWhatsAppMessage(
                id=uuid4(),
                tenant_id=message.tenant_id,
                number_id=message.number_id,
                lead_id=message.lead_id,
                wa_id=message.wa_id,
                direction="out",
                kind="text",
                body="Yes, it is.",
                status="sent",
                auto="ai_reply",
                created_at=world.now + timedelta(seconds=1),
            )
            db.add(answer)
            db.add(
                LeadAiReply(
                    id=uuid4(),
                    tenant_id=message.tenant_id,
                    lead_id=message.lead_id,
                    channel="whatsapp",
                    message_id=message.id,
                    mode="auto",
                    outcome="sent",
                    sent_message_id=answer.id,
                    created_at=world.now,
                    settled_at=world.now + timedelta(seconds=1),
                )
            )


def test_ten_buyers_in_a_minute_and_a_busy_hour_are_few_rings(ai: Any) -> None:
    async def story(world: World) -> None:
        for place in range(10):
            await ai_answers_many(world, 1, first=place)
            world.later(seconds=6)
        heard = 0
        for _ in range(60):
            heard += len(await rings(world, seconds=15))
        assert 1 <= heard <= 4
        async with world.setup.sessions() as db:
            config = await db.scalar(select(LeadDeskSettings.config)) or {}
        everyone = chat_push.told(config, "ai").values()
        assert len(everyone) == 10
        assert all(str(world.ids.seller) in entry["heard"] for entry in everyone)

        # An hour in which somebody new writes every 45 seconds: a round to many people.
        world.later(minutes=30)
        heard = 0
        for place in range(100, 180):
            await ai_answers_many(world, 1, first=place)
            for _ in range(3):
                heard += len(await rings(world, seconds=15))
        assert 3 <= heard <= 9

    ai(story)


def test_a_long_talk_is_told_once(ai: Any) -> None:
    async def story(world: World) -> None:
        heard = []
        for said in ("Is parking covered?", "Is there a lift?", "And a garden?", "And a gym?"):
            await answered(world, said)
            for _ in range(3):
                heard += await rings(world, minutes=20)
        await answered(world, "Is there a pool?")
        heard += await rings(world, seconds=30)
        assert heard == []  # the first look came after twenty minutes: old news by then
        world.later(hours=25)
        for said in ("Is parking covered?", "Is there a lift?", "And a garden?", "And a gym?"):
            await answered(world, said)
            heard += await rings(world, seconds=30)
            for _ in range(3):
                heard += await rings(world, minutes=20)
        assert heard == [world.ids.seller]

    ai(story)


def test_what_was_told_before_a_day_off_does_not_hush_the_next_talk(ai: Any) -> None:
    async def story(world: World) -> None:
        local = (world.now - timedelta(days=4)).astimezone(IST)
        world.now = local.replace(hour=18, minute=50)
        await old_leads(world)
        off = (world.now + timedelta(days=1)).weekday()
        days = [day for day in range(7) if day != off]
        await settings(world, work_hours={**NIGHT, "days": days})
        await answered(world)
        assert await rings(world, seconds=30) == [world.ids.seller]
        assert await rings(world, minutes=12) == []  # the week is over
        # They write again on the day off, a day later: another talk, told when work starts.
        world.later(hours=25)
        await answered(world, "Hello again, is it still free?")
        assert await rings(world, minutes=1) == []
        assert await rings(world, hours=14) == [world.ids.seller]
        assert "still free" in (await words(world, world.ids.seller)).body

    ai(story)


def test_a_visit_later_that_day_wakes_nobody_for_what_the_ai_does(ai: Any) -> None:
    async def story(world: World) -> None:
        local = (world.now - timedelta(days=3)).astimezone(IST)
        world.now = local.replace(hour=22, minute=0)
        await old_leads(world)
        await settings(world, work_hours=NIGHT)
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(Lead).values(next_action_at=world.now + timedelta(hours=19)))
        await answered(world)
        assert await rings(world, minutes=1) == []
        assert await rings(world, hours=8, minutes=10) == []  # ten past six
        assert await rings(world, hours=3, minutes=55) == [world.ids.seller]

    ai(story)


@pytest.mark.parametrize("answers", [True, False])
def test_who_wants_quiet_nights_hears_the_urgent_ones_in_the_morning(
    ai: Any, answers: bool
) -> None:
    async def story(world: World) -> None:
        local = (world.now - timedelta(days=3)).astimezone(IST)
        world.now = local.replace(hour=22, minute=0)
        await old_leads(world)
        quiet = {str(world.ids.seller): {"quiet": True}}
        await settings(world, work_hours=NIGHT, notify=quiet)
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(Lead).values(next_action_at=world.now + timedelta(hours=1)))
        if answers:
            await answered(world)
        else:
            await world.writes("whatsapp", "Urgent, I want my money back, this is a fraud")
        for wait in (1, 5, 50, 90, 30):
            assert world.ids.seller not in await rings(world, minutes=wait)
        assert world.ids.seller in await rings(world, hours=9, minutes=30)

    ai(story)


def test_who_just_got_the_lead_hears_of_it_as_a_new_lead_only(ai: Any) -> None:
    async def story(world: World) -> None:
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(Lead).values(owner_person_id=None, assigned_at=None))
        await answered(world)
        assert await rings(world, seconds=30) == [world.ids.me]
        world.later(minutes=2)
        async with world.setup.sessions() as db, db.begin():
            await db.execute(
                update(Lead).values(
                    owner_person_id=world.ids.seller,
                    assigned_at=world.now,
                    alerted_assigned_at=world.now,
                )
            )
        for _ in range(4):
            assert await rings(world, minutes=1) == []

    ai(story)


def test_two_who_manage_are_told_each_for_themselves(ai: Any) -> None:
    async def story(world: World) -> None:
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(Lead).values(owner_person_id=None, assigned_at=None))
            await db.execute(
                update(Membership)
                .where(Membership.person_id == world.ids.seller)
                .values(role="admin")
            )
        both = {world.ids.me, world.ids.seller}
        await answered(world)
        assert set(await rings(world, seconds=30)) == both
        assert await rings(world, minutes=6) == []
        world.later(hours=26)
        await answered(world, "Is it still free?")
        await opens(world, world.ids.me)
        await says_here(world, front=False, call=True)
        assert await rings(world, seconds=30) == []
        await says_here(world, front=False, call=False)
        assert await rings(world, minutes=2) == [world.ids.seller]

    ai(story)


def test_a_look_that_broke_off_tells_it_at_the_next_one(ai: Any) -> None:
    async def story(world: World) -> None:
        await answered(world)
        world.later(seconds=30)
        async with world.setup.sessions() as db:
            assert len(await chat_push.collect(db, world.now)) == 1
            await db.rollback()
        assert await rings(world) == [world.ids.seller]
        assert await rings(world) == []

    ai(story)


def test_words_they_took_back_are_not_shown_and_another_company_sees_nothing(ai: Any) -> None:
    async def story(world: World) -> None:
        await answered(world)
        assert await rings(world) == []
        async with world.setup.sessions() as db, db.begin():
            await db.execute(
                update(LeadWhatsAppMessage)
                .where(LeadWhatsAppMessage.direction == "in")
                .values(media={"deleted": world.now.isoformat()})
            )
        assert await rings(world, seconds=30) == [world.ids.seller]
        assert (await words(world, world.ids.seller)).body == "“a message” · AI is answering"
        async with world.setup.sessions() as db:
            found = await chat_push._ai_news(db, world.ids.tenant, [world.ids.asha], world.now)
            assert found
            assert await chat_push._ai_news(db, uuid4(), [world.ids.asha], world.now) == {}

    ai(story)
