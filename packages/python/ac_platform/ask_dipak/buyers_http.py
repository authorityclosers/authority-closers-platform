"""The company's own practice buyers over HTTP (buyers.py), private to the signed-in workspace.

GET  /v1/sales-xray/practice-buyers                the approved ones, and how I stand with each
PUT  /v1/sales-xray/practice-buyers/{id}           a buyer with this person's yes: a new version
POST /v1/sales-xray/practice-buyers/new            the same for a new one
POST /v1/sales-xray/practice-buyers/{id}/remove    take one out

Where answers need no yes everybody hears ``{"on": false}``. Whoever may say yes to answers
writes the buyers; owners and admins read who wrote them; a seller reads what they practise with.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from ac_platform.ask_dipak import buyers, founders_brain, founders_brain_review, seller_path
from ac_platform.ask_dipak import founders_brain_asks as asks
from ac_platform.ask_dipak.http import PRIVATE
from ac_platform.http.auth import AuthenticatedTransaction, require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.kernel.errors import DomainError


class Written(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    # The version they had before them; 0 for a new one.
    seen: int = Field(ge=0)
    name: str = Field(min_length=1, max_length=buyers.MAX_NAME)
    who: str = Field(min_length=1, max_length=buyers.MAX_WORDS)
    line: str = Field(min_length=1, max_length=buyers.MAX_WORDS)
    wants: str = Field(min_length=1, max_length=buyers.MAX_WORDS)
    day: int = Field(default=0, ge=0, le=seller_path.DAYS)


def install_buyers_http(app: FastAPI, ctx: RouteContext) -> None:
    settings = ctx.settings
    read = Depends(getattr(ctx.require_actor, "read_only", ctx.require_actor), scope="function")
    write = Depends(ctx.require_actor, scope="function")
    router = APIRouter(prefix="/v1/sales-xray/practice-buyers", tags=["sales-xray-ask-dipak"])

    def scope(
        request: Request, response: Response, auth: AuthenticatedTransaction, *, writing: bool
    ) -> tuple[UUID, UUID]:
        response.headers.update(PRIVATE)
        actor = auth.resolved.actor
        if actor.tenant_id is None:
            raise HTTPException(409, "Open a workspace first.", headers=PRIVATE)
        if writing:
            try:
                require_safe_origin(request, settings)
            except DomainError:
                raise HTTPException(403, "Send this from Sales XRay.", headers=PRIVATE) from None
        return actor.tenant_id, actor.person_id

    async def page(auth: AuthenticatedTransaction, tenant: UUID, person: UUID) -> dict[str, Any]:
        db, now = auth.database, datetime.now(UTC)
        if not await founders_brain_review.is_on(db, tenant):
            return {"on": False}
        found = await buyers.cards(db, tenant)
        stands = await buyers.stands(db, tenant, person, now)
        gate = await founders_brain_review.gate(db, tenant, person, now)
        manages = await founders_brain.sees_private(db, tenant, person)
        who = await asks.names(db, {one.approved_by for one in found}) if manages else {}
        taken = {one.name.casefold() for one in found}
        return {
            "on": True,
            "buyers": [
                {
                    "id": one.id,
                    "name": one.name,
                    "who": one.who,
                    "line": one.line,
                    "ask": one.ask,
                    "day": one.day,
                    "stands": stands.get(one.id),
                    **(
                        {
                            "wants": one.wants,
                            "version": one.version,
                            "by": who.get(one.approved_by, "A teammate"),
                            "at": one.approved_at.isoformat(),
                        }
                        if manages
                        else {}
                    ),
                }
                for one in found
            ],
            **(
                {
                    "approves": gate.approval is not None,
                    # Ours to begin with: nobody meets them before a yes.
                    "starters": [
                        one for one in buyers.STARTERS if one["name"].casefold() not in taken
                    ],
                }
                if manages
                else {}
            ),
        }

    async def approval(
        auth: AuthenticatedTransaction, tenant: UUID, person: UUID
    ) -> founders_brain.Approval:
        db = auth.database
        if not await founders_brain_review.is_on(db, tenant) or not (
            await founders_brain.sees_private(db, tenant, person)
        ):
            raise HTTPException(404, "Not found.", headers=PRIVATE)
        yes = (await founders_brain_review.gate(db, tenant, person, datetime.now(UTC))).approval
        if yes is None:
            raise HTTPException(403, "Your owner says yes to buyers. Ask them.", headers=PRIVATE)
        return yes

    async def keep(
        auth: AuthenticatedTransaction, tenant: UUID, person: UUID, card: str | None, words: Written
    ) -> dict[str, Any]:
        yes = await approval(auth, tenant, person)
        try:
            await buyers.save(auth.database, tenant, yes, card=card, **words.model_dump())
        except buyers.NotNow as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None
        return await page(auth, tenant, person)

    @router.get("")
    async def mine(
        request: Request, response: Response, auth: AuthenticatedTransaction = read
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth, writing=False)
        return await page(auth, tenant, person)

    @router.post("/new")
    async def new(
        command: Written,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth, writing=True)
        return await keep(auth, tenant, person, None, command)

    @router.put("/{card}")
    async def change(
        card: str,
        command: Written,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth, writing=True)
        return await keep(auth, tenant, person, card, command)

    @router.post("/{card}/remove")
    async def remove(
        card: str, request: Request, response: Response, auth: AuthenticatedTransaction = write
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth, writing=True)
        await approval(auth, tenant, person)
        try:
            await buyers.drop(auth.database, tenant, card)
        except buyers.NotNow as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None
        return await page(auth, tenant, person)

    app.include_router(router)


__all__ = ["install_buyers_http"]
