"""Whose turn a chat is, on a real database: the AI, a person, the clock and the races.

Disposable loopback PostgreSQL, fictional people only; Meta and the model are stand-ins.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, cast, get_args
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import func, select, update

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk import chat_push
from ac_platform.lead_desk.ai_replies import admin_settings, brain, gate, here, rules, service
from ac_platform.lead_desk.chats.models import LeadChatRead
from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.http import install_lead_desk_http
from ac_platform.lead_desk.models import (
    Lead,
    LeadAiReply,
    LeadDeskSettings,
    LeadDevice,
    LeadEvent,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.whatsapp.http import install_whatsapp_http
from tests.database.test_ai_replies_trust_postgresql import BASE, WITH_PRICES, World, live
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_lead_desk_ai_replies_postgresql import WRITE
from tests.database.test_lead_desk_whatsapp_postgresql import FakeCloud

Fixture = Any
SUGGEST = rules.Settings(
    mode="suggest",
    channels=("whatsapp", "messenger"),
    business_name="Example Homes",
    about="We build flats. Parking is covered.",
)


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


def play(harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, story: Any) -> None:
    async def whole(world: World) -> None:
        """The CRM's own routes too, on the same app."""
        setup = world.setup
        settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
        ctx = RouteContext(settings, setup.require_actor, setup.sessions)
        install_lead_desk_http(setup.app, ctx)
        install_whatsapp_http(setup.app, ctx)
        await story(world)

    live(harness, tmp_path, monkeypatch, whole)


async def turn(world: World, channel: str = "whatsapp", who: str = "asha") -> Any:
    async with world.setup.sessions() as db:
        lead = await db.get(Lead, getattr(world.ids, who))
        assert lead is not None
        return await gate.turn(db, lead, channel, world.now)


async def says_here(world: World, **what: Any) -> None:
    async with world.setup.sessions() as db, db.begin():
        config = await db.scalar(select(LeadDeskSettings.config)) or {}
        person = what.pop("person", world.ids.seller)
        await here.say(
            db,
            world.ids.tenant,
            person,
            here.read(config).get(person),
            world.now,
            **{"front": True, **what},
        )


async def opens(world: World, person: UUID | None = None) -> None:
    """The chat is opened, as the page tells the server."""
    async with world.setup.sessions() as db, db.begin():
        newest = await db.scalar(
            select(LeadWhatsAppMessage)
            .where(LeadWhatsAppMessage.lead_id == world.ids.asha)
            .order_by(LeadWhatsAppMessage.created_at.desc())
            .limit(1)
        )
        assert newest is not None
        db.add(
            LeadChatRead(
                id=uuid4(),
                tenant_id=world.ids.tenant,
                person_id=person or world.ids.seller,
                channel="whatsapp",
                account_id=newest.number_id,
                lead_id=world.ids.asha,
                read_to=newest.meta_time or newest.created_at,
                created_at=world.now,
            )
        )


async def phone(world: World, *people: UUID) -> None:
    async with world.setup.sessions() as db, db.begin():
        for person in people:
            db.add(
                LeadDevice(
                    id=uuid4(),
                    tenant_id=world.ids.tenant,
                    person_id=person,
                    platform="android",
                    token=str(uuid4()),
                    token_sha256=uuid4().hex * 2,
                    created_at=world.now,
                    last_seen_at=world.now,
                )
            )


async def rings(world: World, **later: int) -> list[UUID]:
    world.later(**later or {"seconds": 1})
    async with world.setup.sessions() as db, db.begin():
        return [one.person_id for one in await chat_push.collect(db, world.now)]


async def words(world: World, person: UUID, role: str = "member") -> Any:
    async with world.setup.sessions() as db:
        return await chat_push.words(world.desk(db, person, role), world.ids.asha, now=world.now)


async def back_date(world: World, by: timedelta) -> None:
    """The test's clock starts earlier, so that hours can pass before the real now."""
    world.now -= by


# ----- the way back -------------------------------------------------------------------------


def test_the_ai_takes_over_again_when_nobody_answers_in_time(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await back_date(world, timedelta(hours=2))
        await world.phone_writes("Hello, I will send you the plan by six.")
        await world.writes("whatsapp", "Ok, is parking covered?")
        assert (await world.tick())["sent"] == 0
        now_is = await turn(world)
        assert now_is.state == "person" and now_is.back_at is not None
        assert timedelta(minutes=4) < now_is.back_at - world.now <= timedelta(minutes=5)

        world.later(minutes=4, seconds=10)
        assert (await world.tick())["sent"] == 0
        # The answer is written already, and a person who comes now finds it.
        assert [row.outcome for row in await world.rows()] == ["drafted"]
        world.later(minutes=1)
        assert (await world.tick())["sent"] == 1
        assert len(world.model.asked) == 1
        # It read what the person had promised, and that a person said it.
        assert 'Teammate: "Hello, I will send you the plan by six."' in world.model.asked[0][1]
        assert (await turn(world)).state == "quiet"

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_the_first_answer_after_a_person_says_who_writes(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def last(world: World) -> str:
        async with world.setup.sessions() as db:
            body = await db.scalar(
                select(LeadWhatsAppMessage.body)
                .where(
                    LeadWhatsAppMessage.lead_id == world.ids.asha,
                    LeadWhatsAppMessage.auto == "ai_reply",
                )
                .order_by(LeadWhatsAppMessage.created_at.desc())
                .limit(1)
            )
        return body or ""

    who = "This is the AI assistant of Fictional Homes."

    async def story(world: World) -> None:
        await back_date(world, timedelta(hours=2))
        await world.writes("whatsapp", "Is parking covered?")
        world.later(seconds=30)
        assert (await world.tick())["sent"] == 1
        assert who in await last(world)
        world.later(minutes=1)
        await world.writes("whatsapp", "And is there a lift?")
        world.later(seconds=30)
        assert (await world.tick())["sent"] == 1
        assert who not in await last(world)  # said once
        world.later(minutes=1)
        await world.phone_writes("Rohan here. Yes, there is a lift.")
        await world.writes("whatsapp", "Ok, is parking covered?")
        world.later(minutes=5, seconds=10)
        assert (await world.tick())["sent"] == 1
        assert who in await last(world)

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_opening_and_typing_move_the_ais_time(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await back_date(world, timedelta(hours=2))
        await world.phone_writes("Hello, how can I help?")
        await world.writes("whatsapp", "Is parking covered?")
        await world.tick()
        world.later(minutes=3)
        await opens(world)
        first = (await turn(world)).back_at
        assert first is not None and first - world.now >= timedelta(minutes=4, seconds=50)
        world.later(minutes=4)
        await says_here(world, lead_id=world.ids.asha, channel="whatsapp", doing="typing")
        held = await turn(world)
        assert held.writing == world.ids.seller and held.back_at > first
        world.later(minutes=2)
        assert (await world.tick())["sent"] == 0
        world.later(minutes=4)
        await world.tick()
        assert len(FakeCloud.sent) == 1

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_typing_holds_an_answer_the_ai_has_ready(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.writes("whatsapp", "Is parking covered?")
        world.later(seconds=2)
        await says_here(world, lead_id=world.ids.asha, channel="whatsapp", doing="typing")
        assert (await world.tick())["sent"] == 0
        # They cleared the box and left: the AI goes on at the next look.
        await says_here(world)
        assert (await world.tick())["sent"] == 1

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_lost_typing_sign_runs_out_by_itself(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.writes("whatsapp", "Is parking covered?")
        await says_here(world, lead_id=world.ids.asha, channel="whatsapp", doing="typing")
        assert (await world.tick())["sent"] == 0
        world.later(seconds=50)
        assert (await world.tick())["sent"] == 1

    play(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize(
    "said",
    [
        "I want my money back, this is a fraud",
        "Can I talk to a person please?",
        "I have paid the token amount",
    ],
)
def test_what_only_a_person_may_answer_waits_for_one(
    said: str, postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await back_date(world, timedelta(hours=3))
        await world.phone_writes("Hello, how can I help?")
        await world.writes("whatsapp", said)
        await world.tick()
        world.later(minutes=8)
        await world.tick()
        world.later(minutes=90)
        await world.tick()
        assert FakeCloud.sent == []
        now_is = await turn(world)
        assert (now_is.state, now_is.back_at) == ("waiting_for_person", None)
        async with world.setup.sessions() as db:
            lead = await db.get(Lead, world.ids.asha)
            assert lead is not None
            ready = await service.ready_now(db, lead, "whatsapp", now_is, now=world.now)
        assert ready is not None and ready.text and not ready.by_ai

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_new_message_during_the_hand_back_gets_the_only_answer(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await back_date(world, timedelta(hours=2))
        await world.phone_writes("Hello, how can I help?")
        await world.writes("whatsapp", "Is parking covered?")
        await world.tick()
        world.later(minutes=4, seconds=20)
        await world.tick()  # drafted ahead of time
        await world.writes("whatsapp", "And is there a lift?")
        world.later(minutes=1)
        for _ in range(3):
            await world.tick()
        assert len(FakeCloud.sent) == 1

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_auto_switched_off_with_an_answer_on_its_way(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        from ac_platform.lead_desk.ai_replies import cli, runner

        await world.writes("whatsapp", "Is parking covered?")
        async with httpx.AsyncClient() as client:
            world.later(seconds=1)
            await runner.tick(world.setup.sessions, client, now=world.now)
            await cli.thinking_pass(world.setup.sessions, lambda _: world.model, now=world.now)
            await world.configure(SUGGEST)
            await runner.tick(world.setup.sessions, client, now=world.now)
        assert FakeCloud.sent == []
        [row] = await world.rows()
        assert (row.outcome, row.reason) == ("handoff", "switched") and row.draft
        assert (await turn(world)).state == "waiting_for_person"

    play(postgres_harness, tmp_path, monkeypatch, story)


# ----- the draft that is ready ----------------------------------------------------------------


def test_one_draft_for_a_burst_and_none_before_it_is_over(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(SUGGEST)
        for line in ("Hi", "I saw your ad", "Is parking covered?"):
            await world.writes("whatsapp", line)
        await world.tick()
        assert await world.rows() == []  # still writing, maybe
        world.later(seconds=30)
        await world.tick()
        [row] = await world.rows()
        assert (row.mode, row.outcome) == ("suggest", "drafted") and row.draft
        assert len(world.model.asked) == 1 and FakeCloud.sent == []
        await world.tick()
        assert len(await world.rows()) == 1

        shown = (await cast(Any, world).http.get(f"{BASE}/leads/{world.ids.asha}/ai")).json()
        assert shown["readyNow"]["whatsapp"]["text"] == row.draft
        assert shown["readyNow"]["whatsapp"]["messageId"] == str(row.message_id)
        assert shown["turns"]["whatsapp"]["state"] == "waiting_for_person"

        # Newer words: the old draft is nobody's any more.
        world.sync()
        await world.writes("whatsapp", "And is there a gym?")
        shown = (await cast(Any, world).http.get(f"{BASE}/leads/{world.ids.asha}/ai")).json()
        assert shown["readyNow"] == {}

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_no_draft_for_somebody_who_is_no_lead_or_past_the_cap(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(SUGGEST)
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(Lead).where(Lead.id == world.ids.asha).values(stage="junk"))
        await world.writes("whatsapp", "Is parking covered?")
        await world.writes("messenger", "Is parking covered?")
        monkeypatch.setattr(admin_settings, "capped", _yes)
        world.later(seconds=30)
        await world.tick()
        assert await world.rows() == [] and world.model.asked == []

    play(postgres_harness, tmp_path, monkeypatch, story)


async def _yes(*_: Any, **__: Any) -> bool:
    return True


def test_a_price_question_has_something_to_send(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        http = cast(Any, world).http
        lead = f"{BASE}/leads/{world.ids.asha}"
        await world.configure(SUGGEST)  # no price in the profile
        await world.writes("whatsapp", "Price?")
        world.later(seconds=30)
        await world.tick()
        shown = (await http.get(f"{lead}/ai")).json()
        ready = shown["readyNow"]["whatsapp"]
        assert "price" in ready["text"].lower() and ready["byAi"] is False
        assert shown["turns"]["whatsapp"]["why"] == "price"
        # Elsewhere in the app the line says the same answer, whole.
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(Lead).values(created_at=world.now - timedelta(days=1)))
        await says_here(world)
        assert await rings(world) == []
        async with world.setup.sessions() as db:
            config = await db.scalar(select(LeadDeskSettings.config)) or {}
            desk = world.desk(db, world.ids.seller, "member")
            [alert] = await chat_push.in_app(desk, config, world.now)
        assert alert.ready is True and alert.answer == ready["text"]
        assert str(alert.message_id) == ready["messageId"]
        # Another answer than the one that was read never goes.
        read = {
            "channel": "whatsapp",
            "what": "send_ready",
            "messageId": ready["messageId"],
            "text": "Another answer",
        }
        other = await http.post(f"{lead}/chat-answer", json=read, headers=WRITE)
        assert other.status_code == 409 and "Read it first" in other.json()["detail"]
        assert FakeCloud.sent == []
        # Two taps, or two phones: one message.
        tap = {"channel": "whatsapp", "what": "send_ready", "messageId": ready["messageId"]}
        tap["text"] = ready["text"]
        first = await http.post(f"{lead}/chat-answer", json=tap, headers=WRITE)
        assert first.status_code == 200, first.text
        assert len(FakeCloud.sent) == 1
        second = await http.post(f"{lead}/chat-answer", json=tap, headers=WRITE)
        assert second.status_code == 409 and "answered" in second.json()["detail"]
        assert len(FakeCloud.sent) == 1

    play(postgres_harness, tmp_path, monkeypatch, story)


# ----- taps and sends that cross --------------------------------------------------------------


def test_a_late_tap_never_acts_on_newer_words(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        http = cast(Any, world).http
        lead = f"{BASE}/leads/{world.ids.asha}"
        await world.configure(SUGGEST)
        await world.writes("whatsapp", "Price?")
        old = (await turn(world)).newest_id
        await world.writes("whatsapp", "This is a fraud, give my money back")
        for what in ("send_ready", "let_ai", "done", "mine", "keep"):
            tapped = await http.post(
                f"{lead}/chat-answer",
                json={"channel": "whatsapp", "what": what, "messageId": str(old)},
                headers=WRITE,
            )
            assert tapped.status_code == 409 and "wrote again" in tapped.json()["detail"], what
        assert FakeCloud.sent == []

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_person_hears_once_that_the_ai_was_faster(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        http = cast(Any, world).http
        lead = f"{BASE}/leads/{world.ids.asha}"
        await world.writes("whatsapp", "Is parking covered?")
        seen = str((await turn(world)).newest_id)
        assert (await world.tick())["sent"] == 1
        body = {"commandId": str(uuid4()), "text": "Yes, it is.", "seenId": seen}
        held = await http.post(f"{lead}/whatsapp", json=body, headers=WRITE)
        assert held.status_code == 409 and held.headers["X-Chat-Crossed"] == "1"
        assert "AI just answered" in held.json()["detail"] and len(FakeCloud.sent) == 1
        again = await http.post(f"{lead}/whatsapp", json={**body, "seenId": None}, headers=WRITE)
        assert again.status_code == 200, again.text
        assert len(FakeCloud.sent) == 2
        # The same send once more: its first message, no second one and no question.
        twice = await http.post(f"{lead}/whatsapp", json=body, headers=WRITE)
        assert twice.status_code == 200 and len(FakeCloud.sent) == 2
        # A photo, a file or a voice note asks once too.
        photo = {"commandId": str(uuid4()), "filename": "plan.png", "seenId": seen}
        asked = await http.post(
            f"{lead}/whatsapp/file",
            params=photo,
            content=b"\x89PNG\r\n\x1a\nfictional",
            headers={**WRITE, "Content-Type": "application/octet-stream"},
        )
        assert asked.status_code == 409 and asked.headers["X-Chat-Crossed"] == "1"
        assert "AI just answered" in asked.json()["detail"] and len(FakeCloud.sent) == 2

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_two_passes_at_once_send_one_answer(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        from ac_platform.lead_desk.ai_replies import cli, runner

        await world.writes("whatsapp", "Is parking covered?")
        world.later(seconds=1)
        async with httpx.AsyncClient() as client:
            await runner.tick(world.setup.sessions, client, now=world.now)
            await cli.thinking_pass(world.setup.sessions, lambda _: world.model, now=world.now)
            await asyncio.gather(
                *(runner.settle(world.setup.sessions, client, now=world.now) for _ in range(3))
            )
        assert len(FakeCloud.sent) == 1

    play(postgres_harness, tmp_path, monkeypatch, story)


# ----- keep, done, who left -------------------------------------------------------------------


def test_keep_it_with_me_and_no_reply_needed(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        http = cast(Any, world).http
        lead = f"{BASE}/leads/{world.ids.asha}"
        kept = await http.post(
            f"{lead}/ai-turn",
            json={"channel": "whatsapp", "who": "person", "keep": True},
            headers=WRITE,
        )
        assert kept.json()["turns"]["whatsapp"]["keep"] is True
        world.sync()
        world.later(seconds=-5)
        await world.writes("whatsapp", "Is parking covered?")
        await world.tick()
        world.later(minutes=30)
        assert (await world.tick())["sent"] == 0
        now_is = await turn(world)
        assert (now_is.state, now_is.why) == ("waiting_for_person", "keep")

        shown = await http.post(
            f"{lead}/chat-answer",
            json={"channel": "whatsapp", "what": "done", "messageId": str(now_is.newest_id)},
            headers=WRITE,
        )
        assert shown.status_code == 200, shown.text
        assert shown.json()["turns"]["whatsapp"]["state"] == "quiet"
        [chat] = [
            row
            for row in (await http.get(f"{BASE}/chats")).json()["threads"]
            if row["leadId"] == str(world.ids.asha)
        ]
        assert chat["waiting"] is False and chat["waitingSince"] is None
        async with world.setup.sessions() as db:
            notes = (
                await db.scalars(
                    select(LeadEvent.data["note"].as_string()).where(LeadEvent.kind == "suggestion")
                )
            ).all()
        assert any("keeps this chat" in note for note in notes)
        assert any("no reply needed" in note for note in notes)
        # They write again: it waits again, from now.
        world.sync()
        await world.writes("whatsapp", "Hello?")
        assert (await turn(world)).count == 1

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_the_list_counts_from_this_conversation_and_puts_people_first(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        http = cast(Any, world).http
        await world.configure(SUGGEST)
        real = world.now
        world.now -= timedelta(days=10)
        await world.writes("whatsapp", "Hi")
        world.now = real
        await world.writes("whatsapp", "Is it still free?")
        first: datetime = world.now
        threads = (await http.get(f"{BASE}/chats")).json()["threads"]
        assert threads[0]["leadId"] == str(world.ids.asha)
        since = datetime.fromisoformat(threads[0]["waitingSince"])
        assert abs(since - first) < timedelta(seconds=2)
        assert threads[0]["turn"]["state"] == "waiting_for_person"

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_hold_ends_with_the_persons_last_day(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        async with world.setup.sessions() as db, db.begin():
            lead = await db.get(Lead, world.ids.asha)
            assert lead is not None
            desk = world.desk(db, uuid4(), "member")  # somebody who is no member any more
            desk._event(
                lead,
                "suggestion",
                {brain.TURN: "person", brain.KEEP: True, "channel": "whatsapp", "note": "kept"},
                actor=None,
            )
        await world.writes("whatsapp", "Is parking covered?")
        # Without a name nobody can say who left: it stays with people.
        assert (await turn(world)).state == "waiting_for_person"

    play(postgres_harness, tmp_path, monkeypatch, story)


# ----- who hears it ----------------------------------------------------------------------------


def test_the_phone_rings_twice_and_then_a_manager(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await back_date(world, timedelta(hours=3))
        await world.configure(WITH_PRICES)
        await phone(world, world.ids.seller, world.ids.me)
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(Lead).values(created_at=world.now - timedelta(days=1)))
        await world.writes("whatsapp", "I want my money back, this is a fraud")
        assert await rings(world) == [world.ids.seller]
        said = await words(world, world.ids.seller)
        assert said.title.startswith("Asha") and "money back" in said.body
        assert await rings(world, minutes=2) == []
        assert await rings(world, minutes=3) == [world.ids.seller]
        assert await rings(world, minutes=5) == []
        assert await rings(world, minutes=6) == [world.ids.me]
        late = await words(world, world.ids.me, "admin")
        assert "hasn't answered" in late.body
        assert await rings(world, minutes=20) == []

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_no_ring_while_they_look_and_only_a_line_while_they_are_in_the_app(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await back_date(world, timedelta(hours=1))
        await world.configure(rules.Settings())
        await phone(world, world.ids.seller)
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(Lead).values(created_at=world.now - timedelta(days=1)))
        await says_here(world, lead_id=world.ids.asha, channel="whatsapp")
        await world.writes("whatsapp", "Is parking covered?")
        assert await rings(world) == []

        await says_here(world)  # still in the app, on another page
        assert await rings(world) == []
        async with world.setup.sessions() as db:
            config = await db.scalar(select(LeadDeskSettings.config)) or {}
            desk = world.desk(db, world.ids.seller, "member")
            [line] = await chat_push.in_app(desk, config, world.now)
        assert line.name.startswith("Asha") and line.said == "Is parking covered?"

        # They put the phone away and nobody answered: now it rings.
        await says_here(world, front=False)
        assert await rings(world, minutes=5, seconds=5) == [world.ids.seller]

        # Answered: the line goes by itself.
        await world.phone_writes("Yes, it is.")
        async with world.setup.sessions() as db:
            config = await db.scalar(select(LeadDeskSettings.config)) or {}
            desk = world.desk(db, world.ids.seller, "member")
            assert await chat_push.in_app(desk, config, world.now) == []

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_ring_waits_for_the_end_of_a_call(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await back_date(world, timedelta(hours=1))
        await world.configure(rules.Settings())
        await phone(world, world.ids.seller)
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(Lead).values(created_at=world.now - timedelta(days=1)))
        await says_here(world, front=False, call=True)
        await world.writes("whatsapp", "Is parking covered?")
        assert await rings(world) == []
        assert await rings(world, minutes=4) == []
        await says_here(world, front=False, call=False)
        assert await rings(world) == [world.ids.seller]

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_the_night_is_told_in_the_morning_once(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(rules.Settings())
        await phone(world, world.ids.seller)
        local = (world.now - timedelta(days=2)).astimezone(IST)
        world.now = local.replace(hour=22, minute=0)
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(Lead).values(created_at=world.now - timedelta(days=1)))
            await db.execute(
                update(LeadDeskSettings).values(
                    config={
                        "work_hours": {
                            "days": [0, 1, 2, 3, 4, 5, 6],
                            "start": "10:00",
                            "end": "19:00",
                        }
                    }
                )
            )
        await world.writes("whatsapp", "Is parking covered?")
        await world.writes("messenger", "Is there a lift?")
        assert await rings(world) == []
        # Urgent words ring at any hour.
        assert await rings(world, hours=11, minutes=50) == []
        [told] = await rings(world, minutes=15)
        assert told == world.ids.seller
        assert await rings(world, minutes=1) == []

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_time_they_refuse_is_told_as_that_and_offered_to_nobody(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        http = cast(Any, world).http
        lead = f"{BASE}/leads/{world.ids.asha}"
        await world.writes("whatsapp", "Is parking covered?")
        await world.tick()
        await world.writes("whatsapp", "Good. Call me tomorrow at 5")
        await world.tick()
        said = "Udya 5 vajta kathin aahe, meeting aahe mazi"
        await world.writes("whatsapp", said)
        await world.tick()
        world.sync()
        shown = (await http.get(f"{lead}/ai")).json()
        words = shown["meanwhile"]["whatsapp"]["words"]
        assert words.endswith("5:00 pm tomorrow doesn't suit them.")
        assert "They want a" not in words
        # The time they named before is no wish any more either.
        assert not (shown.get("followUp") or {}).get("whatsapp")
        rows = (await http.get(f"{BASE}/chats")).json()["threads"]
        [row] = [one for one in rows if one["leadId"] == str(world.ids.asha)]
        assert row["turn"]["said"] == said and row["turn"]["kind"] == "text"

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_what_the_ai_did_meanwhile_and_the_time_they_asked_for(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        http = cast(Any, world).http
        lead = f"{BASE}/leads/{world.ids.asha}"
        await world.writes("whatsapp", "Is parking covered?")
        await world.tick()
        await world.writes("whatsapp", "Good. Call me tomorrow at 5")
        await world.tick()
        world.sync()
        async with world.setup.sessions() as db:
            answered = await db.scalar(
                select(func.count())
                .select_from(LeadWhatsAppMessage)
                .where(LeadWhatsAppMessage.auto == "ai_reply")
            )
        shown = (await http.get(f"{lead}/ai")).json()
        assert shown["meanwhile"]["whatsapp"]["answered"] == answered
        assert "a call tomorrow, 5:00 pm" in shown["meanwhile"]["whatsapp"]["words"]
        plan = shown["followUp"]["whatsapp"]
        assert plan["label"] == "Follow up tomorrow 5:00 pm"
        made = await http.post(
            f"{lead}/follow-up",
            json={
                "command_id": str(uuid4()),
                "expected_revision": plan["revision"],
                "at": plan["at"],
            },
            headers=WRITE,
        )
        assert made.status_code == 200, made.text
        assert (await http.get(f"{lead}/ai")).json()["followUp"] == {}
        assert not [row for row in await world.rows() if isinstance(row, LeadAiReply) is False]

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_where_a_person_is_changes_nobodys_settings(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        http = cast(Any, world).http
        await world.configure(SUGGEST)
        await world.writes("whatsapp", "Is parking covered?")
        world.sync()
        said = {"front": True, "leadId": str(world.ids.asha), "channel": "whatsapp"}
        first = await http.post(
            f"{BASE}/chats/here", json={**said, "doing": "typing"}, headers=WRITE
        )
        assert first.status_code == 200, first.text
        assert first.json()["turn"].startswith("waiting_for_person")
        async with world.setup.sessions() as db:
            row = await db.scalar(select(LeadDeskSettings))
            assert row is not None
            before = dict(row.config)
        assert set(before) == {rules.KEY, here.KEY}
        assert before[rules.KEY] == rules.as_config(SUGGEST)
        # Everything the app can say is taken: choosing a photo holds the AI like typing.
        for doing in get_args(here.Doing):
            taken = await http.post(
                f"{BASE}/chats/here", json={**said, "doing": doing}, headers=WRITE
            )
            assert taken.status_code == 200, taken.text
        await http.post(f"{BASE}/chats/here", json={**said, "doing": "typing"}, headers=WRITE)
        async with world.setup.sessions() as db:
            row = await db.scalar(select(LeadDeskSettings))
            assert row is not None
            before = dict(row.config)
        # Said again a moment later: nothing is written.
        await http.post(f"{BASE}/chats/here", json={**said, "doing": "typing"}, headers=WRITE)
        async with world.setup.sessions() as db:
            row = await db.scalar(select(LeadDeskSettings))
            assert row is not None and row.config == before

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_hand_over_is_said_once_and_stays_with_people_until_one_writes(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.writes("whatsapp", "What is the price of a 3 BHK?")
        await world.tick()
        [told] = FakeCloud.sent
        assert told["text"].startswith("Thank you for asking. The team at Fictional Homes")
        assert told["text"].endswith("This is the AI assistant of Fictional Homes.")
        # The line answers nothing: the price still waits, and is not said to be answered.
        now_is = await turn(world)
        assert (now_is.state, now_is.why) == ("waiting_for_person", "price")
        async with world.setup.sessions() as db:
            lead = await db.get(Lead, world.ids.asha)
            assert lead is not None
            assert await service.ready_now(db, lead, "whatsapp", now_is, now=world.now) is None

        # Something the AI can answer gets its answer; the price is still owed.
        price_id = now_is.newest_id
        await world.writes("whatsapp", "Is parking covered?")
        assert (await world.tick())["sent"] == 1
        now_is = await turn(world)
        assert (now_is.state, now_is.why, now_is.newest_id) == (
            "waiting_for_person",
            "price",
            price_id,
        )
        # Asked again within the day: a person is called, the same line is not said twice.
        await world.writes("whatsapp", "Price?")
        await world.tick()
        assert len(FakeCloud.sent) == 2

        world.sync()
        rows = (await cast(Any, world).http.get(f"{BASE}/chats")).json()["threads"]
        assert [(row["turn"]["state"], row["waiting"]) for row in rows if row["turn"]] == [
            ("waiting_for_person", True)
        ]
        await world.phone_writes("It starts at 92 lakh.")
        assert (await turn(world)).state == "quiet"

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_time_or_a_promise_in_an_answer_waits_for_a_person(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        world.model.answer = {"reply": "Our team will send the brochure.", "handoff": False}
        # What the company wrote answers it: they get that, and nobody has to send anything.
        await world.writes("whatsapp", "Do you have a brochure?")
        assert (await world.tick())["sent"] == 1
        assert (await turn(world)).state == "quiet"
        async with world.setup.sessions() as db:
            told = await db.scalar(
                select(LeadWhatsAppMessage.body)
                .where(LeadWhatsAppMessage.auto == "ai_reply")
                .order_by(LeadWhatsAppMessage.created_at.desc())
                .limit(1)
            )
        assert told is not None and "2 BHK and 3 BHK" in told and "will send" not in told
        assert "I don't have a brochure to send here right now." in told

        world.model.answer = {"reply": "A person will write the answer here.", "handoff": False}
        await world.writes("whatsapp", "Are pets allowed in the building?")
        assert (await world.tick())["sent"] == 1
        now_is = await turn(world)
        assert (now_is.state, now_is.why) == ("waiting_for_person", "promise")
        async with world.setup.sessions() as db, db.begin():
            alerts = await chat_push.collect(db, world.now)
        assert len(alerts) <= 1  # a phone is needed for one; never two for one chat
        async with world.setup.sessions() as db, db.begin():
            lead = await db.get(Lead, world.ids.asha)
            assert lead is not None
            await gate.done(world.desk(db, world.ids.seller, "member"), lead, "whatsapp")
        assert (await turn(world)).state == "quiet"

        world.model.answer = {"reply": "Sunday suits us.", "handoff": False}
        await world.writes("whatsapp", "Can I visit on Sunday?")
        assert (await world.tick())["sent"] == 1
        now_is = await turn(world)
        assert (now_is.state, now_is.why) == ("waiting_for_person", "time")

    play(postgres_harness, tmp_path, monkeypatch, story)
