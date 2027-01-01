"""WhatsApp Cloud API for the Sales XRay CRM: AC's Meta app, and each customer's own number.

An organisation connects its own WhatsApp Business number with Meta's Embedded Signup
(the "Sales XRay Messaging" app, see docs/product/lead-desk/whatsapp-app.md). The page
gets a one-time code and the number's ids; the server swaps the code for a business
integration token, subscribes AC's app to the account's webhook and registers the
number for the Cloud API. The token is sealed to the number. The customer's own
WhatsApp account is billed by Meta; Sales XRay never pays for or shows a price.

Messages follow Meta's rules: free text only inside the 24-hour customer service
window (from the person's last message); outside it, an approved template only, and
only to someone who opted in.

Nothing runs until AC's WhatsApp app settings exist; ``config()`` is None until then.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, Final

import httpx

from ac_platform.lead_desk import outbound
from ac_platform.lead_desk.connectors import meta

log = logging.getLogger(__name__)

GRAPH: Final[str] = "https://graph.facebook.com"
WINDOW: Final[timedelta] = timedelta(hours=24)
TEXT_LIMIT: Final[int] = 4096
WA_ID: Final[re.Pattern[str]] = re.compile(r"^[0-9]{6,20}$")
USER_ID: Final[re.Pattern[str]] = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,149}$")
META_ID: Final[re.Pattern[str]] = re.compile(r"^[0-9]{5,32}$")
TEMPLATE_NAME: Final[re.Pattern[str]] = re.compile(r"^[a-z0-9_]{1,512}$")
LANGUAGE: Final[re.Pattern[str]] = re.compile(r"^[a-z]{2,3}(_[A-Z]{2})?$")
KINDS: Final[frozenset[str]] = frozenset(
    {
        "text",
        "image",
        "audio",
        "video",
        "document",
        "sticker",
        "location",
        "contacts",
        "interactive",
        "button",
        "reaction",
    }
)
STATUSES: Final[tuple[str, ...]] = ("sent", "delivered", "read", "played", "failed")
# What comes in and isn't words, a file or a place, by the mark it carries in ``media``:
# ``counts.py`` says which of them are a message of theirs and which count for nothing.
ASIDE: Final[str] = "aside"
FORM, ORDER, EDITED, NEW_NUMBER = "form", "order", "edit", "number"
# Something Meta doesn't pass on and doesn't name: mostly an edit or a delete.
UNSHOWN: Final[str] = "unshown"
# Meta's codes for a file it can't take, whoever it goes to.
REFUSED_FILES: Final[frozenset[int]] = frozenset({131051, 131053})
TYPE: Final[str] = "type"  # Meta's own name of a kind this app doesn't show


# Nobody knows whether these messages left: the month's limit keeps counting them (budget.py).
NO_ANSWER: Final = "WhatsApp didn't answer. Try again in a minute."
NOT_TAKEN: Final = "WhatsApp didn't take the message. Try again."
# Meta was never asked: nothing left, nothing is counted.
NOT_REACHED: Final = "WhatsApp couldn't be reached. Try again in a minute."
_NEVER_ASKED: Final = (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout)


class WhatsAppError(ValueError):
    """Something about WhatsApp failed; the message is safe to show a person. ``unsure``: the
    request had left when the line broke, so Meta may have done what it asked."""

    def __init__(
        self,
        message: str,
        code: int | None = None,
        *,
        subcode: int | None = None,
        said: str | None = None,
        unsure: bool = False,
    ) -> None:
        super().__init__(message)
        self.code = code
        # Meta's finer code, and its own explanation for a person, when it gave one.
        self.subcode = subcode
        self.said = said
        self.unsure = unsure


@dataclass(frozen=True, slots=True)
class WhatsAppConfig:
    app_id: str
    app_secret: str
    config_id: str
    verify_token: str
    token_key: bytes
    graph_version: str

    @property
    def graph(self) -> str:
        return f"{GRAPH}/{self.graph_version}"


def config(env: Mapping[str, str] | None = None) -> WhatsAppConfig | None:
    """AC's WhatsApp app settings, or None while any is missing (the channel stays off)."""
    env = os.environ if env is None else env
    names = (
        "AC_WHATSAPP_APP_ID",
        "AC_WHATSAPP_APP_SECRET",
        "AC_WHATSAPP_CONFIG_ID",
        "AC_WHATSAPP_WEBHOOK_VERIFY_TOKEN",
    )
    values = {name: (env.get(name) or "").strip() for name in names}
    if not all(values.values()):
        return None
    # The same sealing key as the Meta leads connector (AC_LEAD_DESK_TOKEN_KEY).
    key = meta.token_key(env.get("AC_LEAD_DESK_TOKEN_KEY") or "")
    if key is None:
        return None
    version = (
        env.get("AC_WHATSAPP_GRAPH_VERSION") or env.get("AC_META_GRAPH_VERSION") or "v23.0"
    ).strip()
    return WhatsAppConfig(
        app_id=values["AC_WHATSAPP_APP_ID"],
        app_secret=values["AC_WHATSAPP_APP_SECRET"],
        config_id=values["AC_WHATSAPP_CONFIG_ID"],
        verify_token=values["AC_WHATSAPP_WEBHOOK_VERIFY_TOKEN"],
        token_key=key,
        graph_version=version,
    )


def seal(cfg: WhatsAppConfig, value: str, *, phone_number_id: str, what: str) -> dict[str, str]:
    """Sealed to one number and one use: a token can't be moved to another number."""
    return meta.seal(cfg.token_key, value, page_id=f"whatsapp:{what}:{phone_number_id}")


def unseal(cfg: WhatsAppConfig, box: Mapping[str, Any], *, phone_number_id: str, what: str) -> str:
    try:
        return meta.unseal(cfg.token_key, box, page_id=f"whatsapp:{what}:{phone_number_id}")
    except meta.MetaError:
        raise WhatsAppError("Connect this WhatsApp number again.") from None


def dialog_url(
    cfg: WhatsAppConfig, *, redirect_uri: str, state: str, business_app: bool = False
) -> str:
    """Meta's Embedded Signup as a page the browser goes to (no SDK on our pages).
    ``business_app`` offers the number already on the WhatsApp Business app: it joins the
    Cloud API and stays on the phone ("coexistence"), with no new registration."""
    import json as _json
    from urllib.parse import urlencode

    extras: dict[str, Any] = {"setup": {}}
    if business_app:
        extras |= {"featureType": "whatsapp_business_app_onboarding", "sessionInfoVersion": "3"}
    query = urlencode(
        {
            "client_id": cfg.app_id,
            "redirect_uri": redirect_uri,
            "state": state,
            "config_id": cfg.config_id,
            "response_type": "code",
            "override_default_response_type": "true",
            "extras": _json.dumps(extras, separators=(",", ":")),
        }
    )
    return f"https://www.facebook.com/{cfg.graph_version}/dialog/oauth?{query}"


def own_pin(cfg: WhatsAppConfig, phone_number_id: str) -> str:
    """The two-step verification PIN Sales XRay sets when it registers a number. Always the
    same one for a number: WhatsApp asks for it when the number is registered again."""
    made = hmac.new(cfg.token_key, f"whatsapp:pin:{phone_number_id}".encode(), hashlib.sha256)
    return f"{int.from_bytes(made.digest()[:8], 'big') % 1_000_000:06d}"


# ----- numbers and the 24-hour window ------------------------------------------------


def wa_id(phone: str | None) -> str | None:
    """A lead's E.164 phone as WhatsApp's id: the digits with the country code."""
    digits = re.sub(r"[^0-9]", "", phone or "")
    return digits if WA_ID.fullmatch(digits) else None


def e164(wa: str) -> str:
    return f"+{wa}"


def stand_in(user_id: str) -> str:
    """Somebody whose number WhatsApp keeps back (people with a username): always the same
    digits for the same person. No phone number begins with 0, so it is never one, and
    nothing is ever sent to it (``hidden``)."""
    return f"0{int(hashlib.sha256(user_id.encode()).hexdigest(), 16) % 10**19:019d}"


def hidden(wa: str | None) -> bool:
    """Whether this stands for a person whose number we don't have."""
    return bool(wa) and str(wa).startswith("0")


def window_open(last_inbound: datetime | None, now: datetime) -> bool:
    """Free text is allowed for 24 hours after the person's last message."""
    return last_inbound is not None and now - last_inbound < WINDOW


def window_closes(last_inbound: datetime | None) -> datetime | None:
    return last_inbound + WINDOW if last_inbound is not None else None


def template_text(components: list[Any]) -> str:
    """A template's body text, with its {{1}} placeholders, for showing it."""
    for component in components:
        if isinstance(component, Mapping) and str(component.get("type")).upper() == "BODY":
            return str(component.get("text") or "")
    return ""


MEDIA_HEADERS: Final[dict[str, str]] = {
    "DOCUMENT": "document",
    "IMAGE": "image",
    "VIDEO": "video",
}


def media_header(components: list[Any]) -> str | None:
    """The kind of file a template's header carries ("document", "image", "video"), or None
    for a template with no header or a text one."""
    for component in components:
        if isinstance(component, Mapping) and str(component.get("type")).upper() == "HEADER":
            return MEDIA_HEADERS.get(str(component.get("format") or "").upper())
    return None


def header_component(components: Sequence[Any] | None) -> Mapping[str, Any] | None:
    """A template's title made of words (a header with a file has none), if it has one."""
    for component in components or []:
        if (
            isinstance(component, Mapping)
            and str(component.get("type")).upper() == "HEADER"
            and str(component.get("format") or "").upper() == "TEXT"
        ):
            return component
    return None


BLANK: Final[re.Pattern[str]] = re.compile(r"\{\{\s*([A-Za-z0-9_]{1,60})\s*\}\}")


def blanks(text: str) -> list[str]:
    """The parts a text asks for, in the order their values come: 1, 2, 3, or, for a template
    made with names in WhatsApp Manager, each name as it first stands there."""
    found = list(dict.fromkeys(BLANK.findall(text)))
    if all(token.isdigit() for token in found):
        return [str(n + 1) for n in range(max((int(token) for token in found), default=0))]
    return found


def placeholders(text: str) -> int:
    """How many values a template's body asks for."""
    return len(blanks(text))


def template_parts(components: list[Any]) -> int:
    """How many values one send of a template needs: its body's, then its title's."""
    title = header_component(components)
    return placeholders(template_text(components)) + (
        placeholders(str(title.get("text") or "")) if title is not None else 0
    )


def fill(text: str, values: list[str]) -> str:
    """The body as the person will read it."""
    order = {token: index for index, token in enumerate(blanks(text))}

    def value(match: re.Match[str]) -> str:
        at = order.get(match.group(1), len(values))
        return values[at] if at < len(values) else match.group(0)

    return BLANK.sub(value, text)


def template_words(components: list[Any], values: list[str]) -> str:
    """A template as one plain message, in the order it is read: its title, its body, its last
    line, then what its buttons open or offer. Text has no buttons, so a link and a number
    stand behind their words, and the answers to tap stand in a line of their own, to be
    typed. A title whose own value is missing is left out."""
    body = template_text(components)
    lines = [fill(body, values)]
    title = header_component(components)
    if title is not None:
        words, own = str(title.get("text") or ""), values[placeholders(body) :]
        if len(own) >= placeholders(words):
            lines.insert(0, fill(words, own))
    answers: list[str] = []
    for component in components:
        if not isinstance(component, Mapping):
            continue
        if str(component.get("type")).upper() == "FOOTER":
            lines.append(str(component.get("text") or ""))
        if str(component.get("type")).upper() != "BUTTONS":
            continue
        for button in component.get("buttons") or []:
            if not isinstance(button, Mapping):
                continue
            words = str(button.get("text") or "").strip()
            opens = str(button.get("url") or button.get("phone_number") or "").strip()
            if opens:
                lines.append(f"{words}: {opens}" if words else opens)
            elif words:
                answers.append(words)
    if answers:
        lines.append(" / ".join(answers))
    return "\n\n".join(line for line in lines if line)


def template_send(components: list[Any], values: list[str]) -> dict[str, Any]:
    """``send_template``'s values for this template, and what only some need besides: the
    names of named parts, and the title's own value."""
    tokens = blanks(template_text(components))
    out: dict[str, Any] = {"values": values[: len(tokens)]}
    if tokens and not tokens[0].isdigit():
        out["names"] = tokens
    title = header_component(components)
    asked = blanks(str(title.get("text") or "")) if title is not None else []
    if asked and len(values) > len(tokens):
        out["title"] = {
            "text": values[len(tokens)],
            **({} if asked[0].isdigit() else {"parameter_name": asked[0]}),
        }
    return out


# ----- webhook -------------------------------------------------------------------------


def signature_ok(app_secret: str, body: bytes, header: str | None) -> bool:
    if not header or not header.startswith("sha256="):
        return False
    expected = hmac.new(app_secret.encode(), body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, header.removeprefix("sha256="))


@dataclass(frozen=True, slots=True)
class Inbound:
    phone_number_id: str
    wa_id: str
    wamid: str
    kind: str
    body: str | None
    media: dict[str, Any] | None
    at: datetime
    profile_name: str | None
    # Meta's own id for this person, the same with and without their number.
    user_id: str | None = None


@dataclass(frozen=True, slots=True)
class Change:
    """A message already here was edited or deleted by whoever wrote it."""

    phone_number_id: str
    wamid: str  # the message that changed
    direction: str
    deleted: bool
    body: str | None
    at: datetime
    # Who wrote it, for one whose message isn't here (yet): Meta keeps no order.
    who: Inbound


@dataclass(frozen=True, slots=True)
class Status:
    phone_number_id: str
    wamid: str
    status: str
    at: datetime
    error_code: str | None = None
    error_title: str | None = None


@dataclass(frozen=True, slots=True)
class TemplateUpdate:
    waba_id: str
    meta_id: str
    name: str | None
    language: str | None
    # Only what this notice is about; the rest is None.
    status: str | None = None
    reason: str | None = None
    note: str | None = None  # Meta's own explanation of a refusal
    category: str | None = None
    quality: str | None = None


@dataclass(frozen=True, slots=True)
class Preference:
    """Someone stopped (or allowed again) this business's offers inside WhatsApp."""

    phone_number_id: str
    wa_id: str
    stop: bool
    at: datetime
    user_id: str | None = None


# The account's own news (``account_update``). Taken away from us, or given back: Meta is
# asked before anything is said (``setup.check_accounts``), for another service of the same
# business can be meant.
MOVED: Final[frozenset[str]] = frozenset(
    {
        "PARTNER_REMOVED",
        "PARTNER_APP_UNINSTALLED",
        "ACCOUNT_OFFBOARDED",
        "ACCOUNT_DELETED",
        "PARTNER_ADDED",
        "PARTNER_APP_INSTALLED",
        "ACCOUNT_RECONNECTED",
    }
)


@dataclass(frozen=True, slots=True)
class AccountNews:
    """``state``: "moved" (see ``MOVED``), "restricted" or "free" again."""

    waba_id: str
    event: str
    state: str
    until: datetime | None = None


@dataclass(slots=True)
class Delivery:
    inbound: list[Inbound] = field(default_factory=list)
    # Sent by the business from the WhatsApp Business app on the same number; ``wa_id`` is
    # the person it went to.
    echoes: list[Inbound] = field(default_factory=list)
    changes: list[Change] = field(default_factory=list)
    statuses: list[Status] = field(default_factory=list)
    templates: list[TemplateUpdate] = field(default_factory=list)
    quality: list[tuple[str, str]] = field(default_factory=list)  # (display number, rating)
    preferences: list[Preference] = field(default_factory=list)
    accounts: list[AccountNews] = field(default_factory=list)


def _account(waba_id: str, value: Mapping[str, Any]) -> AccountNews | None:
    """``waba_id``: the entry's own id. For ``PARTNER_*`` that is our business, and the account
    stands in ``waba_info``."""
    event = str(value.get("event") or "")
    about = value.get("waba_info")
    if isinstance(about, Mapping) and about.get("waba_id"):
        waba_id = str(about["waba_id"])
    if not META_ID.fullmatch(waba_id):
        return None
    if event in MOVED:
        return AccountNews(waba_id, event, "moved")
    if event == "DISABLED_UPDATE":
        ban = value.get("ban_info")
        state = str(ban.get("waba_ban_state") or "") if isinstance(ban, Mapping) else ""
        if state == "REINSTATE":
            return AccountNews(waba_id, event, "free")
        return AccountNews(waba_id, event, "restricted") if state == "DISABLE" else None
    if event == "ACCOUNT_RESTRICTION":
        for part in value.get("restriction_info") or []:
            if isinstance(part, Mapping) and "MESSAGING" in str(part.get("restriction_type")):
                ends = part.get("expiration")
                return AccountNews(
                    waba_id, event, "restricted", _time(ends) if ends is not None else None
                )
    return None


def _time(value: Any) -> datetime:
    try:
        return datetime.fromtimestamp(int(value), UTC)
    except (TypeError, ValueError, OverflowError):
        return datetime.now(UTC)


CHOICE: Final[str] = "choice"  # the id of the button or the row they tapped
STOPPED: Final[str] = "stopped"  # that id says stop, whatever words the button shows


def _form(reply: Mapping[str, Any]) -> tuple[str | None, dict[str, Any]]:
    """The answers of a WhatsApp form, a line for each."""
    try:
        found = json.loads(str(reply.get("response_json") or "{}"))
    except ValueError:
        found = {}
    lines: list[str] = []
    for key, value in list(found.items())[:30] if isinstance(found, Mapping) else []:
        if key == "flow_token" or value in (None, "", [], {}):
            continue
        if isinstance(value, list) and not any(isinstance(one, Mapping | list) for one in value):
            value = ", ".join(str(one) for one in value)
        elif isinstance(value, Mapping | list):
            continue
        name = " ".join(re.sub(r"[_\W]+", " ", str(key)).split())
        lines.append(f"{name[:1].upper()}{name[1:]}: {str(value)[:300]}")
    words = "\n".join(lines) or str(reply.get("body") or "")
    return words[:TEXT_LIMIT] or None, {ASIDE: FORM}


def _price(amount: str, currency: str) -> str:
    return f"₹{amount}" if currency.upper() == "INR" else f"{amount} {currency}".rstrip()


def _order(order: Any) -> tuple[str | None, dict[str, Any]]:
    """What they ordered from the catalogue, a line for each thing, and their words."""
    order = order if isinstance(order, Mapping) else {}
    items = order.get("product_items")
    lines = [
        f"{str(item.get('quantity') or 1)[:6]} × {str(item.get('product_retailer_id') or '')[:80]}"
        + (
            f", {_price(str(item['item_price'])[:12], str(item.get('currency') or '')[:3])}"
            if item.get("item_price")
            else ""
        )
        for item in (items[:30] if isinstance(items, list) else [])
        if isinstance(item, Mapping)
    ]
    said = str(order.get("text") or "").strip()
    words = "\n".join([*lines, *([said] if said else [])])
    return words[:TEXT_LIMIT] or None, {ASIDE: ORDER}


def _named(message: Mapping[str, Any], raw_kind: str) -> str:
    """The name Meta gives what it doesn't pass on, or "unknown"."""
    part = message.get("unsupported")
    named = part.get("type") if isinstance(part, Mapping) else None
    name = str(named or raw_kind)
    return name if re.fullmatch(r"[a-z][a-z_]{0,39}", name) else "unknown"


def took_back(name: Any) -> bool:
    """Meta's name says that they deleted a message."""
    return re.search(r"revoke|delet", str(name or "")) is not None


def _fields(message: Mapping[str, Any]) -> str:
    """The names of an event's fields, one level deep: never what stands in them."""
    names: set[str] = set()
    for key, value in message.items():
        inner = [f"{key}.{one}" for one in value] if isinstance(value, Mapping) else []
        names.update(inner or [str(key)])
    return ", ".join(sorted(n for n in names if re.fullmatch(r"[a-z_]{1,40}(\.[a-z_]{1,40})?", n)))


def _unshown(message: Mapping[str, Any], raw_kind: str) -> tuple[None, dict[str, Any]]:
    """What this app can't show: the name Meta gives it, when it gives one. A poll is a
    message of theirs; what has no name, or is a change of another message, is none."""
    name = _named(message, raw_kind)
    if name in ("unsupported", "unknown") or re.search(r"edit|revoke|delet|protocol|welcome", name):
        return None, {ASIDE: UNSHOWN, TYPE: name}
    return None, {TYPE: name}


def _aside(message: Mapping[str, Any], raw_kind: str) -> tuple[str | None, dict[str, Any]] | None:
    """An order, or a person's new number: kept as such (the table has no kind for them)."""
    if raw_kind == "order":
        return _order(message.get("order"))
    if raw_kind != "system":
        return None if raw_kind in KINDS - {"unsupported"} else _unshown(message, raw_kind)
    system = message.get("system")
    system = system if isinstance(system, Mapping) else {}
    new = str(system.get("wa_id") or system.get("new_wa_id") or "")
    words = (
        f"They have a new WhatsApp number: {e164(new)}"
        if WA_ID.fullmatch(new)
        else str(system.get("body") or "")[:300] or None
    )
    return words, {ASIDE: NEW_NUMBER}


def _change(
    number: str, message: Mapping[str, Any], raw_kind: str, direction: str, as_new: Inbound
) -> Change | None:
    """An edit or a delete, by the message it is about."""
    part = message.get(raw_kind)
    part = part if isinstance(part, Mapping) else {}
    target = str(part.get("original_message_id") or "")[:200]
    if not target and raw_kind == "revoke":
        # Never ``context``: that is the message the deleted one answered.
        inside = message.get("unsupported")
        inside = inside if isinstance(inside, Mapping) else {}
        target = str(inside.get("original_message_id") or "")[:200]
    if not target:
        return None
    if raw_kind == "revoke":
        return Change(number, target, direction, True, None, as_new.at, as_new)
    inner = part.get("message")
    inner = inner if isinstance(inner, Mapping) else {}
    words, _ = _body(inner, str(inner.get("type") or ""))
    return Change(number, target, direction, False, words, as_new.at, as_new)


def _user_id(value: Any) -> str | None:
    """Meta's own id for a person ("IN.1a2b…")."""
    found = str(value or "")
    return found if USER_ID.fullmatch(found) else None


def _filed(
    number: str, message: Mapping[str, Any], *, who: str, user_id: str | None, name: str | None
) -> Inbound | None:
    wamid = str(message.get("id") or "")[:200]
    if not wamid:
        return None
    raw_kind = str(message.get("type") or "")
    kind = raw_kind if raw_kind in KINDS else "unsupported"
    body, media = _aside(message, raw_kind) or _body(message, kind)
    return Inbound(
        number,
        who,
        wamid,
        kind,
        body,
        _with_context(message, media),
        _time(message.get("timestamp")),
        name,
        user_id,
    )


def _body(message: Mapping[str, Any], kind: str) -> tuple[str | None, dict[str, Any] | None]:
    """The words of a message, and what a media message carries (ids only, no download)."""
    found = message.get(kind)
    part: Mapping[str, Any] = found if isinstance(found, Mapping) else {}
    if kind == "text":
        return str(part.get("body") or "")[:TEXT_LIMIT] or None, None
    if kind == "button":
        choice = str(part.get("payload") or "")[:256]
        words = str(part.get("text") or "")[:TEXT_LIMIT] or None
        return words, {CHOICE: choice} if choice else None
    if kind == "interactive":
        if isinstance(part.get("nfm_reply"), Mapping):
            return _form(part["nfm_reply"])
        reply = part.get("button_reply") or part.get("list_reply") or {}
        reply = reply if isinstance(reply, Mapping) else {}
        title = str(reply.get("title") or "")[:TEXT_LIMIT] or None
        kept = {
            key: str(reply[name])[:300]
            for key, name in ((CHOICE, "id"), ("line", "description"))
            if reply.get(name)
        }
        return title, kept or None
    if kind == "reaction":
        # An empty emoji takes the reaction back; either way it belongs to one message.
        target = str(part.get("message_id") or "")[:200]
        return str(part.get("emoji") or "")[:16] or None, {"target": target} if target else None
    if kind in {"image", "audio", "video", "document", "sticker"}:
        media = {
            key: str(part[key])[:300] for key in ("id", "mime_type", "filename") if part.get(key)
        }
        caption = str(part.get("caption") or "")[:TEXT_LIMIT] or None
        return caption, media or None
    if kind == "location":
        name = part.get("name") or part.get("address")
        return (str(name)[:300] if name else None), _place(part)
    if kind == "contacts":
        cards = _cards(found)
        return (cards[0]["name"] if cards else None), {"contacts": cards} if cards else None
    return None, None


TEMPLATE_NOTICES: Final[tuple[str, ...]] = (
    "message_template_status_update",
    "template_category_update",
    "message_template_quality_update",
)


def _template_update(waba_id: str, name: str, value: Mapping[str, Any]) -> TemplateUpdate | None:
    """One notice about a template: its review, its kind or its quality."""
    meta_id = str(value.get("message_template_id") or "")
    if not META_ID.fullmatch(meta_id):
        return None
    status = reason = note = category = quality = None
    if name == "message_template_status_update":
        status = str(value.get("event") or "").upper()[:24] or None
        reason = str(value.get("reason") or "")[:200] or None
        found = value.get("rejection_info")
        info: Mapping[str, Any] = found if isinstance(found, Mapping) else {}
        note = (
            " ".join(str(info[key]) for key in ("reason", "recommendation") if info.get(key))
            or None
        )
    elif name == "template_category_update":
        new = str(value.get("new_category") or "").upper()
        category = new if new in ("MARKETING", "UTILITY", "AUTHENTICATION") else None
    else:
        quality = str(value.get("new_quality_score") or "").upper()[:16] or None
    if not (status or category or quality):
        return None
    return TemplateUpdate(
        waba_id,
        meta_id,
        str(value.get("message_template_name") or "") or None,
        str(value.get("message_template_language") or "") or None,
        status,
        reason,
        note,
        category,
        quality,
    )


def _place(part: Mapping[str, Any]) -> dict[str, Any] | None:
    """Where they are: the point, and the name and address when they sent them."""
    try:
        latitude, longitude = float(part["latitude"]), float(part["longitude"])
    except (KeyError, TypeError, ValueError):
        return None
    if not (-90 <= latitude <= 90 and -180 <= longitude <= 180):
        return None
    words = {key: str(part[key])[:300] for key in ("name", "address") if part.get(key)}
    return {"latitude": latitude, "longitude": longitude, **words}


def _cards(found: Any) -> list[dict[str, Any]]:
    """The people on a contact card: a name and up to three numbers each."""
    cards: list[dict[str, Any]] = []
    for card in found[:5] if isinstance(found, list) else []:
        if not isinstance(card, Mapping):
            continue
        named = card.get("name")
        name = named.get("formatted_name") if isinstance(named, Mapping) else None
        phones: list[str] = []
        listed = card.get("phones")
        for phone in listed[:3] if isinstance(listed, list) else []:
            if not isinstance(phone, Mapping):
                continue
            number = str(phone.get("phone") or "").strip()
            if not number and phone.get("wa_id"):
                number = f"+{phone['wa_id']}"
            if number:
                phones.append(number[:40])
        if name or phones:
            cards.append({"name": str(name or phones[0])[:200], "phones": phones})
    return cards


def _with_context(
    message: Mapping[str, Any], media: dict[str, Any] | None
) -> dict[str, Any] | None:
    """The message this one answers (Meta's id), kept beside whatever else it carries."""
    context = message.get("context")
    answered = str(context.get("id") or "")[:200] if isinstance(context, Mapping) else ""
    return {**(media or {}), "context": answered} if answered else media


def _who(
    message: Mapping[str, Any], side: str, people: Sequence[Mapping[str, Any]] = ()
) -> tuple[str | None, str | None]:
    """The person at one side of a message: their number, or the stand-in for it when Meta
    gives only its own id for them; and that id. ``people``: whom the delivery is about."""
    number = str(message.get(side) or "")
    user_id = _user_id(message.get(f"{side}_user_id"))
    if WA_ID.fullmatch(number):
        same = (one.get("user_id") for one in people if str(one.get("wa_id")) == number)
        return number, user_id or _user_id(next(same, None))
    if user_id is None and len(people) == 1:
        # Said only beside the message.
        user_id = _user_id(people[0].get("user_id"))
        known = str(people[0].get("wa_id") or "")
        if not number and WA_ID.fullmatch(known):
            return known, user_id
    return (stand_in(user_id) if user_id else None), user_id


def _keep(
    out: Delivery,
    into: list[Inbound],
    message: Mapping[str, Any],
    found: Inbound | None,
    direction: str,
) -> None:
    if found is None:
        return
    raw_kind = str(message.get("type") or "")
    if raw_kind not in KINDS and took_back(_named(message, raw_kind)):
        # Also when it comes as one Meta doesn't pass on.
        raw_kind = "revoke"
    if raw_kind in ("edit", "revoke"):
        change = _change(found.phone_number_id, message, raw_kind, direction, found)
        if change is not None:
            out.changes.append(change)
            return
        if raw_kind == "revoke":
            log.info("whatsapp delete that names no message, its fields: %s", _fields(message))
    into.append(found)


def parse(payload: Mapping[str, Any]) -> Delivery:
    """What one webhook delivery says: new messages, delivery statuses, template reviews."""
    out = Delivery()
    if payload.get("object") != "whatsapp_business_account":
        return out
    for entry in payload.get("entry") or []:
        if not isinstance(entry, Mapping):
            continue
        waba_id = str(entry.get("id") or "")
        for change in entry.get("changes") or []:
            if not isinstance(change, Mapping) or not isinstance(change.get("value"), Mapping):
                continue
            value = change["value"]
            name = change.get("field")
            if name == "messages":
                meta_info = value.get("metadata")
                metadata: Mapping[str, Any] = meta_info if isinstance(meta_info, Mapping) else {}
                number = str(metadata.get("phone_number_id") or "")
                if not META_ID.fullmatch(number):
                    continue
                profiles: dict[str, str] = {}
                people = [one for one in value.get("contacts") or [] if isinstance(one, Mapping)]
                for contact in people:
                    profile = contact.get("profile")
                    profile = profile if isinstance(profile, Mapping) else {}
                    called = str(profile.get("name") or profile.get("username") or "")[:200]
                    for key in ("wa_id", "user_id"):
                        if contact.get(key):
                            profiles[str(contact[key])] = called
                for message in value.get("messages") or []:
                    if not isinstance(message, Mapping):
                        continue
                    sender, user_id = _who(message, "from", people)
                    if sender is None:
                        continue
                    called = profiles.get(sender) or profiles.get(user_id or "") or ""
                    found = _filed(
                        number, message, who=sender, user_id=user_id, name=called or None
                    )
                    _keep(out, out.inbound, message, found, "in")
                for status in value.get("statuses") or []:
                    if not isinstance(status, Mapping) or status.get("status") not in STATUSES:
                        continue
                    errors = status.get("errors") if isinstance(status.get("errors"), list) else []
                    first = errors[0] if errors and isinstance(errors[0], Mapping) else {}
                    out.statuses.append(
                        Status(
                            number,
                            str(status.get("id") or "")[:200],
                            str(status["status"]),
                            _time(status.get("timestamp")),
                            str(first.get("code"))[:32] if first.get("code") else None,
                            str(first.get("title") or first.get("message") or "")[:200] or None,
                        )
                    )
            elif name == "smb_message_echoes":
                meta_info = value.get("metadata")
                metadata = meta_info if isinstance(meta_info, Mapping) else {}
                number = str(metadata.get("phone_number_id") or "")
                if not META_ID.fullmatch(number):
                    continue
                for echo in value.get("message_echoes") or []:
                    if not isinstance(echo, Mapping):
                        continue
                    to, user_id = _who(echo, "to")
                    if to is None:
                        continue
                    found = _filed(number, echo, who=to, user_id=user_id, name=None)
                    _keep(out, out.echoes, echo, found, "out")
            elif name in TEMPLATE_NOTICES:
                update = _template_update(waba_id, name, value)
                if update is not None:
                    out.templates.append(update)
            elif name == "user_preferences":
                meta_info = value.get("metadata")
                metadata = meta_info if isinstance(meta_info, Mapping) else {}
                number = str(metadata.get("phone_number_id") or "")
                if not META_ID.fullmatch(number):
                    continue
                for wish in value.get("user_preferences") or []:
                    if not isinstance(wish, Mapping):
                        continue
                    wanted = str(wish.get("value") or "")
                    who, user_id = _who(
                        {"wa_id": wish.get("wa_id"), "wa_id_user_id": wish.get("user_id")}, "wa_id"
                    )
                    if (
                        who is not None
                        and wish.get("category") == "marketing_messages"
                        and wanted in ("stop", "resume")
                    ):
                        out.preferences.append(
                            Preference(
                                number,
                                who,
                                wanted == "stop",
                                _time(wish.get("timestamp")),
                                user_id,
                            )
                        )
            elif name == "phone_number_quality_update":
                number = str(value.get("display_phone_number") or "")
                rating = str(value.get("event") or value.get("current_limit") or "")
                if number and rating:
                    out.quality.append((number[:32], rating[:16]))
            elif name == "account_update":
                news = _account(waba_id, value)
                if news is not None:
                    out.accounts.append(news)
    return out


# ----- Graph API -------------------------------------------------------------------------


class Cloud:
    """The WhatsApp Cloud API calls Sales XRay makes. Errors become plain messages."""

    def __init__(
        self, cfg: WhatsAppConfig, client: httpx.AsyncClient | None = None, *, timeout: float = 15
    ) -> None:
        self.cfg = cfg
        self._client = client
        self.timeout = timeout

    async def _call(
        self, method: str, path: str, *, token: str | None, json: Any = None, **params: Any
    ) -> dict[str, Any]:
        url = f"{self.cfg.graph}/{path.lstrip('/')}"
        headers = {"Authorization": f"Bearer {token}"} if token else {}
        try:
            response = await outbound.request(
                self._client,
                method,
                url,
                seconds=self.timeout,
                params=params or None,
                json=json,
                headers=headers,
            )
        except _NEVER_ASKED:
            raise WhatsAppError(NOT_REACHED) from None
        except httpx.HTTPError:
            raise WhatsAppError(NO_ANSWER, unsure=True) from None
        try:
            body = response.json()
        except ValueError:
            body = {}
        if response.status_code >= 400 or (isinstance(body, dict) and "error" in body):
            error = body.get("error", {}) if isinstance(body, dict) else {}
            if response.status_code >= 500 and not error:
                # Something in between answered, not Meta: it may have been done all the same.
                raise WhatsAppError(NO_ANSWER, unsure=True)
            raise refusal(error if isinstance(error, Mapping) else {})
        return body if isinstance(body, dict) else {}

    async def exchange(self, code: str, *, redirect_uri: str | None = None) -> str:
        """Embedded Signup's one-time code for the business's token. A code from the
        redirect flow is swapped with the same return address."""
        body = await self._call(
            "GET",
            "oauth/access_token",
            token=None,
            client_id=self.cfg.app_id,
            client_secret=self.cfg.app_secret,
            code=code,
            **({"redirect_uri": redirect_uri} if redirect_uri else {}),
        )
        token = str(body.get("access_token") or "")
        if not token:
            raise WhatsAppError("WhatsApp didn't finish connecting. Start again.")
        return token

    async def shared_accounts(self, token: str) -> list[str]:
        """The WhatsApp Business accounts the customer shared during Embedded Signup."""
        body = await self._call(
            "GET",
            "debug_token",
            token=None,
            input_token=token,
            access_token=f"{self.cfg.app_id}|{self.cfg.app_secret}",
        )
        data = body.get("data") if isinstance(body.get("data"), Mapping) else {}
        accounts: list[str] = []
        for scope in data.get("granular_scopes") or [] if isinstance(data, Mapping) else []:
            if isinstance(scope, Mapping) and scope.get("scope") == "whatsapp_business_management":
                accounts.extend(
                    str(target)
                    for target in scope.get("target_ids") or []
                    if META_ID.fullmatch(str(target))
                )
        return list(dict.fromkeys(accounts))[:20]

    async def phone_numbers(self, waba_id: str, token: str) -> list[str]:
        """The numbers in one shared WhatsApp Business account."""
        body = await self._call(
            "GET", f"{waba_id}/phone_numbers", token=token, fields="id", limit=50
        )
        return [
            str(row["id"])
            for row in body.get("data") or []
            if isinstance(row, Mapping) and META_ID.fullmatch(str(row.get("id") or ""))
        ][:50]

    async def number(self, phone_number_id: str, token: str) -> dict[str, str]:
        body = await self._call(
            "GET",
            phone_number_id,
            token=token,
            fields="display_phone_number,verified_name,quality_rating,is_on_biz_app,"
            "status,platform_type,code_verification_status",
        )
        return {
            "display_number": str(body.get("display_phone_number") or phone_number_id)[:32],
            "verified_name": str(body.get("verified_name") or "")[:200],
            "quality": str(body.get("quality_rating") or "")[:16],
            # Also on the WhatsApp Business app: never register it again (that would take
            # it off the phone).
            "on_app": "yes" if body.get("is_on_biz_app") is True else "",
            # On the Cloud API and working: registering it again changes nothing.
            "live": "yes"
            if body.get("status") == "CONNECTED" and body.get("platform_type") == "CLOUD_API"
            else "",
            "unverified": "yes" if body.get("code_verification_status") == "NOT_VERIFIED" else "",
        }

    async def health(self, phone_number_id: str, token: str) -> dict[str, Any]:
        """Whether Meta lets this number send now, and what stops it (``health_status``)."""
        body = await self._call("GET", phone_number_id, token=token, fields="health_status")
        found = body.get("health_status")
        return dict(found) if isinstance(found, Mapping) else {}

    async def subscribe(self, waba_id: str, token: str) -> None:
        """AC's app gets this account's messages and statuses on its webhook."""
        body = await self._call("POST", f"{waba_id}/subscribed_apps", token=token)
        if body.get("success") is not True:
            raise WhatsAppError("WhatsApp didn't switch on messages for this number. Try again.")

    async def register(self, phone_number_id: str, token: str, pin: str) -> None:
        """Register the number for the Cloud API. Meta counts it: ten times in three days."""
        await self._call(
            "POST",
            f"{phone_number_id}/register",
            token=token,
            json={"messaging_product": "whatsapp", "pin": pin},
        )

    async def sync_app_data(self, phone_number_id: str, token: str, kind: str) -> None:
        """A number on the WhatsApp Business app: ask Meta to send its contacts
        (``smb_app_state_sync``) or its chat history (``history``) by webhook. Meta allows
        each once, within 24 hours of joining; after that the number is taken off again."""
        await self._call(
            "POST",
            f"{phone_number_id}/smb_app_data",
            token=token,
            json={"messaging_product": "whatsapp", "sync_type": kind},
        )

    async def send_text(
        self,
        phone_number_id: str,
        token: str,
        *,
        to: str,
        body: str,
        context: str | None = None,
        preview: bool = False,
    ) -> str:
        """``context`` is the message this one answers (Meta's id); ``preview`` shows the page a
        link in the words leads to."""
        reply = await self._call(
            "POST",
            f"{phone_number_id}/messages",
            token=token,
            json={
                "messaging_product": "whatsapp",
                "recipient_type": "individual",
                "to": to,
                "type": "text",
                "text": {"preview_url": preview, "body": body[:TEXT_LIMIT]},
                **_answers(context),
            },
        )
        return _wamid(reply)

    async def send_template(
        self,
        phone_number_id: str,
        token: str,
        *,
        to: str,
        name: str,
        language: str,
        values: list[str],
        header: Mapping[str, str] | None = None,
        names: list[str] | None = None,
        title: Mapping[str, str] | None = None,
    ) -> str:
        """``header`` fills a file header: {"kind", "id", "filename"} (Meta's upload id).
        ``names`` are the parts of a template made with names; ``title`` fills the one part of
        a title: {"text"}, with its "parameter_name" when it has one."""
        template: dict[str, Any] = {"name": name, "language": {"code": language}}
        components: list[dict[str, Any]] = []
        if header:
            kind = header["kind"]
            part: dict[str, Any] = {"id": header["id"]}
            if kind == "document" and header.get("filename"):
                part["filename"] = header["filename"]
            components.append({"type": "header", "parameters": [{"type": kind, kind: part}]})
        elif title:
            components.append({"type": "header", "parameters": [{"type": "text", **title}]})
        if values:
            parameters = [{"type": "text", "text": value[:1024]} for value in values]
            for parameter, given in zip(parameters, names or [], strict=False):
                parameter["parameter_name"] = given
            components.append({"type": "body", "parameters": parameters})
        if components:
            template["components"] = components
        reply = await self._call(
            "POST",
            f"{phone_number_id}/messages",
            token=token,
            json={
                "messaging_product": "whatsapp",
                "recipient_type": "individual",
                "to": to,
                "type": "template",
                "template": template,
            },
        )
        return _wamid(reply)

    async def send_media(
        self,
        phone_number_id: str,
        token: str,
        *,
        to: str,
        kind: str,
        media_id: str,
        filename: str | None = None,
        caption: str | None = None,
        context: str | None = None,
        voice: bool = False,
    ) -> str:
        """A file inside the 24-hour window (a document, picture, video or sound by Meta's
        id). A sound takes no caption. ``voice``: a recording, shown as a voice note; only
        then does Meta say when they played it."""
        part: dict[str, Any] = {"id": media_id}
        if voice and kind == "audio":
            part["voice"] = True
        if caption and kind != "audio":
            part["caption"] = caption[:1024]
        if kind == "document" and filename:
            part["filename"] = filename
        reply = await self._call(
            "POST",
            f"{phone_number_id}/messages",
            token=token,
            json={
                "messaging_product": "whatsapp",
                "recipient_type": "individual",
                "to": to,
                "type": kind,
                kind: part,
                **_answers(context),
            },
        )
        return _wamid(reply)

    async def send_interactive(
        self,
        phone_number_id: str,
        token: str,
        *,
        to: str,
        body: str,
        options: Mapping[str, Any],
        header: Mapping[str, str] | None = None,
        context: str | None = None,
    ) -> str:
        """Words with answers to tap (``things.options``): up to three buttons, under a file
        when ``header`` names one ({"kind", "id", "filename"}), or a list that opens."""
        items = options["items"]
        about: dict[str, Any] = {"body": {"text": body}}
        if options.get("open"):
            rows = [
                {
                    "id": item["id"],
                    "title": item["title"],
                    **({"description": item["line"]} if item.get("line") else {}),
                }
                for item in items
            ]
            about |= {
                "type": "list",
                "action": {"button": options["open"], "sections": [{"rows": rows}]},
            }
        else:
            about |= {
                "type": "button",
                "action": {
                    "buttons": [
                        {"type": "reply", "reply": {"id": item["id"], "title": item["title"]}}
                        for item in items
                    ]
                },
            }
            if header:
                kind = header["kind"]
                part = {"id": header["id"]}
                if kind == "document" and header.get("filename"):
                    part["filename"] = header["filename"]
                about["header"] = {"type": kind, kind: part}
        return await self._message(phone_number_id, token, to, "interactive", about, context)

    async def send_location(
        self,
        phone_number_id: str,
        token: str,
        *,
        to: str,
        place: Mapping[str, Any],
        context: str | None = None,
    ) -> str:
        """A pin on the map: {"latitude", "longitude", "name"?, "address"?}."""
        return await self._message(phone_number_id, token, to, "location", dict(place), context)

    async def _message(
        self,
        phone_number_id: str,
        token: str,
        to: str,
        kind: str,
        part: Mapping[str, Any],
        context: str | None,
    ) -> str:
        reply = await self._call(
            "POST",
            f"{phone_number_id}/messages",
            token=token,
            json={
                "messaging_product": "whatsapp",
                "recipient_type": "individual",
                "to": to,
                "type": kind,
                kind: dict(part),
                **_answers(context),
            },
        )
        return _wamid(reply)

    async def send_reaction(
        self, phone_number_id: str, token: str, *, to: str, target: str, emoji: str
    ) -> str:
        """React to one message; an empty emoji takes the reaction back."""
        reply = await self._call(
            "POST",
            f"{phone_number_id}/messages",
            token=token,
            json={
                "messaging_product": "whatsapp",
                "recipient_type": "individual",
                "to": to,
                "type": "reaction",
                "reaction": {"message_id": target, "emoji": emoji},
            },
        )
        return _wamid(reply)

    async def upload_media(
        self, phone_number_id: str, token: str, *, data: bytes, content_type: str, filename: str
    ) -> str:
        """Put one file at Meta for this number; Meta keeps it for 30 days."""
        client = self._client or httpx.AsyncClient(
            timeout=max(self.timeout, 60), verify=await outbound.trusted()
        )
        try:
            response = await client.post(
                f"{self.cfg.graph}/{phone_number_id}/media",
                headers={"Authorization": f"Bearer {token}"},
                data={"messaging_product": "whatsapp", "type": content_type},
                files={"file": (filename, data, content_type)},
                timeout=60,
            )
        except httpx.HTTPError:
            # Only the file was on its way; the message itself was never asked for.
            raise WhatsAppError(NOT_REACHED) from None
        finally:
            if self._client is None:
                await client.aclose()
        try:
            body = response.json()
        except ValueError:
            body = {}
        if response.status_code >= 400 or (isinstance(body, dict) and "error" in body):
            error = body.get("error", {}) if isinstance(body, dict) else {}
            raise refusal(error if isinstance(error, Mapping) else {})
        media_id = str(body.get("id") or "") if isinstance(body, dict) else ""
        if not META_ID.fullmatch(media_id):
            raise WhatsAppError("WhatsApp didn't take the file. Try again.")
        return media_id

    async def mark_read(self, phone_number_id: str, token: str, wamid: str) -> None:
        await self._call(
            "POST",
            f"{phone_number_id}/messages",
            token=token,
            json={"messaging_product": "whatsapp", "status": "read", "message_id": wamid},
        )

    async def show_typing(self, phone_number_id: str, token: str, wamid: str) -> None:
        """They see "typing…" in their chat, until our message comes or for 25 seconds. Meta
        takes it together with the read mark only, so their message turns blue too."""
        await self._call(
            "POST",
            f"{phone_number_id}/messages",
            token=token,
            json={
                "messaging_product": "whatsapp",
                "status": "read",
                "message_id": wamid,
                "typing_indicator": {"type": "text"},
            },
        )

    async def templates(self, waba_id: str, token: str) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        after: str | None = None
        for _ in range(20):
            body = await self._call(
                "GET",
                f"{waba_id}/message_templates",
                token=token,
                fields="id,name,language,status,category,components,quality_score,rejected_reason",
                limit=100,
                **({"after": after} if after else {}),
            )
            out.extend(dict(row) for row in body.get("data") or [] if isinstance(row, Mapping))
            page_info = body.get("paging")
            paging: Mapping[str, Any] = page_info if isinstance(page_info, Mapping) else {}
            cursor_info = paging.get("cursors")
            cursors: Mapping[str, Any] = cursor_info if isinstance(cursor_info, Mapping) else {}
            after = str(cursors["after"]) if paging.get("next") and cursors.get("after") else None
            if after is None:
                break
        return out

    async def create_template(
        self,
        waba_id: str,
        token: str,
        *,
        name: str,
        language: str,
        category: str,
        body: str,
        example: list[str],
        header: Mapping[str, str] | None = None,
        buttons: list[str] | None = None,
    ) -> dict[str, Any]:
        """``header``: a file header, {"kind", "handle"} (an example from ``upload_handle``).
        ``buttons``: answers the person can tap."""
        return await self._call(
            "POST",
            f"{waba_id}/message_templates",
            token=token,
            json={
                "name": name,
                "language": language,
                "category": category,
                "components": template_components(body, example, header=header, buttons=buttons),
            },
        )

    async def edit_template(
        self,
        meta_id: str,
        token: str,
        *,
        components: list[dict[str, Any]],
        category: str | None = None,
    ) -> dict[str, Any]:
        """New words for a template Meta has decided on; it is reviewed again. ``category``
        only where Meta lets it change (never for an approved one)."""
        return await self._call(
            "POST",
            meta_id,
            token=token,
            json={"components": components, **({"category": category} if category else {})},
        )

    async def upload_handle(
        self, token: str, *, data: bytes, content_type: str, filename: str
    ) -> str:
        """An example file for a template's header, through Meta's resumable upload (AC's
        app): Meta reviews the template with it."""
        started = await self._call(
            "POST",
            f"{self.cfg.app_id}/uploads",
            token=token,
            file_name=filename,
            file_length=len(data),
            file_type=content_type,
        )
        session = str(started.get("id") or "")
        if not session.startswith("upload:"):
            raise WhatsAppError("WhatsApp didn't take the file. Try again.")
        client = self._client or httpx.AsyncClient(
            timeout=max(self.timeout, 60), verify=await outbound.trusted()
        )
        try:
            response = await client.post(
                f"{self.cfg.graph}/{session}",
                headers={"Authorization": f"OAuth {token}", "file_offset": "0"},
                content=data,
                timeout=60,
            )
        except httpx.HTTPError:
            raise WhatsAppError(NO_ANSWER) from None
        finally:
            if self._client is None:
                await client.aclose()
        try:
            body = response.json()
        except ValueError:
            body = {}
        handle = str(body.get("h") or "") if isinstance(body, dict) else ""
        if response.status_code >= 400 or not handle:
            error = body.get("error", {}) if isinstance(body, dict) else {}
            raise refusal(error if isinstance(error, Mapping) else {})
        return handle

    async def delete_template(
        self, waba_id: str, token: str, *, name: str, meta_id: str | None = None
    ) -> None:
        """Every language of the name, or, with ``meta_id``, only that one."""
        await self._call(
            "DELETE",
            f"{waba_id}/message_templates",
            token=token,
            name=name,
            **({"hsm_id": meta_id} if meta_id else {}),
        )


def template_components(
    body: str,
    example: list[str],
    *,
    header: Mapping[str, str] | None = None,
    buttons: list[str] | None = None,
) -> list[dict[str, Any]]:
    """A template as Meta takes it."""
    component: dict[str, Any] = {"type": "BODY", "text": body}
    if example:
        component["example"] = {"body_text": [example]}
    components: list[dict[str, Any]] = [component]
    if header:
        components.insert(
            0,
            {
                "type": "HEADER",
                "format": header["kind"].upper(),
                "example": {"header_handle": [header["handle"]]},
            },
        )
    if buttons:
        components.append(
            {
                "type": "BUTTONS",
                "buttons": [{"type": "QUICK_REPLY", "text": words} for words in buttons],
            }
        )
    return components


def _answers(context: str | None) -> dict[str, Any]:
    return {"context": {"message_id": context}} if context else {}


def _wamid(reply: Mapping[str, Any]) -> str:
    messages = reply.get("messages") if isinstance(reply.get("messages"), list) else []
    first = messages[0] if messages and isinstance(messages[0], Mapping) else {}
    wamid = str(first.get("id") or "")
    if not wamid:
        raise WhatsAppError(NOT_TAKEN, unsure=True)
    return wamid[:200]


def refusal(error: Mapping[str, Any]) -> WhatsAppError:
    """A Cloud API error in words a seller or manager can act on, with Meta's own beside them."""
    found = _refusal(error)
    subcode = error.get("error_subcode")
    said = " ".join(str(error.get("error_user_msg") or "").split())[:300]
    return WhatsAppError(
        str(found),
        found.code,
        subcode=subcode if isinstance(subcode, int) and not isinstance(subcode, bool) else None,
        said=said or None,
    )


def _refusal(error: Mapping[str, Any]) -> WhatsAppError:
    """A Cloud API error in words a seller or manager can act on."""
    raw = error.get("code")
    code = raw if isinstance(raw, int) and not isinstance(raw, bool) else None
    if code in (190, 102):
        return WhatsAppError("WhatsApp ended this connection. Connect the number again.", code)
    if code == 131047:
        return WhatsAppError(
            "More than 24 hours since their last message: send an approved template.", code
        )
    if code in (131026, 131021):
        return WhatsAppError("This number can't get WhatsApp messages.", code)
    if code == 131058:
        return WhatsAppError(
            "This template only works with Meta's test number. Send 'Hi' to your connected"
            " number and try again.",
            code,
        )
    if code in (132000, 132012):
        return WhatsAppError(
            "WhatsApp couldn't fill in this template. Try a different template.", code
        )
    if code == 132001:
        return WhatsAppError("That template isn't approved in this language yet.", code)
    if code == 131049:
        return WhatsAppError(
            "WhatsApp limits how many offers one person gets from all businesses.", code
        )
    if code == 131030:
        return WhatsAppError(
            "This WhatsApp number is in test mode: it reaches only its saved test phones.", code
        )
    if code in (2, 131000, 131016):
        return WhatsAppError("WhatsApp had a problem on its side. Send it again.", code)
    if code == 131050:
        return WhatsAppError("They turned off offers from your business on WhatsApp.", code)
    if code == 132007:
        return WhatsAppError(
            "WhatsApp doesn't allow the words of this message. Change them, or pick another one.",
            code,
        )
    if code == 131064:
        return WhatsAppError(
            "WhatsApp isn't taking messages about an enquiry from this account for some days,"
            " because offers were sent as such.",
            code,
        )
    if code == 130472:
        return WhatsAppError("WhatsApp is not showing this person offers right now.", code)
    if code in REFUSED_FILES:
        return WhatsAppError("WhatsApp doesn't take this kind of file. Pick another one.", code)
    if code in (132015, 132016):
        return WhatsAppError("WhatsApp paused this template. Pick another one.", code)
    if code == 131042:
        return WhatsAppError(
            "WhatsApp needs a working payment method on this account."
            " Add or fix it in WhatsApp Manager.",
            code,
        )
    if code in (131048, 131056, 130429, 80007):
        return WhatsAppError("WhatsApp is limiting messages right now. Try again later.", code)
    if code in (10, 200, 3) or (code is not None and 200 <= code < 300):
        return WhatsAppError(
            "WhatsApp didn't give permission for this. Connect the number again.", code
        )
    return WhatsAppError("WhatsApp refused the message. Try again.", code)


def delivery_failure(code: str | None) -> str:
    """Turn a failure code from a delivery update into customer-facing words."""
    number = int(code) if code and re.fullmatch(r"[0-9]{1,10}", code) else None
    return str(refusal({"code": number}))
