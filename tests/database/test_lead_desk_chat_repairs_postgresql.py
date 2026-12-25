"""What an open chat hears of the AI, a plain thanks, the time we owe an answer, and what a
template counts for, on a real database.

Disposable loopback PostgreSQL, fictional people only; Meta and the model are stand-ins.
"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

import pytest
from sqlalchemy import select, update

from ac_platform.lead_desk.ai_replies import admin_settings, rules, turns, when
from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.models import (
    Lead,
    LeadEvent,
    LeadSocialMessage,
    LeadTask,
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
    LeadWhatsAppTemplate,
)
from ac_platform.lead_desk.whatsapp import budget
from tests.database.test_ai_replies_trust_postgresql import BASE, World
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_lead_desk_ai_replies_postgresql import CALLER, WRITE
from tests.database.test_lead_desk_chat_turn_edges_postgresql import seller_sends
from tests.database.test_lead_desk_chat_turn_postgresql import SUGGEST, play
from tests.database.test_lead_desk_whatsapp_postgresql import FakeCloud
from tests.unit.lead_desk_ai_replies.businesses import HOMES

Fixture = Any
UNSURE = {"reply": "", "handoff": True, "reason": "unsure"}


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


async def tick(world: World) -> None:
    """A moment after they stopped typing."""
    world.later(seconds=30)
    await world.tick()


async def look(world: World) -> dict[str, Any]:
    got = await cast(Any, world).http.get(f"{BASE}/leads/{world.ids.asha}/ai")
    assert got.status_code == 200, got.text
    return cast(dict[str, Any], got.json())


async def suggest(world: World) -> dict[str, Any]:
    got = await cast(Any, world).http.post(
        f"{BASE}/leads/{world.ids.asha}/ai-draft", json={"channel": "whatsapp"}, headers=WRITE
    )
    assert got.status_code == 200, got.text
    return cast(dict[str, Any], got.json())


async def stamp(world: World) -> str:
    async with world.setup.sessions() as db:
        lead = await db.get(Lead, world.ids.asha)
        assert lead is not None
        found = await turns.gate.turn(db, lead, "whatsapp", world.now)
        return await turns.stamp(db, found, "whatsapp")


async def follow(world: World, plan: dict[str, Any]) -> None:
    made = await cast(Any, world).http.post(
        f"{BASE}/leads/{world.ids.asha}/follow-up",
        json={
            "command_id": str(uuid4()),
            "expected_revision": plan["revision"],
            "at": plan["at"],
        },
        headers=WRITE,
    )
    assert made.status_code == 200, made.text


def test_an_open_chat_hears_that_the_ai_ended_without_a_draft(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(SUGGEST)
        world.model.answer = UNSURE
        await world.writes("whatsapp", "How long does set-up take?")
        before = await stamp(world)
        assert (await look(world))["ended"] == {}
        await tick(world)
        assert len(world.model.asked) == 1
        assert await stamp(world) != before
        shown = await look(world)
        ended = shown["ended"]["whatsapp"]
        assert (ended["status"], ended["reason"]) == ("handoff", "unsure") and ended["words"]
        assert ended["messageId"] == shown["turns"]["whatsapp"]["newestId"]
        ready = shown["readyNow"]["whatsapp"]
        assert ready["text"] == "Good question. I'll check and write to you here."
        # The first tap tells what is known; nothing is asked and nothing is paid.
        first = await suggest(world)
        assert (first["status"], first["reason"], first["earlier"]) == ("handoff", "unsure", True)
        await tick(world)
        assert len(world.model.asked) == 1
        # The second one asks once more.
        world.model.answer = None
        second = await suggest(world)
        assert (second["status"], second["earlier"]) == ("queued", False)
        await tick(world)
        assert len(world.model.asked) == 2
        assert (await look(world))["ended"] == {}
        # A newer message: what was said of the older one is over.
        world.model.answer = UNSURE
        await world.writes("whatsapp", "And who does it?")
        assert (await look(world))["ended"] == {}

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_plain_thanks_is_never_sent_to_the_ai(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(SUGGEST)
        await world.writes("whatsapp", "Ok thanks")
        await tick(world)
        assert world.model.asked == [] and await world.rows() == []
        shown = await look(world)
        assert shown["ended"] == {} and shown["readyNow"] == {}
        for _ in range(2):
            told = await suggest(world)
            assert (told["status"], told["reason"], told["earlier"]) == ("handoff", "thanks", False)
            assert told["words"] == "They only said thanks or ok. No reply is needed."
            await tick(world)
        shown = await look(world)
        assert world.model.asked == [] and shown["readyNow"] == {} and shown["ended"] == {}
        # A question with it is read as one.
        await world.writes("whatsapp", "ok, price?")
        await tick(world)
        assert (await look(world))["ended"]["whatsapp"]["reason"] == "price"
        await seller_sends(world, "sent", "We'll tell you on the call.")
        await world.writes("whatsapp", "Is parking covered?")
        await world.writes("whatsapp", "ok thanks")
        await tick(world)
        assert len(world.model.asked) == 1

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_the_ai_on_its_own_leaves_a_thanks_alone(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(HOMES)
        await world.writes("whatsapp", "धन्यवाद")
        await tick(world)
        [row] = await world.rows()
        assert (row.outcome, row.reason) == ("handoff", "thanks")
        assert world.model.asked == [] and FakeCloud.sent == [] and await world.bell() == []
        turn = (await look(world))["turns"]["whatsapp"]
        assert (turn["state"], turn["why"]) == ("quiet", "thanks")

    play(postgres_harness, tmp_path, monkeypatch, story)


async def template_goes(world: World, body: str | None) -> None:
    async with world.setup.sessions() as db, db.begin():
        number = await db.scalar(select(LeadWhatsAppNumber))
        assert number is not None
        db.add(
            LeadWhatsAppMessage(
                id=uuid4(),
                tenant_id=world.ids.tenant,
                number_id=number.id,
                lead_id=world.ids.asha,
                wa_id=CALLER,
                direction="out",
                kind="template",
                template_name="sunday_visit",
                body=body,
                status="sent",
                sent_by_person_id=world.ids.seller,
                created_at=world.now,
            )
        )


def test_ok_to_an_offer_or_a_template_still_reaches_somebody(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(SUGGEST)
        await seller_sends(world, "sent", "Kal 5 baje call karu")
        await world.writes("whatsapp", "ok")
        await tick(world)
        assert len(world.model.asked) == 1
        assert (await look(world))["readyNow"]["whatsapp"]["byAi"] is True
        # A template is no turn for the AI, but its question is a question.
        world.later(seconds=1)
        await template_goes(world, "Would you like to see the flat on Sunday?")
        await world.writes("whatsapp", "ok thanks")
        await tick(world)
        assert len(world.model.asked) == 2
        assert "see the flat on Sunday" not in str(world.model.asked)
        world.later(seconds=1)
        await template_goes(world, "Thank you for your visit.")
        await world.writes("whatsapp", "ok thanks")
        await tick(world)
        assert len(world.model.asked) == 2

    play(postgres_harness, tmp_path, monkeypatch, story)


HOLDS = "Good question. I'll check and write to you here."


async def stands_at(world: World, at: datetime | None) -> None:
    async with world.setup.sessions() as db, db.begin():
        await db.execute(update(Lead).values(next_action_at=at))


async def next_call(world: World) -> datetime | None:
    async with world.setup.sessions() as db:
        return cast(
            "datetime | None",
            await db.scalar(select(Lead.next_action_at).where(Lead.id == world.ids.asha)),
        )


async def says_us(world: World, text: str, status: str = "sent") -> None:
    world.sync()
    await seller_sends(world, status, text)


async def set_task(world: World, owed: dict[str, Any]) -> dict[str, Any]:
    made = await cast(Any, world).http.post(
        f"{BASE}/leads/{world.ids.asha}/tasks",
        json={
            "command_id": owed["task"]["commandId"],
            "kind": owed["task"]["kind"],
            "title": owed["task"]["title"],
            "starts_at": owed["at"],
        },
        headers=WRITE,
    )
    assert made.status_code == 200, made.text
    return cast(dict[str, Any], made.json())


async def tasks(world: World) -> list[LeadTask]:
    async with world.setup.sessions() as db:
        return list((await db.scalars(select(LeadTask))).all())


async def put_away(world: World, message_id: str, status: int = 200) -> dict[str, Any]:
    got = await cast(Any, world).http.post(
        f"{BASE}/leads/{world.ids.asha}/chat-answer",
        json={"channel": "whatsapp", "what": "put_away", "messageId": message_id},
        headers=WRITE,
    )
    assert got.status_code == status, got.text
    return cast(dict[str, Any], got.json())


def test_a_holding_answer_offers_a_time_to_write_back(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(SUGGEST)
        await world.writes("whatsapp", "How long does set-up take?")
        first = await look(world)
        assert (first["followUp"], first["owed"]) == ({}, {})
        world.sync()
        await seller_sends(world, "sent", HOLDS)
        early = when.write_back(turns.USUAL_HOURS, datetime.now(UTC))
        plan = (await look(world))["followUp"]["whatsapp"]
        late = when.write_back(turns.USUAL_HOURS, datetime.now(UTC))
        assert early <= datetime.fromisoformat(plan["at"]) <= late
        assert (plan["why"], plan["replaces"]) == ("promised", None) and plan["messageId"]
        assert plan["label"].startswith("Follow up ")
        # Another answer may be about something else: the promise stands.
        for text, status in (
            ("😊", "sent"),
            ("Thank you", "sent"),
            ("Set-up takes two days.", "failed"),
            ("Yes, it reads Marathi calls too.", "sent"),
        ):
            await says_us(world, text, status)
            shown = await look(world)
            assert shown["followUp"]["whatsapp"]["messageId"] == plan["messageId"]
        # Set: nothing more to offer, also after more words of ours.
        await follow(world, (await look(world))["followUp"]["whatsapp"])
        assert (await look(world))["followUp"] == {}
        await says_us(world, "We are open on Sunday.")
        shown = await look(world)
        assert (shown["followUp"], shown["owed"]) == ({}, {})
        # A new promise is a new offer. One that is reminded of in time is none.
        await stands_at(world, None)
        await says_us(world, "Main check karke batata hoon.")
        again = (await look(world))["followUp"]["whatsapp"]
        assert again["messageId"] != plan["messageId"]
        await stands_at(world, datetime.fromisoformat(again["at"]))
        shown = await look(world)
        assert (shown["followUp"], shown["owed"]) == ({}, {})
        await stands_at(world, None)
        assert (await look(world))["followUp"]
        # After a stop nobody is told to write.
        await world.writes("whatsapp", "STOP")
        shown = await look(world)
        assert (shown["followUp"], shown["owed"]) == ({}, {})

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_promise_goes_beside_a_later_follow_up_and_never_over_it(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(SUGGEST)
        await world.writes("whatsapp", "How long does set-up take?")
        call = when.write_back(turns.USUAL_HOURS, datetime.now(UTC)) + timedelta(days=9)
        await stands_at(world, call)
        await says_us(world, HOLDS)
        shown = await look(world)
        assert shown["followUp"] == {}
        owed = shown["owed"]["whatsapp"]
        assert datetime.fromisoformat(owed["keeps"]) == call
        assert owed["label"].startswith("Write back ")
        assert (owed["task"]["kind"], owed["task"]["title"]) == (
            "whatsapp",
            "Write back, as promised",
        )
        # Looked at again, it is the same task; tapped twice in one moment, there is one.
        assert (await look(world))["owed"]["whatsapp"]["task"] == owed["task"]
        one, two = await asyncio.gather(set_task(world, owed), set_task(world, owed))
        three = await set_task(world, owed)
        assert one["task_id"] == two["task_id"] == three["task_id"]
        [task] = await tasks(world)
        assert (task.kind, task.starts_at) == ("whatsapp", datetime.fromisoformat(owed["at"]))
        assert await next_call(world) == call
        shown = await look(world)
        assert (shown["followUp"], shown["owed"]) == ({}, {})

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_call_they_asked_for_and_a_promise_of_ours_both_stand(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(SUGGEST)
        world.sync()
        named = datetime.now(IST) + timedelta(days=6)
        await world.writes("whatsapp", f"Call me on {named:%A} at 5 pm")
        await says_us(world, HOLDS)
        shown = await look(world)
        plan, owed = shown["followUp"]["whatsapp"], shown["owed"]["whatsapp"]
        assert (plan["why"], plan["messageId"], plan["replaces"]) == ("asked", None, None)
        assert owed["keeps"] is None
        # The call is set first, and the promise is still there; then both stand.
        await follow(world, plan)
        call = datetime.fromisoformat(plan["at"])
        shown = await look(world)
        assert shown["followUp"] == {}
        assert datetime.fromisoformat(shown["owed"]["whatsapp"]["keeps"]) == call
        await set_task(world, shown["owed"]["whatsapp"])
        shown = await look(world)
        assert (shown["followUp"], shown["owed"]) == ({}, {})
        assert await next_call(world) == call and len(await tasks(world)) == 1

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_promise_a_later_call_took_the_place_of_comes_back(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(SUGGEST)
        await world.writes("whatsapp", "How long does set-up take?")
        await says_us(world, HOLDS)
        await follow(world, (await look(world))["followUp"]["whatsapp"])
        world.sync()
        named = datetime.now(IST) + timedelta(days=6)
        await world.writes("whatsapp", f"Call me on {named:%A} at 5 pm")
        shown = await look(world)
        assert shown["followUp"]["whatsapp"]["replaces"] and shown["owed"] == {}
        await follow(world, shown["followUp"]["whatsapp"])
        shown = await look(world)
        assert shown["followUp"] == {} and shown["owed"]["whatsapp"]["keeps"]

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_promise_put_away_stays_away_until_the_next_one(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(SUGGEST)
        await world.writes("whatsapp", "How long does set-up take?")
        await says_us(world, HOLDS)
        message = (await look(world))["followUp"]["whatsapp"]["messageId"]
        for _ in range(2):
            gone = await put_away(world, message)
            assert (gone["followUp"], gone["owed"]) == ({}, {})
        async with world.setup.sessions() as db:
            lines = [
                data["note"]
                for data in await db.scalars(select(LeadEvent.data))
                if turns.PUT_AWAY in data
            ]
        assert len(lines) == 1 and lines[0].endswith("write back as promised (WhatsApp)")
        await says_us(world, "Yes, on Sunday too.")
        assert (await look(world))["followUp"] == {}
        # Beside a later call it goes the same way; the call stays.
        call = when.write_back(turns.USUAL_HOURS, datetime.now(UTC)) + timedelta(days=9)
        await stands_at(world, call)
        await says_us(world, "I'll check and tell you.")
        owed = (await look(world))["owed"]["whatsapp"]
        assert owed["messageId"] != message
        assert (await put_away(world, owed["messageId"]))["owed"] == {}
        assert await next_call(world) == call
        # Only a message of ours in this chat; theirs, or none, is no promise.
        await put_away(world, str(uuid4()), 404)
        theirs = (await look(world))["turns"]["whatsapp"]["newestId"]
        await put_away(world, theirs or str(uuid4()), 404)

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_promise_on_messenger_is_offered_beside_a_call_and_put_away(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(SUGGEST)
        await world.writes("messenger", "How long does set-up take?")
        async with world.setup.sessions() as db, db.begin():
            theirs = await db.scalar(select(LeadSocialMessage))
            assert theirs is not None and theirs.lead_id is not None
            lead, ours = theirs.lead_id, uuid4()
            db.add(
                LeadSocialMessage(
                    id=ours,
                    tenant_id=theirs.tenant_id,
                    account_id=theirs.account_id,
                    lead_id=lead,
                    channel="messenger",
                    user_id=theirs.user_id,
                    direction="out",
                    kind="text",
                    body=HOLDS,
                    status="sent",
                    sent_by_person_id=world.ids.seller,
                    created_at=datetime.now(UTC),
                )
            )
            call = when.write_back(turns.USUAL_HOURS, datetime.now(UTC)) + timedelta(days=9)
            await db.execute(update(Lead).where(Lead.id == lead).values(next_action_at=call))
        http = cast(Any, world).http
        shown = (await http.get(f"{BASE}/leads/{lead}/ai")).json()
        owed = shown["owed"]["messenger"]
        assert (shown["followUp"], owed["messageId"]) == ({}, str(ours))
        assert owed["task"]["kind"] == "other"
        assert owed["task"]["title"] == "Write back on Messenger, as promised"
        # A message of this chat is no message of the other one.
        body = {"channel": "whatsapp", "what": "put_away", "messageId": str(ours)}
        answer = f"{BASE}/leads/{lead}/chat-answer"
        assert (await http.post(answer, json=body, headers=WRITE)).status_code == 404
        gone = await http.post(answer, json={**body, "channel": "messenger"}, headers=WRITE)
        assert gone.status_code == 200 and gone.json()["owed"] == {}

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_closed_lead_or_one_in_the_bin_owes_nothing(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(SUGGEST)
        await world.writes("whatsapp", "How long does set-up take?")
        await says_us(world, HOLDS)
        for values, offered in (
            ({"stage": "won"}, False),
            ({"stage": "new", "binned_at": datetime.now(UTC)}, False),
            ({"binned_at": None}, True),
        ):
            async with world.setup.sessions() as db, db.begin():
                await db.execute(update(Lead).values(**values))
                lead = await db.get(Lead, world.ids.asha)
                assert lead is not None
                found = await turns.follow_ups(db, lead, "whatsapp", datetime.now(UTC))
            assert any(found) is offered

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_promise_made_before_midnight_is_offered_for_the_next_day(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(SUGGEST)
        monday = datetime.now(IST).replace(hour=23, minute=50, second=0, microsecond=0)
        monday -= timedelta(days=monday.weekday())
        world.now = monday.astimezone(UTC)
        await seller_sends(world, "sent", HOLDS)
        async with world.setup.sessions() as db, db.begin():
            lead = await db.get(Lead, world.ids.asha)
            assert lead is not None
            days = []
            for minutes in (5, 15):
                now = world.now + timedelta(minutes=minutes)
                plan, owed = await turns.follow_ups(db, lead, "whatsapp", now)
                assert plan is not None and owed is None
                days.append((plan.at, plan.label))
        (before, tomorrow), (after, today) = days
        # The same morning, named "tomorrow" and then "today".
        assert before == after and before.astimezone(IST).date() == (
            monday.date() + timedelta(days=1)
        )
        assert "tomorrow" in tomorrow and "today" in today

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_promise_older_than_two_days_is_not_offered(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(SUGGEST)
        for hours, offered in ((49, False), (47, True)):
            world.sync()
            world.later(hours=-hours)
            await seller_sends(world, "sent", HOLDS)
            assert bool((await look(world))["followUp"]) is offered

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_only_what_the_ai_was_asked_counts_for_the_day(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(SUGGEST)
        monkeypatch.setattr(admin_settings, "CHAT_DAY", 2)
        # Noon in India, so that no midnight falls into the test.
        day = datetime.now(IST).replace(hour=12, minute=0, second=0, microsecond=0)
        world.now = day.astimezone(UTC)
        for _ in range(3):
            await world.writes("whatsapp", "What is the price?")
            await tick(world)
        assert world.model.asked == []
        for question in ("Is parking covered?", "Is there a gym?"):
            await world.writes("whatsapp", question)
            await tick(world)
            assert (await world.rows())[-1].outcome == "drafted"
        assert len(world.model.asked) == 2
        # Enough for today: the chat says so, and nothing is asked or paid.
        await world.writes("whatsapp", "Is there a lift?")
        await tick(world)
        last = (await world.rows())[-1]
        assert (last.outcome, last.reason, last.cost_inr) == ("paused", "chat_cap", None)
        assert len(world.model.asked) == 2
        rows = len(await world.rows())
        await tick(world)
        assert len(await world.rows()) == rows
        # What the rules settle alone still stands.
        await world.writes("whatsapp", "And the price?")
        await tick(world)
        last = (await world.rows())[-1]
        assert (last.outcome, last.reason) == ("handoff", "price")

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_at_the_days_limit_the_chat_says_so_and_a_tap_still_asks(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(SUGGEST)
        monkeypatch.setattr(admin_settings, "CHAT_DAY", 0)
        await world.writes("whatsapp", "Is parking covered?")
        before = await stamp(world)
        await tick(world)
        assert await stamp(world) != before and world.model.asked == []
        ended = (await look(world))["ended"]["whatsapp"]
        assert (ended["status"], ended["reason"]) == ("paused", "chat_cap")
        assert ended["words"] == "AI wrote enough in this chat today. Tap Suggest for one more."
        assert (await suggest(world))["status"] == "queued"
        await tick(world)
        assert len(world.model.asked) == 1
        shown = await look(world)
        assert shown["ended"] == {} and shown["turns"]["whatsapp"]["why"] == "reply"

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_reminder_of_somebody_who_said_stop_says_so(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        http, lead = cast(Any, world).http, f"{BASE}/leads/{world.ids.asha}"
        await world.configure(SUGGEST)
        await world.writes("whatsapp", "Is parking covered?")
        async with world.setup.sessions() as db, db.begin():
            await db.execute(
                update(Lead)
                .where(Lead.id == world.ids.asha)
                .values(
                    owner_person_id=world.ids.me,
                    stage="follow_up",
                    next_action_at=datetime.now(UTC) + timedelta(minutes=40),
                )
            )
        item = (await http.get(f"{BASE}/soon")).json()["item"]
        assert item["stopped"] is False and "stop" not in item["words"]
        told = (await http.get(f"{lead}/alert")).json()
        assert told["stopped"] is False and "stop" not in told["title"]
        await world.writes("whatsapp", "STOP")
        item = (await http.get(f"{BASE}/soon")).json()["item"]
        assert item["stopped"] is True and item["words"].endswith(" · they said stop")
        told = (await http.get(f"{lead}/alert")).json()
        assert told["stopped"] is True
        assert told["title"] == "Follow-up: Asha Fictional said stop"
        assert told["body"].startswith("They asked for no more messages")

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_what_a_template_counts_for_and_whether_one_can_write_freely(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        http, lead = cast(Any, world).http, f"{BASE}/leads/{world.ids.asha}"
        await world.configure(rules.Settings())
        now = datetime.now(UTC)
        async with world.setup.sessions() as db, db.begin():
            number = await db.scalar(select(LeadWhatsAppNumber))
            assert number is not None
            for category in ("UTILITY", "MARKETING"):
                db.add(
                    LeadWhatsAppTemplate(
                        id=uuid4(),
                        tenant_id=world.ids.tenant,
                        number_id=number.id,
                        waba_id=number.waba_id,
                        name=category.lower(),
                        language="en",
                        category=category,
                        status="APPROVED",
                        components=[{"type": "BODY", "text": "Your visit is on Sunday."}],
                        synced_at=now,
                        created_at=now,
                        updated_at=now,
                    )
                )
        shown = (await http.get(f"{lead}/whatsapp")).json()
        assert shown["freely"] is False
        assert {one["name"]: one["cost"] for one in shown["templates"]} == {
            name.lower(): float(budget.rupees(budget.price(name, CALLER)))
            for name in ("UTILITY", "MARKETING")
        }
        await world.writes("whatsapp", "Is parking covered?")
        assert (await http.get(f"{lead}/whatsapp")).json()["freely"] is True
        await world.writes("whatsapp", "STOP")
        assert (await http.get(f"{lead}/whatsapp")).json()["freely"] is False

    play(postgres_harness, tmp_path, monkeypatch, story)
