"""What counts as a message of theirs, for the turn, the AI, the list and every notice.

An edit, a delete, a new number and what Meta doesn't name ring nobody, are answered by
nobody and keep nobody waiting. Disposable loopback PostgreSQL, fictional people only; Meta
and the model are stand-ins.
"""

from __future__ import annotations

from datetime import timedelta
from pathlib import Path
from typing import Any, cast

import pytest
from sqlalchemy import select, update

from ac_platform.lead_desk import chat_push
from ac_platform.lead_desk.chats import reads, waiting
from ac_platform.lead_desk.models import Lead, LeadWhatsAppMessage
from ac_platform.lead_desk.whatsapp import cloud
from ac_platform.lead_desk.whatsapp import inbox as whatsapp
from tests.database.test_ai_replies_trust_postgresql import NUMBER, World
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_lead_desk_chat_turn_edges_postgresql import old_leads, settings
from tests.database.test_lead_desk_chat_turn_postgresql import phone, play, rings, turn
from tests.database.test_lead_desk_whatsapp_postgresql import CALLER, FakeCloud

Fixture = Any


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


async def arrives(world: World, *messages: dict[str, Any]) -> whatsapp.Received:
    """One delivery as Meta sends it, a second later than the one before."""
    world.later(seconds=1)
    stamp = str(int(world.now.timestamp()))
    value = {
        "metadata": {"phone_number_id": NUMBER},
        "messages": [{"timestamp": stamp, "from": CALLER, **one} for one in messages],
    }
    payload = {
        "object": "whatsapp_business_account",
        "entry": [{"id": "1", "changes": [{"field": "messages", "value": value}]}],
    }
    async with world.setup.sessions() as db, db.begin():
        return await whatsapp.receive(db, cloud.parse(payload), now=world.now)


def about(kind: str, target: str, **more: Any) -> dict[str, Any]:
    return {
        "id": f"wamid.{kind}.{target}",
        "type": kind,
        kind: {"original_message_id": target, **more},
    }


def words(body: str) -> dict[str, Any]:
    return {"message": {"type": "text", "text": {"body": body}}}


NOTHING = {
    "an edit of a message we never had": about("edit", "wamid.gone", **words("From before")),
    "a delete of a message we never had": about("revoke", "wamid.gone"),
    "a new number": {
        "id": "wamid.sys",
        "type": "system",
        "system": {"type": "user_changed_number", "wa_id": "919000000099"},
    },
    "something Meta doesn't name": {"id": "wamid.uns", "type": "unsupported"},
}


async def in_list(world: World) -> bool:
    """Whether the list says that this chat needs somebody."""
    async with world.setup.sessions() as db:
        desk = world.desk(db, world.ids.seller, "member")
        found = await waiting.turns(desk, [(world.ids.asha, "whatsapp")], days=30)
        return any(one.state in waiting.NEEDS_A_PERSON for one in found.values())


@pytest.mark.parametrize("ai", ["auto", "off"])
def test_what_is_no_message_of_theirs_counts_for_nothing(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, ai: str
) -> None:
    async def story(world: World) -> None:
        await old_leads(world)
        await phone(world, world.ids.seller, world.ids.me)
        if ai == "off":
            await settings(world, ai_replies={"mode": "off"})
        for what, one in NOTHING.items():
            await arrives(world, one)
            assert (await turn(world)).state == "quiet", what
            assert await rings(world) == [], what
            await world.tick()
            world.later(minutes=6)
            assert await rings(world) == [], what
            assert not await in_list(world), what
        assert FakeCloud.sent == [] and world.model.asked == [] and await world.rows() == []

    play(postgres_harness, tmp_path, monkeypatch, story)


ORDER = {
    "id": "wamid.order",
    "type": "order",
    "order": {"product_items": [{"product_retailer_id": "CHAIR-1", "quantity": 2}]},
}
FORM = {
    "id": "wamid.form",
    "type": "interactive",
    "interactive": {"type": "nfm_reply", "nfm_reply": {"response_json": '{"visit_day": "Monday"}'}},
}


@pytest.mark.parametrize(
    ("one", "why", "said", "note"),
    [
        (ORDER, "order", "2 × CHAIR-1", "an order"),
        (FORM, "form", "Visit day: Monday", "their form's answers"),
    ],
)
def test_an_order_and_a_forms_answers_wait_for_a_person_at_once(
    postgres_harness: Fixture,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    one: dict[str, Any],
    why: str,
    said: str,
    note: str,
) -> None:
    async def story(world: World) -> None:
        await old_leads(world)
        await phone(world, world.ids.seller)
        await arrives(world, one)
        now_is = await turn(world)
        assert (now_is.state, now_is.why) == ("waiting_for_person", why)
        assert await rings(world) == [world.ids.seller]
        assert await in_list(world)
        async with world.setup.sessions() as db:
            desk = world.desk(db, world.ids.seller, "member")
            told = await chat_push.words(desk, world.ids.asha, now=world.now)
            assert told is not None and said in told.body and note in told.body
            assert list((await reads.unread(desk)).values()) == [1]
        # What they type after it still goes to the person who has the order.
        await arrives(
            world, {"id": "wamid.more", "type": "text", "text": {"body": "Is it in stock?"}}
        )
        assert (await turn(world)).why == why
        await world.tick()
        assert world.model.asked == [] and FakeCloud.sent == []

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_message_they_took_back_waits_for_nobody_and_rings_no_more(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await old_leads(world)
        await settings(world, ai_replies={"mode": "off"})
        await phone(world, world.ids.seller)
        text = {"type": "text", "text": {"body": "Is parking covered?"}}
        await arrives(world, {"id": "wamid.one", **text})
        assert await rings(world) == [world.ids.seller]
        assert await in_list(world)

        # Other words, the same message: it still waits once, and says what they mean now.
        await arrives(world, about("edit", "wamid.one", **words("Is the lift working?")))
        assert (await turn(world)).said == "Is the lift working?"
        assert await rings(world, minutes=1) == []

        await arrives(world, about("revoke", "wamid.one"))
        assert (await turn(world)).state == "quiet"
        assert not await in_list(world)
        assert await rings(world, minutes=6) == []
        async with world.setup.sessions() as db:
            desk = world.desk(db, world.ids.seller, "member")
            said = await chat_push.words(desk, world.ids.asha, now=world.now)
        assert said is None or "lift" not in said.body

        # Taken back before anybody heard of it: nothing was ever there.
        await arrives(world, {"id": "wamid.two", **text}, about("revoke", "wamid.two"))
        assert await rings(world) == []

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_somebody_whose_number_is_hidden_waits_for_a_person_at_once(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await phone(world, world.ids.seller)
        await world.writes("whatsapp", "Is parking covered?")
        # The same chat under the stand-in for a number we don't have.
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(Lead).values(phone=None))
            await db.execute(update(LeadWhatsAppMessage).values(wa_id="0123456789"))
            await db.execute(update(Lead).values(created_at=world.now - timedelta(days=5)))
        now_is = await turn(world)
        assert (now_is.state, now_is.why) == ("waiting_for_person", "no_number")
        await world.tick()
        assert world.model.asked == [] and FakeCloud.sent == []
        assert await rings(world) == [world.ids.seller]
        async with world.setup.sessions() as db:
            assert await db.scalar(select(LeadWhatsAppMessage.id)) is not None

    play(postgres_harness, tmp_path, monkeypatch, story)
