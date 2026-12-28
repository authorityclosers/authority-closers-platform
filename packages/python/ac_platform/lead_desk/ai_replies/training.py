"""Teaching the AI: what it has to know before it may answer customers by itself.

Eight places, each filled by one question: what the company sells, the price, the hours, the
place, three answers customers ask for, the next step, something to send, and one trial. The
first six are the gate (``missing``): the step from another mode to Auto needs them. A company
that is on Auto stays on, and one that ran on it may go back.

- The facts live where they always did: in the AI replies' own settings (``rules.Settings``),
  in the things to send and in the questions people ask. Here (``ai_training`` in the same
  settings row) lies only what was said yes to, by whom, and what waits for later.
- Whatever is known already is ``found``: from the company set-up, the work hours, the
  company's website and Founders Brain. It is only shown; nothing found is said to a customer
  before somebody with the right to teach says yes to it.
- Founders Brain is read without its owner-only answers, here also for the owner: what stands
  here is meant for customers.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime, time, timedelta
from functools import cache
from importlib.resources import files
from typing import Any, Final, Literal, get_args
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictInt, ValidationError
from pydantic.alias_generators import to_camel
from sqlalchemy import exists, or_, select

from ac_platform.ask_dipak import founders_brain
from ac_platform.identity.models import Person
from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk.ai_replies import asked, closing, intent, practice, rules, service
from ac_platform.lead_desk.company_profile import heard, told
from ac_platform.lead_desk.company_profile.trades import COUNTS, OTHER, Branch, Count, Trade
from ac_platform.lead_desk.contracts import DEAL_AMOUNT_MAX
from ac_platform.lead_desk.models import (
    LeadAiReply,
    LeadDeskSettings,
    LeadSocialAccount,
    LeadWhatsAppNumber,
)
from ac_platform.lead_desk.store import DeskError, LeadDesk, person_name
from ac_platform.lead_desk.websites import normalise_host
from ac_platform.lead_desk.whatsapp import thing_starters, things
from ac_platform.tenancy.models import Tenant
from ac_platform.tenancy.roles import can

KEY: Final = "ai_training"
MOST_BYTES: Final = 12_000
CardId = Literal["sells", "price", "hours", "place", "next"]
PlaceId = Literal["sells", "price", "hours", "place", "facts", "next", "things", "trial"]
PLACES: Final[tuple[PlaceId, ...]] = get_args(PlaceId)
NEEDED: Final[tuple[PlaceId, ...]] = ("sells", "price", "hours", "place", "facts", "next")
ENOUGH: Final = 3
TRAY: Final = (
    "price_list",
    "brochure",
    "picture",
    "video",
    "website",
    "hours",
    "place",
    "instagram",
    "reviews",
)
PRICE_QUESTION: Final = "What is the price?"
SELLS: Final = "We sell: "
APPOINTMENT: Final = "By appointment."
MOST_OFFERS: Final = 12
MOST_LINES: Final = 8
PRODUCTS: Final = 3
LATER: Final = timedelta(hours=24)
PAUSE: Final = timedelta(days=7)
MOST_SKIPS: Final = 2
MOST_CLOSED: Final = 400
MOST_NO: Final = 40
CHANGED: Final = things.CHANGED
CLOSED: Final = "This question was answered already."
NOTHING: Final = "Tap an answer or say it."
PRIVATE_NOW: Final = "This answer is only for the owner now."
NOT_YOU: Final = "Only the owner or an admin teaches the AI."
_MISSING: Final[dict[str, str]] = {
    "sells": "what you sell",
    "price": "price",
    "hours": "hours",
    "place": "place",
    "facts": "answers to three questions",
    "next": "the next step",
}
_STEPS: Final[dict[str, str]] = {
    "visit": "A visit",
    "survey": "Our team visits them",
    "demo": "A demo",
    "call": "A call",
    "answers": "Only answer questions",
}
# What a founder's interview answer tells a customer, in the customer's words. No other
# interview question is ever offered: the rest is for the team.
_BRAIN: Final[dict[str, str]] = {
    "q053": "What do I get?",
    "q054": "What is not included?",
    "q099": "What is included in the price?",
    "q101": "Is tax included?",
    "q136": "Can I pay in parts?",
    "q139": "Can I get a refund?",
    "q140": "What if I cancel?",
    "q141": "Is there a warranty?",
    "q142": "When will I get it?",
    "q146": "How can I pay?",
}


# ----- shapes ---------------------------------------------------------------------------


class _View(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class TradeView(_View):
    id: str
    name: str
    scene: str
    branch: str | None


class GateView(_View):
    open: bool
    missing: list[PlaceId]
    # It ran on Auto before all this: it may go back whenever it wants (``moved``).
    ran: bool = False


class FoundView(_View):
    words: str
    value: dict[str, Any] | None
    from_words: str
    ref: str | None = None


class CardView(_View):
    id: CardId
    state: Literal["open", "found", "done"]
    # What stands now; ``value`` is None when it was written as free words elsewhere.
    words: str | None
    value: dict[str, Any] | None
    mark: str
    found: FoundView | None
    choices: dict[str, Any]


class FactFound(_View):
    words: str
    from_words: str
    ref: str | None


class FactView(_View):
    question: str
    state: Literal["open", "found", "done"]
    # None with "done": a person tells this.
    answer: str | None
    taps: list[str]
    found: FactFound | None


class ThingFound(_View):
    words: str
    value: str
    from_words: str


class ThingLine(_View):
    id: str
    name: str
    kind: str
    ready: bool
    by_person: bool
    found: ThingFound | None = None


class AskedFound(_View):
    words: str
    by: str


class AskedCard(_View):
    id: str
    question: str
    leads: int
    yes_no: bool
    found: AskedFound | None


class AskedView(_View):
    count: int
    cards: list[AskedCard]


class WebsiteView(_View):
    host: str | None
    read: bool


class TrialView(_View):
    starters: list[str]


class CustomerView(_View):
    """One customer of the training chat: how many of his lines the AI answers well."""

    id: practice.Kind
    good: int
    of: int
    can: bool


class LessonView(_View):
    kind: Literal["place", "asked", "customer"]
    id: str
    count: int = 0


class WayView(_View):
    moment: rules.Moment
    words: str


class PracticeView(_View):
    can: int
    of: int
    customers: list[CustomerView]
    next: list[LessonView]
    ways: list[WayView]


class BetterCard(_View):
    """Somebody of the team answered in other words than the AI's draft."""

    id: str
    question: str
    draft: str
    words: str
    by: str
    # What stands on this card: a yes or no to any other one is refused.
    mark: str


class BetterView(_View):
    count: int
    cards: list[BetterCard]


class TrainingView(_View):
    can_edit: bool
    available: bool
    paused: bool
    mode: rules.Mode
    company: str
    trade: TradeView | None
    gate: GateView
    next: PlaceId | None
    places: dict[PlaceId, bool]
    cards: list[CardView]
    facts: list[FactView]
    things: list[ThingLine]
    asked: AskedView
    better: BetterView
    practice: PracticeView
    website: WebsiteView
    trial: TrialView


class HomeCard(_View):
    show: bool
    kind: Literal["teach", "asked"] | None = None
    ask: str | None = None
    count: int = 0
    id: str | None = None


class WaitingLead(_View):
    lead_id: UUID
    channel: str
    name: str


class _Value(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class SellsValue(_Value):
    offers: list[str] = Field(max_length=MOST_OFFERS)


class PriceLine(_Value):
    name: str = Field(default="", max_length=60)
    low: StrictInt = Field(ge=1, le=DEAL_AMOUNT_MAX)
    high: StrictInt | None = Field(default=None, ge=1, le=DEAL_AMOUNT_MAX)
    count: Count = "once"


class PriceValue(_Value):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, populate_by_name=True)
    tell: bool
    from_: bool = Field(default=False, alias="from")
    lines: list[PriceLine] = Field(default_factory=list, max_length=MOST_LINES)


class HoursValue(_Value):
    days: list[StrictInt] = Field(default_factory=list, max_length=7)
    start: str = Field(default="", max_length=5)
    end: str = Field(default="", max_length=5)
    appointment: bool = False


class PlaceValue(_Value):
    kind: Literal["here", "we_come", "online"]
    place: str | None = Field(default=None, max_length=4000)
    areas: str | None = Field(default=None, max_length=rules.MAX_AREAS)


class NextValue(_Value):
    step: Literal["visit", "survey", "demo", "call", "answers"]


# ----- the trades' own answers ----------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Lesson:
    """What the AI of one trade is usually taught, to tap."""

    offers: tuple[str, ...]
    steps: tuple[tuple[str, str], ...]
    hours: Mapping[str, Any]
    taps: tuple[tuple[str, ...], ...]
    trial: tuple[str, ...]


@cache
def lessons() -> dict[str, Lesson]:
    raw = json.loads(files(__package__).joinpath("training_trades.json").read_text("utf-8"))
    found = {}
    for trade, one in raw["trades"].items():
        named = {one["next"][0]: one["next_label"]}
        found[trade] = Lesson(
            offers=tuple(one["offers"]),
            steps=tuple(
                (step, named.get(step, _STEPS[step])) for step in one["next"] if step in _STEPS
            ),  # fmt: skip
            hours=one["hours"],
            taps=tuple(tuple(taps) for taps in one["taps"]),
            trial=tuple(one["trial"]),
        )
    return found


# ----- what stands ----------------------------------------------------------------------


def stored(config: Mapping[str, Any]) -> dict[str, Any]:
    raw = config.get(KEY)
    return dict(raw) if isinstance(raw, Mapping) else {}


def _part(data: Mapping[str, Any], key: str) -> dict[str, Any]:
    raw = data.get(key)
    return dict(raw) if isinstance(raw, Mapping) else {}


def _list(data: Mapping[str, Any], key: str) -> list[str]:
    raw = data.get(key)
    return [one for one in raw if isinstance(one, str)] if isinstance(raw, list) else []


def _is_price(question: str) -> bool:
    return things.question_id(question) == things.question_id(PRICE_QUESTION)


def needed(config: Mapping[str, Any]) -> dict[PlaceId, bool]:
    """The six places the gate asks for, from what the AI really has now."""
    value = rules.read(config)
    done = _part(stored(config), "done")
    handled = [q for q, _ in value.faqs if not _is_price(q)] + list(value.asks_person)
    return {
        "sells": bool(value.offerings.strip() or value.about.strip()),
        "price": bool(value.priced()) if value.quote_prices else "price" in done,
        "hours": bool(value.open_words),
        "place": bool(value.place_words),
        "facts": len({things.question_id(q) for q in handled}) >= ENOUGH,
        "next": value.leads or "next" in done,
    }


def missing(config: Mapping[str, Any]) -> list[PlaceId]:
    here = needed(config)
    return [one for one in NEEDED if not here[one]]


def moved(before: Mapping[str, Any], after: Mapping[str, Any]) -> dict[str, Any]:
    """The settings after a change of mode. Only the step from another mode to Auto is checked,
    never what runs already; that a company ran on Auto is kept, so it may go back."""
    was, now = rules.read(before).mode, rules.read(after).mode
    config = dict(after)
    if was == "auto" and now != "auto":
        config[KEY] = {**stored(after), "ran_auto": True}
    if now == "auto" and was != "auto" and stored(after).get("ran_auto") is not True:
        left = missing(after)
        if left:
            words = [_MISSING[one] for one in left]
            named = " and ".join(part for part in (", ".join(words[:-1]), words[-1]) if part)
            plural = len(left) > 1 or left[0] in ("hours", "facts")
            raise DeskError(
                409, f"Teach the AI first: {named} {'are' if plural else 'is'} missing."
            )
    return config


@dataclass(slots=True)
class Stand:
    """Everything the screens show, read in one go."""

    config: Mapping[str, Any]
    ai: rules.Settings
    data: dict[str, Any]
    shelf: things.Shelf
    trade: Trade | None
    branch: Branch | None
    company: str
    now: datetime
    brain: list[tuple[str, str, str]] = field(default_factory=list)

    @property
    def lesson(self) -> Lesson:
        known = lessons()
        return known.get(self.trade.id if self.trade is not None else OTHER, known[OTHER])

    @property
    def site(self) -> dict[str, Any]:
        """What the company's website said, as it was read."""
        return _part(_part(self.data, "website"), "found")

    def done(self, card: str) -> dict[str, Any]:
        return _part(_part(self.data, "done"), card)

    @property
    def host(self) -> str | None:
        host = _part(self.data, "website").get("host")
        shelf = self.shelf.get("website")
        return (
            host
            if isinstance(host, str) and host
            else normalise_host(shelf.url)
            if shelf is not None and shelf.url
            else None
        )

    def places(self) -> dict[PlaceId, bool]:
        # Hours and place have a place of their own; what we only know from elsewhere is found.
        filled = any(
            one.ready and one.known is None
            for one in self.shelf.things
            if one.id not in ("hours", "place")
        )
        return {
            **needed(self.config),
            "things": filled,
            "trial": _part(self.data, "trial").get("good") is True,
        }


async def _brain(desk: LeadDesk) -> list[tuple[str, str, str]]:
    """Founders Brain answers a customer may be told, as (where, question, answer): never one
    that is for the owner and admins only."""
    if not await founders_brain.enabled(desk.db, desk.tenant_id):
        return []
    kept = await founders_brain.kept(desk.db, desk.tenant_id, private=False)
    own = await founders_brain.own(desk.db, desk.tenant_id, private=False)
    return [
        *((f"brain:own:{one.id}", one.question, one.answer) for one in own if one.answer.strip()),
        *(
            (f"brain:{qid}", question, kept[qid].text)
            for qid, question in _BRAIN.items()
            if qid in kept
        ),
    ]


async def load(desk: LeadDesk, config: Mapping[str, Any], *, brain: bool = True) -> Stand:
    ai = rules.read(config)
    trade, branch = told.trade_of(config)
    company = _line(ai.business_name) or _line(
        await desk.db.scalar(select(Tenant.name).where(Tenant.id == desk.tenant_id))
    )
    return Stand(
        config=config,
        ai=ai,
        data=stored(config),
        shelf=await things.load(desk.db, desk.tenant_id, config, desk.now),
        trade=trade,
        branch=branch,
        company=company,
        now=desk.now,
        brain=await _brain(desk) if brain else [],
    )


async def stand(desk: LeadDesk) -> Stand:
    row = await desk.db.get(LeadDeskSettings, desk.tenant_id)
    return await load(desk, (row.config if row else None) or {})


def _line(value: Any) -> str:
    return rules.one_line(value)


# ----- one card -------------------------------------------------------------------------


def _offers_in(ai: rules.Settings) -> list[str]:
    row = next((one for one in ai.offerings.splitlines() if one.startswith(SELLS)), "")
    return [one for part in row.removeprefix(SELLS).rstrip(".").split(",") if (one := part.strip())]


def _price_answer(ai: rules.Settings) -> str:
    return next((a for q, a in ai.faqs if _is_price(q)), "")


def price_text(value: PriceValue) -> str:
    """Every price by itself, so that the AI can tell the one that was asked for."""
    rows = []
    for one in value.lines:
        words = (
            f"from {heard.price_words(one.low, None, one.count)}"
            if value.from_
            else heard.price_words(one.low, one.high, one.count)
        )
        # A comma, a full stop or "and" would cut the name off its price (``rules._pieces``).
        name = _line(one.name).replace("&", "/").replace(" and ", " / ")
        name = " ".join(name.translate(str.maketrans(";,.:", "    ")).split())
        rows.append(f"{name}: {words}" if name else words)
    return "; ".join(rows)


def _hours_text(value: HoursValue) -> str:
    if value.appointment:
        return APPOINTMENT
    start, end = _time(value.start), _time(value.end)
    days = sorted(set(value.days))
    if start is None or end is None or not days or not all(0 <= day <= 6 for day in days):
        raise DeskError(422, "Pick the days and the hours.")
    if datetime.combine(datetime.min, end) - datetime.combine(datetime.min, start) < timedelta(
        minutes=30
    ):
        raise DeskError(422, "Closing time comes at least 30 minutes after opening.")
    return f"We are open:\n{work_hours.open_words(days, start, end)}"


def _time(value: str) -> time | None:
    try:
        return time.fromisoformat(value) if len(value) == 5 else None
    except ValueError:
        return None


def _team_hours(config: Mapping[str, Any]) -> dict[str, Any] | None:
    hours = work_hours.parse(config)
    return (
        {
            "days": list(hours.days),
            "start": hours.start.strftime("%H:%M"),
            "end": hours.end.strftime("%H:%M"),
        }
        if hours is not None
        else None
    )


def _typed_hours(now: Stand) -> str:
    thing = now.shelf.get("hours")
    return thing.text if thing is not None and thing.text and thing.known is None else ""


def _kept_place(now: Stand) -> str:
    thing = now.shelf.get("place")
    place = thing.place if thing is not None else None
    return " ".join(part for part in (place.address, place.link or "") if part) if place else ""


def _said(now: Stand, card: CardId) -> tuple[str, dict[str, Any] | None]:
    """What stands on a card that is done: its words, and the value that gives them."""
    ai, kept = now.ai, now.done(card).get("value")
    if card == "sells":
        offers = _offers_in(ai)
        words = ", ".join(offers) or _line(ai.offerings) or _line(ai.about)
        return _short(words), {"offers": offers} if offers else None
    if card == "price":
        if not ai.quote_prices:
            return "A person tells it", {"tell": False}
        answer = _price_answer(ai)
        if answer and isinstance(kept, Mapping):
            value = _parsed(PriceValue, kept, quiet=True)
            if value is not None and price_text(value) == answer:
                return answer, dict(kept)
        return _short(answer or "; ".join(ai.priced())), None
    if card == "hours":
        typed = _typed_hours(now)
        if not typed:
            return ai.open_words, _team_hours(now.config)
        if typed == APPOINTMENT:
            return "By appointment", {"appointment": True}
        if isinstance(kept, Mapping):
            hours = _parsed(HoursValue, kept, quiet=True)
            if hours is not None and hours.days and _hours_text(hours) == typed:
                return ai.open_words, dict(kept)
        return ai.open_words, None
    if card == "place":
        place = _kept_place(now)
        words = {
            "here": place,
            "we_come": f"We come to them: {ai.areas}" if ai.areas else "We come to them",
            "online": "Only online",
        }.get(ai.place_kind, "")
        where = {"kind": ai.place_kind, "place": place or None, "areas": ai.areas or None}
        return words, where
    step = (ai.next_step or closing.finish_line(now.trade)) if ai.leads else "answers"
    return dict(now.lesson.steps).get(step, _STEPS[step]), {"step": step}


def _short(words: str, limit: int = 300) -> str:
    return words if len(words) <= limit else f"{words[: limit - 1].rsplit(' ', 1)[0]}…"


def _found(now: Stand, card: CardId) -> FoundView | None:
    """What we know already for a card nobody said yes to; the first source that has it."""
    site, setup = now.site, "From your company set-up"
    if card == "sells":
        offers = [one for one in site.get("offers") or [] if isinstance(one, str)]
        if offers:
            return _view(", ".join(offers), {"offers": offers}, "From your website", "website")
        # The name of a trade is no product: asked for its price, nobody could answer.
        words = _line(told.own_words(now.config)) if now.trade and now.trade.id == OTHER else ""
        return _view(words, {"offers": [words[:60]]}, setup) if words else None
    if card == "price":
        pieces = now.ai.priced()
        if pieces:
            return _view(_short("; ".join(pieces)), {"keep": True}, "From your answers")
        # A broker's or an agent's own earning is no price, and no customer may hear it.
        if told.earns(now.config) != "all":
            return None
        sale = told.value_of(told.answers_of(told.stored(now.config)), "usual_sale")
        line = {"name": "", **{key: sale.get(key) for key in ("low", "high")}}
        line["count"] = sale.get("count") or "once"
        value = {"tell": True, "from": False, "lines": [line]}
        parsed = _parsed(PriceValue, value, quiet=True)
        return _view(price_text(parsed), value, setup) if parsed is not None else None
    if card == "hours":
        words = _line(_typed_hours(now)).removeprefix("We are open: ")
        if words:
            return _view(words, {"keep": True}, "From your things to send")
        team = _team_hours(now.config)
        hours: dict[str, Any] | None = team or site.get("hours")
        parsed_hours = _parsed(HoursValue, hours, quiet=True) if hours else None
        if hours is None or parsed_hours is None:
            return None
        words = _line(_hours_text(parsed_hours)).removeprefix("We are open: ")
        if team:
            return _view(words, hours, "From your work hours")
        return _view(words, hours, "From your website", "website")
    if card == "place":
        kept = _kept_place(now)
        if kept:
            return _view(kept, {"keep": True}, "From your things to send")
        address = _line(site.get("address"))[: things.ADDRESS_LIMIT]
        value = {"kind": "here", "place": address, "areas": None}
        return _view(address, value, "From your website", "website") if address else None
    if now.trade is None or now.trade.id == OTHER:
        return None
    step, label = now.lesson.steps[0]
    return _view(label, {"step": step}, setup)


def _view(words: str, value: dict[str, Any], source: str, ref: str | None = None) -> FoundView:
    return FoundView(words=words, value=value, from_words=source, ref=ref)


def _choices(now: Stand, card: CardId) -> dict[str, Any]:
    if card == "sells":
        return {"offers": list(now.lesson.offers) if now.trade is not None else []}
    if card == "price":
        sale = now.trade.sale_of(now.branch) if now.trade is not None else None
        return {
            "products": _offers_in(now.ai)[:PRODUCTS],
            "counts": list(sale.counts if sale is not None else COUNTS),
            "unit": sale.unit if sale is not None else None,
        }
    if card == "hours":
        return dict(_team_hours(now.config) or now.site.get("hours") or now.lesson.hours)
    if card == "place":
        place = _kept_place(now) or _line(now.site.get("address")) or None
        return {"kinds": ["here", "we_come", "online"], "place": place}
    return {"steps": [{"id": step, "label": label} for step, label in now.lesson.steps]}


def card(now: Stand, card_id: CardId, done: bool) -> CardView:
    words, value = _said(now, card_id) if done else (None, None)
    found = None if done else _found(now, card_id)
    state: Literal["open", "found", "done"] = "done" if done else "found" if found else "open"
    stands = [state, words, value, found.model_dump() if found else None]
    return CardView(
        id=card_id,
        state=state,
        words=words,
        value=value,
        mark=hashlib.sha256(json.dumps(stands, sort_keys=True).encode()).hexdigest()[:16],
        found=found,
        choices=_choices(now, card_id),
    )


# ----- the questions --------------------------------------------------------------------


def _whole(words: str, limit: int = asked.ANSWER_LIMIT) -> str:
    """An answer inside the limit, cut only behind a sentence."""
    said = things._text(words)
    if len(said) <= limit:
        return said
    cut = max(said.rfind(mark, 0, limit) for mark in (". ", "! ", "? ", "।", "\n"))
    return said[: cut + 1].strip() if cut > 0 else ""


def facts(now: Stand) -> list[FactView]:
    """The questions of the trade first, then every other answer the AI has."""
    trade = now.trade.id if now.trade is not None else None
    answered = {q: a for q, a in now.ai.faqs if not _is_price(q)}
    persons = list(now.ai.asks_person)
    taps = now.lesson.taps
    out: list[FactView] = []
    for at, question in enumerate(thing_starters.questions(trade)):
        own = next((q for q in answered if asked.same(q, question)), None)
        choices = list(taps[at]) if at < len(taps) else []
        if own is not None:
            out.append(_fact(own, "done", answered.pop(own), choices))
            continue
        person = next((q for q in persons if asked.same(q, question)), None)
        if person is not None:
            persons.remove(person)
            out.append(_fact(person, "done", None, choices))
            continue
        known = next(
            (
                FactFound(words=words, from_words="From Founders Brain", ref=ref)
                for ref, theirs, answer in now.brain
                if asked.same(theirs, question) and (words := _whole(answer))
            ),
            None,
        )
        out.append(_fact(question, "found" if known else "open", None, choices, known))
    out += [_fact(q, "done", a, []) for q, a in answered.items()]
    out += [_fact(q, "done", None, []) for q in persons]
    return out


def _fact(
    question: str,
    state: Literal["open", "found", "done"],
    answer: str | None,
    taps: list[str],
    found: FactFound | None = None,
) -> FactView:
    return FactView(question=question, state=state, answer=answer, taps=taps, found=found)


def tray(now: Stand) -> list[ThingLine]:
    """The nine things most companies send. Files wait for a person's tap or for what the AI may
    do with them; a price list goes from a person while the AI may not tell prices."""
    links = _part(now.site, "links")
    host = _part(now.data, "website").get("host")
    if isinstance(host, str) and host:
        links = {**links, "website": f"https://{host}"}
    out = []
    for thing_id in TRAY:
        one = now.shelf.get(thing_id)
        if one is None:
            continue
        url = links.get(thing_id)
        out.append(
            ThingLine(
                id=thing_id,
                name=one.name,
                kind=one.kind,
                ready=one.ready,
                by_person=thing_id == "price_list" and not now.ai.quote_prices,
                found=ThingFound(
                    words=url.split("://", 1)[-1].removeprefix("www."),
                    value=url,
                    from_words="From your website",
                )
                if isinstance(url, str) and one.state == "missing" and one.kind == "link"
                else None,
            )
        )
    return out


# ----- what customers asked -------------------------------------------------------------


def _settled(now: Stand) -> list[str]:
    return [
        *(q for q, _ in now.ai.faqs),
        *now.ai.asks_person,
        *_list(now.data, "no"),
    ]


async def open_groups(
    desk: LeadDesk, now: Stand, *, lead_id: UUID | None = None, all_of_them: bool = False
) -> list[asked.Group]:
    """The questions that wait for an answer. ``all_of_them``: also those put off for later."""
    rows = await asked.heard(desk.db, desk.tenant_id, desk.now)
    closed = set(_list(now.data, "closed"))
    later = {
        key
        for key, until in _part(now.data, "later").items()
        if (at := _at(until)) is not None and at > desk.now
    }

    def put_away(ids: set[str]) -> bool:
        return bool(ids & closed) or (not all_of_them and bool(ids & later))

    groups = await asyncio.to_thread(asked.grouped, rows, settled=_settled(now), put_away=put_away)
    if lead_id is not None:
        groups = [one for one in groups if any(row.lead_id == lead_id for row in one.heard)]
    return groups


async def asked_card(desk: LeadDesk, group: asked.Group) -> AskedCard:
    answer = await asked.teammate(desk.db, group)
    return AskedCard(
        id=group.id,
        question=group.question,
        leads=group.leads,
        yes_no=intent.asks_yes_or_no(group.question),
        found=AskedFound(words=answer[0], by=answer[1]) if answer is not None else None,
    )


async def asked_view(desk: LeadDesk, now: Stand) -> AskedView:
    groups = await open_groups(desk, now)
    return AskedView(
        count=len(groups), cards=[await asked_card(desk, one) for one in groups[: asked.SHOWN]]
    )


async def asked_for(desk: LeadDesk, lead_id: UUID, channel: str) -> AskedCard | None:
    """The question this chat waits with, also one that was put off."""
    now = await stand(desk)
    groups = await open_groups(desk, now, lead_id=lead_id, all_of_them=True)
    mine = [
        (row.at, group)
        for group in groups
        for row in group.heard
        if row.lead_id == lead_id and row.channel == channel
    ]
    if not mine:
        return None
    return await asked_card(desk, max(mine, key=lambda one: one[0])[1])


# ----- the training chat ----------------------------------------------------------------


def practice_view(now: Stand, places: Mapping[PlaceId, bool], open_questions: int) -> PracticeView:
    """What it can do already: the places the gate asks for, and the six customers."""
    done = practice.marks(now.data)
    known = [one for one in NEEDED if places[one]]
    kinds = [
        CustomerView(
            id=kind,
            good=len(done[kind]),
            of=len(practice.customers()[kind].lines),
            can=practice.handles(done[kind]),
        )
        for kind in practice.KINDS
    ]
    left = [one for one in NEEDED if not places[one]]
    return PracticeView(
        can=len(known) + sum(one.can for one in kinds),
        of=len(NEEDED) + len(kinds),
        customers=kinds,
        next=[
            LessonView(kind=one.kind, id=one.id, count=one.count)
            for one in practice.lessons(left, open_questions, done)
        ],
        ways=[WayView(moment=moment, words=words) for moment, words in now.ai.ways],
    )


async def _betters(desk: LeadDesk, now: Stand) -> list[asked.Better]:
    closed = set(_list(now.data, "closed"))
    return await asked.better(
        desk.db, desk.tenant_id, desk.now, prices=now.ai.quote_prices, closed=closed
    )


def _asks(now: Stand, one: asked.Better) -> str:
    """Where the same question has an answer, the better one takes its place."""
    return next((q for q, _ in now.ai.faqs if asked.same(q, one.question)), one.question)


def _better_mark(now: Stand, one: asked.Better) -> str:
    """The question, the draft, the teammate's words, and the answer they would replace."""
    asks = _asks(now, one)
    stands = [one.question, one.draft, one.words, asks, dict(now.ai.faqs).get(asks)]
    return hashlib.sha256(json.dumps(stands).encode()).hexdigest()[:16]


async def better_view(desk: LeadDesk, now: Stand) -> BetterView:
    found = await _betters(desk, now)
    cards = []
    for one in found[: asked.SHOWN]:
        person = await desk.db.get(Person, one.person_id) if one.person_id else None
        cards.append(
            BetterCard(
                id=one.id,
                question=one.question,
                draft=one.draft,
                words=one.words,
                by=person_name(person).split()[0] if person is not None else "Your team",
                mark=_better_mark(now, one),
            )
        )
    return BetterView(count=len(found), cards=cards)


async def settle_better(desk: LeadDesk, better_id: str, keep: bool, seen: str | None) -> None:
    """The one yes or no to a teammate's words: kept as the answer, or never shown again.
    ``seen``: the mark of the card it was tapped on. Another answer may stand there by now, and
    nobody says yes to one they haven't read."""
    row = await desk.settings_for_edit()
    now = await load(desk, row.config or {}, brain=False)
    one = next((one for one in await _betters(desk, now) if one.id == better_id), None)
    if one is None:
        raise DeskError(409, CLOSED)
    if seen != _better_mark(now, one) and (keep or seen is not None):
        raise DeskError(409, CHANGED)
    if keep:
        await _settle(desk, row, _asks(now, one), one.words)
    closed = _list(stored(row.config or {}), "closed")
    await _write(desk, row, data={"closed": [*closed, one.id]})


async def mark_line(desk: LeadDesk, kind: practice.Kind, line: str, good: bool | None) -> None:
    """The trainer's own word on one answer (None: taken back)."""
    row = await desk.settings_for_edit()
    mark = practice.GOOD if good else None
    await _write(desk, row, data=practice.marked(stored(row.config or {}), kind, line, mark))


async def save_way(desk: LeadDesk, kind: practice.Kind, words: str, line: str | None) -> None:
    """The company's own words for such a moment, from now on."""
    row = await desk.settings_for_edit()
    ways = practice.with_way(rules.read(row.config or {}), kind, words)
    data = stored(row.config or {})
    done = practice.marked(data, kind, line, practice.TAUGHT) if line else None
    await _write(desk, row, ai={"ways": ways}, data=done)


async def drop_way(desk: LeadDesk, words: str) -> None:
    row = await desk.settings_for_edit()
    await _write(desk, row, ai={"ways": practice.without_way(rules.read(row.config or {}), words)})


async def taught_line(desk: LeadDesk, kind: practice.Kind, line: str) -> None:
    """The answer to this one question was kept (``save_fact``)."""
    row = await desk.settings_for_edit()
    data = stored(row.config or {})
    await _write(desk, row, data=practice.marked(data, kind, line, practice.TAUGHT))


# ----- the whole view -------------------------------------------------------------------


async def view(
    desk: LeadDesk, available: bool, paused: bool, now: Stand | None = None
) -> TrainingView:
    now = now or await stand(desk)
    places = now.places()
    left = [one for one in NEEDED if not places[one]]
    questions = await asked_view(desk, now)
    return TrainingView(
        can_edit=can(desk.viewer.role, "org.manage"),
        available=available,
        paused=paused,
        mode=now.ai.mode,
        company=now.company,
        trade=TradeView(
            id=now.trade.id,
            name=now.trade.name,
            scene=now.trade.scene,
            branch=now.branch.label if now.branch is not None else None,
        )
        if now.trade is not None
        else None,
        gate=GateView(open=not left, missing=left, ran=now.data.get("ran_auto") is True),
        next=next((one for one in PLACES if not places[one]), None),
        places=places,
        cards=[card(now, one, places[one]) for one in get_args(CardId)],
        facts=facts(now),
        things=tray(now),
        asked=questions,
        better=await better_view(desk, now),
        practice=practice_view(now, places, questions.count),
        website=WebsiteView(host=now.host, read=bool(now.site)),
        trial=TrialView(starters=list(now.lesson.trial)),
    )


# ----- saving ---------------------------------------------------------------------------


def may_teach(desk: LeadDesk) -> bool:
    return can(desk.viewer.role, "org.manage")


def teaches(desk: LeadDesk) -> None:
    if not may_teach(desk):
        raise DeskError(403, NOT_YOU)


def _parsed[V: BaseModel](shape: type[V], raw: Any, *, quiet: bool = False) -> V | None:
    """The value of a card, or why it is none in plain words. ``quiet``: a kept or found one."""
    try:
        return shape.model_validate(dict(raw))
    except (ValidationError, TypeError, ValueError) as error:
        if quiet:
            return None
        first: Mapping[str, Any] = error.errors()[0] if isinstance(error, ValidationError) else {}
        most = (first.get("ctx") or {}).get("max_length")
        if first.get("type") == "string_too_long":
            raise DeskError(422, f"Keep it under {most} letters.") from None
        if first.get("type") == "too_long":
            raise DeskError(422, f"{most} fit here. Take one out.") from None
        raise DeskError(422, NOTHING) from None


def _kept(data: dict[str, Any]) -> dict[str, Any]:
    """Inside its size: the oldest of what only grows goes first."""
    data = {"v": 1, **data}
    data["closed"] = _list(data, "closed")[-MOST_CLOSED:]
    data["no"] = _list(data, "no")[-MOST_NO:]
    while len(json.dumps(data, ensure_ascii=False).encode()) > MOST_BYTES:
        long = max(("closed", "no"), key=lambda key: len(json.dumps(data[key])))
        if not data[long]:
            data.pop("website", None)
            break
        data[long] = data[long][max(1, len(data[long]) // 10) :]
    return {key: value for key, value in data.items() if value not in ([], {}, None)}


async def _write(
    desk: LeadDesk,
    row: LeadDeskSettings,
    *,
    ai: Mapping[str, Any] | None = None,
    data: Mapping[str, Any] | None = None,
) -> None:
    """Some fields of the AI's settings and of the training changed; everything else stays."""
    config = dict(row.config or {})
    if ai:
        raw = config.get(rules.KEY)
        config[rules.KEY] = {**(raw if isinstance(raw, Mapping) else {}), **ai}
    if data:
        config[KEY] = _kept({**stored(config), **data})
    row.config = config
    await desk.db.flush()


def _marked(
    row: LeadDeskSettings, desk: LeadDesk, card_id: str, value: Any, source: str, ref: str | None
) -> dict[str, Any]:
    done = _part(stored(row.config or {}), "done")
    note = {
        "at": desk.now.isoformat(),
        "by": str(desk.viewer.person_id),
        "source": source,
        **({"ref": ref} if ref else {}),
        **({"value": value} if value else {}),
    }
    return {"done": {**done, card_id: note}}


async def save_card(
    desk: LeadDesk,
    card_id: CardId,
    raw: Mapping[str, Any],
    *,
    source: str,
    ref: str | None,
    seen: str | None,
) -> None:
    row = await desk.settings_for_edit()
    now = await load(desk, row.config or {}, brain=False)
    stands = card(now, card_id, needed(now.config)[card_id])
    if seen is not None and seen != stands.mark:
        raise DeskError(409, CHANGED)
    keep = dict(raw) == {"keep": True}
    if keep:
        if stands.state == "done":
            return
        if stands.found is None or stands.found.value is None:
            raise DeskError(422, NOTHING)
        if seen is None:
            raise DeskError(409, CHANGED)  # nobody says yes to what they haven't read
        raw, ref = stands.found.value, stands.found.ref
        keep = raw == {"keep": True}
    save = {
        "sells": _save_sells,
        "price": _save_price,
        "hours": _save_hours,
        "place": _save_place,
        "next": _save_next,
    }[card_id]
    kept = await save(desk, row, now, None if keep else raw)
    await _write(desk, row, data=_marked(row, desk, card_id, kept, source, ref))


Raw = Mapping[str, Any] | None  # None: what stands there already is right


async def _save_sells(desk: LeadDesk, row: LeadDeskSettings, now: Stand, raw: Raw) -> None:
    value = _parsed(SellsValue, raw or {})
    offers: dict[str, str] = {}
    for one in value.offers if value is not None else []:
        name = " ".join(_line(one).replace(",", " ").split()).rstrip(".")
        if len(name) > 60:
            raise DeskError(422, "Keep each one under 60 letters.")
        if name:
            offers.setdefault(name.casefold(), name)
    if not offers:
        raise DeskError(422, NOTHING)
    rest = [one for one in now.ai.offerings.splitlines() if not one.startswith(SELLS)]
    text = "\n".join([f"{SELLS}{', '.join(offers.values())}.", *rest]).strip()
    if len(text) > rules.MAX_TEXT:
        raise DeskError(409, "This is more than fits here. Shorten “All details” first.")
    called = now.ai.business_name or now.company[:200]
    await _write(desk, row, ai={"offerings": text, "business_name": called})


async def _save_price(
    desk: LeadDesk, row: LeadDeskSettings, now: Stand, raw: Raw
) -> dict[str, Any] | None:
    if raw is None:
        await _write(desk, row, ai={"quote_prices": True})
        return None
    value = _parsed(PriceValue, raw)
    assert value is not None
    if not value.tell:
        await _write(desk, row, ai={"quote_prices": False})
        return None
    for line in value.lines:
        if value.from_:
            line.high = None
        if line.high is not None and line.high <= line.low:
            raise DeskError(422, "The second price is more than the first.")
    if value.lines:
        await things.answer(desk, PRICE_QUESTION, price_text(value))
    elif not now.ai.priced():
        raise DeskError(422, "Say the price first.")
    await _write(desk, row, ai={"quote_prices": True})
    return value.model_dump(by_alias=True) if value.lines else None


async def _save_hours(
    desk: LeadDesk, row: LeadDeskSettings, now: Stand, raw: Raw
) -> dict[str, Any] | None:
    kept: dict[str, Any] | None = None
    text: str | None = None
    if raw is not None:
        value = _parsed(HoursValue, raw)
        assert value is not None
        words = _hours_text(value)
        kept = {"days": sorted(set(value.days)), "start": value.start, "end": value.end}
        kept = {"appointment": True} if value.appointment else kept
        # The same as the team's work hours: those are read each time, with their breaks.
        text = "" if kept == _team_hours(now.config) else words
    await things.change(desk, "hours", things.Change(text=text, on=True))
    await _write(desk, row, ai={"tells": _tells(now, "hours")})
    return kept


def _tells(now: Stand, one: str) -> list[str]:
    return [tell for tell in get_args(rules.Tell) if tell == one or tell in now.ai.tells]


async def _save_place(desk: LeadDesk, row: LeadDeskSettings, now: Stand, raw: Raw) -> None:
    value = _parsed(PlaceValue, raw if raw is not None else {"kind": "here"})
    assert value is not None
    if value.kind == "here":
        pasted = things._text(value.place)
        if not pasted and not _kept_place(now):
            raise DeskError(422, "Paste the maps link, or write the address.")
        # What stands there already keeps its pin.
        new = pasted if pasted and pasted != _kept_place(now) else None
        await things.change(desk, "place", things.Change(place=new, on=True))
    areas = _line(value.areas) if value.kind == "we_come" else now.ai.areas
    await _write(
        desk,
        row,
        ai={"tells": _tells(now, "place"), "place_kind": value.kind, "areas": areas},
    )


async def _save_next(desk: LeadDesk, row: LeadDeskSettings, now: Stand, raw: Raw) -> None:
    value = _parsed(NextValue, raw or {})
    assert value is not None
    only = value.step == "answers"
    await _write(
        desk,
        row,
        ai={"next_step": "" if only else value.step, "reach": "answers" if only else "leads"},
    )


async def save_fact(
    desk: LeadDesk,
    question: str,
    answer: str | None,
    *,
    person: bool,
    ref: str | None,
    shown: bool = False,
    seen: str | None = None,
) -> None:
    """One question answered, or kept for a person: never both. ``seen``: the answer that stood
    on the screen (``shown``: the screen says which one); a newer one is never written over."""
    row = await desk.settings_for_edit()
    said = things._text(answer)
    if not _line(question) or (not person and not said):
        raise DeskError(422, NOTHING)
    # Read again at this moment: it may have been closed since it was shown.
    if (
        not person
        and ref is not None
        and ref.startswith("brain:")
        and ref not in {one for one, _, _ in await _brain(desk)}
    ):
        raise DeskError(409, PRIVATE_NOW)
    if shown:
        faqs = rules.read(row.config or {}).faqs
        stands = next((things._text(a) for q, a in faqs if asked.same(q, question)), "")
        if stands not in ("", things._text(seen), said):
            raise DeskError(409, CHANGED)
    await _settle(desk, row, _line(question), None if person else said)


async def _settle(desk: LeadDesk, row: LeadDeskSettings, question: str, said: str | None) -> None:
    ai = rules.read(row.config or {})
    persons = [one for one in ai.asks_person if not asked.same(one, question)]
    if said is None:
        if len(question) > rules.PERSON_LIMIT:
            raise DeskError(422, f"Keep the question under {rules.PERSON_LIMIT} letters.")
        if len(persons) >= rules.MAX_PERSON:
            raise DeskError(409, f"{rules.MAX_PERSON} questions fit here. Answer one of them.")
        for one, _ in ai.faqs:
            if things.question_id(one) == things.question_id(question):
                await things.answer(desk, one, "")
        await _write(desk, row, ai={"asks_person": [*persons, question]})
        return
    known = any(things.question_id(q) == things.question_id(question) for q, _ in ai.faqs)
    if not known and len(ai.faqs) >= rules.MAX_FAQS:
        raise DeskError(409, f"{rules.MAX_FAQS} questions fit here. Change one you no longer need.")
    await things.answer(desk, question, said)
    if len(persons) != len(ai.asks_person):
        await _write(desk, row, ai={"asks_person": persons})


async def save_trial(desk: LeadDesk, good: bool) -> None:
    row = await desk.settings_for_edit()
    await _write(desk, row, data={"trial": {"good": good}})


async def save_mode(desk: LeadDesk, mode: rules.Mode) -> None:
    row = await desk.settings_for_edit()
    before = dict(row.config or {})
    raw = before.get(rules.KEY)
    after = {**before, rules.KEY: {**(raw if isinstance(raw, Mapping) else {}), "mode": mode}}
    row.config = moved(before, after)
    await desk.db.flush()


async def known_site(desk: LeadDesk) -> str | None:
    return (await stand(desk)).host


async def keep_website(desk: LeadDesk, host: str, found: Mapping[str, Any] | None) -> None:
    """What the company's website said; ``None``: it could not be read this time."""
    row = await desk.settings_for_edit()
    before = _part(stored(row.config or {}), "website")
    if not found and before.get("host") == host:
        found = _part(before, "found")
    kept = {"host": host, "at": desk.now.isoformat(), "found": dict(found or {})}
    await _write(desk, row, data={"website": kept})


What = Literal["answer", "person", "no", "later"]


async def answer_asked(
    desk: LeadDesk, asked_id: str, what: What, question: str | None, answer: str | None
) -> tuple[Literal["price_off"] | None, list[WaitingLead]]:
    """One question customers asked, settled. Nothing is sent to anybody here: who still waits
    for it comes back, and a person opens the chat."""
    row = await desk.settings_for_edit()
    now = await load(desk, row.config or {}, brain=False)
    groups = await open_groups(desk, now, all_of_them=True)
    group = next((one for one in groups if asked_id in one.ids), None)
    said = things._text(answer)
    if what == "answer" and not said:
        raise DeskError(422, NOTHING)
    if group is None:  # somebody else settled it, or it is a month old
        if what in ("later", "no"):
            return None, []
        # Never as if these words were kept.
        raise DeskError(409, CLOSED)
    words = _line(question) or group.question
    data: dict[str, Any] = {}
    waiting: list[WaitingLead] = []
    if what == "later":
        later = {
            key: until
            for key, until in _part(now.data, "later").items()
            if (at := _at(until)) is not None and at > desk.now
        }
        until = (desk.now + LATER).isoformat()
        data["later"] = {**later, **dict.fromkeys(sorted(group.ids), until)}
    else:
        data["closed"] = [*_list(now.data, "closed"), *sorted(group.ids)]
        if what == "no":
            data["no"] = [*_list(now.data, "no"), group.question]
        else:
            await _settle(desk, row, words, said if what == "answer" else None)
            waiting = await _still_waiting(desk, group)
    # Home asks one new question a day.
    home = {**_part(now.data, "card"), "asked_until": (desk.now + LATER).isoformat()}
    await _write(desk, row, data={**data, "card": home})
    off = what == "answer" and bool(intent.money(said)) and not now.ai.quote_prices
    return "price_off" if off else None, waiting if what == "answer" else []


async def _still_waiting(desk: LeadDesk, group: asked.Group) -> list[WaitingLead]:
    out: dict[UUID, WaitingLead] = {}
    for one in group.heard:
        if one.lead_id in out or len(out) >= 3:
            continue
        reply = await desk.db.get(LeadAiReply, one.reply_id)
        if reply is not None and not await service.answered_since(desk.db, reply):
            out[one.lead_id] = WaitingLead(lead_id=one.lead_id, channel=one.channel, name=one.name)
    return list(out.values())


# ----- Home -----------------------------------------------------------------------------


def _at(value: Any) -> datetime | None:
    try:
        at = datetime.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        return None
    return at if at is not None and at.tzinfo is not None else None


async def _connected(desk: LeadDesk) -> bool:
    """Whether a customer can write to them at all."""
    lines = exists().where(
        LeadWhatsAppNumber.tenant_id == desk.tenant_id, LeadWhatsAppNumber.status == "active"
    )
    pages = exists().where(
        LeadSocialAccount.tenant_id == desk.tenant_id, LeadSocialAccount.status == "active"
    )
    return bool(await desk.db.scalar(select(or_(lines, pages))))


async def home_card(desk: LeadDesk, available: bool) -> HomeCard:
    """The one strip on Home, for whoever may teach the AI."""
    nothing = HomeCard(show=False)
    if not available or not can(desk.viewer.role, "org.manage"):
        return nothing
    row = await desk.db.get(LeadDeskSettings, desk.tenant_id)
    config = (row.config if row else None) or {}
    mode, kept = rules.read(config).mode, _part(stored(config), "card")

    def waits(key: str) -> bool:
        until = _at(kept.get(key))
        return until is not None and until > desk.now

    skips = kept.get("skips")
    skipped = isinstance(skips, int) and skips >= MOST_SKIPS
    teach = mode != "auto" and not skipped and not waits("until") and bool(missing(config))
    if teach and await _connected(desk):
        return HomeCard(show=True, kind="teach")
    if mode == "off" or waits("asked_until"):
        return nothing
    groups = await open_groups(desk, await load(desk, config, brain=False))
    if not groups:
        return nothing
    first = groups[0]
    return HomeCard(show=True, kind="asked", ask=first.question, count=first.leads, id=first.id)


async def card_later(desk: LeadDesk, available: bool) -> HomeCard:
    """ "Later" on what stands on Home now: a week for the training (twice at most), a day for a
    question."""
    row = await desk.settings_for_edit()
    shown = await home_card(desk, available)
    if shown.show:
        kept = _part(stored(row.config or {}), "card")
        if shown.kind == "teach":
            skips = kept.get("skips")
            kept |= {
                "until": (desk.now + PAUSE).isoformat(),
                "skips": (skips if isinstance(skips, int) else 0) + 1,
            }
        # One strip was put away: the other kind doesn't take its place at once.
        kept["asked_until"] = (desk.now + LATER).isoformat()
        await _write(desk, row, data={"card": kept})
    return await home_card(desk, available)


__all__ = [
    "KEY",
    "CardId",
    "HomeCard",
    "TrainingView",
    "lessons",
    "missing",
    "moved",
    "needed",
    "view",
]
