"""The company's own buyers to practise with: made-up people who are like its real ones.

A card has a name, who they are, how they begin and what they push for. It is the company's own
word, so it needs the same yes as an answer: whoever may say yes to answers saves it, each save
is a new version, and a talk keeps the version it was held with. A card may stand on a day of the
training path. Without a card nothing here changes for anybody.

The chat plays the buyer (chat_http.py). The card is all the buyer knows: no price, day or
promise of the company, and no amount of the private line ("what they push for"), is in what the
AI is asked, and what it still says of one by itself is left out (say/talk.py). How a talk went
has two parts: the facts, by rule and against the approved answers, and the conversation
(role_play.py). Only counts are kept of it, in the practice tables: a talk is never a call, and
nothing of it reaches a lead, a call report or a sales number."""

from __future__ import annotations

import asyncio
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any, Final
from uuid import UUID, uuid4

from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.ask_dipak import chat, practice_store, role_play, seller_path
from ac_platform.ask_dipak import founders_brain as brain
from ac_platform.ask_dipak import founders_brain_review as review
from ac_platform.lead_desk.models import LeadDeskSettings
from ac_platform.lead_desk.say import known as say_known
from ac_platform.lead_desk.say.check import Known
from ac_platform.lead_desk.say.talk import Said, again, facts_of, only_a_buyer

KEY: Final = "founders-brain-buyer:"
KIND: Final = "practice_buyer"
FAMILY: Final = "sales_xray_company_buyer"
MOST: Final = 20
MAX_NAME, MAX_WORDS = 40, 400
PLAYED: Final = timedelta(days=365)
#: Read where Ask Dipak's AI is off: how to stand by a price.
LESSON: Final = "PB03"

#: What the buyer says when nothing of the reply can stay.
NOTHING_LEFT: Final[dict[str, str]] = {
    "en": "I don't know that. You tell me.",
    "hi": "यह मुझे नहीं पता। आप बताइए।",
    "mr": "मला ते माहीत नाही. तुम्ही सांगा.",
    "hinglish": "Yeh mujhe nahi pata. Aap bataiye.",
}
#: The buyer can't answer: said as it is, and never as the buyer's own words.
OFF: Final = (
    "Practice can’t go on now: the AI that plays the buyer is off. "
    "Your days and their questions still work."
)
FULL: Final = (
    "That is all the practice for today. It opens again by this time tomorrow. "
    "Your days and their questions still work."
)
NO_REPLY: Final = "The buyer didn’t answer. Say it again in a moment."


@dataclass(frozen=True, slots=True)
class Card:
    id: str
    name: str
    #: Who they are.
    who: str
    #: Their first words.
    line: str
    #: What they push for.
    wants: str
    #: The day of the training path it stands on; 0 for none.
    day: int
    version: int
    approved_by: UUID
    approved_at: datetime

    @property
    def ask(self) -> str:
        """What the chat is asked: "Practise with me" starts the role play (chat.py)."""
        return f"Practise with me. Be our buyer: {self.name}. You start."

    def kept(self) -> dict[str, Any]:
        """What the talk keeps of it, for the server alone: ``seen`` is what the seller gets."""
        return {
            "id": self.id,
            "version": self.version,
            "name": self.name,
            "who": self.who,
            "line": self.line,
            "wants": self.wants,
        }


#: Where a talk keeps its card. The line under it never leaves the server (chat_http.public).
KEPT: Final = "_buyer_card"
SEEN: Final = "buyer_card"


def _kept_in(message: Mapping[str, Any]) -> dict[str, Any] | None:
    """The card of a message; talks held before kept it under the open name."""
    found = message.get(KEPT) or message.get(SEEN)
    return dict(found) if isinstance(found, Mapping) else None


def seen(message: Mapping[str, Any]) -> dict[str, Any]:
    """What a seller reads of the buyer in a message, and nothing else of the card."""
    found = _kept_in(message)
    if found is None:
        return {}
    return {SEEN: {key: found.get(key) for key in ("id", "name", "who")}}


_PART: Final = re.compile(r"[^.!?\u0964;\n]*(?:\.(?=\d)[^.!?\u0964;\n]*)*[.!?\u0964;\n]*")
_NUMBER: Final = re.compile(r"\d+")
# The company's own side of the table. The buyer the AI plays can't know it, so it isn't told.
_OURS: Final = re.compile(
    r"₹|(?<!\w)(?:rs|rupees?|rupay\w*|we|our|ours|us|floor|lowest|minimum|margin|least|limit|"
    r"cost price|last price|secret|private|don'?t (?:say|tell)|hum|hamar\w|humar\w|amhi|aamhi|"
    r"amch\w+|aamch\w+|hundred|thousand|hazaa?r|hajaa?r|lakh|sau|she|shambhar)(?!\w)|"
    r"रुप|हमार|आम्ही|आमच|शंभर|हज़ार|हजार|लाख|कमीत कमी|किमान|कम से कम|(?<!\w)(?:हम|सौ)(?!\w)",
    re.IGNORECASE,
)


def _numbers(text: str) -> set[str]:
    plain = text.translate({ord(char): str(at) for at, char in enumerate("०१२३४५६७८९")})
    return set(_NUMBER.findall(plain.replace(",", "")))


def pushes_for(card: Mapping[str, Any]) -> str:
    """What the AI is told the buyer pushes for. It speaks aloud, so it never hears an amount
    or a word of the company's own side that the seller can't read on the card."""
    read = _numbers(f"{card['line']} {card['who']}")
    kept = [
        part
        for part in _PART.findall(str(card["wants"]))
        if part.strip() and not _OURS.search(part) and _numbers(part) <= read
    ]
    return "".join(kept).strip() or "A good reason to say yes."


def _gives_away(sentence: str, card: Mapping[str, Any], talk: str) -> bool:
    """A sentence with a number of the private line that nobody said in this talk."""
    hidden = _numbers(str(card.get("wants") or "")) - _numbers(
        f"{card.get('line')} {card.get('who')} {talk}"
    )
    return bool(hidden & _numbers(sentence))


#: Five to begin with. They are nobody's until an approver says yes to them, changed or not.
STARTERS: Final[tuple[dict[str, str], ...]] = (
    {
        "id": "brand",
        "name": "Brand owner",
        "who": "Runs a small brand and buys gifts for customers. Always bargains.",
        "line": "Rate jast aahe, kami kara.",
        "wants": "A lower price. Asks twice, then listens to a good reason.",
    },
    {
        "id": "trustee",
        "name": "Temple trustee",
        "who": "Decides together with other trustees. Careful with new things.",
        "line": "Aadhi ek prat pathva.",
        "wants": "One sample first, before talking about many.",
    },
    {
        "id": "festival",
        "name": "Festival committee",
        "who": "Organises a festival. The day is fixed and close.",
        "line": "We need 100 by 10 January.",
        "wants": "A sure day of delivery and the whole price for 100.",
    },
    {
        "id": "professor",
        "name": "Professor",
        "who": "Teaches the subject and reads every word. Doubts big claims.",
        "line": "Who has approved this text?",
        "wants": "Who checked it. Does not accept a general answer.",
    },
    {
        "id": "hr",
        "name": "Busy HR manager",
        "who": "Buys for the whole office between two meetings.",
        "line": "Send me something on WhatsApp.",
        "wants": "Two clear lines and a price. Leaves when it gets long.",
    },
)


class NotNow(ValueError):
    def __init__(self, status: int, words: str) -> None:
        super().__init__(words)
        self.status = status


# ----- the cards --------------------------------------------------------------------------------


async def cards(db: AsyncSession, tenant: UUID) -> list[Card]:
    """The approved buyers; none at all where answers need no yes."""
    if not await review.is_on(db, tenant):
        return []
    out = []
    for key, passages, version in await brain._active(db, tenant, KEY):
        value = seller_path._open(passages)
        out.append(
            Card(
                key,
                value["name"],
                value["who"],
                value["line"],
                value["wants"],
                int(value["day"]),
                version.version_no,
                UUID(value["by"]),
                datetime.fromisoformat(value["at"]),
            )
        )
    return sorted(out, key=lambda one: (one.day or 99, one.name.casefold()))


async def save(
    db: AsyncSession,
    tenant: UUID,
    yes: brain.Approval,
    *,
    card: str | None,
    seen: int,
    name: str,
    who: str,
    line: str,
    wants: str,
    day: int,
) -> None:
    """Keeps a card with this person's yes. ``seen`` is the version they had before them."""
    await brain.lock(db, tenant)
    before = {one.id: one for one in await cards(db, tenant)}
    known = before.get(card) if card else None
    if (known.version if known else 0) != seen or (card and known is None):
        raise NotNow(409, "Somebody changed this buyer meanwhile. Look at it again.")
    if known is None and len(before) >= MOST:
        raise NotNow(422, f"{MOST} buyers at most. Take one out first.")
    texts = {key: " ".join(text.split()) for key, text in (("name", name), ("who", who))}
    texts |= {key: " ".join(text.split()) for key, text in (("line", line), ("wants", wants))}
    if not all(texts.values()):
        raise NotNow(422, "Fill in all four lines.")
    if any(
        one.id != card and chat.normalize(one.name) == chat.normalize(texts["name"])
        for one in before.values()
    ):
        raise NotNow(422, "There is a buyer with this name already.")
    found = Card(
        card or uuid4().hex, **texts, day=day, version=0, approved_by=yes.by, approved_at=yes.at
    )
    if not chat.practice_requested(found.ask) or chat.declines_buyer_role(found.ask):
        raise NotNow(422, "Use another name, two or three plain words.")
    await seller_path._keep(
        db,
        tenant,
        f"{KEY}{found.id}",
        KIND,
        "A buyer to practise with",
        {**texts, "day": day, "by": str(yes.by), "at": yes.at.isoformat()},
    )


async def drop(db: AsyncSession, tenant: UUID, card: str) -> None:
    await brain.lock(db, tenant)
    if not await brain._withdraw(db, tenant, f"{KEY}{card}"):
        raise NotNow(404, "This buyer is gone already.")


async def known(db: AsyncSession, tenant: UUID) -> Known:
    """What everybody pays and may say. No lead's special price, nothing of the owner's alone."""
    row = await db.get(LeadDeskSettings, tenant)
    learn = await say_known.known(db, tenant, dict(row.config) if row else {})
    return await asyncio.to_thread(learn)


# ----- in the chat ------------------------------------------------------------------------------


async def playing(
    db: AsyncSession, tenant: UUID, history: Sequence[Mapping[str, Any]], said: str
) -> dict[str, Any] | None:
    """The card this practice turn belongs to: the one just asked for, else the one of the
    turn before. A card changed or taken out meanwhile stays the talk's own."""
    if chat.practice_requested(said):
        asked = chat.normalize(said)
        return next(
            (one.kept() for one in await cards(db, tenant) if chat.normalize(one.ask) == asked),
            None,
        )
    last = next((one for one in reversed(history) if one.get("role") == "assistant"), {})
    return _kept_in(last) if last.get("practice") else None


def question_for(card: Mapping[str, Any], language: str, said: str, *, first: bool) -> str:
    """What the AI is asked. Of the company it is told nothing: the seller has to say it."""
    start = f'Begin with these words: "{card["line"]}" ' if first else ""
    return (
        f"Reply in {language}. Continue practice as a clearly labelled fictional buyer, one turn "
        f"at a time, in one or two short spoken sentences. The buyer is {card['name']}: "
        f"{card['who']} What they push for: {pushes_for(card)} {start}"
        "The buyer knows nothing about the seller's company. Never state a price, a delivery day, "
        "a promise or any other fact about the company or what it sells; ask the seller instead. "
        "The buyer may bargain and name their own budget, date and number of pieces. Do not coach. "
        f"The seller's latest message is: {said}"
    )


def shown(
    reply: str,
    language: str,
    here: Known,
    history: Sequence[Mapping[str, Any]],
    said: str,
    card: Mapping[str, Any],
) -> str:
    told = [str(one.get("text") or "") for one in history if one.get("role") == "user"]
    talk = " ".join([*told, said])
    safe = "".join(part for part in _PART.findall(reply) if not _gives_away(part, card, talk))
    return only_a_buyer(safe, here, [*told, said]) or NOTHING_LEFT.get(language, NOTHING_LEFT["en"])


def card_of(messages: Sequence[Mapping[str, Any]], talk: role_play.Talk) -> dict[str, Any] | None:
    last = next((one for one in messages if one.get("id") == talk.last_id), {})
    return _kept_in(last)


# ----- how it went ------------------------------------------------------------------------------


def told(facts: Sequence[Said], *, checks: bool) -> dict[str, Any]:
    """The facts part, for the screen."""
    return {
        # Nothing approved with a price, a day or a promise in it: nothing to hold it against.
        "checks": checks,
        "again": again(facts),
        "said": [
            {
                "kind": one.kind,
                "state": one.state,
                "said": one.said,
                "approved": one.approved,
                "question": one.question,
                "must": one.must,
            }
            for one in facts
        ],
    }


async def facts(
    db: AsyncSession, tenant: UUID, talk: role_play.Talk, today: date | None = None
) -> dict[str, Any]:
    here = await known(db, tenant)
    must = set((await seller_path.week(db, tenant)).must)
    said = await asyncio.to_thread(facts_of, talk.turns, here, must, today)
    return told(said, checks=not here.empty)


async def keep(
    db: AsyncSession,
    tenant: UUID,
    person: UUID,
    chat_id: UUID,
    talk: role_play.Talk,
    card: Mapping[str, Any],
    found: Mapping[str, Any],
    now: datetime,
) -> None:
    """That this talk was held and how many facts were right: numbers, never its words."""
    claim = practice_store.digest(FAMILY, person, chat_id, talk.last_id)
    if await practice_store.find(db, tenant_id=tenant, person_id=person, claim=claim):
        return
    states = [one["state"] for one in found["said"]]
    attempt, _ = await practice_store.begin(
        db,
        tenant_id=tenant,
        person_id=person,
        family=FAMILY,
        claim=claim,
        snapshot={
            "buyer_id": card["id"],
            "version": card["version"],
            "turns": talk.seller_turns,
            "right": states.count("right"),
            "wrong": states.count("wrong"),
            "unsure": states.count("unsure"),
            "again": found["again"],
        },
        now=now,
    )
    practice_store.finish(attempt, now)
    await db.flush()


async def stands(db: AsyncSession, tenant: UUID, person: UUID, now: datetime) -> dict[str, str]:
    """How this person stands with each buyer: ``done`` once a talk had no wrong must-know,
    ``again`` until then."""
    out: dict[str, str] = {}
    for _, kept in await practice_store.results(
        db, tenant_id=tenant, people=[person], family=FAMILY, since=now - PLAYED
    ):
        card = str(kept.get("buyer_id"))
        if not kept.get("again"):
            out[card] = "done"
        else:
            out.setdefault(card, "again")
    return out
