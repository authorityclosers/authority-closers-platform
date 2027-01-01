"""Connecting a WhatsApp number from Meta's window to the first message, on PostgreSQL.

Meta is a stand-in that answers as its pages say (26 Dec 2026), refusals too. Every company,
person and number is made up.
"""

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from urllib.parse import parse_qs, urlparse
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import func, select

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk import connected_apps
from ac_platform.lead_desk.models import Lead, LeadWhatsAppNumber
from ac_platform.lead_desk.whatsapp import cloud, dispatch, inbox, refusals, setup
from ac_platform.lead_desk.whatsapp.http import install_whatsapp_http
from ac_platform.tenancy.models import Tenant
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_lead_desk_postgresql import _admin_sells, _organisation
from tests.database.test_lead_desk_whatsapp_postgresql import (
    BASE,
    CALLER,
    NUMBER_ID,
    WABA_ID,
    WELCOME,
    WRITE,
    FakeCloud,
    _inbound,
    _signed,
    _status,
)
from tests.unit.lead_desk_whatsapp.test_whatsapp_cloud import ENV

PAGE = "/settings/apps/whatsapp/connect"
SECOND = "10002"
OWN_PIN = "271828"


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


class Meta(FakeCloud):
    """One business account at Meta. ``refuse``: the codes each call says no with, in turn."""

    refuse: dict[str, list[int]] = {}
    calls: list[str] = []
    numbers_there: list[str] = [NUMBER_ID]
    facts: dict[str, dict[str, str]] = {}
    pin: str | None = None  # the number's PIN; None: it has none yet
    registered: set[str] = set()
    money: bool = True
    moved: bool = False
    made = 0

    @classmethod
    def reset(cls) -> None:
        cls.refuse, cls.calls, cls.facts = {}, [], {}
        cls.numbers_there, cls.registered = [NUMBER_ID], set()
        cls.pin, cls.money, cls.moved, cls.made = None, True, False, 0
        FakeCloud.sent = []
        FakeCloud.templates_at_meta = []

    def asked(self, name: str) -> None:
        Meta.calls.append(name)
        waiting = Meta.refuse.get(name)
        if waiting:
            raise cloud.refusal({"code": waiting.pop(0)})

    async def exchange(self, code: str, *, redirect_uri: str | None = None) -> str:
        self.asked("exchange")
        return await super().exchange(code, redirect_uri=redirect_uri)

    async def phone_numbers(self, waba_id: str, token: str) -> list[str]:
        self.asked("phone_numbers")
        return Meta.numbers_there

    async def number(self, phone_number_id: str, token: str) -> dict[str, str]:
        self.asked(f"number:{phone_number_id}")
        if Meta.moved:
            raise cloud.refusal({"code": 100})
        last = phone_number_id[-1]
        return {
            "display_number": f"+91 80000 0000{int(last) - 1}",
            "verified_name": "Fictional Homes",
            "quality": "GREEN",
            "on_app": "",
            "live": "yes" if phone_number_id in Meta.registered else "",
            "unverified": "",
            **Meta.facts.get(phone_number_id, {}),
        }

    async def subscribe(self, waba_id: str, token: str) -> None:
        self.asked("subscribe")

    async def register(self, phone_number_id: str, token: str, pin: str) -> None:
        self.asked("register")
        assert len(pin) == 6 and pin.isdigit()
        if Meta.pin is not None and pin != Meta.pin:
            raise cloud.refusal({"code": 133005})
        Meta.pin = pin
        Meta.registered.add(phone_number_id)

    async def sync_app_data(self, phone_number_id: str, token: str, kind: str) -> None:
        self.asked(kind)

    async def create_template(self, waba_id: str, token: str, **kwargs: Any) -> dict[str, Any]:
        self.asked("create_template")
        Meta.made += 1
        made = await super().create_template(waba_id, token, **kwargs)
        FakeCloud.templates_at_meta[-1]["id"] = made["id"] = f"7770010{Meta.made}"
        return made

    async def health(self, phone_number_id: str, token: str) -> dict[str, Any]:
        self.asked("health")
        if Meta.money:
            return {"can_send_message": "AVAILABLE", "entities": []}
        problem = {
            "error_code": 141006,
            "error_description": "There is an error with the payment method.",
            "possible_solution": "Add a valid payment method.",
        }
        return {
            "can_send_message": "BLOCKED",
            "entities": [
                {"entity_type": "WABA", "can_send_message": "BLOCKED", "errors": [problem]}
            ],
        }


class Page:
    """The owner's browser on the "Connect WhatsApp" page."""

    def __init__(self, client: httpx.AsyncClient, state: Any) -> None:
        self.client, self.state = client, state

    async def back_from_meta(self, **params: str) -> str:
        start = await self.client.get(f"{BASE}/whatsapp/start")
        assert start.status_code == 303, start.text
        state = parse_qs(urlparse(start.headers["location"]).query)["state"][0]
        back = await self.client.get(
            f"{BASE}/whatsapp/callback",
            params={"state": state, **(params or {"code": "signup-code"})},
        )
        assert back.status_code == 303, back.text
        return str(back.headers["location"]).removeprefix(ORIGIN)

    async def look(self) -> dict[str, Any]:
        got = await self.client.get(f"{BASE}/whatsapp/setup")
        assert got.status_code == 200, got.text
        return cast(dict[str, Any], got.json())

    async def step(self, number_id: str, **body: str) -> dict[str, Any]:
        got = await self.client.post(
            f"{BASE}/whatsapp/numbers/{number_id}/setup", json=body, headers=WRITE
        )
        assert got.status_code == 200, got.text
        return cast(dict[str, Any], got.json())

    async def until_quiet(self, number_id: str) -> dict[str, Any]:
        for _ in range(12):
            seen = await self.step(number_id)
            if seen["nextIn"] is None or seen["nextIn"] > 0:
                return seen
        raise AssertionError("the page never came to rest")

    async def webhook(self, payload: dict[str, Any]) -> dict[str, Any]:
        body, headers = _signed(payload)
        got = await self.client.post(f"{BASE}/whatsapp/webhook", content=body, headers=headers)
        assert got.status_code == 200, got.text
        return cast(dict[str, Any], got.json())


def states(number: dict[str, Any]) -> dict[str, str]:
    return {step["key"]: step["state"] for step in number["steps"]}


def way(number: dict[str, Any], key: str) -> dict[str, Any]:
    [step] = [step for step in number["steps"] if step["key"] == key]
    return cast(dict[str, Any], step["way"])


@asynccontextmanager
async def _page(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[Page]:
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setenv("AC_WHATSAPP_DISPATCH_POLICY_ON", "1")
    monkeypatch.setenv("AC_WHATSAPP_SEND_STOP", "0")
    monkeypatch.setenv("AC_WHATSAPP_STOP_FILE", str(tmp_path / "stop"))
    monkeypatch.setattr(cloud, "Cloud", Meta)
    Meta.reset()
    at = await _setup(postgres_harness, tmp_path)
    try:
        await _organisation(at)
        await _admin_sells(at)
        settings = at.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
        install_whatsapp_http(at.app, RouteContext(settings, at.require_actor, at.sessions))
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=at.app), base_url=ORIGIN
        ) as client:
            client.cookies.set(at.settings.session_cookie_name, at.token)
            yield Page(client, at)
    finally:
        await at.engine.dispose()


def test_from_metas_window_to_the_first_message_both_ways(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with _page(postgres_harness, tmp_path, monkeypatch) as page:
            closed = await page.look()
            assert closed["open"] is False and closed["numbers"] == []
            assert len(closed["refusals"]) > 8
            assert {way["key"] for way in closed["refusals"] + closed["others"]} == set(
                refusals.SIGNUP
            )
            monkeypatch.setenv("AC_WHATSAPP_SIGNUP_OPEN", str(page.state.state.tenant_id))
            assert (await page.look())["open"] is True

            Meta.money = False
            assert await page.back_from_meta() == f"{PAGE}?connected=whatsapp"
            # Kept at once; nothing else was asked of Meta while the person waited.
            assert Meta.calls == ["exchange", "phone_numbers", f"number:{NUMBER_ID}"]
            [number] = (await page.look())["numbers"]
            assert states(number) == {
                "number": "now",
                "messages": "wait",
                "templates": "wait",
                "payment": "wait",
            }
            assert not number["ready"] and number["nextIn"] == 0 and number["hello"] is None
            number_id = number["id"]
            async with page.state.sessions() as db:
                health = await connected_apps._whatsapp(db, page.state.state.tenant_id)
            assert [b.page for b in health.blockers] == [PAGE]

            assert states(await page.step(number_id))["number"] == "done"
            second = await page.step(number_id)
            assert second["ready"] and second["hello"]["link"].startswith("https://wa.me/918000")
            assert second["hello"]["state"] == "none"
            number = await page.until_quiet(number_id)
            assert states(number)["templates"] == "done" and Meta.made == 2
            assert states(number)["payment"] == "stuck"
            assert way(number, "payment")["key"] == "payment"
            assert way(number, "payment")["do"] == "open"
            # The card was added at Meta: asked once more, it is done.
            Meta.money = True
            assert states(await page.step(number_id, again="payment"))["payment"] == "done"
            assert (await page.look())["numbers"][0]["nextIn"] is None

            # People may answer; nothing goes by itself.
            async with page.state.sessions() as db:
                row = await db.get(LeadWhatsAppNumber, UUID(number_id))
                assert row is not None
                policy = dispatch.policy(row.config)
                assert (policy["mode"], policy["paused"]) == ("MANUAL_ONLY", False)
                assert inbox.number_config(row)["first_reply"]["on"] is False
                health = await connected_apps._whatsapp(db, page.state.state.tenant_id)
                assert PAGE not in [b.page for b in health.blockers]

            # One tap: their own WhatsApp opens with the line, and it is answered once.
            line = parse_qs(urlparse(number["hello"]["link"]).query)["text"][0]
            now = datetime.now(UTC)
            for _ in range(2):  # Meta sends some notices twice
                await page.webhook(_inbound("wamid.HI", line, now))
            assert FakeCloud.sent == [{"to": CALLER, "text": connected_apps.WA_TEST_TEXT}]
            assert (await page.look())["numbers"][0]["hello"]["state"] == "sent"
            await page.webhook(_status("wamid.OUT1", "delivered", now))
            assert (await page.look())["numbers"][0]["hello"]["state"] == "delivered"
            async with page.state.sessions() as db:
                assert await db.scalar(select(func.count()).select_from(Lead)) == 0
            chats = await page.client.get(f"{BASE}/whatsapp/inbox")
            assert [chat["lastText"] for chat in chats.json()] == [connected_apps.WA_TEST_TEXT]
            # A stranger who writes is a lead at once, as ever.
            got = await page.webhook(
                _inbound("wamid.NEW", "Is the class full?", now, "919876500001")
            )
            assert got["leads"] == 1

    run(exercise())


def test_a_number_with_a_pin_of_its_own_asks_for_it_and_goes_on(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with _page(postgres_harness, tmp_path, monkeypatch) as page:
            Meta.pin = OWN_PIN
            await page.back_from_meta()
            number_id = (await page.look())["numbers"][0]["id"]
            number = await page.until_quiet(number_id)
            assert states(number)["number"] == "stuck" and not number["ready"]
            assert way(number, "number")["do"] == "pin"
            # The rest didn't wait for it; Meta is never given guesses.
            assert states(number)["messages"] == states(number)["templates"] == "done"
            assert Meta.calls.count("register") == 1
            await page.step(number_id)
            assert Meta.calls.count("register") == 1

            short = await page.client.post(
                f"{BASE}/whatsapp/numbers/{number_id}/setup", json={"pin": "12"}, headers=WRITE
            )
            assert short.status_code == 422
            wrong = await page.step(number_id, pin="111111")
            assert way(wrong, "number")["key"] == "pin_wrong"
            # Too many PINs: when the wait is over the person is asked, ours isn't tried again.
            Meta.refuse = {"register": [133008]}
            held = await page.step(number_id, pin="222222")
            assert way(held, "number")["key"] == "pin_wait"
            asked = Meta.calls.count("register")
            over = await page.step(number_id, again="number")
            assert way(over, "number")["key"] == "pin" and over["nextIn"] is None
            assert Meta.calls.count("register") == asked
            right = await page.step(number_id, pin=OWN_PIN)
            assert states(right)["number"] == "done" and right["ready"]

            # Taken off and connected again: the PIN is remembered.
            await page.client.post(f"{BASE}/whatsapp/numbers/{number_id}/disconnect", headers=WRITE)
            Meta.registered = set()
            await page.back_from_meta()
            again = (await page.look())["numbers"][0]["id"]
            assert again != number_id
            assert states(await page.step(again))["number"] == "done"

    run(exercise())


@pytest.mark.parametrize(
    ("code", "key", "waits"),
    [
        (133006, "verify", None),
        (133008, "pin_wait", 3600),
        (133015, "deleted", 300),
        (133016, "tries", 72 * 3600),
        (190, "ended", None),
        (200, "permission", None),
        (368, "blocked", None),
        (100, "gone", None),
    ],
)
def test_a_registration_meta_refuses_says_why_and_is_not_asked_again(
    postgres_harness: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    code: int,
    key: str,
    waits: int | None,
) -> None:
    async def exercise() -> None:
        async with _page(postgres_harness, tmp_path, monkeypatch) as page:
            Meta.refuse = {"register": [code]}
            await page.back_from_meta()
            number = await page.until_quiet((await page.look())["numbers"][0]["id"])
            assert states(number)["number"] == "stuck" and way(number, "number")["key"] == key
            assert Meta.calls.count("register") == 1
            if waits is None:
                assert number["nextIn"] is None
            else:
                assert waits - 60 < number["nextIn"] <= waits

    run(exercise())


def test_a_line_that_breaks_is_tried_again_then_left_to_the_person(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with _page(postgres_harness, tmp_path, monkeypatch) as page:
            quick: list[float] = []

            async def no_wait(seconds: float) -> None:
                quick.append(seconds)

            monkeypatch.setattr(setup.asyncio, "sleep", no_wait)
            # The code is used up, so what comes right after it is patient.
            Meta.refuse = {"phone_numbers": [2, 131016], "subscribe": [1, 131000, 80007]}
            assert (await page.back_from_meta()).endswith("connected=whatsapp")
            assert quick == [1.0, 2.0]
            monkeypatch.undo()
            for name, value in ENV.items():
                monkeypatch.setenv(name, value)
            monkeypatch.setattr(cloud, "Cloud", Meta)
            number_id = (await page.look())["numbers"][0]["id"]
            await page.step(number_id)
            for _ in range(2):
                number = await page.step(number_id, again="messages")
                assert states(number)["messages"] in ("now", "wait")
            number = await page.step(number_id, again="messages")
            assert way(number, "messages")["do"] == "again"
            assert states(await page.step(number_id, again="messages"))["messages"] == "done"

            # Nobody came back: the runner tries again later by itself, never in a hurry.
            Meta.refuse = {"health": [1, 1, 1, 1]}
            cfg = cloud.config()
            assert cfg is not None
            api, sessions = cast(cloud.Cloud, Meta(cfg)), page.state.sessions
            now = datetime.now(UTC)
            for after in (2, 4, 6, 10, 18, 77, 80):
                async with sessions() as db:
                    rows = list((await db.scalars(select(LeadWhatsAppNumber))).all())
                await setup.finish_left(
                    sessions, cfg, api, rows, now=now + timedelta(minutes=after)
                )
            assert Meta.calls.count("health") == 5
            assert states((await page.look())["numbers"][0])["payment"] == "done"

    run(exercise())


def test_one_bad_number_never_costs_the_others(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with _page(postgres_harness, tmp_path, monkeypatch) as page:
            now = datetime.now(UTC)
            other = uuid4()
            async with page.state.sessions() as db, db.begin():
                db.add(Tenant(id=other, slug="other-school", name="Other School"))
                await db.flush()
                db.add(
                    LeadWhatsAppNumber(
                        id=uuid4(),
                        tenant_id=other,
                        waba_id="55500009",
                        phone_number_id=NUMBER_ID,
                        display_number="+91 80000 00000",
                        token={},
                        status="active",
                        config={},
                        connected_by_person_id=page.state.state.person_id,
                        created_at=now,
                        updated_at=now,
                    )
                )
            assert (await page.back_from_meta()) == f"{PAGE}?connect_error=in_use"
            assert (await page.look())["numbers"] == []

            Meta.numbers_there = [NUMBER_ID, SECOND, "10003", "10004"]
            Meta.facts = {"10004": {"unverified": "yes"}}
            Meta.refuse = {"number:10003": [100]}
            assert (await page.back_from_meta()) == f"{PAGE}?connected=whatsapp"
            assert [n["displayNumber"] for n in (await page.look())["numbers"]] == [
                "+91 80000 00001"
            ]

    run(exercise())


def test_a_closed_page_is_finished_without_the_person(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with _page(postgres_harness, tmp_path, monkeypatch) as page:
            FakeCloud.templates_at_meta = [WELCOME]
            Meta.facts = {NUMBER_ID: {"on_app": "yes"}}
            Meta.refuse = {"history": [2593109]}  # they keep their older chats to themselves
            await page.back_from_meta()
            cfg = cloud.config()
            assert cfg is not None
            api = cast(cloud.Cloud, Meta(cfg))
            now = datetime.now(UTC)

            async def rows() -> list[LeadWhatsAppNumber]:
                async with page.state.sessions() as db:
                    return list((await db.scalars(select(LeadWhatsAppNumber))).all())

            # Not while the page may still be at it.
            sessions = page.state.sessions
            assert await setup.finish_left(sessions, cfg, api, await rows(), now=now) == 0
            later = now + timedelta(minutes=3)
            assert await setup.finish_left(sessions, cfg, api, await rows(), now=later) == 4
            [number] = (await page.look())["numbers"]
            assert number["ready"] and number["onApp"] and number["nextIn"] is None
            assert set(states(number).values()) == {"done"}
            # On the phone's app: joined, never registered; its own messages were enough.
            assert "register" not in Meta.calls and Meta.made == 0
            assert Meta.calls.count("smb_app_state_sync") == Meta.calls.count("history") == 1
            # Meta sends its contacts once, by webhook: we listen before we ask.
            assert Meta.calls.index("subscribe") < Meta.calls.index("smb_app_state_sync")
            # Asking again changes nothing at Meta.
            await page.step(number["id"], again="number")
            assert Meta.calls.count("history") == 1
            assert await setup.finish_left(sessions, cfg, api, await rows(), now=later) == 0

    run(exercise())


def test_two_pages_do_a_step_once(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with _page(postgres_harness, tmp_path, monkeypatch) as page:
            await page.back_from_meta()
            number_id = (await page.look())["numbers"][0]["id"]
            slow = Meta.register

            async def register(self: Meta, *args: Any) -> None:
                await asyncio.sleep(0.4)
                await slow(self, *args)

            monkeypatch.setattr(Meta, "register", register)
            await asyncio.gather(page.step(number_id), page.step(number_id))
            assert Meta.calls.count("register") == 1

    run(exercise())


def test_meta_takes_the_account_away_and_gives_it_back(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def news(event: str, **more: Any) -> dict[str, Any]:
        # As Meta sends it: about a partner, the entry is our business, not the account.
        partner = event.startswith("PARTNER_")
        if partner:
            more["waba_info"] = {"waba_id": WABA_ID, "owner_business_id": "30001"}
        change = {"field": "account_update", "value": {"event": event, **more}}
        return {
            "object": "whatsapp_business_account",
            "entry": [{"id": "30009" if partner else WABA_ID, "changes": [change]}],
        }

    async def exercise() -> None:
        async with _page(postgres_harness, tmp_path, monkeypatch) as page:
            await page.back_from_meta()
            await page.until_quiet((await page.look())["numbers"][0]["id"])
            cfg = cloud.config()
            assert cfg is not None
            api = cast(cloud.Cloud, Meta(cfg))
            sessions, tenant = page.state.sessions, page.state.state.tenant_id

            async def said() -> str | None:
                async with sessions() as db:
                    rows = list((await db.scalars(select(LeadWhatsAppNumber))).all())
                now = datetime.now(UTC)
                await setup.check_accounts(sessions, cfg, api, rows, now=now)
                async with sessions() as db:
                    problem = (await connected_apps._whatsapp(db, tenant)).last_error
                return problem.words if problem else None

            # Another service of the same business was removed: our number still answers.
            await page.webhook(news("PARTNER_REMOVED"))
            assert await said() is None
            Meta.moved = True
            await page.webhook(news("PARTNER_REMOVED"))
            assert "ended this connection" in str(await said())
            Meta.moved = False
            await page.webhook(news("ACCOUNT_RECONNECTED"))
            assert await said() is None
            await page.webhook(news("DISABLED_UPDATE", ban_info={"waba_ban_state": "DISABLE"}))
            assert "restricted" in str(await said())
            await page.webhook(news("DISABLED_UPDATE", ban_info={"waba_ban_state": "REINSTATE"}))
            assert await said() is None

    run(exercise())


def test_what_metas_window_refused_comes_back_with_its_reason(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with _page(postgres_harness, tmp_path, monkeypatch) as page:
            stopped = await page.back_from_meta(error="access_denied", error_reason="user_denied")
            assert stopped == f"{PAGE}?connect_error=cancelled"
            refused = await page.back_from_meta(error="access_denied", error_code="3441069")
            assert refused == f"{PAGE}?connect_error=failed&why=ordinary"

    run(exercise())


def test_the_ready_messages_are_the_ones_the_message_page_offers() -> None:
    page = Path(__file__).parents[2] / "apps/sales-xray-web/app/leads/wa-templates/starters.ts"
    offered = page.read_text(encoding="utf-8")
    for _category, body, blanks in setup.STARTERS:
        words = body
        for place, key in enumerate(("name", "business", "when")[: len(blanks)], start=1):
            words = words.replace(f"{{{{{place}}}}}", f"{{{key}}}")
        assert f'en: "{words}"' in offered
