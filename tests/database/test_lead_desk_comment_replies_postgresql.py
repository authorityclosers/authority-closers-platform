"""Private replies to comments, on PostgreSQL with Meta faked: each one is on record by itself,
goes again when Meta couldn't take it, keeps to Meta's pace, and leaves people's own messages
and a manager's saved rules alone."""

import asyncio
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from ac_platform.lead_desk.models import LeadSocialAccount, LeadSocialMessage
from ac_platform.lead_desk.social import graph, inbox, runner
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import _setup
from tests.database.test_lead_desk_postgresql import _admin_sells, _organisation
from tests.unit.lead_desk_social.test_social_graph import ENV, IG, PAGE

OTHER_PAGE = "1300000000000002"  # a second fictional Page
RULES = [{"on": True, "keywords": ["price"], "reply": "Hi {first_name}, here you go."}]
TIMEOUT = graph.SocialError(graph.TIMEOUT_WORDS, kind="timeout")
LIMITED = graph.SocialError(graph.LIMIT_WORDS, 613)
HAD_ONE = graph.SocialError("This comment already has its private reply.", 10900)


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


class Meta:
    """Meta's Graph API: takes one private reply to a comment, as the real one does."""

    def __init__(self) -> None:
        self.asked: list[str] = []  # every private reply that was tried
        self.reached: list[str] = []  # the comments whose writer got one
        self.sent: list[str] = []  # people's own messages
        self.answers: dict[str, list[Exception]] = {}  # what the next tries meet
        self.arrives_first = False  # the reply reaches them before that answer
        self.hold: asyncio.Event | None = None

    async def private_reply(
        self, page_id: str, page_token: str, *, comment_id: str, text: str, channel: str
    ) -> tuple[str, str]:
        self.asked.append(comment_id)
        if self.hold is not None:
            await self.hold.wait()
        answer = self.answers[comment_id].pop(0) if self.answers.get(comment_id) else None
        if answer is None or self.arrives_first:
            if comment_id in self.reached:
                raise HAD_ONE
            self.reached.append(comment_id)
        if answer is not None:
            raise answer
        return f"m.{comment_id}", f"9{comment_id}"

    async def public_reply(self, *_: Any, **__: Any) -> str:
        return "c.public"

    async def send(self, *_: Any, text: str, **__: Any) -> str:
        self.sent.append(text)
        return f"m.sent{len(self.sent)}"


class World:
    def __init__(self, setup: Any, cfg: graph.SocialConfig) -> None:
        self.setup, self.cfg, self.meta = setup, cfg, Meta()
        self.now = datetime.now(UTC)

    def later(self, **time: float) -> None:
        self.now += timedelta(**time)

    async def page(self, page_id: str, ig: str | None = None) -> None:
        async with self.setup.sessions() as db, db.begin():
            db.add(
                LeadSocialAccount(
                    id=uuid4(),
                    tenant_id=self.setup.state.tenant_id,
                    page_id=page_id,
                    page_name="Fictional Homes",
                    ig_user_id=ig,
                    token=graph.seal(self.cfg, "page-token", page_id=page_id),
                    status="active",
                    config={"comments": RULES},
                    connected_by_person_id=self.setup.state.person_id,
                    created_at=self.now,
                    updated_at=self.now,
                )
            )

    async def comments(self, *ids: str, page: str = PAGE, text: str = "price please") -> None:
        for number, comment_id in enumerate(ids):
            delivery = graph.Delivery(comments=[self.comment(comment_id, page, text)])
            async with self.setup.sessions() as db, db.begin():
                at = self.now + timedelta(microseconds=number)
                await inbox.receive(db, delivery, now=at)
        self.later(seconds=1)

    def comment(self, comment_id: str, page: str, text: str) -> graph.Comment:
        return graph.Comment(
            "messenger", page, comment_id, "555", f"24{comment_id}", "Ravi F", text, self.now
        )

    async def tick(self) -> int:
        done = await runner.social_pass(
            self.setup.sessions, self.cfg, cast(Any, self.meta), now=self.now
        )
        return done["comments"]

    async def state(self, comment_id: str) -> str | None:
        async with self.setup.sessions() as db:
            return cast(
                "str | None",
                await db.scalar(
                    select(LeadSocialMessage.reply_state).where(
                        LeadSocialMessage.comment_id == comment_id,
                        LeadSocialMessage.kind == "comment",
                    )
                ),
            )

    async def reply(self, comment_id: str) -> LeadSocialMessage | None:
        async with self.setup.sessions() as db:
            return cast(
                "LeadSocialMessage | None",
                await db.scalar(
                    select(LeadSocialMessage).where(
                        LeadSocialMessage.comment_id == comment_id,
                        LeadSocialMessage.auto == "comment_reply",
                    )
                ),
            )


Story = Callable[[World], Awaitable[None]]


def live(harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, story: Story) -> None:
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)
    cfg = graph.config()
    assert cfg is not None

    async def exercise() -> None:
        setup = await _setup(harness, tmp_path)
        try:
            await _organisation(setup)
            await _admin_sells(setup)
            world = World(setup, cfg)
            await world.page(PAGE, IG)
            await story(world)
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_a_stop_in_the_middle_leaves_each_reply_as_it_was(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        meta = world.meta
        await world.comments("1", "2", "3")
        meta.answers["2"], meta.arrives_first = [RuntimeError("the app stopped")], True
        with pytest.raises(RuntimeError):
            await world.tick()
        # The first is on record; the third goes in the next pass, the first doesn't again.
        assert await world.state("1") == "replied"
        await world.tick()
        assert meta.asked == ["1", "2", "3"]
        # The one the stop cut off goes again: Meta says it has its reply, so it is replied.
        world.later(minutes=6)
        await world.tick()
        await world.tick()
        assert meta.asked == ["1", "2", "3", "2"] and meta.reached == ["1", "2", "3"]
        reply = await world.reply("2")
        assert await world.state("2") == "replied"
        assert reply is not None and (reply.status, reply.error_title) == ("sent", None)

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_reply_meta_could_not_take_goes_again(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        meta = world.meta
        meta.answers["1"] = [TIMEOUT, graph.SocialError("Meta's own trouble.", 2, kind="meta_side")]
        await world.comments("1")
        assert await world.tick() == 0
        # Waiting, with nothing on the lead that says sent or failed.
        assert await world.state("1") == "pending" and await world.reply("1") is None
        await world.tick()
        assert meta.asked == ["1"]  # not before its wait is over
        world.later(minutes=2)
        assert await world.tick() == 0
        world.later(minutes=6)
        assert await world.tick() == 1
        reply = await world.reply("1")
        assert await world.state("1") == "replied" and meta.asked == ["1"] * 3
        assert reply is not None and reply.status == "sent"
        # What Meta refuses for good is not tried again.
        meta.answers["2"] = [graph.SocialError("They can't get messages.", 551)]
        await world.comments("2")
        await world.tick()
        world.later(days=1)
        await world.tick()
        assert await world.state("2") == "failed" and meta.asked.count("2") == 1

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_reply_that_never_gets_through_ends_with_the_reason(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        world.meta.answers["1"] = [TIMEOUT] * 20
        await world.comments("1")
        for _ in range(12):
            await world.tick()
            world.later(hours=7)
        reply = await world.reply("1")
        assert await world.state("1") == "failed"
        assert len(world.meta.asked) == len(inbox.AGAIN_AFTER) + 1
        assert reply is not None and reply.status == "failed"
        assert reply.error_title == inbox.UNCONFIRMED

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_page_at_metas_limit_rests_and_the_others_go_on(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        meta = world.meta
        await world.page(OTHER_PAGE)
        meta.answers["1"] = [LIMITED]
        await world.comments("1", "2")
        await world.comments("3", "4", page=OTHER_PAGE)
        assert await world.tick() == 2
        assert meta.asked == ["1", "3", "4"]
        await world.comments("5")
        assert await world.tick() == 0  # the Page rests, for a new comment too
        world.later(minutes=2)
        assert await world.tick() == 3
        assert sorted(meta.reached) == ["1", "2", "3", "4", "5"]

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_busy_post_keeps_to_metas_pace(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(inbox, "COMMENTS_AN_HOUR", 3, raising=False)
    monkeypatch.setattr(inbox, "COMMENTS_A_PASS", 2, raising=False)

    async def story(world: World) -> None:
        await world.page(OTHER_PAGE)
        await world.comments("1", "2", "3", "4", "5")
        await world.comments("6", page=OTHER_PAGE)
        assert await world.tick() == 3  # two of the busy Page, and the other Page's one
        assert await world.tick() == 1
        assert await world.tick() == 0
        assert world.meta.reached == ["1", "2", "6", "3"]
        world.later(minutes=61)
        assert await world.tick() == 2
        assert world.meta.reached[-2:] == ["4", "5"]

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_rules_saved_while_a_comment_comes_in_stay(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    saved = {
        "comments": [{"keywords": ["brochure"], "reply": "Here is the brochure."}],
        "messenger": True,
    }

    async def story(world: World) -> None:
        async with world.setup.sessions() as hook, hook.begin():
            seen = await inbox.find_account(hook, "messenger", PAGE)
            assert seen is not None
            async with world.setup.sessions() as manager, manager.begin():
                row = await manager.get(LeadSocialAccount, seen.id)
                assert row is not None
                inbox.save_settings(row, saved)
            delivery = graph.Delivery(comments=[world.comment("1", PAGE, "Nice view")])
            await inbox.receive(hook, delivery, now=world.now)
        async with world.setup.sessions() as db:
            config = await db.scalar(select(LeadSocialAccount.config))
        assert config is not None
        assert [rule["keywords"] for rule in config["comments"]] == [["brochure"]]
        assert config[inbox.SKIP_KEY]["why"] == "no_rule"  # and the note is there too

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_persons_message_does_not_wait_for_the_comments(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        meta = world.meta
        meta.hold = asyncio.Event()
        monkeypatch.setattr(graph, "Graph", lambda *_, **__: meta)
        await world.comments("1")
        stop = asyncio.Event()
        loop = asyncio.create_task(runner.run(world.setup.sessions, stop, first_delay=0))
        try:
            await _until(lambda: bool(meta.asked))
            await _queue(world, "On my way.")
            runner.wake()
            await _until(lambda: bool(meta.sent))
            assert meta.sent == ["On my way."] and meta.reached == []
        finally:
            meta.hold.set()
            stop.set()
            loop.cancel()
            await asyncio.gather(loop, return_exceptions=True)

    live(postgres_harness, tmp_path, monkeypatch, story)


async def _until(done: Callable[[], bool]) -> None:
    for _ in range(100):
        if done():
            return
        await asyncio.sleep(0.05)
    raise AssertionError("still waiting after 5 seconds")


async def _queue(world: World, words: str) -> None:
    """A seller's message to the writer of comment 1, as the Chats screen leaves it."""
    async with world.setup.sessions() as db, db.begin():
        comment = await db.scalar(
            select(LeadSocialMessage).where(LeadSocialMessage.kind == "comment")
        )
        assert comment is not None and isinstance(comment.lead_id, UUID)
        db.add(
            LeadSocialMessage(
                id=uuid4(),
                tenant_id=comment.tenant_id,
                account_id=comment.account_id,
                lead_id=comment.lead_id,
                channel="messenger",
                user_id=comment.user_id,
                direction="out",
                kind="text",
                body=words,
                status="queued",
                sent_by_person_id=world.setup.state.person_id,
                created_at=datetime.now(UTC),
            )
        )


def test_a_retry_respects_a_channel_switched_off_while_waiting(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.comments("1")
        world.meta.answers["1"] = [TIMEOUT]
        await world.tick()
        async with world.setup.sessions() as db, db.begin():
            page = await inbox.find_account(db, "messenger", PAGE)
            assert page is not None
            inbox.save_settings(page, {"messenger": False, "comments": RULES})
        world.later(minutes=2)
        assert await world.tick() == 0
        assert world.meta.asked == ["1"]
        assert await world.state("1") == "skipped"

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_waiting_comment_uses_the_first_matching_rule_as_it_stands_now(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        async def change(first: str) -> None:
            async with world.setup.sessions() as db, db.begin():
                page = await inbox.find_account(db, "messenger", PAGE)
                assert page is not None
                rules = [{"keywords": [first], "reply": "Updated price."}, *RULES]
                inbox.save_settings(page, {"comments": rules})

        await change("brochure")
        await world.comments("1")
        await change("price")
        assert await world.tick() == 1
        reply = await world.reply("1")
        assert reply is not None and reply.body == "Updated price."

    live(postgres_harness, tmp_path, monkeypatch, story)
