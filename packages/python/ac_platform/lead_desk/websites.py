"""Websites and landing pages: one line of script, and every form fill is a lead.

The organisation pastes one line into its site's head (owner, 30 Oct 2026: "connecting
websites matters a lot to customers… today's way of adding websites and landing pages is
a frustrating experience")::

    <script src="https://<sales xray>/sx.js" data-key="sxw_…" async></script>

The script (``apps/sales-xray-web/public/sx.js``) says hello once per page, with how many
lead forms the page has, and sends each lead form's fields when a visitor submits it, with
where the visit came from: the page, the referrer, the UTM tags and the ad click ids
(``gclid``, ``gbraid``, ``wbraid``, ``fbclid``, Meta's ``_fbc`` and ``_fbp``).

- **The key is public**, like an ad pixel's id: it names the organisation's website source
  (a ``webhook`` source with ``config.website``). It is checked by its SHA-256, as source
  keys are. Rotating it stops the old line everywhere.
- **Sites appear by themselves.** The first hello from a new host adds that site
  ("We saw your site at 10:42"). A paused site's forms add no leads; a removed site stays
  in the table as removed, so its host can't add itself again until someone adds it back.
- **Counted, not tracked.** Each page keeps a few counters per day (views, lead forms,
  form fills, new leads, bot fills turned away). There is no visitor id and no IP address
  is kept; the ad ids come from the visitor's own address bar and the ad platforms' own
  first-party cookies, and go only into the lead the visitor sent.
- **Leads go the one way every source goes**: ``LeadDesk.ingest`` (deduped by phone, then
  by email, allocated by the rules). The lead's record keeps the form's answers, plus
  ``attribution`` and ``website`` parts. The ad platforms' stage senders already read click
  ids from ``attribution`` (``journey/providers.click_ids``), so a website lead's stages
  reach Google Ads (and Microsoft, TikTok, LinkedIn) like any other lead's.
- **Spam and bots**: the browser must send an Origin that matches the page; a headless
  browser (``navigator.webdriver``), a form filled with no key press or tap in under three
  seconds, or a name that is a link is turned away and counted; each address may send only
  a few leads (``http/rate_limits.py``), each site at most ``SITE_LEADS_PER_WINDOW`` in
  ``SITE_WINDOW``, and a workspace's sites that no one added by hand together at most
  ``SEEN_SITES_LEADS_PER_WINDOW``.
- **Tracking codes are IDs, never script.** A manager may give a site its own Meta pixel ID,
  GA4 measurement ID and Google Ads conversion (``clean_tags``, each checked for its exact
  shape, kept in the website source's config under the site's host), and a Google Tag
  Manager container, a Clarity project and a LinkedIn partner ID. The script gets them
  with the answer to its hello and starts them only when the page has none of its own. The
  browser's lead event and the server's event for the same lead share one id (``event_id``).
"""

from __future__ import annotations

import hashlib
import re
import secrets
import time
from collections import OrderedDict, deque
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any, Final, Literal
from urllib.parse import urlsplit
from uuid import UUID, uuid4

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select, text, update
from sqlalchemy.dialects.postgresql import insert

from ac_platform.lead_desk import purposes_write
from ac_platform.lead_desk.capture import CaptureError, clean, first_email, normalise_phone
from ac_platform.lead_desk.capture import key as field_key
from ac_platform.lead_desk.journey.providers import refused
from ac_platform.lead_desk.models import LeadSite, LeadSitePage, LeadSource
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer, utcnow

KEY_PREFIX: Final[str] = "sxw_"
KEY_PATTERN: Final[re.Pattern[str]] = re.compile(r"^sxw_[A-Za-z0-9_-]{20,64}$")
SOURCE_LABEL: Final[str] = "Website"
MAX_SITES: Final[int] = 50
MAX_PAGES_A_DAY: Final[int] = 100
OTHER_PAGES: Final[str] = "(other pages)"
MAX_FIELDS: Final[int] = 40
MAX_KEY: Final[int] = 80
MAX_VALUE: Final[int] = 1000
PERIOD_DAYS: Final[int] = 30
SHOWN_PAGES: Final[int] = 20
# A lead form filled faster than this, with no key press or tap, is a bot.
FAST_MS: Final[int] = 3000
SITE_WINDOW: Final[timedelta] = timedelta(minutes=10)
SITE_LEADS_PER_WINDOW: Final[int] = 30
SEEN_SITES_LEADS_PER_WINDOW: Final[int] = 60
# The same person sending the same site's form again within this window is one lead
# ("known"), not a repeat: a double tap, or a form sent again after a fix.
RESEND_WINDOW_S: Final[int] = 30 * 60
# A lead the browser kept and sent again counts from when it was first sent, within a day.
RESEND_UP_TO: Final[timedelta] = timedelta(hours=25)
# Seen again within this time: the site row is not written again for one more view.
SEEN_EVERY: Final[timedelta] = timedelta(seconds=60)

Status = Literal["active", "paused", "removed"]
PLATFORMS: Final[frozenset[str]] = frozenset(
    {
        "wordpress",
        "elementor",
        "webflow",
        "framer",
        "wix",
        "squarespace",
        "shopify",
        "hubspot",
        "carrd",
        "unbounce",
        "instapage",
        "systeme",
        "nextjs",
        "other",
    }
)
# The ad and campaign tags kept with a lead, as the address bar and the ad platforms'
# own cookies name them.
UTM_KEYS: Final[tuple[str, ...]] = (
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_term",
    "utm_content",
    "utm_id",
)
CLICK_KEYS: Final[tuple[str, ...]] = (
    "gclid",
    "gbraid",
    "wbraid",
    "fbclid",
    "msclkid",
    "ttclid",
    "li_fat_id",
)
COOKIE_KEYS: Final[tuple[str, ...]] = ("fbc", "fbp")
# The campaign's own number, which Google puts on every ad link beside its click id.
GOOGLE_CAMPAIGN: Final[str] = "gad_campaignid"
PLACE_KEYS: Final[tuple[str, ...]] = ("landing_url", "referrer")
TOUCH_KEYS: Final[tuple[str, ...]] = (
    *UTM_KEYS,
    *CLICK_KEYS,
    GOOGLE_CAMPAIGN,
    *COOKIE_KEYS,
    *PLACE_KEYS,
    "at",
)
_CAMPAIGN_ID = re.compile(r"^[1-9][0-9]{3,19}$")
_CLICK_VALUE = re.compile(r"^[A-Za-z0-9_\-.~]{6,512}$")
_FBC = re.compile(r"^fb\.[0-9]\.[0-9]{10,13}\.[A-Za-z0-9_\-.~]{6,512}$")
_FBP = re.compile(r"^fb\.[0-9]\.[0-9]{10,13}\.[0-9]{5,20}$")
_HOST = re.compile(r"^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9-]{1,63})*$")
_TEST_SUFFIXES: Final[tuple[str, ...]] = (".localhost", ".local", ".test", ".example", ".invalid")
# Form fields never kept, whatever the form calls them: secrets, payment details, identity
# numbers and the form tools' own plumbing.
_SECRET = re.compile(
    r"(pass(word|code)?|pwd|card|expiry|aadhaa?r|ifsc|account_?(no|number)|captcha|"
    r"turnstile|nonce|token|csrf|honeypot|^action$|^sx_|"
    r"(^|_)(cvv|cvc|otp|pan|ssn|iban|upi)(_no|_number)?($|_))",
)
_PLUMBING: Final[frozenset[str]] = frozenset(
    {
        "post_id",
        "form_id",
        "queried_id",
        "referer_title",
        "referrer_title",
        "page_url",
        "redirect",
        "redirect_to",
        "submit",
        "wpcf7",
        "elementor_form_id",
    }
)
_LINK = re.compile(r"(https?://|www\.|<\s*/?\s*[a-z]+[^>]*>)", re.IGNORECASE)
ROLES: Final[frozenset[str]] = frozenset(
    {"name", "first_name", "last_name", "phone", "email", "company", "city", "message"}
)


# The ID a tracking platform shows its customer, and nothing else: the script puts these into
# the platform's own address, so a value of any other shape is refused.
TAG_SHAPES: Final[dict[str, tuple[re.Pattern[str], str]]] = {
    "meta_pixel": (
        re.compile(r"^[1-9][0-9]{12,16}$"),
        "A Meta pixel ID is only digits, about 15 or 16 of them. Copy it from Events Manager.",
    ),
    "google_analytics": (
        re.compile(r"^G-[A-Z0-9]{6,14}$"),
        "A Google Analytics ID looks like G-AB12CD34EF.",
    ),
    "google_ads": (
        re.compile(r"^AW-[0-9]{8,12}$"),
        "A Google Ads ID looks like AW-123456789.",
    ),
    "google_ads_label": (
        re.compile(r"^[A-Za-z0-9_-]{8,40}$"),
        "The conversion label is the part after the / in Google Ads, like AbC-D_efG12.",
    ),
    "google_tag_manager": (
        re.compile(r"^GTM-[A-Z0-9]{4,12}$"),
        "A Tag Manager container ID looks like GTM-AB12CD3.",
    ),
    "clarity": (
        re.compile(r"^[a-z0-9]{6,32}$"),
        "A Clarity project ID is about 10 small letters and digits, like ab12cd34ef.",
    ),
    "linkedin": (
        re.compile(r"^[1-9][0-9]{3,9}$"),
        "A LinkedIn partner ID is only digits, like 1234567.",
    ),
    "linkedin_conversion": (
        re.compile(r"^[1-9][0-9]{3,11}$"),
        "A LinkedIn conversion ID is only digits, like 12345678.",
    ),
}
# What the script calls each one in the answer to its hello.
TAG_NAMES: Final[dict[str, str]] = {
    "meta_pixel": "meta",
    "google_analytics": "ga4",
    "google_ads": "ads",
    "google_ads_label": "label",
    "google_tag_manager": "gtm",
    "clarity": "clarity",
    "linkedin": "linkedin",
    "linkedin_conversion": "liconv",
}
# What a lead is counted under belongs to one ID: another ID never takes it over.
TAG_PARTS: Final[dict[str, str]] = {
    "google_ads": "google_ads_label",
    "linkedin": "linkedin_conversion",
}
# The tags added on 26 Dec 2026 are kept under a key of their own: the version before knows
# four fields and writes a site's whole "tags" entry anew, so there they would be lost.
MORE_TAGS: Final[str] = "more_tags"
LATER_TAGS: Final[frozenset[str]] = frozenset(
    {"google_tag_manager", "clarity", "linkedin", "linkedin_conversion"}
)
_EVENT_ID = re.compile(r"^[A-Za-z0-9-]{16,40}$")


class WebsiteError(DeskError):
    """What a website's script did wrong; the message is safe to show."""


_UNSAFE = re.compile(r"[\x00\ud800-\udfff]")


def _text(value: object, limit: int) -> str | None:
    """``clean`` for what a website sends: also no NUL or lone surrogate, which PostgreSQL
    refuses."""
    if not isinstance(value, (str, int, float)) or isinstance(value, bool):
        return None
    return clean(_UNSAFE.sub("", str(value)), limit)


# ----- what the browser sends ------------------------------------------------------


def new_key() -> str:
    return KEY_PREFIX + secrets.token_urlsafe(24)


def key_hash(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


def normalise_host(raw: object) -> str | None:
    """A site's host as the list shows it: lower case, no ``www.``, no port."""
    text = str(raw or "").strip().lower()
    if not text:
        return None
    if "//" not in text:
        if re.match(r"^[a-z][a-z0-9+.-]*:(?![0-9])", text):
            return None  # another kind of address (javascript:, mailto:), not a site
        text = "//" + text
    try:
        host = urlsplit(text).hostname or ""
    except ValueError:
        return None
    host = host.rstrip(".")
    if host.startswith("www."):
        host = host[4:]
    if host.startswith("[") or ":" in host:
        return None  # an IPv6 address is a test, never a site to list
    if "." not in host and host != "localhost":
        return None
    return host if _HOST.fullmatch(host) else None


def is_test_host(host: str) -> bool:
    """A computer's own address or a test name: its leads are test data."""
    return (
        host == "localhost"
        or host.endswith(_TEST_SUFFIXES)
        or re.fullmatch(r"[0-9.]+", host) is not None
    )


def page_path(url: object) -> str:
    """A page as the list shows it: its path, without the query or a trailing slash."""
    try:
        path = urlsplit(_UNSAFE.sub("", str(url or ""))).path or "/"
    except ValueError:
        return "/"
    path = re.sub(r"/{2,}", "/", path)
    if len(path) > 1:
        path = path.rstrip("/") or "/"
    return path[:300]


def page_address(url: object) -> str | None:
    """The page's address without its query (the tags are kept apart, in attribution)."""
    try:
        parts = urlsplit(_UNSAFE.sub("", str(url or "")))
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return None
    return f"{parts.scheme}://{parts.netloc}{parts.path or '/'}"[:500]


def origin_host(origin: str | None) -> str | None:
    if not origin or origin == "null":
        return None
    return normalise_host(origin)


def platform_of(raw: object) -> str | None:
    value = str(raw or "").strip().lower()[:24]
    return value if value in PLATFORMS else None


def clean_touch(raw: object) -> dict[str, str]:
    """One visit's tags and ids, each checked for its shape; anything else is dropped."""
    if not isinstance(raw, Mapping):
        return {}
    found: dict[str, str] = {}
    for name in UTM_KEYS:
        value = _text(raw.get(name), 200)
        if value:
            found[name] = value
    for name in CLICK_KEYS:
        value = _text(raw.get(name), 512)
        if value and _CLICK_VALUE.fullmatch(value):
            found[name] = value
    campaign = _text(raw.get(GOOGLE_CAMPAIGN), 40)
    if campaign and _CAMPAIGN_ID.fullmatch(campaign):
        found[GOOGLE_CAMPAIGN] = campaign
    fbc, fbp = _text(raw.get("fbc"), 600), _text(raw.get("fbp"), 64)
    if fbc and _FBC.fullmatch(fbc):
        found["fbc"] = fbc
    if fbp and _FBP.fullmatch(fbp):
        found["fbp"] = fbp
    for name in PLACE_KEYS:
        address = page_address(raw.get(name))
        if address:
            found[name] = address
    at = raw.get("at")
    if isinstance(at, (int, float)) and not isinstance(at, bool) and 1e12 <= at <= 1e13:
        found["at"] = datetime.fromtimestamp(at / 1000, tz=utcnow().tzinfo).isoformat()
    return found


def clean_attribution(raw: object, *, page: str | None, title: str | None) -> dict[str, Any]:
    """Where the lead came from: this visit's tags (last touch) at the top, the visitor's
    first landing in the last 90 days under ``first_touch`` when it differs."""
    data = raw if isinstance(raw, Mapping) else {}
    last = clean_touch(data.get("last") if isinstance(data.get("last"), Mapping) else data)
    first = clean_touch(data.get("first"))
    out: dict[str, Any] = dict(last)
    if page:
        out["page_url"] = page
    if title:
        out["page_title"] = title
    if first and first != last:
        out["first_touch"] = first
    # Meta's click id from its cookie when the address bar had none (fb.1.<ms>.<fbclid>).
    if "fbclid" not in out and "fbc" in out:
        out["fbclid"] = out["fbc"].split(".", 3)[3]
    return out


def came_from(attribution: Mapping[str, Any], host: str) -> str:
    """One plain line for the lead's sheet: "Google Ads · Diwali offer"."""
    source = str(attribution.get("utm_source") or "").strip()
    medium = str(attribution.get("utm_medium") or "").strip().lower()
    campaign = str(attribution.get("utm_campaign") or "").strip()
    if any(attribution.get(k) for k in ("gclid", "gbraid", "wbraid", GOOGLE_CAMPAIGN)):
        where = "Google Ads"
    elif attribution.get("fbclid") or source.lower() in {"facebook", "fb", "instagram", "ig"}:
        name = (
            "Instagram"
            if source.lower() in {"instagram", "ig"}
            else "Facebook"
            if source.lower() in {"facebook", "fb"}
            else "Facebook / Instagram"
        )
        paid = bool(attribution.get("fbclid")) or medium in {"cpc", "paid", "paid_social", "ad"}
        where = f"{name} ad" if paid else name
    elif attribution.get("msclkid"):
        where = "Microsoft Ads"
    elif attribution.get("ttclid"):
        where = "TikTok ad"
    elif attribution.get("li_fat_id"):
        where = "LinkedIn ad"
    elif source:
        where = source[:1].upper() + source[1:60]
    else:
        referrer = normalise_host(attribution.get("referrer"))
        if referrer and referrer != host:
            where = "Google search" if referrer.startswith("google.") else referrer
        else:
            where = "Direct visit"
    return f"{where} · {campaign[:80]}" if campaign else where


@dataclass(frozen=True, slots=True)
class FormField:
    label: str
    value: str
    role: str | None


def _luhn(digits: str) -> bool:
    total = 0
    for index, char in enumerate(reversed(digits)):
        number = int(char)
        if index % 2:
            number *= 2
            if number > 9:
                number -= 9
        total += number
    return total % 10 == 0


def _secret_value(value: str) -> bool:
    """A card number by its shape: 13 to 19 digits passing the card check. Card numbers
    never start with 0, so a phone written with its trunk or international 0 is never one."""
    digits = re.sub(r"[ -]", "", value)
    return digits.isdigit() and 13 <= len(digits) <= 19 and digits[0] != "0" and _luhn(digits)


def _contact_like(role: object, value: str) -> bool:
    """A phone or email answer, or a number with its country code (+91…, 0091…), is never
    taken for a card number, even when its digits pass the card check."""
    return role in ("phone", "email") or value.strip().startswith(("+", "00"))


def clean_fields(raw: object) -> list[FormField]:
    """The form's answers, in order. Secrets, payment details and form plumbing are dropped
    here even when the script missed them."""
    items: Iterable[Any]
    if isinstance(raw, Mapping):
        items = ({"k": name, "v": value} for name, value in raw.items())
    elif isinstance(raw, list):
        items = raw
    else:
        return []
    fields: list[FormField] = []
    seen: dict[str, int] = {}
    for item in items:
        if not isinstance(item, Mapping):
            continue
        label = _text(item.get("k"), MAX_KEY)
        value = _text(item.get("v"), MAX_VALUE)
        if not label or not value:
            continue
        name = field_key(label)
        if (
            not name
            or name.startswith("_")
            or _SECRET.search(name)
            or name in _PLUMBING
            or (_secret_value(value) and not _contact_like(item.get("r"), value))
        ):
            continue
        said = item.get("r")
        role = said if isinstance(said, str) and said in ROLES else None
        seen[label] = seen.get(label, 0) + 1
        if seen[label] > 1:
            label = f"{label} ({seen[label]})"
        fields.append(FormField(label=label, value=value, role=role))
        if len(fields) >= MAX_FIELDS:
            break
    return fields


def record_of(
    fields: list[FormField],
    *,
    attribution: Mapping[str, Any],
    website: Mapping[str, Any],
    host: str,
) -> tuple[dict[str, Any], dict[str, str]]:
    """The lead's record and which answer holds each of the desk's fields.

    The answers sit at the top (shown on the lead's sheet as they were asked); ``Page`` and
    ``Came from`` say in plain words where it came from; the raw tags and ids sit under
    ``attribution`` and the site's details under ``website``, which the sheet doesn't list.
    """
    record: dict[str, Any] = {item.label: item.value for item in fields}
    mapping: dict[str, str] = {}
    by_role: dict[str, FormField] = {}
    for item in fields:
        if item.role and item.role not in by_role:
            by_role[item.role] = item
    for role in ("name", "phone", "email", "company", "city"):
        found = by_role.get(role)
        if found is not None:
            mapping[role] = found.label
    if "name" not in mapping and ("first_name" in by_role or "last_name" in by_role):
        joined = " ".join(
            by_role[part].value for part in ("first_name", "last_name") if part in by_role
        )
        if joined:
            record.setdefault("Full name", joined[:200])
            mapping["name"] = "Full name"
    if attribution.get("page_url"):
        record.setdefault("Page", str(attribution["page_url"]))
    record.setdefault("Came from", came_from(attribution, host))
    record["attribution"] = dict(attribution)
    record["website"] = dict(website)
    return record, mapping


@dataclass(frozen=True, slots=True)
class Contact:
    phone: str | None
    email: str | None
    # The answers they came from, so the lead takes exactly these.
    phone_label: str | None = None
    email_label: str | None = None


def contact_of(fields: list[FormField], default_country: str) -> Contact:
    """The phone and email the form holds: the ones it marks, else any answer shaped so."""
    phone = email = phone_label = email_label = None
    marked = [item for item in fields if item.role in ("phone", "email")]
    for item in [*marked, *(item for item in fields if item.role is None)]:
        if phone is None and item.role in ("phone", None):
            phone = normalise_phone(item.value, default_country=default_country)
            phone_label = item.label if phone else None
        if email is None and item.role in ("email", None):
            email = first_email(item.value.lower())
            email_label = item.label if email else None
    return Contact(phone, email, phone_label, email_label)


def bot_reason(
    fields: list[FormField],
    *,
    webdriver: object,
    interactions: object,
    elapsed_ms: object,
    trap: object = False,
) -> str | None:
    """Why this form fill is a bot's, or None. ``trap``: the form's honeypot (a field
    people can't reach) held text."""
    if webdriver is True:
        return "headless"
    if trap is True:
        return "honeypot"
    touched = interactions if isinstance(interactions, int) else 0
    spent = elapsed_ms if isinstance(elapsed_ms, int) else None
    if touched <= 0 and spent is not None and spent < FAST_MS:
        return "too_fast"
    for item in fields:
        if item.role in ("name", "first_name", "last_name", "phone") and _LINK.search(item.value):
            return "link_in_name"
    return None


def sent_at(raw: object, now: datetime) -> datetime:
    """When the browser first sent this lead (a kept lead sent again says so), if that is
    within the last day; else now."""
    if isinstance(raw, (int, float)) and not isinstance(raw, bool):
        try:
            at = datetime.fromtimestamp(raw / 1000, tz=now.tzinfo)
        except (OverflowError, OSError, ValueError):
            return now
        if now - RESEND_UP_TO <= at <= now + timedelta(minutes=5):
            return min(at, now)
    return now


def resend_ref(host: str, phone: str | None, email: str | None, now: datetime) -> str:
    """The same person, the same site, within half an hour: the same reference."""
    window = int(now.timestamp()) // RESEND_WINDOW_S
    return "web:" + hashlib.sha256(f"{host}|{phone or email}|{window}".encode()).hexdigest()[:40]


def event_id(raw: object) -> str | None:
    """The id the page's own lead event carried, so a platform told twice counts one."""
    return raw if isinstance(raw, str) and _EVENT_ID.fullmatch(raw) else None


def snippet(script_url: str, key: str) -> str:
    return f'<script src="{script_url}" data-key="{key}" async></script>'


# ----- how many leads a site may send --------------------------------------------------


class SiteLimiter:
    """At most ``SITE_LEADS_PER_WINDOW`` leads per site in ``SITE_WINDOW``, per process.

    The per-address limit sits in front (``http/rate_limits.py``); this one stops a form
    that someone scripts from many addresses from filling the desk. A workspace's sites
    that appeared by themselves also share one limit (``allow_site``)."""

    def __init__(self, *, most: int = 5000, clock: Any = time.monotonic) -> None:
        self._seen: OrderedDict[str, deque[float]] = OrderedDict()
        self._most = most
        self._clock = clock

    def allow_site(self, tenant_id: UUID, host: str, *, added: bool) -> bool:
        """One more lead from this site, within its own limit and, for a site nobody added
        by hand, within the limit its workspace's sites like it share."""
        return self.allow(f"{tenant_id}:{host}") and (
            added or self.allow(f"{tenant_id}:", SEEN_SITES_LEADS_PER_WINDOW)
        )

    def allow(self, name: str, most: int = SITE_LEADS_PER_WINDOW) -> bool:
        now = self._clock()
        window = SITE_WINDOW.total_seconds()
        times = self._seen.pop(name, None) or deque()
        while times and now - times[0] > window:
            times.popleft()
        allowed = len(times) < most
        if allowed:
            times.append(now)
        self._seen[name] = times
        while len(self._seen) > self._most:
            self._seen.popitem(last=False)
        return allowed


LIMITER = SiteLimiter()


# ----- the views a manager sees ---------------------------------------------------------


class PageView(BaseModel):
    path: str
    title: str | None
    views: int
    forms: int
    fills: int
    leads: int
    blocked: int
    rate: float | None = Field(description="Form fills per view, 0-1; None without views.")
    last_day: date


class SiteTags(BaseModel):
    """A site's own tracking codes: IDs only, each None until someone enters it."""

    model_config = ConfigDict(extra="forbid")
    meta_pixel: str | None = Field(default=None, max_length=80)
    google_analytics: str | None = Field(default=None, max_length=80)
    google_ads: str | None = Field(default=None, max_length=80)
    google_ads_label: str | None = Field(default=None, max_length=80)
    google_tag_manager: str | None = Field(default=None, max_length=80)
    clarity: str | None = Field(default=None, max_length=80)
    linkedin: str | None = Field(default=None, max_length=80)
    linkedin_conversion: str | None = Field(default=None, max_length=80)


class TagNews(BaseModel):
    """What this site's visits last said of one tag (website_tags.py)."""

    state: Literal["ours", "own", "waits", "blocked"]
    at: datetime | None
    tag_id: str | None
    loaded_at: datetime | None
    lead_at: datetime | None
    twice: bool


class SiteView(BaseModel):
    site_id: UUID
    host: str
    label: str
    status: Status
    platform: str | None
    added: Literal["person", "seen"]
    first_seen_at: datetime | None
    last_seen_at: datetime | None
    last_page: str | None
    last_lead_at: datetime | None
    test: bool
    views: int
    forms: int
    fills: int
    leads: int
    blocked: int
    rate: float | None
    pages: tuple[PageView, ...]
    tags: SiteTags = SiteTags()
    tag_news: dict[str, TagNews] = {}


class Websites(BaseModel):
    on: bool
    # None until a manager starts (Add website): a read never makes the key.
    key: str | None
    script_url: str
    snippet: str | None
    period_days: int
    sites: tuple[SiteView, ...]
    views: int
    leads: int
    rate: float | None
    now: datetime
    # The company's one Meta pixel (set on "Is tracking working?"), used by every site
    # that has none of its own.
    company_pixel: str | None = None


class NewSite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    address: str = Field(min_length=3, max_length=300)


class SiteStatus(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["active", "paused"]


def clean_tags(given: SiteTags) -> dict[str, str]:
    """The IDs as kept, or the plain reason one isn't an ID. ``AW-…/label`` pasted whole, as
    Google shows it, fills both boxes."""
    raw = {name: (getattr(given, name) or "").strip() for name in TAG_SHAPES}
    if "/" in raw["google_ads"]:
        raw["google_ads"], label = raw["google_ads"].split("/", 1)
        # The label pasted with its ID belongs to it; one kept from before does not.
        raw["google_ads_label"] = label or raw["google_ads_label"]
    for name in ("google_analytics", "google_ads", "google_tag_manager"):
        raw[name] = raw[name].upper()
    raw["clarity"] = raw["clarity"].lower()
    found: dict[str, str] = {}
    for name, (shape, words) in TAG_SHAPES.items():
        if not raw[name]:
            continue
        if not shape.fullmatch(raw[name]):
            raise DeskError(422, words)
        found[name] = raw[name]
    if "google_ads_label" in found and "google_ads" not in found:
        raise DeskError(422, "Add the Google Ads ID (AW-…) the label belongs to.")
    if "linkedin_conversion" in found and "linkedin" not in found:
        raise DeskError(422, "Add the LinkedIn partner ID the conversion belongs to.")
    return found


def company_pixel(config: Mapping[str, Any] | None) -> str | None:
    """The company's one Meta pixel: every site without a pixel of its own uses it."""
    website = (config or {}).get("website")
    value = website.get("pixel") if isinstance(website, Mapping) else None
    shape = TAG_SHAPES["meta_pixel"][0]
    return value if isinstance(value, str) and shape.fullmatch(value) else None


def live_tags(config: Mapping[str, Any] | None, host: str) -> dict[str, str]:
    """What the script starts on a site: the site's own IDs over the company's pixel."""
    pixel = company_pixel(config)
    return {**({"meta_pixel": pixel} if pixel else {}), **tags_of(config, host)}


def _forget_changed(before: Mapping[str, Any] | None, website: dict[str, Any]) -> None:
    """Another ID runs on a site now, its own or the company's pixel: what visits said of the
    old one says nothing about the new one."""
    from ac_platform.lead_desk import tracking

    pixels = website.get("pixels")
    if isinstance(pixels, Mapping):
        website["pixels"] = {
            host: tracking.without_ours(said)
            if isinstance(said, Mapping)
            and live_tags(before, host).get("meta_pixel")
            != live_tags({"website": website}, host).get("meta_pixel")
            else said
            for host, said in pixels.items()
        }
    seen = website.get("seen")
    if not isinstance(seen, Mapping):
        return
    kept: dict[str, Any] = {}
    for host, news in seen.items():
        old, new = live_tags(before, host), live_tags({"website": website}, host)
        changed = {kind for name, kind in TAG_NAMES.items() if old.get(name) != new.get(name)}
        kept[host] = {kind: said for kind, said in dict(news).items() if kind not in changed}
    website["seen"] = kept


# What the script says became of the Meta pixel on a page (sx.js): it runs, started by us
# or by the page itself; it waits for the visitor's yes; the address held a phone or email;
# or the browser never got Meta's file.
PIXEL_STATES: Final[frozenset[str]] = frozenset({"ours", "own", "waits", "hides", "blocked"})
# The same news from the same site is written again only after this long.
PIXEL_EVERY: Final[timedelta] = timedelta(minutes=10)
# A page's own pixel was seen telling Meta of a lead this recently: it still does.
OWN_LEADS: Final[timedelta] = timedelta(days=30)


@dataclass(frozen=True, slots=True)
class PixelNews:
    state: str
    pixel_id: str | None  # the page's own pixel, when the page runs one
    leads: bool = False  # it tells Meta of leads too, not only of visits


def pixel_news(raw: object) -> PixelNews | None:
    state = raw.get("s") if isinstance(raw, Mapping) else None
    if not isinstance(raw, Mapping) or not isinstance(state, str) or state not in PIXEL_STATES:
        return None
    given = raw.get("id")
    known = isinstance(given, str) and TAG_SHAPES["meta_pixel"][0].fullmatch(given)
    return PixelNews(
        state, str(given) if known else None, leads=state == "own" and raw.get("l") == 1
    )


def own_pixel_counts(config: Mapping[str, Any] | None, host: str) -> bool:
    """Whether the site's own pixel was seen telling Meta of leads. Most pixels only tell
    of visits: then the lead is ours to tell."""
    website = (config or {}).get("website")
    kept = website.get("pixels") if isinstance(website, Mapping) else None
    mine = kept.get(host) if isinstance(kept, Mapping) else None
    at = mine.get("leads") if isinstance(mine, Mapping) else None
    return isinstance(at, int) and utcnow().timestamp() - at < OWN_LEADS.total_seconds()


async def _note_pixel(db: Any, source: LeadSource, host: str, news: PixelNews) -> None:
    """Keep when each state was last seen on this site, for "Is tracking working?"."""

    def kept(config: Mapping[str, Any] | None) -> dict[str, Any]:
        found = ((config or {}).get("website") or {}).get("pixels") or {}
        return dict(found) if isinstance(found, Mapping) else {}

    def fresh(config: Mapping[str, Any] | None) -> bool:
        mine = kept(config).get(host) or {}
        at = mine.get(news.state)
        return (
            isinstance(at, int)
            and now - at < PIXEL_EVERY.total_seconds()
            and (news.pixel_id is None or mine.get("id") == news.pixel_id)
            and (not news.leads or now - int(mine.get("leads") or 0) < PIXEL_EVERY.total_seconds())
        )

    now = int(utcnow().timestamp())
    if fresh(source.config):
        return
    # Many visitors at once: one writes, the others go on their way.
    held: LeadSource | None = await db.scalar(
        select(LeadSource)
        .where(LeadSource.id == source.id)
        .with_for_update(skip_locked=True)
        .execution_options(populate_existing=True)
    )
    if held is None or fresh(held.config):
        return
    sites = kept(held.config)
    if host not in sites and len(sites) >= 2 * MAX_SITES:
        return
    mine = {**dict(sites.get(host) or {}), news.state: now}
    if news.pixel_id:
        mine["id"] = news.pixel_id
    if news.leads:
        mine["leads"] = now
    website = {**dict((held.config or {})["website"]), "pixels": {**sites, host: mine}}
    held.config = {**(held.config or {}), "website": website}
    await db.flush()


def tags_of(config: Mapping[str, Any] | None, host: str) -> dict[str, str]:
    """A site's own kept IDs, checked again on the way out."""
    website = (config or {}).get("website")
    mine: dict[str, Any] = {}
    for key in ("tags", MORE_TAGS):
        kept = website.get(key) if isinstance(website, Mapping) else None
        part = kept.get(host) if isinstance(kept, Mapping) else None
        mine |= dict(part) if isinstance(part, Mapping) else {}
    return {
        name: mine[name]
        for name, (shape, _) in TAG_SHAPES.items()
        if isinstance(mine.get(name), str) and shape.fullmatch(mine[name])
    }


def _rate(fills: int, views: int) -> float | None:
    return round(min(1.0, fills / views), 4) if views > 0 else None


# ----- the store --------------------------------------------------------------------------


class SiteBook:
    """The organisation's websites, for a signed-in manager."""

    def __init__(self, desk: LeadDesk, *, app_url: str) -> None:
        self.desk = desk
        self.db = desk.db
        self.tenant_id = desk.tenant_id
        self.app_url = app_url.rstrip("/")

    @property
    def script_url(self) -> str:
        return f"{self.app_url}/sx.js"

    async def source(self, *, create: bool) -> LeadSource | None:
        """The organisation's website source (its key), made the first time it's asked for."""
        rows = (
            await self.db.scalars(
                select(LeadSource)
                .where(LeadSource.tenant_id == self.tenant_id, LeadSource.kind == "webhook")
                .order_by(LeadSource.created_at)
            )
        ).all()
        found = next((row for row in rows if (row.config or {}).get("website")), None)
        if found is not None or not create:
            return found
        # Two "Start"s at once: the second waits, then finds the first one's source.
        await self.db.execute(
            text("SELECT pg_advisory_xact_lock(hashtext(:name))"),
            {"name": f"lead-desk-website:{self.tenant_id}"},
        )
        again = await self.source(create=False)
        if again is not None:
            return again
        key = new_key()
        found = LeadSource(
            id=uuid4(),
            tenant_id=self.tenant_id,
            kind="webhook",
            label=SOURCE_LABEL,
            token_sha256=key_hash(key),
            config={"website": {"key": key}},
            active=True,
            received=0,
            created_by_person_id=self.desk.viewer.person_id,
            created_at=self.desk.now,
            updated_at=self.desk.now,
        )
        self.db.add(found)
        await self.db.flush()
        return found

    async def key(self) -> str | None:
        """The organisation's website key, for a manager; None before anyone started."""
        self.desk._require_manager()
        source = await self.source(create=False)
        return str((source.config or {})["website"]["key"]) if source is not None else None

    async def tags_to_test(self, site_id: UUID) -> tuple[str, str | None, dict[str, str]]:
        """For "Test my tags": the page to open, the key to look for, the IDs that start there."""
        self.desk._require_manager()
        site = await self.db.scalar(
            select(LeadSite).where(LeadSite.id == site_id, LeadSite.tenant_id == self.tenant_id)
        )
        if site is None or site.status == "removed":
            raise DeskError(404, "That website isn't connected any more.")
        source = await self.source(create=False)
        config = source.config if source is not None else None
        key = str((config or {})["website"]["key"]) if source is not None else None
        page = site.last_page or ""
        address = page if page.startswith("https://") else f"https://{site.host}/"
        return address, key, live_tags(config, site.host)

    async def read(self) -> Websites:
        from ac_platform.lead_desk.website_tags import news_of  # it reads this module

        self.desk._require_manager()
        source = await self.source(create=False)
        key = str((source.config or {})["website"]["key"]) if source is not None else None
        sites = (
            await self.db.scalars(
                select(LeadSite)
                .where(LeadSite.tenant_id == self.tenant_id, LeadSite.status != "removed")
                .order_by(LeadSite.created_at)
            )
        ).all()
        since = self.desk.now.date() - timedelta(days=PERIOD_DAYS - 1)
        live = [site.id for site in sites]
        per_page = (
            select(
                LeadSitePage.site_id.label("site_id"),
                LeadSitePage.path.label("path"),
                func.max(LeadSitePage.title).label("title"),
                func.sum(LeadSitePage.views).label("views"),
                func.max(LeadSitePage.forms).label("forms"),
                func.sum(LeadSitePage.fills).label("fills"),
                func.sum(LeadSitePage.leads).label("leads"),
                func.sum(LeadSitePage.blocked).label("blocked"),
                func.max(LeadSitePage.day).label("last_day"),
            )
            .where(
                LeadSitePage.tenant_id == self.tenant_id,
                LeadSitePage.site_id.in_(live),
                LeadSitePage.day >= since,
            )
            .group_by(LeadSitePage.site_id, LeadSitePage.path)
            .subquery()
        )
        ranked = select(
            per_page,
            func.row_number()
            .over(
                partition_by=per_page.c.site_id,
                order_by=(
                    per_page.c.leads.desc(),
                    per_page.c.fills.desc(),
                    per_page.c.views.desc(),
                    per_page.c.path,
                ),
            )
            .label("rank"),
        ).subquery()
        totals = (
            {
                site_id: (
                    int(views or 0),
                    int(forms or 0),
                    int(fills or 0),
                    int(leads or 0),
                    int(blocked or 0),
                )
                for site_id, views, forms, fills, leads, blocked in (
                    await self.db.execute(
                        select(
                            per_page.c.site_id,
                            func.sum(per_page.c.views),
                            func.sum(per_page.c.forms),
                            func.sum(per_page.c.fills),
                            func.sum(per_page.c.leads),
                            func.sum(per_page.c.blocked),
                        ).group_by(per_page.c.site_id)
                    )
                ).tuples()
            }
            if live
            else {}
        )
        pages: dict[UUID, list[PageView]] = {}
        rows: Iterable[tuple[Any, ...]] = (
            (
                await self.db.execute(
                    select(
                        ranked.c.site_id,
                        ranked.c.path,
                        ranked.c.title,
                        ranked.c.views,
                        ranked.c.forms,
                        ranked.c.fills,
                        ranked.c.leads,
                        ranked.c.blocked,
                        ranked.c.last_day,
                    )
                    .where(ranked.c.rank <= SHOWN_PAGES)
                    .order_by(ranked.c.site_id, ranked.c.rank)
                )
            ).tuples()
            if live
            else []
        )
        for site_id, path, title, viewed, forms, fills, leads, blocked, last_day in rows:
            pages.setdefault(site_id, []).append(
                PageView(
                    path=path,
                    title=title,
                    views=int(viewed or 0),
                    forms=int(forms or 0),
                    fills=int(fills or 0),
                    leads=int(leads or 0),
                    blocked=int(blocked or 0),
                    rate=_rate(int(fills or 0), int(viewed or 0)),
                    last_day=last_day,
                )
            )
        shown: list[SiteView] = []
        for site in sites:
            views, forms, fills, leads, blocked = totals.get(site.id, (0, 0, 0, 0, 0))
            shown.append(
                SiteView(
                    site_id=site.id,
                    host=site.host,
                    label=site.label,
                    status=site.status,
                    platform=site.platform,
                    added=site.added,
                    first_seen_at=site.first_seen_at,
                    last_seen_at=site.last_seen_at,
                    last_page=site.last_page,
                    last_lead_at=site.last_lead_at,
                    test=is_test_host(site.host),
                    views=views,
                    forms=forms,
                    fills=fills,
                    leads=leads,
                    blocked=blocked,
                    rate=_rate(fills, views),
                    pages=tuple(pages.get(site.id, [])),
                    tags=SiteTags(**tags_of(source.config if source else None, site.host)),
                    tag_news=news_of(source.config if source else None, site.host),
                )
            )
        all_views = sum(site.views for site in shown if not site.test)
        all_fills = sum(site.fills for site in shown if not site.test)
        return Websites(
            on=source is not None and source.active,
            key=key,
            script_url=self.script_url,
            snippet=snippet(self.script_url, key) if key else None,
            period_days=PERIOD_DAYS,
            sites=tuple(shown),
            views=all_views,
            leads=sum(site.leads for site in shown if not site.test),
            rate=_rate(all_fills, all_views),
            now=self.desk.now,
            company_pixel=company_pixel(source.config if source else None),
        )

    async def set_company_pixel(self, pixel: str | None, *, everywhere: bool = False) -> None:
        """One Meta pixel for every site of the company; None takes it off them. A site's
        own pixel stays its own, unless the manager asked for one ``everywhere``."""
        self.desk._require_manager()
        given = (pixel or "").strip()
        shape, words = TAG_SHAPES["meta_pixel"]
        if given and not shape.fullmatch(given):
            raise DeskError(422, words)
        source = await self._locked_source()
        website = {k: v for k, v in dict((source.config or {})["website"]).items() if k != "pixel"}
        if given:
            website["pixel"] = given
        if given and everywhere:
            website["tags"] = {
                host: {k: v for k, v in dict(tags).items() if k != "meta_pixel"}
                for host, tags in dict(website.get("tags") or {}).items()
            }
        _forget_changed(source.config, website)
        source.config = {**(source.config or {}), "website": website}
        source.updated_at = self.desk.now
        await self.db.flush()

    async def _site(self, site_id: UUID) -> LeadSite:
        self.desk._require_manager()
        site = await self.db.scalar(
            select(LeadSite)
            .where(LeadSite.id == site_id, LeadSite.tenant_id == self.tenant_id)
            .with_for_update()
        )
        if site is None or site.status == "removed":
            raise DeskError(404, "That website isn't connected any more.")
        return site

    async def add(self, command: NewSite) -> UUID:
        """A site named before its first visit (it shows as waiting), or one removed earlier
        and added back."""
        self.desk._require_manager()
        host = normalise_host(command.address)
        if host is None:
            raise DeskError(422, "Type the website's address, like yourbusiness.com.")
        await self.source(create=True)
        site = await self.db.scalar(
            select(LeadSite)
            .where(LeadSite.tenant_id == self.tenant_id, LeadSite.host == host)
            .with_for_update()
        )
        room = await _count(self.db, self.tenant_id, "person") < MAX_SITES
        if site is None:
            if not room:
                raise DeskError(422, f"A workspace can connect up to {MAX_SITES} websites.")
            site = _new_site(self.tenant_id, host, added="person", now=self.desk.now)
            site.created_by_person_id = self.desk.viewer.person_id
            self.db.add(site)
        else:
            if site.status == "removed":
                site.status = "active"
                site.updated_at = self.desk.now
            if site.added != "person" and room:
                # It had appeared by itself; a manager named it now.
                site.added = "person"
                site.created_by_person_id = self.desk.viewer.person_id
                site.updated_at = self.desk.now
        await self.db.flush()
        return site.id

    async def set_status(self, site_id: UUID, status: Literal["active", "paused"]) -> None:
        site = await self._site(site_id)
        site.status = status
        site.updated_at = self.desk.now
        await self.db.flush()

    async def _locked_source(self) -> LeadSource:
        """The website source, held until this change is in: its config keeps the key and
        every site's tracking codes, and two changes at once must not undo each other."""
        made = await self.source(create=True)
        assert made is not None
        held: LeadSource | None = await self.db.scalar(
            select(LeadSource)
            .where(LeadSource.id == made.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        assert held is not None
        return held

    async def set_tags(self, site_id: UUID, given: SiteTags) -> None:
        """This site's tracking codes: the ones named change, an empty one is taken off. The
        rest stay, so two people who each change another tag keep both."""
        site = await self._site(site_id)
        source = await self._locked_source()
        website = dict((source.config or {})["website"])
        before = tags_of(source.config, site.host)
        said = given.model_dump(exclude_unset=True)
        rest = {name: value for name, value in before.items() if name not in said}
        for name, part in TAG_PARTS.items():
            if name in said and (said[name] or "").strip().upper() != before.get(name):
                rest.pop(part, None)
        tags = clean_tags(SiteTags(**{**rest, **said}))
        for key in ("tags", MORE_TAGS):
            kept = {k: v for k, v in dict(website.get(key) or {}).items() if k != site.host}
            mine = {k: v for k, v in tags.items() if (k in LATER_TAGS) == (key == MORE_TAGS)}
            if mine:
                kept[site.host] = mine
            website[key] = kept
        _forget_changed(source.config, website)
        source.config = {**(source.config or {}), "website": website}
        source.updated_at = self.desk.now
        await self.db.flush()

    async def remove(self, site_id: UUID) -> None:
        site = await self._site(site_id)
        site.status = "removed"
        site.updated_at = self.desk.now
        await self.db.flush()

    async def test_lead(self, site_id: UUID, *, command_id: UUID) -> UUID | None:
        """A fictional visitor's form from this site, filed the way a visitor's is but as
        test data (Leads → Test leads), so a manager sees how website leads arrive."""
        site = await self._site(site_id)
        stamp = self.desk.now.strftime("%H%M%S")
        fields = [
            FormField("Full name", f"Website test {stamp}", "name"),
            FormField("Email", f"website-test-{stamp}@example.com", "email"),
            FormField("Message", "A test from the Websites card in Sales XRay.", "message"),
        ]
        attribution = {
            "utm_source": "sales-xray",
            "utm_medium": "test",
            "utm_campaign": "website-test",
            "page_url": f"https://{site.host}/",
        }
        record, mapping = record_of(
            fields,
            attribution=attribution,
            website={"host": site.host, "path": "/", "form": "Test", "test": True},
            host=site.host,
        )
        lead, _ = await self.desk.ingest(
            record,
            source="webhook",
            source_label=f"{SOURCE_LABEL} · {site.label}"[:120],
            source_ref=f"web-test:{command_id}",
            mapping=mapping,
            actor=self.desk.viewer.person_id,
            test_data=True,
            kind="website",
            command_id=command_id,
        )
        await self.db.flush()
        return lead.id if lead is not None else None

    async def rotate(self) -> None:
        self.desk._require_manager()
        source = await self._locked_source()
        key = new_key()
        source.token_sha256 = key_hash(key)
        website = dict((source.config or {}).get("website") or {})
        source.config = {**(source.config or {}), "website": {**website, "key": key}}
        source.updated_at = self.desk.now
        await self.db.flush()


async def _count(db: Any, tenant_id: UUID, added: Literal["person", "seen"]) -> int:
    """How many of its sites people added, or appeared by themselves: each kind has
    ``MAX_SITES`` places of its own, so a manager's sites always have theirs."""
    return int(
        await db.scalar(
            select(func.count()).where(
                LeadSite.tenant_id == tenant_id,
                LeadSite.status != "removed",
                LeadSite.added == added,
            )
        )
        or 0
    )


def _new_site(tenant_id: UUID, host: str, *, added: str, now: datetime) -> LeadSite:
    return LeadSite(
        id=uuid4(),
        tenant_id=tenant_id,
        host=host,
        label=host[:120],
        status="active",
        platform=None,
        added=added,
        first_seen_at=None,
        last_seen_at=None,
        last_page=None,
        leads=0,
        last_lead_at=None,
        created_by_person_id=None,
        created_at=now,
        updated_at=now,
    )


# ----- what the script sends (no session: the public key names the organisation) --------


@dataclass(frozen=True, slots=True)
class Visit:
    """A hello or a form fill, as read from the script's body and the request."""

    key: str
    host: str
    path: str
    page: str | None
    title: str | None


def read_visit(body: Mapping[str, Any], origin: str | None) -> Visit:
    key = str(body.get("k") or "")
    if not KEY_PATTERN.fullmatch(key):
        raise WebsiteError(401, "This website line has no Sales XRay key.")
    url = body.get("u")
    host = normalise_host(url)
    if host is None:
        raise WebsiteError(422, "Send the page's address.")
    if origin_host(origin) != host:
        # A browser always names the page it sends from; a mismatch is someone else's page.
        raise WebsiteError(403, "This page isn't the one the form is on.")
    return Visit(
        key=key,
        host=host,
        path=page_path(url),
        page=page_address(url),
        title=_text(body.get("t"), 200),
    )


async def _source_for(db: Any, key: str) -> LeadSource:
    source: LeadSource | None = await db.scalar(
        select(LeadSource).where(
            LeadSource.token_sha256 == key_hash(key), LeadSource.kind == "webhook"
        )
    )
    if source is None or not (source.config or {}).get("website"):
        raise WebsiteError(401, "This website line's key isn't in use any more.")
    if not source.active:
        raise WebsiteError(403, "Website leads are switched off in Sales XRay.")
    return source


async def _site_for(db: Any, source: LeadSource, host: str, now: datetime) -> LeadSite | None:
    """The site, added the first time it says hello (None when the places for sites that
    appear by themselves are taken; a manager can still add it)."""
    site: LeadSite | None = await db.scalar(
        select(LeadSite).where(LeadSite.tenant_id == source.tenant_id, LeadSite.host == host)
    )
    if site is not None:
        return site
    if await _count(db, source.tenant_id, "seen") >= MAX_SITES:
        return None
    # Two first hellos at once: one row; the other finds it.
    await db.execute(
        insert(LeadSite)
        .values(
            id=uuid4(),
            tenant_id=source.tenant_id,
            host=host,
            label=host[:120],
            status="active",
            added="seen",
            leads=0,
            created_at=now,
            updated_at=now,
        )
        .on_conflict_do_nothing(index_elements=["tenant_id", "host"])
    )
    found: LeadSite | None = await db.scalar(
        select(LeadSite).where(LeadSite.tenant_id == source.tenant_id, LeadSite.host == host)
    )
    return found


async def _count_page(
    db: Any,
    site: LeadSite,
    path: str,
    *,
    day: date,
    now: datetime,
    title: str | None = None,
    views: int = 0,
    forms: int = 0,
    fills: int = 0,
    leads: int = 0,
    blocked: int = 0,
) -> None:
    """Add to one page's counters for the day. A site's 300th new page of the day and later
    ones count under "(other pages)", so a bot's made-up addresses can't fill the table."""
    exists = await db.scalar(
        select(func.count()).where(
            LeadSitePage.site_id == site.id, LeadSitePage.day == day, LeadSitePage.path == path
        )
    )
    if not exists:
        today = await db.scalar(
            select(func.count()).where(LeadSitePage.site_id == site.id, LeadSitePage.day == day)
        )
        if int(today or 0) >= MAX_PAGES_A_DAY:
            path, title = OTHER_PAGES, None
    statement = insert(LeadSitePage).values(
        site_id=site.id,
        day=day,
        path=path,
        tenant_id=site.tenant_id,
        title=title,
        views=views,
        forms=forms,
        fills=fills,
        leads=leads,
        blocked=blocked,
        updated_at=now,
    )
    table = LeadSitePage.__table__.c
    await db.execute(
        statement.on_conflict_do_update(
            index_elements=["site_id", "day", "path"],
            set_={
                "title": func.coalesce(statement.excluded.title, table.title),
                "views": table.views + statement.excluded.views,
                "forms": func.greatest(table.forms, statement.excluded.forms),
                "fills": table.fills + statement.excluded.fills,
                "leads": table.leads + statement.excluded.leads,
                "blocked": table.blocked + statement.excluded.blocked,
                "updated_at": statement.excluded.updated_at,
            },
        )
    )


@dataclass(frozen=True, slots=True)
class Greeting:
    """What the script hears back: the site's state ("active", "paused", "removed", "full")
    and, for an active site whose owner entered them, its tracking codes."""

    state: str
    tags: dict[str, str]


async def hello(db: Any, body: Mapping[str, Any], origin: str | None) -> Greeting:
    """A page with the line was opened: the site is seen, the page counted."""
    visit = read_visit(body, origin)
    source = await _source_for(db, visit.key)
    now = utcnow()
    site = await _site_for(db, source, visit.host, now)
    if site is None:
        return Greeting("full", {})
    if site.status == "removed":
        return Greeting("removed", {})
    news = pixel_news(body.get("px"))
    if news is not None:
        # The page says what became of the pixel; it was counted when it said hello.
        if site.status == "active":
            await _note_pixel(db, source, site.host, news)
        return Greeting(site.status, {})
    forms = body.get("f")
    forms = min(forms, 50) if isinstance(forms, int) and forms >= 0 else 0
    platform = platform_of(body.get("p"))
    if (
        site.last_seen_at is None
        or now - site.last_seen_at >= SEEN_EVERY
        or (platform is not None and platform != site.platform)
    ):
        # One statement, so two pages opened at once can't undo each other.
        await db.execute(
            update(LeadSite)
            .where(LeadSite.id == site.id)
            .values(
                first_seen_at=func.coalesce(LeadSite.first_seen_at, now),
                last_seen_at=now,
                last_page=visit.page,
                platform=func.coalesce(platform, LeadSite.platform),
                updated_at=now,
            )
        )
    await _count_page(
        db, site, visit.path, day=now.date(), now=now, title=visit.title, views=1, forms=forms
    )
    await db.flush()
    tags = live_tags(source.config, site.host) if site.status == "active" else {}
    return Greeting(site.status, {TAG_NAMES[name]: value for name, value in tags.items()})


@dataclass(frozen=True, slots=True)
class Filed:
    outcome: str  # created | repeat | known | blocked | paused | removed | no_contact | full
    lead_id: UUID | None = None
    reason: str | None = None


async def file_lead(
    db: Any, body: Mapping[str, Any], origin: str | None, *, limiter: SiteLimiter = LIMITER
) -> Filed:
    """A visitor sent a lead form: one lead, stamped with its page and where it came from.
    A workspace with all its site slots taken still gets the lead; only the site's row and
    counters wait for a slot."""
    visit = read_visit(body, origin)
    source = await _source_for(db, visit.key)
    now = utcnow()
    site = await _site_for(db, source, visit.host, now)
    if site is not None and site.status != "active":
        return Filed(site.status)
    fields = clean_fields(body.get("fields"))
    reason = bot_reason(
        fields,
        webdriver=body.get("wd"),
        interactions=body.get("it"),
        elapsed_ms=body.get("ms"),
        trap=body.get("hp"),
    )
    day = now.date()
    if reason is not None:
        if site is not None:
            await _count_page(db, site, visit.path, day=day, now=now, blocked=1)
        return Filed("blocked", reason=reason)
    if not limiter.allow_site(
        source.tenant_id, visit.host, added=site is not None and site.added == "person"
    ):
        raise WebsiteError(429, "Too many leads from this website just now. Try again soon.")
    desk = LeadDesk(
        db,
        Viewer(
            person_id=source.created_by_person_id,
            tenant_id=source.tenant_id,
            role="system",
            name=SOURCE_LABEL,
        ),
    )
    _, config = await desk.settings()
    contact = contact_of(fields, config["default_country"])
    if contact.phone is None and contact.email is None:
        return Filed("no_contact")
    attribution = clean_attribution(body.get("a"), page=visit.page, title=visit.title)
    website: dict[str, Any] = {
        "host": visit.host,
        "path": visit.path,
        "form": _text(body.get("form"), 120),
        "platform": platform_of(body.get("p")),
        "user_agent": _text(body.get("ua"), 300),
    }
    shared = event_id(body.get("eid"))
    if shared is not None:
        website["event_id"] = shared
    # Does a pixel of the page's own tell Meta of its leads (then Meta must not hear this
    # one's first event twice), and did the visitor say no to ads on this site (then
    # nobody hears it)?
    news = pixel_news(body.get("px"))
    if (
        news is not None
        and news.state == "own"
        and (news.leads or own_pixel_counts(source.config, visit.host))
    ):
        website["pixel"] = "own"
        if news.pixel_id:
            website["pixel_id"] = news.pixel_id
    if body.get("cs") == "no":
        website["ads_consent"] = "denied"
    record, mapping = record_of(fields, attribution=attribution, website=website, host=visit.host)
    # The lead takes the phone and email the contact check chose, not just the first marked.
    for name, label in (("phone", contact.phone_label), ("email", contact.email_label)):
        if label is not None:
            mapping[name] = label
        else:
            mapping.pop(name, None)
    label = site.label if site is not None else visit.host[:120]
    try:
        lead, outcome = await desk.ingest(
            record,
            source="webhook",
            source_label=f"{SOURCE_LABEL} · {label}"[:120],
            source_ref=resend_ref(
                visit.host, contact.phone, contact.email, sent_at(body.get("at"), now)
            ),
            mapping=mapping,
            actor=None,
            test_data=is_test_host(visit.host),
            pipeline=await purposes_write.from_form(desk, record),
            kind="website",
        )
    except CaptureError as error:
        raise WebsiteError(422, str(error)) from None
    if lead is not None and body.get("cs") == "no" and not refused(lead.payload):
        # Somebody we know says no now: the no holds for all of their lead's stages.
        await db.flush()
        await db.refresh(lead, with_for_update=True)
        said = lead.payload.get("website") if isinstance(lead.payload, Mapping) else None
        lead.payload = {
            **dict(lead.payload or {}),
            "website": {
                **(dict(said) if isinstance(said, Mapping) else {}),
                "ads_consent": "denied",
            },
        }
    created = outcome == "created"
    if outcome in ("created", "repeat"):
        # Single statements, so two leads at once both count.
        await db.execute(
            update(LeadSource)
            .where(LeadSource.id == source.id)
            .values(received=LeadSource.received + 1, last_received_at=now)
        )
        if site is not None:
            await db.execute(
                update(LeadSite)
                .where(LeadSite.id == site.id)
                .values(
                    leads=LeadSite.leads + (1 if created else 0),
                    last_lead_at=now,
                    first_seen_at=func.coalesce(LeadSite.first_seen_at, now),
                    last_seen_at=now,
                    updated_at=now,
                )
            )
            await _count_page(
                db, site, visit.path, day=day, now=now, fills=1, leads=1 if created else 0
            )
    await db.flush()
    return Filed(outcome, lead.id if lead is not None else None)
