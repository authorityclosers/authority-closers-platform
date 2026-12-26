"""The rules AI replies keep, before and after the model, with no model involved.

An AI reply only ever talks about the organisation's own business, from what the
organisation wrote down about itself. It never acts as a general assistant (Meta
does not allow general-purpose AI chat on WhatsApp). These checks run on every
message, in English, Hindi, Marathi and the Hinglish leads write:

- A person asks to stop (STOP, unsubscribe, "band karo", "बंद करो", "थांबवा"): no
  reply, and no more automatic messages to them.
- A plain "not interested" ends the talk: no reply, no new offer.
- A person asks for a human, complains, writes about a payment, or asks the price while
  the organisation hasn't allowed price answers, or bargains at all: no AI reply; the
  lead's seller is told. How the words are read: ``intent``.
- A drafted reply that names a price while price answers are off, an amount, phone number,
  email or link the organisation didn't write down, or that says something is booked,
  confirmed or paid, is not offered or sent.

Settings are data per organisation (``ai_replies`` in its Lead Desk settings).
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Any, Final, Literal, get_args

from ac_platform.ask_dipak.founders_brain_match import fit
from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk.ai_replies import intent
from ac_platform.lead_desk.company_profile import told

Mode = Literal["off", "suggest", "auto"]
# How far the AI may go: it only answers, or it leads the chat to the next step (``closing``).
Reach = Literal["answers", "leads"]
REACHES: Final[tuple[Reach, ...]] = ("answers", "leads")
# What a good chat leads to, where the company chose it (else its trade's own, ``closing``).
NextStep = Literal["", "visit", "survey", "demo", "call"]
PlaceKind = Literal["", "here", "we_come", "online"]
# What the AI may say of the things to send, once somebody said yes to it.
Tell = Literal["hours", "place"]
Reason = Literal[
    "opt_out",
    "not_interested",
    "human",
    "complaint",
    "payment",
    "price",
    "discount",
    "unsure",
    "off_topic",
    "not_text",
    "no_profile",
    "window",
    "blocked_reply",
    "child",
    "private",
    "papers",
    "contract",
    "guarantee",
]
KEY: Final[str] = "ai_replies"
CHANNELS: Final[tuple[str, ...]] = ("whatsapp", "messenger", "instagram")
MAX_FAQS: Final[int] = 40
MAX_TEXT: Final[int] = 4000
REPLY_LIMIT: Final[int] = 700
# What a company can choose: after how many minutes the AI answers again by itself.
BACK_AFTER: Final[tuple[int, ...]] = (1, 2, 5, 10, 15, 30, 60)
MAX_AREAS: Final[int] = 200
# Questions the company keeps for a person.
MAX_PERSON: Final[int] = 30
PERSON_LIMIT: Final[int] = 160

_PHONE: Final[re.Pattern[str]] = re.compile(r"\+?\d[\d\s-]{7,}\d")
_EMAIL: Final[re.Pattern[str]] = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
# A private number a person typed, as the model sees it (``prompt.cover``).
COVERED: Final[re.Pattern[str]] = re.compile(r"\[(?:phone|card|ID) number\]|\[email\]")
_LINK: Final[re.Pattern[str]] = re.compile(r"(https?://|www\.)\S+", re.IGNORECASE)
# In a company's few words on what it sells also an address without its beginning, a payment
# address and an ID number. "B.Com coaching" and "Ph.D guidance" are none.
_ADDRESS: Final[re.Pattern[str]] = re.compile(
    r"@|(?<!\w)[a-z]{5}\d{4}[a-z](?!\w)|\w\.[a-z]{2,}/"
    r"|[\w-]{2,}\.(?:com|in|co|net|org|me|io|app|shop|store|site|online)(?!\w)",
    re.IGNORECASE,
)


def opt_out(text: str | None) -> bool:
    """They asked to stop: the whole message is a stop word, or it says so plainly."""
    return intent.stop(text)


not_interested = intent.not_interested
says_yes = intent.says_yes
wants_time = intent.wants_time


def _pieces(text: str) -> list[str]:
    parts = re.split(r"[;\n\u0964]|[,.](?!\d)|\s(?:and|aur|ani|&)\s", text)
    return [one for one in parts if one.strip()]


@dataclass(frozen=True, slots=True)
class Settings:
    mode: Mode = "suggest"
    channels: tuple[str, ...] = CHANNELS
    quote_prices: bool = False
    business_name: str = ""
    # The company's own answer to "What do you sell?" (``_trade``). Kept with its answers, not
    # with these settings, and never enough to answer from (``has_profile``).
    trade: str = ""
    about: str = ""
    offerings: str = ""
    faqs: tuple[tuple[str, str], ...] = ()
    notes: str = ""
    # How long a person who has the chat keeps it once the buyer writes again, in minutes:
    # inside the work hours, and outside them.
    back_in: int = 5
    back_out: int = 1
    reach: Reach = "answers"
    next_step: NextStep = ""
    tells: tuple[Tell, ...] = ()
    place_kind: PlaceKind = ""
    areas: str = ""
    asks_person: tuple[str, ...] = ()
    # Read each time from the work hours and the things to send, never saved with these.
    open_words: str = ""
    place_words: str = ""
    # The founder's own answers to the question at hand (``founder_says``), chosen each time.
    says: str = ""

    @property
    def leads(self) -> bool:
        return self.reach == "leads"

    @property
    def has_profile(self) -> bool:
        return bool(self.about.strip() or self.offerings.strip() or self.faqs)

    def priced(self) -> list[str]:
        """Each saved piece that names an amount, by itself: "2 BHK from 45 lakh" is one, the
        3 BHK behind the comma another."""
        out = [_pieces(text) for text in (self.about, self.offerings, self.notes)]
        out += [[f"{ask} {piece}" for piece in _pieces(answer)] for ask, answer in self.faqs]
        return [piece for pieces in out for piece in pieces if intent.money(piece)]

    def knowledge(self) -> str:
        """What the organisation wrote about itself: the only facts a reply may use."""
        parts = [
            f"Business: {self.business_name}" if self.business_name else "",
            f"Kind of business: {self.trade}" if self.trade else "",
            f"Open: {self.open_words}" if self.open_words else "",
            f"Place: {self.place_words}" if self.place_words else "",
            f"About: {self.about}" if self.about else "",
            f"Products and services: {self.offerings}" if self.offerings else "",
            *(f"Q: {q}\nA: {a}" for q, a in self.faqs),
            f"Notes: {self.notes}" if self.notes else "",
        ]
        return "\n\n".join(part for part in parts if part)[: MAX_TEXT * 4]

    def known(self) -> str:
        """Everything a reply may lean on: what the company wrote, and the founder's answers that
        go along with this question."""
        return "\n\n".join(part for part in (self.knowledge(), self.says) if part)


def read(config: Mapping[str, Any], today: date | None = None) -> Settings:
    raw = config.get(KEY)
    value: Mapping[str, Any] = raw if isinstance(raw, Mapping) else {}
    mode = value.get("mode")
    channels = value.get("channels")
    found = value.get("faqs")
    faqs: list[Any] = found if isinstance(found, list) else []
    told_now = value.get("tells")
    tells = tuple(one for one in get_args(Tell) if isinstance(told_now, list) and one in told_now)
    raw_kind, raw_step = value.get("place_kind"), value.get("next_step")
    kind: PlaceKind = next((one for one in get_args(PlaceKind) if one == raw_kind), "")
    step: NextStep = next((one for one in get_args(NextStep) if one == raw_step), "")
    areas = one_line(value.get("areas"))[:MAX_AREAS]
    kept = value.get("asks_person")
    return Settings(
        mode=mode if mode in ("off", "suggest", "auto") else "suggest",
        channels=tuple(c for c in channels if c in CHANNELS)
        if isinstance(channels, list)
        else CHANNELS,
        quote_prices=value.get("quote_prices") is True,
        business_name=str(value.get("business_name") or "")[:200],
        trade=_trade(config),
        about=str(value.get("about") or "")[:MAX_TEXT],
        offerings=str(value.get("offerings") or "")[:MAX_TEXT],
        faqs=tuple(
            (str(item.get("question") or "")[:300], str(item.get("answer") or "")[:1000])
            for item in faqs[:MAX_FAQS]
            if isinstance(item, Mapping) and item.get("question") and item.get("answer")
        ),
        notes=str(value.get("notes") or "")[:MAX_TEXT],
        back_in=_minutes(value.get("back_in"), 5),
        back_out=_minutes(value.get("back_out"), 1),
        reach="leads" if value.get("reach") == "leads" else "answers",
        next_step=step,
        tells=tells,
        place_kind=kind,
        areas=areas,
        asks_person=tuple(
            said
            for one in (kept if isinstance(kept, list) else [])[:MAX_PERSON]
            if isinstance(one, str) and (said := one_line(one)[:PERSON_LIMIT])
        ),
        open_words=opening(config, today or datetime.now(work_hours.IST).date())
        if "hours" in tells
        else "",
        place_words=whereabouts(config, kind, areas) if "place" in tells else "",
    )


def one_line(value: Any) -> str:
    """Words as data: on one line, without the marks that end the facts."""
    return " ".join(re.sub(r"[<>\x00-\x1f]+", " ", str(value or "")).split())


def _thing(config: Mapping[str, Any], thing_id: str) -> Mapping[str, Any]:
    """One of the things to send as it is kept (``whatsapp.things`` has the shelf); nothing of
    one that was put away."""
    raw = config.get("things")
    for one in raw if isinstance(raw, list) else []:
        if isinstance(one, Mapping) and one.get("id") == thing_id:
            return {"off": True} if one.get("off") is True else one
    return {}


def opening(config: Mapping[str, Any], today: date) -> str:
    """The opening hours in one line: the company's own words, else its work hours."""
    mine = _thing(config, "hours")
    if mine.get("off"):
        return ""
    words = str(mine.get("text") or "")
    if words:
        hours = work_hours.parse(config)
        closed = work_hours.closed_rows(hours, today) if hours is not None else []
        rows = [*words.splitlines(), *closed]
    else:
        rows = work_hours.customer_words(config, today).splitlines()
    rows = [row for one in rows if (row := one_line(one)) and row != "We are open:"]
    return ". ".join(row.rstrip(".") for row in rows)[:800]


def whereabouts(config: Mapping[str, Any], kind: Any, areas: str) -> str:
    """Where customers find the company, in one line."""
    if kind == "online":
        return "We work online only."
    if kind == "we_come":
        return f"We come to the customer. Areas: {areas}" if areas else "We come to the customer."
    mine = _thing(config, "place").get("place")
    if kind != "here" or not isinstance(mine, Mapping):
        return ""
    parts = (one_line(mine.get("address")), one_line(mine.get("link")))
    return " ".join(part for part in parts if part)[:800]


def _trade(config: Mapping[str, Any]) -> str:
    """What the company sells, as it answered: "Property (Builder)". Words it typed itself are
    data like the rest of its facts: on one line, without the marks that end the facts, and
    left out when they name an amount, a number, a mail or a link. What one sale is worth is
    never here."""
    trade, branch = told.trade_of(config)
    if trade is None:
        return ""
    if trade.id != told.OTHER:
        return f"{trade.name} ({branch.label})" if branch else trade.name
    words = " ".join(re.sub(r"[<>\x00-\x1f]+", " ", told.own_words(config)).split())
    private = any(kind.search(words) for kind in (_PHONE, _EMAIL, _LINK, _ADDRESS))
    return "" if private or intent.unknown_amounts(words, "") else f'"{words}"' if words else ""


def _minutes(value: Any, usual: int) -> int:
    whole = isinstance(value, int) and not isinstance(value, bool)
    return value if whole and value in BACK_AFTER else usual


def as_config(settings: Settings) -> dict[str, Any]:
    # Nobody taught these yet: they stay out, as in every company from before.
    taught = {
        "next_step": settings.next_step,
        "tells": list(settings.tells),
        "place_kind": settings.place_kind,
        "areas": settings.areas,
        "asks_person": list(settings.asks_person),
    }
    return {
        "mode": settings.mode,
        "channels": list(settings.channels),
        "quote_prices": settings.quote_prices,
        "business_name": settings.business_name,
        "about": settings.about,
        "offerings": settings.offerings,
        "faqs": [{"question": q, "answer": a} for q, a in settings.faqs],
        "notes": settings.notes,
        "back_in": settings.back_in,
        "back_out": settings.back_out,
        "reach": settings.reach,
        **{key: value for key, value in taught.items() if value},
    }


@dataclass(frozen=True, slots=True)
class Before:
    """What the rules say before any model is asked."""

    go: bool
    reason: Reason | None = None
    stop: bool = False  # they opted out: no automatic message to them again


def for_a_person(text: str | None) -> Reason | None:
    """What only a person can answer, whatever the settings: a complaint or anger, somebody
    under eighteen, a wish to talk to somebody, money or bank details, health or the law, ID
    papers."""
    if not text or opt_out(text):
        return None
    if intent.complains(text):
        return "complaint"
    if intent.angry(text):
        return "complaint"
    if intent.is_child(text):
        return "child"
    if intent.asks_person(text):
        return "human"
    if intent.says_paid(text) or intent.names_bank(text):
        return "payment"
    if intent.is_private(text):
        return "private"
    return "papers" if intent.gives_papers(text) else None


def for_this_person(text: str, questions: Sequence[str]) -> bool:
    """They ask, also among other things, what the company keeps for a person."""
    if not questions:
        return False
    asked = {text, *(part for part in re.split(r"(?<=[?!\u0964\n])|(?<=[a-z]\.)\s", text) if part)}
    return any(
        (found := fit(part.strip(), question, own=True)) is not None and found.alone
        for part in asked
        for question in questions
    )


def before(text: str | None, settings: Settings, *, window_open: bool) -> Before:
    if not text or not text.strip():
        return Before(False, "not_text")
    if opt_out(text):
        return Before(False, "opt_out", stop=True)
    if not window_open:
        return Before(False, "window")
    if not settings.has_profile:
        return Before(False, "no_profile")
    if intent.not_interested(text):
        return Before(False, "not_interested")
    if (why := for_a_person(text)) is not None:
        return Before(False, why)
    if intent.bargains(text):
        return Before(False, "discount")
    if for_this_person(text, settings.asks_person):
        return Before(False, "unsure")
    # The other half of "Price for 6 people? And a demo?" can be answered.
    if not settings.quote_prices and intent.asks_price(text) and not intent.asks_more(text):
        return Before(False, "price")
    return Before(True)


WELCOME: Final = "Thanks for reaching out. How can we help?"
WELCOMES: Final[tuple[str, ...]] = (f"Hi! {WELCOME}", f"Namaste! {WELCOME}")


def greeting_reply(text: str, *, names: Sequence[str]) -> str | None:
    """Welcome greetings without committing to facts or asking the model."""
    match = re.fullmatch(
        r"(hi|hii|hello|hey|namaste)(?:[\s,]+(.+?))?[!.\s]*",
        text.strip(),
        re.IGNORECASE,
    )
    if match is None:
        return None
    name = match.group(2)
    if name:
        known = {
            word.casefold()
            for value in names
            if (words := value.split())
            for word in (words[0], " ".join(words))
        }
        parts = name.split()
        proper_name = len(parts) <= 3 and all(part.isalpha() and part.istitle() for part in parts)
        if name.casefold() not in known and not proper_name:
            return None
    opening = "Namaste!" if match.group(1).casefold() == "namaste" else "Hi!"
    return f"{opening} {WELCOME}"


@dataclass(frozen=True, slots=True)
class After:
    ok: bool
    reply: str = ""
    reason: Reason | None = None
    notes: list[str] = field(default_factory=list)
    # What goes along with it (``offers.Offer``), where a person sends it.
    offer: Any = None


# "example.in", as people write their website.
_SITE: Final[re.Pattern[str]] = re.compile(
    r"(?<![\w@.-])(?:[\w-]+\.)+(?:com|in|org|net|co|io|app|shop|store|biz|info)(?:/[^\s<>\"]*)?(?![\w@])",
    re.IGNORECASE,
)


def _bare(link: str) -> str:
    """The same address however it is written: with or without https, www or a last slash."""
    link = link.casefold().rstrip(".,;:!?)*_\"'")
    return re.sub(r"^(?:https?://)?(?:www\.)?", "", link).rstrip("/")


def after(
    reply: str | None,
    settings: Settings,
    *,
    model_handoff: bool,
    model_reason: str | None,
    by_person: bool = False,
    links: Iterable[str] = (),
) -> After:
    """The model's draft, checked: a hand-off it asked for, or anything it shouldn't say.
    ``by_person``: a person reads and sends it, so nobody else has to confirm a time.
    ``links``: what the company has ready to send may be written out too."""
    if model_handoff:
        reason: Reason = (
            model_reason  # type: ignore[assignment]
            if model_reason in ("human", "complaint", "price", "discount", "unsure", "off_topic")
            else "unsure"
        )
        return After(False, reason=reason)
    text = (reply or "").strip()
    if not text:
        return After(False, reason="unsure")
    if by_person:
        text = intent.without_time_left_open(text)
    text = text[:REPLY_LIMIT]
    known = settings.known()
    notes: list[str] = []
    if not settings.quote_prices and intent.money(text):
        notes.append("names a price")
    if intent.unknown_amounts(_PHONE.sub(" ", text), known):
        notes.append("names an amount you didn't write down")
    if intent.softens(text, known):
        notes.append("hints at a lower price")
    if intent.hurries(text, known):
        notes.append("makes a hurry you didn't write down")
    if intent.says_done(text, known):
        notes.append("says something is booked, confirmed or paid")
    if COVERED.search(text):
        notes.append("repeats a covered number")
    known_digits = re.sub(r"\D", "", known)
    for match in _PHONE.finditer(text):
        if re.sub(r"\D", "", match.group(0)) not in known_digits:
            notes.append("gives a phone number you didn't write down")
    if any(
        match.group(0).casefold().rstrip(".,") not in known.casefold()
        for match in _EMAIL.finditer(text)
    ):
        notes.append("gives an email you didn't write down")
    ours = {_bare(match.group(0)) for match in _LINK.finditer(" ".join((known, *links)))}
    ours |= {_bare(match.group(0)) for match in _SITE.finditer(known)}
    if any(_bare(match.group(0)) not in ours for match in _LINK.finditer(text)):
        notes.append("gives a link you didn't write down")
    if notes:
        return After(False, reason="blocked_reply", notes=sorted(set(notes)))
    return After(True, reply=text)


def script_of(text: str) -> str:
    """The writing system of a message, as a hint for the reply's language."""
    if re.search(r"[ऀ-ॿ]", text):
        return "Devanagari"
    if re.search(r"[ঀ-৿]", text):
        return "Bengali"
    if re.search(r"[஀-௿]", text):
        return "Tamil"
    if re.search(r"[ఀ-౿]", text):
        return "Telugu"
    if re.search(r"[઀-૿]", text):
        return "Gujarati"
    return "Latin"
