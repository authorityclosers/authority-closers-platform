"""A chat that feels alive, on PostgreSQL with Meta and the model faked: an answer starts the
moment a message is filed, the customer sees "typing…" only when an answer really comes, and
the open chat hears of everything through one tiny question."""

from __future__ import annotations

import asyncio
import time
from argparse import Namespace
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import select, update

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.ai_replies import admin_settings, cli, here, runner, wake
from ac_platform.lead_desk.chats import typing
from ac_platform.lead_desk.chats.http import install_chats_http
from ac_platform.lead_desk.models import (
    Lead,
    LeadAiReply,
    LeadDeskSettings,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.whatsapp import cloud
from tests.database.test_ai_replies_trust_postgresql import BASE, World, live
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_lead_desk_ai_replies_postgresql import WRITE
from tests.database.test_lead_desk_whatsapp_postgresql import FakeCloud

Fixture = Any
NEWS = f"{BASE}/chats/news"


class LiveCloud(FakeCloud):
    typed: list[str] = []
    hangs = False

    async def show_typing(self, phone_number_id: str, token: str, wamid: str) -> None:
        LiveCloud.typed.append(wamid)
        if LiveCloud.hangs:
            await asyncio.sleep(60)


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


def play(harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, story: Any) -> None:
    LiveCloud.typed, LiveCloud.hangs = [], False

    async def whole(world: World) -> None:
        monkeypatch.setattr(cloud, "Cloud", LiveCloud)
        setup = world.setup
        settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
        install_chats_http(setup.app, RouteContext(settings, setup.require_actor, setup.sessions))
        await story(world)

    live(harness, tmp_path, monkeypatch, whole)


async def comes(world: World, text: str) -> None:
    """A message as the webhook files it, on the real clock."""
    world.now = datetime.now(UTC) - timedelta(seconds=1)
    await world.writes("whatsapp", text)
    wake.nudge()


async def until(check: Any, within: float) -> float:
    began = time.monotonic()
    while time.monotonic() - began < within:
        if await check():
            return time.monotonic() - began
        await asyncio.sleep(0.02)
    raise AssertionError(f"not within {within} seconds")


async def sent() -> bool:
    return bool(FakeCloud.sent)


@asynccontextmanager
async def running(
    world: World, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, *, processes: int = 1
) -> AsyncIterator[None]:
    """The API's own loop (in as many processes) and the runner that asks the model. The first
    tick is over, and the next one is far away."""
    monkeypatch.setattr(runner, "_TICK", 600)
    tick, ticked = runner.tick, []

    async def counted(*args: Any, **named: Any) -> Any:
        try:
            return await tick(*args, **named)
        finally:
            ticked.append(True)

    async def first_ones() -> bool:
        return len(ticked) >= processes

    monkeypatch.setattr(runner, "tick", counted)
    url = tmp_path / "database-url"
    url.write_text(world.setup.engine.url.render_as_string(hide_password=False))
    arguments = Namespace(
        apply=True, loop=True, interval=3.0, limit=10, database_url_file=url, inner=True
    )
    stop = asyncio.Event()
    tasks = [
        asyncio.create_task(runner.run(world.setup.sessions, stop, first_delay=0))
        for _ in range(processes)
    ]
    tasks.append(asyncio.create_task(cli._run(cast(Any, arguments), lambda _: world.model)))
    try:
        await asyncio.sleep(1)
        # On a busy machine the first tick takes longer, and then it answers what the lane missed.
        await until(first_ones, 60)
        yield
    finally:
        stop.set()
        tasks[-1].cancel()
        for task in tasks[:-1]:
            task.cancel()
        for task in tasks:
            with suppress(asyncio.CancelledError):
                await task


def test_an_answer_starts_with_the_message_not_with_the_tick(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        async with running(world, tmp_path, monkeypatch):
            await comes(world, "Is parking covered?")
            assert await until(sent, 6) < 4
            await asyncio.sleep(1)
        assert len(FakeCloud.sent) == 1 and len(world.model.asked) == 1
        assert LiveCloud.typed == ["wamid.IN1"]
        [row] = await world.rows()
        assert row.outcome == "sent" and row.settled_at is not None
        assert wake._lanes == set()  # nothing is left behind when the app stops

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_three_processes_at_once_still_give_one_answer_a_message(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        async with running(world, tmp_path, monkeypatch, processes=3):
            await comes(world, "Is parking covered?")
            await until(sent, 6)
            await asyncio.sleep(1.5)
            assert len(FakeCloud.sent) == 1 and len(await world.rows()) == 1
            # Two messages right after each other: the answer is the newer one's.
            await comes(world, "And one more thing")
            await comes(world, "Can I come on Sunday?")
            await asyncio.sleep(4)
        assert len(FakeCloud.sent) <= 3
        rows = await world.rows()
        assert len(rows) == 3 == len({row.message_id for row in rows})

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_three_messages_in_five_seconds_get_the_last_word_answered_once(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        quick = world.model.complete

        async def slow(**what: Any) -> Any:
            await asyncio.sleep(3)
            return await quick(**what)

        monkeypatch.setattr(world.model, "complete", slow)
        async with running(world, tmp_path, monkeypatch, processes=2):
            for text in ("Hello, one question", "Is parking covered?", "And is there a lift?"):
                await comes(world, text)
                await asyncio.sleep(1.6)
            await until(sent, 10)
            await asyncio.sleep(4)
        rows = await world.rows()
        assert len(rows) == 3
        # Whatever was overtaken stays unsaid; the newest one has its answer, and only one.
        assert [row.outcome for row in rows].count("sent") == len(FakeCloud.sent) == 1
        newest = max(rows, key=lambda row: row.created_at)
        assert newest.outcome == "sent"

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_somebody_who_starts_to_type_while_the_ai_writes_is_not_talked_over(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        quick = world.model.complete

        async def slow(**what: Any) -> Any:
            await asyncio.sleep(2)
            return await quick(**what)

        monkeypatch.setattr(world.model, "complete", slow)
        async with running(world, tmp_path, monkeypatch, processes=2):
            await comes(world, "Is parking covered?")
            await asyncio.sleep(1)
            await at_the_keys(world, world.ids.asha, doing="typing")
            await asyncio.sleep(4)
            assert FakeCloud.sent == []  # written, and held back
            [row] = await world.rows()
            assert row.outcome == "drafted" and row.settled_at is None

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_lane_that_fails_leaves_everything_to_the_tick(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        tried: list[bool] = []

        async def broken(*_: Any, **__: Any) -> Any:
            tried.append(True)
            raise ConnectionError("the database went away")

        async def failed() -> bool:
            [lane] = wake._lanes
            return bool(tried) and not (lane.new or lane.look or lane.bell.is_set())

        with monkeypatch.context() as patch:
            patch.setattr(runner, "claim_now", broken)
            async with running(world, tmp_path, patch):
                await comes(world, "Is parking covered?")
                await until(failed, 30)
                await asyncio.sleep(1.5)
                assert len(tried) == 1 and await world.rows() == []
                assert FakeCloud.sent == []
        LiveCloud.typed = []
        assert (await world.tick())["sent"] == 1

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_message_the_lane_missed_is_the_ticks(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.writes("whatsapp", "Is parking covered?")  # nobody rang
        assert (await world.tick())["sent"] == 1

    play(postgres_harness, tmp_path, monkeypatch, story)


async def claims(world: World) -> list[str]:
    """What the customer sees once the waiting messages are claimed."""
    LiveCloud.typed = []
    world.later(seconds=1)
    await runner.claim_now(world.setup.sessions, now=world.now)
    await asyncio.sleep(0.05)
    return LiveCloud.typed


@pytest.mark.parametrize(
    "text",
    ["STOP", "I want my money back, this is a fraud", "Can I talk to a person please?"],
)
def test_typing_is_not_shown_where_no_answer_comes_by_itself(
    text: str, postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.writes("whatsapp", text)
        assert await claims(world) == []

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_typing_keeps_to_the_sending_rules(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.writes("whatsapp", "Is parking covered?")
        assert await claims(world) == ["wamid.IN1"]
        assert await claims(world) == []  # once a message

        monkeypatch.setenv("AC_WHATSAPP_SEND_STOP", "1")
        await world.writes("whatsapp", "And is there a lift?")
        assert await claims(world) == []
        monkeypatch.setenv("AC_WHATSAPP_SEND_STOP", "0")

        async def capped(*_: Any, **__: Any) -> bool:
            return True

        with monkeypatch.context() as patch:
            patch.setattr(admin_settings, "capped", capped)
            await world.writes("whatsapp", "And a garden?")
            assert await claims(world) == []

        # A person has the chat: the AI stays silent, and so does this.
        await world.phone_writes("Hello, I am here now.")
        await world.writes("whatsapp", "Is there a gym?")
        assert await claims(world) == []

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_slow_meta_holds_neither_the_answer_nor_the_database(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        LiveCloud.hangs = True
        monkeypatch.setattr(typing, "PATIENCE", 3.0)
        await world.writes("whatsapp", "Is parking covered?")
        began = time.monotonic()
        assert (await world.tick())["sent"] == 1
        assert time.monotonic() - began < 3
        # Meta still hasn't answered the first call, and no connection waits with it.
        assert LiveCloud.typed == ["wamid.IN1"] and len(typing._going) == 1
        assert world.setup.engine.pool.checkedout() == 0
        await asyncio.sleep(3.2)
        assert typing._going == set()  # given up, and nothing is left

    play(postgres_harness, tmp_path, monkeypatch, story)


async def at_the_keys(world: World, lead: UUID, **what: Any) -> None:
    http = cast(Any, world).http
    body = {"front": True, "leadId": str(lead), "channel": "whatsapp", **what}
    answer = await http.post(f"{BASE}/chats/here", json=body, headers=WRITE)
    assert answer.status_code == 200, answer.text


def test_a_person_at_the_keys_shows_typing_about_every_twenty_seconds(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        world.now = datetime.now(UTC) - timedelta(seconds=5)
        asha = world.ids.asha
        await world.writes("whatsapp", "Is parking covered?")
        await at_the_keys(world, asha)
        assert LiveCloud.typed == []  # the chat is only open
        await at_the_keys(world, asha, doing="recording")
        assert LiveCloud.typed == []
        await at_the_keys(world, asha, doing="typing")
        assert LiveCloud.typed == ["wamid.IN1"]
        await at_the_keys(world, asha, doing="typing")
        await at_the_keys(world, asha)  # the box was emptied …
        await at_the_keys(world, asha, doing="typing")  # … and filled again
        assert len(LiveCloud.typed) == 1

        async with world.setup.sessions() as db, db.begin():
            config = dict(await db.scalar(select(LeadDeskSettings.config)) or {})
            old = (datetime.now(UTC) - timedelta(seconds=20)).isoformat()
            config[here.KEY] = {
                who: {**sign, "shown_at": old} for who, sign in config[here.KEY].items()
            }
            await db.execute(update(LeadDeskSettings).values(config=config))
        await at_the_keys(world, asha, doing="typing")
        assert len(LiveCloud.typed) == 2

        # Nothing from Messenger's side, and nothing once they said stop.
        await at_the_keys(world, world.ids.ravi, doing="typing", channel="messenger")
        await at_the_keys(world, asha)
        await world.writes("whatsapp", "STOP")
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(LeadDeskSettings).values(config={}))
        await at_the_keys(world, asha, doing="typing")
        assert len(LiveCloud.typed) == 2

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_anything_new_is_one_small_answer(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        http, asha = cast(Any, world).http, world.ids.asha
        world.now = datetime.now(UTC) - timedelta(seconds=30)

        async def ask(mark: str | None = None, **more: Any) -> Any:
            query = {"lead": str(asha), "channel": "whatsapp", **more}
            return await http.get(NEWS, params={**query, **({"mark": mark} if mark else {})})

        async def news(mark: str, **more: Any) -> dict[str, Any]:
            answer = await ask(mark, **more)
            assert answer.status_code == 200, answer.text
            return dict(answer.json())

        first = (await ask()).json()
        assert first["ai"] is False and first["last"] is None and first["list"] is None
        same = await ask(first["mark"])
        assert same.status_code == 204 and same.content == b""

        await world.writes("whatsapp", "Is parking covered?")
        came = await news(first["mark"])
        assert came["chat"] != first["chat"] and came["last"] and came["ai"] is False

        # The AI has it: said until the answer is there.
        await runner.claim_now(world.setup.sessions, now=datetime.now(UTC))
        writes = await news(came["mark"])
        assert writes["ai"] is True and writes["chat"] == came["chat"]
        await cli.thinking_pass(world.setup.sessions, lambda _: world.model, now=datetime.now(UTC))
        async with httpx.AsyncClient() as client:
            [row] = await world.rows()
            await runner.settle_now(world.setup.sessions, client, row.id, now=datetime.now(UTC))
        answered = await news(writes["mark"])
        assert answered["ai"] is False and answered["last"] == str(
            (await world.rows())[0].sent_message_id
        )

        # A tick of ours.
        async with world.setup.sessions() as db, db.begin():
            await db.execute(
                update(LeadWhatsAppMessage)
                .where(LeadWhatsAppMessage.direction == "out")
                .values(status="read", status_at=datetime.now(UTC))
            )
        ticked = await news(answered["mark"])
        assert ticked["chat"] != answered["chat"] and ticked["last"] == answered["last"]

        # A teammate at the keys, by name; never oneself.
        async def types(person: UUID) -> None:
            async with world.setup.sessions() as db, db.begin():
                await db.execute(update(LeadDeskSettings).values(config={}))
                await here.say(
                    db,
                    world.ids.tenant,
                    person,
                    None,
                    datetime.now(UTC),
                    front=True,
                    lead_id=asha,
                    channel="whatsapp",
                    doing="typing",
                )

        await types(world.ids.seller)
        assert (await news(ticked["mark"]))["typing"] == "Priya Fictional"
        await types(world.ids.me)
        assert (await ask(ticked["mark"])).status_code == 204

        # The list, alone or along.
        whole = (await http.get(NEWS, params={"list": "true"})).json()
        assert whole["list"] and whole["chat"] is None
        await world.writes("messenger", "Hello, is anybody there?")
        assert (await ask(ticked["mark"])).status_code == 204  # another chat's
        later = (await http.get(NEWS, params={"list": "true", "mark": whole["mark"]})).json()
        assert later["list"] != whole["list"]

        assert (await ask(lead=str(uuid4()))).status_code == 404

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_an_answer_that_never_comes_is_not_typing_for_ever(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        http, asha = cast(Any, world).http, world.ids.asha
        world.now = datetime.now(UTC) - timedelta(seconds=30)
        await world.writes("whatsapp", "Is parking covered?")
        await runner.claim_now(world.setup.sessions, now=datetime.now(UTC))
        ask = {"lead": str(asha), "channel": "whatsapp"}
        assert (await http.get(NEWS, params=ask)).json()["ai"] is True
        async with world.setup.sessions() as db, db.begin():
            await db.execute(
                update(LeadAiReply).values(created_at=datetime.now(UTC) - timedelta(minutes=2))
            )
        assert (await http.get(NEWS, params=ask)).json()["ai"] is False

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_a_seller_hears_of_their_own_leads_only(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        from ac_platform.lead_desk.chats import live as chat_live
        from ac_platform.lead_desk.store import DeskError

        async def hears(lead: UUID | None = None) -> Any:
            async with world.setup.sessions() as db:
                desk = world.desk(db, world.ids.seller, "member")
                return await chat_live.news(
                    desk, lead_id=lead, channel="whatsapp" if lead else None, with_list=True
                )

        async with world.setup.sessions() as db, db.begin():
            await db.execute(
                update(Lead).where(Lead.id == world.ids.ravi).values(owner_person_id=world.ids.me)
            )
        before = await hears()
        await world.writes("messenger", "Is parking covered?")  # the admin's lead
        assert (await hears()).list == before.list
        await world.writes("whatsapp", "Is parking covered?")
        assert (await hears()).list != before.list
        with pytest.raises(DeskError):
            await hears(world.ids.ravi)

    play(postgres_harness, tmp_path, monkeypatch, story)
