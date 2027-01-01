"""Phone alerts on the iPhone, straight through Apple's push service (APNs).

The alerts, who hears them and when are the Android ones (``push`` and its passes): only the
last step differs. An iPhone's address is kept as ``apns:`` and Apple's token in hex, so
``push.Fcm.send`` hands such an address over here.

An iPhone shows what the push itself says: the app isn't started to ask for words, as on
Android. So the words here are plain ones ("New lead", "Tap to see who."), never a lead's
name, number or message: those never pass through Apple, as they never pass through Google.
The push names the screen its tap opens (``open``), which the app checks again.

Off until all of these are there (``config`` is None while any is missing, and then no
iPhone is taken on or written to):

- ``AC_APNS_ENABLED`` is ``true``: the switch;
- ``AC_APNS_TEAM_ID``, ``AC_APNS_KEY_ID`` and ``AC_APNS_PRIVATE_KEY`` (the ``.p8`` key's
  text, or that in base64), in Infisical, never in git;
- the devices table takes an iPhone (its platform rule names ``ios``);
- HTTP/2, which Apple requires, can be spoken (the ``h2`` package is installed).

``AC_APNS_SANDBOX=true`` is for an app built from Xcode; TestFlight and the App Store use
Apple's production service. ``AC_APNS_TOPIC`` is the app's bundle id.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import hashlib
import json
import logging
import os
import re
import time
from collections.abc import Mapping
from dataclasses import dataclass, field
from functools import cache
from importlib.util import find_spec
from typing import Any, Final, Literal
from weakref import WeakKeyDictionary

import httpx
from cryptography.exceptions import UnsupportedAlgorithm
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
from sqlalchemy import CheckConstraint, Table

from ac_platform.lead_desk import outbound
from ac_platform.lead_desk.models import LeadDevice

log = logging.getLogger(__name__)

PREFIX: Final = "apns:"
ADDRESS: Final = re.compile(r"apns:[0-9a-f]{64,200}")
TOPIC: Final = "com.authorityclosers.salesxray"
PRODUCTION: Final = "https://api.push.apple.com"
SANDBOX: Final = "https://api.sandbox.push.apple.com"
# An alert that could not be delivered for an hour is old news (as on Android).
KEEP_FOR: Final = 3600
# Apple takes a token for an hour, and refuses a new one more often than every 20 minutes.
TOKEN_FOR: Final = 45 * 60
_IDS: Final = re.compile(r"[0-9a-fA-F-]{36}")
_PLACES: Final = ("/leads", "/chats", "/analysis", "/dashboard", "/review", "/ask-dipak")
_CHANNELS: Final = ("whatsapp", "messenger", "instagram")

Outcome = Literal["sent", "gone", "failed"]


@dataclass(frozen=True, slots=True)
class ApnsConfig:
    team_id: str
    key_id: str
    private_key: str = field(repr=False)
    topic: str = TOPIC
    host: str = PRODUCTION


def is_address(token: str) -> bool:
    """An iPhone's address, not an Android phone's."""
    return token.startswith(PREFIX)


def _key(raw: str) -> str | None:
    """The ``.p8`` key's text when it is a key Apple's tokens can be signed with."""
    text = raw.strip().replace("\\n", "\n")
    if text and not text.startswith("-----BEGIN"):
        try:
            text = base64.b64decode(text, validate=True).decode()
        except (binascii.Error, UnicodeDecodeError):
            return None
    try:
        key = serialization.load_pem_private_key(text.encode(), password=None)
    except (ValueError, TypeError, UnsupportedAlgorithm):
        return None
    fits = isinstance(key, ec.EllipticCurvePrivateKey) and isinstance(key.curve, ec.SECP256R1)
    return text.strip() + "\n" if fits else None


@cache
def takes_iphones() -> bool:
    """The devices table's own platform rule names ``ios`` (it needs a migration)."""
    table = LeadDevice.__table__
    assert isinstance(table, Table)
    return any(
        "'ios'" in str(rule.sqltext)
        for rule in table.constraints
        if isinstance(rule, CheckConstraint) and "platform" in str(rule.sqltext)
    )


@cache
def speaks_http2() -> bool:
    return find_spec("h2") is not None


def config(env: Mapping[str, str] | None = None) -> ApnsConfig | None:
    """Apple's settings, or None while anything is missing (alerts on iPhones stay off)."""
    env = os.environ if env is None else env

    def of(name: str) -> str:
        return (env.get(f"AC_APNS_{name}") or "").strip()

    if of("ENABLED").lower() != "true" or not takes_iphones() or not speaks_http2():
        return None
    key = _key(of("PRIVATE_KEY"))
    if key is None or not of("TEAM_ID") or not of("KEY_ID"):
        return None
    return ApnsConfig(
        team_id=of("TEAM_ID"),
        key_id=of("KEY_ID"),
        private_key=key,
        topic=of("TOPIC") or TOPIC,
        host=SANDBOX if of("SANDBOX").lower() == "true" else PRODUCTION,
    )


# ----- what the iPhone shows -----------------------------------------------------------------

_TAP: Final = "Tap to open Sales XRay."
_ONE: Final[Mapping[str, tuple[str, str]]] = {
    "new": ("New lead", "Tap to see who."),
    "due": ("A follow-up is due now", "Tap to open it."),
    "chat": ("A lead wrote to you", "Tap to read and reply."),
    "nudge": ("Back to your leads", "Your leads are waiting. Tap to see who to call next."),
    "report": ("Your call's report", "Tap to open it."),
    "commitments": ("Next steps from your call", "Tap to check them."),
    "owner": ("Your team needs a look", _TAP),
    "summary": ("Your team's day", "Tap to see how it went."),
    "revenue": ("Good news on this month's target", "Tap to see it."),
    "capture": ("Calls need a look", _TAP),
    "brain": ("Founders Brain updated", "Tap to see what is new."),
    "test": ("Alerts work on this phone", "You will hear about new leads and follow-ups here."),
}
# A chat the AI answers by itself (``chat_push``).
_AI: Final[Mapping[str, tuple[str, str]]] = {
    "start": ("AI is answering a lead", "Tap to see the chat."),
    "set": ("AI set a time with a lead", "Tap to see when."),
}
# Somebody paid, or a sale (``paid_push``): it goes as a nudge, which older Android apps know.
_PAID: Final[Mapping[str, tuple[str, str]]] = {
    "paid": ("You have a payment", "Tap to see who paid."),
    "won": ("You have a new sale", "Tap to see it."),
}
_PAID_MANY: Final[Mapping[str, tuple[str, str]]] = {
    "paid": ("You have new payments", "Tap to see them."),
    "won": ("You have new sales", "Tap to see them."),
}
_REASONS: Final[Mapping[str, tuple[str, str]]] = {
    "handoff": ("A lead is waiting for you", "Tap to read and reply."),
    "sla": ("A lead is still waiting", "Nobody has answered yet. Tap to open the lead."),
}


def _number(value: str | None) -> int:
    return int(value) if value and value.isascii() and value.isdigit() and len(value) < 7 else 0


def words(data: Mapping[str, str]) -> tuple[str, str]:
    """An alert's title and line: plain, and never about who it is."""
    kind = data.get("kind") or ""
    if data.get("type") == "gold_review":
        return "A call to review", "Tap to open your reviews."
    if data.get("type") == "company_call_report":
        return "Your call is analysed", "Open the report and coaching in Sales XRay."
    if data.get("what") in _PAID:
        many = _number(data.get("lines")) > 1
        return _PAID_MANY[data["what"]] if many else _PAID[data["what"]]
    if data.get("reason") in _REASONS:
        return _REASONS[data["reason"]]
    if kind == "chat" and data.get("ai") in _AI:
        return _AI[data["ai"]]
    if kind == "many":
        if data.get("no_calls") == "1":
            return "Your leads need a look", "Tap to see who."
        count = _number(data.get("count"))
        return (f"{count} leads to call now" if count > 1 else "Leads to call now"), (
            "Tap to see who."
        )
    return _ONE.get(kind, ("Sales XRay", "Something new is waiting for you."))


def place(data: Mapping[str, str]) -> str:
    """The screen a tap opens: the push's own, else its lead, else Leads."""
    given = data.get("open") or data.get("sx_open") or ""
    path = given.partition("#")[0].partition("?")[0]
    if any(path == home or path.startswith(f"{home}/") for home in _PLACES) and (
        ".." not in given and "\\" not in given and len(given) <= 512
    ):
        return given
    if data.get("type") == "gold_review":
        return "/review"
    if data.get("kind") == "nudge":
        return "/leads?nudge=1"
    if data.get("kind") == "brain":
        return "/ask-dipak?view=brain"
    lead = data.get("lead") or ""
    if data.get("kind") != "many" and _IDS.fullmatch(lead):
        if data.get("kind") != "chat":
            return f"/leads#lead={lead}"
        # A customer's message opens that chat (``chat_push.url``).
        channel = data.get("channel")
        return f"/leads#lead={lead}&chat={channel if channel in _CHANNELS else 'whatsapp'}"
    return "/leads"


def payload(data: Mapping[str, str]) -> dict[str, Any]:
    """What goes to Apple: plain words, the screen, and the leads waiting as the icon's number."""
    title, body = words(data)
    aps: dict[str, Any] = {"alert": {"title": title, "body": body}, "sound": "default"}
    if data.get("reminder") == "1":
        # A reminder breaks through a Focus and stays on the lock screen (22 Nov 2026).
        aps["interruption-level"] = "time-sensitive"
    waiting = _number(data.get("count"))
    # Only these count the person's waiting leads; the page puts the true number when it opens.
    if waiting and data.get("kind") in {"new", "due", "many", "nudge"} and "reason" not in data:
        aps["badge"] = waiting
    if data.get("lead"):
        # Alerts about one lead stand together.
        aps["thread-id"] = data["lead"]
    return {"aps": aps, "open": place(data)}


def _same(data: Mapping[str, str]) -> str:
    """The same alert sent again takes the older one's place on the lock screen."""
    parts = [data.get(name) or "" for name in ("type", "kind", "reason", "tenant", "lead", "open")]
    parts += [data.get(name) or "" for name in ("sx_open", "assignment", "channel")]
    if data.get("line"):
        # Two payments of one lead are two alerts.
        parts.append(data["line"])
    return hashlib.sha256("|".join(parts).encode()).hexdigest()[:40]


# ----- sending -------------------------------------------------------------------------------


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def sign(cfg: ApnsConfig, issued_at: int) -> str:
    """Apple's provider token: ES256 over the key's id, the team and the time."""
    key = serialization.load_pem_private_key(cfg.private_key.encode(), password=None)
    assert isinstance(key, ec.EllipticCurvePrivateKey)
    head = _b64(json.dumps({"alg": "ES256", "kid": cfg.key_id}).encode())
    claims = _b64(json.dumps({"iss": cfg.team_id, "iat": issued_at}).encode())
    r, s = decode_dss_signature(key.sign(f"{head}.{claims}".encode(), ec.ECDSA(hashes.SHA256())))
    return f"{head}.{claims}.{_b64(r.to_bytes(32, 'big') + s.to_bytes(32, 'big'))}"


_tokens: dict[ApnsConfig, tuple[int, str]] = {}
_open: WeakKeyDictionary[asyncio.AbstractEventLoop, httpx.AsyncClient] = WeakKeyDictionary()


def _token(cfg: ApnsConfig, now: int) -> str:
    kept = _tokens.get(cfg)
    if kept is None or not 0 <= now - kept[0] < TOKEN_FOR:
        kept = (now, sign(cfg, now))
        _tokens.clear()
        _tokens[cfg] = kept
    return kept[1]


async def _client() -> httpx.AsyncClient:
    """One kept-open HTTP/2 connection per event loop, as Apple asks."""
    certificates = await outbound.trusted()
    loop = asyncio.get_running_loop()
    client = _open.get(loop)
    if client is None or client.is_closed:
        client = httpx.AsyncClient(http2=True, verify=certificates)
        _open[loop] = client
    return client


async def send(
    token: str,
    data: Mapping[str, str],
    *,
    cfg: ApnsConfig | None = None,
    client: httpx.AsyncClient | None = None,
) -> Outcome:
    """One alert to one iPhone. ``gone``: Apple no longer knows this address."""
    cfg = cfg or config()
    if cfg is None or not ADDRESS.fullmatch(token):
        return "failed"
    now = int(time.time())
    try:
        answer = await (client or await _client()).post(
            f"{cfg.host}/3/device/{token.removeprefix(PREFIX)}",
            json=payload(data),
            headers={
                "authorization": f"bearer {_token(cfg, now)}",
                "apns-topic": cfg.topic,
                "apns-push-type": "alert",
                "apns-priority": "10",
                "apns-expiration": str(now + KEEP_FOR),
                "apns-collapse-id": _same(data),
            },
            timeout=15,
        )
    except (httpx.HTTPError, OSError):
        return "failed"
    if answer.status_code == 200:
        return "sent"
    try:
        said = answer.json()
    except ValueError:
        said = {}
    reason = said.get("reason") if isinstance(said, dict) else None
    if answer.status_code == 410 or reason == "BadDeviceToken":
        return "gone"
    if reason == "ExpiredProviderToken":
        _tokens.clear()
    # Apple's reason is a fixed word ("TopicDisallowed"); the address is never logged.
    log.warning("apns send refused: %s %s", answer.status_code, reason)
    return "failed"


__all__ = ["ApnsConfig", "config", "is_address", "payload", "place", "send", "words"]
