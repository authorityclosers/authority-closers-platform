"""Automatic messages people can trust, on PostgreSQL, with Meta and the model faked.

Two people work here: an admin who connected the Page and the WhatsApp number, and a seller
who has the leads. Every name and number is made up.
"""

from collections.abc import Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import func, select, update

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk import outreach
from ac_platform.lead_desk.ai_replies import admin_settings, cli, gate, rules, runner
from ac_platform.lead_desk.ai_replies.http import install_ai_replies_http
from ac_platform.lead_desk.models import (
    Lead,
    LeadAiReply,
    LeadDeskSettings,
    LeadEvent,
    LeadSocialAccount,
    LeadSocialMessage,
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
)
from ac_platform.lead_desk.social import graph
from ac_platform.lead_desk.social import inbox as social
from ac_platform.lead_desk.store import LeadDesk, Viewer
from ac_platform.lead_desk.whatsapp import cloud
from ac_platform.lead_desk.whatsapp import inbox as whatsapp
from ac_platform.product_updates.models import Notification
from ac_platform.product_updates.reading import _shown_kind
from ac_platform.tenancy.models import Membership
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_lead_desk_ai_replies_postgresql import CALLER, ENV, PAGE, PSID, WRITE
from tests.database.test_lead_desk_postgresql import _organisation
from tests.database.test_lead_desk_social_postgresql import FakeGraph
from tests.database.test_lead_desk_whatsapp_postgresql import FakeCloud
from tests.database.test_sales_xray_ask_dipak_coaching_postgresql import _person
from tests.unit.lead_desk_ai_replies.businesses import HOMES
from tests.unit.lead_desk_ai_replies.test_ai_reply_think import ScriptedModel

BASE = "/v1/lead-desk"
IG = "17800000000000001"
IGSID = "2400000000000077"
NUMBER = "10001"
WITH_PRICES = replace(HOMES, quote_prices=True)
# Under the first message that goes out by itself in a chat.
SIGNED = "\n\nThis is the AI assistant of Fictional Homes."
Story = Callable[[Any], Awaitable[None]]


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


class World:
    """One workspace: messages come in as Meta sends them, the clock is the test's own."""

    def __init__(self, setup: Any, model: ScriptedModel, **ids: Any) -> None:
        self.setup, self.model = setup, model
        self.ids = SimpleNamespace(**ids)
        self.now = datetime.now(UTC) - timedelta(minutes=2)
        self.count = 0

    def later(self, **by: int) -> None:
        self.now += timedelta(**by)

    def sync(self) -> None:
        """After a request, which runs on the real clock."""
        self.now = datetime.now(UTC)

    async def writes(self, channel: str, text: str) -> None:
        self.later(seconds=1)
        self.count += 1
        async with self.setup.sessions() as db, db.begin():
            if channel == "whatsapp":
                await whatsapp.receive(
                    db,
                    cloud.Delivery(
                        inbound=[
                            cloud.Inbound(
                                NUMBER,
                                CALLER,
                                f"wamid.IN{self.count}",
                                "text",
                                text,
                                None,
                                self.now,
                                None,
                            )
                        ]
                    ),
                    now=self.now,
                )
                return
            account, user = (PAGE, PSID) if channel == "messenger" else (IG, IGSID)
            await social.receive(
                db,
                graph.Delivery(
                    inbound=[
                        graph.Inbound(
                            cast(Any, channel),
                            account,
                            user,
                            f"m.in{self.count}",
                            "text",
                            text,
                            self.now,
                        )
                    ]
                ),
                now=self.now,
            )

    async def phone_writes(self, text: str) -> None:
        """Somebody of the company answers from WhatsApp on the phone itself."""
        self.later(seconds=1)
        self.count += 1
        async with self.setup.sessions() as db, db.begin():
            await whatsapp.receive(
                db,
                cloud.Delivery(
                    echoes=[
                        cloud.Inbound(
                            NUMBER,
                            CALLER,
                            f"wamid.ECHO{self.count}",
                            "text",
                            text,
                            None,
                            self.now,
                            None,
                        )
                    ]
                ),
                now=self.now,
            )

    async def fixed(self) -> int:
        """The first replies and the after-hours texts, as the minute loops send them."""
        self.later(seconds=1)
        wa, fb = cloud.config(), graph.config()
        assert wa is not None and fb is not None
        async with self.setup.sessions() as db, db.begin():
            sent = await social.first_replies(db, fb, cast(Any, FakeGraph(fb)), now=self.now)
            sent += await social.out_of_hours_replies(
                db, fb, cast(Any, FakeGraph(fb)), now=self.now
            )
            sent += await whatsapp.out_of_hours_replies(
                db, wa, cast(Any, FakeCloud(wa)), now=self.now
            )
        return sent

    async def tick(self) -> dict[str, int]:
        self.later(seconds=1)
        async with httpx.AsyncClient() as client:
            first = await runner.tick(self.setup.sessions, client, now=self.now)
            await cli.thinking_pass(self.setup.sessions, lambda _: self.model, now=self.now)
            second = await runner.tick(self.setup.sessions, client, now=self.now)
        return {key: first.get(key, 0) + second.get(key, 0) for key in {*first, *second}}

    async def rows(self) -> list[LeadAiReply]:
        async with self.setup.sessions() as db:
            found = await db.scalars(select(LeadAiReply).order_by(LeadAiReply.created_at))
            return list(found.all())

    async def bell(self, person: UUID | None = None) -> list[Notification]:
        async with self.setup.sessions() as db:
            found = await db.scalars(
                select(Notification)
                .where(Notification.dedupe_key.startswith("ai-reply:"))
                .order_by(Notification.created_at)
            )
            return [row for row in found.all() if person in (None, row.person_id)]

    async def configure(self, value: rules.Settings) -> None:
        async with self.setup.sessions() as db, db.begin():
            await db.execute(
                update(LeadDeskSettings).values(config={rules.KEY: rules.as_config(value)})
            )

    async def admin(self, **config: Any) -> None:
        async with self.setup.sessions() as db, db.begin():
            stored, _ = await admin_settings.read(db)
            await admin_settings.save(
                db, {**stored, "enabled": True, **config}, person_id=None, now=self.now
            )

    async def page(self, **config: Any) -> None:
        async with self.setup.sessions() as db, db.begin():
            await db.execute(update(LeadSocialAccount).values(config=config))

    def desk(self, db: Any, person: UUID, role: str) -> LeadDesk:
        return LeadDesk(
            db,
            Viewer(person_id=person, tenant_id=self.ids.tenant, role=role, name="Priya Fictional"),
            now=self.now,
        )


def live(harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, story: Story) -> None:
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(cloud, "Cloud", FakeCloud)
    monkeypatch.setattr(graph, "Graph", FakeGraph)
    monkeypatch.setattr(FakeGraph, "fail", None)
    FakeCloud.sent, FakeGraph.sent = [], []

    async def exercise() -> None:
        async with _world(harness, tmp_path) as world:
            await story(world)

    run(exercise())


@asynccontextmanager
async def _world(harness: Any, tmp_path: Path) -> Any:
    wa_cfg, fb_cfg = cloud.config(), graph.config()
    assert wa_cfg is not None and fb_cfg is not None
    setup = await _setup(harness, tmp_path)
    try:
        await _organisation(setup)
        tenant, me = setup.state.tenant_id, setup.state.person_id
        seller = await _person(setup, "Priya", role="member")
        settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
        install_ai_replies_http(
            setup.app, RouteContext(settings, setup.require_actor, setup.sessions)
        )
        now = datetime.now(UTC)
        async with setup.sessions() as db, db.begin():
            db.add(
                LeadDeskSettings(
                    tenant_id=tenant,
                    revision=1,
                    config={rules.KEY: rules.as_config(HOMES)},
                    updated_by_person_id=None,
                    updated_at=now,
                )
            )
            db.add_all(
                [
                    LeadWhatsAppNumber(
                        id=uuid4(),
                        tenant_id=tenant,
                        waba_id="55500001",
                        phone_number_id=NUMBER,
                        display_number="+91 80000 00000",
                        token=cloud.seal(
                            wa_cfg, "fake-business-token", phone_number_id=NUMBER, what="token"
                        ),
                        status="active",
                        config={},
                        connected_by_person_id=me,
                        created_at=now,
                        updated_at=now,
                    ),
                    LeadSocialAccount(
                        id=uuid4(),
                        tenant_id=tenant,
                        page_id=PAGE,
                        page_name="Fictional Homes",
                        ig_user_id=IG,
                        ig_username="fictional.homes",
                        token=graph.seal(fb_cfg, "page-token", page_id=PAGE),
                        status="active",
                        config={},
                        connected_by_person_id=me,
                        created_at=now,
                        updated_at=now,
                    ),
                ]
            )
            desk = LeadDesk(db, Viewer(person_id=me, tenant_id=tenant, role="admin", name="Admin"))
            asha, _ = await desk.ingest(
                {"name": "Asha Fictional", "phone": f"+{CALLER}"}, source="manual", actor=me
            )
            ravi, _ = await desk.ingest(
                {"name": "Ravi Fictional", "messenger": PSID},
                source="webhook",
                source_label="Messenger · Fictional Page",
                source_ref=f"fb:{PAGE}:{PSID}",
                actor=None,
            )
            meera, _ = await desk.ingest(
                {"name": "Meera Fictional", "instagram": IGSID},
                source="webhook",
                source_label="Instagram · @fictional",
                source_ref=f"ig:{IG}:{IGSID}",
                actor=None,
            )
            assert asha is not None and ravi is not None and meera is not None
            await db.execute(update(Lead).values(owner_person_id=seller))
            await admin_settings.save(
                db, {**admin_settings.DEFAULTS, "enabled": True}, person_id=None, now=now
            )
        world = World(
            setup,
            ScriptedModel(),
            tenant=tenant,
            me=me,
            seller=seller,
            asha=asha.id,
            ravi=ravi.id,
            meera=meera.id,
        )
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
        ) as http:
            http.cookies.set(setup.settings.session_cookie_name, setup.token)
            cast(Any, world).http = http
            yield world
    finally:
        await setup.engine.dispose()


Fixture = Any


def test_every_sellers_lead_gets_the_automatic_answers(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The Page was connected by the admin; the leads are the seller's."""

    async def story(world: World) -> None:
        await world.writes("messenger", "Is parking covered?")
        await world.writes("instagram", "Can I come on Sunday?")
        done = await world.tick()
        assert (done["sent"], done["failed"]) == (2, 0)
        assert [item["to"] for item in FakeGraph.sent] == [PSID, IGSID]

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_fixed_texts_reach_every_sellers_lead_and_never_answer_twice(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.page(first_reply={"on": True, "text": "Welcome to Fictional Homes."})
        # A bare greeting is the fixed text's; the question behind it is the AI's.
        await world.writes("messenger", "Hi")
        await world.writes("messenger", "Is parking covered?")
        assert await world.fixed() == 1
        assert (await world.tick())["sent"] == 1
        assert await world.fixed() == 0
        assert [item["text"] for item in FakeGraph.sent] == [
            "Welcome to Fictional Homes.",
            f"Yes, every day 10am to 7pm.{SIGNED}",
        ]
        # A question first: only the AI answers it, whichever loop comes first.
        await world.writes("instagram", "Is a site visit possible on Sunday?")
        assert await world.fixed() == 0
        assert (await world.tick())["sent"] == 1
        assert await world.fixed() == 0
        assert [item["to"] for item in FakeGraph.sent][2:] == [IGSID]

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_the_after_hours_text_and_the_ai_share_the_messages(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        closed = {"on": True, "text": "We are closed. We answer at 10."}
        week = whatsapp.work_hours.parse(
            {
                whatsapp.work_hours.KEY: {
                    "days": [0, 1, 2, 3, 4, 5, 6],
                    "start": "10:00",
                    "end": "19:00",
                }
            }
        )
        assert week is not None
        monkeypatch.setattr(whatsapp.work_hours, "parse", lambda _: week)
        monkeypatch.setattr(whatsapp.work_hours, "inside", lambda *_: False)
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(LeadWhatsAppNumber).values(config={"out_of_hours": closed}))
        await world.page(out_of_hours=closed)
        for channel in ("whatsapp", "messenger"):
            sent = FakeCloud.sent if channel == "whatsapp" else FakeGraph.sent
            # A question is the AI's, a bare hello the after-hours text's; each once.
            await world.writes(channel, "Is parking covered?")
            assert await world.fixed() == 0
            assert (await world.tick())["sent"] == 1
            assert await world.fixed() == 0
            await world.writes(channel, "Hello")
            assert (await world.tick())["sent"] == 0
            assert await world.fixed() == 1
            assert (await world.tick())["sent"] == 0
            assert [item["text"] for item in sent] == [
                f"Yes, every day 10am to 7pm.{SIGNED}",
                "We are closed. We answer at 10.",
            ]
            # A question with a hello right behind it: the question gets its answer.
            world.later(hours=13)
            await world.writes(channel, "Is parking covered?")
            await world.writes(channel, "Hello")
            assert await world.fixed() == 0
            assert (await world.tick())["sent"] == 1
            assert sent[-1]["text"] == "Yes, every day 10am to 7pm."
            # A stop gets no after-hours text either, and no goodbye.
            world.later(hours=13)
            await world.writes(channel, "STOP")
            assert await world.fixed() == 0 and len(sent) == 3
            assert (await world.tick())["sent"] == 0
            assert await world.fixed() == 0 and len(sent) == 3

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_comment_from_somebody_who_said_stop_gets_no_message(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.page(comments=[{"keywords": ["price"], "reply": "Hello!", "on": True}])
        await world.writes("messenger", "STOP")
        fb = graph.config()
        assert fb is not None
        async with world.setup.sessions() as db, db.begin():
            await social.receive(
                db,
                graph.Delivery(
                    comments=[
                        graph.Comment(
                            "messenger",
                            PAGE,
                            "777_1",
                            "777",
                            PSID,
                            "Ravi Fictional",
                            "price please",
                            world.now,
                        )
                    ]
                ),
                now=world.now,
            )
        async with world.setup.sessions() as db, db.begin():
            assert (
                await social.comment_replies(db, fb, cast(Any, FakeGraph(fb)), now=world.now) == 0
            )
        assert FakeGraph.sent == []

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_the_ai_leaves_a_greeting_to_the_fixed_text(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.page(first_reply={"on": True, "text": "Welcome to Fictional Homes."})
        await world.writes("messenger", "Hi")
        assert (await world.tick())["sent"] == 0
        assert await world.fixed() == 1
        assert (await world.tick())["sent"] == 0
        assert len(FakeGraph.sent) == 1
        # A price question gets one line that somebody will write, and no fixed text on top.
        await world.writes("instagram", "What is the price of a 3 BHK?")
        await world.tick()
        assert await world.fixed() == 0
        assert FakeGraph.sent[-1]["to"] == IGSID and len(FakeGraph.sent) == 2
        assert "exact price" in FakeGraph.sent[-1]["text"]

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_stop_ends_every_automatic_message_on_every_channel(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        # The AI is switched off when they say it: a stop is a stop all the same.
        await world.admin(enabled=False)
        await world.writes("instagram", "STOP")
        async with world.setup.sessions() as db:
            assert "instagram" in await outreach.opt_outs(db, world.ids.tenant, world.ids.meera)
            lead = await db.get(Lead, world.ids.meera)
            assert lead is not None and await whatsapp.said_no(db, lead)
        await world.admin()
        await world.page(
            first_reply={"on": True, "text": "Welcome."},
            out_of_hours={"on": True, "text": "We are closed."},
        )
        await world.writes("instagram", "Is parking covered?")
        assert (await world.tick())["sent"] == 0
        assert await world.fixed() == 0
        assert FakeGraph.sent == []
        # Only their own later yes opens it.
        await world.writes("instagram", "START")
        await world.writes("instagram", "Is parking covered?")
        assert (await world.tick())["sent"] == 1

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_no_a_seller_wrote_down_counts_everywhere(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        async with world.setup.sessions() as db, db.begin():
            await whatsapp.record_opt_in(
                world.desk(db, world.ids.seller, "member"),
                world.ids.asha,
                agreed=False,
                how="They told me on the phone",
                command_id=uuid4(),
            )
        await world.writes("whatsapp", "Is parking covered?")
        assert (await world.tick())["sent"] == 0
        assert FakeCloud.sent == []

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_question_with_a_stop_word_is_answered(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.writes("whatsapp", "shaam ko dukaan band karo ge kya?")
        assert (await world.tick())["sent"] == 1
        async with world.setup.sessions() as db:
            assert not await outreach.opt_outs(db, world.ids.tenant, world.ids.asha)

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_plain_no_ends_the_talk_until_their_own_yes(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.writes("whatsapp", "We do not require this")
        assert (await world.tick())["sent"] == 0
        async with world.setup.sessions() as db:
            notes = (
                await db.scalars(select(LeadEvent.data).where(LeadEvent.kind == "suggestion"))
            ).all()
            assert ["not interested" in str(note.get("note")) for note in notes] == [True]
            # It is not a STOP: a person may still write to them.
            assert not await outreach.opt_outs(db, world.ids.tenant, world.ids.asha)
        await world.writes("whatsapp", "Is parking covered?")
        assert (await world.tick())["sent"] == 0 and FakeCloud.sent == []
        await world.writes("whatsapp", "Yes, interested now. Is parking covered?")
        assert (await world.tick())["sent"] == 1

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_the_ai_is_silent_once_a_person_wrote_until_the_chat_is_given_back(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        http = cast(Any, world).http
        lead = f"{BASE}/leads/{world.ids.asha}"
        await world.writes("whatsapp", "Is parking covered?")
        assert (await world.tick())["sent"] == 1
        state = (await http.get(f"{lead}/ai")).json()
        turn = state["turns"]["whatsapp"]
        assert (turn["who"], turn["why"], turn["name"]) == ("ai", None, None)

        # Answered on the phone's own WhatsApp: that person has the chat now.
        await world.phone_writes("Hello, I will send you the plan.")
        await world.writes("whatsapp", "Ok, is there a gym?")
        done = await world.tick()
        assert (done["sent"], done["handoff"]) == (0, 0)
        turn = (await http.get(f"{lead}/ai")).json()["turns"]["whatsapp"]
        assert (turn["who"], turn["why"]) == ("person", "wrote")

        # Given back: the question that waits is answered, and the lead's history says it.
        given = await http.post(
            f"{lead}/ai-turn", json={"channel": "whatsapp", "who": "ai"}, headers=WRITE
        )
        assert given.status_code == 200, given.text
        assert given.json()["turns"]["whatsapp"]["who"] == "ai"
        world.sync()
        assert (await world.tick())["sent"] == 1

        taken = await http.post(
            f"{lead}/ai-turn", json={"channel": "whatsapp", "who": "person"}, headers=WRITE
        )
        assert taken.json()["turns"]["whatsapp"]["who"] == "person"
        # The one who asks reads "You are answering": no name then.
        turn = taken.json()["turns"]["whatsapp"]
        assert (turn["who"], turn["why"], turn["name"]) == ("person", "took_over", None)
        world.sync()
        await world.writes("whatsapp", "And a pool?")
        assert (await world.tick())["sent"] == 0
        async with world.setup.sessions() as db:
            said = [
                str(note.get("note"))
                for note in (
                    await db.scalars(
                        select(LeadEvent.data)
                        .where(LeadEvent.kind == "suggestion")
                        .order_by(LeadEvent.created_at)
                    )
                ).all()
            ]
        assert len(said) == 2 and "gave this chat to AI" in said[0] and "took over" in said[1]
        assert len(FakeCloud.sent) == 2

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_an_answer_that_may_have_arrived_keeps_the_ai_silent(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.phone_writes("Yes, parking is covered.")

        async def came_to(**what: Any) -> None:
            async with world.setup.sessions() as db, db.begin():
                await db.execute(
                    update(LeadWhatsAppMessage)
                    .where(LeadWhatsAppMessage.direction == "out")
                    .values(status="failed", **what)
                )

        await came_to(error_code=whatsapp.INTERRUPTED, error_title=whatsapp.NO_ANSWER)
        await world.writes("whatsapp", "Ok, is there a gym?")
        assert (await world.tick())["sent"] == 0

        # One that surely never went is nobody's answer: the AI has the chat again.
        await came_to(error_code="refused", error_title="Not delivered")
        await world.writes("whatsapp", "Is there a gym?")
        assert (await world.tick())["sent"] == 1

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_complaint_keeps_the_ai_silent(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.writes("messenger", "I want my booking money back, this is a fraud")
        assert (await world.tick())["handoff"] == 1
        await world.writes("messenger", "hello?")
        assert (await world.tick())["sent"] == 0
        # They read once that a person will write; the AI says nothing else.
        assert [item["text"].split(".")[0] for item in FakeGraph.sent] == [
            "We are sorry about this"
        ]
        [line] = await world.bell()
        assert line.person_id == world.ids.seller and line.href == f"/leads?lead={world.ids.ravi}"
        assert _shown_kind(line) == "ai_reply" and "Ravi Fictional" in line.title

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_price_waits_for_a_person_with_the_draft_ready(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.configure(WITH_PRICES)
        world.model.answer = {"reply": "3 BHK flats start at Rs 92 lakh.", "handoff": False}
        await world.writes("whatsapp", "What is the price of a 3 BHK?")
        done = await world.tick()
        assert (done["sent"], done["handoff"]) == (0, 1)
        # No amount goes out by itself: one line says that a person will write it.
        [told] = FakeCloud.sent
        assert "exact price" in told["text"] and "92" not in told["text"]
        asked = len(world.model.asked)
        drafted = await cast(Any, world).http.post(
            f"{BASE}/leads/{world.ids.asha}/ai-draft", json={"channel": "whatsapp"}, headers=WRITE
        )
        assert drafted.json()["status"] == "drafted", drafted.text
        assert drafted.json()["draft"] == "3 BHK flats start at Rs 92 lakh."
        assert len(world.model.asked) == asked

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_nothing_fails_without_somebody_hearing_it_once(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        # Meta refuses the send: the lead's seller is told, once.
        monkeypatch.setattr(FakeGraph, "fail", graph.SocialError("Meta said no", code=1))
        await world.writes("messenger", "Is parking covered?")
        assert (await world.tick())["failed"] == 1
        await world.writes("messenger", "Is there a gym?")
        await world.tick()
        lines = await world.bell(world.ids.seller)
        assert len(lines) == 1 and "didn't go" in str(lines[0].body)
        monkeypatch.setattr(FakeGraph, "fail", None)

        # No seller on the lead: the people who manage the leads are told.
        async with world.setup.sessions() as db, db.begin():
            await db.execute(
                update(Lead)
                .where(Lead.id == world.ids.meera)
                .values(owner_person_id=None, assigned_at=None)
            )
        await world.writes("instagram", "kisi se baat karni hai")
        await world.tick()
        assert len(await world.bell(world.ids.me)) == 1

        # A message nobody saw for more than ten minutes is never answered late.
        await world.writes("whatsapp", "Is parking covered?")
        world.later(minutes=11)
        assert (await world.tick())["sent"] == 0 and FakeCloud.sent == []
        assert len(await world.bell(world.ids.seller)) == 2

        # No business profile: told, and not for every message.
        await world.configure(rules.Settings(mode="auto"))
        await world.writes("whatsapp", "Is there a pool?")
        await world.writes("messenger", "Is there a pool?")
        await world.tick()
        await world.tick()
        empty = [line for line in await world.bell(world.ids.me) if "profile" in str(line.body)]
        assert len(empty) == 1 and empty[0].href == "/settings/ai-replies"

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_at_the_cap_a_person_is_told_and_nothing_goes_late(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.admin(cap_inr=0)
        await world.writes("whatsapp", "Is parking covered?")
        assert (await world.tick())["sent"] == 0
        assert [row.outcome for row in await world.rows()] == ["waiting"]
        world.later(minutes=11)
        await world.tick()
        [row] = await world.rows()
        assert (row.outcome, row.reason) == ("handoff", "budget")
        assert len(await world.bell()) == 1
        # The next day's money answers nothing from the day before.
        await world.admin(cap_inr=100)
        world.later(hours=9)
        assert (await world.tick())["sent"] == 0 and FakeCloud.sent == []

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_one_company_cannot_use_up_everybodys_share(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.admin(cap_inr=100, company_cap_inr=0)
        await world.writes("whatsapp", "Is parking covered?")
        done = await world.tick()
        assert (done["sent"], done["handoff"]) == (0, 1) and world.model.asked == []
        [row] = await world.rows()
        assert (row.outcome, row.reason) == ("handoff", "budget")
        paused = await cast(Any, world).http.post(
            f"{BASE}/leads/{world.ids.asha}/ai-draft", json={"channel": "whatsapp"}, headers=WRITE
        )
        assert paused.json()["status"] == "paused", paused.text

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_at_most_twelve_automatic_messages_a_chat_a_day(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        # Noon in India: the day does not turn while the test runs.
        world.now = (world.now + timedelta(days=1)).replace(hour=6, minute=30)
        for number in range(13):
            await world.writes("messenger", f"Is flat number {number} sunny?")
            await world.tick()
        assert len(FakeGraph.sent) == 12
        rows = await world.rows()
        assert (rows[-1].outcome, rows[-1].reason) == ("handoff", "chat_cap")
        world.later(days=1)
        await world.writes("messenger", "Is the lobby big?")
        await world.tick()
        assert len(FakeGraph.sent) == 13

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_call_at_a_time_is_answered_and_a_person_confirms(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        world.model.answer = {
            "reply": "Thank you. Our team will confirm the time.",
            "handoff": False,
        }
        await world.writes("whatsapp", "Can you call me tomorrow at 5?")
        assert (await world.tick())["sent"] == 1
        [line] = await world.bell(world.ids.seller)
        assert "confirm" in str(line.body)

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_private_numbers_and_meta_lead_names_stay_out_of_the_prompt(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(Lead).values(source="meta"))
        await world.writes("whatsapp", "My number is 2345 6789 0123, is parking covered?")
        assert (await world.tick())["sent"] == 1
        [(system, user)] = world.model.asked
        for private in ("6789", "Asha", CALLER[-6:]):
            assert private not in system and private not in user
        async with world.setup.sessions() as db:
            kept = await db.scalar(
                select(func.count())
                .select_from(LeadWhatsAppMessage)
                .where(LeadWhatsAppMessage.body.contains("6789"))
            )
        assert kept == 1  # the chat itself keeps their words

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize(
    ("channel", "said"),
    [
        ("whatsapp", "STOP 🙏"),
        ("whatsapp", "मुझे मैसेज मत भेजो"),
        ("messenger", "msg bandh karo"),
        ("instagram", "मला मेसेज पाठवू नका"),
    ],
)
def test_their_stop_in_any_language_stops_every_channel(
    channel: str,
    said: str,
    postgres_harness: Fixture,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def story(world: World) -> None:
        # One person, one lead, on all three channels.
        async with world.setup.sessions() as db, db.begin():
            for other in ("ravi", "meera"):
                await db.execute(
                    update(LeadSocialMessage)
                    .where(LeadSocialMessage.lead_id == getattr(world.ids, other))
                    .values(lead_id=world.ids.asha)
                )
        who = {"whatsapp": "asha", "messenger": "ravi", "instagram": "meera"}[channel]
        await world.writes(channel, said)
        await world.writes(channel, "Is parking covered?")
        await world.tick()
        async with world.setup.sessions() as db:
            lead = await db.get(Lead, getattr(world.ids, who))
            assert lead is not None and await whatsapp.said_no(db, lead)
            for place in ("whatsapp", "messenger", "instagram"):
                assert await gate.standing(db, lead, place) == "stop"
                assert not await gate.may_send_fixed(db, lead.id, place, world.now)
        assert FakeCloud.sent == [] and FakeGraph.sent == [] and world.model.asked == []

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_complaint_with_a_hello_right_behind_it_is_heard(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.writes("messenger", "What is the price of a 3 BHK?")
        await world.tick()
        # Both before the next look, and another line about this lead went out today.
        await world.writes("messenger", "I want my booking money back, this is a fraud")
        await world.writes("messenger", "hello?")
        assert (await world.tick())["sent"] == 0
        await world.writes("messenger", "Is parking covered?")
        assert (await world.tick())["sent"] == 0
        assert len(FakeGraph.sent) == 1  # about the price; never a second line on top
        lines = [str(line.body) for line in await world.bell(world.ids.seller)]
        assert len(lines) == 2 and "price" in lines[0] and "complaint" in lines[1]

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("how", ["app", "phone", "button", "stop"])
def test_a_person_or_a_stop_between_the_draft_and_the_sending(
    how: str, postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.writes("whatsapp", "Is parking covered?")
        async with httpx.AsyncClient() as client:
            await runner.tick(world.setup.sessions, client, now=world.now)
            await cli.thinking_pass(world.setup.sessions, lambda _: world.model, now=world.now)
            assert [row.outcome for row in await world.rows()] == ["drafted"]
            if how == "phone":
                await world.phone_writes("Yes, I will send you the plan.")
            elif how == "stop":
                async with world.setup.sessions() as db, db.begin():
                    await whatsapp.record_opt_in(
                        world.desk(db, world.ids.seller, "member"),
                        world.ids.asha,
                        agreed=False,
                        how="They told me on the phone",
                        command_id=uuid4(),
                    )
            else:
                async with world.setup.sessions() as db, db.begin():
                    desk = world.desk(db, world.ids.seller, "member")
                    lead = await db.get(Lead, world.ids.asha)
                    wa = cloud.config()
                    assert lead is not None and wa is not None
                    if how == "button":
                        await gate.hand(desk, lead, "whatsapp", "person")
                    else:
                        await whatsapp.send(
                            desk,
                            wa,
                            cast(Any, FakeCloud(wa)),
                            lead.id,
                            command_id=uuid4(),
                            number_id=None,
                            body="Yes, it is.",
                            template=None,
                            language=None,
                            values=[],
                        )
            before = len(FakeCloud.sent)
            world.later(seconds=2)
            await runner.tick(world.setup.sessions, client, now=world.now)
        assert len(FakeCloud.sent) == before == (1 if how == "app" else 0)
        [row] = await world.rows()
        assert row.outcome == ("handoff" if how == "stop" else "failed")
        assert len(await world.bell()) == (1 if how == "stop" else 0)

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_nobody_is_called_for_a_chat_they_answered_meanwhile(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        await world.admin(cap_inr=0)
        await world.writes("whatsapp", "Is parking covered?")
        await world.tick()
        assert [row.outcome for row in await world.rows()] == ["waiting"]
        await world.phone_writes("Yes, it is.")
        world.later(minutes=11)
        await world.tick()
        assert [(row.outcome, row.reason) for row in await world.rows()] == [("failed", "answered")]
        assert await world.bell() == [] and FakeCloud.sent == []

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_new_day_in_india_gives_new_money_but_no_late_answer(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        # 23:45 in India; everything of the day is used.
        world.now = (world.now + timedelta(days=1)).replace(hour=18, minute=15, second=0)
        async with world.setup.sessions() as db, db.begin():
            db.add(
                LeadAiReply(
                    id=uuid4(),
                    tenant_id=world.ids.tenant,
                    lead_id=None,
                    channel="whatsapp",
                    mode="try",
                    outcome="drafted",
                    sample="Fictional",
                    cost_inr=100,
                    created_at=world.now,
                    settled_at=world.now,
                )
            )
        await world.writes("whatsapp", "Is parking covered?")
        world.later(minutes=11)
        await world.writes("messenger", "Is there a gym?")
        assert (await world.tick())["sent"] == 0
        # 00:01 in India, still the same day in UTC.
        world.now = world.now.replace(hour=18, minute=31)
        assert (await world.tick())["sent"] == 1
        assert FakeCloud.sent == [] and [item["to"] for item in FakeGraph.sent] == [PSID]

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_only_the_leads_seller_or_a_manager_changes_whose_chat_it_is(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        async with world.setup.sessions() as db, db.begin():
            await db.execute(
                update(Membership).where(Membership.person_id == world.ids.me).values(role="member")
            )
        http = cast(Any, world).http
        lead = f"{BASE}/leads/{world.ids.asha}"
        for who in ("person", "ai"):
            refused = await http.post(
                f"{lead}/ai-turn", json={"channel": "whatsapp", "who": who}, headers=WRITE
            )
            assert refused.status_code == 403, refused.text
        assert (await http.get(f"{lead}/ai")).status_code == 403
        async with world.setup.sessions() as db, db.begin():
            assert not (
                await db.scalars(select(LeadEvent.id).where(LeadEvent.kind == "suggestion"))
            ).all()
            await db.execute(
                update(Lead).where(Lead.id == world.ids.asha).values(owner_person_id=world.ids.me)
            )
        taken = await http.post(
            f"{lead}/ai-turn", json={"channel": "whatsapp", "who": "person"}, headers=WRITE
        )
        assert taken.status_code == 200, taken.text

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_nothing_of_a_lead_form_reaches_the_provider(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        async with world.setup.sessions() as db, db.begin():
            await db.execute(
                update(Lead).values(
                    source="meta",
                    email="form.fictional@example.com",
                    city="Formville",
                    company="Formworks",
                    interest="Formflat",
                    payload={
                        "field_data": [{"name": "budget", "values": ["Formbudget"]}],
                        "meta": {"campaign_name": "Formcampaign"},
                    },
                )
            )
        for channel in ("whatsapp", "messenger", "instagram"):
            await world.writes(channel, "Is parking covered?")
        assert (await world.tick())["sent"] == 3
        asked = " ".join(part for pair in world.model.asked for part in pair).casefold()
        for private in ("form.fictional", "formv", "formw", "formf", "formb", "formc"):
            assert private not in asked
        for name in ("asha", "ravi", "meera", CALLER[-6:]):
            assert name not in asked

    live(postgres_harness, tmp_path, monkeypatch, story)
