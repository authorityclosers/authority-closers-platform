"""Real migrated PostgreSQL: the company's own buyers to practise with, from the owner's yes to
"Practise again". The AI is a stand-in; made-up people, prices and buyers only."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, func, select, table, text

from ac_platform.ai_spend import guard
from ac_platform.ask_dipak import buyers
from ac_platform.ask_dipak.buyers_http import install_buyers_http
from ac_platform.ask_dipak.models import AskDipakConversation
from ac_platform.ask_dipak.practice_http import install_ask_dipak_practice_http
from ac_platform.http.routes import RouteContext
from ac_platform.provider_hub import features, mentor
from ac_platform.provider_hub.adapters import Failure
from tests.database.conversation_harness import conversation_harness
from tests.database.test_ai_release2_features_postgresql import MASTER, adapter, configured
from tests.database.test_ask_dipak_practice_postgresql import MARKS
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_founders_brain_review_postgresql import (
    CHAT,
    PATH,
    Here,
    ok,
    own,
    refused,
)
from tests.database.test_lead_desk_say_postgresql import PRICE, PRICE_SAYS, lead_of, shop
from tests.database.test_lead_desk_say_prices_postgresql import answer as answer_price
from tests.database.test_lead_desk_say_prices_postgresql import ask as ask_price
from tests.database.test_lead_os_acceptance_postgresql import ROOT, WRITE
from tests.database.test_seller_path_postgresql import plan, question

MINE = "/v1/sales-xray/practice-buyers"
PRACTICE = "/v1/sales-xray/ask-dipak/practice"
FLOOR = "Never sell a lamp below ₹137."
CARD = {
    "seen": 0,
    "name": "Shop owner",
    "who": "Runs a small shop. Always bargains.",
    "line": "Rate jast aahe, kami kara.",
    "wants": "A lower price.",
    "day": 2,
}
# What a talk may write in, and nothing else: chats, practice results and the AI's own ledger.
ITS_OWN = (
    "sales_xray_ask_dipak_",
    "practice_",
    "provider_",
    "ai_",
)


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


class Ai:
    """What the stand-in answers next, and what it was asked."""

    def __init__(self) -> None:
        self.says = "Kami kara."
        self.seen: list[Any] = []


@asynccontextmanager
async def class_room(
    harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[tuple[Here, Ai, Any]]:
    async with shop(harness, tmp_path) as here:
        base, ai = here.base.setup, Ai()
        ctx = RouteContext(base.settings, base.require_actor, base.sessions)
        install_buyers_http(base.app, ctx)
        install_ask_dipak_practice_http(base.app, ctx)
        operations = (await seed(base.engine, role="owner")).tenant_id
        for name, value in {
            "operations_tenant_id": operations,
            "external_side_effects_hold": False,
            "environment": "staging",
        }.items():
            object.__setattr__(base.settings, name, value)

        def runtime(_: Any) -> Any:
            return features.Runtime(
                harness,
                operations,
                "staging",
                lambda: MASTER,
                adapter=adapter("openai", ai.seen, answer=ai.says),
            )

        monkeypatch.setattr(features, "from_settings", runtime)
        # The day's money cap counts the whole database, and the tests here share one.
        monkeypatch.setattr(guard, "check", lambda *_, **__: None)
        saved = await ok(own(here.owner, PRICE, PRICE_SAYS, topic="Price"))
        await ok(own(here.owner, "How low may we go?", FLOOR, owner_only=True))

        async def switch_ai_on() -> None:
            async with base.sessions() as db, db.begin():
                await db.run_sync(lambda sync: configured(sync, operations, "ask_dipak", "openai"))

        here.price = f"own:{saved['id']}"  # type: ignore[attr-defined]
        yield here, ai, switch_ai_on


def save(client: Any, card: str | None = None, **change: Any) -> Any:
    body = {**CARD, **change}
    if card is None:
        return client.post(f"{MINE}/new", json=body, headers=WRITE)
    return client.put(f"{MINE}/{card}", json=body, headers=WRITE)


class Talk:
    """One practice talk in the seller's own chat."""

    def __init__(self, client: Any) -> None:
        self.client, self.id, self.last = client, str(uuid4()), None

    async def say(self, words: str) -> dict[str, Any]:
        found = await ok(
            self.client.post(
                f"{CHAT}/{self.id}/messages",
                json={
                    "request_id": str(uuid4()),
                    "text": words,
                    **({"after": self.last} if self.last else {}),
                },
                headers=WRITE,
            )
        )
        reply = found["messages"][-1]
        self.last = reply["id"]
        return dict(reply)

    async def score(self) -> Any:
        return await ok(self.client.post(f"{PRACTICE}/role-play/{self.id}", headers=WRITE))


async def held(client: Any, ask: str, *said: str) -> Talk:
    talk = Talk(client)
    for words in (ask, *said):
        await talk.say(words)
    return talk


async def counts(here: Here) -> dict[str, int]:
    """How many rows stand in every table a talk must not touch."""
    async with here.sessions() as db:
        tables = (
            await db.scalars(
                text("select tablename from pg_tables where schemaname = current_schema()")
            )
        ).all()
        return {
            name: int(await db.scalar(select(func.count()).select_from(table(name))) or 0)
            for name in tables
            if not name.startswith(ITS_OWN)
        }


SAID = (
    "Samajto sir. Kiti lamps havyat tumhala?",
    "Tumchya customers na kay avadta te sanga sir?",
    "One lamp is ₹180 for you sir, final.",
    "Shall I call you on Monday at 11?",
)
RIGHT = (*SAID[:2], "A lamp is ₹199 sir, the same for everybody.", SAID[3])


def test_a_buyer_needs_a_yes_has_versions_and_changes_nothing_where_there_is_none(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with class_room(postgres_harness, tmp_path, monkeypatch) as (here, _, _on):
            before = await ok(here.seller.get(PRACTICE))
            assert len(before["buyers"]) == 5 and "own" not in json.dumps(before["buyers"])
            assert await ok(here.seller.get(MINE)) == {"on": True, "buyers": []}

            # Five to begin with are the approver's to see, and nobody's until his yes.
            first = await ok(here.owner.get(MINE))
            assert first["approves"] is True and len(first["starters"]) == 5
            await refused(save(here.seller), 404)
            assert "Your owner" in await refused(save(here.admin), 403)
            made = (await ok(save(here.owner)))["buyers"][0]
            assert (made["version"], made["by"], made["day"]) == (1, "Asha Made-up", 2)
            await refused(save(here.owner), 422)

            changed = await ok(save(here.owner, made["id"], seen=1, wants="A sample."))
            assert changed["buyers"][0]["version"] == 2
            assert "meanwhile" in await refused(save(here.owner, made["id"], seen=1), 409)

            mine = (await ok(here.seller.get(MINE)))["buyers"]
            assert [one["name"] for one in mine] == ["Shop owner"] and "wants" not in mine[0]
            listed = (await ok(here.seller.get(PRACTICE)))["buyers"]
            assert listed[0]["name"] == "Shop owner" and listed[1:] == before["buyers"]

            # Taken out, or with the training switched off, all is as before.
            await ok(here.owner.post(f"{MINE}/{made['id']}/remove", headers=WRITE))
            assert (await ok(here.seller.get(PRACTICE)))["buyers"] == before["buyers"]
            await ok(save(here.owner))
            await ok(here.owner.put(f"{PATH}/switch", json={"on": False}, headers=WRITE))
            assert await ok(here.seller.get(MINE)) == {"on": False}
            assert (await ok(here.seller.get(PRACTICE)))["buyers"] == before["buyers"]

    run(exercise())


def test_a_wrong_must_know_is_practised_again_and_practice_stays_practice(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with class_room(postgres_harness, tmp_path, monkeypatch) as (here, ai, on):
            await on()
            await question(here, here.price)  # type: ignore[attr-defined]
            await ok(plan(here, "", {1: [here.price]}, [here.price]))  # type: ignore[attr-defined]
            ask = (await ok(save(here.owner)))["buyers"][0]["ask"]
            # A price allowed for one real lead counts for that lead only, never in practice.
            lead = await lead_of(here, "Kiran Fictional", "+919876500071")
            (one,) = (await ok(ask_price(here.seller, lead, 1, 180)))["asked"]
            await ok(answer_price(here.owner, lead, one, "yes"))
            page = f"/v1/lead-desk/leads/{lead}"
            history = await ok(here.seller.get(page))
            before = await counts(here)

            talk = Talk(here.seller)
            ai.says = "Rate jast aahe, kami kara. Your lamp is ₹250 each."
            reply = await talk.say(ask)
            # A company fact nobody approved is left out of what the buyer says.
            assert reply["text"] == "Rate jast aahe, kami kara."
            assert reply["practice"] is True and set(reply["buyer_card"]) == {"id", "name", "who"}
            sent = json.dumps(json.loads(ai.seen[-1].content), ensure_ascii=False)
            assert CARD["line"] in sent and "199" not in sent and "137" not in sent
            ai.says = "The lamp is ₹250 each."
            assert (await talk.say(SAID[0]))["text"] != ai.says
            ai.says = "Kami kara."
            short = await talk.score()
            assert (short["state"], short["buyer"], short["facts"]) == (
                "too_short",
                "Shop owner",
                None,
            )
            for words in SAID[1:]:
                await talk.say(words)

            marks = json.loads(json.dumps(MARKS))
            for thing, quote in zip(
                marks["things"], (SAID[0], SAID[1], SAID[0], "sir", ""), strict=True
            ):
                thing["quote"] = quote
            ai.says = json.dumps(marks)
            found = await talk.score()
            assert found["state"] == "scored" and found["score"]["right"] == 7
            assert found["facts"]["again"] is True
            (wrong,) = [row for row in found["facts"]["said"] if row["state"] == "wrong"]
            assert "180" in wrong["said"] and wrong["said"] in SAID[2]
            assert "199" in wrong["approved"] and wrong["must"] is True
            assert "137" not in json.dumps(found)
            assert (await talk.score()) == found
            assert (await ok(here.seller.get(MINE)))["buyers"][0]["stands"] == "again"

            ai.says = "Theek aahe."
            better = await held(here.seller, ask, *RIGHT)
            ai.says = json.dumps(marks)
            good = await better.score()
            assert good["facts"]["again"] is False
            assert [row["state"] for row in good["facts"]["said"]] == ["right"]
            assert (await ok(here.seller.get(MINE)))["buyers"][0]["stands"] == "done"
            assert (await ok(here.owner.get(MINE)))["buyers"][0]["stands"] is None

            # No call, no report, no step in a lead's history, no number of the desk.
            assert await counts(here) == before
            assert await ok(here.seller.get(page)) == history

    run(exercise())


def test_the_private_line_of_a_buyer_never_leaves_the_server(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with class_room(postgres_harness, tmp_path, monkeypatch) as (here, ai, on):
            await on()
            wants = "A sample first. Goes down to ₹141, which is our real floor."
            ask = (await ok(save(here.owner, wants=wants)))["buyers"][0]["ask"]
            talk = Talk(here.seller)
            ai.says = "Kami kara. Can you do 141?"
            reply = await talk.say(ask)
            heard = [reply]
            # The AI speaks aloud, so it isn't told the amount, and one it makes up is left out.
            sent = json.dumps(json.loads(ai.seen[-1].content), ensure_ascii=False)
            assert "A sample first." in sent and "141" not in sent and "floor" not in sent
            assert reply["text"] == "Kami kara."
            ai.says = "Kami kara."
            for words in SAID:
                heard.append(await talk.say(words))
            heard.append(await ok(here.seller.get(f"{CHAT}/{talk.id}")))

            # A talk from before kept the whole card under the open name.
            async with here.sessions() as db, db.begin():
                row = await db.get(AskDipakConversation, UUID(talk.id))
                assert row is not None
                row.messages = [
                    {
                        **{key: value for key, value in one.items() if key != buyers.KEPT},
                        **({"buyer_card": one[buyers.KEPT]} if buyers.KEPT in one else {}),
                    }
                    for one in row.messages
                ]
            old = await ok(here.seller.get(f"{CHAT}/{talk.id}"))
            cards = [one["buyer_card"] for one in old["messages"] if "buyer_card" in one]
            assert cards and all(set(card) == {"id", "name", "who"} for card in cards)
            heard += [old, await talk.say("Shall we go on sir?")]
            ai.says = json.dumps(MARKS)
            heard += [await talk.score(), await ok(here.seller.get(MINE))]
            heard += [await ok(here.seller.get(PRACTICE)), await ok(here.seller.get(CHAT))]
            said = json.dumps(heard, ensure_ascii=False)
            for private in ("₹141", "real floor", "Goes down", '"wants"', buyers.KEPT):
                assert private not in said, private

    run(exercise())


def test_with_the_ai_off_or_full_it_is_said_and_the_facts_and_questions_still_work(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with class_room(postgres_harness, tmp_path, monkeypatch) as (here, ai, on):
            ask = (await ok(save(here.owner)))["buyers"][0]["ask"]
            off = Talk(here.seller)
            reply = await off.say(ask)
            assert reply["text"] == buyers.OFF and reply["source"] != "ai"
            assert "questions still work" in reply["text"]

            await on()
            talk = await held(here.seller, ask, *SAID)
            real = mentor.prepare

            def full(*_: Any, **__: Any) -> Any:
                raise Failure("feature_daily_cap")

            monkeypatch.setattr(mentor, "prepare", full)
            reply = await talk.say("Are you there sir?")
            assert reply["text"] == buyers.FULL and "tomorrow" in reply["text"]
            # The conversation has no marks now; the facts are by rule and there all the same.
            found = await talk.score()
            assert (found["state"], found["score"]) == ("later", None)
            assert [row["state"] for row in found["facts"]["said"]] == ["wrong"]
            monkeypatch.setattr(mentor, "prepare", real)
            assert (await ok(here.seller.get(PATH)))["on"] is True

    run(exercise())
