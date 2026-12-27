"""The training chat: somebody of the company plays a hard customer, the AI answers as it would
answer by itself, and what it should have said is kept for the next one.

- Six customers, each with four lines in Marathi, Hindi, English and the mixed way people type
  (``practice_customers.json``); the trainer may also write his own. A line is a "Try it" row
  (``LeadAiReply``, mode "try"): no lead, nothing sent, emptied after a day. The rows of one talk
  carry the talk's id where a real row has its message (``message_id``), and the AI reads them
  again as the chat so far (``history``).
- "Say it like this" is kept only after his yes: as the answer to that one question
  (``training.save_fact``) or as the company's own words for such a moment (``rules.Settings.ways``,
  ``save_way``). Those words name no amount and give no promise: they show how to talk.
- What it can do already is counted from what is really there (``score``): the places it was
  taught, and for each customer how many of the four lines were found good or were taught.
- Anger is always a person's. The angry customer shows that the AI calls one.

Marks and words lie in the same settings row as the rest of the training; one company's never
reach another's.
"""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from functools import cache
from importlib.resources import files
from typing import Any, Final, Literal, get_args
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk.ai_replies import closing, holding, intent, prompt, rules
from ac_platform.lead_desk.models import LeadAiReply
from ac_platform.lead_desk.store import DeskError

KEY: Final = "practice"
Kind = Literal["cold", "price", "burnt", "confused", "twisted", "angry"]
KINDS: Final[tuple[Kind, ...]] = get_args(Kind)
Tongue = Literal["mr", "hi", "en", "mix"]
TONGUES: Final[tuple[Tongue, ...]] = get_args(Tongue)
#: So many of a customer's four lines, and the AI can handle him.
ENOUGH: Final = 3
#: One talk, and how long it may go on.
MOST_TURNS: Final = 30
TALK_WITHIN: Final = timedelta(hours=12)
GOOD, TAUGHT = 1, 2
NOT_HERE: Final = "That answer isn't here any more. Start a new talk."
NO_AMOUNT: Final = "Leave the amount out. Prices stand in your answers."
NO_PROMISE: Final = "The AI may not promise this by itself. Say it another way."
NO_CONTACT: Final = "Leave numbers, mails and links out."
NOT_FREE: Final = "Your answers don't say that this is free. Write it there first."
A_PERSON: Final = "An angry customer always gets a person."


@dataclass(frozen=True, slots=True)
class Line:
    id: str
    says: Mapping[Tongue, str]


@dataclass(frozen=True, slots=True)
class Customer:
    lines: tuple[Line, ...]
    #: How he passes over a question of ours before he goes on.
    leaves: Mapping[Tongue, str]


@cache
def customers() -> dict[Kind, Customer]:
    raw = json.loads(files(__package__).joinpath("practice_customers.json").read_text("utf-8"))
    return {
        kind: Customer(
            tuple(
                Line(one["id"], {tongue: one[tongue] for tongue in TONGUES})
                for one in raw["kinds"][kind]["lines"]
            ),
            {tongue: raw["kinds"][kind]["leaves"][tongue] for tongue in TONGUES},
        )
        for kind in KINDS
    }


# ----- what stands ----------------------------------------------------------------------


def marks(data: Mapping[str, Any]) -> dict[Kind, dict[str, int]]:
    """The lines of each customer that were found good, or taught."""
    raw = data.get(KEY)
    raw = raw if isinstance(raw, Mapping) else {}
    out: dict[Kind, dict[str, int]] = {}
    for kind, customer in customers().items():
        kept = raw.get(kind)
        kept = kept if isinstance(kept, Mapping) else {}
        out[kind] = {
            line.id: kept[line.id] for line in customer.lines if kept.get(line.id) in (GOOD, TAUGHT)
        }
    return out


def marked(data: Mapping[str, Any], kind: Kind, line: str, mark: int | None) -> dict[str, Any]:
    """The training's data with one line marked (None: not good yet)."""
    if all(one.id != line for one in customers()[kind].lines):
        raise DeskError(422, NOT_HERE)
    now = marks(data)
    now[kind].pop(line, None)
    if mark is not None:
        now[kind][line] = mark
    return {KEY: {name: kept for name, kept in now.items() if kept}}


def handles(done: Mapping[str, int]) -> bool:
    return len(done) >= ENOUGH


# ----- the customer's next words --------------------------------------------------------


def next_line(kind: Kind, used: Sequence[str], done: Mapping[str, int]) -> Line | None:
    """The first line of his not said in this talk, those that are not good yet before the
    others; None: he said everything."""
    left = [line for line in customers()[kind].lines if line.id not in used]
    return next((line for line in left if line.id not in done), left[0] if left else None)


def words_of(kind: Kind, line: Line, tongue: Tongue, last: str | None) -> str:
    """What he writes now: behind a question of ours he first passes over it."""
    said = line.says[tongue]
    if last and closing.questions(last):
        return f"{customers()[kind].leaves[tongue]} {said}"
    return said


# ----- the talk so far ------------------------------------------------------------------


async def rows_of(
    db: AsyncSession, tenant_id: UUID, talk: UUID, *, before: datetime
) -> list[LeadAiReply]:
    """The turns of this talk before now, the oldest first."""
    found = await db.scalars(
        select(LeadAiReply)
        .where(
            LeadAiReply.tenant_id == tenant_id,
            LeadAiReply.mode == "try",
            LeadAiReply.message_id == talk,
            LeadAiReply.created_at < before,
            LeadAiReply.created_at >= before - TALK_WITHIN,
        )
        .order_by(LeadAiReply.created_at.desc())
        .limit(MOST_TURNS)
    )
    return list(reversed(found.all()))


def answered(row: LeadAiReply, settings: rules.Settings) -> str | None:
    """What the customer read: the AI's words, or the line that a person will write."""
    if row.outcome == "drafted":
        return row.draft
    if row.outcome not in ("handoff", "opted_out"):
        return None
    return told(row, settings)


def told(row: LeadAiReply, settings: rules.Settings) -> str | None:
    if row.reason == "opt_out":
        return None  # nothing is sent after a stop
    return holding.told(row.reason, row.sample, settings.business_name)


def turns_of(rows: Sequence[LeadAiReply], settings: rules.Settings) -> list[prompt.Turn]:
    out: list[prompt.Turn] = []
    for row in rows:
        if not row.sample:
            continue
        out.append(prompt.Turn("in", row.sample, at=row.created_at))
        words = answered(row, settings)
        if words:
            out.append(prompt.Turn("out", words, at=row.created_at))
    return out


def offered(rows: Sequence[LeadAiReply], talk: closing.Talk) -> tuple[closing.Offered, ...]:
    """The two times the last answer offered. They stand nowhere but in its words, so they are
    worked out again as they were then."""
    row = rows[-1] if rows else None
    if row is None or row.outcome != "drafted" or not closing.is_offer(row.draft):
        return ()
    then = replace(talk, now=row.created_at)
    for what in dict.fromkeys((talk.what, "call")):
        times = then.times(what)
        if len(times) == 2 and all(closing.names(row.draft or "", at) for at in times):
            return (closing.Offered(what, times),)
    return ()


# ----- the company's own words for a moment ---------------------------------------------


def way(words: str | None) -> str:
    """The words as they may be kept, or why not."""
    said = rules.one_line(words)
    if len(said) < 2:
        raise DeskError(422, "Say how it should answer.")
    if len(said) > rules.WAY_LIMIT:
        raise DeskError(422, f"Keep it under {rules.WAY_LIMIT} letters.")
    if intent.money(said):
        raise DeskError(422, NO_AMOUNT)
    if prompt.cover(said) != said or rules.has_contact(said):
        raise DeskError(422, NO_CONTACT)
    if closing.overstates(said, "") is not None or intent.softens(said, ""):
        raise DeskError(422, NO_PROMISE)
    return said


def with_way(settings: rules.Settings, kind: Kind, words: str) -> list[dict[str, str]]:
    """The company's words with these for one moment: the newest first, the oldest goes."""
    moment = next((name for name in rules.MOMENTS if name == kind), None)
    if moment is None:
        raise DeskError(409, A_PERSON)
    said = way(words)
    if closing.free_unsaid(said, settings.known()) is not None:
        raise DeskError(422, NOT_FREE)  # the AI may only say it where the facts do
    mine = [said, *(one for name, one in settings.ways if name == moment and one != said)]
    rest = [(name, one) for name, one in settings.ways if name != moment]
    kept = [*((moment, one) for one in mine[: rules.MOST_WAYS]), *rest]
    return [{"moment": name, "words": one} for name, one in kept]


def without_way(settings: rules.Settings, words: str) -> list[dict[str, str]]:
    said = rules.one_line(words)
    return [{"moment": name, "words": one} for name, one in settings.ways if one != said]


# ----- what it can do already -----------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Lesson:
    """One thing to teach next: a place of the training, the open questions, or a customer."""

    kind: Literal["place", "asked", "customer"]
    id: str
    count: int = 0


def lessons(
    missing: Sequence[str], open_questions: int, done: Mapping[Kind, Mapping[str, int]]
) -> list[Lesson]:
    """What is weakest, the three that matter most: what customers wait for, then what it can't
    know, then the customers it was tried on least."""
    out = [Lesson("asked", "asked", open_questions)] if open_questions else []
    out += [Lesson("place", one) for one in missing]
    weak = [kind for kind in KINDS if not handles(done[kind])]
    order: Final[tuple[Kind, ...]] = ("price", "burnt", "cold", "confused", "twisted", "angry")
    weak.sort(key=lambda kind: (len(done[kind]), order.index(kind)))
    return [*out, *(Lesson("customer", kind, len(done[kind])) for kind in weak)][:3]


__all__ = [
    "GOOD",
    "KINDS",
    "TAUGHT",
    "TONGUES",
    "Kind",
    "Tongue",
    "lessons",
    "marked",
    "marks",
    "next_line",
    "rows_of",
    "turns_of",
    "with_way",
    "without_way",
    "words_of",
]
