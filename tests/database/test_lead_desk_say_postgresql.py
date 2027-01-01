"""Real migrated PostgreSQL: "What do I say?" on a lead. The founder's approved answers in two
taps, a question to the founder from the lead, and nothing at all where the owner hasn't
switched it on. Made-up people, prices and answers only."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, func, select, update

from ac_platform.ask_dipak import founders_brain_asks
from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.models import Lead, LeadEvent
from ac_platform.lead_desk.say.http import install_say_http
from ac_platform.product_updates.models import Notification
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_founders_brain_review_postgresql import (
    BRAIN,
    Here,
    company,
    ok,
    own,
    refused,
    signed_in,
)
from tests.database.test_lead_os_acceptance_postgresql import ROOT, WRITE

DESK = "/v1/lead-desk"
PRICE = "What does one lamp cost?"
PRICE_SAYS = "A lamp is ₹199. It is the same for one or many."
FLOOR = "Fictional zebra floor of ₹137"


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


@asynccontextmanager
async def shop(harness: Any, tmp_path: Path, *, on: bool = True) -> AsyncIterator[Here]:
    async with company(harness, tmp_path) as here:
        base = here.base.setup
        # As the lead desk's own world has it: this workspace is a company, not the public one.
        settings = base.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
        install_say_http(base.app, RouteContext(settings, base.require_actor, base.sessions))
        if on:
            await ok(here.owner.put(f"{DESK}/say", json={"on": True}, headers=WRITE))
        yield here


async def lead_of(here: Here, name: str, phone: str, person: UUID | None = None) -> str:
    """A lead on Rohan's desk, or another person's."""
    here.base.as_admin()
    lead_id = await here.base.add(name, phone)
    async with here.sessions() as db, db.begin():
        await db.execute(
            update(Lead)
            .where(Lead.id == UUID(lead_id))
            .values(owner_person_id=person or here.who["seller"])
        )
    return lead_id


def ask(client: Any, lead: str, question: str) -> Any:
    body = {"command_id": str(uuid4()), "question": question}
    return client.post(f"{DESK}/leads/{lead}/say/ask", json=body, headers=WRITE)


def find(client: Any, lead: str, words: str) -> Any:
    return client.post(f"{DESK}/leads/{lead}/say/find", json={"words": words}, headers=WRITE)


def page(client: Any, lead: str) -> Any:
    return client.get(f"{DESK}/leads/{lead}/say")


def test_an_approved_answer_is_there_word_for_word_and_a_floor_never_is(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with shop(postgres_harness, tmp_path) as here:
            await ok(own(here.owner, PRICE, PRICE_SAYS, topic="Price"))
            await ok(own(here.owner, "How low may we go?", FLOOR, owner_only=True))
            # Written by an admin and not approved yet: no answer of the founder's.
            await ok(own(here.admin, "What paper is it?", "Fictional grey paper"))
            lead = await lead_of(here, "Kiran Fictional", "+919876500001")

            first = await ok(page(here.seller, lead))
            (answer,) = first["answers"]
            assert (answer["question"], answer["answer"]) == (PRICE, PRICE_SAYS)
            assert answer["line"] == "A lamp is ₹199."
            assert answer["by"] == "Asha Made-up" and first["can_ask"] is True

            found = await ok(find(here.seller, lead, "lamp price kitna hai?"))
            assert [one["answer"] for one in found["answers"]] == [PRICE_SAYS]

            for words in (
                "How low may we go?",
                "What paper is it?",
                "lowest price for a lamp",
                "zebra floor",
            ):
                said = json.dumps(await ok(find(here.seller, lead, words)))
                assert "137" not in said and "zebra floor of" not in said
                assert "grey paper" not in said and "only" not in said.lower()
            none = await ok(find(here.seller, lead, "Do you ship to the moon?"))
            assert none["answers"] == [] and none["ask"] == "Do you ship to the moon?"

            # Another person's lead opens for nobody else.
            other = await lead_of(here, "Mina Fictional", "+919876500002", here.who["owner"])
            await refused(page(here.seller, other), 404)
            # The page itself carries the door.
            assert (await ok(here.seller.get(f"{DESK}/leads/{lead}")))["say"] == {"hold": False}

    run(exercise())


def test_two_sellers_ask_one_question_without_the_buyer_and_the_answer_comes_back(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with shop(postgres_harness, tmp_path) as here:
            await ok(own(here.owner, PRICE, PRICE_SAYS, topic="Price"))
            state = await seed(here.base.setup.engine, tenant_id=here.tenant, role="member")
            second = await signed_in(here.base, state, "Sana Made-up")
            lead = await lead_of(here, "Kiran Fictional", "+919876500011")
            other = await lead_of(here, "Mina Fictional", "+919876500012", state.person_id)
            question = "Can the lamp be painted green?"

            asked = await ok(ask(here.seller, lead, f"Kiran: {question} 98765 00011"))
            (mine,) = asked["asks"]
            assert mine["answer"] is None and mine["safe"] is None
            assert "Kiran" not in mine["question"] and "98765" not in mine["question"]
            await ok(ask(second, other, "can we paint lamp in green colour?"))

            waiting = (await ok(here.owner.get(BRAIN)))["asks"]["waiting"]
            assert len(waiting) == 1 and waiting[0]["people"] == 2
            said = json.dumps(waiting)
            assert "Kiran" not in said and "Mina" not in said and "00011" not in said
            async with here.sessions() as db:
                bells = await db.scalar(
                    select(func.count())
                    .select_from(Notification)
                    .where(
                        Notification.person_id == here.who["owner"],
                        Notification.title == "Your team asked you something",
                    )
                )
                assert bells == 1
                # The lead's history keeps which question it was, and shows no line of it.
                kept = await db.scalar(
                    select(func.count())
                    .select_from(LeadEvent)
                    .where(LeadEvent.data["say_ask"].as_string() == mine["id"])
                )
                assert kept == 2
            shown = await ok(here.seller.get(f"{DESK}/leads/{lead}"))
            assert "say_ask" not in json.dumps(shown)
            assert [one["kind"] for one in shown["events"]].count("edited") == 0

            # Only for the two who asked: it comes back to their leads and to nobody else.
            await ok(
                here.owner.post(
                    f"{BRAIN}/asks/{mine['id']}/answer",
                    json={"text": "Fictional yes in green", "to": "askers"},
                    headers=WRITE,
                )
            )
            (back,) = (await ok(page(here.seller, lead)))["asks"]
            assert back["answer"] == "Fictional yes in green" and back["only_you"]
            (theirs,) = (await ok(page(second, other)))["asks"]
            assert theirs["answer"] == "Fictional yes in green"
            assert "Fictional yes" not in json.dumps(await ok(find(here.seller, lead, question)))
            await second.aclose()

    run(exercise())


def test_the_safe_line_comes_after_the_owners_time_and_an_answer_for_all_is_not_asked_again(
    postgres_harness: Any, tmp_path: Path, monkeypatch: Any
) -> None:
    async def exercise() -> None:
        async with shop(postgres_harness, tmp_path) as here:
            await ok(here.owner.put(f"{DESK}/say", json={"after": 30}, headers=WRITE))
            lead = await lead_of(here, "Kiran Fictional", "+919876500021")
            await ok(ask(here.seller, lead, "Does the lamp work outdoors?"))
            (now,) = (await ok(page(here.seller, lead)))["asks"]
            assert now["safe"] is None

            from ac_platform.lead_desk import store

            later = datetime.now(UTC) + timedelta(minutes=31)
            monkeypatch.setattr(store, "utcnow", lambda: later)
            (late,) = (await ok(page(here.seller, lead)))["asks"]
            assert late["safe"] == "I will confirm with our founder and message you."

            await ok(
                here.owner.post(
                    f"{BRAIN}/asks/{now['id']}/answer",
                    json={"text": "Fictional: only under a roof.", "to": "everyone"},
                    headers=WRITE,
                )
            )
            again = await ok(ask(here.seller, lead, "Does the lamp work outdoors?"))
            assert again["known"]["answer"] == "Fictional: only under a roof."
            async with here.sessions() as db:
                assert not [
                    one for one in await founders_brain_asks.kept(db, here.tenant) if one.open
                ]
            # The owner writes answers; there is nobody to ask.
            theirs = await lead_of(here, "Mina Fictional", "+919876500022", here.who["owner"])
            await refused(ask(here.owner, theirs, "Does the lamp float?"), 403)

    run(exercise())


def test_without_the_owners_switch_nothing_of_it_is_there(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with shop(postgres_harness, tmp_path, on=False) as here:
            await ok(own(here.owner, PRICE, PRICE_SAYS, topic="Price"))
            lead = await lead_of(here, "Kiran Fictional", "+919876500031")
            detail = await ok(here.seller.get(f"{DESK}/leads/{lead}"))
            assert "say" not in detail
            await refused(page(here.seller, lead), 404)
            await refused(find(here.seller, lead, "price"), 404)
            await refused(ask(here.seller, lead, "What about the price?"), 404)
            state = await ok(here.seller.get(f"{DESK}/say"))
            assert state == {
                "on": False,
                "hold": False,
                "after": 60,
                "ready": True,
                "can_set": False,
            }
            for client in (here.seller, here.admin):
                await refused(client.put(f"{DESK}/say", json={"on": True}, headers=WRITE), 403)
            # On, and off again: the lead is as it was.
            await ok(here.owner.put(f"{DESK}/say", json={"on": True}, headers=WRITE))
            assert "say" in await ok(here.seller.get(f"{DESK}/leads/{lead}"))
            await ok(here.owner.put(f"{DESK}/say", json={"on": False}, headers=WRITE))
            assert await ok(here.seller.get(f"{DESK}/leads/{lead}")) == detail

    run(exercise())
