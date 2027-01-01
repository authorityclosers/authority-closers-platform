"""The company's rule "ask before calling" beside the AI that leads a chat: a stop stays a stop,
who said no to calls is offered none, and a time they pick is their own yes. While the rule is off
nothing of it is written or asked."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select

from ac_platform.lead_desk import permission
from ac_platform.lead_desk.ai_replies import closing, gate, holding
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadEvent
from ac_platform.lead_desk.store import DeskError
from ac_platform.lead_desk.whatsapp import inbox as whatsapp
from tests.database.test_ai_replies_closing_postgresql import _line, _model, _ours, _start, _taps
from tests.database.test_ai_replies_closing_postgresql import buttons as buttons
from tests.database.test_ai_replies_trust_postgresql import live
from tests.database.test_ai_replies_trust_postgresql import (
    postgres_harness as postgres_harness,  # noqa: PLC0414 - the fixture
)

Fixture = Any


async def _rule(world: Any, on: bool) -> None:
    async with world.setup.sessions() as db, db.begin():
        row = await db.scalar(select(LeadDeskSettings))
        row.config = {**row.config, permission.KEY: {"on": on, "calls": "only_yes"}}


async def _states(world: Any) -> tuple[str, str]:
    async with world.setup.sessions() as db:
        lead = await db.get(Lead, world.ids.asha)
        return (await permission.states(db, lead.tenant_id, [lead]))[lead.id]


async def _permits(world: Any) -> list[LeadEvent]:
    async with world.setup.sessions() as db:
        rows = await db.scalars(select(LeadEvent).where(LeadEvent.lead_id == world.ids.asha))
        return [row for row in rows if permission.CALL in (row.data or {})]


async def _says_of_calls(world: Any, state: str) -> None:
    async with world.setup.sessions() as db, db.begin():
        lead = await db.get(Lead, world.ids.asha)
        desk = gate._desk(db, lead, world.now)
        data = permission._data(lead, "call", state, "On the phone", world.now.date())  # type: ignore[arg-type]
        desk._event(lead, "edited", data, actor=lead.owner_person_id)


@pytest.mark.parametrize("on", [True, False])
def test_a_time_they_pick_is_their_yes_to_that_call(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, on: bool
) -> None:
    async def story(world: Any) -> None:
        await _start(world, trade=None)
        await _rule(world, on)
        _model(world, reply="Sure.", step="offer")
        await world.writes("whatsapp", "Is the 2 BHK ready to move in?")
        await world.tick()
        step = closing.load({**await _line(world, "offered"), "does": "offer"})
        assert step is not None and (await _states(world))[0] == "not_asked"
        await _taps(world, step.times[0])
        await world.tick()
        assert (await _ours(world))[-1].body.startswith("Done. We call you on ")
        assert (await _states(world))[0] == ("yes" if on else "not_asked")
        assert len(await _permits(world)) == on

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("on", [True, False])
def test_who_said_no_to_calls_is_offered_none(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, on: bool
) -> None:
    async def story(world: Any) -> None:
        await _start(world, trade=None)
        await _rule(world, on)
        await _says_of_calls(world, "no")
        _model(world, reply="Yes, it is ready.", step="offer")
        await world.writes("whatsapp", "Is the 2 BHK ready to move in?")
        await world.tick()
        words = (await _ours(world))[-1].body
        assert words.startswith("Yes, it is ready.") and closing.is_offer(words) is not on

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("on", [True, False])
def test_a_stop_the_ai_reads_rests_and_one_in_their_words_is_theirs(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, on: bool
) -> None:
    async def story(world: Any) -> None:
        await _start(world, trade=None)
        await _rule(world, on)
        _model(world, handoff=True, reason="stop")
        await world.writes("whatsapp", "Bas ho gaya ab, itna sab nahi")
        await world.tick()
        # No reading of a model ends a chat: what is automatic rests, and a person reads it.
        sent = len(await _ours(world))
        async with world.setup.sessions() as db, db.begin():
            lead = await db.get(Lead, world.ids.asha)
            assert await gate.standing(db, lead) == "rests"
            await permission.keep_stop(gate._desk(db, lead, world.now), lead)
        assert (await _states(world))[1] == "yes"
        await world.writes("whatsapp", "Bas ho gaya ab, please stop messaging me")
        await world.tick()
        assert (await _states(world))[1] == "stop"
        assert len(await _ours(world)) == sent
        async with world.setup.sessions() as db, db.begin():
            lead = await db.get(Lead, world.ids.asha)
            desk = gate._desk(db, lead, world.now)
            if on:  # nobody but they takes it back
                with pytest.raises(DeskError, match="asked to stop"):
                    await permission.keep_stop(desk, lead)
            else:
                await permission.keep_stop(desk, lead)
        _model(world, reply="Yes, every day.")
        await world.writes("whatsapp", "Is it open on Sunday?")
        await world.tick()
        assert len(await _ours(world)) == sent
        await world.writes("whatsapp", "START")
        await world.tick()
        assert (await _states(world))[1] == "yes"

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_phone_me_instead_is_a_stop_here_and_a_yes_there(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await _start(world, trade=None)
        await _rule(world, True)
        await world.writes("whatsapp", "msg mat karo, call karo")
        await world.tick()
        assert await _states(world) == ("yes", "stop")
        # A stop to calls is not taken back by that.
        await _says_of_calls(world, "stop")
        assert (await _states(world))[0] == "stop"

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_no_to_shall_we_keep_writing_is_kept_as_a_stop(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await _start(world, trade=None)
        _model(world, reply=f"Theek hai. {holding.keep_writing('hinglish')}")
        await world.writes("whatsapp", "Dabba kal se band karna, gaon ja rahe hai")
        await world.tick()
        assert holding.asked_to_keep_writing((await _ours(world))[-1].body)
        await world.writes("whatsapp", "nahi")
        await world.tick()
        assert (await _states(world))[1] == "stop"
        async with world.setup.sessions() as db:
            lead = await db.get(Lead, world.ids.asha)
            assert await whatsapp.stopped_at(db, lead) is not None

    live(postgres_harness, tmp_path, monkeypatch, story)
