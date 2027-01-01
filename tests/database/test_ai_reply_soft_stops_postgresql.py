"""Words that may be a stop, on PostgreSQL, with Meta and the model faked: nothing automatic goes
while nobody is sure, a person may still write, and the next message of theirs lifts it.

Every name and number is made up."""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from sqlalchemy import event, select, update

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk import outreach
from ac_platform.lead_desk.ai_replies import brain, gate, notices, service, turns
from ac_platform.lead_desk.models import (
    Lead,
    LeadEvent,
    LeadSocialAccount,
    LeadSocialMessage,
    LeadWhatsAppCampaignLead,
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
)
from ac_platform.lead_desk.social import graph
from ac_platform.lead_desk.social import inbox as social
from ac_platform.lead_desk.whatsapp import again, campaigns, cloud
from ac_platform.lead_desk.whatsapp import inbox as whatsapp
from ac_platform.lead_desk.whatsapp.http import install_whatsapp_http
from ac_platform.tenancy.models import Tenant
from tests.database.test_ai_replies_closing_postgresql import _model, _offer, _start
from tests.database.test_ai_replies_closing_postgresql import buttons as buttons
from tests.database.test_ai_replies_trust_postgresql import (
    BASE,
    CALLER,
    NUMBER,
    PAGE,
    PSID,
    World,
    live,
)
from tests.database.test_ai_replies_trust_postgresql import (
    postgres_harness as postgres_harness,  # noqa: PLC0414 - the fixture
)
from tests.database.test_ai_reply_stops_postgresql import (
    _always_closed,
    _campaigns,
    _sent,
    _standing,
    reads_twice,
)
from tests.database.test_lead_desk_ai_replies_postgresql import WRITE
from tests.database.test_lead_desk_social_postgresql import FakeGraph
from tests.database.test_lead_desk_whatsapp_postgresql import FakeCloud, _signed
from tests.unit.lead_desk_ai_replies.businesses import HOMES

Fixture = Any
DOUBT = "bas karo"


async def _lead(world: World, db: Any, lead_id: UUID | None = None) -> Lead:
    lead = await db.get(Lead, lead_id or world.ids.asha)
    assert lead is not None
    return cast(Lead, lead)


async def _turn(world: World, channel: str = "whatsapp") -> brain.Turn:
    async with world.setup.sessions() as db:
        who = world.ids.asha if channel == "whatsapp" else world.ids.ravi
        return await gate.turn(db, await _lead(world, db, who), channel, world.now)


async def _reasons(world: World) -> list[tuple[str, str | None]]:
    async with world.setup.sessions() as db:
        rows = (await db.scalars(select(LeadWhatsAppCampaignLead))).all()
        return sorted((row.status, row.reason) for row in rows)


async def _due(world: World) -> int:
    cfg = cloud.config()
    assert cfg is not None
    api = cast(Any, FakeCloud(cfg))
    return (await campaigns.send_due(world.setup.sessions, cfg, api, now=world.now))["sent"]


async def _on_screen(db: Any, lead: UUID, channel: str = "whatsapp") -> UUID | None:
    """The newest message of theirs in this chat: what a teammate who opens it sees."""
    table: Any = LeadWhatsAppMessage if channel == "whatsapp" else LeadSocialMessage
    found = await db.scalar(
        select(table.id)
        .where(table.lead_id == lead, table.direction == "in")
        .order_by(table.created_at.desc())
        .limit(1)
    )
    return cast(UUID | None, found)


async def _tap(world: World, db: Any, lead: Lead, channel: str = "whatsapp") -> None:
    """ "Not a stop", on a screen that shows everything."""
    shown = await gate.turn(db, lead, channel, world.now)
    desk = world.desk(db, world.ids.seller, "member")
    await gate.go_on(desk, lead, channel, message_id=shown.newest_id, held=shown.held)


async def _told(world: World, wamid: str | None, *states: str) -> None:
    """What Meta says of a WhatsApp message that left."""
    said = [cloud.Status(NUMBER, str(wamid), state, world.now, None, None) for state in states]
    async with world.setup.sessions() as db, db.begin():
        await whatsapp.receive(db, cloud.Delivery(statuses=said), now=world.now)


async def _by_hand(
    world: World,
    body: str = "Sorry, which one do you mean?",
    *,
    seen: UUID | None = None,
    reaches: bool = True,
) -> str | None:
    """A teammate answers on WhatsApp, and it reaches them."""
    cfg = cloud.config()
    assert cfg is not None
    async with world.setup.sessions() as db, db.begin():
        sent = await whatsapp.send(
            world.desk(db, world.ids.seller, "member"),
            cfg,
            cast(Any, FakeCloud(cfg)),
            world.ids.asha,
            command_id=uuid4(),
            number_id=None,
            body=body,
            template=None,
            language=None,
            values=[],
            seen_id=seen or await _on_screen(db, world.ids.asha),
        )
        wamid = sent.wamid
    if reaches:
        await _told(world, wamid, "sent", "delivered")
    return wamid


@pytest.mark.parametrize("channel", ["whatsapp", "messenger"])
@pytest.mark.parametrize("leads", [True, False])
@pytest.mark.parametrize(
    "text",
    [
        DOUBT,
        "Aur photo mat bhejo, ye final hai",
        "likhu naka, call kara",
        "Bhai roz offer bhejte ho, bas karo ab",
    ],
)
def test_while_nobody_is_sure_nothing_automatic_goes(
    postgres_harness: Fixture,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    channel: str,
    leads: bool,
    text: str,
) -> None:
    async def story(world: World) -> None:
        closed = _always_closed(monkeypatch)
        lead = world.ids.asha if channel == "whatsapp" else world.ids.ravi
        if leads:
            await _start(world)
        # One reading finds a stop: that ends no chat.
        _model(world, reply="Okay.", handoff=True, reason="stop")
        await world.writes(channel, text)
        await world.tick()
        assert _sent(channel) == []  # also no goodbye
        assert (await world.rows())[-1].outcome == "handoff"
        assert await _standing(world, lead, channel) == "rests"
        async with world.setup.sessions() as db:
            assert not await outreach.opt_outs(db, world.ids.tenant, lead)
            assert not await whatsapp.said_no(db, await _lead(world, db, lead))

        # It waits for a person, with the reason beside it.
        waits = await _turn(world, channel)
        assert waits.state == "waiting_for_person" and waits.rests
        assert turns.view(waits, {}, None).rests

        _model(world, reply="Yes, every day.", step="ask")
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(LeadWhatsAppNumber).values(config={"out_of_hours": closed}))
        await world.page(out_of_hours=closed, first_reply={"on": True, "text": "Welcome."})
        for hours in (0, 2, 3, 20):
            world.later(hours=hours, minutes=5)
            await world.tick()
            assert await world.fixed() == 0
        if channel == "whatsapp":
            assert (await _campaigns(world, lead))["sent"] == 0
            # A broadcast keeps their place for a day, a sequence goes on without them.
            assert await _reasons(world) == [("skipped", "may_stop"), ("waiting", "may_stop")]
            world.later(hours=25)
            assert await _due(world) == 0
            assert await _reasons(world) == [("skipped", "may_stop")] * 2
        assert _sent(channel) == []

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("channel", ["whatsapp", "messenger"])
def test_their_next_message_lifts_it(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, channel: str
) -> None:
    async def story(world: World) -> None:
        lead = world.ids.asha if channel == "whatsapp" else world.ids.ravi
        await world.writes(channel, DOUBT)
        await world.tick()
        assert _sent(channel) == [] and await _standing(world, lead, channel) == "rests"
        # The same once more lifts nothing.
        await world.writes(channel, "bas karo ab yaar")
        await world.tick()
        assert _sent(channel) == [] and await _standing(world, lead, channel) == "rests"
        await world.writes(channel, "Is parking covered?")
        await world.tick()
        assert await _standing(world, lead, channel) is None
        assert len(_sent(channel)) == 1 and not (await _turn(world, channel)).rests
        if channel == "whatsapp":
            world.later(hours=25)
            assert (await _campaigns(world, lead))["sent"] == 2

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_plain_no_from_before_stands_when_the_doubt_is_gone(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.writes("whatsapp", "We do not require this")
        await world.writes("whatsapp", DOUBT)
        await world.writes("whatsapp", "Is parking covered?")
        await world.tick()
        assert await _standing(world, world.ids.asha, "whatsapp") == "not_interested"
        assert FakeCloud.sent == []

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("how", ["app", "tap", "given back"])
def test_a_person_lifts_it(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, how: str
) -> None:
    async def story(world: World) -> None:
        await world.writes("whatsapp", DOUBT)
        await world.tick()
        assert FakeCloud.sent == []
        world.later(minutes=5)
        # The box is open: nobody has to say first that they agreed again.
        if how == "app":
            await _by_hand(world)
        elif how == "given back":
            async with world.setup.sessions() as db, db.begin():
                desk = world.desk(db, world.ids.seller, "member")
                seen = await _on_screen(db, world.ids.asha)
                await gate.hand(desk, await _lead(world, db), "whatsapp", "ai", seen_id=seen)
        else:
            shown = (await cast(Any, world).http.get(f"{BASE}/leads/{world.ids.asha}/ai")).json()
            chat = shown["turns"]["whatsapp"]
            assert chat["rests"] is True
            named = {"messageId": chat["newestId"], "held": chat["held"]}
            done = await cast(Any, world).http.post(
                f"{BASE}/leads/{world.ids.asha}/chat-answer",
                json={"channel": "whatsapp", "what": "go_on", **named},
                headers=WRITE,
            )
            assert done.status_code == 200, done.text
            assert done.json()["turns"]["whatsapp"]["rests"] is False
            world.sync()
        assert len(FakeCloud.sent) == (1 if how == "app" else 0)
        assert await _standing(world, world.ids.asha, "whatsapp") is None
        world.later(hours=25)
        assert (await _campaigns(world, world.ids.asha))["sent"] == 2

    live(postgres_harness, tmp_path, monkeypatch, story)


async def _queues(world: World) -> None:
    """A teammate answers on Messenger, with everything on the screen."""
    cfg = graph.config()
    assert cfg is not None
    async with world.setup.sessions() as db, db.begin():
        await social.send(
            world.desk(db, world.ids.seller, "member"),
            cfg,
            cast(Any, FakeGraph(cfg)),
            world.ids.ravi,
            command_id=uuid4(),
            channel="messenger",
            account_id=None,
            body="Sorry, which one do you mean?",
            queue=True,
            seen_id=await _on_screen(db, world.ids.ravi, "messenger"),
        )


async def _leaves(world: World) -> int:
    cfg = graph.config()
    assert cfg is not None
    async with world.setup.sessions() as db, db.begin():
        return await social.queued_sends(db, cfg, cast(Any, FakeGraph(cfg)), now=world.now)


@pytest.mark.parametrize("ends", ["sent", "refused", "gone", "late", "doubt", "stop"])
def test_an_answer_on_messenger_lifts_it_once_it_went(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, ends: str
) -> None:
    async def story(world: World) -> None:
        async def stands() -> str | None:
            return await _standing(world, world.ids.ravi, "messenger")

        await world.writes("messenger", DOUBT)
        await world.tick()
        world.later(minutes=5)
        await _queues(world)
        assert await stands() == "rests" and FakeGraph.sent == []
        assert (await _turn(world, "messenger")).answered
        world.later(seconds=5)
        if ends == "refused":
            monkeypatch.setattr(FakeGraph, "fail", graph.SocialError("Not now.", code=10))
        elif ends == "gone":
            async with world.setup.sessions() as db, db.begin():
                off = {"status": "disconnected", "disconnected_at": world.now}
                await db.execute(update(LeadSocialAccount).values(**off))
        elif ends == "late":
            world.later(minutes=6)
        elif ends in ("doubt", "stop"):
            await world.writes("messenger", "STOP" if ends == "stop" else "bas karo ab yaar")
        assert await _leaves(world) == 1
        went = ends in ("sent", "doubt", "stop")
        assert len(FakeGraph.sent) == (1 if went else 0)
        assert await stands() == {"sent": None, "stop": "stop"}.get(ends, "rests")
        assert not (await _turn(world, "messenger")).answered
        # Once more: nothing is left to send, and nothing more is lifted.
        assert await _leaves(world) == 0 and len(FakeGraph.sent) == (1 if went else 0)
        if ends == "sent":
            await world.writes("messenger", DOUBT)
            await _leaves(world)
            assert await stands() == "rests"
            world.later(minutes=1)
            monkeypatch.setattr(FakeGraph, "fail", None)
            await _queues(world)
            assert await _leaves(world) == 1 and await stands() is None

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("ends", ["delivered", "read", "failed", "doubt", "stop"])
def test_an_answer_on_whatsapp_lifts_it_once_it_reached_them(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, ends: str
) -> None:
    async def story(world: World) -> None:
        async def stands() -> str | None:
            return await _standing(world, world.ids.asha, "whatsapp")

        await world.writes("whatsapp", DOUBT)
        await world.tick()
        world.later(minutes=5)
        wamid = await _by_hand(world, reaches=False)
        await _told(world, wamid, "sent")
        assert len(FakeCloud.sent) == 1 and await stands() == "rests"
        shown = await _turn(world)
        assert shown.answered and turns.view(shown, {}, world.ids.me).answered
        assert (await _campaigns(world, world.ids.asha))["sent"] == 0
        world.later(seconds=5)
        if ends in ("doubt", "stop"):
            await world.writes("whatsapp", "STOP" if ends == "stop" else "bas karo ab yaar")
        await _told(world, wamid, ends if ends in ("read", "failed") else "delivered")
        now_is = {"doubt": "rests", "failed": "rests", "stop": "stop"}.get(ends)
        assert await stands() == now_is and not (await _turn(world)).answered
        # Meta tells it again, and that it was read: a newer doubt stays.
        await _told(world, wamid, "delivered", "read")
        assert await stands() == now_is
        if now_is is None:
            await world.writes("whatsapp", DOUBT)
            await _told(world, wamid, "delivered", "read")
            assert await stands() == "rests"

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_an_answer_on_instagram_is_none_to_a_doubt_on_messenger(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.writes("messenger", DOUBT)
        await world.writes("instagram", "Is parking covered?")
        async with world.setup.sessions() as db, db.begin():
            # One person, on both.
            await db.execute(update(LeadSocialMessage).values(lead_id=world.ids.ravi))
        async with world.setup.sessions() as db, db.begin():
            lead = await _lead(world, db, world.ids.ravi)
            newest = await db.scalar(
                select(LeadSocialMessage.id).where(LeadSocialMessage.channel == "instagram")
            )
            assert not await gate._saw(db, lead, "instagram", newest)
            assert not await gate._saw(db, lead, "messenger", newest)
            seen = await db.scalar(
                select(LeadSocialMessage.id).where(LeadSocialMessage.channel == "messenger")
            )
            assert await gate._saw(db, lead, "messenger", seen)

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_what_arrives_before_its_send_is_saved_is_looked_at_again(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Meta may be faster than we are: its "delivered" names a message nobody here knows yet."""
    monkeypatch.setattr(again, "LOOK_AGAIN", (0.5, 0.5))

    async def story(world: World) -> None:
        setup = world.setup
        install_whatsapp_http(
            setup.app, RouteContext(setup.settings, setup.require_actor, setup.sessions)
        )
        await world.writes("whatsapp", DOUBT)
        wamid = await _by_hand(world, reaches=False)
        table = LeadWhatsAppMessage

        async def named(old: str | None, new: str | None) -> None:
            async with setup.sessions() as db, db.begin():
                await db.execute(update(table).where(table.wamid == old).values(wamid=new))

        async def meta_tells(state: str) -> None:
            status = {"id": wamid, "status": state, "timestamp": str(int(world.now.timestamp()))}
            value = {"metadata": {"phone_number_id": NUMBER}, "statuses": [status]}
            change = {"field": "messages", "value": value}
            entry = {"id": "55500001", "changes": [change]}
            body, headers = _signed({"object": "whatsapp_business_account", "entry": [entry]})
            answer = await cast(Any, world).http.post(
                f"{BASE}/whatsapp/webhook", content=body, headers=headers
            )
            assert answer.status_code == 200 and answer.json()["statuses"] == 0

        await named(wamid, "wamid.LATER")  # as if the send were still on its way here
        await meta_tells("delivered")
        await meta_tells("sent")
        assert await _standing(world, world.ids.asha, "whatsapp") == "rests"
        await named("wamid.LATER", wamid)
        for _ in range(40):
            await asyncio.sleep(0.1)
            if await _standing(world, world.ids.asha, "whatsapp") is None:
                break
        assert await _standing(world, world.ids.asha, "whatsapp") is None
        # Another tool's message stays unknown, and nothing comes of it.
        async with setup.sessions() as db, db.begin():
            told = [cloud.Status(NUMBER, "wamid.OTHER", one, world.now) for one in ("sent", "read")]
            done = await whatsapp.receive(db, cloud.Delivery(statuses=told), now=world.now)
        assert [one.status for one in done.unknown] == ["read"]

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_thousands_of_unknown_statuses_take_a_few_short_transactions(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Another tool's campaign on the same number: Meta gets its answer as before, and one
    question for the newest ids is all that comes after."""
    monkeypatch.setattr(again, "LOOK_AGAIN", (1.5, 0.1))

    async def story(world: World) -> None:
        setup, opened, asked = world.setup, [0], [0]

        class Counted:
            def __call__(self) -> Any:
                opened[0] += 1
                return setup.sessions()

        install_whatsapp_http(
            setup.app, RouteContext(setup.settings, setup.require_actor, cast(Any, Counted()))
        )
        event.listen(
            setup.engine.sync_engine,
            "before_cursor_execute",
            lambda *_: asked.__setitem__(0, asked[0] + 1),
        )
        at = str(int(world.now.timestamp()))
        waited: list[Any] = []
        add = again.Again.add
        monkeypatch.setattr(
            again.Again, "add", lambda self, told: (waited.append(self), add(self, told))[1]
        )

        async def webhook(low: int, high: int) -> None:
            told = [
                {"id": f"wamid.O{one}", "status": "delivered", "timestamp": at}
                for one in range(low, high)
            ]
            value = {"metadata": {"phone_number_id": NUMBER}, "statuses": told}
            change = {"field": "messages", "value": value}
            entry = {"id": "55500001", "changes": [change]}
            body, headers = _signed({"object": "whatsapp_business_account", "entry": [entry]})
            answer = await cast(Any, world).http.post(
                f"{BASE}/whatsapp/webhook", content=body, headers=headers
            )
            assert answer.status_code == 200

        await webhook(0, 5000)
        # The two questions a status always took, and nothing for the second look.
        assert opened == [1] and asked[0] <= 2 * 5000 + 20
        queue = waited[-1]
        assert len(queue._waiting) == again.MOST and "wamid.O4999" in queue._waiting
        opened[0] = asked[0] = 0
        for _ in range(100):
            await asyncio.sleep(0.1)
            if not queue._waiting:
                break
        assert not queue._waiting and opened[0] == 2 and asked[0] <= 10

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("ai", ["on", "off", "suggests"])
@pytest.mark.parametrize("channel", ["whatsapp", "messenger"])
@pytest.mark.parametrize("text", [DOUBT, "You wrote four times today, please stop messaging me"])
def test_a_person_is_called_once_with_the_ai_on_or_off(
    postgres_harness: Fixture,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    ai: str,
    channel: str,
    text: str,
) -> None:
    async def story(world: World) -> None:
        if ai == "off":
            await world.admin(enabled=False)
        elif ai == "suggests":
            await world.configure(replace(HOMES, mode="suggest"))
        await world.writes(channel, text)
        for _ in range(2):
            await world.tick()
            told = await world.bell()
            assert [line.body for line in told] == [notices.WORDS["may_stop"]]
            assert [line.person_id for line in told] == [world.ids.seller]
            await world.writes(channel, text)
        assert _sent(channel) == []

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_offers_stopped_inside_whatsapp_are_told_once(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Meta delivers it again: what they said since then stands. Another stop is another one, and
    one with a clock that is far off always counts."""

    async def story(world: World) -> None:
        async def stops(at: datetime) -> int:
            wish = cloud.Preference(NUMBER, CALLER, True, at)
            async with world.setup.sessions() as db, db.begin():
                done = await whatsapp.receive(db, cloud.Delivery(preferences=[wish]), now=world.now)
            return done.stops

        async def stands() -> str | None:
            return await _standing(world, world.ids.asha, "whatsapp")

        first = world.now
        assert await stops(first) == 1 and await stands() == "stop"
        assert await stops(first) == 0
        world.later(minutes=5)
        await world.writes("whatsapp", "START")
        assert await stands() is None
        world.later(minutes=5)
        assert await stops(first) == 0 and await stands() is None
        assert await stops(world.now) == 1 and await stands() == "stop"
        for _ in range(2):
            world.later(minutes=5)
            await world.writes("whatsapp", "START")
            assert await stands() is None
            assert await stops(datetime(1970, 1, 1, tzinfo=UTC)) == 1 and await stands() == "stop"

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_text_from_the_phone_or_another_tool_lifts_nothing(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.writes("whatsapp", DOUBT)
        await world.writes("messenger", DOUBT)
        await world.tick()
        world.later(minutes=1)
        # It may be an away text: nobody can say that a person wrote it.
        await world.phone_writes("Thank you for your message. We are away and will reply soon.")
        said = graph.Echo("messenger", PAGE, PSID, "mid.away", "We are away.", world.now, "55")
        async with world.setup.sessions() as db, db.begin():
            await social.receive(db, graph.Delivery(echoes=[said]), now=world.now, app_id="1")
        assert await _standing(world, world.ids.asha, "whatsapp") == "rests"
        assert await _standing(world, world.ids.ravi, "messenger") == "rests"

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_doubt_lifted_in_time_keeps_their_place_in_a_broadcast(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.writes("whatsapp", DOUBT)
        await world.tick()
        assert (await _campaigns(world, world.ids.asha))["sent"] == 0
        world.later(hours=2)
        assert await _due(world) == 0
        await _by_hand(world)
        world.later(minutes=31)
        assert await _due(world) == 1  # the broadcast; the sequence went on without them
        assert await _reasons(world) == [("done", None), ("skipped", "may_stop")]

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_what_nobody_can_read_or_came_before_lifts_nothing(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def arrives(world: World, kind: str, at: Any, body: str | None = None) -> None:
        world.count += 1
        media = {"id": f"77{world.count}"} if kind in ("audio", "image") else None
        said = cloud.Inbound(NUMBER, CALLER, f"wamid.IN{world.count}", kind, body, media, at, None)
        async with world.setup.sessions() as db, db.begin():
            await whatsapp.receive(db, cloud.Delivery(inbound=[said]), now=world.now)

    async def story(world: World) -> None:
        early = world.now
        world.later(minutes=1)
        await world.writes("whatsapp", DOUBT)
        world.later(minutes=1)
        await arrives(world, "text", early, "Is parking covered?")  # Meta brought it late
        await arrives(world, "audio", world.now)
        assert await _standing(world, world.ids.asha, "whatsapp") == "rests"
        await arrives(world, "image", world.now, "message band karo")
        assert await _standing(world, world.ids.asha, "whatsapp") == "rests"
        await arrives(world, "image", world.now)
        assert await _standing(world, world.ids.asha, "whatsapp") is None

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_stop_stands_over_every_doubt(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        for before, after in (((DOUBT,), ()), ((), (DOUBT,))):
            for said in (*before, "STOP", *after, "Is parking covered?"):
                await world.writes("whatsapp", said)
            await world.phone_writes("Sorry!")
            assert await _standing(world, world.ids.asha, "whatsapp") == "stop"
            async with world.setup.sessions() as db, db.begin():
                await _tap(world, db, await _lead(world, db))
            assert await _standing(world, world.ids.asha, "whatsapp") == "stop"
            await world.writes("whatsapp", "START")
            assert await _standing(world, world.ids.asha, "whatsapp") is None
        # Both in one delivery, at one moment.
        at = world.now
        for number, texts in enumerate(((DOUBT, "STOP"), ("STOP", DOUBT))):
            inbound = [
                cloud.Inbound(
                    NUMBER, CALLER, f"wamid.B{number}{n}", "text", text, None, world.now, None
                )
                for n, text in enumerate(texts)
            ]
            async with world.setup.sessions() as db, db.begin():
                await whatsapp.receive(db, cloud.Delivery(inbound=inbound), now=world.now)
            assert await _standing(world, world.ids.asha, "whatsapp") == "stop", texts
            await world.writes("whatsapp", "START")
        assert world.now > at

    live(postgres_harness, tmp_path, monkeypatch, story)


# ----- where the AI leads the chat ------------------------------------------------------------


async def _parking(world: World) -> None:
    _model(world, reply="Yes, covered. Do you have one car?", step="ask")
    await world.writes("whatsapp", "Is there parking?")
    await world.tick()
    assert len(FakeCloud.sent) == 1


def test_where_the_ai_leads_two_readings_may_answer_and_only_that_message(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    said = "Aur photo mat bhejo, parking covered hai kya?"

    async def story(world: World) -> None:
        await _start(world)
        await _parking(world)
        _model(world, reply="Haan, parking covered hai. Aap kaunsa flat dekh rahe hain?")
        reads_twice(world)
        asked = len(world.model.asked)
        await world.writes("whatsapp", said)
        assert await _standing(world, world.ids.asha, "whatsapp") == "rests"
        await world.tick()
        assert len(world.model.asked) == asked + 2
        last = (await world.rows())[-1]
        assert (last.outcome, last.reason) == ("sent", None)
        assert len(FakeCloud.sent) == 2 and "kaunsa flat" in str(FakeCloud.sent[-1])
        # No follow-up of ours until they write again.
        for _ in range(4):
            world.later(hours=2, minutes=5)
            await world.tick()
        assert len(FakeCloud.sent) == 2

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_stop_only_one_reading_finds_is_asked_about_once(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await _start(world)
        await _parking(world)
        answers = [
            {"handoff": True, "reason": "stop", "reply": ""},
            {"handoff": False, "reason": "ok", "reply": "Okay, have a good trip."},
        ]
        real = world.model.complete

        async def complete(**asked: Any) -> service.Completion:
            world.model.answer = answers.pop(0) if answers else world.model.answer
            return await real(**asked)

        monkeypatch.setattr(world.model, "complete", complete)
        reads_twice(world)
        await world.writes("whatsapp", "Dabba kal se band karna, hum gaon ja rahe hai")
        await world.tick()
        assert len(FakeCloud.sent) == 2 and "?" in str(FakeCloud.sent[-1])
        assert await _standing(world, world.ids.asha, "whatsapp") == "rests"
        await world.writes("whatsapp", "nahi")
        await world.tick()
        assert await _standing(world, world.ids.asha, "whatsapp") == "stop"

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize(
    ("asked", "kind"),
    [
        ("Abhi main office mein hoon", "Theek hai, abhi disturb nahi karenge."),
        ("I am busy, we are closing the month", "No problem. We won't message you any more."),
    ],
)
def test_what_the_ai_promises_closes_no_chat(
    postgres_harness: Fixture,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    asked: str,
    kind: str,
) -> None:
    async def story(world: World) -> None:
        await _start(world)
        await _offer(world)
        _model(world, reply=kind)
        reads_twice(world)
        await world.writes("whatsapp", asked)
        await world.tick()
        assert await _standing(world, world.ids.asha, "whatsapp") is None
        assert "any more" not in str(FakeCloud.sent)

    live(postgres_harness, tmp_path, monkeypatch, story)


# ----- to many, other companies, and an earlier version ----------------------------------------


def test_a_message_to_many_passes_them_by(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        async def plan() -> tuple[int, dict[str, int]]:
            async with world.setup.sessions() as db:
                number = await db.scalar(select(LeadWhatsAppNumber))
                assert number is not None
                desk = world.desk(db, world.ids.me, "admin")
                going, skipped = await whatsapp.bulk_plan(desk, number, [world.ids.asha])
                return len(going), skipped

        await world.writes("whatsapp", "Is parking covered?")
        assert await plan() == (1, {})
        await world.writes("whatsapp", DOUBT)
        assert await plan() == (0, {"may_stop": 1})
        assert "may_stop" in whatsapp.SKIP_WORDS
        async with world.setup.sessions() as db:
            lead = await _lead(world, db)
            for sender, held in (("automation", True), ("person", False)):  # a doubt
                found, _, _ = await outreach.check_lead(
                    db, world.ids.tenant, lead, "whatsapp", cast(Any, sender), world.now
                )
                assert ("may_stop" in [one.code for one in found.reasons]) is held

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_another_company_knows_nothing_of_it(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        async with world.setup.sessions() as db, db.begin():
            tenant = uuid4()
            db.add(Tenant(id=tenant, slug=f"other-{tenant}", name="Other Fictional"))
            await db.flush()
            theirs = Lead(
                id=uuid4(),
                tenant_id=tenant,
                revision=1,
                name="Asha Fictional",
                phone=f"+{CALLER}",
                source="manual",
                stage="new",
                payload={},
                attempts=0,
                calls=0,
                repeats=0,
                test_data=False,
                created_at=world.now,
                updated_at=world.now,
            )
            db.add(theirs)
            other = theirs.id
        await world.writes("whatsapp", DOUBT)
        async with world.setup.sessions() as db:
            assert await gate.standing(db, await _lead(world, db, other)) is None
            assert await gate.standing(db, await _lead(world, db)) == "rests"
        # Nor does a doubt over there rest anything here, and nobody here lifts it.
        await world.writes("whatsapp", "Is parking covered?")
        async with world.setup.sessions() as db, db.begin():
            await gate.rest(db, await _lead(world, db, other), "whatsapp", uuid4(), now=world.now)
        async with world.setup.sessions() as db:
            assert await gate.standing(db, await _lead(world, db)) is None
        answer = await cast(Any, world).http.post(
            f"{BASE}/leads/{other}/chat-answer",
            json={"channel": "whatsapp", "what": "go_on"},
            headers=WRITE,
        )
        assert answer.status_code == 404
        async with world.setup.sessions() as db:
            assert await gate.standing(db, await _lead(world, db, other)) == "rests"

    live(postgres_harness, tmp_path, monkeypatch, story)


def _before_this(data: Any) -> str | None:
    """How versions up to 1.196.1 read a line of the history."""
    if not isinstance(data, Mapping):
        return None
    talk = data.get("ai_talk")
    if talk in ("not_interested", "open"):
        return str(talk)
    agreed = data.get("whatsapp_opt_in")
    if isinstance(agreed, bool):
        return "open" if agreed else "stop"
    channel = data.get("outreach_opt_out")
    if isinstance(channel, str) and channel != "call":
        return "stop" if data.get("said", True) is not False else "open"
    return None


def test_an_earlier_version_reads_a_plain_no_and_then_nothing(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def newest(world: World) -> str | None:
        async with world.setup.sessions() as db:
            lines = await db.scalars(
                select(LeadEvent.data)
                .where(
                    LeadEvent.lead_id == world.ids.asha,
                    LeadEvent.kind.in_(("edited", gate.LINE)),
                )
                .order_by(LeadEvent.created_at.desc())
            )
            return next((word for one in lines if (word := _before_this(one)) is not None), None)

    async def story(world: World) -> None:
        await world.writes("whatsapp", DOUBT)
        await world.tick()
        assert await newest(world) == "not_interested"
        async with world.setup.sessions() as db:
            kept = await db.scalar(
                select(LeadWhatsAppMessage.media).where(LeadWhatsAppMessage.body == DOUBT)
            )
            assert not (kept or {}).get(cloud.STOPPED)
        await world.writes("whatsapp", "Is parking covered?")
        assert await newest(world) == "open"

    live(postgres_harness, tmp_path, monkeypatch, story)
