"""Somebody changes their words, stops, or writes to the other number while the AI is at it: no
answer to the old words leaves, a chat a person has stays with that person, and every answer
that was paid for is counted. Fictional people only; Meta and the model are stand-ins."""

from __future__ import annotations

from dataclasses import replace
from datetime import timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import select

from ac_platform.lead_desk.ai_replies import cli, notices, runner
from ac_platform.lead_desk.models import LeadWhatsAppMessage, LeadWhatsAppNumber
from ac_platform.lead_desk.whatsapp import cloud
from ac_platform.lead_desk.whatsapp import inbox as whatsapp
from tests.database.test_ai_replies_trust_postgresql import BASE, WITH_PRICES, World
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_lead_desk_ai_replies_postgresql import WRITE
from tests.database.test_lead_desk_chat_counts_postgresql import (
    FORM,
    ORDER,
    about,
    arrives,
    in_list,
    words,
)
from tests.database.test_lead_desk_chat_turn_edges_postgresql import old_leads
from tests.database.test_lead_desk_chat_turn_postgresql import phone, play, rings, turn
from tests.database.test_lead_desk_whatsapp_postgresql import CALLER, FakeCloud


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


def says(body: str, wamid: str = "wamid.one") -> dict[str, Any]:
    return {"id": wamid, "type": "text", "text": {"body": body}}


PARKING = says("Is parking covered?")
LIFT = about("edit", "wamid.one", **words("Is the lift working?"))


async def look(world: World) -> None:
    """The API's own tick, without the model's part."""
    async with httpx.AsyncClient() as client:
        await runner.tick(world.setup.sessions, client, now=world.now)


async def think(world: World) -> None:
    await cli.thinking_pass(world.setup.sessions, lambda _: world.model, now=world.now)


def meanwhile(world: World, happens: Any) -> None:
    """``happens`` runs once, while the model thinks about its first question."""
    real = world.model.complete
    done = False

    async def slow(**kwargs: Any) -> Any:
        nonlocal done
        if not done:
            done = True
            await happens()
        return await real(**kwargs)

    cast(Any, world.model).complete = slow


def test_an_answer_to_words_they_changed_never_leaves(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await old_leads(world)
        await arrives(world, PARKING)
        await look(world)
        await think(world)
        paid = [row.cost_inr or Decimal(0) for row in await world.rows()]
        assert [row.outcome for row in await world.rows()] == ["drafted"]
        await arrives(world, LIFT)
        await look(world)
        assert FakeCloud.sent == []
        assert [(r.outcome, r.draft) for r in await world.rows()] == [("queued", None)]
        # The new words get their answer, once, and both askings are counted.
        await think(world)
        await look(world)
        assert "Is the lift working?" in str(world.model.asked[-1])
        assert len(FakeCloud.sent) == 1
        rows = await world.rows()
        assert [row.outcome for row in rows] == ["sent"]
        assert len(world.model.asked) == 2
        assert paid[0] > 0 and rows[0].cost_inr == 2 * paid[0]

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_words_changed_while_the_model_thinks_are_asked_again(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await old_leads(world)
        await arrives(world, PARKING)
        await look(world)
        meanwhile(world, lambda: arrives(world, LIFT))
        await think(world)
        await look(world)
        assert FakeCloud.sent == []
        assert [(r.outcome, r.reason) for r in await world.rows()] == [("queued", None)]
        await think(world)
        await look(world)
        assert "Is the lift working?" in str(world.model.asked[-1])
        assert len(FakeCloud.sent) == 1

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_draft_of_the_old_words_is_not_offered(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await old_leads(world)
        await world.configure(replace(WITH_PRICES, mode="auto"))
        await arrives(world, says("What is the price of a 3 BHK?"))
        await world.tick()
        assert [(r.reason, bool(r.draft)) for r in await world.rows()] == [("price", True)]
        await arrives(world, about("edit", "wamid.one", **words("What is the price of a 2 BHK?")))
        got = await cast(Any, world).http.post(
            f"{BASE}/leads/{world.ids.asha}/ai-draft", json={"channel": "whatsapp"}, headers=WRITE
        )
        assert got.json()["status"] == "queued"

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_model_that_answers_too_late_leaves_the_chat_with_a_person(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await old_leads(world)
        await phone(world, world.ids.seller)
        await arrives(world, PARKING)
        await look(world)

        async def time_goes_by() -> None:
            world.later(minutes=11)
            await look(world)

        meanwhile(world, time_goes_by)
        await think(world)
        row = (await world.rows())[0]
        assert (row.outcome, row.reason) == ("handoff", "late")
        assert row.cost_inr is not None and row.cost_inr > 0  # paid all the same
        world.later(minutes=30)
        await look(world)
        assert (await turn(world)).state == "waiting_for_person" and await in_list(world)
        assert FakeCloud.sent == []

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_no_model_is_asked_for_a_chat_a_person_has_by_then(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two in one pass: the first takes long, and the second goes to a person meanwhile."""

    async def story(world: World) -> None:
        await old_leads(world)
        await arrives(world, PARKING)
        await world.writes("messenger", "Is there a garden?")
        await look(world)

        async def time_goes_by() -> None:
            world.later(minutes=11)
            await look(world)

        meanwhile(world, time_goes_by)
        await think(world)
        assert len(world.model.asked) == 1
        assert {row.outcome for row in await world.rows()} == {"handoff"}

    play(postgres_harness, tmp_path, monkeypatch, story)


STOP_BY_ID = {
    "id": "wamid.stop",
    "type": "interactive",
    "interactive": {"type": "button_reply", "button_reply": {"id": "stop", "title": "No thanks"}},
}


@pytest.mark.parametrize("draft", [False, True])
def test_a_button_that_stops_by_its_id_is_as_quiet_as_the_word(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, draft: bool
) -> None:
    async def story(world: World) -> None:
        await old_leads(world)
        await phone(world, world.ids.seller)
        if draft:
            await arrives(world, PARKING)
            await look(world)
            await think(world)
        await arrives(world, STOP_BY_ID)
        heard = await rings(world)
        await world.tick()
        await world.tick()
        heard += await rings(world)
        assert FakeCloud.sent == []  # nothing is sent after it, as after the word
        assert (await turn(world)).state == "quiet" and not await in_list(world)
        assert heard == [] and await world.bell() == []

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_the_answer_goes_from_the_number_they_wrote_to(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await old_leads(world)
        cfg = cloud.config()
        assert cfg is not None
        async with world.setup.sessions() as db, db.begin():
            first = await db.scalar(select(LeadWhatsAppNumber))
            assert first is not None
            same = {c.key: getattr(first, c.key) for c in LeadWhatsAppNumber.__table__.columns}
            other = {
                "id": uuid4(),
                "phone_number_id": "10002",
                "display_number": "+91 80000 00002",
                "token": cloud.seal(cfg, "fake-two", phone_number_id="10002", what="token"),
                "created_at": first.created_at + timedelta(seconds=1),
            }
            db.add(LeadWhatsAppNumber(**{**same, **other}))
        came_from: list[str] = []

        async def leaves(self: Any, phone_number_id: str, *args: Any, **kwargs: Any) -> str:
            came_from.append(phone_number_id)
            return "wamid.out.two"

        monkeypatch.setattr(FakeCloud, "send_text", leaves)
        world.later(seconds=1)
        value = {
            "metadata": {"phone_number_id": "10002"},
            "messages": [{"timestamp": str(int(world.now.timestamp())), "from": CALLER, **PARKING}],
        }
        entry = {"id": "1", "changes": [{"field": "messages", "value": value}]}
        delivery = cloud.parse({"object": "whatsapp_business_account", "entry": [entry]})
        async with world.setup.sessions() as db, db.begin():
            await whatsapp.receive(db, delivery, now=world.now)
        await world.tick()
        async with world.setup.sessions() as db:
            gone = await db.scalar(
                select(LeadWhatsAppNumber.phone_number_id)
                .join(LeadWhatsAppMessage, LeadWhatsAppMessage.number_id == LeadWhatsAppNumber.id)
                .where(LeadWhatsAppMessage.auto == "ai_reply")
            )
        assert (came_from, gone) == (["10002"], "10002")

    play(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("hours", [0, 30])
def test_a_reaction_on_another_number_does_not_move_the_answer(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, hours: int
) -> None:
    async def story(world: World) -> None:
        await old_leads(world)
        cfg = cloud.config()
        assert cfg is not None
        world.now -= timedelta(days=3)
        async with world.setup.sessions() as db, db.begin():
            first = await db.scalar(select(LeadWhatsAppNumber))
            assert first is not None
            same = {c.key: getattr(first, c.key) for c in LeadWhatsAppNumber.__table__.columns}
            other = {
                "id": uuid4(),
                "phone_number_id": "10002",
                "display_number": "+91 80000 00002",
                "token": cloud.seal(cfg, "fake-two", phone_number_id="10002", what="token"),
                "created_at": first.created_at + timedelta(seconds=1),
            }
            db.add(LeadWhatsAppNumber(**{**same, **other}))

        async def to(number: str, one: dict[str, Any]) -> None:
            world.later(seconds=1)
            message = {"timestamp": str(int(world.now.timestamp())), "from": CALLER, **one}
            value = {"metadata": {"phone_number_id": number}, "messages": [message]}
            entry = {"id": "1", "changes": [{"field": "messages", "value": value}]}
            delivery = cloud.parse({"object": "whatsapp_business_account", "entry": [entry]})
            async with world.setup.sessions() as db, db.begin():
                await whatsapp.receive(db, delivery, now=world.now)

        heart = {"message_id": "wamid.zero", "emoji": "❤️"}
        await to("10002", PARKING)
        world.later(hours=hours)
        await to("10001", {"id": "wamid.heart", "type": "reaction", "reaction": heart})
        async with world.setup.sessions() as db:
            chat = await whatsapp.conversation(
                world.desk(db, world.ids.seller, "member"), world.ids.asha
            )
        # Once the day of their question is over, only where they reacted is still open.
        assert chat.numbers[0].phone_number_id == ("10001" if hours else "10002")
        assert cloud.window_open(chat.last_inbound, world.now)

    play(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("sort", ["order", "form"])
def test_the_bell_says_what_came(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, sort: str
) -> None:
    async def story(world: World) -> None:
        await old_leads(world)
        await phone(world, world.ids.seller)
        await arrives(world, PARKING)
        await look(world)
        await think(world)
        await arrives(world, ORDER if sort == "order" else FORM)
        await look(world)
        assert [line.body for line in await world.bell()] == [notices.WORDS[sort]]
        assert FakeCloud.sent == []

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_every_reason_only_a_person_answers_has_its_own_words() -> None:
    from ac_platform.lead_desk.ai_replies import brain

    assert [why for why in brain.ONLY_A_PERSON if why not in notices.WORDS] == []
