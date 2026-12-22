"""Founders Brain v0's two routes (founders_brain.py), private to the signed-in workspace.

GET  /v1/sales-xray/founders-brain                  whether it is on here, and the interview
PUT  /v1/sales-xray/founders-brain/answers/{id}     the owner's or an admin's answer
PUT  /v1/sales-xray/founders-brain/skips/{id}       put a question aside for now

With the brain off the GET says only ``{"enabled": false}`` and the PUT refuses, so nothing
shows or changes for a workspace that hasn't been turned on.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from ac_platform.ask_dipak import founders_brain, founders_brain_notice, founders_brain_questions
from ac_platform.ask_dipak.http import PRIVATE
from ac_platform.http.auth import AuthenticatedTransaction, require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.kernel.errors import DomainError
from ac_platform.tenancy.models import Membership
from ac_platform.tenancy.roles import can


class Answer(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    text: str = Field(min_length=1, max_length=founders_brain.MAX_ANSWER)


def install_founders_brain_http(app: FastAPI, ctx: RouteContext) -> None:
    settings = ctx.settings
    read = Depends(getattr(ctx.require_actor, "read_only", ctx.require_actor), scope="function")
    write = Depends(ctx.require_actor, scope="function")
    router = APIRouter(prefix="/v1/sales-xray/founders-brain", tags=["sales-xray-founders-brain"])

    def scope(request: Request, response: Response, auth: AuthenticatedTransaction) -> UUID:
        response.headers.update(PRIVATE)
        actor = auth.resolved.actor
        if actor.tenant_id is None:
            raise HTTPException(409, "Open a workspace first.", headers=PRIVATE)
        return actor.tenant_id

    async def manages(auth: AuthenticatedTransaction, tenant: UUID) -> bool:
        role = await auth.database.scalar(
            select(Membership.role).where(
                Membership.tenant_id == tenant,
                Membership.person_id == auth.resolved.actor.person_id,
                Membership.status == "active",
                Membership.ended_at.is_(None),
            )
        )
        return can(role, "org.manage")

    async def state(auth: AuthenticatedTransaction, tenant: UUID) -> dict[str, Any]:
        if not await founders_brain.enabled(auth.database, tenant):
            return {"enabled": False}
        answered = await founders_brain.kept(auth.database, tenant)
        aside = await founders_brain.skipped(auth.database, tenant)
        guide = founders_brain_questions
        return {
            "enabled": True,
            "can_edit": await manages(auth, tenant),
            "title": guide.TITLE,
            "framing": guide.FRAMING,
            "per_sitting": guide.PER_SITTING,
            "days": [{"day": day, "theme": theme} for day, theme in guide.DAYS.items()],
            "questions": [
                {
                    "id": q.id,
                    "number": q.number,
                    "day": q.day,
                    "part": q.part,
                    "intro": guide.INTROS.get(q.part) or None,
                    "topic": q.topic,
                    "text": q.text,
                    "answer": answer.text if (answer := answered.get(q.id)) else None,
                    # When these words were given, and whether they changed earlier ones:
                    # the app shows a team what is new, and a founder what today brought.
                    "answered_at": answer.at.isoformat() if answer else None,
                    "edited": bool(answer and answer.edited),
                    "skipped": q.id in aside and q.id not in answered,
                }
                for q in founders_brain.QUESTIONS
            ],
            "next": founders_brain.next_open(answered, aside),
            "answered": sum(1 for q in founders_brain.QUESTIONS if q.id in answered),
            "total": len(founders_brain.QUESTIONS),
        }

    async def editable(request: Request, auth: AuthenticatedTransaction, tenant: UUID) -> None:
        try:
            require_safe_origin(request, settings)
        except DomainError:
            raise HTTPException(403, "Send this from Sales XRay.", headers=PRIVATE) from None
        if not await founders_brain.enabled(auth.database, tenant):
            raise HTTPException(404, "Not found.", headers=PRIVATE)
        if not await manages(auth, tenant):
            raise HTTPException(
                403, "Only the owner or an admin teaches the brain.", headers=PRIVATE
            )

    @router.get("")
    async def read_brain(
        request: Request, response: Response, auth: AuthenticatedTransaction = read
    ) -> dict[str, Any]:
        return await state(auth, scope(request, response, auth))

    @router.put("/answers/{question_id}")
    async def answer(
        question_id: str,
        command: Answer,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant = scope(request, response, auth)
        await editable(request, auth, tenant)
        if question_id not in founders_brain.BY_ID:
            raise HTTPException(404, "No such question.", headers=PRIVATE)
        if await founders_brain.save(auth.database, tenant, question_id, command.text):
            await founders_brain_notice.note(
                auth.database, tenant, question_id, auth.resolved.actor.person_id, datetime.now(UTC)
            )
        return await state(auth, tenant)

    @router.put("/skips/{question_id}")
    async def skip(
        question_id: str,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant = scope(request, response, auth)
        await editable(request, auth, tenant)
        if question_id not in founders_brain.BY_ID:
            raise HTTPException(404, "No such question.", headers=PRIVATE)
        await founders_brain.skip(auth.database, tenant, question_id)
        return await state(auth, tenant)

    app.include_router(router)
