"""The training chat over HTTP (/v1/lead-desk/ai-replies/training/practice...).

Whoever manages leads may talk with the AI; only owners and admins (``org.manage``) keep an
answer, a mark or a yes. A turn is a "Try it" row (``GET /ai-replies/try/{id}`` tells how it
stands); what is kept answers with the whole training, as ``training_http`` does. Nothing here
reaches a customer.
"""

from __future__ import annotations

from typing import Any, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

from ac_platform.lead_desk.ai_replies import practice, rules, service, training
from ac_platform.lead_desk.ai_replies.training_http import PATH as TRAINING
from ac_platform.lead_desk.ai_replies.training_http import DeskFor, Switch, _Command
from ac_platform.lead_desk.models import LeadAiReply
from ac_platform.lead_desk.store import DeskError

PATH = f"{TRAINING}/practice"


class SayCommand(_Command):
    """The customer's next words: his own next line, or what the trainer writes."""

    talk: UUID | None = None
    kind: practice.Kind
    tongue: practice.Tongue
    words: str | None = Field(default=None, min_length=1, max_length=500)
    line: str | None = Field(default=None, max_length=24)  # the same line once more
    used: list[str] = Field(default_factory=list, max_length=12)


class SaidView(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)
    talk: UUID
    reply_id: UUID | None  # None: he has said everything
    words: str
    #: The same without what he passes over first: what an answer is kept for.
    asks: str
    line: str | None
    #: He has another line of his own after this one.
    more: bool


class MarkCommand(_Command):
    kind: practice.Kind
    line: str = Field(max_length=24)
    good: bool


class KeepCommand(_Command):
    """What it should have said: for this one question, or for every such moment."""

    kind: practice.Kind
    scope: Literal["question", "moment"]
    words: str = Field(min_length=1, max_length=1000)
    # As long as his own words may be: ``things.answer`` says it when that is too long.
    question: str | None = Field(default=None, max_length=500)
    line: str | None = Field(default=None, max_length=24)


class DropCommand(_Command):
    words: str = Field(min_length=1, max_length=rules.WAY_LIMIT)


class BetterCommand(_Command):
    keep: bool
    seen: str | None = Field(default=None, max_length=64)  # the card's mark


def add_practice_routes(router: APIRouter, desk_for: DeskFor, switch: Switch) -> None:
    whole: dict[str, Any] = {
        "response_model": training.TrainingView,
        "response_model_by_alias": True,
    }

    async def shown(desk: Any) -> training.TrainingView:
        return await training.view(desk, *await switch(desk.db, desk.tenant_id))

    @router.post(f"{PATH}/say", response_model=SaidView, response_model_by_alias=True)
    async def say(command: SayCommand, request: Request, response: Response) -> SaidView:
        """One turn: the customer writes, and the AI is asked for its answer."""
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            available, paused = await switch(desk.db, desk.tenant_id)
            if not available:
                raise DeskError(409, "AI replies are switched off for now.")
            talk = command.talk or uuid4()
            _, config = await desk.settings()
            before = await practice.rows_of(desk.db, desk.tenant_id, talk, before=desk.now)
            if len(before) >= practice.MOST_TURNS:
                raise DeskError(409, "This talk is long enough. Start a new one.")
            line = None
            words = command.words
            used = list(command.used)
            if words is None:
                done = practice.marks(training.stored(config))[command.kind]
                lines = practice.customers()[command.kind].lines
                line = (
                    next((one for one in lines if one.id == command.line), None)
                    if command.line
                    else practice.next_line(command.kind, used, done)
                )
                if line is None:
                    return SaidView(
                        talk=talk, reply_id=None, words="", asks="", line=None, more=False
                    )
                last = practice.answered(before[-1], rules.read(config)) if before else None
                words = practice.words_of(command.kind, line, command.tongue, last)
                used.append(line.id)
            row = LeadAiReply(
                id=uuid4(),
                tenant_id=desk.tenant_id,
                channel="whatsapp",
                mode="try",
                message_id=talk,
                sample=words,
                outcome="queued",
                requested_by_person_id=desk.viewer.person_id,
                created_at=desk.now,
            )
            ready = await service.prepare_practice(desk.db, row, now=desk.now)
            settled = service.decide(ready)
            if settled is not None and settled.outcome == "opted_out":
                settled = service.Outcome("handoff", settled.reason)  # nobody is on a list here
            if settled is None and paused:
                settled = service.Outcome("paused", "budget")
            if settled is not None:
                service.apply(row, ready, settled, now=desk.now)
                row.settled_at = desk.now
            desk.db.add(row)
            await desk.db.flush()
            left = [one for one in practice.customers()[command.kind].lines if one.id not in used]
            return SaidView(
                talk=talk,
                reply_id=row.id,
                words=words,
                asks=line.says[command.tongue] if line is not None else words,
                line=line.id if line is not None else None,
                more=bool(left),
            )

    @router.put(f"{PATH}/mark", **whole)
    async def mark(
        command: MarkCommand, request: Request, response: Response
    ) -> training.TrainingView:
        async with desk_for(request, response, write=True) as desk:
            training.teaches(desk)
            await training.mark_line(desk, command.kind, command.line, command.good)
            return await shown(desk)

    @router.put(f"{PATH}/keep", **whole)
    async def keep(
        command: KeepCommand, request: Request, response: Response
    ) -> training.TrainingView:
        """The trainer's yes to his own words."""
        async with desk_for(request, response, write=True) as desk:
            training.teaches(desk)
            if command.scope == "moment":
                await training.save_way(desk, command.kind, command.words, command.line)
            else:
                asks = command.question or ""
                await training.save_fact(desk, asks, command.words, person=False, ref=None)
                if command.line:
                    await training.taught_line(desk, command.kind, command.line)
            return await shown(desk)

    @router.post(f"{PATH}/drop", **whole)
    async def drop(
        command: DropCommand, request: Request, response: Response
    ) -> training.TrainingView:
        """Words for a moment, taken back."""
        async with desk_for(request, response, write=True) as desk:
            training.teaches(desk)
            await training.drop_way(desk, command.words)
            return await shown(desk)

    @router.post(f"{TRAINING}/better/{{better_id}}", **whole)
    async def better(
        better_id: str, command: BetterCommand, request: Request, response: Response
    ) -> training.TrainingView:
        """Yes or no to what a teammate wrote instead of the AI's draft."""
        async with desk_for(request, response, write=True) as desk:
            training.teaches(desk)
            await training.settle_better(desk, better_id, command.keep, command.seen)
            return await shown(desk)


__all__ = ["add_practice_routes"]
