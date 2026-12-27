"""Somebody changes or takes back a message after it was answered, or one of several an answer
was written for: a person hears of it once, and nothing written for the old words leaves.
Fictional people only; Meta and the model are stand-ins."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import replace
from datetime import timedelta
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

import pytest
from sqlalchemy import update

from ac_platform.lead_desk.ai_replies import gate, runner
from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.models import Lead
from tests.database.test_ai_replies_trust_postgresql import BASE, WITH_PRICES, World
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_lead_desk_ai_replies_postgresql import WRITE
from tests.database.test_lead_desk_chat_changed_words_postgresql import (
    LIFT,
    PARKING,
    look,
    meanwhile,
    says,
    think,
)
from tests.database.test_lead_desk_chat_counts_postgresql import about, arrives, in_list, words
from tests.database.test_lead_desk_chat_turn_edges_postgresql import (
    NIGHT,
    old_leads,
    seller_sends,
    settings,
)
from tests.database.test_lead_desk_chat_turn_postgresql import SUGGEST, phone, play, rings, turn
from tests.database.test_lead_desk_chat_turn_postgresql import words as push_words
from tests.database.test_lead_desk_whatsapp_postgresql import FakeCloud

Story = Callable[[World], Awaitable[None]]
CHANGED = "They changed a message after it was answered. Please read it again."
SOON = says("Please tell me soon", "wamid.two")
GONE = about("revoke", "wamid.one")


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


@pytest.fixture
def run(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Callable[[Story], None]:
    def go(story: Story) -> None:
        async def whole(world: World) -> None:
            await old_leads(world)
            await story(world)

        play(postgres_harness, tmp_path, monkeypatch, whole)

    return go


def edit(body: str, target: str = "wamid.one") -> dict[str, Any]:
    return {**about("edit", target, **words(body)), "id": f"wamid.edit.{uuid4()}"}


async def rest(world: World) -> None:
    for _ in range(3):
        await look(world)
        await think(world)
    await look(world)


async def drafted(world: World, *messages: dict[str, Any]) -> None:
    for message in messages or (PARKING,):
        await arrives(world, message)
    await look(world)
    await think(world)


async def answered(world: World) -> None:
    await drafted(world)
    await look(world)
    assert len(FakeCloud.sent) == 1


async def bell(world: World) -> list[str]:
    return [line.body for line in await world.bell()]


# ----- after the answer ------------------------------------------------------------------------


def test_words_changed_after_the_ais_answer_wait_for_a_person(run: Any) -> None:
    async def story(world: World) -> None:
        await phone(world, world.ids.seller)
        await answered(world)
        assert (await turn(world)).state == "quiet" and await rings(world) == []
        await arrives(world, LIFT)
        assert ((await turn(world)).state, (await turn(world)).why) == (
            "waiting_for_person",
            "changed",
        )
        assert (await turn(world)).said == "Is the lift working?" and await in_list(world)
        assert await rings(world) == [world.ids.seller]
        assert "they changed a message" in (await push_words(world, world.ids.seller)).body
        assert await bell(world) == [CHANGED]
        # The AI answers no second time by itself, and more quick edits are no storm.
        for more in ("Is the lift working now?", "Is the lift working today or not?"):
            await arrives(world, edit(more))
            await rest(world)
            assert await rings(world) == []
        assert len(FakeCloud.sent) == 1 and await bell(world) == [CHANGED]
        assert (await turn(world)).state == "waiting_for_person"
        assert await rings(world, minutes=6) == [] and await rings(world, minutes=15) == []
        # Somebody answers: it is quiet, until they change it once more.
        world.later(seconds=1)
        await seller_sends(world, "sent")
        assert (await turn(world)).state == "quiet" and not await in_list(world)
        await arrives(world, edit("Is there a school nearby?"))
        assert (await turn(world)).why == "changed"

    run(story)


@pytest.mark.parametrize(
    "same", ["is parking covered", "Is  PARKING covered!!", "Is parking covered?"]
)
def test_a_comma_or_a_capital_is_no_news(run: Any, same: str) -> None:
    async def story(world: World) -> None:
        await phone(world, world.ids.seller)
        await answered(world)
        await arrives(world, edit(same))
        assert (await turn(world)).state == "quiet" and not await in_list(world)
        assert await rings(world) == [] and await bell(world) == []
        # Nor is a change they undo.
        await arrives(world, LIFT)
        assert (await turn(world)).state == "waiting_for_person"
        await arrives(world, edit(same))
        assert (await turn(world)).state == "quiet" and await rings(world) == []

    run(story)


def test_words_changed_after_a_persons_answer_wait_again(run: Any) -> None:
    async def story(world: World) -> None:
        await world.configure(replace(SUGGEST, mode="off"))
        await phone(world, world.ids.seller)
        await arrives(world, PARKING)
        await world.phone_writes("Yes, it is covered.")
        await arrives(world, LIFT)
        assert (await turn(world)).why == "changed" and await in_list(world)
        assert await rings(world) == [world.ids.seller] and await bell(world) == [CHANGED]

    run(story)


def test_words_changed_while_the_answer_is_on_its_way(
    run: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await drafted(world)
        real = cast(Any, runner)._signed
        tasks: list[asyncio.Task[Any]] = []

        async def slow(*args: Any, **kwargs: Any) -> str:
            if not tasks:
                tasks.append(asyncio.create_task(arrives(world, LIFT)))
                await asyncio.sleep(0.7)
            return str(await real(*args, **kwargs))

        monkeypatch.setattr(runner, "_signed", slow)
        await look(world)
        await asyncio.wait_for(tasks[0], 15)
        assert len(FakeCloud.sent) == 1
        assert (await turn(world)).why == "changed" and await bell(world) == [CHANGED]

    run(story)


def test_words_changed_while_whatsapp_takes_the_answer(
    run: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await drafted(world)
        real = FakeCloud.send_text
        done: list[int] = []

        async def slow(self: Any, *args: Any, **kwargs: Any) -> str:
            if not done:
                done.append(1)
                await asyncio.wait_for(arrives(world, LIFT), 15)
            return str(await real(self, *args, **kwargs))

        monkeypatch.setattr(FakeCloud, "send_text", slow)
        await look(world)
        assert len(FakeCloud.sent) == 1 and (await turn(world)).why == "changed"

    run(story)


def test_an_answered_message_turned_into_a_complaint_stays_with_people(run: Any) -> None:
    async def story(world: World) -> None:
        await answered(world)
        await arrives(world, edit("This is a fraud, I want my money back"))
        now_is = await turn(world)
        assert (now_is.state, now_is.why) == ("waiting_for_person", "complaint")
        assert await bell(world) == ["They changed a message. It sounds like a complaint."]
        # After a person's answer the AI stays away too, as after any complaint.
        world.later(seconds=1)
        await seller_sends(world, "sent")
        await arrives(world, says("And is there a gym?", "wamid.two"))
        world.later(minutes=7)
        await rest(world)
        assert len(FakeCloud.sent) == 1

    run(story)


def test_a_typo_repaired_at_night_rings_nobody_until_the_morning(run: Any) -> None:
    async def story(world: World) -> None:
        world.now = (world.now - timedelta(days=3)).astimezone(IST).replace(hour=22, minute=0)
        await old_leads(world)
        await settings(world, work_hours=NIGHT)
        await phone(world, world.ids.seller)
        await arrives(world, says("Can I visti the flat today"))
        await world.phone_writes("Yes, come over.")
        assert await rings(world) == []
        await arrives(world, edit("Can I visit the flat today"))
        assert await rings(world) == [] and await rings(world, minutes=6) == []
        assert (await turn(world)).why == "changed"
        assert await rings(world, hours=12) == [world.ids.seller]

    run(story)


def test_words_changed_after_no_reply_needed_wait_again(run: Any) -> None:
    async def story(world: World) -> None:
        await world.configure(SUGGEST)
        await arrives(world, PARKING)
        async with world.setup.sessions() as db, db.begin():
            lead = await db.get(Lead, world.ids.asha)
            assert lead is not None
            await gate.done(world.desk(db, world.ids.seller, "member"), lead, "whatsapp")
        assert (await turn(world)).state == "quiet"
        await arrives(world, LIFT)
        assert (await turn(world)).why == "changed" and await in_list(world)
        assert await bell(world) == [CHANGED]

    run(story)


def test_an_answered_message_they_take_back_asks_nothing(run: Any) -> None:
    async def story(world: World) -> None:
        await answered(world)
        await arrives(world, LIFT)
        assert (await turn(world)).state == "waiting_for_person"
        await arrives(world, GONE)
        await rest(world)
        assert (await turn(world)).state == "quiet" and not await in_list(world)

    run(story)


def test_where_the_ai_answers_a_draft_for_the_new_words_is_ready(run: Any) -> None:
    async def story(world: World) -> None:
        await answered(world)
        await arrives(world, LIFT)
        world.later(seconds=30)
        await rest(world)
        assert "Is the lift working?" in str(world.model.asked[-1])
        assert len(FakeCloud.sent) == 1 and len(world.model.asked) == 2
        http = cast(Any, world).http
        shown = (await http.get(f"{BASE}/leads/{world.ids.asha}/ai")).json()
        ready = shown["readyNow"]["whatsapp"]
        assert ready["byAi"] is True and shown["turns"]["whatsapp"]["why"] == "changed"
        # One tap sends it, also when their first words had a ready answer of their own.
        told = {"channel": "whatsapp", "what": "send_ready", **ready, "text": ready["text"]}
        told.pop("byAi")
        for wanted in (2, 3):
            got = await http.post(
                f"{BASE}/leads/{world.ids.asha}/chat-answer", json=told, headers=WRITE
            )
            assert got.status_code == 200, got.text
            assert len(FakeCloud.sent) == wanted
            if wanted == 2:
                world.sync()
                await arrives(world, edit("Is there a garden?"))
                world.later(seconds=30)
                await rest(world)
                shown = (await http.get(f"{BASE}/leads/{world.ids.asha}/ai")).json()
                told["text"] = shown["readyNow"]["whatsapp"]["text"]

    run(story)


# ----- several messages, one answer ------------------------------------------------------------


@pytest.mark.parametrize("change", [LIFT, GONE], ids=["changed", "taken back"])
@pytest.mark.parametrize("when", ["drafted", "thinking"])
def test_an_answer_to_two_messages_goes_when_neither_changed(
    run: Any, change: dict[str, Any], when: str
) -> None:
    async def story(world: World) -> None:
        if when == "drafted":
            await drafted(world, PARKING, SOON)
            await arrives(world, change)
            await look(world)
        else:
            await arrives(world, PARKING)
            await arrives(world, SOON)
            await look(world)
            meanwhile(world, lambda: arrives(world, change))
            await think(world)
            await look(world)
        assert FakeCloud.sent == []
        await rest(world)
        assert len(FakeCloud.sent) == 1 and len(world.model.asked) == 2
        assert "Is parking covered?" not in str(world.model.asked[-1])
        assert ("Is the lift working?" in str(world.model.asked[-1])) is (change is LIFT)
        assert await bell(world) == [] and (await turn(world)).state == "quiet"

    run(story)


@pytest.mark.parametrize("message", ["wamid.one", "wamid.two"])
def test_words_changed_as_the_answer_is_about_to_leave_are_no_stop(
    run: Any, monkeypatch: pytest.MonkeyPatch, message: str
) -> None:
    """The look has the answer on its list when the change takes it back."""

    async def story(world: World) -> None:
        await drafted(world, PARKING, SOON)
        real = cast(Any, runner)._settle_one
        done: list[int] = []

        async def slow(*args: Any, **kwargs: Any) -> Any:
            if not done:
                done.append(1)
                await arrives(world, edit("Is the lift working?", message))
            return await real(*args, **kwargs)

        monkeypatch.setattr(runner, "_settle_one", slow)
        await look(world)
        assert FakeCloud.sent == []
        async with world.setup.sessions() as db:
            lead = await db.get(Lead, world.ids.asha)
            assert lead is not None and await gate.standing(db, lead, "whatsapp") is None
        await rest(world)
        assert len(FakeCloud.sent) == 1 and "Is the lift working?" in str(world.model.asked[-1])
        assert (await turn(world)).state == "quiet"

    run(story)


def test_an_answer_asked_for_by_a_look_that_began_before_the_message(run: Any) -> None:
    async def story(world: World) -> None:
        await arrives(world, PARKING)
        came = world.now
        world.now = came - timedelta(milliseconds=200)
        await look(world)
        world.now = came
        await think(world)
        await arrives(world, LIFT)
        await look(world)
        assert FakeCloud.sent == []
        await rest(world)
        assert len(FakeCloud.sent) == 1 and "Is the lift working?" in str(world.model.asked[-1])

    run(story)


def test_a_comma_in_the_first_of_two_messages_takes_nothing_back(run: Any) -> None:
    async def story(world: World) -> None:
        await drafted(world, PARKING, SOON)
        await arrives(world, edit("is parking covered"))
        await rest(world)
        assert len(FakeCloud.sent) == 1 and len(world.model.asked) == 1

    run(story)


@pytest.mark.parametrize("when", ["drafted", "thinking"])
def test_the_older_question_is_answered_when_they_take_the_newer_one_back(
    run: Any, when: str
) -> None:
    async def story(world: World) -> None:
        taken_back = about("revoke", "wamid.two")
        if when == "drafted":
            await drafted(world, PARKING, says("Is there a gym?", "wamid.two"))
            await arrives(world, taken_back)
        else:
            await arrives(world, PARKING)
            await arrives(world, says("Is there a gym?", "wamid.two"))
            await look(world)
            meanwhile(world, lambda: arrives(world, taken_back))
        await rest(world)
        assert len(FakeCloud.sent) == 1 and "gym" not in str(world.model.asked[-1])
        assert (await turn(world)).state == "quiet"

    run(story)


def test_the_first_of_two_turned_into_a_complaint_asks_no_model(run: Any) -> None:
    async def story(world: World) -> None:
        await drafted(world, PARKING, SOON)
        await arrives(world, edit("This is a fraud, I want my money back"))
        await rest(world)
        assert len(world.model.asked) == 1
        assert [sent["text"].startswith("We are sorry") for sent in FakeCloud.sent] == [True]
        assert (await turn(world)).why == "complaint" and len(await bell(world)) == 1

    run(story)


# ----- a draft for the seller ------------------------------------------------------------------


@pytest.mark.parametrize("two", [False, True])
def test_a_new_draft_is_ready_after_they_changed_their_words(run: Any, two: bool) -> None:
    async def story(world: World) -> None:
        await world.configure(SUGGEST)
        await arrives(world, PARKING)
        if two:
            await arrives(world, SOON)
        world.later(seconds=30)
        await rest(world)
        assert [bool(row.draft) for row in await world.rows()] == [True]
        await arrives(world, LIFT)
        assert not any(row.draft for row in await world.rows())
        await rest(world)
        assert len(world.model.asked) == 1  # they may still be writing
        world.later(seconds=30)
        await rest(world)
        assert [bool(row.draft) for row in await world.rows()] == [False, True]
        assert "Is the lift working?" in str(world.model.asked[-1])
        await rest(world)
        assert len(world.model.asked) == 2 and FakeCloud.sent == []
        shown = (await cast(Any, world).http.get(f"{BASE}/leads/{world.ids.asha}/ai")).json()
        assert shown["readyNow"]["whatsapp"]["byAi"] is True

    run(story)


# ----- a stop, and a person who has the chat ---------------------------------------------------


def test_an_earlier_message_changed_to_stop_says_what_happened(run: Any) -> None:
    async def story(world: World) -> None:
        await drafted(world, PARKING, SOON)
        await arrives(world, edit("STOP"))
        await rest(world)
        assert await bell(world) == ["They asked to stop messages."]
        assert FakeCloud.sent == [] and len(world.model.asked) == 1

    run(story)


def test_somebody_who_stopped_and_wrote_again_is_said_so(run: Any) -> None:
    async def story(world: World) -> None:
        await arrives(world, says("STOP"))
        await rest(world)
        await arrives(world, says("Is there a gym?", "wamid.two"))
        await rest(world)
        assert await bell(world) == [
            "They asked to stop messages and wrote again. Only you can answer."
        ]

    run(story)


@pytest.mark.parametrize("body", ["STOP", "message band karo"])
def test_an_answered_message_changed_to_stop_is_as_quiet_as_a_stop(run: Any, body: str) -> None:
    async def story(world: World) -> None:
        await phone(world, world.ids.seller)
        await answered(world)
        await arrives(world, edit(body))
        assert await rings(world) == [] and await bell(world) == []
        async with world.setup.sessions() as db:
            lead = await db.get(Lead, world.ids.asha)
            assert lead is not None and await gate.standing(db, lead, "whatsapp") == "stop"
        # They meant something else: a person reads it.
        await arrives(world, LIFT)
        assert (await turn(world)).why == "changed" and await in_list(world)

    run(story)


def test_a_question_after_a_message_changed_to_stop_says_they_stopped(run: Any) -> None:
    async def story(world: World) -> None:
        await answered(world)
        await arrives(world, edit("STOP"))
        await arrives(world, says("Is there a gym?", "wamid.two"))
        await rest(world)
        assert (await turn(world)).why == "opt_out" and len(FakeCloud.sent) == 1
        assert await bell(world) == [
            "They asked to stop messages and wrote again. Only you can answer."
        ]

    run(story)


@pytest.mark.parametrize("keep", [True, False])
def test_no_model_is_asked_when_a_person_has_the_chat(run: Any, keep: bool) -> None:
    async def story(world: World) -> None:
        await drafted(world)
        async with world.setup.sessions() as db, db.begin():
            lead = await db.get(Lead, world.ids.asha)
            assert lead is not None
            desk = world.desk(db, world.ids.seller, "member")
            await gate.hand(desk, lead, "whatsapp", "person", keep=keep)
        await arrives(world, LIFT)
        await rest(world)
        assert len(world.model.asked) == 1 and FakeCloud.sent == []
        # Given back, the AI answers the new words.
        async with world.setup.sessions() as db, db.begin():
            lead = await db.get(Lead, world.ids.asha)
            assert lead is not None
            await gate.hand(world.desk(db, world.ids.seller, "member"), lead, "whatsapp", "ai")
        await rest(world)
        assert "Is the lift working?" in str(world.model.asked[-1]) and len(FakeCloud.sent) == 1

    run(story)


def test_a_price_with_a_person_is_not_asked_again_by_itself(run: Any) -> None:
    async def story(world: World) -> None:
        await world.configure(replace(WITH_PRICES, mode="auto"))
        await drafted(world, says("What is the price of a 3 BHK?"))
        await look(world)
        await arrives(world, edit("What is the price of a 2 BHK?"))
        await rest(world)
        assert len(world.model.asked) == 1
        assert not any(row.draft for row in await world.rows())
        assert (await turn(world)).state == "waiting_for_person"

    run(story)


def test_a_lead_in_the_bin_calls_nobody(run: Any) -> None:
    async def story(world: World) -> None:
        await phone(world, world.ids.seller)
        await answered(world)
        async with world.setup.sessions() as db, db.begin():
            await db.execute(
                update(Lead).where(Lead.id == world.ids.asha).values(binned_at=world.now)
            )
        await arrives(world, LIFT)
        assert await rings(world) == [] and await bell(world) == []

    run(story)
