"""Alerts on an iPhone: off until everything is there, plain words only, and Apple's answers."""

import base64
import json
import logging
from typing import Any
from uuid import UUID

import httpx
import pytest
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
from pydantic import ValidationError

from ac_platform.lead_desk import apns, chat_push, push
from ac_platform.lead_desk.contracts import DeviceCommand
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.store import LeadDesk

IPHONE = "apns:" + "0a" * 32
LEAD = "0b8e7c1e-6f7a-4c1f-9d42-1a2b3c4d5e6f"


def _pem(key: Any) -> str:
    return str(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        ).decode()
    )


KEY = ec.generate_private_key(ec.SECP256R1())
ENV = {
    "AC_APNS_ENABLED": "true",
    "AC_APNS_TEAM_ID": "FICTTEAM01",
    "AC_APNS_KEY_ID": "FICTKEY001",
    "AC_APNS_PRIVATE_KEY": _pem(KEY),
}


@pytest.fixture
def whole(monkeypatch: pytest.MonkeyPatch) -> None:
    """The table takes an iPhone and HTTP/2 can be spoken, as after the migration and h2."""
    monkeypatch.setattr(apns, "takes_iphones", lambda: True)
    monkeypatch.setattr(apns, "speaks_http2", lambda: True)
    apns._tokens.clear()


def test_iphone_alerts_are_off_until_the_table_and_http2_are_there(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(apns, "speaks_http2", lambda: True)
    apns.takes_iphones.cache_clear()
    assert apns.takes_iphones(), "the table's own rule names an iPhone since 0178"
    monkeypatch.setattr(apns, "takes_iphones", lambda: False)
    assert apns.config(ENV) is None
    monkeypatch.setattr(apns, "takes_iphones", lambda: True)
    assert apns.config(ENV) is not None
    monkeypatch.setattr(apns, "speaks_http2", lambda: False)
    assert apns.config(ENV) is None


def test_iphone_alerts_are_off_until_every_setting_is_there(whole: None) -> None:
    assert apns.config({}) is None
    for name in ENV:
        assert apns.config({**ENV, name: ""}) is None, name
    assert apns.config({**ENV, "AC_APNS_ENABLED": "1"}) is None
    assert apns.config({**ENV, "AC_APNS_PRIVATE_KEY": "not a key"}) is None
    other = _pem(rsa.generate_private_key(public_exponent=65537, key_size=2048))
    assert apns.config({**ENV, "AC_APNS_PRIVATE_KEY": other}) is None
    raw = apns.config(ENV)
    packed = base64.b64encode(ENV["AC_APNS_PRIVATE_KEY"].encode()).decode()
    assert raw is not None and raw == apns.config({**ENV, "AC_APNS_PRIVATE_KEY": packed})
    assert raw.host == apns.PRODUCTION and raw.topic == "com.authorityclosers.salesxray"
    sandbox = apns.config({**ENV, "AC_APNS_SANDBOX": "true"})
    assert sandbox is not None and sandbox.host == apns.SANDBOX
    assert "PRIVATE KEY" not in repr(raw)


def test_the_app_hears_whether_iphone_alerts_are_on() -> None:
    cfg = push.FcmConfig("p", {}, "app", "key", "1")
    assert push.client_config(cfg).iphone is False
    assert push.client_config(cfg, iphone=True).iphone is True
    assert push.client_config(None, iphone=True).iphone is False


def test_an_address_fits_its_platform() -> None:
    assert DeviceCommand(token=IPHONE, platform="ios").platform == "ios"
    assert DeviceCommand(token="f" * 30).platform == "android"
    for token, platform in (
        (IPHONE, "android"),
        ("f" * 64, "ios"),
        ("apns:" + "0A" * 32, "ios"),
        ("apns:" + "0a" * 8, "ios"),
        ("apns:" + "0a" * 32 + "-x", "android"),
    ):
        with pytest.raises(ValidationError):
            DeviceCommand(token=token, platform=platform)


async def test_an_iphone_is_not_taken_on_while_alerts_are_off(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(apns, "config", lambda: None)
    desk = object.__new__(LeadDesk)  # refused before anything is read or written
    with pytest.raises(DeskError) as refused:
        await desk.register_device(DeviceCommand(token=IPHONE, platform="ios"))
    assert refused.value.status == 409


def test_words_are_plain_and_never_name_anyone() -> None:
    kinds = "new due chat nudge report commitments owner summary revenue capture test many"
    for kind in [*kinds.split(), "brain", "something-new"]:
        data = {"type": "lead_desk", "kind": kind, "lead": LEAD, "name": "Asha", "count": "3"}
        title, body = apns.words(data)
        assert title and body and "Asha" not in title + body and LEAD not in title + body
        assert "Asha" not in json.dumps(apns.payload(data))
    many = apns.words({"type": "lead_desk", "kind": "many", "count": "4"})
    assert many[0] == "4 leads to call now"
    # None of them may be called: nothing says so.
    none = {"type": "lead_desk", "kind": "many", "count": "0", "no_calls": "1"}
    assert apns.words(none) == ("Your leads need a look", "Tap to see who.")
    late = apns.words({"type": "lead_desk", "kind": "due", "reason": "sla"})
    handed = apns.words({"type": "lead_desk", "kind": "due", "reason": "handoff"})
    assert late[0] == "A lead is still waiting" and handed[0] == "A lead is waiting for you"


@pytest.mark.parametrize(
    ("data", "opens"),
    [
        ({"kind": "new", "lead": LEAD}, f"/leads#lead={LEAD}"),
        ({"kind": "chat", "lead": LEAD, "count": "0"}, f"/leads#lead={LEAD}&chat=whatsapp"),
        ({"kind": "many", "lead": LEAD}, "/leads"),
        ({"kind": "nudge"}, "/leads?nudge=1"),
        ({"kind": "due", "lead": "x' onload"}, "/leads"),
        ({"kind": "brain", "count": "1"}, "/ask-dipak?view=brain"),
        ({"kind": "due", "open": f"/chats#chat=whatsapp:{LEAD}"}, f"/chats#chat=whatsapp:{LEAD}"),
        ({"kind": "due", "lead": LEAD, "open": "https://evil.example"}, f"/leads#lead={LEAD}"),
        ({"kind": "due", "open": "//evil.example/leads"}, "/leads"),
        ({"kind": "due", "open": "/leads/../v1/auth"}, "/leads"),
        ({"type": "company_call_report", "sx_open": "/analysis/calls/1"}, "/analysis/calls/1"),
        ({"type": "gold_review", "kind": "one"}, "/review"),
    ],
)
def test_a_tap_opens_its_own_screen(data: dict[str, str], opens: str) -> None:
    assert apns.payload(data)["open"] == opens


def test_the_number_is_the_leads_waiting_and_a_reminder_breaks_through() -> None:
    new = apns.payload({"type": "lead_desk", "kind": "new", "lead": LEAD, "count": "3"})
    assert new["aps"]["badge"] == 3 and "interruption-level" not in new["aps"]
    # A count of something else never becomes the number on the icon.
    for data in ({"kind": "report", "count": "2"}, {"kind": "due", "reason": "sla", "count": "1"}):
        assert "badge" not in apns.payload(data)["aps"]
    assert "badge" not in apns.payload({"kind": "due", "count": "0"})["aps"]
    due = apns.payload({"type": "lead_desk", "kind": "due", "lead": LEAD, "reminder": "1"})
    assert due["aps"]["interruption-level"] == "time-sensitive"


def test_the_token_is_signed_as_apple_checks_it(whole: None) -> None:
    cfg = apns.config(ENV)
    assert cfg is not None
    head, claims, signature = apns.sign(cfg, 1_800_000_000).split(".")

    def read(part: str) -> bytes:
        return base64.urlsafe_b64decode(part + "=" * (-len(part) % 4))

    assert json.loads(read(head)) == {"alg": "ES256", "kid": "FICTKEY001"}
    assert json.loads(read(claims)) == {"iss": "FICTTEAM01", "iat": 1_800_000_000}
    raw = read(signature)
    assert len(raw) == 64
    halves = int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big")
    KEY.public_key().verify(
        encode_dss_signature(*halves), f"{head}.{claims}".encode(), ec.ECDSA(hashes.SHA256())
    )
    # Apple refuses a new token more often than every 20 minutes, and one older than an hour.
    first = apns._token(cfg, 1_800_000_000)
    assert apns._token(cfg, 1_800_000_000 + 44 * 60) == first
    assert apns._token(cfg, 1_800_000_000 + 46 * 60) != first


@pytest.mark.parametrize(
    ("status", "reason", "outcome"),
    [
        (200, None, "sent"),
        (410, "Unregistered", "gone"),
        (400, "BadDeviceToken", "gone"),
        # Ours to mend: the phone stays.
        (400, "TopicDisallowed", "failed"),
        (403, "ExpiredProviderToken", "failed"),
        (429, "TooManyRequests", "failed"),
        (503, None, "failed"),
    ],
)
async def test_apples_answers(
    whole: None,
    caplog: pytest.LogCaptureFixture,
    status: int,
    reason: str | None,
    outcome: str,
) -> None:
    seen: list[httpx.Request] = []

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(status, json={"reason": reason} if reason else None)

    data = {"type": "lead_desk", "kind": "new", "lead": LEAD, "count": "1"}
    with caplog.at_level(logging.WARNING, logger=apns.__name__):
        async with httpx.AsyncClient(transport=httpx.MockTransport(answer)) as client:
            assert await apns.send(IPHONE, data, cfg=apns.config(ENV), client=client) == outcome
    assert str(seen[0].url) == "https://api.push.apple.com/3/device/" + "0a" * 32
    heads = seen[0].headers
    assert heads["apns-topic"] == apns.TOPIC and heads["apns-push-type"] == "alert"
    assert heads["authorization"].startswith("bearer ") and len(heads["apns-collapse-id"]) <= 64
    assert "0a0a0a" not in caplog.text


async def test_no_network_is_a_failure_not_a_lost_phone(whole: None) -> None:
    def broken(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("no network")

    async with httpx.AsyncClient(transport=httpx.MockTransport(broken)) as client:
        assert await apns.send(IPHONE, {}, cfg=apns.config(ENV), client=client) == "failed"


async def test_the_alerts_pass_sends_each_phone_its_own_way(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """One seller with both phones: Google's service never sees the iPhone's address."""
    to_apple: list[str] = []
    to_google: list[str] = []

    async def apple(token: str, data: Any) -> str:
        to_apple.append(token)
        return "sent"

    async def access(self: push.Fcm) -> str:
        return "access-token"

    def google(request: httpx.Request) -> httpx.Response:
        to_google.append(json.loads(request.content)["message"]["token"])
        return httpx.Response(200, json={})

    monkeypatch.setattr(apns, "send", apple)
    monkeypatch.setattr(push.Fcm, "_token", access)
    fcm = object.__new__(push.Fcm)
    fcm.cfg = push.FcmConfig("p", {}, "app", "key", "1")
    async with httpx.AsyncClient(transport=httpx.MockTransport(google)) as client:
        for token in (IPHONE, "android-phone-address"):
            assert await fcm.send(client, token, {"type": "lead_desk"}) == "sent"
    assert to_apple == [IPHONE] and to_google == ["android-phone-address"]


async def test_nothing_goes_to_apple_while_it_is_off(monkeypatch: pytest.MonkeyPatch) -> None:
    async def never() -> httpx.AsyncClient:
        raise AssertionError("asked Apple")

    monkeypatch.setattr(apns, "_client", never)
    monkeypatch.setattr(apns, "config", lambda: None)
    assert await apns.send(IPHONE, {"type": "lead_desk", "kind": "new"}) == "failed"


def test_a_chat_on_any_channel_opens_as_that_chat() -> None:
    for channel in chat_push.CHANNELS:
        alert = chat_push.ChatAlert(UUID(int=7), UUID(int=8), UUID(LEAD), [IPHONE], channel)
        told = apns.payload(alert.data())
        assert told["open"] == chat_push.url(LEAD, channel)
        assert told["aps"]["alert"]["title"] == "A lead wrote to you"
        assert "badge" not in told["aps"]
    odd = {"kind": "chat", "lead": LEAD, "channel": "&x=1"}
    assert apns.place(odd) == chat_push.url(LEAD)


@pytest.mark.parametrize(
    ("did", "title"),
    [("start", "AI is answering a lead"), ("set", "AI set a time with a lead")],
)
def test_what_the_ai_did_is_said_plainly_and_opens_the_chat(did: Any, title: str) -> None:
    alert = chat_push.ChatAlert(
        UUID(int=7), UUID(int=8), UUID(LEAD), [IPHONE], "instagram", did=did
    )
    told = apns.payload(alert.data())
    assert told["aps"]["alert"]["title"] == title
    assert told["open"] == chat_push.url(LEAD, "instagram") and "badge" not in told["aps"]
    # Once the chat needs a person, that alert takes this one's place.
    needs = chat_push.ChatAlert(UUID(int=7), UUID(int=8), UUID(LEAD), [IPHONE], "instagram")
    assert apns._same(alert.data()) == apns._same(needs.data())
