""" "What do I say?" on an open lead: the founder's approved answers, theirs first that fit what
this customer wrote last, each in the founder's own words with one line to say.

No AI takes part. Where no approved answer fits, that is all the page says, and a seller can
ask the founder, once, with the words shown before they go and the buyer's name and number
taken out. The answer comes back to the lead it was asked from, for the one who asked."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final
from uuid import UUID

from pydantic import Field
from sqlalchemy import select

from ac_platform.ask_dipak import founders_brain as brain
from ac_platform.ask_dipak import founders_brain_asks as asks
from ac_platform.ask_dipak import founders_brain_notice as notice
from ac_platform.ask_dipak import seller_path
from ac_platform.ask_dipak.founders_brain_match import fit
from ac_platform.lead_desk.contracts import SAY_ASK, Command, Model
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.models import (
    Lead,
    LeadEvent,
    LeadSocialMessage,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.say import switch
from ac_platform.lead_desk.say.words import SAFE_LINE, line_of, nameless

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

MOST: Final = 40
FOUND: Final = 5
REFUSED: Final[dict[str, tuple[int, str]]] = {
    "day_full": (429, "You asked 10 questions today. Ask again tomorrow."),
    "full": (409, "Too many questions wait already. Ask your founder in person."),
    "answered": (409, "This is answered already."),
}


class SayAnswer(Model):
    """An approved answer, whole and unchanged; ``line`` is a short piece of it to say."""

    key: str
    question: str
    answer: str
    line: str | None = None
    by: str
    approved_at: datetime
    #: It answers what they asked; else it is only near.
    fits: bool = False


class SayAsk(Model):
    """A question this person asked the founder from this lead."""

    id: str
    question: str
    asked_at: datetime
    answer: str | None = None
    by: str | None = None
    only_you: bool = False
    #: What to say meanwhile, once the owner's time has passed.
    safe: str | None = None


class SayPage(Model):
    can_ask: bool
    #: The owner: writes the answer themselves.
    can_write: bool
    #: What the customer wrote last, when the answers on top are for that.
    wrote: str | None = None
    answers: tuple[SayAnswer, ...] = ()
    asks: tuple[SayAsk, ...] = ()


class SayFound(Model):
    answers: tuple[SayAnswer, ...] = ()
    #: The question as it would go to the founder, without the buyer in it.
    ask: str = ""


class SayWords(Command):
    words: str = Field(min_length=2, max_length=1000)


class SayQuestion(Command):
    command_id: UUID
    question: str = Field(min_length=1, max_length=brain.MAX_QUESTION)


class SayAsked(Model):
    """Asked, or the approved answer that is there already."""

    known: SayAnswer | None = None
    asks: tuple[SayAsk, ...] = ()


def shown(fact: seller_path.Fact, who: Mapping[UUID, str], *, fits: bool = False) -> SayAnswer:
    return SayAnswer(
        key=fact.key,
        question=fact.question,
        answer=fact.answer,
        line=line_of(fact.answer),
        by=who.get(fact.approved_by, "Your founder"),
        approved_at=fact.approved_at,
        fits=fits,
    )


def nearest(
    words: str, facts: Mapping[str, seller_path.Fact]
) -> list[tuple[seller_path.Fact, bool]]:
    """The answers about what was asked, the best first, and whether each answers it."""
    found = []
    for fact in facts.values():
        near = fit(words, fact.question, fact.answer, own=fact.key.startswith("own:"))
        if near is not None:
            found.append((near.alone, near.score, fact))
    found.sort(key=lambda row: (row[0], row[1]), reverse=True)
    return [(fact, alone) for alone, _, fact in found[:FOUND]]


async def _names(desk: LeadDesk, facts: Sequence[seller_path.Fact]) -> dict[UUID, str]:
    return await asks.names(desk.db, {fact.approved_by for fact in facts})


async def last_words(desk: LeadDesk, lead_id: UUID) -> str | None:
    """What the customer wrote last, on WhatsApp, Instagram or Messenger."""
    found: list[tuple[datetime, str]] = []
    for model in (LeadWhatsAppMessage, LeadSocialMessage):
        row = (
            await desk.db.execute(
                select(model.created_at, model.body)
                .where(
                    model.tenant_id == desk.tenant_id,
                    model.lead_id == lead_id,
                    model.direction == "in",
                    model.body.is_not(None),
                    model.erased_at.is_(None),
                )
                .order_by(model.created_at.desc())
                .limit(1)
            )
        ).first()
        if row is not None and row[1] and row[1].strip():
            found.append((row[0], row[1].strip()))
    if not found:
        return None
    when, words = max(found, key=lambda one: one[0])
    return words[:500] if desk.now - when <= timedelta(days=30) else None


async def page(desk: LeadDesk, lead_id: UUID) -> SayPage:
    rule = await switch.required(desk)
    lead = await desk._lead(lead_id)
    facts = await seller_path.facts(desk.db, desk.tenant_id)
    wrote = await last_words(desk, lead.id)
    near = nearest(wrote, facts) if wrote else []
    fits = {fact.key for fact, alone in near if alone}
    week = await seller_path.path(desk.db, desk.tenant_id, facts)
    order = [
        *(fact.key for fact, _ in near),
        *(key for key in week.must if key in facts),
        *facts,
    ]
    picked = [facts[key] for key in dict.fromkeys(order)][:MOST]
    who = await _names(desk, picked)
    return SayPage(
        can_ask=not await brain.sees_private(desk.db, desk.tenant_id, desk.viewer.person_id),
        can_write=desk.viewer.role == "owner",
        wrote=wrote[:200] if wrote and near else None,
        answers=tuple(shown(fact, who, fits=fact.key in fits) for fact in picked),
        asks=await mine(desk, lead.id, rule.after),
    )


async def find(desk: LeadDesk, lead_id: UUID, command: SayWords) -> SayFound:
    """The approved answers about these words. Nothing of them is kept."""
    await switch.required(desk)
    lead = await desk._lead(lead_id)
    facts = await seller_path.facts(desk.db, desk.tenant_id)
    near = nearest(command.words, facts)
    who = await _names(desk, [fact for fact, _ in near])
    return SayFound(
        answers=tuple(shown(fact, who, fits=alone) for fact, alone in near),
        ask=_clean(lead, command.words),
    )


def _clean(lead: Lead, words: str) -> str:
    phones: list[Any] = [lead.phone]
    more = (lead.payload or {}).get("phone_numbers")
    phones += [str(one) for one in more] if isinstance(more, list) else []
    return nameless(words, (lead.name,), phones, (lead.company,))[: brain.MAX_QUESTION]


async def mine(desk: LeadDesk, lead_id: UUID, after: int) -> tuple[SayAsk, ...]:
    """What this person asked from this lead, and what came of it."""
    linked = (
        await desk.db.scalars(
            select(LeadEvent.data[SAY_ASK].as_string())
            .where(
                LeadEvent.tenant_id == desk.tenant_id,
                LeadEvent.lead_id == lead_id,
                LeadEvent.kind == "edited",
                LeadEvent.actor_person_id == desk.viewer.person_id,
                LeadEvent.data[SAY_ASK].as_string().is_not(None),
            )
            .order_by(LeadEvent.created_at.desc())
            .limit(20)
        )
    ).all()
    if not linked:
        return ()
    found = await asks.in_chat(desk.db, desk.tenant_id, desk.viewer.person_id, set(linked))
    out = []
    for ask_id in dict.fromkeys(linked):
        one = found.get(ask_id)
        # Answered, and put away since: nothing is left to say.
        if one is None or (one["answered"] and not one["answer"]):
            continue
        asked_at = datetime.fromisoformat(one["asked_at"])
        late = not one["answered"] and desk.now - asked_at >= timedelta(minutes=after)
        out.append(
            SayAsk(
                id=ask_id,
                question=one["question"],
                asked_at=asked_at,
                answer=one["answer"],
                by=one["by"],
                only_you=one["only_you"] and one["answered"],
                safe=SAFE_LINE if late else None,
            )
        )
    return tuple(out)


async def ask(desk: LeadDesk, lead_id: UUID, command: SayQuestion) -> SayAsked:
    """Takes a question to the founder from this lead. Another seller's same question is the
    same one; an approved answer that is there already comes back instead."""
    rule = await switch.required(desk)
    db, tenant, person = desk.db, desk.tenant_id, desk.viewer.person_id
    if await brain.sees_private(db, tenant, person):
        raise DeskError(403, "You can write this answer yourself.")
    lead = await desk._lead(lead_id, lock=True)
    if await desk._command_seen(command.command_id) is not None:
        return SayAsked(asks=await mine(desk, lead.id, rule.after))
    words = _clean(lead, command.question)
    facts = await seller_path.facts(db, tenant)
    known = next((fact for fact in facts.values() if asks.same(words, fact.question)), None)
    if known is not None:
        return SayAsked(
            known=shown(known, await _names(desk, [known]), fits=True),
            asks=await mine(desk, lead.id, rule.after),
        )
    told = next(
        (
            one
            for one in await asks.kept(db, tenant)
            if one.to == "askers"
            and one.asker(person)
            and any(asks.same(words, said) for said in one.said)
        ),
        None,
    )
    if told is None:
        try:
            asked = await asks.ask(db, tenant, person, words, desk.now, anyway=True)
        except asks.Refused as error:
            raise DeskError(*REFUSED[error.code]) from None
        except ValueError:
            raise DeskError(422, "Write your question.") from None
        assert asked.ask is not None
        if asked.new:
            await notice.asked(db, tenant, desk.now)
        told = asked.ask
    # Which lead it was about stays here, with the lead; the founder's list never says it.
    desk._event(lead, "edited", {SAY_ASK: told.id}, actor=person, command_id=command.command_id)
    await db.flush()
    return SayAsked(asks=await mine(desk, lead.id, rule.after))
