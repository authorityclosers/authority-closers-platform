"""The training chat over HTTP on PostgreSQL, with Meta and the model faked: a whole talk, what is
kept by a yes, who may keep it, that no other company sees it, a teammate's better words, and the
one message of the next morning.

Every name and number is made up."""

from dataclasses import replace
from datetime import UTC, datetime, time, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from sqlalchemy import select

from ac_platform.lead_desk.ai_replies import asked, practice, rules, training
from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.models import LeadAiReply, LeadWhatsAppMessage
from tests.database.test_ai_replies_closing_postgresql import (
    buttons as buttons,  # noqa: PLC0414 - the fixture
)
from tests.database.test_ai_replies_training_postgresql import (
    _config,
    _get,
    _role,
    _send,
)
from tests.database.test_ai_replies_trust_postgresql import live
from tests.database.test_ai_replies_trust_postgresql import (
    postgres_harness as postgres_harness,  # noqa: PLC0414 - the fixture
)
from tests.database.test_lead_desk_ai_replies_postgresql import WRITE
from tests.unit.lead_desk_ai_replies.businesses import HOMES

AI_TRY = "/v1/lead-desk/ai-replies/try"
LEADS = replace(HOMES, reach="leads")
Fixture = Any
COLD = {"kind": "cold", "tongue": "en"}


async def _shown(world: Any, reply_id: str) -> dict[str, Any]:
    await world.tick()
    found = await world.http.get(f"{AI_TRY}/{reply_id}")
    assert found.status_code == 200, found.text
    return dict(found.json())


def test_a_talk_goes_on_from_its_own_rows_and_reaches_no_customer(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await world.configure(LEADS)
        world.model.answer = {
            "reply": "We sell homes in Baner. Is it for you?",
            "handoff": False,
            "step": "ask",
        }
        first = await _send(world, "POST", "/practice/say", COLD)
        line = practice.customers()["cold"].lines[0]
        assert (first["line"], first["words"]) == (line.id, line.says["en"])
        assert first["more"] and first["asks"] == line.says["en"]
        answer = await _shown(world, first["replyId"])
        assert answer["draft"].endswith("Is it for you?") and answer["told"] is None

        world.model.answer = {"reply": "Two and three rooms.", "handoff": False, "step": "none"}
        body = {**COLD, "talk": first["talk"], "words": "What sizes do you have?"}
        second = await _send(world, "POST", "/practice/say", body)
        assert second["line"] is None and second["talk"] == first["talk"]
        await _shown(world, second["replyId"])
        seen = "".join(world.model.asked[-1])
        assert line.says["en"] in seen and "Is it for you?" in seen  # it knows the talk so far

        # His own next line passes over our question. A bargain is answered: no discount can be
        # promised here, and the talk goes on.
        body = {"kind": "price", "tongue": "en", "line": "less"}
        bargain = await _send(world, "POST", "/practice/say", body)
        told = await _shown(world, bargain["replyId"])
        assert told["status"] == "drafted" and "discount" in told["draft"]
        assert told["draft"].endswith("Two and three rooms.")

        # Another talk knows nothing of this one.
        await _send(world, "POST", "/practice/say", {"kind": "burnt", "tongue": "hi"})
        await world.tick()
        assert "What sizes" not in "".join(world.model.asked[-1])

        used = [one.id for one in practice.customers()["cold"].lines]
        done = await _send(world, "POST", "/practice/say", {**COLD, "used": used})
        assert done["replyId"] is None and not done["more"]
        await _send(world, "POST", "/practice/say", {**COLD, "kind": "nobody"}, 422)
        async with world.setup.sessions() as db:
            assert await db.scalar(select(LeadWhatsAppMessage.id)) is None  # nothing was sent
            rows = list((await db.scalars(select(LeadAiReply))).all())
            assert {row.mode for row in rows} == {"try"} and all(
                row.lead_id is None for row in rows
            )
            talk = rows[0].message_id
            assert talk is not None
            assert await practice.rows_of(db, uuid4(), talk, before=world.now) == []

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_what_the_trainer_keeps_is_known_from_then_on(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await world.configure(LEADS)
        before = (await _get(world))["practice"]
        assert before["of"] == len(before["customers"]) + len(training.NEEDED)
        assert len(before["next"]) == 3 and before["ways"] == []

        words = "Say sorry for what happened there, then ask what went wrong."
        way = {"kind": "burnt", "scope": "moment", "words": words, "line": "before"}
        kept = (await _send(world, "PUT", "/practice/keep", way))["practice"]
        assert kept["ways"] == [{"moment": "burnt", "words": words}]
        assert next(one for one in kept["customers"] if one["id"] == "burnt")["good"] == 1
        world.model.answer = {"reply": "That was not fair.", "handoff": False}
        said = await _send(world, "POST", "/practice/say", {"kind": "burnt", "tongue": "en"})
        await _shown(world, said["replyId"])
        assert words in "".join(world.model.asked[-1])

        # An amount or a number has no place there.
        for bad in ("Give them 20% off", "Ask them to call 98765 43210"):
            await _send(world, "PUT", "/practice/keep", {**way, "words": bad}, 422)

        fact = {
            "kind": "confused",
            "scope": "question",
            "question": "Which one is right for me?",
            "words": "Two rooms suit a family of three; three rooms suit more.",
            "line": "which",
        }
        await _send(world, "PUT", "/practice/keep", fact)
        assert "Which one is right for me?" in rules.read(await _config(world)).knowledge()

        good = 0
        for line in practice.customers()["price"].lines[:3]:
            mark = {"kind": "price", "line": line.id, "good": True}
            view = (await _send(world, "PUT", "/practice/mark", mark))["practice"]
            good = next(one for one in view["customers"] if one["id"] == "price")["good"]
        assert good == practice.ENOUGH and view["can"] == before["can"] + 1
        assert ("customer", "price") not in [(one["kind"], one["id"]) for one in view["next"]]
        await _send(world, "PUT", "/practice/mark", {**mark, "good": False})

        gone = (await _send(world, "POST", "/practice/drop", {"words": words}))["practice"]
        assert gone["ways"] == []

        # Who only works on leads may talk with it, and keeps nothing.
        await _role(world, "manager")
        await _send(world, "PUT", "/practice/keep", way, 403)
        await _send(world, "PUT", "/practice/mark", mark, 403)

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("keep", [True, False])
def test_a_teammates_better_words_wait_for_one_yes_or_no(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, keep: bool
) -> None:
    async def story(world: Any) -> None:
        await world.configure(replace(HOMES, mode="suggest", reach="leads"))
        world.model.answer = {"reply": "Yes, there is parking.", "handoff": False}
        await world.writes("whatsapp", "Is there covered parking for visitors?")
        world.sync()
        asked_for = await world.http.post(
            f"/v1/lead-desk/leads/{world.ids.asha}/ai-draft",
            json={"channel": "whatsapp"},
            headers=WRITE,
        )
        assert asked_for.status_code == 200, asked_for.text
        await world.tick()
        assert [row.draft for row in await world.rows()] == ["Yes, there is parking."]
        assert (await _get(world))["better"]["count"] == 0
        await world.phone_writes("Yes Asha, visitors park under the building near gate two.")
        world.sync()

        view = await _get(world)
        assert view["better"]["count"] == 1
        card = view["better"]["cards"][0]
        assert card["draft"] == "Yes, there is parking."
        assert card["words"] == "Yes, visitors park under the building near gate two."
        # Nothing was learned by itself.
        assert "gate two" not in rules.read(await _config(world)).knowledge()
        async with world.setup.sessions() as db:
            args = {"prices": True, "closed": set()}
            assert len(await asked.better(db, world.ids.tenant, world.now, **args)) == 1
            assert await asked.better(db, uuid4(), world.now, **args) == []

        # Another teammate answers the same question in other words meanwhile.
        world.later(seconds=3)
        world.model.answer = {"reply": "Yes, parking is there.", "handoff": False}
        await world.writes("whatsapp", "Is there covered parking for visitors?")
        world.sync()
        await world.http.post(
            f"/v1/lead-desk/leads/{world.ids.asha}/ai-draft",
            json={"channel": "whatsapp"},
            headers=WRITE,
        )
        await world.tick()
        world.later(seconds=5)
        await world.phone_writes("Only two visitor cars fit there, the others stand outside.")
        world.sync()
        path, old = f"/better/{card['id']}", card["mark"]
        for body in ({"keep": True, "seen": old}, {"keep": True}, {"keep": False, "seen": old}):
            said = await _send(world, "POST", path, body, 409)
            assert said["detail"] == training.CHANGED
        assert "visitor" not in rules.read(await _config(world)).knowledge()
        view = await _get(world)
        assert view["better"]["count"] == 1
        card = view["better"]["cards"][0]
        assert card["words"].startswith("Only two visitor cars") and card["mark"] != old

        body = {"keep": keep, "seen": card["mark"]}
        done = await _send(world, "POST", path, body)
        assert done["better"]["count"] == 0
        known = rules.read(await _config(world)).knowledge()
        assert ("Only two visitor cars" in known) is keep and "gate two" not in known
        await _send(world, "POST", path, body, 409)

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_who_fell_silent_in_the_evening_is_asked_once_in_the_morning(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await world.configure(LEADS)
        day = (datetime.now(IST) + timedelta(days=1)).date()
        world.now = datetime.combine(day, time(18), tzinfo=IST).astimezone(UTC)
        world.model.answer = {
            "reply": "Yes, covered. Do you have one car?",
            "handoff": False,
            "step": "ask",
        }
        await world.writes("whatsapp", "Is there parking?")
        await world.tick()

        async def ours() -> int:
            async with world.setup.sessions() as db:
                rows = (await db.scalars(select(LeadWhatsAppMessage))).all()
                return sum(row.direction == "out" for row in rows)

        sent = await ours()
        world.later(hours=3)  # nine in the evening
        await world.tick()
        assert await ours() == sent
        world.later(hours=12)  # nine: too early
        await world.tick()
        assert await ours() == sent
        world.later(hours=1, minutes=30)
        await world.tick()
        assert await ours() == sent + 1
        for _ in range(3):
            world.later(hours=2)
            await world.tick()
        assert await ours() == sent + 1

    live(postgres_harness, tmp_path, monkeypatch, story)
