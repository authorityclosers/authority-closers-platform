"""Founders Brain v0's two routes (founders_brain.py), private to the signed-in workspace.

GET  /v1/sales-xray/founders-brain                  whether it is on here, and the interview
PUT  /v1/sales-xray/founders-brain/answers/{id}     the owner's or an admin's answer

With the brain off the GET says only ``{"enabled": false}`` and the PUT refuses, so nothing
shows or changes for a workspace that hasn't been turned on.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from ac_platform.ask_dipak import founders_brain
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
        answered = await founders_brain.answers(auth.database, tenant)
        return {
            "enabled": True,
            "can_edit": await manages(auth, tenant),
            "questions": [
                {"id": q.id, "text": q.text, "answer": answered.get(q.id)}
                for q in founders_brain.QUESTIONS
            ],
            "answered": sum(1 for q in founders_brain.QUESTIONS if q.id in answered),
            "total": len(founders_brain.QUESTIONS),
        }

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
        try:
            require_safe_origin(request, settings)
        except DomainError:
            raise HTTPException(403, "Send this from Sales X-Ray.", headers=PRIVATE) from None
        if not await founders_brain.enabled(auth.database, tenant):
            raise HTTPException(404, "Not found.", headers=PRIVATE)
        if not await manages(auth, tenant):
            raise HTTPException(
                403, "Only the owner or an admin teaches the brain.", headers=PRIVATE
            )
        if question_id not in founders_brain.BY_ID:
            raise HTTPException(404, "No such question.", headers=PRIVATE)
        await founders_brain.save(auth.database, tenant, question_id, command.text)
        return await state(auth, tenant)

    app.include_router(router)
