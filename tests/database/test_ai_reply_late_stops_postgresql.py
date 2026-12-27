"""What counts is when they wrote it and what was on a teammate's screen, on PostgreSQL, with Meta
and the model faked: a stop that is settled late says nothing against a later yes, one that comes
after a yes is never passed over whatever its clock says, and nobody lifts what they have not read.

Every name and number is made up."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import select, update

from ac_platform.lead_desk import outreach
from ac_platform.lead_desk.ai_replies import brain, gate, runner, service
from ac_platform.lead_desk.models import (
    LeadAiReply,
    LeadEvent,
    LeadSocialMessage,
)
from ac_platform.lead_desk.social import graph
from ac_platform.lead_desk.social import inbox as social
from ac_platform.lead_desk.store import DeskError
from ac_platform.lead_desk.whatsapp import cloud
from ac_platform.lead_desk.whatsapp import inbox as whatsapp
from tests.database.test_ai_replies_closing_postgresql import buttons as buttons
from tests.database.test_ai_replies_trust_postgresql import (
    BASE,
    CALLER,
    NUMBER,
    PAGE,
    PSID,
    World,
    live,
)
from tests.database.test_ai_replies_trust_postgresql import (
    postgres_harness as postgres_harness,  # noqa: PLC0414 - the fixture
)
from tests.database.test_ai_reply_soft_stops_postgresql import _by_hand, _lead, _on_screen, _turn
from tests.database.test_ai_reply_stops_postgresql import _sent, _standing
from tests.database.test_lead_desk_ai_replies_postgresql import WRITE

Fixture = Any
FIRM = "You wrote four times today, please stop messaging me"
SOFT = "bas karo"
CHANNELS = ["whatsapp", "messenger"]


def _who(world: World, channel: str) -> UUID:
    return cast(UUID, world.ids.asha if channel == "whatsapp" else world.ids.ravi)


async def _writes_at(
    world: World, channel: str, text: str, at: datetime, *, read: datetime | None = None
) -> None:
    """Meta brings it now, and says that they wrote it then. ``read``: when we looked at the
    clock."""
    world.count += 1
    now = read or world.now
    async with world.setup.sessions() as db, db.begin():
        if channel == "whatsapp":
            said = cloud.Inbound(
                NUMBER, CALLER, f"wamid.L{world.count}", "text", text, None, at, None
            )
            await whatsapp.receive(db, cloud.Delivery(inbound=[said]), now=now)
            return
        note = graph.Inbound("messenger", PAGE, PSID, f"m.L{world.count}", "text", text, at)
        await social.receive(db, graph.Delivery(inbound=[note]), now=now)


async def _tap(world: World, channel: str, what: str, turn: dict[str, Any]) -> httpx.Response:
    http = cast(Any, world).http
    lead = _who(world, channel)
    shown = {"channel": channel, "messageId": turn["newestId"]}
    if what == "ai":
        body, path = {**shown, "who": "ai"}, "ai-turn"
    else:
        body, path = {**shown, "what": what, "held": turn["held"]}, "chat-answer"
    done = await http.post(f"{BASE}/leads/{lead}/{path}", json=body, headers=WRITE)
    world.sync()
    return cast(httpx.Response, done)


async def _screen(world: World, channel: str) -> dict[str, Any]:
    shown = await cast(Any, world).http.get(f"{BASE}/leads/{_who(world, channel)}/ai")
    assert shown.status_code == 200, shown.text
    return cast(dict[str, Any], shown.json()["turns"][channel])


# ----- what the teammate had read --------------------------------------------------------------


@pytest.mark.parametrize("channel", CHANNELS)
@pytest.mark.parametrize("first", [FIRM, SOFT])
@pytest.mark.parametrize("then", [FIRM, SOFT, "STOP", "Is parking covered?"])
def test_a_tap_on_an_old_screen_lifts_nothing(
    postgres_harness: Fixture,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    channel: str,
    first: str,
    then: str,
) -> None:
    async def story(world: World) -> None:
        await world.writes(channel, first)
        old = await _screen(world, channel)
        assert old["rests"] and old["held"]
        await world.writes(channel, then)
        before = await _standing(world, _who(world, channel), channel)
        late = await _tap(world, channel, "go_on", old)
        assert late.status_code == 409 and late.json()["detail"] == gate.WROTE_AGAIN
        assert await _standing(world, _who(world, channel), channel) == before
        if before in ("firm", "rests"):
            given = await _tap(world, channel, "ai", old)
            assert given.status_code == 409, given.text
            assert await _standing(world, _who(world, channel), channel) == before
            # Read, and tapped once more: now it goes on.
            done = await _tap(world, channel, "go_on", await _screen(world, channel))
            assert done.status_code == 200 and not done.json()["turns"][channel]["rests"]
            assert await _standing(world, _who(world, channel), channel) is None

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_tap_without_a_name_lifts_nothing(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        for text in (FIRM, SOFT):
            await world.writes("whatsapp", text)
            shown = await _screen(world, "whatsapp")
            for missing in ({"newestId": None}, {"held": None}):
                done = await _tap(world, "whatsapp", "go_on", {**shown, **missing})
                assert done.status_code == 409, missing
            assert (await _screen(world, "whatsapp"))["rests"]
            assert (await _tap(world, "whatsapp", "go_on", shown)).status_code == 200
            # The same tap twice changes nothing more.
            assert (await _tap(world, "whatsapp", "go_on", shown)).status_code == 200
            assert not (await _screen(world, "whatsapp"))["rests"]

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_an_answer_lifts_only_what_its_writer_had_read(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        asha = world.ids.asha
        await world.writes("whatsapp", "Is parking covered?")
        async with world.setup.sessions() as db:
            seen = await _on_screen(db, asha)
        await world.writes("whatsapp", SOFT)
        world.later(minutes=1)
        await _by_hand(world, "Yes, it is", seen=seen)
        assert await _standing(world, asha, "whatsapp") == "rests"
        await _by_hand(world, "Sorry, which one do you mean?")
        assert await _standing(world, asha, "whatsapp") is None

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_what_they_wrote_on_another_channel_waits_until_it_is_read_there(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        asha, ravi = world.ids.asha, world.ids.ravi
        await world.writes("messenger", FIRM)
        async with world.setup.sessions() as db, db.begin():  # they are one person
            for table in (LeadSocialMessage, LeadEvent):
                await db.execute(
                    update(cast(Any, table)).where(table.lead_id == ravi).values(lead_id=asha)
                )
        await world.writes("whatsapp", FIRM)

        async def tap(channel: str) -> brain.Turn:
            async with world.setup.sessions() as db, db.begin():
                lead = await _lead(world, db, asha)
                desk = world.desk(db, world.ids.seller, "member")
                shown = await gate.turn(db, lead, channel, world.now)
                await gate.go_on(desk, lead, channel, message_id=shown.newest_id, held=shown.held)
                return await gate.turn(db, lead, channel, world.now)

        world.later(minutes=1)
        assert (await tap("whatsapp")).rests
        world.later(minutes=1)
        assert not (await tap("messenger")).rests
        for channel in CHANNELS:
            assert await _standing(world, asha, channel) is None

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("then", ["STOP", FIRM])
def test_a_noted_yes_answers_only_the_no_that_was_shown(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, then: str
) -> None:
    async def story(world: World) -> None:
        lead = world.ids.asha

        async def shows() -> datetime | None:
            async with world.setup.sessions() as db:
                desk = world.desk(db, world.ids.seller, "member")
                return (await whatsapp.conversation(desk, lead)).said_no_at

        async def note(no_at: datetime | None) -> None:
            async with world.setup.sessions() as db, db.begin():
                await whatsapp.record_opt_in(
                    world.desk(db, world.ids.seller, "member"),
                    lead,
                    command_id=uuid4(),
                    agreed=True,
                    how="Rang us today and said yes",
                    shown=True,
                    no_at=no_at,
                )

        await world.writes("whatsapp", "STOP")
        shown = await shows()
        assert shown is not None
        await world.writes("whatsapp", "START")
        await world.writes("whatsapp", then)
        for old in (shown, None):
            with pytest.raises(DeskError) as refused:
                await note(old)
            assert refused.value.status == 409
        assert await _standing(world, lead, "whatsapp") is not None
        world.later(minutes=1)
        await note(await shows())
        assert await _standing(world, lead, "whatsapp") is None

    live(postgres_harness, tmp_path, monkeypatch, story)


# ----- a stop that is settled after their yes ---------------------------------------------------


@pytest.mark.parametrize("channel", CHANNELS)
@pytest.mark.parametrize("text", ["STOP", FIRM, SOFT, "msg mat karo, call karo"])
def test_a_yes_before_the_stop_is_settled_stands(
    postgres_harness: Fixture,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    channel: str,
    text: str,
) -> None:
    async def story(world: World) -> None:
        lead = _who(world, channel)
        await world.writes(channel, text)
        await world.writes(channel, "START")
        await world.tick()  # only now the runner comes to the stop
        world.later(minutes=2)
        await world.tick()
        assert await _standing(world, lead, channel) is None
        for row in await world.rows():
            assert row.outcome != "opted_out" and row.reason != brain.MAY_STOP
        assert not any("no more messages" in str(one.body) for one in await world.bell())
        # Said again, it counts again.
        await world.writes(channel, "STOP")
        await world.tick()
        assert await _standing(world, lead, channel) == "stop"

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("channel", CHANNELS)
def test_the_same_stop_settled_twice_is_one(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, channel: str
) -> None:
    async def story(world: World) -> None:
        who = _who(world, channel)

        async def again() -> tuple[bool, int]:
            async with world.setup.sessions() as db, db.begin():
                row = await db.scalar(select(LeadAiReply).order_by(LeadAiReply.created_at).limit(1))
                assert row is not None
                kept = (row.outcome, row.reason)
                lead = await _lead(world, db, who)
                stopped = await service.record_stop(db, lead, row, world.now)
                row.outcome, row.reason = kept
                lines = await db.scalars(
                    select(LeadEvent.id).where(LeadEvent.lead_id == who, LeadEvent.kind == "edited")
                )
                return stopped, len(lines.all())

        await world.writes(channel, "STOP")
        await world.tick()
        world.later(minutes=5)
        first, lines = await again()
        assert first and (await again()) == (True, lines)
        assert await _standing(world, who, channel) == "stop"
        await world.writes(channel, "START")
        world.later(minutes=5)
        assert await again() == (False, lines + 1)  # that one line is their yes
        assert await again() == (False, lines + 1)
        assert await _standing(world, who, channel) is None

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("channel", CHANNELS)
@pytest.mark.parametrize("stop", ["STOP", FIRM])
def test_what_they_wrote_last_counts_however_late_it_comes(
    postgres_harness: Fixture,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    channel: str,
    stop: str,
) -> None:
    async def story(world: World) -> None:
        who = _who(world, channel)
        word = "stop" if stop == "STOP" else "firm"
        early = world.now
        world.later(minutes=1)
        await world.writes(channel, "START")
        world.later(seconds=5)
        await _writes_at(world, channel, stop, early)  # it says: from before their yes
        assert await _standing(world, who, channel) == "firm"
        await world.tick()
        assert await _standing(world, who, channel) == "firm"
        assert (await _turn(world, channel)).rests and len(await world.bell()) > 0
        done = await _tap(world, channel, "go_on", await _screen(world, channel))
        assert done.status_code == 200, done.text  # a person read which of them counts
        assert await _standing(world, who, channel) is None
        between = world.now
        world.later(minutes=1)
        await world.writes(channel, stop)
        world.later(seconds=5)
        await _writes_at(world, channel, "START", between)  # from before their stop
        await world.tick()
        assert await _standing(world, who, channel) == word
        await world.writes(channel, "START")
        assert await _standing(world, who, channel) is None

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("channel", CHANNELS)
@pytest.mark.parametrize("stop", ["STOP", FIRM])
@pytest.mark.parametrize("clock", ["yes ahead 20 s", "yes ahead 1 h", "stop behind", "stop 1970"])
def test_a_wrong_clock_passes_over_no_stop(
    postgres_harness: Fixture,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    channel: str,
    stop: str,
    clock: str,
) -> None:
    async def story(world: World) -> None:
        who = _who(world, channel)
        ahead = {"yes ahead 20 s": timedelta(seconds=20), "yes ahead 1 h": timedelta(hours=1)}
        await _writes_at(world, channel, "START", world.now + ahead.get(clock, timedelta()))
        world.later(seconds=5)
        behind = {
            "stop behind": world.now - timedelta(hours=2),
            "stop 1970": datetime.fromtimestamp(0, UTC),
        }
        await _writes_at(world, channel, stop, behind.get(clock, world.now))
        plain = stop == "STOP" and clock in ahead
        for _ in range(2):  # at once, and after the runner came to it
            assert await _standing(world, who, channel) == ("stop" if plain else "firm")
            world.later(minutes=1)
            await world.tick()
        turn = await _turn(world, channel)
        assert turn.rests is not plain and (plain or len(await world.bell()) > 0)
        assert _sent(channel) == [] and await world.fixed() == 0
        # A yes that really comes after it counts.
        world.later(minutes=1)
        await world.writes(channel, "START")
        assert await _standing(world, who, channel) is None

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("channel", CHANNELS)
def test_an_old_doubt_that_comes_after_a_yes_rests_until_it_is_read(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, channel: str
) -> None:
    async def story(world: World) -> None:
        early = world.now
        world.later(minutes=1)
        await world.writes(channel, "START")
        world.later(seconds=5)
        await _writes_at(world, channel, SOFT, early)
        assert await _standing(world, _who(world, channel), channel) == "rests"
        await world.tick()
        assert await _standing(world, _who(world, channel), channel) == "rests"

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("ahead", [300, 5000])
@pytest.mark.parametrize("stop", ["STOP", FIRM, SOFT])
def test_a_yes_noted_while_the_stop_was_on_its_way_does_not_pass_over_it(
    postgres_harness: Fixture,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    stop: str,
    ahead: int,
) -> None:
    async def story(world: World) -> None:
        lead, looked = world.ids.asha, world.now.replace(microsecond=0)
        async with world.setup.sessions() as db, db.begin():
            desk = world.desk(db, world.ids.seller, "member")
            desk.now = looked + timedelta(milliseconds=ahead)
            await whatsapp.record_opt_in(
                desk, lead, command_id=uuid4(), agreed=True, how="Said yes on a call"
            )
        await _writes_at(world, "whatsapp", stop, looked, read=looked)
        # In one and the same second the stop is the later one, and as plain as it was said.
        kept = {"STOP": "stop" if ahead == 300 else "firm", FIRM: "firm", SOFT: "rests"}
        assert await _standing(world, lead, "whatsapp") == kept[stop]

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_an_old_yes_does_not_lift_the_stop_of_an_outside_tool(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        lead, early = world.ids.asha, world.now
        world.later(minutes=5)
        async with world.setup.sessions() as db, db.begin():
            desk = world.desk(db, world.ids.me, "admin")
            who = await _lead(world, db)
            assert await outreach.record_opt_out(desk, who, "whatsapp", "Said stop (a tool)")
        world.later(seconds=5)
        await _writes_at(world, "whatsapp", "START", early)
        assert await _standing(world, lead, "whatsapp") == "stop"
        await world.writes("whatsapp", "START")
        assert await _standing(world, lead, "whatsapp") is None

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("channel", CHANNELS)
def test_a_message_from_the_future_was_written_when_it_came(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, channel: str
) -> None:
    async def story(world: World) -> None:
        # A stop whose clock is ahead holds nobody after their next yes.
        await _writes_at(world, channel, "STOP", world.now + timedelta(hours=1))
        assert await _standing(world, _who(world, channel), channel) == "stop"
        world.later(minutes=10)
        await world.writes(channel, "START")
        assert await _standing(world, _who(world, channel), channel) is None
        await world.tick()
        assert await _standing(world, _who(world, channel), channel) is None

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("old", ["stale", "none"])
def test_a_noted_yes_lifts_no_doubt_that_was_not_shown(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, old: str
) -> None:
    async def story(world: World) -> None:
        lead = world.ids.asha

        async def note(no_at: datetime | None) -> None:
            async with world.setup.sessions() as db, db.begin():
                await whatsapp.record_opt_in(
                    world.desk(db, world.ids.seller, "member"),
                    lead,
                    command_id=uuid4(),
                    agreed=True,
                    how="Rang us today and said yes",
                    shown=True,
                    no_at=no_at,
                )

        await world.writes("whatsapp", SOFT)
        world.later(minutes=1)
        with pytest.raises(DeskError) as refused:
            await note(world.now - timedelta(days=9) if old == "stale" else None)
        assert (refused.value.status, str(refused.value)) == (409, gate.WROTE_AGAIN)
        assert await _standing(world, lead, "whatsapp") == "rests"
        async with world.setup.sessions() as db:
            desk = world.desk(db, world.ids.seller, "member")
            shown = (await whatsapp.conversation(desk, lead)).said_no_at
        assert shown is not None
        await note(shown)
        assert await _standing(world, lead, "whatsapp") is None

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_the_runner_calls_nobody_for_a_doubt_that_was_read(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.writes("whatsapp", FIRM)
        async with world.setup.sessions() as db, db.begin():
            lead = await _lead(world, db)
            shown = await gate.turn(db, lead, "whatsapp", world.now)
            desk = world.desk(db, world.ids.seller, "member")
            world.later(seconds=5)
            desk.now = world.now
            await gate.go_on(desk, lead, "whatsapp", message_id=shown.newest_id, held=shown.held)
        async with httpx.AsyncClient() as client:
            await runner.tick(world.setup.sessions, client, now=world.now)
        assert await _standing(world, world.ids.asha, "whatsapp") is None
        assert await world.bell() == []

    live(postgres_harness, tmp_path, monkeypatch, story)


# ----- stops from before a longer message had its own strength ----------------------------------


@pytest.mark.parametrize("channel", CHANNELS)
@pytest.mark.parametrize("text", ["wrong number hai bhai message mat karo", FIRM])
def test_a_stop_an_earlier_version_kept_waits_for_nobody(
    postgres_harness: Fixture,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    channel: str,
    text: str,
) -> None:
    async def story(world: World) -> None:
        who = _who(world, channel)
        await world.writes(channel, text)
        async with world.setup.sessions() as db, db.begin():
            # As it wrote it: the plain line, with no word of which message it was.
            for one in (
                await db.scalars(
                    select(LeadEvent).where(LeadEvent.lead_id == who, LeadEvent.kind == "edited")
                )
            ).all():
                kept = ("whatsapp_opt_in", "outreach_opt_out", "said", "how")
                one.data = {key: value for key, value in one.data.items() if key in kept}
        world.later(hours=3)
        turn = await _turn(world, channel)
        assert (turn.state, turn.why, turn.rests) == ("quiet", "opt_out", False)
        assert await _standing(world, who, channel) == "stop"
        await world.tick()
        assert _sent(channel) == []
        assert (await _turn(world, channel)).state == "quiet"

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_nobody_writes_a_stop_away_on_an_old_screen(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.writes("whatsapp", SOFT)
        async with world.setup.sessions() as db:
            seen = await _on_screen(db, world.ids.asha)
        await world.writes("whatsapp", "STOP")
        with pytest.raises(DeskError):
            await _by_hand(world, seen=seen)
        assert await _standing(world, world.ids.asha, "whatsapp") == "stop"

    live(postgres_harness, tmp_path, monkeypatch, story)
