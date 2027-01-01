"""Things to send, on PostgreSQL with Meta faked and fictional people: a manager fills the shelf,
a seller sends from it, the customer's tap comes back, and the AI only ever puts forward what is
ready. One send, one place in the month, one message."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import func, select, update

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.ai_replies import admin_settings, cli, rules, runner
from ac_platform.lead_desk.ai_replies.http import install_ai_replies_http
from ac_platform.lead_desk.models import (
    LeadAiReply,
    LeadDeskSettings,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.products.book import Shelf
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer
from ac_platform.lead_desk.whatsapp import cloud, things
from ac_platform.lead_desk.whatsapp import media as wa_media
from ac_platform.tenancy.models import Membership
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_desk_whatsapp_postgresql import FakeCloud, _inbound
from tests.database.test_whatsapp_budget_postgresql import (
    BASE,
    WRITE,
    one_rupee,  # noqa: F401 - every message costs one rupee here
    postgres_harness,  # noqa: F401
    workspace,
)
from tests.database.test_whatsapp_budget_review_postgresql import _chat
from tests.unit.lead_desk_ai_replies.businesses import HOMES
from tests.unit.lead_desk_ai_replies.test_ai_reply_think import ScriptedModel

PDF = b"%PDF-1.4 fictional"
MAPS = "https://www.google.com/maps/place/Homes/@18.1,73.1,17z/data=!3d18.52!4d73.85"


class Shop(FakeCloud):
    """The same fake Meta, which also takes files, pins and answers to tap."""

    broken = False
    # What happens while a file is on its way to Meta, once.
    meanwhile: Callable[[], Awaitable[Any]] | None = None

    async def _take(self, what: str, more: dict[str, Any]) -> str:
        if Shop.broken:
            raise cloud.WhatsAppError(cloud.NOT_REACHED)
        FakeCloud.sent.append({"what": what, **more})
        return f"wamid.OUT{len(FakeCloud.sent)}"

    async def send_text(self, *_: Any, **more: Any) -> str:
        return await self._take("text", more)

    async def send_media(self, *_: Any, **more: Any) -> str:
        return await self._take("media", more)

    async def send_interactive(self, *_: Any, **more: Any) -> str:
        return await self._take("interactive", more)

    async def send_location(self, *_: Any, **more: Any) -> str:
        return await self._take("location", more)

    async def upload_media(self, *_: Any, **more: Any) -> str:
        if (meanwhile := Shop.meanwhile) is not None:
            Shop.meanwhile = None
            await meanwhile()
        return "770001"


@pytest.fixture(autouse=True)
def shop(one_rupee: None, monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:  # noqa: F811
    monkeypatch.setattr(cloud, "Cloud", Shop)
    Shop.broken = False
    Shop.meanwhile = None
    root = tmp_path / "files"
    root.mkdir()
    real = wa_media.MediaStore
    monkeypatch.setattr(wa_media, "MediaStore", lambda _root: real(root))


@asynccontextmanager
async def desk_with_chat(harness: Any, tmp_path: Path) -> AsyncIterator[tuple[Any, str]]:
    async with workspace(harness, tmp_path) as at:
        yield at, f"/leads/{await _chat(at)}/whatsapp"


async def _upload(at: Any, label: str = "Price list", filename: str = "prices.pdf") -> str:
    answer = await at.client.post(
        f"{BASE}/whatsapp/media",
        params={"label": label, "filename": filename},
        content=PDF,
        headers={**WRITE, "Content-Type": "application/octet-stream"},
    )
    assert answer.status_code == 201, answer.text
    return str(answer.json()["id"])


async def _role(at: Any, role: str) -> None:
    async with at.setup.sessions() as db, db.begin():
        await db.execute(
            update(Membership)
            .where(
                Membership.tenant_id == at.setup.state.tenant_id,
                Membership.person_id == at.setup.state.person_id,
            )
            .values(role=role)
        )


def _about(kind: str, target: str, **more: Any) -> Any:
    """They change a message of theirs, or take it back."""
    payload = _inbound(f"wamid.{kind}.{uuid4()}", "x", datetime.now(UTC) + timedelta(seconds=2))
    message = payload["entry"][0]["changes"][0]["value"]["messages"][0]
    message.pop("text")
    message |= {"type": kind, kind: {"original_message_id": target, **more}}
    return payload


async def _suggesting(at: Any, mode: str = "suggest") -> tuple[Any, ScriptedModel]:
    """AI replies on, a person sends: what writes its drafts, and the model it asks."""
    setup = at.setup
    settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
    install_ai_replies_http(setup.app, RouteContext(settings, setup.require_actor, setup.sessions))
    async with setup.sessions() as db, db.begin():
        await admin_settings.save(
            db,
            {**admin_settings.DEFAULTS, "enabled": True},
            person_id=None,
            now=datetime.now(UTC),
        )
        row = await db.get(LeadDeskSettings, setup.state.tenant_id, with_for_update=True)
        assert row is not None
        ai = {**rules.as_config(HOMES), "mode": mode, "quote_prices": False}
        row.config = {**row.config, rules.KEY: ai}
    model = ScriptedModel({})

    async def write(after: float = 40) -> None:
        later = datetime.now(UTC) + timedelta(seconds=after)
        async with httpx.AsyncClient() as client:
            await runner.tick(setup.sessions, client, now=later)
        await cli.thinking_pass(setup.sessions, lambda config: model, now=later)

    return write, model


def _thing(view: dict[str, Any], thing_id: str) -> dict[str, Any]:
    return next(one for one in view["things"] if one["id"] == thing_id)


def _tap(wamid: str, choice: str, title: str, about: str, kind: str = "button_reply") -> Any:
    # WhatsApp's own time has whole seconds: a tap in the second of our message reads as before it.
    payload = _inbound(wamid, "x", datetime.now(UTC) + timedelta(seconds=1))
    message = payload["entry"][0]["changes"][0]["value"]["messages"][0]
    message.pop("text")
    message |= {
        "type": "interactive",
        "interactive": {"type": kind, kind: {"id": choice, "title": title}},
        "context": {"id": about},
    }
    return payload


def test_a_manager_fills_the_shelf_and_a_seller_only_sends_from_it(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with desk_with_chat(postgres_harness, tmp_path) as (at, chat):
            empty = await at.call("GET", "/whatsapp/things")
            assert empty["canManage"] is True and len(empty["things"]) == 11
            assert {one["state"] for one in empty["things"]} == {"missing"}
            assert len(empty["unanswered"]) == 5

            # Two managers at once on two things: neither undoes the other.
            await asyncio.gather(
                at.call("PUT", "/whatsapp/things/website", link="homes.example"),
                at.call("PUT", "/whatsapp/things/place", place=f"12 Fictional Road {MAPS}"),
            )
            media = await _upload(at)
            full = await at.call("PUT", "/whatsapp/things/price_list", mediaId=media)
            prices = _thing(full, "price_list")
            assert (prices["state"], prices["file"]["filename"]) == ("ready", "prices.pdf")
            assert _thing(full, "website")["link"] == "https://homes.example"
            assert _thing(full, "place")["place"]["latitude"] == 18.52
            # On the same thing the second one is told.
            seen = prices["mark"]
            await at.call("PUT", "/whatsapp/things/price_list", words="New words", seen=seen)
            late = await at.call(
                "PUT", "/whatsapp/things/price_list", 409, words="Other", seen=seen
            )
            assert late["detail"] == things.CHANGED

            # A thing of their own, added once however often the button is tapped.
            command = str(uuid4())
            for _ in range(2):
                mine = await at.call(
                    "POST",
                    "/whatsapp/things",
                    commandId=command,
                    kind="text",
                    name="प्रवेश फी माहिती",
                    text="फी माहितीसाठी आम्हाला लिहा.",
                )
            assert len(mine["things"]) == 12
            # An answer to a question is one the AI replies know too.
            question = mine["unanswered"][0]
            told = await at.call(
                "PUT", "/whatsapp/things/questions", question=question, answer="Yes."
            )
            assert [one["name"] for one in told["questions"]] == [question]
            assert question not in told["unanswered"]
            async with at.setup.sessions() as db:
                row = await db.get(LeadDeskSettings, at.setup.state.tenant_id)
                assert row is not None
                assert rules.read(row.config).faqs == ((question, "Yes."),)

            await _role(at, "learner")
            shown = await at.call("GET", "/whatsapp/things")
            assert shown["canManage"] is False and shown["unanswered"] == []
            assert {one["state"] for one in shown["things"]} == {"ready"}
            for method, path, body in (
                ("PUT", "/whatsapp/things/website", {"link": "x.example"}),
                ("PUT", "/whatsapp/things/questions", {"question": "a", "answer": "b"}),
                (
                    "POST",
                    "/whatsapp/things",
                    {"commandId": str(uuid4()), "kind": "text", "name": "a", "text": "b"},
                ),
            ):
                await at.call(method, path, 403, **body)
            assert "things" in (await at.call("GET", chat))["can"]
            await at.call("POST", chat, commandId=str(uuid4()), thing="website")
            assert FakeCloud.sent[-1]["body"].endswith("https://homes.example")

    run(exercise())


def test_one_tap_is_one_message_and_a_changed_thing_is_not_sent(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with desk_with_chat(postgres_harness, tmp_path) as (at, chat):
            media = await _upload(at)
            full = await at.call("PUT", "/whatsapp/things/price_list", mediaId=media)
            mark = _thing(full, "price_list")["mark"]
            await at.call("PUT", "/whatsapp/things/place", place=MAPS)
            await at.limit(5)
            body = {
                "commandId": str(uuid4()),
                "thing": "price_list",
                "mark": mark,
                "options": [{"thing": "place"}, {"title": "Call me"}],
            }
            both = await asyncio.gather(*(at.call("POST", chat, **body) for _ in range(2)))
            assert len(FakeCloud.sent) == 1 and (await at.month())["used"] == 1
            sent = FakeCloud.sent[0]
            assert sent["what"] == "interactive" and sent["header"]["kind"] == "document"
            assert [one["id"] for one in sent["options"]["items"]] == ["thing:place", "say:2"]
            last = both[0]["messages"][-1]
            assert (last["kind"], last["thing"], last["filename"]) == (
                "document",
                "price_list",
                "prices.pdf",
            )
            assert [one["title"] for one in last["options"]] == ["Our location", "Call me"]

            # The file is put away: the same tap finds its message, a new one is refused.
            await at.client.delete(f"{BASE}/whatsapp/media/{media}", headers=WRITE)
            await at.call("POST", chat, **body)
            gone = await at.call("POST", chat, 409, commandId=str(uuid4()), thing="price_list")
            assert gone["detail"] == things.GONE
            old = await at.call(
                "POST", chat, 409, commandId=str(uuid4()), thing="place", mark="something else"
            )
            assert old["detail"] == things.CHANGED
            assert len(FakeCloud.sent) == 1

            # A pin, a list, and the limits WhatsApp has: said, and nothing is stored.
            await at.call("POST", chat, commandId=str(uuid4()), thing="place")
            assert FakeCloud.sent[-1]["place"]["longitude"] == 73.85
            rows = [{"title": f"Slot {n}", "line": "A visit"} for n in range(10)]
            listed = await at.call(
                "POST", chat, commandId=str(uuid4()), text="When?", options=rows, opens="Times"
            )
            assert listed["messages"][-1]["opens"] == "Times"
            assert listed["messages"][-1]["kind"] == "interactive"
            count = len(listed["messages"])
            for bad in (
                {"text": "Hi", "options": [{"title": "x" * 21}]},
                {"text": "Hi", "options": [*rows, {"title": "One more"}]},
                {"text": "Hi", "options": [{"title": "STOP"}]},
                {"options": [{"title": "Yes"}]},
                {"thing": "price_list", "template": "welcome_lead", "language": "en"},
            ):
                refused = await at.client.post(
                    f"{BASE}{chat}", json={"commandId": str(uuid4()), **bad}, headers=WRITE
                )
                assert refused.status_code == 422 and isinstance(refused.json()["detail"], str)
            assert len((await at.call("GET", chat))["messages"]) == count

            # The month is full: it stands in the chat as not sent, and nothing leaves.
            await at.limit(3)
            full_now = await at.call("POST", chat, commandId=str(uuid4()), thing="place")
            assert full_now["messages"][-1]["status"] == "failed"
            assert len(FakeCloud.sent) == 3 and full_now["held"]["key"] == "budget"
            assert "things" not in full_now["can"]

    run(exercise())


def test_what_did_not_leave_goes_once_more_as_it_was(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with desk_with_chat(postgres_harness, tmp_path) as (at, chat):
            await at.call("PUT", "/whatsapp/things/place", place=MAPS)
            media = await _upload(at)
            await at.call("PUT", "/whatsapp/things/price_list", mediaId=media)
            for what, body in (
                ("location", {"thing": "place"}),
                ("interactive", {"text": "Shall I call?", "options": [{"title": "Yes"}]}),
                ("interactive", {"thing": "price_list", "options": [{"title": "Yes"}]}),
            ):
                Shop.broken = True
                lost = (await at.call("POST", chat, commandId=str(uuid4()), **body))["messages"][-1]
                assert lost["status"] == "failed" and lost["again"] is True
                Shop.broken = False
                done = await at.call("POST", chat, commandId=str(uuid4()), again=lost["id"])
                now = done["messages"][-1]
                assert now["status"] == "sent" and FakeCloud.sent[-1]["what"] == what
                for part in ("kind", "text", "options", "place", "thing", "filename"):
                    assert now[part] == lost[part], part
                assert sum(m["id"] == lost["id"] for m in done["messages"]) == 0

    run(exercise())


def test_nothing_goes_after_a_stop_or_a_day_and_a_not_ready_thing_never(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with desk_with_chat(postgres_harness, tmp_path) as (at, chat):
            await at.call("PUT", "/whatsapp/things/website", link="homes.example")
            await at.call("PUT", "/whatsapp/things/pay", text="Pay at the office.")
            missing = await at.call("POST", chat, 409, commandId=str(uuid4()), thing="brochure")
            assert missing["detail"] == things.GONE
            # A person may send how to pay; no button may.
            await at.call(
                "POST",
                chat,
                409,
                commandId=str(uuid4()),
                text="Next?",
                options=[{"thing": "pay"}],
            )
            await at.call("POST", chat, commandId=str(uuid4()), thing="pay")
            count = len(FakeCloud.sent)
            async with at.setup.sessions() as db, db.begin():
                await db.execute(
                    update(LeadWhatsAppMessage)
                    .where(LeadWhatsAppMessage.direction == "in")
                    .values(meta_time=datetime.now(UTC) - timedelta(hours=25))
                )
            assert (await at.call("GET", chat))["can"] == []
            closed = await at.call("POST", chat, 409, commandId=str(uuid4()), thing="website")
            assert "template" in closed["detail"]
            await at.webhook(_inbound("wamid.stop", "STOP", datetime.now(UTC)))
            stopped = await at.call("GET", chat)
            assert stopped["stopped"] is True and stopped["can"] == []
            refused = await at.client.post(
                f"{BASE}{chat}",
                json={"commandId": str(uuid4()), "thing": "website"},
                headers=WRITE,
            )
            assert refused.status_code == 409
            assert len(FakeCloud.sent) == count

    run(exercise())


def test_a_tap_comes_back_once_with_its_question_and_waits_for_an_answer(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with desk_with_chat(postgres_harness, tmp_path) as (at, chat):
            await at.call("PUT", "/whatsapp/things/website", link="homes.example")
            asked = await at.call(
                "POST",
                chat,
                commandId=str(uuid4()),
                text="What would you like?",
                options=[{"thing": "website"}, {"title": "Call me"}],
            )
            question = asked["messages"][-1]
            [before] = await at.call("GET", "/whatsapp/inbox")
            assert before["waitingSince"] is None
            tap = _tap("wamid.TAP", "thing:website", "Website", "wamid.OUT1")
            await at.webhook(tap)
            await at.webhook(tap)  # Meta says it twice
            now = await at.call("GET", chat)
            said = [one for one in now["messages"] if one["direction"] == "in"][-1]
            assert (said["text"], said["kind"], said["thing"]) == (
                "Website",
                "interactive",
                "website",
            )
            assert said["replyTo"]["id"] == question["id"]
            assert said["replyTo"]["text"] == "What would you like?"
            assert len(now["messages"]) == len(asked["messages"]) + 1
            [row] = await at.call("GET", "/whatsapp/inbox")
            assert row["waitingSince"] is not None and row["lastKind"] == "interactive"
            assert now["stopped"] is False
            async with at.setup.sessions() as db:
                kept = await db.scalar(
                    select(LeadWhatsAppMessage.media).where(
                        LeadWhatsAppMessage.wamid == "wamid.TAP"
                    )
                )
                assert kept is not None and kept[cloud.CHOICE] == "thing:website"
            await at.webhook(_tap("wamid.TAP2", "say:2", "Call me", "wamid.OUT1", "list_reply"))
            last = (await at.call("GET", chat))["messages"][-1]
            assert (last["text"], last["thing"]) == ("Call me", None)
            # They take the first tap back: it asks for nothing any more.
            await at.webhook(_about("revoke", "wamid.TAP"))
            taps = [one for one in (await at.call("GET", chat))["messages"] if one["deleted"]]
            assert [one["thing"] for one in taps] == [None]

    run(exercise())


def test_an_answer_taken_back_takes_its_thing_and_buttons_with_it(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with desk_with_chat(postgres_harness, tmp_path) as (at, chat):
            lead = chat.split("/")[2]
            await at.call("PUT", "/whatsapp/things/website", link="homes.example")
            write, model = await _suggesting(at)
            model.answer = {
                "reply": "Yes, you can see it on our website.",
                "handoff": False,
                "reason": "ok",
                "send": "website",
                "buttons": ["call"],
            }

            async def stands() -> Any:
                return (await at.call("GET", f"/leads/{lead}/ai"))["offers"].get("whatsapp")

            async def along() -> list[str | None]:
                async with at.setup.sessions() as db:
                    rows = await db.scalars(
                        select(LeadAiReply.sample).order_by(LeadAiReply.created_at)
                    )
                    return list(rows.all())

            await at.webhook(_inbound("wamid.Q", "Do you have a website?", datetime.now(UTC)))
            await write()
            assert (await stands())["thing"]["id"] == "website"
            # Other words: neither the answer nor its website stands ready for them.
            said = {"message": {"type": "text", "text": {"body": "Is parking included?"}}}
            await at.webhook(_about("edit", "wamid.Q", **said))
            assert await stands() is None and await along() == [None]
            model.answer = {"reply": "Yes, it is included.", "handoff": False, "reason": "ok"}
            await write()
            now = await at.call("GET", f"/leads/{lead}/ai")
            assert now["offers"] == {}
            assert now["readyNow"]["whatsapp"]["text"] == "Yes, it is included."
            assert FakeCloud.sent == []

    run(exercise())


def test_the_ai_puts_forward_what_is_ready_and_a_person_sends_it(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with desk_with_chat(postgres_harness, tmp_path) as (at, chat):
            lead = chat.split("/")[2]
            setup = at.setup
            media = await _upload(at)
            await at.call("PUT", "/whatsapp/things/price_list", mediaId=media)
            await at.call("PUT", "/whatsapp/things/website", link="homes.example")
            write, model = await _suggesting(at)
            model.answer = {
                "reply": "Yes, you can see it on our website.",
                "handoff": False,
                "reason": "ok",
                "send": "website",
                "buttons": ["price_list", "call", "made_up"],
            }

            async def stands() -> Any:
                return await at.call("GET", f"/leads/{lead}/ai")

            await at.webhook(_inbound("wamid.Q", "Do you have a website?", datetime.now(UTC)))
            await write()
            now = await stands()
            offer = now["offers"]["whatsapp"]
            assert len(model.asked) == 1 and offer["byAi"] is True
            assert offer["thing"]["id"] == "website"
            assert [(one["thing"], one["title"]) for one in offer["buttons"]] == [
                ("price_list", "Price list"),
                (None, "Call me"),
            ]
            # An older page is not given words that speak of a link it can't show.
            assert now["readyNow"] == {} and FakeCloud.sent == []
            tap = {"channel": "whatsapp", "what": "send_ready", "messageId": offer["messageId"]}
            await at.call("POST", f"/leads/{lead}/chat-answer", 409, text=offer["text"], **tap)
            sent = await at.call(
                "POST",
                chat,
                commandId=str(uuid4()),
                text=offer["text"],
                thing="website",
                mark=offer["thing"]["mark"],
                options=[{"thing": "price_list"}, {"title": "Call me"}],
                ready=True,
                seenId=offer["messageId"],
            )
            assert sent["messages"][-1]["text"].endswith("website.\nhttps://homes.example")

            # They tap "Price list": no model, and the answer is there.
            await at.webhook(_tap("wamid.TAP", "thing:price_list", "Price list", "wamid.OUT1"))
            tapped = (await stands())["offers"]["whatsapp"]
            assert (tapped["thing"]["id"], tapped["byAi"]) == ("price_list", False)
            await write()
            assert len(model.asked) == 1
            assert (await stands())["offers"]["whatsapp"]["thing"]["id"] == "price_list"

            # They ask the price in words: the company's own list, sent by a person.
            await at.webhook(_inbound("wamid.P", "What is the price?", datetime.now(UTC)))
            await write()
            price = (await stands())["offers"]["whatsapp"]
            assert price["thing"]["id"] == "price_list" and len(model.asked) == 1

            # Put away: nothing that speaks of it stands ready any more.
            await at.call("PUT", "/whatsapp/things/price_list", on=False)
            left = await stands()
            assert left["offers"] == {} and left["readyNow"]["whatsapp"]["byAi"] is False
            async with setup.sessions() as db:
                kept = await db.scalar(
                    select(func.count())
                    .select_from(LeadAiReply)
                    .where(LeadAiReply.sample.is_not(None))
                )
                assert kept == 2

            # A page from before asks for a draft: words only, and the model is told of nothing.
            await at.webhook(_inbound("wamid.Z", "Is parking included?", datetime.now(UTC)))
            for shows in (False, True):
                asked = await at.call(
                    "POST",
                    f"/leads/{lead}/ai-draft",
                    channel="whatsapp",
                    **({"things": True} if shows else {}),
                )
                await cli.thinking_pass(setup.sessions, lambda config: model, now=datetime.now(UTC))
                assert ("- website:" in model.asked[-1][0]) is shows
                draft = await at.call("GET", f"/leads/{lead}/ai-draft/{asked['replyId']}")
                assert draft["status"] == "drafted"
                assert (draft["offer"] is not None) is shows

    run(exercise())


def test_a_tap_waits_for_a_person_where_the_ai_answers_by_itself(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with desk_with_chat(postgres_harness, tmp_path) as (at, chat):
            lead = chat.split("/")[2]
            await at.call("PUT", "/whatsapp/things/website", link="homes.example")
            media = await _upload(at)
            await at.call("PUT", "/whatsapp/things/price_list", mediaId=media)
            write, model = await _suggesting(at, "auto")
            model.answer = {"reply": "You can see it online.", "handoff": False, "reason": "ok"}
            await at.call(
                "POST",
                chat,
                commandId=str(uuid4()),
                text="What would you like?",
                options=[{"thing": "website"}, {"title": "A visit"}],
            )
            await at.webhook(_tap("wamid.TAP", "thing:website", "Website", "wamid.OUT1"))

            async def stands() -> tuple[Any, Any]:
                now = await at.call("GET", f"/leads/{lead}/ai")
                return now["turns"]["whatsapp"], now["offers"].get("whatsapp")

            # Long after the AI would have taken the chat back: no words of its own go out.
            for after in (30, 400, 440, 500):
                await write(after)
            turn, offer = await stands()
            assert (turn["state"], turn["why"]) == ("waiting_for_person", "tapped")
            assert offer["thing"]["id"] == "website"
            assert model.asked == [] and len(FakeCloud.sent) == 1
            # They ask the price behind it: the price list stands ready, the tap still waits.
            await at.webhook(_inbound("wamid.P", "What is the price?", datetime.now(UTC)))
            await write(30)
            turn, offer = await stands()
            assert turn["why"] == "tapped" and offer["thing"]["id"] == "price_list"
            assert model.asked == [] and len(FakeCloud.sent) == 1
            # A person sent it: the next question is the AI's again.
            await at.call("POST", chat, commandId=str(uuid4()), thing="website")
            turn, _ = await stands()
            assert turn["state"] == "quiet"

    run(exercise())


def test_what_they_ask_for_goes_by_itself_once_and_only_while_it_is_ready(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with desk_with_chat(postgres_harness, tmp_path) as (at, chat):
            setup, lead = at.setup, chat.split("/")[2]
            media = await _upload(at, "Brochure", "homes.pdf")
            await at.call("PUT", "/whatsapp/things/brochure", mediaId=media)
            await at.call("PUT", "/whatsapp/things/website", link="homes.example")
            write, model = await _suggesting(at, "auto")
            after = 0.0

            async def goes() -> None:
                """The sender's next looks, with the company's files at hand."""
                nonlocal after
                for _ in range(2):
                    after += 11
                    later = datetime.now(UTC) + timedelta(seconds=after)
                    store = wa_media.MediaStore(tmp_path)
                    async with httpx.AsyncClient() as client:
                        await runner.tick(setup.sessions, client, now=later, store=store)

            async def asks(wamid: str, text: str, **answer: Any) -> list[dict[str, Any]]:
                nonlocal after
                model.answer = {"handoff": False, "reason": "ok", **answer}
                before = len(FakeCloud.sent)
                await at.webhook(_inbound(wamid, text, datetime.now(UTC)))
                after += 40
                await write(after)
                await goes()
                await goes()
                return list(FakeCloud.sent[before:])

            async def minutes_pass() -> None:
                """The sender looked ahead of the clock: what is there lies behind us now."""
                nonlocal after
                after, by = 0.0, timedelta(minutes=5)
                async with setup.sessions() as db, db.begin():
                    for table in (LeadWhatsAppMessage, LeadAiReply):
                        await db.execute(update(table).values(created_at=table.created_at - by))
                    await db.execute(
                        update(LeadWhatsAppMessage).values(
                            meta_time=LeadWhatsAppMessage.meta_time - by
                        )
                    )

            async def last() -> LeadAiReply:
                async with setup.sessions() as db:
                    row = await db.scalar(
                        select(LeadAiReply)
                        .where(
                            LeadAiReply.mode == "auto",
                            # The hello right before it is no answer of its own.
                            LeadAiReply.reason.is_distinct_from("superseded"),
                        )
                        .order_by(LeadAiReply.created_at.desc())
                        .limit(1)
                    )
                    assert row is not None
                    return row

            # A file, with who writes over its words, and never a second time.
            sent = await asks(
                "wamid.B",
                "Brochure asel tar pathva",
                reply="Ho, he ghya brochure. 2 BHK ani 3 BHK, ready to move in.",
                send="brochure",
            )
            assert [one["what"] for one in sent] == ["media"], (await last()).reason
            assert (await last()).outcome == "sent" and (await last()).reason is None
            async with setup.sessions() as db:
                message = await db.get(LeadWhatsAppMessage, (await last()).sent_message_id)
                assert message is not None and message.auto == "ai_reply"
                assert (message.media or {})["thing"] == "brochure"
                assert message.body == (
                    "Mi Fictional Homes cha AI assistant aahe.\n\n"
                    "Ho, he ghya brochure. 2 BHK ani 3 BHK, ready to move in."
                )

            await minutes_pass()
            # A link stands under the words; who writes was said already.
            sent = await asks(
                "wamid.W", "Website link pathva", reply="Ho, he ghya website.", send="website"
            )
            assert [one["body"] for one in sent] == ["Ho, he ghya website.\nhttps://homes.example"]

            await minutes_pass()
            # The price and a file in one message: the file goes with the rest of the answer,
            # without an amount, and a person is told to write the price.
            sent = await asks(
                "wamid.P",
                "Price kiti? Ani brochure pathva",
                reply="Ho, he ghya brochure. Price ek person tumhala ithech lihil.",
                send="brochure",
            )
            assert [one["what"] for one in sent] == ["media"], (await last()).reason
            assert ((await last()).outcome, (await last()).reason) == ("sent", "promise")
            now = await at.call("GET", f"/leads/{lead}/ai")
            assert now["turns"]["whatsapp"]["state"] == "waiting_for_person"

            await minutes_pass()
            # Switched off between the answer and its sending: a person has it, nothing goes.
            model.answer = {"handoff": False, "reply": "Here is it.", "send": "website"}
            await at.webhook(_inbound("wamid.G", "Send the website link", datetime.now(UTC)))
            before, after = len(FakeCloud.sent), after + 40
            await write(after)
            await at.call("PUT", "/whatsapp/things/website", on=False)
            await goes()
            row = await last()
            assert (row.outcome, row.reason, row.draft) == ("handoff", "unsure", None)
            assert all("homes.example" not in str(one) for one in FakeCloud.sent[before:])
            now = await at.call("GET", f"/leads/{lead}/ai")
            assert now["turns"]["whatsapp"]["state"] == "waiting_for_person"

            await minutes_pass()
            # A new file takes its time to reach Meta. Somebody writes in that very moment: their
            # message goes at once, and the AI's does not come in behind it.
            media = await _upload(at, "Plan", "plan.pdf")
            await at.call("PUT", "/whatsapp/things/brochure", mediaId=media)

            async def somebody_writes() -> None:
                await at.call("POST", chat, commandId=str(uuid4()), text="I am here, one moment.")

            Shop.meanwhile = somebody_writes
            sent = await asks(
                "wamid.T", "Brochure pathva", reply="Ho, he ghya brochure.", send="brochure"
            )
            assert Shop.meanwhile is None
            assert [one["body"] for one in sent] == ["I am here, one moment."]
            assert (await last()).outcome == "failed"

    run(exercise())


def test_the_quick_lane_sends_the_file_too_and_takes_it_to_meta_first(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with desk_with_chat(postgres_harness, tmp_path) as (at, _chat):
            setup = at.setup
            media = await _upload(at, "Brochure", "homes.pdf")
            await at.call("PUT", "/whatsapp/things/brochure", mediaId=media)
            _, model = await _suggesting(at, "auto")
            model.answer = {
                "handoff": False,
                "reason": "ok",
                "reply": "Ho, he ghya brochure. 2 BHK ani 3 BHK, ready to move in.",
                "send": "brochure",
            }
            await at.webhook(_inbound("wamid.Q", "Brochure pathva", datetime.now(UTC)))
            now = datetime.now(UTC) + timedelta(seconds=1)
            [*_, asked] = await runner.claim_now(setup.sessions, now=now) or []
            await cli.thinking_pass(setup.sessions, lambda _: model, now=now)
            order: list[str] = []

            async def on_its_way() -> None:
                order.append("file")
                assert FakeCloud.sent == before  # the words wait for the file

            before = list(FakeCloud.sent)
            Shop.meanwhile = on_its_way
            store = wa_media.MediaStore(tmp_path)
            async with httpx.AsyncClient() as client:
                assert await runner.settle_now(setup.sessions, client, asked, now=now, store=store)
                # The tick, or another process, comes to the same answer: nothing more goes.
                assert not await runner.settle_now(
                    setup.sessions, client, asked, now=now, store=store
                )
            assert order == ["file"]
            assert [one["what"] for one in FakeCloud.sent[len(before) :]] == ["media"]

    run(exercise())


def test_the_ai_settings_page_keeps_an_answer_added_from_the_shelf_meanwhile(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with desk_with_chat(postgres_harness, tmp_path) as (at, _):
            path = "/whatsapp/things/questions"
            await at.call("PUT", path, question="Home loan?", answer="Yes.")
            await _suggesting(at)
            opened = await at.call("GET", "/ai-replies/settings")
            page = {key: opened[key] for key in ("mode", "channels", "about", "offerings")}
            await at.call("PUT", path, question="Sunday visits?", answer="Yes, 10 to 7.")
            saved = await at.call(
                "PUT",
                "/ai-replies/settings",
                **page,
                notes="Speak simply.",
                faqs=opened["faqs"],
                faqsWere=opened["faqs"],
            )
            assert saved["notes"] == "Speak simply."
            assert [one["question"] for one in saved["faqs"]][-1] == "Sunday visits?"
            assert len(saved["faqs"]) == len(opened["faqs"]) + 1

    run(exercise())


def test_the_settings_row_never_grows_past_its_room(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with desk_with_chat(postgres_harness, tmp_path) as (at, _):
            made, refused = 11, None
            for n in range(20):
                answer = await at.client.post(
                    f"{BASE}/whatsapp/things",
                    json={
                        "commandId": str(uuid4()),
                        "kind": "text",
                        "name": f"Thing {n}",
                        "text": "मराठी " * 116,
                    },
                    headers=WRITE,
                )
                if answer.status_code == 409:
                    refused = answer.json()["detail"]
                    break
                assert answer.status_code == 200, answer.text
                made += 1
            assert refused is not None and made <= things.MOST
            now = await at.call("GET", "/whatsapp/things")
            assert len(now["things"]) == made

    run(exercise())


def test_a_file_of_a_thing_that_is_off_is_not_offered_in_a_chat(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with desk_with_chat(postgres_harness, tmp_path) as (at, _):

            async def listed() -> set[str]:
                return {one["id"] for one in await at.call("GET", "/whatsapp/media")}

            prices, loose = await _upload(at), await _upload(at, "Notes")
            assert await listed() == {prices, loose}
            await at.call("PUT", "/whatsapp/things/price_list", mediaId=prices)
            assert await listed() == {prices, loose}
            await at.call("PUT", "/whatsapp/things/price_list", on=False)
            assert await listed() == {loose}
            # Another thing that is on still sends the same file.
            await at.call("PUT", "/whatsapp/things/brochure", mediaId=prices)
            assert await listed() == {prices, loose}
            await at.call("PUT", "/whatsapp/things/brochure", on=False)
            assert await listed() == {loose}
            back = await at.call("PUT", "/whatsapp/things/price_list", on=True)
            assert _thing(back, "price_list")["file"]["filename"] == "prices.pdf"
            assert await listed() == {prices, loose}

    run(exercise())


@pytest.mark.parametrize("link", ["", "https://shop.example/book"])
def test_a_product_goes_into_a_chat_as_an_offer(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    link: str,
) -> None:
    """The words the seller saw go once, with the product's page under them when it has one; the
    lead then remembers what was offered, once for each message."""

    async def scenario() -> None:
        async with desk_with_chat(postgres_harness, tmp_path) as (at, chat):
            async with at.setup.sessions() as db, db.begin():
                viewer = Viewer(
                    person_id=at.setup.state.person_id,
                    tenant_id=at.setup.state.tenant_id,
                    role="owner",
                    name="Fictional Owner",
                )
                row = await LeadDesk(db, viewer).settings_for_edit()
                book = {
                    "id": "a" * 12,
                    "name": "Fictional Book",
                    "prices": [{"from": 1, "price": 200}, {"from": 100, "price": 150}],
                    **({"link": link} if link else {}),
                }
                row.config = {**(row.config or {}), "products": {"list": [book]}}
            send = {
                "commandId": str(uuid4()),
                "text": "Fictional Book\n100 × ₹150 = ₹15,000",
                "thing": f"prd_{'a' * 12}",
                "offer": {"productId": "a" * 12, "pieces": 100, "each": 150},
            }
            before = len(FakeCloud.sent)
            for _ in range(2):  # the same command again sends nothing more
                answer = await at.client.post(f"{BASE}{chat}", json=send, headers=WRITE)
                assert answer.status_code == 200, answer.text
            assert len(FakeCloud.sent) == before + 1
            async with at.setup.sessions() as db:
                body = await db.scalar(
                    select(LeadWhatsAppMessage.body)
                    .where(LeadWhatsAppMessage.direction == "out")
                    .order_by(LeadWhatsAppMessage.created_at.desc())
                )
            assert body == send["text"] + (f"\n{link}" if link else "")
            lead = (await at.client.get(f"{BASE}{chat.removesuffix('/whatsapp')}")).json()
            offered = [one for one in lead["events"] if one.get("sale")]
            assert [one["sale"]["did"] for one in offered] == ["offered"]
            assert offered[0]["sale"]["amount"] == 15_000

            gone = {**send, "commandId": str(uuid4()), "thing": f"prd_{'b' * 12}"}
            answer = await at.client.post(f"{BASE}{chat}", json=gone, headers=WRITE)
            assert answer.status_code == 409

    run(scenario())


async def _sells(at: Any, **more: Any) -> str:
    """One product on the company's shelf: its id among the things to send."""
    async with at.setup.sessions() as db, db.begin():
        row = await db.get(LeadDeskSettings, at.setup.state.tenant_id, with_for_update=True)
        lamp = {
            "id": "a" * 12,
            "name": "Fictional Lamp",
            "words": "Brass, by hand",
            "prices": [{"from": 1, "price": 200}, {"from": 100, "price": 150}],
            **more,
        }
        row.config = {**row.config, "products": {"list": [lamp]}}
    return f"prd_{'a' * 12}"


def test_an_offer_is_checked_before_it_is_sent_and_what_was_sent_stays(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        async with desk_with_chat(postgres_harness, tmp_path) as (at, chat):
            await at.call("PUT", "/whatsapp/things/website", link="homes.example")
            lamp = await _sells(at)
            good = {"productId": "a" * 12, "pieces": 2, "each": 200}
            before = len(FakeCloud.sent)
            kept = len((await at.call("GET", chat))["messages"])

            async def tap(command: str, offer: dict[str, Any], thing: str = lamp) -> int:
                answer = await at.client.post(
                    f"{BASE}{chat}",
                    json={
                        "commandId": command,
                        "text": "Fictional Lamp\n2 × ₹200 = ₹400",
                        "thing": thing,
                        "offer": offer,
                    },
                    headers=WRITE,
                )
                return int(answer.status_code)

            # A version taken off the shelf meanwhile, more than a sale can be, another product's
            # words: refused each time, and nothing left for the customer.
            for offer, thing, code in (
                ({**good, "versionId": "goneaway"}, lamp, 409),
                ({**good, "pieces": 1_000_000, "each": 1_000_000_000_000}, lamp, 422),
                (good, "website", 409),
            ):
                command = str(uuid4())
                assert [await tap(command, offer, thing) for _ in range(2)] == [code, code]
            assert len(FakeCloud.sent) == before
            assert len((await at.call("GET", chat))["messages"]) == kept

            # The message left, and noting what was offered fails: the chat still has it, and a
            # second tap sends no other.
            async def refuse(*_: Any, **__: Any) -> None:
                raise DeskError(409, "Changed meanwhile.")

            monkeypatch.setattr(Shelf, "offered", refuse)
            command = str(uuid4())
            assert [await tap(command, good) for _ in range(2)] == [200, 200]
            assert len(FakeCloud.sent) == before + 1
            assert len((await at.call("GET", chat))["messages"]) == kept + 1

    run(scenario())


@pytest.mark.parametrize("quote", [False, True])
@pytest.mark.parametrize("shape", ["words", "link", "picture"])
def test_the_ai_answers_with_a_product_whether_it_may_say_prices_or_not(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    shape: str,
    quote: bool,
) -> None:
    async def scenario() -> None:
        async with desk_with_chat(postgres_harness, tmp_path) as (at, _chat_path):
            await at.call("PUT", "/whatsapp/things/website", link="homes.example")
            more: dict[str, Any] = {}
            if shape == "link":
                more = {"link": "https://shop.example/lamp"}
            elif shape == "picture":
                more = {"pic": await _upload(at, "Cover", "cover.pdf")}
            write, model = await _suggesting(at, "auto")
            lamp = await _sells(at, **more)
            async with at.setup.sessions() as db, db.begin():
                row = await db.get(LeadDeskSettings, at.setup.state.tenant_id, with_for_update=True)
                row.config = {
                    **row.config,
                    rules.KEY: {**row.config[rules.KEY], "quote_prices": quote},
                }
            model.answer = {
                "handoff": False,
                "reason": "ok",
                "reply": "Yes, here is the Fictional Lamp, brass and made by hand.",
                "send": lamp,
            }
            await at.webhook(
                _inbound(
                    "wamid.LAMP", "Please send details of the Fictional Lamp", datetime.now(UTC)
                )
            )
            before = len(FakeCloud.sent)
            await write(40.0)
            store = wa_media.MediaStore(tmp_path)
            for turn in range(1, 5):
                async with httpx.AsyncClient() as client:
                    await runner.tick(
                        at.setup.sessions,
                        client,
                        now=datetime.now(UTC) + timedelta(seconds=40 + 11 * turn),
                        store=store,
                    )
            went = " ".join(str(one) for one in FakeCloud.sent[before:])
            # Its answer goes with what belongs to the product, and names no price of its own.
            assert "here is the Fictional Lamp" in went and "₹" not in went
            assert ("https://shop.example/lamp" in went) is (shape == "link")
            assert ("cover.pdf" in went) is (shape == "picture")
            # What it may say is what it was told.
            asked = " ".join(str(part) for part in model.asked[-1])
            assert ("₹150" in asked) is quote

    run(scenario())
