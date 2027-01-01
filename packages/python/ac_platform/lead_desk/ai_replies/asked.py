"""What customers asked and the AI could not answer, as questions for the owner.

Worked out each time from the hand-offs of the last thirty days; no copy of anybody's words is
kept. Before a question is shown it is cleaned (``question_of``): numbers, mails, links and the
customer's own name are out, and a message with something private in it is left out whole. The
same question in other words, in English, Hinglish or Hindi, is one card (``grouped``), counted
in customers and not in messages.
"""

from __future__ import annotations

import asyncio
import re
from collections.abc import Callable, Collection, Iterable, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from difflib import SequenceMatcher
from typing import Any, Final
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from ac_platform.ask_dipak.founders_brain_match import fit
from ac_platform.identity.models import Person
from ac_platform.lead_desk import purposes
from ac_platform.lead_desk.ai_replies import closing, from_calls, intent, prompt, rules
from ac_platform.lead_desk.models import (
    Lead,
    LeadAiReply,
    LeadSocialMessage,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.store import person_name
from ac_platform.lead_desk.whatsapp.things import question_id

LOOK_BACK: Final = timedelta(days=30)
NEWEST: Final = 300
MOST_GROUPS: Final = 60
SHOWN: Final = 7
LONGEST: Final = 160
ANSWER_LIMIT: Final = 1000
# A teammate's own answer in that chat counts as the answer to it for this long.
ANSWERED_IN: Final = timedelta(hours=24)
REASONS: Final = ("unsure", "blocked_reply")

_SENTENCE: Final = re.compile(r"[^.!?\u0964\n]+(?:[.!?\u0964]+|\n|$)")
_AMOUNT: Final = re.compile(
    r"(?:₹|(?<!\w)(?:rs\.?|inr|rupees))\s?\d[\d,.]*(?:\s?(?:k|lakhs?|lacs?|crores?|cr|thousand)(?!\w))?"
    r"|\d[\d,.]*\s?(?:%|/-|(?:k|lakhs?|lacs?|crores?|cr|thousand|hazaa?r|rupees|rs|percent|"
    r"लाख|करोड|करोड़|कोटी|हजार|हज़ार|रुपये|रुपए|टक्के)(?!\w))",
    re.IGNORECASE,
)
_HOME: Final = re.compile(
    r"(?<!\w)(?:flat|house|plot|shop|room|door|bungalow|wing)\s?(?:no\.?|number|#)\s?\w"
    r"|(?<!\w)(?:my|our|mera|meri|maza|majha|mazi)\s(?:home |full )?"
    r"(?:address|pata|patta|number)(?!\w)"
    r"|पता|पत्ता",
    re.IGNORECASE,
)
# "My name is ...": the part up to the next comma goes, whoever it names.
_INTRO: Final = re.compile(
    r"(?:(?<!\w)(?:my name is|myself|mera na+m|maz[ae] na+v|majh[ae] na+v)|मेरा नाम|माझे नाव|माझं नाव)"
    r"(?!\w)\s*[^,.!?\n]{1,40}(?:[,.!?\n]|\s(?:hai|ahe|aahe|है|आहे)(?!\w))",
    re.IGNORECASE,
)
# "This is Asha, ...", "I am Asha Fictional from ...": only with a name written as one.
_I_AM: Final = re.compile(
    r"(?<!\w)(?:[Tt]his is|[Ii] ?(?:am|'m)|[Mm]ain|[Mm]i)(?:\s[A-Z][a-z]+){1,2}"
    r"(?:\s(?:here|hoon|hun|ahe|aahe|from [A-Z]\w+))?(?=\s?(?:[,.!?\n]|and\s|$))"
)
# "I live at B-12 Fictional Park, ...": where one person lives, up to the next comma. Only as a
# part that begins so: "Can I stay for two nights?" is a question for a hotel.
_LIVES: Final = re.compile(
    r"(?:^|(?<=,\s)|(?<=;\s)|(?<=and\s))(?:"
    r"(?:i|we)(?:'m| am| are)? (?:live|stay|reside|living|staying) (?:at|in|near|on)(?!\w)"
    r"[^,.!?\n]{1,80}"
    r"|(?:main|mai|hum|mi|amhi|aamhi)\s[^,.!?\n]{1,60}?\s(?:reht[aei]|raha?t[aeio])(?!\w)[^,.!?\n]{0,12}"
    r"|(?:मैं|हम|मी|आम्ही)\s[^,.!?\n]{1,60}?\s(?:रहता|रहती|रहते|राहतो|राहते)(?!\w)[^,.!?\n]{0,12}"
    r")(?:[,.!?\n]|$)",
    re.IGNORECASE,
)
# "my daughter Riya": who it is stays, the name goes.
_FAMILY: Final = re.compile(
    r"(?<!\w)((?:[Mm]y|[Oo]ur|[Mm]er[aei]|[Mm]az[aei]|[Mm]ajh[aei]|[Hh]amar[aei])\s"
    r"(?:daughter|son|wife|husband|father|mother|brother|sister|friend|baby|child|kid|uncle|"
    r"aunty?|cousin|beta|beti|bhai|behen|dost|mulga|mulgi|patni|pati))"
    r"(?:'s name is)?(?:\s[A-Z][a-z]+){1,2}"
)
_HOUSEHOLD: Final = re.compile(r"(?<!\w)(?:mr|mrs|smt)\s+[a-z]{2,}", re.IGNORECASE)
_HELLO: Final = re.compile(
    r"^(?:(?:hi+|hello|hey|namaste|namaskar|good (?:morning|afternoon|evening)|sir|madam|ma'am|ji|"
    r"dear|नमस्ते|नमस्कार|सर|मैडम|मॅडम)(?!\w)[\s,.!-]*)+",
    re.IGNORECASE,
)


def _names(name: str) -> list[str]:
    return [part for part in re.findall(r"[^\W\d_]+", name) if len(part) >= 3]


def nameless(text: str, name: str) -> str:
    """The words without the customer's own name."""
    for part in _names(name):
        text = re.sub(rf"(?<!\w){re.escape(part)}(?!\w)", " ", text, flags=re.IGNORECASE)
    return " ".join(re.sub(r"\s+([,.!?])", r"\1", text).split()).strip(" ,-")


def _private(text: str) -> bool:
    """Something in it still points to one person."""
    if "[" in text or any(
        kind.search(text) for kind in (rules.COVERED, rules._EMAIL, rules._LINK, rules._ADDRESS)
    ):
        return True
    if _HOME.search(text) or _HOUSEHOLD.search(text):
        return True
    rest = _AMOUNT.sub(" ", text)
    return bool(re.search(r"\d(?:[\s,.-]?\d){2,}", rest)) or sum(c.isdigit() for c in rest) >= 6


def question_of(text: str | None, name: str = "") -> str | None:
    """The one question of a message, fit to be read by somebody else; None: none."""
    if (
        not text
        or rules.opt_out(text)
        or rules.may_stop(text)
        or rules.for_a_person(text)
        or intent.is_private(text)
    ):
        return None
    # The full stop of "Mr." ends no sentence.
    covered = re.sub(r"(?<!\w)(mrs?|dr|smt)\.", r"\1", prompt.cover(text), flags=re.IGNORECASE)
    asking = [
        part.strip() for part in _SENTENCE.findall(covered) if intent.asks_something(part.strip())
    ]
    if not asking:
        return None
    said = _FAMILY.sub(r"\1", _I_AM.sub(" ", _INTRO.sub(" ", asking[-1]))).strip()
    greeted = _HELLO.sub("", said)
    if greeted != said:  # "Hi Priya, ...": the one of the team who is greeted
        greeted = re.sub(r"^[A-Z][a-z]+(?:\s(?:ji|sir|madam|ma'am))?\s?,\s*", "", greeted)
    said = _LIVES.sub(" ", _HELLO.sub("", nameless(greeted, name)))
    said = " ".join(re.sub(r"[<>\x00-\x1f]+", " ", said).split()).strip(" ,;:-")
    if len(said.split()) < 2 or len(said) > LONGEST or _private(said):
        return None
    if not intent.asks_something(said):
        return None
    said = said[:1].upper() + said[1:]
    return said if said.endswith("?") else f"{said.rstrip('.!।')}?"


def answer_of(text: str | None, name: str = "") -> str | None:
    """A teammate's own words to a customer, fit to stand as the answer for everybody."""
    said = " ".join(prompt.cover(text or "").split())
    said = nameless(said, name)
    if len(said) < 2 or len(said) > ANSWER_LIMIT or rules.COVERED.search(said):
        return None
    return said


@dataclass(frozen=True, slots=True)
class Heard:
    """One hand-off with the customer's words."""

    reply_id: UUID
    lead_id: UUID
    channel: str
    name: str
    text: str
    at: datetime


@dataclass(slots=True)
class Group:
    """The same question of one or more customers."""

    heard: list[Heard] = field(default_factory=list)
    said: list[str] = field(default_factory=list)

    @property
    def question(self) -> str:
        return min(self.said, key=lambda one: (any(c.isdigit() for c in one), len(one), one))

    @property
    def ids(self) -> set[str]:
        return {question_id(one) for one in self.said}

    @property
    def id(self) -> str:
        return question_id(self.question)

    @property
    def leads(self) -> int:
        return len({one.lead_id for one in self.heard})

    @property
    def last(self) -> datetime:
        return max(one.at for one in self.heard)


def same(one: str, other: str) -> bool:
    if question_id(one) == question_id(other):
        return True
    return any(
        (found := fit(first, second, own=True)) is not None and found.alone
        for first, second in ((one, other), (other, one))
    )


def grouped(
    heard: Iterable[Heard], *, settled: Sequence[str], put_away: Callable[[set[str]], bool]
) -> list[Group]:
    """The open questions, those of most customers first, then the newest. ``settled``: the
    questions that have an answer, a person or no interest; ``put_away``: by their marks."""
    groups: list[Group] = []
    known: dict[str, Group | None] = {}
    for one in heard:
        said = question_of(one.text, one.name)
        if said is None:
            continue
        key = question_id(said)
        if key not in known:
            if any(same(said, other) for other in settled):
                known[key] = None
            else:
                near = next((g for g in groups if any(same(said, s) for s in g.said[:4])), None)
                if near is None and len(groups) < MOST_GROUPS:
                    near = Group()
                    groups.append(near)
                known[key] = near
        group = known[key]
        if group is None:
            continue
        group.heard.append(one)
        if said not in group.said:
            group.said.append(said)
    left = [group for group in groups if not put_away(group.ids)]
    return sorted(left, key=lambda group: (group.leads, group.last), reverse=True)


# ----- the database ---------------------------------------------------------------------


async def heard(
    db: AsyncSession, tenant_id: UUID, now: datetime, *, lead_id: UUID | None = None
) -> list[Heard]:
    """The newest hand-offs for want of an answer, with the message each one was about."""
    found: list[Heard] = []
    for table, channel in (
        (LeadWhatsAppMessage, LeadAiReply.channel == "whatsapp"),
        (LeadSocialMessage, LeadAiReply.channel != "whatsapp"),
    ):
        message: Any = table
        query = (
            select(
                LeadAiReply.id,
                LeadAiReply.lead_id,
                LeadAiReply.channel,
                Lead.name,
                message.body,
                LeadAiReply.created_at,
            )  # fmt: skip
            .join(message, message.id == LeadAiReply.message_id)
            .join(Lead, Lead.id == LeadAiReply.lead_id)
            .where(
                LeadAiReply.tenant_id == tenant_id,
                message.tenant_id == tenant_id,
                Lead.tenant_id == tenant_id,
                channel,
                LeadAiReply.outcome == "handoff",
                LeadAiReply.reason.in_(REASONS),
                LeadAiReply.mode.in_(("auto", "suggest")),
                LeadAiReply.erased_at.is_(None),
                LeadAiReply.created_at >= now - LOOK_BACK,
                message.direction == "in",
                message.erased_at.is_(None),
                message.body.is_not(None),
            )
            .order_by(LeadAiReply.created_at.desc())
            .limit(NEWEST)
        )
        if table is LeadWhatsAppMessage:
            # One they took back is not asked any more.
            query = query.where(message.media["deleted"].as_string().is_(None))
        if lead_id is not None:
            query = query.where(LeadAiReply.lead_id == lead_id)
        found += [Heard(*row) for row in (await db.execute(query)).tuples()]
    return sorted(found, key=lambda one: one.at, reverse=True)[:NEWEST]


async def teammate(db: AsyncSession, group: Group) -> tuple[str, str] | None:
    """What somebody of the team wrote to one of them soon after: (the words, their name)."""
    for one in sorted(group.heard, key=lambda item: item.at, reverse=True)[:5]:
        # An answer that may be made from a phone call is no fact for every customer
        # (``from_calls``): what the company is taught goes to every AI company.
        lead = await db.get(Lead, one.lead_id)
        if lead is None or await from_calls.touched(db, lead):
            continue
        table: Any = LeadWhatsAppMessage if one.channel == "whatsapp" else LeadSocialMessage
        query = select(table.body, table.sent_by_person_id).where(
            table.lead_id == one.lead_id,
            table.direction == "out",
            table.auto.is_(None),
            table.kind == "text",
            table.status != "failed",
            table.erased_at.is_(None),
            table.created_at > one.at,
            table.created_at <= one.at + ANSWERED_IN,
        )
        if one.channel != "whatsapp":
            query = query.where(table.channel == one.channel)
        row = (await db.execute(query.order_by(table.created_at).limit(1))).first()
        words = answer_of(row[0], one.name) if row is not None else None
        if row is None or words is None:
            continue
        person = await db.get(Person, row[1]) if row[1] else None
        return words, person_name(person).split()[0] if person is not None else "Your team"
    return None


# ----- what a person wrote instead of the AI's draft ---------------------------------------


# The person's words are the AI's own, a little changed: nothing to learn from.
ALIKE: Final = 0.8
FEW_WORDS: Final = 4


@dataclass(frozen=True, slots=True)
class Better:
    """The AI had an answer ready and somebody of the team wrote his own."""

    question: str
    draft: str
    words: str
    person_id: UUID | None
    at: datetime

    @property
    def id(self) -> str:
        """Never the mark of an open question (``question_id``)."""
        return f"b{question_id(self.question)}"


def _plain(text: str) -> str:
    return " ".join(re.findall(r"[^\W_]+", text.casefold()))


def better_than(draft: str, body: str | None, name: str, prices: bool) -> str | None:
    """The person's words, where they are another answer and one that holds for everybody: no
    time of one customer, no promise, and an amount only where the AI may name prices."""
    said = answer_of(body, name)
    if said is None or len(said.split()) < FEW_WORDS or _private(said):
        return None
    if SequenceMatcher(None, _plain(draft), _plain(said)).ratio() >= ALIKE:
        return None
    if (intent.money(said) and not prices) or intent.promises(said) or intent.bargains(said):
        return None
    if rules.wants_time(said) or closing.overstates(said, "") is not None:
        return None
    return said


def once_each(rows: Iterable[Better], closed: Collection[str]) -> list[Better]:
    """One card for each question, with its newest answer. A yes or no counts for the question
    in whatever words it was asked, so that none comes back in another wording."""
    groups: list[tuple[Better, set[str]]] = []
    for one in rows:
        near = next(
            (g for g in groups if one.id in g[1] or same(one.question, g[0].question)), None
        )
        if near is not None:
            near[1].add(one.id)
        elif len(groups) < MOST_GROUPS:
            groups.append((one, {one.id}))
    return [one for one, ids in groups if not ids & set(closed)]


async def better(
    db: AsyncSession, tenant_id: UUID, now: datetime, *, prices: bool, closed: set[str]
) -> list[Better]:
    """What the team wrote instead of the AI's draft, the newest first; none that was settled."""
    found: list[Better] = []
    for table, channel in (
        (LeadWhatsAppMessage, LeadAiReply.channel == "whatsapp"),
        (LeadSocialMessage, LeadAiReply.channel != "whatsapp"),
    ):
        theirs: Any = aliased(table)
        ours: Any = aliased(table)
        whatsapp = table is LeadWhatsAppMessage
        first = (
            select(ours.id)
            .where(
                ours.tenant_id == tenant_id,
                ours.lead_id == LeadAiReply.lead_id,
                ours.direction == "out",
                # Written by hand: not the line that a person will write, nor a fixed text.
                ours.auto.is_(None),
                ours.kind == "text",
                ours.status != "failed",
                ours.erased_at.is_(None),
                ours.created_at > theirs.created_at,
                ours.created_at <= theirs.created_at + ANSWERED_IN,
                *(
                    [ours.media["deleted"].as_string().is_(None)]  # taken back
                    if whatsapp
                    else [ours.channel == LeadAiReply.channel]
                ),
            )
            .order_by(ours.created_at)
            .limit(1)
            .correlate(LeadAiReply, theirs)
            .scalar_subquery()
        )
        answer: Any = aliased(table)
        query = (
            select(
                theirs.body,
                Lead,
                LeadAiReply.draft,
                answer.body,
                answer.sent_by_person_id,
                answer.created_at,
            )
            .select_from(LeadAiReply)
            .join(theirs, theirs.id == LeadAiReply.message_id)
            .join(Lead, Lead.id == LeadAiReply.lead_id)
            .join(answer, answer.id == first)
            .where(
                LeadAiReply.tenant_id == tenant_id,
                theirs.tenant_id == tenant_id,
                Lead.tenant_id == tenant_id,
                channel,
                LeadAiReply.mode.in_(("auto", "suggest")),
                LeadAiReply.outcome.in_(("drafted", "handoff")),
                LeadAiReply.draft.is_not(None),
                LeadAiReply.erased_at.is_(None),
                LeadAiReply.created_at >= now - LOOK_BACK,
                theirs.direction == "in",
                theirs.erased_at.is_(None),
                theirs.body.is_not(None),
                purposes.sales(tenant_id),  # what is said to a partner teaches no seller
            )
            .order_by(answer.created_at.desc())
            .limit(NEWEST)
        )
        if whatsapp:
            query = query.where(theirs.media["deleted"].as_string().is_(None))
        called: dict[UUID, bool] = {}
        for body, lead, draft, said, person, at in (await db.execute(query)).tuples():
            question = question_of(body, lead.name)
            words = better_than(draft, said, lead.name, prices) if question is not None else None
            if question is None or words is None:
                continue
            if lead.id not in called:
                called[lead.id] = await from_calls.touched(db, lead)
            if not called[lead.id]:
                # Words from a phone call teach nothing to an AI that reads chats (``teammate``).
                found.append(Better(question, draft, words, person, at))
    found.sort(key=lambda one: one.at, reverse=True)
    return await asyncio.to_thread(once_each, found, closed)


__all__ = [
    "SHOWN",
    "Better",
    "Group",
    "Heard",
    "answer_of",
    "better",
    "better_than",
    "grouped",
    "heard",
    "question_of",
    "same",
    "teammate",
]
