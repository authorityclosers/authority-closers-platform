"""What the AI knows, over HTTP.

- ``/leads/{id}/ai-memory``: what it knows about one lead, for whoever may answer that lead.
  They put a line right or delete it; a line that changed meanwhile is not touched (409).
- ``/ai-replies/knows``: what it may use beside what it was taught, and which of the founder's
  answers it may tell. Whoever manages leads reads it; owners and admins change it.

Owner-only answers are in none of these, for nobody.
"""

from __future__ import annotations

from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from datetime import date, datetime
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel
from sqlalchemy import select

from ac_platform.ask_dipak import founders_brain
from ac_platform.identity.models import Person
from ac_platform.lead_desk.ai_replies import (
    founder_says,
    knows,
    memory,
    memory_store,
    prompt,
    service,
    training,
)
from ac_platform.lead_desk.models import Lead, LeadDeskSettings
from ac_platform.lead_desk.store import LeadDesk, person_name

DeskFor = Callable[..., AbstractAsyncContextManager[LeadDesk]]


class _Command(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class _View(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class CorrectCommand(_Command):
    value: str = Field(max_length=400)
    seen: str = Field(max_length=400)


class ForgetCommand(_Command):
    seen: str = Field(max_length=400)


class SourceCommand(_Command):
    source: knows.Source
    on: bool


class TellCommand(_Command):
    told: bool
    # The words on the screen when it was switched on: a yes is for these and no others.
    seen: str | None = Field(default=None, max_length=1000)


class FactView(_View):
    id: UUID
    label: str
    value: str
    words: str  # their own words in the chat; empty when a person typed the value
    channel: str
    at: datetime
    due: date | None
    by: str | None  # who put it right
    before: str | None  # what stood here and isn't cleared up


class SentView(_View):
    name: str
    at: datetime


class FromCallView(_View):
    label: str
    value: str
    at: datetime


class LeadMemoryView(_View):
    on: bool
    facts: list[FactView]
    writes: str | None
    sent: list[SentView]
    calls: list[FromCallView]


class AnswerView(_View):
    id: str
    question: str
    words: str  # what the AI would tell of it; empty: only prices stand in it
    told: bool
    fits: bool  # the kind customers usually ask about


class KnowsView(_View):
    chats: bool
    brain: bool
    calls: bool
    has_brain: bool
    has_calls: bool
    answers: list[AnswerView]
    can_change: bool


def how_they_write(writes: memory.Writes) -> str | None:
    """ "Hinglish, short messages"."""
    said = [prompt.TONGUE_NAMES[writes.how]] if writes.how else []
    if writes.short is not None:
        said.append("short messages" if writes.short else "long messages")
    words = ", ".join(said)
    return words[:1].upper() + words[1:] if words else None


async def about(desk: LeadDesk, lead: Lead) -> LeadMemoryView:
    """The same as the AI gets with the next message, from the chat that is the newest."""
    ready = await service.prepare(desk.db, lead, "whatsapp", now=desk.now)
    if not ready.turns:
        for channel in ("instagram", "messenger"):
            other = await service.prepare(desk.db, lead, channel, now=desk.now)
            ready = other if other.turns else ready
    card = ready.card or await memory_store.load(desk.db, lead)
    people = {one.by for one in card.facts if one.by is not None}
    names = {
        person.id: person_name(person)
        for person in (await desk.db.scalars(select(Person).where(Person.id.in_(people)))).all()
    }
    return LeadMemoryView(
        on=ready.card is not None,
        facts=[
            FactView(
                id=one.id,
                label=memory.ABOUT[one.about],
                value=one.value,
                words=one.words,
                channel=one.channel,
                at=one.at,
                due=one.due,
                by=names.get(one.by, "A teammate") if one.by is not None else None,
                before=one.before.value if one.clash and one.before is not None else None,
            )
            for one in card.facts
            if one.id is not None
        ],
        writes=how_they_write(card.writes) if card.facts or card.sent else None,
        sent=[SentView(name=one.name, at=one.at) for one in card.sent],
        calls=[
            FromCallView(label=one.label, value=one.words, at=one.at) for one in ready.private.lines
        ],
    )


async def known(desk: LeadDesk) -> KnowsView:
    row = await desk.db.get(LeadDeskSettings, desk.tenant_id)
    config = (row.config if row else None) or {}
    has_brain = config.get(founders_brain.FLAG) is True
    found = await founder_says.answers(desk.db, desk.tenant_id, config) if has_brain else []
    return KnowsView(
        chats=knows.uses(config, "chats"),
        brain=has_brain and knows.uses(config, "brain"),
        calls=knows.uses(config, "calls"),
        has_brain=has_brain,
        has_calls="calls" in knows.OFFERED,
        answers=[
            AnswerView(
                id=one.id,
                question=one.question,
                words=one.words,
                told=one.told,
                fits=one.fits,
            )
            for one in found
        ],
        can_change=training.may_teach(desk),
    )


def add_memory_routes(router: APIRouter, desk_for: DeskFor) -> None:
    lead_path = "/leads/{lead_id}/ai-memory"
    lead_view: dict[str, Any] = {
        "response_model": LeadMemoryView,
        "response_model_by_alias": True,
    }
    knows_view: dict[str, Any] = {"response_model": KnowsView, "response_model_by_alias": True}

    @router.get(lead_path, **lead_view)
    async def read_lead_memory(
        lead_id: UUID, request: Request, response: Response
    ) -> LeadMemoryView:
        async with desk_for(request, response) as desk:
            return await about(desk, await service.lead_for(desk, lead_id))

    @router.put(f"{lead_path}/{{line_id}}", **lead_view)
    async def correct_lead_memory(
        lead_id: UUID,
        line_id: UUID,
        command: CorrectCommand,
        request: Request,
        response: Response,
    ) -> LeadMemoryView:
        async with desk_for(request, response, write=True) as desk:
            lead = await service.lead_for(desk, lead_id)
            await memory_store.correct(desk, lead, line_id, command.value, seen=command.seen)
            return await about(desk, lead)

    @router.post(f"{lead_path}/{{line_id}}/forget", **lead_view)
    async def forget_lead_memory(
        lead_id: UUID,
        line_id: UUID,
        command: ForgetCommand,
        request: Request,
        response: Response,
    ) -> LeadMemoryView:
        async with desk_for(request, response, write=True) as desk:
            lead = await service.lead_for(desk, lead_id)
            await memory_store.forget(desk, lead, line_id, seen=command.seen)
            return await about(desk, lead)

    @router.get("/ai-replies/knows", **knows_view)
    async def read_knows(request: Request, response: Response) -> KnowsView:
        async with desk_for(request, response) as desk:
            desk._require_manager()
            return await known(desk)

    @router.put("/ai-replies/knows", **knows_view)
    async def switch_knows(
        command: SourceCommand, request: Request, response: Response
    ) -> KnowsView:
        async with desk_for(request, response, write=True) as desk:
            training.teaches(desk)
            knows.switch(await desk.settings_for_edit(), desk, command.source, command.on)
            await desk.db.flush()
            return await known(desk)

    @router.put("/ai-replies/knows/answers/{answer_id}", **knows_view)
    async def tell_answer(
        answer_id: str, command: TellCommand, request: Request, response: Response
    ) -> KnowsView:
        async with desk_for(request, response, write=True) as desk:
            training.teaches(desk)
            await founder_says.tell(
                desk,
                await desk.settings_for_edit(),
                answer_id[:80],
                command.told,
                command.seen,
            )
            return await known(desk)
