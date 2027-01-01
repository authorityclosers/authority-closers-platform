"""Things to send: what a company sends again and again, ready for one tap.

- The shelf starts with what the company's trade usually sends (``thing_starters``) and with
  what the company told us already: its work hours, its website, its Instagram. The answers
  people ask for are the questions of the AI replies: one list, in one place.
- It lies in the workspace's settings (``things``); a file lies in the WhatsApp files. Only what
  a manager changed is written down. Nothing is ever removed: a thing is put away and comes back.
- A thing that misses its one part (the file, the link, the words) is never offered and never
  sent. How to pay goes only when a person picks it: never on a button, never from the AI.
- Sending names a thing by its id. What the customer gets is put together here, checked against
  WhatsApp's own limits, and refused when it is no longer what the person saw.
"""

from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Any, Final, Literal
from urllib.parse import quote_plus, unquote, urlsplit
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk.ai_replies import intent
from ac_platform.lead_desk.ai_replies import rules as ai_rules
from ac_platform.lead_desk.company_profile import profile
from ac_platform.lead_desk.models import LeadSite, LeadSocialAccount, LeadWhatsAppMedia
from ac_platform.lead_desk.products import catalogue
from ac_platform.lead_desk.store import DeskError, LeadDesk
from ac_platform.lead_desk.whatsapp import media as files
from ac_platform.lead_desk.whatsapp import thing_starters as starters

KEY: Final = "things"
# The settings row is read on nearly every request.
MOST_BYTES: Final = 16_000
MOST: Final = 24
# A name has to fit a WhatsApp button.
NAME_LIMIT: Final = 20
WORDS_LIMIT: Final = 300
TEXT_LIMIT: Final = 700
LINK_LIMIT: Final = 500
ADDRESS_LIMIT: Final = 300
# WhatsApp's own limits for a message with answers to tap.
MOST_BUTTONS: Final = 3
MOST_ROWS: Final = 10
ROW_LIMIT: Final = 24
LINE_LIMIT: Final = 72
BODY_LIMIT: Final = 1024
OPEN_WORDS: Final = "See the list"

Kind = Literal["file", "link", "place", "text"]
State = Literal["ready", "missing", "off"]
OWN_KINDS: Final[tuple[Kind, ...]] = ("file", "link", "text")
KINDS: Final[dict[str, Kind]] = {
    "price_list": "file",
    "brochure": "file",
    "picture": "file",
    "video": "file",
    "place": "place",
    "hours": "text",
    "website": "link",
    "instagram": "link",
    "reviews": "link",
    "booking": "link",
    "pay": "text",
}
PERSON_ONLY: Final[frozenset[str]] = frozenset({"pay"})
# Which files fit where; a price list may be a picture of one.
TAKES: Final[dict[str, tuple[str, ...]]] = {
    "price_list": ("document", "image"),
    "brochure": ("document", "image"),
    "picture": ("image",),
    "video": ("video",),
}
FILE_WORDS: Final[dict[tuple[str, ...], str]] = {
    ("document", "image"): "This takes a PDF or a picture.",
    ("image",): "This takes a picture: JPEG or PNG.",
    ("video",): "This takes a video: MP4, up to 16 MB.",
}
CHANGED: Final = "This was changed just now. Look at it again."
GONE: Final = "This isn't ready to send any more. Pick something else."
_ID: Final = re.compile(r"^(?:own|ask)_[0-9a-f]{12}$")
_URL: Final = re.compile(r"https?://[^\s<>\"]+", re.IGNORECASE)
_AT: Final = re.compile(r"!3d(-?\d{1,2}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)")
_LOOSE: Final = re.compile(
    r"(?:/@|[?&](?:q|query|ll|destination|center)=(?:loc:)?)"
    r"(-?\d{1,2}\.\d+),\s*(-?\d{1,3}\.\d+)"
)
THING: Final = "thing:"
SAY: Final = "say:"


def letters(value: str) -> int:
    """As WhatsApp and the browser count: an emoji is two."""
    return len(value.encode("utf-16-le")) // 2


def _line(value: Any) -> str:
    return " ".join(str(value or "").split())


def _text(value: Any) -> str:
    """Words over several lines: no space at the ends, never two empty lines."""
    rows = [" ".join(row.split()) for row in str(value or "").splitlines()]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(rows)).strip()


# ----- one thing ------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Place:
    address: str = ""
    link: str = ""
    latitude: float | None = None
    longitude: float | None = None

    @property
    def pinned(self) -> bool:
        return self.latitude is not None and self.longitude is not None

    @property
    def url(self) -> str:
        """The link that opens it in maps, whatever we know of it."""
        if self.link:
            return self.link
        asked = f"{self.latitude},{self.longitude}" if self.pinned else self.address
        return f"https://www.google.com/maps/search/?api=1&query={quote_plus(asked)}"


@dataclass(frozen=True, slots=True)
class Thing:
    id: str
    kind: Kind
    name: str
    words: str = ""
    off: bool = False
    media: LeadWhatsAppMedia | None = None
    url: str = ""
    place: Place | None = None
    text: str = ""
    # Where it came from when nobody typed it: "hours", "website", "instagram".
    known: str | None = None
    question: bool = False
    # What a pin on the map is called.
    title: str = ""

    @property
    def state(self) -> State:
        if self.off:
            return "off"
        return "ready" if self.media or self.url or self.place or self.text else "missing"

    @property
    def ready(self) -> bool:
        return self.state == "ready"

    @property
    def own(self) -> bool:
        return self.id.startswith("own_")

    @property
    def product(self) -> bool:
        """One of the company's products (``products``), read from there each time."""
        return is_product(self.id)

    @property
    def person_only(self) -> bool:
        return self.id in PERSON_ONLY

    @property
    def fixed(self) -> str:
        """The part nobody changes while sending: the link, the hours, the answer."""
        if self.place is not None:
            return "\n".join(part for part in (self.place.address, self.place.url) if part)
        return self.url or self.text

    @property
    def mark(self) -> str:
        """Changes whenever the customer would get something else."""
        pin = self.place and [self.place.latitude, self.place.longitude]
        told = [self.name, self.words, self.fixed, self.media and str(self.media.id), pin]
        return hashlib.sha256(json.dumps(told).encode()).hexdigest()[:16]


@dataclass(frozen=True, slots=True)
class Shelf:
    things: tuple[Thing, ...]
    questions: tuple[Thing, ...]
    # Questions buyers of this trade ask that nobody answered yet.
    open_questions: tuple[str, ...]
    # The products this moment is about: the one being sent, or those a customer asks about.
    # They are never all here: a company may have hundreds.
    products: tuple[Thing, ...] = ()
    # Whether the AI may put those products forward (``with_products``).
    puts_products: bool = False

    def get(self, thing_id: str) -> Thing | None:
        known = (*self.things, *self.questions, *self.products)
        return next((one for one in known if one.id == thing_id), None)

    @property
    def ready(self) -> tuple[Thing, ...]:
        return tuple(one for one in (*self.things, *self.questions) if one.ready)

    @property
    def offered(self) -> tuple[Thing, ...]:
        """What may stand on a button and what the AI may put forward."""
        products = self.products if self.puts_products else ()
        return tuple(one for one in (*self.things, *products) if one.ready and not one.person_only)


def question_id(question: str) -> str:
    return f"ask_{hashlib.sha256(_line(question).casefold().encode()).hexdigest()[:12]}"


def stored(config: Mapping[str, Any]) -> dict[str, dict[str, Any]]:
    """What managers wrote down, by id; anything unknown is left out."""
    raw = config.get(KEY)
    found: dict[str, dict[str, Any]] = {}
    for one in raw if isinstance(raw, list) else []:
        if not isinstance(one, Mapping):
            continue
        thing_id = str(one.get("id") or "")
        own = bool(_ID.fullmatch(thing_id)) and one.get("kind") in OWN_KINDS
        if thing_id in KINDS or own:
            found[thing_id] = dict(one)
    return found


def files_off(config: Mapping[str, Any]) -> frozenset[UUID]:
    """The files of things that are switched off, and of none that is on: nobody picks them in a
    chat until their thing is on again. A file that belongs to no thing is never here."""
    on: set[UUID] = set()
    off: set[UUID] = set()
    for mine in stored(config).values():
        if (file := _uuid(mine.get("media_id"))) is not None:
            (off if mine.get("off") is True else on).add(file)
    return frozenset(off - on)


def _place(raw: Any) -> Place | None:
    if not isinstance(raw, Mapping):
        return None
    at = raw.get("lat"), raw.get("lng")
    pinned = all(isinstance(one, int | float) and not isinstance(one, bool) for one in at)
    place = Place(
        address=str(raw.get("address") or ""),
        link=str(raw.get("link") or ""),
        latitude=float(at[0]) if pinned and at[0] is not None else None,
        longitude=float(at[1]) if pinned and at[1] is not None else None,
    )
    return place if place.pinned or place.address or place.link else None


def _uuid(value: Any) -> UUID | None:
    try:
        return UUID(str(value)) if value else None
    except ValueError:
        return None


def build(
    config: Mapping[str, Any],
    media: Mapping[UUID, LeadWhatsAppMedia],
    known: Mapping[str, str],
) -> Shelf:
    """The shelf as it stands: ``media`` the files not put away, ``known`` what the company
    told us elsewhere (its hours, website and Instagram)."""
    kept = stored(config)
    found = profile.standing(config).trade
    trade = found.id if found is not None else None
    ai = ai_rules.read(config)
    things = []
    for thing_id in (*starters.SLOTS, *(one for one in kept if one not in KINDS)):
        mine = kept.get(thing_id, {})
        kind: Kind = KINDS.get(thing_id) or mine["kind"]
        name = _line(mine.get("name")) or starters.name(thing_id, trade)
        words = (
            str(mine["words"])
            if isinstance(mine.get("words"), str)
            else starters.words(thing_id, name)
        )
        thing = Thing(id=thing_id, kind=kind, name=name, words=words, off=mine.get("off") is True)
        if kind == "file":
            row = media.get(_uuid(mine.get("media_id")) or UUID(int=0))
            thing = replace(thing, media=row)
        elif kind == "place":
            title = _line(ai.business_name) or name
            thing = replace(thing, place=_place(mine.get("place")), title=title)
        else:
            typed = str(mine.get("url" if kind == "link" else "text") or "")
            value = typed or known.get(thing_id, "")
            thing = replace(
                thing,
                url=value if kind == "link" else "",
                text=value if kind == "text" else "",
                known=thing_id if value and not typed else None,
            )
        things.append(thing)
    questions = tuple(
        Thing(id=question_id(q), kind="text", name=_line(q), text=a.strip(), question=True)
        for q, a in ai.faqs
    )
    answered = {one.id for one in questions}
    return Shelf(
        things=tuple(things),
        questions=tuple({one.id: one for one in questions}.values()),
        open_questions=tuple(
            q for q in starters.questions(trade) if question_id(q) not in answered
        ),
    )


# ----- what the company told us already -------------------------------------------------


_days = work_hours.days_words
hours_words = work_hours.customer_words


async def load(db: AsyncSession, tenant_id: UUID, config: Mapping[str, Any], now: Any) -> Shelf:
    wanted = {one for mine in stored(config).values() if (one := _uuid(mine.get("media_id")))}
    media = (
        {
            row.id: row
            for row in await db.scalars(
                select(LeadWhatsAppMedia).where(
                    LeadWhatsAppMedia.tenant_id == tenant_id,
                    LeadWhatsAppMedia.id.in_(wanted),
                    LeadWhatsAppMedia.archived_at.is_(None),
                )
            )
        }
        if wanted
        else {}
    )
    host = await db.scalar(
        select(LeadSite.host)
        .where(LeadSite.tenant_id == tenant_id, LeadSite.status == "active")
        .order_by(LeadSite.leads.desc(), LeadSite.created_at)
        .limit(1)
    )
    page = await db.scalar(
        select(LeadSocialAccount.ig_username)
        .where(
            LeadSocialAccount.tenant_id == tenant_id,
            LeadSocialAccount.status == "active",
            LeadSocialAccount.ig_username.is_not(None),
        )
        .order_by(LeadSocialAccount.created_at)
        .limit(1)
    )
    known = {
        "hours": hours_words(config, now.astimezone(work_hours.IST).date()),
        "website": f"https://{host}" if host else "",
        "instagram": f"https://www.instagram.com/{page}" if page else "",
    }
    return build(config, media, known)


async def shelf(desk: LeadDesk, thing_id: str | None = None, *, prices: bool = True) -> Shelf:
    """The shelf; with the product of that id on it, when ``thing_id`` is one. ``prices``: with
    its prices in the words."""
    _, config = await desk.settings()
    now = await load(desk.db, desk.tenant_id, config, desk.now)
    if thing_id is None or not is_product(thing_id):
        return now
    wanted = thing_id.removeprefix(catalogue.PREFIX)
    products = [one for one in catalogue.read(config) if one.id == wanted and one.selling]
    return await with_products(desk.db, desk.tenant_id, now, products, prices=prices)


async def with_products(
    db: AsyncSession,
    tenant_id: UUID,
    now: Shelf,
    products: Sequence[catalogue.Product],
    *,
    prices: bool,
    put: bool = False,
) -> Shelf:
    """The same shelf with these products on it. ``prices``: their prices go along in the words.
    ``put``: the AI may put them forward."""
    wanted = {one.picture for one in products if one.picture is not None}
    pictures = (
        {
            row.id: row
            for row in await db.scalars(
                select(LeadWhatsAppMedia).where(
                    LeadWhatsAppMedia.tenant_id == tenant_id, LeadWhatsAppMedia.id.in_(wanted)
                )
            )
        }
        if wanted
        else {}
    )
    found = tuple(
        as_thing(one, pictures.get(one.picture) if one.picture else None, prices=prices)
        for one in products
    )
    return replace(now, products=found, puts_products=put)


def is_product(thing_id: str | None) -> bool:
    return thing_id is not None and thing_id.startswith(catalogue.PREFIX)


def as_thing(one: catalogue.Product, picture: LeadWhatsAppMedia | None, *, prices: bool) -> Thing:
    """A product as something to send: its picture with its words, else its page, else words."""
    words = catalogue.message(one, prices=prices)
    thing = Thing(id=f"{catalogue.PREFIX}{one.id}", kind="text", name=one.name)
    if picture is not None:
        words = "\n".join(part for part in (words, one.link) if part)
        return replace(thing, kind="file", media=picture, words=words)
    if one.link:
        return replace(thing, kind="link", url=one.link, words=words)
    return replace(thing, text=words)


# ----- filling it -----------------------------------------------------------------------


def link(value: str, thing_id: str = "") -> str:
    """A web address as people paste it, made whole; refused when it is none."""
    said = _line(value)
    # A name alone: "@fictional.homes"; without the "@" a point makes it an address.
    if thing_id == "instagram" and re.fullmatch(r"@[A-Za-z0-9._]{1,30}|[A-Za-z0-9_]{1,30}", said):
        return f"https://www.instagram.com/{said.removeprefix('@')}"
    found = _URL.search(said)
    # A comma or a full stop after it belongs to the sentence it was pasted with.
    whole = (found.group(0) if found else said).rstrip(".,;:!?")
    if "://" not in whole:
        whole = f"https://{whole}"
    try:
        parts = urlsplit(whole)
        host = parts.hostname or ""
    except ValueError:
        host, parts = "", urlsplit("")
    good = (
        parts.scheme.casefold() in ("http", "https")
        and "." in host.strip(".")
        and " " not in whole
        and parts.username is None
    )
    if not good:
        raise DeskError(422, "That isn't a web address. Paste the whole link.")
    if letters(whole) > LINK_LIMIT:
        raise DeskError(422, "This link is too long. Paste a shorter one.")
    return whole


def place(value: str) -> dict[str, Any]:
    """What was pasted for the place: a maps link (with a pin where it holds one), an address, or
    both, as a phone's maps app shares them."""
    said = _text(value)
    found = _URL.search(said)
    kept: dict[str, Any] = {}
    if found is not None:
        kept["link"] = link(found.group(0))
        whole = unquote(kept["link"])
        at = _AT.search(whole) or _LOOSE.search(whole)
        if at is not None:
            north, east = float(at.group(1)), float(at.group(2))
            if abs(north) <= 90 and abs(east) <= 180:
                kept |= {"lat": north, "lng": east}
    address = _line(_URL.sub(" ", said))
    if letters(address) > ADDRESS_LIMIT:
        raise DeskError(422, f"Keep the address under {ADDRESS_LIMIT} letters.")
    if address:
        kept["address"] = address
    if not kept:
        raise DeskError(422, "Paste the maps link, or write the address.")
    return kept


@dataclass(frozen=True, slots=True)
class Change:
    """What a manager changes on one thing; None leaves it as it is."""

    name: str | None = None
    words: str | None = None
    media_id: UUID | None = None
    link: str | None = None
    place: str | None = None
    text: str | None = None
    on: bool | None = None
    # What stood on their screen (``Thing.mark``).
    seen: str | None = None


def _named(now: Shelf, thing_id: str, value: str) -> str:
    name = _line(value)
    if not name:
        raise DeskError(422, "Give it a name.")
    if letters(name) > NAME_LIMIT:
        raise DeskError(
            422, f"Keep the name to {NAME_LIMIT} letters, so it fits a WhatsApp button."
        )
    if says_stop(name):
        raise DeskError(422, "This name would stop your messages to them. Use another one.")
    if any(one.id != thing_id and one.name.casefold() == name.casefold() for one in now.things):
        raise DeskError(409, "You have something with this name already.")
    return name


async def _file(desk: LeadDesk, thing_id: str, media_id: UUID) -> str:
    row = await files.one(desk.db, desk.tenant_id, media_id)
    takes = TAKES.get(thing_id)
    if takes is not None and row.kind not in takes:
        raise DeskError(422, FILE_WORDS[takes])
    return str(row.id)


async def _changed(
    desk: LeadDesk, now: Shelf, thing_id: str, kind: Kind, mine: dict[str, Any], change: Change
) -> dict[str, Any]:
    if change.name is not None:
        mine["name"] = _named(now, thing_id, change.name)
    if change.words is not None:
        words = _text(change.words)
        if letters(words) > WORDS_LIMIT:
            raise DeskError(422, f"Keep the words under {WORDS_LIMIT} letters.")
        mine["words"] = words
    if change.media_id is not None and kind == "file":
        mine["media_id"] = await _file(desk, thing_id, change.media_id)
    if change.link is not None and kind == "link":
        if change.link.strip():
            mine["url"] = link(change.link, thing_id)
        else:
            mine.pop("url", None)
    if change.place is not None and kind == "place":
        if change.place.strip():
            mine["place"] = place(change.place)
        else:
            mine.pop("place", None)
    if change.text is not None and kind == "text":
        words = _text(change.text)
        if letters(words) > TEXT_LIMIT:
            raise DeskError(422, f"Keep it under {TEXT_LIMIT} letters.")
        if words:
            mine["text"] = words
        else:
            mine.pop("text", None)
    if change.on is not None:
        if change.on:
            mine.pop("off", None)
        else:
            mine["off"] = True
    return mine


async def _write(desk: LeadDesk, row: Any, kept: Mapping[str, dict[str, Any]]) -> Shelf:
    value = [{**one, "id": thing_id} for thing_id, one in kept.items()]
    if len(json.dumps(value, ensure_ascii=False).encode()) > MOST_BYTES:
        raise DeskError(409, "This is more than fits here. Shorten some words first.")
    row.config = {**(row.config or {}), KEY: value}
    await desk.db.flush()
    return await load(desk.db, desk.tenant_id, row.config, desk.now)


async def change(desk: LeadDesk, thing_id: str, wanted: Change) -> Shelf:
    """One thing changed by a manager. Two people on two things never undo each other."""
    row = await desk.settings_for_edit()
    config = row.config or {}
    now = await load(desk.db, desk.tenant_id, config, desk.now)
    thing = next((one for one in now.things if one.id == thing_id), None)
    if thing is None:
        raise DeskError(404, "This isn't here any more.")
    if wanted.seen is not None and wanted.seen != thing.mark:
        raise DeskError(409, CHANGED)
    kept = stored(config)
    mine = await _changed(
        desk, now, thing_id, thing.kind, dict(kept.get(thing_id, {"kind": thing.kind})), wanted
    )
    return await _write(desk, row, {**kept, thing_id: mine})


async def add(desk: LeadDesk, command_id: UUID, kind: Kind, wanted: Change) -> Shelf:
    """A thing of the company's own. The same request twice adds one."""
    row = await desk.settings_for_edit()
    config = row.config or {}
    now = await load(desk.db, desk.tenant_id, config, desk.now)
    thing_id = f"own_{command_id.hex[:12]}"
    if now.get(thing_id) is not None:
        return now
    if len(now.things) >= MOST:
        raise DeskError(409, f"{MOST} things fit here. Change one you no longer use.")
    if wanted.name is None:
        raise DeskError(422, "Give it a name.")
    mine = await _changed(desk, now, thing_id, kind, {"kind": kind, "words": ""}, wanted)
    if not any(mine.get(part) for part in ("media_id", "url", "text")):
        needs = {"file": "Pick the file.", "link": "Paste the link."}
        raise DeskError(422, needs.get(kind, "Write the words."))
    return await _write(desk, row, {**stored(config), thing_id: mine})


async def answer(desk: LeadDesk, question: str, words: str, *, was: str | None = None) -> Shelf:
    """One answer to a question people ask, kept with the AI replies' own questions. ``was`` is
    the question it stood under before; no words puts it away."""
    row = await desk.settings_for_edit()
    config = row.config or {}
    asked, said = _line(question), _text(words)
    if not asked:
        raise DeskError(422, "Write the question.")
    if letters(asked) > 300 or letters(said) > 1000:
        raise DeskError(422, "Keep the question under 300 letters and the answer under 1,000.")
    raw = config.get(ai_rules.KEY)
    ai: dict[str, Any] = dict(raw) if isinstance(raw, Mapping) else {}
    faqs = [{"question": q, "answer": a} for q, a in ai_rules.read(config).faqs]
    ids = {question_id(asked), question_id(was or asked)}
    at = next((n for n, one in enumerate(faqs) if question_id(one["question"]) in ids), None)
    rest = [one for one in faqs if question_id(one["question"]) not in ids]
    if said:
        if at is None and len(rest) >= ai_rules.MAX_FAQS:
            raise DeskError(409, f"{ai_rules.MAX_FAQS} questions fit here.")
        rest.insert(len(rest) if at is None else at, {"question": asked, "answer": said})
    row.config = {**config, ai_rules.KEY: {**ai, "faqs": rest}}
    await desk.db.flush()
    return await load(desk.db, desk.tenant_id, row.config, desk.now)


Question = tuple[str, str]


def merged(
    now: Sequence[Question], was: Sequence[Question], mine: Sequence[Question]
) -> tuple[Question, ...]:
    """The questions of a page that saves its whole list (``mine``), with what the shelf did to
    them since that page opened: ``was`` is the list it opened with, ``now`` what stands. What
    this person changed wins; a question they didn't touch stays as the shelf left it."""
    here = {question_id(q): (q, a) for q, a in now}
    old = {question_id(q): (q, a) for q, a in was}
    kept: list[Question] = []
    for one in mine:
        known = question_id(one[0])
        if old.get(known) == one and here.get(known) != one:
            if known in here:
                kept.append(here[known])  # another answer meanwhile
            continue  # put away meanwhile
        kept.append(one)
    said = {question_id(q) for q, _ in kept}
    kept += [one for known, one in here.items() if known not in old and known not in said]
    if len(kept) > ai_rules.MAX_FAQS:
        raise DeskError(409, f"{ai_rules.MAX_FAQS} questions fit here.")
    return tuple(kept)


# ----- putting a message together -------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Option:
    """One answer to tap: a thing of the shelf, or words of the seller's own."""

    thing: str | None = None
    title: str = ""
    line: str = ""


@dataclass(frozen=True, slots=True)
class Ask:
    """What a person wants to send: a thing by its id, answers to tap, or both."""

    thing: str | None = None
    # What stood on their screen (``Thing.mark``).
    mark: str | None = None
    options: tuple[Option, ...] = ()
    open_words: str = ""
    # Off where the AI sends it and the company leaves prices to people.
    prices: bool = True


@dataclass(frozen=True, slots=True)
class Built:
    """A message ready for WhatsApp, inside its limits."""

    kind: str
    body: str | None
    media: LeadWhatsAppMedia | None = None
    place: Mapping[str, Any] | None = None
    # {"open": the list's button or None, "items": [{"id", "title", "line"?}]}
    options: Mapping[str, Any] | None = None
    link: bool = False
    thing: str | None = None

    def kept(self) -> dict[str, Any]:
        """What the message row keeps, so that it shows, and can go once more, as it was."""
        return {
            **(dict(self.place) if self.place else {}),
            **({"options": dict(self.options)} if self.options else {}),
            **({"link": True} if self.link else {}),
            **({"thing": self.thing} if self.thing else {}),
        }


def says_stop(words: str) -> bool:
    from ac_platform.lead_desk.whatsapp import template_rules

    return (
        intent.tapped_stop(words)
        or ai_rules.may_stop(words)
        or template_rules.is_stop_button(words)
    )


def options(now: Shelf, asked: Sequence[Option], open_words: str = "") -> dict[str, Any] | None:
    """The answers to tap, as WhatsApp takes them: up to three buttons, else a list."""
    if not asked:
        return None
    if len(asked) > MOST_ROWS:
        raise DeskError(422, f"A list can have {MOST_ROWS} answers.")
    listed = len(asked) > MOST_BUTTONS or any(_line(one.line) for one in asked)
    most = ROW_LIMIT if listed else NAME_LIMIT
    items: list[dict[str, str]] = []
    for number, one in enumerate(asked, 1):
        if one.thing is not None:
            thing = now.get(one.thing)
            if thing is None or thing not in now.offered:
                raise DeskError(409, "One of the answers isn't on your list any more.")
            title, key = thing.name, f"{THING}{thing.id}"
        else:
            title, key = _line(one.title), f"{SAY}{number}"
        line = _line(one.line)
        if not title:
            raise DeskError(422, "Write something on each button.")
        if letters(title) > most:
            what = "A line in a list" if listed else "A button"
            raise DeskError(422, f"{what} can have {most} letters: “{title}” is longer.")
        if letters(line) > LINE_LIMIT:
            raise DeskError(422, f"The small line can have {LINE_LIMIT} letters.")
        if one.thing is None and says_stop(title):
            raise DeskError(422, f"“{title}” would stop your messages to them. Use other words.")
        items.append({"id": key, "title": title, **({"line": line} if line else {})})
    if len({one["title"].casefold() for one in items}) < len(items):
        raise DeskError(422, "Two answers are the same. Change one.")
    opens = _line(open_words) or OPEN_WORDS
    if listed and letters(opens) > NAME_LIMIT:
        raise DeskError(422, f"The button of a list can have {NAME_LIMIT} letters.")
    return {"open": opens if listed else None, "items": items}


def compose(now: Shelf, asked: Ask, words: str | None) -> Built:
    """What the customer gets. ``words`` None: the thing's own; the link, the hours or the answer
    of a thing always goes with it, as the shelf has it."""
    choices = options(now, asked.options, asked.open_words)
    thing = None
    if asked.thing is not None:
        thing = now.get(asked.thing)
        if thing is None or not thing.ready:
            raise DeskError(409, GONE)
        if asked.mark is not None and asked.mark != thing.mark:
            raise DeskError(409, CHANGED)
    said = _said(words) if words is not None else thing.words if thing is not None else ""
    if thing is not None and thing.media is not None:
        if choices and choices["open"]:
            raise DeskError(422, "A file can go with 3 buttons, not with a list.")
        body, kind, joins = said, thing.media.kind, False
    elif thing is not None and thing.place is not None and thing.place.pinned:
        pin = {
            "latitude": thing.place.latitude,
            "longitude": thing.place.longitude,
            "name": thing.title,
            **({"address": thing.place.address} if thing.place.address else {}),
        }
        if not said and not choices:
            return Built("location", None, place=pin, thing=thing.id)
        # A pin carries no words and no buttons: then its link goes under them.
        body, kind, joins = _under(said, thing), "text", True
    else:
        # A product's own words stand in for the seller's, never under them: the offer says the
        # name and the price already.
        whole = thing is None or bool(said and thing.product and thing.text)
        body = said if thing is None or whole else _under(said, thing)
        kind, joins = "text", bool(thing and (thing.url or thing.place))
    if not body and (choices or kind == "text"):
        raise DeskError(422, "Write a line to go with it." if choices else "Write a message.")
    most = BODY_LIMIT if choices or kind != "text" else 4096
    if letters(body) > most:
        raise DeskError(422, f"This can be {most:,} letters with what goes along. Shorten it.")
    return Built(
        "interactive" if choices and kind == "text" else kind,
        body or None,
        media=thing.media if thing is not None else None,
        options=choices,
        link=joins and not choices,
        thing=thing.id if thing is not None else None,
    )


def _said(words: str) -> str:
    return words.strip()


def _under(said: str, thing: Thing) -> str:
    """The seller's words with the thing's own part under them. An address that stands in the
    words goes once: then only its link in maps is under them."""
    between = "\n\n" if thing.text else "\n"
    own = thing.fixed
    if thing.place is not None and _says_address(said, thing.place.address):
        own = "" if thing.place.url in said else thing.place.url
    return between.join(part for part in (said, own) if part)


def _tokens(value: str) -> list[str]:
    plain = "".join(
        str(unicodedata.digit(letter, letter))
        if letter.isalnum() or unicodedata.category(letter).startswith("M")
        else " "
        for letter in unicodedata.normalize("NFKC", value).casefold()
    )
    return plain.split()


def _says_address(said: str, address: str) -> bool:
    """Every number of it stands in these words, and most of the rest: commas, "Road" for "Rd"
    and a missing state make no other address."""
    own, words = _tokens(address), set(_tokens(said))
    if not own or any(one not in words for one in own if any(map(str.isdigit, one))):
        return False
    return sum(one in words for one in own) * 10 >= len(own) * 6


def again(kept: Mapping[str, Any], kind: str, body: str | None) -> Built | None:
    """The message as its row kept it, for one more try; None: it was none of these."""
    if not any(kept.get(part) for part in ("options", "link", "thing")) and kind != "location":
        return None
    pin = {key: kept[key] for key in ("latitude", "longitude", "name", "address") if key in kept}
    chosen = kept.get("options")
    return Built(
        kind,
        body,
        place=pin if kind == "location" else None,
        options=chosen if isinstance(chosen, Mapping) else None,
        link=kept.get("link") is True,
        thing=str(kept["thing"]) if kept.get("thing") else None,
    )


def tapped(choice: Any) -> str | None:
    """The thing a tapped button asks for."""
    said = str(choice or "")
    return said.removeprefix(THING) if said.startswith(THING) else None


__all__ = [
    "Ask",
    "Built",
    "Change",
    "Option",
    "Place",
    "Shelf",
    "Thing",
    "add",
    "again",
    "answer",
    "as_thing",
    "build",
    "change",
    "compose",
    "is_product",
    "link",
    "load",
    "options",
    "place",
    "shelf",
    "stored",
    "tapped",
    "with_products",
]
