"""Teaching the AI over HTTP (/v1/lead-desk/ai-replies/training...).

Whoever manages leads reads it; only owners and admins (``org.manage``) change something. Every
change except those to a customer's question and to Home's strip answers with the whole
training, so that a screen never has to guess what stands now. The rules are in ``training``.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from contextlib import AbstractAsyncContextManager
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk import website_check
from ac_platform.lead_desk.ai_replies import rules, service, training, website_facts
from ac_platform.lead_desk.ai_replies.training import AskedCard, TrainingView, WaitingLead
from ac_platform.lead_desk.store import DeskError, LeadDesk

DeskFor = Callable[..., AbstractAsyncContextManager[LeadDesk]]
Switch = Callable[[AsyncSession, UUID], Awaitable[tuple[bool, bool]]]
PRIVATE = {"Cache-Control": "private, no-store", "Vary": "Cookie"}
PATH = "/ai-replies/training"
Source = Literal["typed", "talk", "found"]


class _Command(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Nothing(_Command):
    """An empty body."""


class CardCommand(_Command):
    value: dict[str, Any] = Field(max_length=8)
    source: Source = "typed"
    ref: str | None = Field(default=None, max_length=80)
    seen: str | None = Field(default=None, max_length=64)


class FactCommand(_Command):
    question: str = Field(max_length=300)
    answer: str | None = Field(default=None, max_length=1000)
    person: bool = False
    source: Source = "typed"
    ref: str | None = Field(default=None, max_length=80)
    # The answer that stood on their screen, or none; a page from before this doesn't say.
    seen: str | None = Field(default=None, max_length=4000)


class WebsiteCommand(_Command):
    address: str | None = Field(default=None, max_length=300)


class TrialCommand(_Command):
    good: bool


class ModeCommand(_Command):
    mode: rules.Mode


class AskedCommand(_Command):
    what: training.What
    question: str | None = Field(default=None, max_length=300)
    answer: str | None = Field(default=None, max_length=1000)


class AskedAnswer(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)
    training: TrainingView
    warn: Literal["price_off"] | None
    waiting: list[WaitingLead]


class AskedForLead(BaseModel):
    card: AskedCard | None


def add_training_routes(router: APIRouter, desk_for: DeskFor, switch: Switch) -> None:
    whole: dict[str, Any] = {
        "response_model": training.TrainingView,
        "response_model_by_alias": True,
    }

    async def shown(desk: LeadDesk) -> training.TrainingView:
        return await training.view(desk, *await switch(desk.db, desk.tenant_id))

    @router.get(PATH, **whole)
    async def read_training(request: Request, response: Response) -> training.TrainingView:
        async with desk_for(request, response) as desk:
            desk._require_manager()
            return await shown(desk)

    @router.put(f"{PATH}/cards/{{card_id}}", **whole)
    async def save_card(
        card_id: training.CardId, command: CardCommand, request: Request, response: Response
    ) -> training.TrainingView:
        async with desk_for(request, response, write=True) as desk:
            training.teaches(desk)
            await training.save_card(
                desk,
                card_id,
                command.value,
                source=command.source,
                ref=command.ref,
                seen=command.seen,
            )
            return await shown(desk)

    @router.put(f"{PATH}/facts", **whole)
    async def save_fact(
        command: FactCommand, request: Request, response: Response
    ) -> training.TrainingView:
        async with desk_for(request, response, write=True) as desk:
            training.teaches(desk)
            await training.save_fact(
                desk,
                command.question,
                command.answer,
                person=command.person,
                ref=command.ref,
                shown="seen" in command.model_fields_set,
                seen=command.seen,
            )
            return await shown(desk)

    @router.post(f"{PATH}/website", **whole)
    async def read_website(
        command: WebsiteCommand, request: Request, response: Response
    ) -> training.TrainingView:
        """Reads the company's own start page. What it says is only shown."""
        async with desk_for(request, response, write=True) as desk:
            training.teaches(desk)
            address = command.address or await training.known_site(desk)
        # Outside the database's hands: a slow website holds nothing here.
        try:
            host, page = await website_check.open_page(address or "")
        except DeskError as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None
        found = await asyncio.to_thread(website_facts.read, page.html) if page else None
        async with desk_for(request, response, write=True) as desk:
            training.teaches(desk)
            await training.keep_website(desk, host, found)
            return await shown(desk)

    @router.put(f"{PATH}/trial", **whole)
    async def save_trial(
        command: TrialCommand, request: Request, response: Response
    ) -> training.TrainingView:
        async with desk_for(request, response, write=True) as desk:
            training.teaches(desk)
            await training.save_trial(desk, command.good)
            return await shown(desk)

    @router.put(f"{PATH}/mode", **whole)
    async def save_mode(
        command: ModeCommand, request: Request, response: Response
    ) -> training.TrainingView:
        async with desk_for(request, response, write=True) as desk:
            training.teaches(desk)
            await training.save_mode(desk, command.mode)
            return await shown(desk)

    @router.get(f"{PATH}/asked", response_model=training.AskedView, response_model_by_alias=True)
    async def read_asked(request: Request, response: Response) -> training.AskedView:
        async with desk_for(request, response) as desk:
            desk._require_manager()
            return await training.asked_view(desk, await training.stand(desk))

    @router.get(
        f"{PATH}/asked/lead/{{lead_id}}", response_model=AskedForLead, response_model_by_alias=True
    )
    async def asked_by_lead(
        lead_id: UUID,
        request: Request,
        response: Response,
        channel: Literal["whatsapp", "messenger", "instagram"] = "whatsapp",
    ) -> AskedForLead:
        async with desk_for(request, response) as desk:
            desk._require_manager()
            lead = await service.lead_for(desk, lead_id)
            return AskedForLead(card=await training.asked_for(desk, lead.id, channel))

    @router.post(
        f"{PATH}/asked/{{asked_id}}", response_model=AskedAnswer, response_model_by_alias=True
    )
    async def answer_asked(
        asked_id: str, command: AskedCommand, request: Request, response: Response
    ) -> AskedAnswer:
        async with desk_for(request, response, write=True) as desk:
            training.teaches(desk)
            warn, waiting = await training.answer_asked(
                desk, asked_id, command.what, command.question, command.answer
            )
            return AskedAnswer(training=await shown(desk), warn=warn, waiting=waiting)

    @router.get(f"{PATH}/card", response_model=training.HomeCard, response_model_by_alias=True)
    async def home_card(request: Request, response: Response) -> training.HomeCard:
        async with desk_for(request, response) as desk:
            available, _ = await switch(desk.db, desk.tenant_id)
            return await training.home_card(desk, available)

    @router.post(
        f"{PATH}/card/later", response_model=training.HomeCard, response_model_by_alias=True
    )
    async def home_card_later(
        command: Nothing, request: Request, response: Response
    ) -> training.HomeCard:
        async with desk_for(request, response, write=True) as desk:
            training.teaches(desk)
            available, _ = await switch(desk.db, desk.tenant_id)
            return await training.card_later(desk, available)


__all__ = ["add_training_routes"]
