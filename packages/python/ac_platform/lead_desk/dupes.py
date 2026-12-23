"""Duplicate leads: which two leads are the same person, scored with no AI (owner, 25 Oct
2026: "a very very strong pattern recognition and perfect engine that detects duplicate
leads based on many many factors and variables"; design: docs/product/lead-desk/
duplicates.md).

Each pair of leads that share a blocking key (the last ten digits of a phone, an email with
its typos folded, a name key, a company or a work domain) is scored on evidence, and every
point has a reason in words:
  - Certain: the same phone, the same email, or the same source record. These are the
    intake's repeats already; a pair found later is merged after review like any other.
  - Probable (score >= PROBABLE): the review queue.
  - Possible (score >= POSSIBLE): a quiet hint on the lead.
Two leads with different phones and different emails are two people until a person says
otherwise: such a pair is never above Possible, whatever else matches.

Pure: lead facts in, pairs out. No database, no clock, no randomness.
"""

from __future__ import annotations

import re
import unicodedata
from collections import defaultdict
from collections.abc import Collection, Iterable, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from functools import lru_cache
from itertools import combinations
from typing import Final, Literal
from uuid import UUID

Band = Literal["certain", "probable", "possible"]
PROBABLE: Final = 60
POSSIBLE: Final = 35
# A blocking key shared by more leads than this says little ("rahul", a big company): skipped.
BLOCK_LIMIT: Final = 60
RANK: Final[dict[Band, int]] = {"certain": 3, "probable": 2, "possible": 1}
# Said against a pair whose leads have no phone number in common: a person decides it.
DIFFERENT_PHONES: Final = "different phones"
# Said against names that aren't alike. Where an email is all two leads share, a person
# decides these too: a family or an office can have one address.
DIFFERENT_NAMES: Final = "different names"
ALIKE: Final = 0.75

EMAIL_TYPOS: Final[dict[str, str]] = {
    "gamil.com": "gmail.com",
    "gmial.com": "gmail.com",
    "gmai.com": "gmail.com",
    "gmal.com": "gmail.com",
    "gnail.com": "gmail.com",
    "gmil.com": "gmail.com",
    "gmaill.com": "gmail.com",
    "gmail.co": "gmail.com",
    "gmail.con": "gmail.com",
    "gmail.cm": "gmail.com",
    "googlemail.com": "gmail.com",
    "yaho.com": "yahoo.com",
    "yahooo.com": "yahoo.com",
    "yahoo.co": "yahoo.com",
    "hotmial.com": "hotmail.com",
    "outlok.com": "outlook.com",
    "rediffmail.co": "rediffmail.com",
}
FREE_MAIL: Final = frozenset(
    {
        "gmail.com",
        "yahoo.com",
        "yahoo.co.in",
        "hotmail.com",
        "outlook.com",
        "live.com",
        "rediffmail.com",
        "icloud.com",
        "proton.me",
        "protonmail.com",
        "aol.com",
        "ymail.com",
    }
)
HONORIFICS: Final = frozenset(
    {"mr", "mrs", "ms", "miss", "dr", "shri", "shree", "sri", "smt", "kumari", "km", "prof", "er"}
)
COMPANY_WORDS: Final = frozenset(
    {
        "pvt",
        "private",
        "ltd",
        "limited",
        "llp",
        "inc",
        "co",
        "company",
        "corp",
        "corporation",
        "the",
        "and",
        "india",
        "solutions",
        "services",
        "enterprises",
        "group",
    }
)
# Romanised Indian names are written many ways; each pair folds to one spelling.
_FOLDS: Final[tuple[tuple[str, str], ...]] = (
    ("aa", "a"),
    ("ee", "i"),
    ("ii", "i"),
    ("oo", "u"),
    ("uu", "u"),
    ("ph", "f"),
    ("kh", "k"),
    ("gh", "g"),
    ("th", "t"),
    ("dh", "d"),
    ("bh", "b"),
    ("sh", "s"),
    ("ch", "c"),
    ("w", "v"),
    ("z", "j"),
    ("q", "k"),
)


@dataclass(frozen=True, slots=True)
class Card:
    """What the engine reads of a lead."""

    lead_id: UUID
    name: str | None = None
    # The organisation the lead is in: find() never compares two organisations' leads.
    tenant_id: UUID | None = None
    phones: tuple[str, ...] = ()
    emails: tuple[str, ...] = ()
    company: str | None = None
    city: str | None = None
    source_ref: str | None = None
    form: str | None = None
    received_at: datetime | None = None


@dataclass(frozen=True, slots=True)
class Pair:
    first: UUID
    second: UUID
    score: int
    # None: not alike enough to say anything.
    band: Band | None
    reasons: tuple[str, ...]
    # What says they may be two people ("different phones"): shown beside the reasons.
    against: tuple[str, ...] = field(default=())


# ----- normalising -------------------------------------------------------------------------


def last10(phone: str) -> str | None:
    digits = re.sub(r"\D", "", phone)
    return digits[-10:] if len(digits) >= 10 else None


def fold_email(email: str) -> str | None:
    """One spelling for an email: lower case, a pasted "www." gone, known domain typos
    fixed, and for Gmail the dots and a +tag that Gmail itself ignores."""
    text = email.strip().lower()
    if text.count("@") != 1:
        return None
    local, domain = text.split("@")
    local = local.removeprefix("www.")
    domain = EMAIL_TYPOS.get(domain, domain)
    if not local or "." not in domain:
        return None
    if domain == "gmail.com":
        local = local.split("+", 1)[0].replace(".", "")
    return f"{local}@{domain}"


def _ascii(text: str) -> str:
    if text.isascii():
        return text
    return unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()


@lru_cache(maxsize=20_000)
def fold_token(token: str) -> str:
    """A romanised name word as one spelling: "Mohammad", "Muhammed" and "Mohamad" meet."""
    word = token
    for old, new in _FOLDS:
        word = word.replace(old, new)
    word = re.sub(r"(.)\1+", r"\1", word)
    # A final vowel sound written y, i or ee ("Sanjay" and "Sanjai") is one sound.
    return re.sub(r"y$", "i", word)


def name_tokens(name: str | None) -> tuple[str, ...]:
    if not name:
        return ()
    words = re.findall(r"[a-z]+", _ascii(name).lower())
    return tuple(fold_token(word) for word in words if word not in HONORIFICS and len(word) > 1)


def company_key(company: str | None) -> str | None:
    if not company:
        return None
    words = [w for w in re.findall(r"[a-z0-9]+", _ascii(company).lower()) if w not in COMPANY_WORDS]
    return " ".join(words) or None


def work_domain(emails: Iterable[str]) -> str | None:
    for email in emails:
        folded = fold_email(email)
        if folded is not None:
            domain = folded.split("@")[1]
            if domain not in FREE_MAIL:
                return domain
    return None


def city_key(city: str | None) -> str | None:
    if not city:
        return None
    text = re.sub(r"[\s,\-]+(maharashtra|mh|india)$", "", city.strip().lower())
    text = re.sub(r"[^a-z ]", "", text).strip()
    return {"pume": "pune", "pube": "pune", "poona": "pune", "bombay": "mumbai"}.get(
        text, text
    ) or None


# ----- similarity --------------------------------------------------------------------------


def jaro_winkler(first: str, second: str) -> float:
    """Jaro-Winkler similarity, 0 to 1; the same whichever order the two come in."""
    if first > second:
        first, second = second, first
    if first == second:
        return 1.0 if first else 0.0
    if not first or not second:
        return 0.0
    reach = max(len(first), len(second)) // 2 - 1
    first_hits = [False] * len(first)
    second_hits = [False] * len(second)
    matches = 0
    for i, char in enumerate(first):
        low, high = max(0, i - reach), min(len(second), i + reach + 1)
        for j in range(low, high):
            if not second_hits[j] and second[j] == char:
                first_hits[i] = second_hits[j] = True
                matches += 1
                break
    if not matches:
        return 0.0
    left = [c for c, hit in zip(first, first_hits, strict=True) if hit]
    right = [c for c, hit in zip(second, second_hits, strict=True) if hit]
    transpositions = sum(a != b for a, b in zip(left, right, strict=True)) / 2
    jaro = (matches / len(first) + matches / len(second) + (matches - transpositions) / matches) / 3
    prefix = 0
    for a, b in zip(first[:4], second[:4], strict=False):
        if a != b:
            break
        prefix += 1
    return jaro + prefix * 0.1 * (1 - jaro)


def name_similarity(first: str | None, second: str | None) -> float:
    """How alike two names are, after folding: the sorted words compared whole, or, when one
    name is a single word, that word against the other's first word (a little less sure)."""
    a, b = name_tokens(first), name_tokens(second)
    if not a or not b:
        return 0.0
    whole = jaro_winkler(" ".join(sorted(a)), " ".join(sorted(b)))
    if len(a) == 1 or len(b) == 1:
        shorter, longer = (a, b) if len(a) <= len(b) else (b, a)
        partial = max(jaro_winkler(shorter[0], word) for word in longer) * 0.9
        return max(whole, partial)
    return whole


def two_names(first: str | None, second: str | None) -> bool:
    """Whether these are names of two people: both are there, and they aren't alike, nor is one
    a part of the other. A lead without a name shows its email or number, which is none."""
    a, b = set(name_tokens(first)), set(name_tokens(second))
    if not a or not b or "@" in f"{first}{second}" or a <= b or b <= a:
        return False
    return name_similarity(first, second) < ALIKE


# ----- scoring -----------------------------------------------------------------------------


def _phones10(card: Card) -> set[str]:
    return {key for phone in card.phones if (key := last10(phone)) is not None}


def _emails(card: Card) -> set[str]:
    return {key for email in card.emails if (key := fold_email(email)) is not None}


def score(a: Card, b: Card) -> Pair:
    """The evidence that two leads are one person, in points and words."""
    reasons: list[str] = []
    against: list[str] = []
    points = 0
    certain = False
    if a.source_ref and a.source_ref == b.source_ref:
        certain = True
        reasons.append("the same source record")
    exact_phone = set(a.phones) & set(b.phones)
    a10, b10 = _phones10(a), _phones10(b)
    if exact_phone:
        certain = True
        reasons.append("same phone number")
    elif a10 & b10:
        points += 80
        reasons.append("same last 10 digits of the phone")
    elif a10 and b10:
        points -= 40
        against.append(DIFFERENT_PHONES)
    raw_a = {e.strip().lower() for e in a.emails if e.strip()}
    raw_b = {e.strip().lower() for e in b.emails if e.strip()}
    folded_a, folded_b = _emails(a), _emails(b)
    email_alone = bool(raw_a & raw_b) and not certain and not a10 & b10
    if raw_a & raw_b:
        certain = True
        reasons.append("same email")
    elif folded_a & folded_b:
        points += 70
        reasons.append("same email apart from a typo")
    elif folded_a and folded_b:
        points -= 15
        against.append("different emails")
    alike = name_similarity(a.name, b.name)
    apart = bool(name_tokens(a.name) and name_tokens(b.name)) and alike < 0.5
    if email_alone:
        apart = two_names(a.name, b.name)
    if alike >= 0.99:
        points += 35
        reasons.append("same name")
    elif alike >= 0.92:
        points += 30
        reasons.append(f"names {round(alike * 100)}% alike")
    elif alike >= 0.85:
        points += 20
        reasons.append(f"names {round(alike * 100)}% alike")
    elif alike >= 0.75:
        points += 8
        reasons.append(f"names {round(alike * 100)}% alike")
    elif apart:
        points -= 30
        against.append(DIFFERENT_NAMES)
    company_a, company_b = company_key(a.company), company_key(b.company)
    if company_a and company_a == company_b:
        points += 15
        reasons.append("same company")
    domain_a, domain_b = work_domain(a.emails), work_domain(b.emails)
    if domain_a and domain_a == domain_b and not (folded_a & folded_b):
        points += 15
        reasons.append(f"same work email domain ({domain_a})")
    city_a, city_b = city_key(a.city), city_key(b.city)
    if city_a and city_a == city_b:
        points += 5
        reasons.append("same city")
    if a.form and a.form == b.form:
        points += 5
        reasons.append("same form or campaign")
    if a.received_at and b.received_at:
        gap = abs(a.received_at - b.received_at)
        if gap <= timedelta(minutes=10):
            points += 10
            reasons.append("came in within 10 minutes")
        elif gap <= timedelta(hours=24):
            points += 5
            reasons.append("came in the same day")
    first, second = sorted((a.lead_id, b.lead_id))
    band: Band | None
    if certain:
        band = "certain"
    elif points >= PROBABLE:
        band = "probable"
    elif points >= POSSIBLE:
        band = "possible"
    else:
        band = None
    two_people = bool(a10 and b10 and not a10 & b10) and bool(
        folded_a and folded_b and not folded_a & folded_b
    )
    if two_people and band in ("certain", "probable"):
        # Different phones and different emails: never more than a hint.
        band = "possible"
    return Pair(
        first=first,
        second=second,
        score=points + (100 if certain else 0),
        band=band,
        reasons=tuple(reasons),
        against=tuple(against),
    )


def keys(card: Card) -> set[str]:
    """The blocking keys a lead is compared under."""
    found = {f"p:{key}" for key in _phones10(card)}
    found |= {f"e:{key}" for key in _emails(card)}
    tokens = name_tokens(card.name)
    if len(tokens) >= 2:
        found.add(f"n:{tokens[0]}:{tokens[-1][:3]}")
    elif tokens:
        found.add(f"n1:{tokens[0]}")
    company = company_key(card.company)
    if company:
        found.add(f"c:{company}")
    domain = work_domain(card.emails)
    if domain:
        found.add(f"d:{domain}")
    if card.source_ref:
        found.add(f"r:{card.source_ref}")
    return found


def find(
    cards: Sequence[Card], *, minimum: Band = "possible", only: Collection[UUID] | None = None
) -> list[Pair]:
    """The pairs in these leads at or above a band, the likeliest first. The leads are one
    organisation's: leads of two are refused, never compared. With ``only`` (leads that just
    came in), the pairs one of those is in: exactly the ones a full look finds for them."""
    if len({card.tenant_id for card in cards if card.tenant_id is not None}) > 1:
        raise ValueError("Duplicates are found within one organisation at a time.")
    new: set[int] | None = None
    wanted_keys: set[str] | None = None
    if only is not None:
        new = {index for index, card in enumerate(cards) if card.lead_id in only}
        wanted_keys = {key for index in new for key in keys(cards[index])}
    blocks: dict[str, list[int]] = defaultdict(list)
    for index, card in enumerate(cards):
        for key in keys(card):
            if wanted_keys is None or key in wanted_keys:
                blocks[key].append(index)
    seen: set[tuple[int, int]] = set()
    pairs: list[Pair] = []
    wanted = RANK[minimum]
    for members in blocks.values():
        if len(members) < 2 or len(members) > BLOCK_LIMIT:
            continue
        for i, j in combinations(members, 2):
            if (i, j) in seen or (new is not None and i not in new and j not in new):
                continue
            seen.add((i, j))
            pair = score(cards[i], cards[j])
            if pair.band is not None and RANK[pair.band] >= wanted:
                pairs.append(pair)
    pairs.sort(key=lambda pair: (-pair.score, str(pair.first), str(pair.second)))
    return pairs


# ----- merging (section 3 and 4 of the design; the store applies these) ------------------

# How far a lead has come, by its stage's milestone: a merge keeps the furthest. Won is
# furthest; then the open milestones in order; a closed Lost, then Junk, come last.
MILESTONES: Final[tuple[str, ...]] = (
    "disqualified",
    "lost",
    "lead",
    "unreachable",
    "contacted",
    "other",
    "qualified",
    "appointment_booked",
    "appointment_done",
    "proposal",
    "application",
    "negotiation",
    "won",
)
ACTIVE_WINDOW: Final = timedelta(days=14)


@dataclass(frozen=True, slots=True)
class Side:
    """What a merge reads of one of the two leads."""

    lead_id: UUID
    human_activity: int
    received_at: datetime
    owner: UUID | None = None
    assigned_at: datetime | None = None
    milestone: str = "lead"
    # Each seller's last own action on this lead (a call, a note, a result, a message…).
    touched: tuple[tuple[UUID, datetime], ...] = ()


@dataclass(frozen=True, slots=True)
class OwnerChoice:
    person_id: UUID | None
    # active: the one seller who worked on it lately; asked: two did, the most recent by
    # default; chosen: a manager picked; first: nobody lately, the earliest assignee;
    # nobody: neither lead had an owner.
    why: Literal["active", "asked", "chosen", "first", "nobody"]
    others: tuple[UUID, ...] = ()


def survivor(a: Side, b: Side) -> tuple[Side, Side]:
    """The lead kept and the lead merged into it: the most human activity, then the earliest
    received."""
    kept, gone = sorted(
        (a, b), key=lambda side: (-side.human_activity, side.received_at, str(side.lead_id))
    )
    return kept, gone


def owner_after(a: Side, b: Side, now: datetime, *, chosen: UUID | None = None) -> OwnerChoice:
    """Who has the merged lead: the seller active on either in the last 14 days; with two,
    the most recent unless a manager chose; with none, the earliest assignee."""
    recent: dict[UUID, datetime] = {}
    for side in (a, b):
        for person, at in side.touched:
            if now - at <= ACTIVE_WINDOW and (person not in recent or at > recent[person]):
                recent[person] = at
    ranked = sorted(recent, key=lambda person: (-recent[person].timestamp(), str(person)))
    if chosen is not None and (chosen in recent or chosen in {a.owner, b.owner}):
        return OwnerChoice(chosen, "chosen", tuple(p for p in ranked if p != chosen))
    if len(ranked) >= 2:
        return OwnerChoice(ranked[0], "asked", tuple(ranked[1:]))
    if ranked:
        return OwnerChoice(ranked[0], "active")
    owned = [side for side in (a, b) if side.owner is not None]
    if owned:
        first = min(
            owned, key=lambda side: (side.assigned_at or side.received_at, str(side.lead_id))
        )
        return OwnerChoice(first.owner, "first")
    return OwnerChoice(None, "nobody")


def furthest(a: Side, b: Side) -> Side:
    """The side whose stage has come furthest (Won first; Lost and Junk last)."""

    def rank(side: Side) -> int:
        return MILESTONES.index(side.milestone) if side.milestone in MILESTONES else 2

    return a if rank(a) >= rank(b) else b


def task_key(title: str, starts_at: datetime) -> tuple[str, str]:
    """Two open tasks that are one: the same words and the same minute."""
    return (" ".join(title.lower().split()), starts_at.replace(second=0, microsecond=0).isoformat())
