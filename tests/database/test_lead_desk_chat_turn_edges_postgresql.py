"""The turn of a chat at its edges: answers that cross, get lost or come late, and who hears it
then. Disposable loopback PostgreSQL, fictional people only; Meta and the model are stand-ins.
"""

from __future__ import annotations

import asyncio
from collections import Counter
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import select, update

from ac_platform.lead_desk import chat_push
from ac_platform.lead_desk.ai_replies import cli, gate, runner
from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.models import (
    Lead,
    LeadAiReply,
    LeadDeskSettings,
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
)
from ac_platform.lead_desk.whatsapp import budget, cloud, dispatch
from ac_platform.lead_desk.whatsapp import inbox as whatsapp
from tests.database.test_ai_replies_trust_postgresql import BASE, WITH_PRICES, World
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_lead_desk_ai_replies_postgresql import WRITE
from tests.database.test_lead_desk_chat_turn_postgresql import (
    SUGGEST,
    back_date,
    phone,
    play,
    rings,
    says_here,
    turn,
    words,
)
from tests.database.test_lead_desk_social_postgresql import FakeGraph
from tests.database.test_lead_desk_whatsapp_postgresql import CALLER, NUMBER_ID, FakeCloud

Fixture = Any
NIGHT = {"days": [0, 1, 2, 3, 4, 5, 6], "start": "10:00", "end": "19:00"}


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


async def old_leads(world: World) -> None:
    async with world.setup.sessions() as db, db.begin():
        await db.execute(update(Lead).values(created_at=world.now - timedelta(days=5)))


async def settings(world: World, **more: Any) -> None:
    async with world.setup.sessions() as db, db.begin():
        row = await db.scalar(select(LeadDeskSettings))
        assert row is not None
        row.config = {**row.config, **more}


async def seller_sends(world: World, status: str, text: str = "Yes, it is.") -> None:
    """A message the seller wrote in the app, as it stands afterwards."""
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
                kind="text",
                body=text,
                status=status,
                error_code="131000" if status == "failed" else None,
                sent_by_person_id=world.ids.seller,
                created_at=world.now,
            )
        )


async def many_chats(world: World, count: int, *, first: int = 0) -> list[UUID]:
    """This many of the seller's leads write in the same moment."""
    ids = []
    async with world.setup.sessions() as db, db.begin():
        number = await db.scalar(select(LeadWhatsAppNumber))
        asha = await db.get(Lead, world.ids.asha)
        assert number is not None and asha is not None
        for place in range(first, first + count):
            same = {column.key: getattr(asha, column.key) for column in Lead.__table__.columns}
            lead = Lead(
                **{
                    **same,
                    "id": uuid4(),
                    "name": f"Fictional {place}",
                    "phone": f"+9180000{place:05d}",
                    "created_at": world.now - timedelta(days=5),
                }
            )
            db.add(lead)
            ids.append(lead.id)
            db.add(
                LeadWhatsAppMessage(
                    id=uuid4(),
                    tenant_id=world.ids.tenant,
                    number_id=number.id,
                    lead_id=lead.id,
                    wa_id=f"9180000{place:05d}",
                    direction="in",
                    wamid=f"wamid.MANY{place}",
                    kind="text",
                    body="Is parking covered?",
                    status="received",
                    meta_time=world.now,
                    created_at=world.now,
                )
            )
    return ids


# ----- never two answers ---------------------------------------------------------------------


@pytest.mark.parametrize("channel", ["whatsapp", "messenger"])
def test_an_answer_that_left_before_a_restart_is_not_sent_again(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, channel: str
) -> None:
    async def story(world: World) -> None:
        meta: Any = FakeCloud if channel == "whatsapp" else FakeGraph
        name = "send_text" if channel == "whatsapp" else "send"
        real = getattr(meta, name)

        async def cut_off(self: Any, *args: Any, **kwargs: Any) -> str:
            await real(self, *args, **kwargs)
            raise asyncio.CancelledError  # the process ends before the answer is read

        await world.writes(channel, "Is parking covered?")
        async with httpx.AsyncClient() as client:
            world.later(seconds=1)
            await runner.tick(world.setup.sessions, client, now=world.now)
            await cli.thinking_pass(world.setup.sessions, lambda _: world.model, now=world.now)
            monkeypatch.setattr(meta, name, cut_off)
            with pytest.raises(asyncio.CancelledError):
                await runner.settle(world.setup.sessions, client, now=world.now)
        monkeypatch.setattr(meta, name, real)
        assert len(meta.sent) == 1
        for _ in range(3):
            world.later(seconds=10)
            await world.tick()
        assert len(meta.sent) == 1

    play(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("what", ["words", "photo"])
def test_the_ai_stays_out_while_a_persons_message_is_on_its_way(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, what: str
) -> None:
    async def story(world: World) -> None:
        http = cast(Any, world).http
        lead = f"{BASE}/leads/{world.ids.asha}"
        await world.writes("whatsapp", "Is parking covered?")
        async with httpx.AsyncClient() as client:
            world.later(seconds=1)
            await runner.tick(world.setup.sessions, client, now=world.now)
            await cli.thinking_pass(world.setup.sessions, lambda _: world.model, now=world.now)
        looked = []

        async def meanwhile(self: Any, *args: Any, **kwargs: Any) -> str:
            async with httpx.AsyncClient() as client:
                looked.append(
                    await asyncio.wait_for(
                        runner.settle(world.setup.sessions, client, now=world.now), 5
                    )
                )
            FakeCloud.sent.append(kwargs)
            return "770001"

        for name in ("send_text", "upload_media", "send_media"):
            monkeypatch.setattr(FakeCloud, name, meanwhile, raising=False)
        if what == "words":
            sent = await http.post(
                f"{lead}/whatsapp",
                json={"commandId": str(uuid4()), "text": "Yes, it is."},
                headers=WRITE,
            )
        else:
            sent = await http.post(
                f"{lead}/whatsapp/file?commandId={uuid4()}&filename=plan.pdf",
                content=b"%PDF-1.4 fictional",
                headers=WRITE,
            )
        assert sent.status_code == 200, sent.text
        assert looked and all(one["sent"] == 0 for one in looked)
        await world.tick()
        async with world.setup.sessions() as db:
            by_ai = await db.scalars(
                select(LeadWhatsAppMessage.id).where(LeadWhatsAppMessage.auto == "ai_reply")
            )
            assert by_ai.all() == []

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_two_messages_in_one_delivery_get_one_answer_to_the_newest(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        world.later(seconds=1)
        said = ["Is there a lift?", "Is parking covered?"]
        async with world.setup.sessions() as db, db.begin():
            # Meta doesn't promise the order inside one delivery.
            await whatsapp.receive(
                db,
                cloud.Delivery(
                    inbound=[
                        cloud.Inbound(
                            NUMBER_ID,
                            CALLER,
                            f"wamid.TWO{place}",
                            "text",
                            said[place],
                            None,
                            world.now - timedelta(seconds=3 - place),
                            None,
                        )
                        for place in (1, 0)
                    ]
                ),
                now=world.now,
            )
        assert (await turn(world)).said == said[1]
        await says_here(world, lead_id=world.ids.asha, channel="whatsapp", doing="typing")
        assert (await world.tick())["sent"] == 0  # typing holds this one as any other
        await says_here(world)
        for _ in range(3):
            await world.tick()
        assert len(FakeCloud.sent) == 1
        assert (await turn(world)).state == "quiet"

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_an_answer_to_older_words_never_leaves(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.writes("whatsapp", "Is parking covered?")
        async with httpx.AsyncClient() as client:
            world.later(seconds=1)
            await runner.tick(world.setup.sessions, client, now=world.now)
            await cli.thinking_pass(world.setup.sessions, lambda _: world.model, now=world.now)
            await world.writes("whatsapp", "No, I meant the lift. Is there one?")
            out = await runner.settle(world.setup.sessions, client, now=world.now)
        assert out["sent"] == 0 and FakeCloud.sent == []
        await world.tick()
        assert len(FakeCloud.sent) == 1

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_typed_words_wait_once_when_a_teammate_was_faster(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        http = cast(Any, world).http
        lead = f"{BASE}/leads/{world.ids.asha}"
        await world.configure(SUGGEST)
        await world.writes("whatsapp", "Is parking covered?")
        seen = str((await turn(world)).newest_id)
        world.later(seconds=1)
        await seller_sends(world, "sent")
        body = {"commandId": str(uuid4()), "text": "Yes, covered.", "seenId": seen}
        held = await http.post(f"{lead}/whatsapp", json=body, headers=WRITE)
        assert held.status_code == 409 and "teammate" in held.json()["detail"]
        assert FakeCloud.sent == []

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_ready_answer_never_goes_under_newer_words(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        http = cast(Any, world).http
        lead = f"{BASE}/leads/{world.ids.asha}"
        await world.configure(SUGGEST)
        await world.writes("whatsapp", "Is parking covered?")
        seen = str((await turn(world)).newest_id)
        await world.writes("whatsapp", "This is a fraud, give my money back")
        body = {"commandId": str(uuid4()), "text": "Yes, it is.", "seenId": seen, "ready": True}
        held = await http.post(f"{lead}/whatsapp", json=body, headers=WRITE)
        assert held.status_code == 409 and "wrote again" in held.json()["detail"]
        # A tap that doesn't say what it was shown for sends nothing either.
        for blind in ({}, {"messageId": str((await turn(world)).newest_id)}):
            tap = {"channel": "whatsapp", "what": "send_ready", **blind}
            assert (
                await http.post(f"{lead}/chat-answer", json=tap, headers=WRITE)
            ).status_code == 409
        assert FakeCloud.sent == []

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_typing_on_the_computer_holds_while_the_phone_is_open_elsewhere(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.writes("whatsapp", "Is parking covered?")
        await says_here(
            world, lead_id=world.ids.asha, channel="whatsapp", doing="typing", device="computer"
        )
        await says_here(world, device="phone")
        assert (await turn(world)).writing == world.ids.seller
        assert (await world.tick())["sent"] == 0
        # The computer itself says that the box is empty.
        await says_here(world, device="computer")
        assert (await world.tick())["sent"] == 1

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_the_monthly_limit_stops_the_ai_and_somebody_hears_it(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        monkeypatch.setattr(budget, "price", lambda *_: budget.RUPEE)
        await old_leads(world)
        await phone(world, world.ids.seller)
        async with world.setup.sessions() as db, db.begin():
            number = await db.scalar(select(LeadWhatsAppNumber))
            assert number is not None
            number.config = {**(number.config or {}), budget.KEY: {"rupees": 1, "revision": 1}}
        world.now = datetime.now(UTC)
        await world.writes("whatsapp", "Is parking covered?")
        assert (await world.tick())["sent"] == 1
        world.later(minutes=1)
        await world.writes("whatsapp", "Is there a lift?")
        assert (await world.tick())["sent"] == 0
        assert len(FakeCloud.sent) == 1
        assert (await turn(world)).state == "waiting_for_person"
        assert await rings(world) == [world.ids.seller]

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_nothing_leaves_by_itself_after_a_day(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.writes("whatsapp", "Is parking covered?")
        async with httpx.AsyncClient() as client:
            world.later(seconds=1)
            await runner.tick(world.setup.sessions, client, now=world.now)
            await cli.thinking_pass(world.setup.sessions, lambda _: world.model, now=world.now)
            async with world.setup.sessions() as db, db.begin():
                await db.execute(
                    update(LeadWhatsAppMessage).values(
                        meta_time=world.now - timedelta(hours=24, minutes=1)
                    )
                )
            await runner.settle(world.setup.sessions, client, now=world.now)
        assert FakeCloud.sent == []

    play(postgres_harness, tmp_path, monkeypatch, story)


# ----- the AI stays away -----------------------------------------------------------------------


def test_keep_it_with_me_holds_after_their_own_answer(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await back_date(world, timedelta(hours=3))
        async with world.setup.sessions() as db, db.begin():
            lead = await db.get(Lead, world.ids.asha)
            assert lead is not None
            desk = world.desk(db, world.ids.seller, "member")
            await gate.hand(desk, lead, "whatsapp", "person", keep=True)
            await db.flush()
        world.later(minutes=1)
        await world.phone_writes("Hello, I look after you myself.")
        await world.writes("whatsapp", "Is parking covered?")
        for _ in range(8):
            world.later(minutes=1)
            await world.tick()
        assert FakeCloud.sent == []
        now_is = await turn(world)
        assert (now_is.state, now_is.keep, now_is.back_at) == ("waiting_for_person", True, None)

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_no_reply_needed_also_stops_an_answer_on_its_way(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await back_date(world, timedelta(hours=1))
        await world.writes("whatsapp", "Is parking covered?")
        async with httpx.AsyncClient() as client:
            world.later(seconds=1)
            await runner.tick(world.setup.sessions, client, now=world.now)
            await cli.thinking_pass(world.setup.sessions, lambda _: world.model, now=world.now)
        async with world.setup.sessions() as db, db.begin():
            lead = await db.get(Lead, world.ids.asha)
            assert lead is not None
            await gate.done(world.desk(db, world.ids.seller, "member"), lead, "whatsapp")
        await world.tick()
        assert FakeCloud.sent == []

    play(postgres_harness, tmp_path, monkeypatch, story)


# ----- never silent for good --------------------------------------------------------------------


async def heard_within(world: World, minutes: int, *, ticks: bool = True) -> Counter[UUID]:
    """Who the phones ring for in this time, with the AI's loop and the alerts' pass running."""
    found: Counter[UUID] = Counter()
    async with httpx.AsyncClient() as client:
        for _ in range(minutes * 2):
            world.later(seconds=30)
            if ticks:
                await runner.tick(world.setup.sessions, client, now=world.now)
            async with world.setup.sessions() as db, db.begin():
                found.update(a.person_id for a in await chat_push.collect(db, world.now))
    return found


def test_a_message_the_ai_never_answers_is_heard_by_somebody(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await back_date(world, timedelta(hours=2))
        await old_leads(world)
        await phone(world, world.ids.seller, world.ids.me)
        await world.writes("whatsapp", "Is parking covered?")
        # The model never comes back with anything.
        heard = await heard_within(world, 25)
        assert (await turn(world)).state == "waiting_for_person"
        assert heard[world.ids.seller] == 2 and heard[world.ids.me] == 1

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_an_answer_whatsapp_could_not_deliver_waits_for_a_person(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await old_leads(world)
        await phone(world, world.ids.seller)
        await world.writes("whatsapp", "Is parking covered?")
        assert (await world.tick())["sent"] == 1
        world.later(seconds=20)
        async with world.setup.sessions() as db, db.begin():
            await db.execute(
                update(LeadWhatsAppMessage)
                .where(LeadWhatsAppMessage.auto == "ai_reply")
                .values(status="failed", error_code="131026", error_title="Undeliverable")
            )
        now_is = await turn(world)
        assert (now_is.state, now_is.why) == ("waiting_for_person", "failed")
        assert await rings(world) == [world.ids.seller]
        await world.tick()
        assert len(FakeCloud.sent) == 1

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_sellers_message_that_failed_is_no_answer(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await back_date(world, timedelta(hours=2))
        await old_leads(world)
        await phone(world, world.ids.seller)
        await world.writes("whatsapp", "Is parking covered?")
        async with httpx.AsyncClient() as client:
            world.later(seconds=1)
            await runner.tick(world.setup.sessions, client, now=world.now)
        world.later(seconds=1)
        await seller_sends(world, "failed")
        await world.tick()
        assert len(FakeCloud.sent) == 1 or (await turn(world)).state == "waiting_for_person"

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_broadcast_answers_no_question(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(SUGGEST)
        await world.writes("whatsapp", "Is parking covered?")
        world.later(seconds=5)
        await seller_sends(world, "sent", "Festive greetings")
        async with world.setup.sessions() as db, db.begin():
            await db.execute(
                update(LeadWhatsAppMessage)
                .where(LeadWhatsAppMessage.direction == "out")
                .values(auto="broadcast", kind="template", sent_by_person_id=None)
            )
        assert (await turn(world)).state == "waiting_for_person"
        world.sync()
        rows = (await cast(Any, world).http.get(f"{BASE}/chats")).json()["threads"]
        assert [row["waiting"] for row in rows if row["leadId"] == str(world.ids.asha)] == [True]

    play(postgres_harness, tmp_path, monkeypatch, story)


# ----- who hears it, and how often -------------------------------------------------------------


def test_one_question_rings_twice_also_when_the_ai_hands_it_back(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await back_date(world, timedelta(hours=3))
        await old_leads(world)
        await phone(world, world.ids.seller, world.ids.me)
        await world.phone_writes("Hello, how can I help?")
        await world.writes("whatsapp", "What is the price of a 3 BHK?")
        found: Counter[UUID] = Counter()
        for _ in range(50):
            await world.tick()
            found.update(await rings(world, seconds=29))
        assert found == {world.ids.seller: 2, world.ids.me: 1}

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_thirty_messages_and_two_hundred_chats_are_no_storm(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await back_date(world, timedelta(hours=3))
        await world.configure(WITH_PRICES)
        await settings(world, ai_replies={"mode": "off"})
        await old_leads(world)
        await phone(world, world.ids.seller, world.ids.me)
        burst: Counter[UUID] = Counter()
        for place in range(30):
            await world.writes("whatsapp", f"Message {place}")
            if place % 10 == 9:
                burst.update(await rings(world, seconds=1))
        assert burst[world.ids.seller] == 1

        world.later(minutes=10)
        await many_chats(world, 200)
        crowd: Counter[UUID] = Counter()
        for _ in range(8):
            crowd.update(await rings(world, seconds=30))
        assert 1 <= crowd[world.ids.seller] <= 4
        # One of them says how many wait.
        async with world.setup.sessions() as db:
            config = await db.scalar(select(LeadDeskSettings.config)) or {}
        more = [
            mine.get("more", 0)
            for entry in chat_push.told(config).values()
            for mine in entry["heard"].values()
        ]
        assert max(more) >= 190

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_more_chats_than_the_ledger_keeps_ring_nobody_again(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await back_date(world, timedelta(hours=3))
        await settings(world, ai_replies={"mode": "off"})
        await old_leads(world)
        await phone(world, world.ids.seller)
        monkeypatch.setattr(chat_push, "KEEP", 5)
        await many_chats(world, 12)
        told: Counter[str] = Counter()
        for _ in range(9):  # four and a half minutes: before anything rings a second time
            world.later(seconds=30)
            async with world.setup.sessions() as db, db.begin():
                told.update(str(a.lead_id) for a in await chat_push.collect(db, world.now))
        assert sum(told.values()) == 1

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_the_morning_waits_for_the_end_of_a_call(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        world.now = (world.now - timedelta(days=2)).astimezone(IST).replace(hour=22, minute=0)
        await settings(world, ai_replies={"mode": "off"}, work_hours=NIGHT)
        await old_leads(world)
        await phone(world, world.ids.seller)
        await world.writes("whatsapp", "Is parking covered?")
        assert await rings(world) == []
        world.later(hours=11, minutes=59)
        await says_here(world, front=False, call=True)
        assert await rings(world, minutes=2) == []
        await says_here(world, front=False, call=False)
        assert await rings(world, minutes=1) == [world.ids.seller]

    play(postgres_harness, tmp_path, monkeypatch, story)


async def _in_app(world: World, person: UUID) -> list[chat_push.InApp]:
    async with world.setup.sessions() as db:
        config = await db.scalar(select(LeadDeskSettings.config)) or {}
        return await chat_push.in_app(world.desk(db, person, "member"), config, world.now)


@pytest.mark.parametrize("choice", [{"chats": False}, {"quiet": True}])
def test_a_persons_own_choice_holds_also_for_what_is_urgent(
    postgres_harness: Fixture,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    choice: dict[str, bool],
) -> None:
    async def story(world: World) -> None:
        local = (world.now - timedelta(days=2)).astimezone(IST)
        world.now = local.replace(hour=22, minute=0)
        who = {str(world.ids.seller): choice}
        await settings(world, ai_replies={"mode": "off"}, work_hours=NIGHT, notify=who)
        await old_leads(world)
        await phone(world, world.ids.seller)
        await world.writes("whatsapp", "Urgent, call me immediately")
        assert await rings(world) == []
        await settings(world, notify={})
        assert await rings(world) == [world.ids.seller]

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_new_lead_is_told_as_a_new_lead_only(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await back_date(world, timedelta(hours=1))
        await settings(world, ai_replies={"mode": "off"})
        await phone(world, world.ids.seller)
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(Lead).values(created_at=world.now))
        await world.writes("whatsapp", "Is parking covered?")
        assert await rings(world) == []
        world.later(minutes=3)
        await world.writes("whatsapp", "Hello?")
        assert await rings(world) == [world.ids.seller]

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_nobody_hands_a_complaint_to_the_ai(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.writes("whatsapp", "This is a fraud, give my money back")
        tap = {
            "channel": "whatsapp",
            "what": "let_ai",
            "messageId": str((await turn(world)).newest_id),
        }
        lead = f"{BASE}/leads/{world.ids.asha}"
        refused = await cast(Any, world).http.post(f"{lead}/chat-answer", json=tap, headers=WRITE)
        assert refused.status_code == 409 and "Only a person" in refused.json()["detail"]
        assert (await turn(world)).state == "waiting_for_person"

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_lead_that_moved_says_nothing_to_the_one_who_had_it(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await back_date(world, timedelta(hours=1))
        await settings(world, ai_replies={"mode": "off"})
        await old_leads(world)
        await phone(world, world.ids.seller, world.ids.me)
        await world.writes("whatsapp", "Is parking covered?")
        assert await rings(world) == [world.ids.seller]
        assert len(await _in_app(world, world.ids.seller)) == 1
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(Lead).values(owner_person_id=world.ids.me))
        assert await _in_app(world, world.ids.seller) == []
        await world.writes("whatsapp", "My budget is private")
        assert await words(world, world.ids.seller) is None
        assert world.ids.seller not in await rings(world, minutes=6)

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_held_answer_does_not_stop_the_others(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        monkeypatch.setattr(runner, "SETTLE_BATCH", 1)
        await world.writes("whatsapp", "Is parking covered?")
        await world.writes("messenger", "Is parking covered?")
        await says_here(world, lead_id=world.ids.asha, channel="whatsapp", doing="typing")
        assert (await world.tick())["sent"] == 1

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_ready_answer_the_limit_refused_is_not_called_sent(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        http = cast(Any, world).http
        await world.configure(SUGGEST)
        await world.writes("whatsapp", "Price?")
        world.later(seconds=30)
        await world.tick()
        shown = (await http.get(f"{BASE}/leads/{world.ids.asha}/ai")).json()
        ready = shown["readyNow"]["whatsapp"]

        async def full(*_: Any, **__: Any) -> None:
            raise cloud.WhatsAppError("This month's limit is reached.")

        guard = dispatch.guard
        monkeypatch.setattr(dispatch, "guard", full)
        tap = {
            "channel": "whatsapp",
            "what": "send_ready",
            "messageId": ready["messageId"],
            "text": ready["text"],
        }
        refused = await http.post(
            f"{BASE}/leads/{world.ids.asha}/chat-answer", json=tap, headers=WRITE
        )
        assert refused.status_code == 409 and "limit" in refused.json()["detail"]
        assert FakeCloud.sent == []
        # Once there is room again the same tap sends it.
        monkeypatch.setattr(dispatch, "guard", guard)
        for _ in range(2):
            tapped = await http.post(
                f"{BASE}/leads/{world.ids.asha}/chat-answer", json=tap, headers=WRITE
            )
        assert len(FakeCloud.sent) == 1, tapped.text

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_an_open_screen_nobody_sits_at_ends_on_the_phone(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await back_date(world, timedelta(hours=2))
        await settings(world, ai_replies={"mode": "off"})
        await old_leads(world)
        await phone(world, world.ids.seller)
        await world.writes("whatsapp", "Is parking covered?")
        rung = []
        for look in range(40):  # ten minutes with the app open on another page
            await says_here(world, device="computer")
            rung += await rings(world, seconds=15)
            if look == 8:
                await world.writes("whatsapp", "Hello?")
        assert rung == [world.ids.seller]

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_payment_nobody_answered_keeps_the_ai_away_the_next_day(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.writes("whatsapp", "I paid the booking amount, please confirm the payment")
        await back_date(world, timedelta(hours=30))
        await world.writes("whatsapp", "Is parking covered?")
        now_is = await turn(world)
        assert (now_is.state, now_is.why) == ("waiting_for_person", "payment")
        for _ in range(3):
            await world.tick()
        async with world.setup.sessions() as db:
            went = await db.scalars(select(LeadAiReply.outcome))
            assert "sent" not in set(went.all())

    play(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize(
    ("now_at", "planned", "heard"),
    [
        ("00:10", "16:00", False),  # today, but nobody is woken for it
        ("08:00", "16:00", True),
        ("23:50", "00:30", True),  # tomorrow by the calendar, in forty minutes
        ("21:00", None, False),
        ("05:58", "12:00", False),
    ],
)
def test_a_meeting_around_midnight(
    postgres_harness: Fixture,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    now_at: str,
    planned: str | None,
    heard: bool,
) -> None:
    async def story(world: World) -> None:
        hour, minute = (int(part) for part in now_at.split(":"))
        local = (world.now - timedelta(days=2)).astimezone(IST)
        local = local.replace(hour=hour, minute=minute, second=0, microsecond=0)
        world.now = local
        await settings(world, ai_replies={"mode": "off"}, work_hours=NIGHT)
        await old_leads(world)
        if planned is not None:
            meets = local.replace(hour=int(planned[:2]), minute=int(planned[3:]))
            meets += timedelta(days=1 if meets < local else 0)
            async with world.setup.sessions() as db, db.begin():
                await db.execute(update(Lead).values(next_action_at=meets))
        await phone(world, world.ids.seller)
        await world.writes("whatsapp", "Is parking covered?")
        assert (await rings(world) == [world.ids.seller]) is heard

    play(postgres_harness, tmp_path, monkeypatch, story)
