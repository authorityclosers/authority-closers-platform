"""A stop only the AI reads rests what is automatic and closes no chat, and who said no to calls
is offered none, by their own words in the chat."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from ac_platform.lead_desk import outreach
from ac_platform.lead_desk.ai_replies import closing, gate, holding
from ac_platform.lead_desk.models import Lead
from ac_platform.lead_desk.whatsapp import inbox as whatsapp
from tests.database.test_ai_replies_closing_postgresql import _model, _ours, _start
from tests.database.test_ai_replies_closing_postgresql import buttons as buttons
from tests.database.test_ai_replies_trust_postgresql import live
from tests.database.test_ai_replies_trust_postgresql import (
    postgres_harness as postgres_harness,  # noqa: PLC0414 - the fixture
)
from tests.database.test_ai_reply_stops_postgresql import reads_twice

Fixture = Any


async def _stopped(world: Any) -> bool:
    async with world.setup.sessions() as db:
        lead = await db.get(Lead, world.ids.asha)
        opted = "whatsapp" in await outreach.opt_outs(db, lead.tenant_id, lead.id)
        assert opted == (await whatsapp.stopped_at(db, lead) is not None)
        return opted


def test_a_stop_only_the_ai_reads_closes_nothing(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await _start(world, trade=None)
        _model(world, handoff=True, reason="stop")
        reads_twice(world)
        await world.writes("whatsapp", "Bas ho gaya ab, itna sab nahi")
        await world.tick()
        assert not await _stopped(world) and await _ours(world) == []  # and no goodbye
        assert len(await world.bell(world.ids.seller)) == 1
        async with world.setup.sessions() as db:
            lead = await db.get(Lead, world.ids.asha)
            assert await gate.rests(db, lead)
            assert not await gate.may_send_fixed(db, lead.id, "whatsapp", world.now)
        # Their next words are no stop: the chat goes on.
        _model(world, reply="Yes, every day.")
        await world.writes("whatsapp", "Is it open on Sunday?")
        await world.tick()
        assert len(await _ours(world)) == 1

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_phone_me_instead_rests_what_is_automatic(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await _start(world, trade=None)
        await world.writes("whatsapp", "msg mat karo, call karo")
        await world.tick()
        assert await _stopped(world) and await _ours(world) == []
        async with world.setup.sessions() as db:
            lead = await db.get(Lead, world.ids.asha)
            assert await gate.standing(db, lead) == "firm"
        [row] = await world.rows()
        assert (row.outcome, row.reason) == ("handoff", "call_only")
        assert len(await world.bell(world.ids.seller)) == 1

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
        assert await _stopped(world)

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_who_wants_no_call_is_offered_none(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await _start(world, trade=None)
        _model(world, reply="Yes, it is ready.", step="offer")
        await world.writes("whatsapp", "Call mat karo, yahi batao. 2 BHK ready hai?")
        await world.tick()
        words = (await _ours(world))[-1].body
        assert words.startswith("Yes, it is ready.") and not closing.is_offer(words)
        _model(world, reply="Good.", step="offer")
        # "Call karo" alone is a person's to do; a yes to a talk gets the times.
        await world.writes("whatsapp", "Ok fine, let's talk")
        await world.tick()
        assert closing.is_offer((await _ours(world))[-1].body)

    live(postgres_harness, tmp_path, monkeypatch, story)
