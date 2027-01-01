"""A stop said inside a longer message, on PostgreSQL, with Meta and the model faked. Everything
automatic holds, on every channel, until their clear yes or a teammate's "Not a stop"; what they or
the company write in between lifts nothing, and a person may still answer.

Every name and number is made up."""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from ac_platform.lead_desk import outreach
from ac_platform.lead_desk.ai_replies import brain, gate, turns
from ac_platform.lead_desk.models import LeadEvent, LeadWhatsAppNumber
from ac_platform.lead_desk.store import DeskError
from ac_platform.lead_desk.whatsapp import cloud, reach
from ac_platform.lead_desk.whatsapp import inbox as whatsapp
from tests.database.test_ai_replies_closing_postgresql import _model, _start
from tests.database.test_ai_replies_closing_postgresql import buttons as buttons
from tests.database.test_ai_replies_trust_postgresql import BASE, CALLER, NUMBER, World, live
from tests.database.test_ai_replies_trust_postgresql import (
    postgres_harness as postgres_harness,  # noqa: PLC0414 - the fixture
)
from tests.database.test_ai_reply_soft_stops_postgresql import (
    _by_hand,
    _lead,
    _on_screen,
    _reasons,
    _tap,
    _turn,
)
from tests.database.test_ai_reply_stops_postgresql import _campaigns, _sent, _standing
from tests.database.test_lead_desk_ai_replies_postgresql import WRITE
from tests.database.test_lead_desk_whatsapp_postgresql import FakeCloud

Fixture = Any
SAID = "You wrote four times today, please stop messaging me"
BOUGHT = "I already bought from someone else, please stop messaging me"  # a plain no as well
STOPS = [
    "STOP",
    BOUGHT,
    "wrong number hai bhai message mat karo",
    "Not interested, stop",
    "remove my number",
    "मुझे परेशान मत करो",
]
AFTER = [
    "nothing",
    "a teammate answers",
    "ok thanks",
    "I already told you last week",
    "Is parking covered?",
    "a text from the phone",
    "ok thanks, at the same moment",
    "a photo",
    "given to the AI",
]


async def _arrive(world: World, *said: tuple[str, str | None]) -> None:
    inbound = []
    for kind, body in said:
        world.count += 1
        media = {"id": f"88{world.count}"} if kind == "image" else None
        inbound.append(
            cloud.Inbound(
                NUMBER, CALLER, f"wamid.F{world.count}", kind, body, media, world.now, None
            )
        )
    async with world.setup.sessions() as db, db.begin():
        await whatsapp.receive(db, cloud.Delivery(inbound=inbound), now=world.now)


async def _hand(
    world: World, what: str, lead_id: UUID | None = None, channel: str = "whatsapp"
) -> None:
    async with world.setup.sessions() as db, db.begin():
        desk = world.desk(db, world.ids.seller, "member")
        lead = await _lead(world, db, lead_id)
        if what == "tap":
            await _tap(world, db, lead, channel)
        else:
            seen = await _on_screen(db, lead.id, channel)
            await gate.hand(desk, lead, channel, "ai", seen_id=seen)


@pytest.mark.parametrize("after", AFTER)
@pytest.mark.parametrize("text", STOPS)
def test_whatever_comes_after_a_stop_nothing_automatic_goes(
    postgres_harness: Fixture,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    text: str,
    after: str,
) -> None:
    async def story(world: World) -> None:
        plain = text == "STOP"
        # The AI answers here by itself, and leads the chat in one half of the stories.
        if AFTER.index(after) % 2:
            await _start(world)
        _model(world, reply="Yes, covered. Shall we show you?")
        world.later(seconds=1)
        if after == "ok thanks, at the same moment":
            await _arrive(world, ("text", text), ("text", "ok thanks"))
        else:
            await _arrive(world, ("text", text))
        await world.tick()
        assert FakeCloud.sent == []
        world.later(minutes=3)
        by_hand = 0
        if after == "a teammate answers":
            if plain:
                with pytest.raises(DeskError):
                    await _by_hand(world)
            else:
                await _by_hand(world, "Ok sir, sorry for the trouble")
                by_hand = 1
        elif after == "a text from the phone":
            await world.phone_writes("Thank you for your message. We will reply soon.")
        elif after == "a photo":
            await _arrive(world, ("image", None))
        elif after == "given to the AI":
            await _hand(world, "ai")
        elif after not in ("nothing", "ok thanks, at the same moment"):
            await _arrive(world, ("text", after))
        await world.tick()
        assert await _standing(world, world.ids.asha, "whatsapp") == ("stop" if plain else "firm")
        world.later(hours=25)
        assert (await _campaigns(world, world.ids.asha))["sent"] == 0
        assert await _reasons(world) == [("stopped", "said_stop")] * 2
        await world.tick()
        assert await world.fixed() == 0
        assert len(FakeCloud.sent) == by_hand

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("how", ["START", "yes, you can message me again", "tap"])
def test_their_yes_or_one_tap_lifts_it(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, how: str
) -> None:
    async def story(world: World) -> None:
        await world.writes("whatsapp", SAID)
        await world.tick()
        waits = await _turn(world)
        assert waits.state == "waiting_for_person" and waits.rests and waits.firm
        await _by_hand(world)
        assert (await _turn(world)).firm  # the line stays after an answer
        if how == "tap":
            shown = await cast(Any, world).http.get(f"{BASE}/leads/{world.ids.asha}/ai")
            chat = shown.json()["turns"]["whatsapp"]
            assert chat["firm"] is True
            named = {"messageId": chat["newestId"], "held": chat["held"]}
            done = await cast(Any, world).http.post(
                f"{BASE}/leads/{world.ids.asha}/chat-answer",
                json={"channel": "whatsapp", "what": "go_on", **named},
                headers=WRITE,
            )
            assert done.status_code == 200, done.text
            assert done.json()["turns"]["whatsapp"]["firm"] is False
            world.sync()
        else:
            await world.writes("whatsapp", how)
        assert await _standing(world, world.ids.asha, "whatsapp") is None
        now = await _turn(world)
        assert not now.rests and not now.firm
        world.later(hours=25)
        assert (await _campaigns(world, world.ids.asha))["sent"] == 2

    live(postgres_harness, tmp_path, monkeypatch, story)


async def _notes_no_emails(world: World) -> None:
    """As the lead's e-mail screen keeps it: the note, and the marker for the campaigns."""
    async with world.setup.sessions() as db, db.begin():
        lead = await _lead(world, db, world.ids.asha)
        desk = world.desk(db, world.ids.seller, "member")
        note = {"email_opt_in": False, "evidence": "Asked by phone"}
        desk._event(lead, "edited", note, actor=world.ids.seller)
        assert await outreach.record_opt_out(desk, lead, "email", "recorded_by_seller")


def test_the_history_tells_a_stop_a_yes_and_the_tap(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        http, lead = cast(Any, world).http, f"{BASE}/leads/{world.ids.asha}"
        for text in ("STOP", "START", SAID):
            await world.writes("whatsapp", text)
        chat = (await http.get(f"{lead}/ai")).json()["turns"]["whatsapp"]
        named = {"messageId": chat["newestId"], "held": chat["held"]}
        done = await http.post(
            f"{lead}/chat-answer",
            json={"channel": "whatsapp", "what": "go_on", **named},
            headers=WRITE,
        )
        assert done.status_code == 200, done.text
        events = (await http.get(lead)).json()["events"]
        told = [event for event in events if "stop" in event]
        assert {event["stop"]["channel"] for event in told} == {"WhatsApp"}
        told.sort(key=lambda event: event["at"])
        assert [event["stop"]["did"] for event in told] == [
            "stopped",
            "yes_again",
            "stopped",
            "not_a_stop",
        ]
        assert [event["stop"]["auto_only"] for event in told] == [False, False, True, False]
        # An older page shows the note of the last one, and nothing new in the others.
        assert told[-1]["actor_name"] and "may go again" in told[-1]["note"]
        assert {event["kind"] for event in told[:-1]} == {"edited"}

        # A teammate notes that they want no emails: one line, in their name.
        await _notes_no_emails(world)
        stops = [event.get("stop", {}) for event in (await http.get(lead)).json()["events"]]
        mails = [(one["did"], one["noted"]) for one in stops if one.get("channel") == "Email"]
        assert mails == [("stopped", True)]

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_plain_stop_stands_over_a_firm_one(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        for texts in ((SAID, "STOP"), ("STOP", SAID)):
            for at_once in (False, True):
                if at_once:
                    await _arrive(world, *(("text", text) for text in texts))
                else:
                    for text in texts:
                        await world.writes("whatsapp", text)
                assert await _standing(world, world.ids.asha, "whatsapp") == "stop"
                world.later(minutes=1)
                await _hand(world, "tap")
                assert await _standing(world, world.ids.asha, "whatsapp") == "stop"
                with pytest.raises(DeskError):
                    await _by_hand(world)
                await world.writes("whatsapp", "START")
                assert await _standing(world, world.ids.asha, "whatsapp") is None
        # Said again after a tap, it holds again; a doubt after it changes nothing.
        await world.writes("whatsapp", SAID)
        world.later(minutes=1)
        await _hand(world, "tap")
        await world.writes("whatsapp", SAID)
        await world.writes("whatsapp", "bas karo")
        assert await _standing(world, world.ids.asha, "whatsapp") == "firm"

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_plain_no_beside_it_stands_when_it_is_lifted(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        for texts in (("Not interested, stop",), (BOUGHT,), ("We do not require this", SAID)):
            for text in texts:
                await world.writes("whatsapp", text)
            world.later(minutes=1)
            await _hand(world, "tap")
            assert await _standing(world, world.ids.asha, "whatsapp") == "not_interested"
            await world.writes("whatsapp", "START")

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_said_on_messenger_it_holds_whatsapp_too(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        ravi = world.ids.ravi
        await world.writes("messenger", SAID)
        await world.tick()
        assert _sent("messenger") == []
        for channel in ("messenger", "whatsapp", "instagram"):
            assert await _standing(world, ravi, channel) == "firm"
        async with world.setup.sessions() as db:
            lead = await _lead(world, db, ravi)
            assert await outreach.stops(db, world.ids.tenant, ravi) == {
                "messenger": True,
                "whatsapp": True,
            }
            for channel in ("messenger", "whatsapp", "email"):
                held, _, _ = await outreach.check_lead(
                    db, world.ids.tenant, lead, channel, "automation", world.now
                )
                assert held.verdict == "block", channel
                may, _, _ = await outreach.check_lead(
                    db, world.ids.tenant, lead, channel, "person", world.now
                )
                assert not may.opted_out and may.verdict != "block", channel
                # Another tool shows nobody what they wrote, so its "person" is held too.
                tool, _, _ = await outreach.check_lead(
                    db, world.ids.tenant, lead, channel, "person", world.now, outside=True
                )
                assert tool.opted_out is (channel != "email"), channel
                assert ("may_stop", "show") in [(one.code, one.level) for one in may.reasons]
        await world.writes("messenger", "ok thanks")
        assert await _standing(world, ravi, "messenger") == "firm"
        await _hand(world, "tap", ravi, "messenger")
        for channel in ("messenger", "whatsapp"):
            assert await _standing(world, ravi, channel) is None

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_person_may_write_and_what_goes_to_many_leaves_them_out(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.writes("whatsapp", SAID)
        await world.tick()
        async with world.setup.sessions() as db:
            seller = world.desk(db, world.ids.seller, "member")
            chat = await whatsapp.conversation(seller, world.ids.asha)
            assert chat.opted_in and not chat.stopped and chat.stopped_at is None
            lead = await _lead(world, db)
            assert await whatsapp.opt_in_state(db, lead) == (
                False,
                f"{gate.ASKED} on WhatsApp",
            )
            assert await reach._said_no(db, world.ids.tenant, [lead.id]) == {lead.id}
            number = await db.scalar(select(LeadWhatsAppNumber))
            assert number is not None
            admin = world.desk(db, world.ids.me, "admin")
            assert await whatsapp.bulk_plan(admin, number, [lead.id]) == ([], {"said_stop": 1})
            assert not await gate.may_send_fixed(db, lead.id, "whatsapp", world.now)
            view = turns.view(await gate.turn(db, lead, "whatsapp", world.now), {}, uuid4())
            assert view.rests and view.firm and view.state == "waiting_for_person"
        await _hand(world, "tap")
        async with world.setup.sessions() as db:
            assert await reach._said_no(db, world.ids.tenant, [world.ids.asha]) == set()

    live(postgres_harness, tmp_path, monkeypatch, story)


def _before_this(lines: list[Any]) -> tuple[bool, set[str], str | None]:
    """How versions up to 1.196.1 read the history, the newest line first: "said no" for campaigns
    and sequences, the channels with a stop, and the AI's own reading."""
    answers = [one["whatsapp_opt_in"] for _, one in lines if _ == "edited" and _answer(one)]
    out: dict[str, bool] = {}
    for kind, one in lines:
        if kind != "edited":
            continue
        if _answer(one):
            out.setdefault("whatsapp", one["whatsapp_opt_in"] is False)
        if isinstance(one.get("outreach_opt_out"), str):
            out.setdefault(one["outreach_opt_out"], one.get("said", True) is not False)
    word = None
    for _, one in lines:
        if one.get("ai_talk") in ("not_interested", "open"):
            word = one["ai_talk"]
        elif _answer(one):
            word = "open" if one["whatsapp_opt_in"] else "stop"
        elif isinstance(one.get("outreach_opt_out"), str):
            word = "stop" if one.get("said", True) is not False else "open"
        if word is not None:
            break
    return bool(answers) and answers[0] is False, {c for c, no in out.items() if no}, word


def _answer(data: Mapping[str, Any]) -> bool:
    return isinstance(data.get("whatsapp_opt_in"), bool)


@pytest.mark.parametrize("channel", ["whatsapp", "messenger"])
def test_an_earlier_version_reads_a_stop_like_any_other(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, channel: str
) -> None:
    async def story(world: World) -> None:
        lead = world.ids.asha if channel == "whatsapp" else world.ids.ravi

        async def lines() -> list[Any]:
            async with world.setup.sessions() as db:
                rows = await db.execute(
                    select(LeadEvent.kind, LeadEvent.data)
                    .where(
                        LeadEvent.lead_id == lead,
                        LeadEvent.kind.in_(("edited", brain.LINE)),
                    )
                    .order_by(LeadEvent.created_at.desc())
                )
                return [(kind, data or {}) for kind, data in rows.tuples()]

        await world.writes(channel, SAID)
        await world.tick()
        await world.writes(channel, "ok thanks")
        assert _before_this(await lines()) == (True, {"whatsapp", channel}, "stop")
        await world.writes(channel, "START")
        assert channel not in _before_this(await lines())[1]
        # A tap says nothing in their name: that version waits for their yes.
        await world.writes(channel, SAID)
        world.later(minutes=1)
        await _hand(world, "tap", lead, channel)
        said_no, out, _ = _before_this(await lines())
        assert said_no and out == {"whatsapp", channel}

    live(postgres_harness, tmp_path, monkeypatch, story)
