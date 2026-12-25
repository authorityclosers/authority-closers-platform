"""What an open chat hears of the AI, a plain thanks, the time we owe an answer, and what a
template counts for, on a real database.

Disposable loopback PostgreSQL, fictional people only; Meta and the model are stand-ins.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

import pytest
from sqlalchemy import select, update

from ac_platform.lead_desk.ai_replies import rules, turns, when
from ac_platform.lead_desk.models import (
    Lead,
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
    LeadWhatsAppTemplate,
)
from ac_platform.lead_desk.whatsapp import budget
from tests.database.test_ai_replies_trust_postgresql import BASE, World
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_lead_desk_ai_replies_postgresql import CALLER, WRITE
from tests.database.test_lead_desk_chat_turn_edges_postgresql import seller_sends
from tests.database.test_lead_desk_chat_turn_postgresql import SUGGEST, play
from tests.database.test_lead_desk_whatsapp_postgresql import FakeCloud
from tests.unit.lead_desk_ai_replies.businesses import HOMES

Fixture = Any
UNSURE = {"reply": "", "handoff": True, "reason": "unsure"}


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


async def tick(world: World) -> None:
    """A moment after they stopped typing."""
    world.later(seconds=30)
    await world.tick()


async def look(world: World) -> dict[str, Any]:
    got = await cast(Any, world).http.get(f"{BASE}/leads/{world.ids.asha}/ai")
    assert got.status_code == 200, got.text
    return cast(dict[str, Any], got.json())


async def suggest(world: World) -> dict[str, Any]:
    got = await cast(Any, world).http.post(
        f"{BASE}/leads/{world.ids.asha}/ai-draft", json={"channel": "whatsapp"}, headers=WRITE
    )
    assert got.status_code == 200, got.text
    return cast(dict[str, Any], got.json())


async def stamp(world: World) -> str:
    async with world.setup.sessions() as db:
        lead = await db.get(Lead, world.ids.asha)
        assert lead is not None
        found = await turns.gate.turn(db, lead, "whatsapp", world.now)
        return await turns.stamp(db, found, "whatsapp")


async def follow(world: World, plan: dict[str, Any]) -> None:
    made = await cast(Any, world).http.post(
        f"{BASE}/leads/{world.ids.asha}/follow-up",
        json={
            "command_id": str(uuid4()),
            "expected_revision": plan["revision"],
            "at": plan["at"],
        },
        headers=WRITE,
    )
    assert made.status_code == 200, made.text


def test_an_open_chat_hears_that_the_ai_ended_without_a_draft(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(SUGGEST)
        world.model.answer = UNSURE
        await world.writes("whatsapp", "How long does set-up take?")
        before = await stamp(world)
        assert (await look(world))["ended"] == {}
        await tick(world)
        assert len(world.model.asked) == 1
        assert await stamp(world) != before
        shown = await look(world)
        ended = shown["ended"]["whatsapp"]
        assert (ended["status"], ended["reason"]) == ("handoff", "unsure") and ended["words"]
        assert ended["messageId"] == shown["turns"]["whatsapp"]["newestId"]
        ready = shown["readyNow"]["whatsapp"]
        assert ready["text"] == "Good question. I'll check and write to you here."
        # The first tap tells what is known; nothing is asked and nothing is paid.
        first = await suggest(world)
        assert (first["status"], first["reason"], first["earlier"]) == ("handoff", "unsure", True)
        await tick(world)
        assert len(world.model.asked) == 1
        # The second one asks once more.
        world.model.answer = None
        second = await suggest(world)
        assert (second["status"], second["earlier"]) == ("queued", False)
        await tick(world)
        assert len(world.model.asked) == 2
        assert (await look(world))["ended"] == {}
        # A newer message: what was said of the older one is over.
        world.model.answer = UNSURE
        await world.writes("whatsapp", "And who does it?")
        assert (await look(world))["ended"] == {}

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_plain_thanks_is_never_sent_to_the_ai(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(SUGGEST)
        await world.writes("whatsapp", "Ok thanks")
        await tick(world)
        assert world.model.asked == [] and await world.rows() == []
        shown = await look(world)
        assert shown["ended"] == {} and shown["readyNow"] == {}
        for _ in range(2):
            told = await suggest(world)
            assert (told["status"], told["reason"], told["earlier"]) == ("handoff", "thanks", False)
            assert told["words"] == "They only said thanks or ok. No reply is needed."
            await tick(world)
        shown = await look(world)
        assert world.model.asked == [] and shown["readyNow"] == {} and shown["ended"] == {}
        # A question with it is read as one.
        await world.writes("whatsapp", "ok, price?")
        await tick(world)
        assert (await look(world))["ended"]["whatsapp"]["reason"] == "price"
        await seller_sends(world, "sent", "We'll tell you on the call.")
        await world.writes("whatsapp", "Is parking covered?")
        await world.writes("whatsapp", "ok thanks")
        await tick(world)
        assert len(world.model.asked) == 1

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_the_ai_on_its_own_leaves_a_thanks_alone(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(HOMES)
        await world.writes("whatsapp", "धन्यवाद")
        await tick(world)
        [row] = await world.rows()
        assert (row.outcome, row.reason) == ("handoff", "thanks")
        assert world.model.asked == [] and FakeCloud.sent == [] and await world.bell() == []
        turn = (await look(world))["turns"]["whatsapp"]
        assert (turn["state"], turn["why"]) == ("quiet", "thanks")

    play(postgres_harness, tmp_path, monkeypatch, story)


async def template_goes(world: World, body: str | None) -> None:
    async with world.setup.sessions() as db, db.begin():
        number = await db.scalar(select(LeadWhatsAppNumber))
        assert number is not None
        db.add(
            LeadWhatsAppMessage(
                id=uuid4(),
                tenant_id=world.ids.tenant,
                number_id=number.id,
                lead_id=world.ids.asha,
                wa_id=CALLER,
                direction="out",
                kind="template",
                template_name="sunday_visit",
                body=body,
                status="sent",
                sent_by_person_id=world.ids.seller,
                created_at=world.now,
            )
        )


def test_ok_to_an_offer_or_a_template_still_reaches_somebody(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(SUGGEST)
        await seller_sends(world, "sent", "Kal 5 baje call karu")
        await world.writes("whatsapp", "ok")
        await tick(world)
        assert len(world.model.asked) == 1
        assert (await look(world))["readyNow"]["whatsapp"]["byAi"] is True
        # A template is no turn for the AI, but its question is a question.
        world.later(seconds=1)
        await template_goes(world, "Would you like to see the flat on Sunday?")
        await world.writes("whatsapp", "ok thanks")
        await tick(world)
        assert len(world.model.asked) == 2
        assert "see the flat on Sunday" not in str(world.model.asked)
        world.later(seconds=1)
        await template_goes(world, "Thank you for your visit.")
        await world.writes("whatsapp", "ok thanks")
        await tick(world)
        assert len(world.model.asked) == 2

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_holding_answer_offers_a_time_to_write_back(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(SUGGEST)
        await world.writes("whatsapp", "How long does set-up take?")
        assert (await look(world))["followUp"] == {}
        world.sync()
        await seller_sends(world, "sent", "Good question. I'll check and write to you here.")
        early = when.write_back(turns.USUAL_HOURS, datetime.now(UTC))
        plan = (await look(world))["followUp"]["whatsapp"]
        late = when.write_back(turns.USUAL_HOURS, datetime.now(UTC))
        assert early <= datetime.fromisoformat(plan["at"]) <= late
        assert (plan["why"], plan["replaces"]) == ("promised", None)
        assert plan["label"].startswith("Follow up ")
        # One that stands later is named, one that stands before is enough.
        for days, offered in ((9, True), (0, False)):
            stands = late + timedelta(days=days)
            async with world.setup.sessions() as db, db.begin():
                await db.execute(update(Lead).values(next_action_at=stands))
            shown = (await look(world))["followUp"]
            assert bool(shown) is offered
            if offered:
                assert datetime.fromisoformat(shown["whatsapp"]["replaces"]) == stands
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(Lead).values(next_action_at=None))
        # A smile or a "thank you" behind it changes nothing; a real answer ends it.
        world.sync()
        await seller_sends(world, "sent", "😊")
        assert (await look(world))["followUp"]
        world.sync()
        await seller_sends(world, "sent", "Thank you")
        assert (await look(world))["followUp"]
        world.sync()
        await seller_sends(world, "failed", "Set-up takes two days.")
        assert (await look(world))["followUp"]
        world.sync()
        await seller_sends(world, "sent", "Set-up takes two days.")
        assert (await look(world))["followUp"] == {}
        # Said again and planned: nothing more to offer.
        world.sync()
        await seller_sends(world, "sent", "Main check karke batata hoon.")
        await follow(world, (await look(world))["followUp"]["whatsapp"])
        assert (await look(world))["followUp"] == {}
        # After a stop nobody is told to write.
        world.sync()
        await seller_sends(world, "sent", "I'll check and write to you here.")
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(Lead).values(next_action_at=None))
        assert (await look(world))["followUp"]
        await world.writes("whatsapp", "STOP")
        assert (await look(world))["followUp"] == {}

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_reminder_of_somebody_who_said_stop_says_so(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        http, lead = cast(Any, world).http, f"{BASE}/leads/{world.ids.asha}"
        await world.configure(SUGGEST)
        await world.writes("whatsapp", "Is parking covered?")
        async with world.setup.sessions() as db, db.begin():
            await db.execute(
                update(Lead)
                .where(Lead.id == world.ids.asha)
                .values(
                    owner_person_id=world.ids.me,
                    stage="follow_up",
                    next_action_at=datetime.now(UTC) + timedelta(minutes=40),
                )
            )
        item = (await http.get(f"{BASE}/soon")).json()["item"]
        assert item["stopped"] is False and "stop" not in item["words"]
        told = (await http.get(f"{lead}/alert")).json()
        assert told["stopped"] is False and "stop" not in told["title"]
        await world.writes("whatsapp", "STOP")
        item = (await http.get(f"{BASE}/soon")).json()["item"]
        assert item["stopped"] is True and item["words"].endswith(" · they said stop")
        told = (await http.get(f"{lead}/alert")).json()
        assert told["stopped"] is True
        assert told["title"] == "Follow-up: Asha Fictional said stop"
        assert told["body"].startswith("They asked for no more messages")

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_what_a_template_counts_for_and_whether_one_can_write_freely(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        http, lead = cast(Any, world).http, f"{BASE}/leads/{world.ids.asha}"
        await world.configure(rules.Settings())
        now = datetime.now(UTC)
        async with world.setup.sessions() as db, db.begin():
            number = await db.scalar(select(LeadWhatsAppNumber))
            assert number is not None
            for category in ("UTILITY", "MARKETING"):
                db.add(
                    LeadWhatsAppTemplate(
                        id=uuid4(),
                        tenant_id=world.ids.tenant,
                        number_id=number.id,
                        waba_id=number.waba_id,
                        name=category.lower(),
                        language="en",
                        category=category,
                        status="APPROVED",
                        components=[{"type": "BODY", "text": "Your visit is on Sunday."}],
                        synced_at=now,
                        created_at=now,
                        updated_at=now,
                    )
                )
        shown = (await http.get(f"{lead}/whatsapp")).json()
        assert shown["freely"] is False
        assert {one["name"]: one["cost"] for one in shown["templates"]} == {
            name.lower(): float(budget.rupees(budget.price(name, CALLER)))
            for name in ("UTILITY", "MARKETING")
        }
        await world.writes("whatsapp", "Is parking covered?")
        assert (await http.get(f"{lead}/whatsapp")).json()["freely"] is True
        await world.writes("whatsapp", "STOP")
        assert (await http.get(f"{lead}/whatsapp")).json()["freely"] is False

    play(postgres_harness, tmp_path, monkeypatch, story)
