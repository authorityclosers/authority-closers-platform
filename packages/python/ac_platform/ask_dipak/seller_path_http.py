"""The training path's routes (seller_path.py), private to the signed-in workspace.

GET  /v1/sales-xray/seller-path                   mine, and whether it is on here
PUT  /v1/sales-xray/seller-path/switch            the owner turns it on or off
POST /v1/sales-xray/seller-path/read              I read this answer, or its new words
POST /v1/sales-xray/seller-path/answers           my answer to a question: marked at once
GET  /v1/sales-xray/seller-path/manage            the path, its questions, everybody on it
PUT  /v1/sales-xray/seller-path/plan              days, steps and must-knows
PUT  /v1/sales-xray/seller-path/questions/{key}   a question with its right and wrong answers
POST /v1/sales-xray/seller-path/questions/{key}/remove
POST /v1/sales-xray/seller-path/people/{id}/start
POST /v1/sales-xray/seller-path/people/{id}/stop
PUT  /v1/sales-xray/seller-path/people/{id}/call  the owner lets them call, or takes it back

Where the owner hasn't switched it on, a seller hears ``{"on": false}`` and every other route is
not there. Owners and admins read the path; whoever may say yes to answers arranges it; only the
owner switches it, starts people and lets them call. A seller reads their own training only.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from ac_platform.ask_dipak import founders_brain, founders_brain_review, seller_path
from ac_platform.ask_dipak.http import PRIVATE
from ac_platform.http.auth import AuthenticatedTransaction, require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.kernel.errors import DomainError

KEY = r"^(?:q[0-9]{3}|own:[0-9a-f]{32})$"


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Switch(Body):
    on: bool


class Read(Body):
    key: str = Field(pattern=KEY)
    words: str = Field(min_length=1, max_length=40)


class Pick(Body):
    day: int = Field(ge=1, le=seller_path.DAYS)
    key: str = Field(pattern=KEY)
    choice: Literal["a", "b", "c", "d"]


class PlanDay(Body):
    title: str = Field(min_length=1, max_length=seller_path.MAX_TITLE)
    steps: list[str] = Field(max_length=seller_path.A_DAY)


class Plan(Body):
    # The version they had before them; empty for the first one.
    seen: str = Field(max_length=40)
    days: list[PlanDay] = Field(min_length=seller_path.DAYS, max_length=seller_path.DAYS)
    must: list[str] = Field(max_length=50)


class Written(Body):
    question: str = Field(min_length=1, max_length=founders_brain.MAX_QUESTION)
    right: str = Field(min_length=1, max_length=seller_path.MAX_OPTION)
    wrong: list[str] = Field(min_length=2, max_length=3)
    words: str = Field(min_length=1, max_length=40)


def install_seller_path_http(app: FastAPI, ctx: RouteContext) -> None:
    settings = ctx.settings
    read = Depends(getattr(ctx.require_actor, "read_only", ctx.require_actor), scope="function")
    write = Depends(ctx.require_actor, scope="function")
    router = APIRouter(prefix="/v1/sales-xray/seller-path", tags=["sales-xray-seller-path"])

    def scope(
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction,
        *,
        writing: bool = False,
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

    def refused(error: seller_path.NotNow) -> HTTPException:
        return HTTPException(error.status, str(error), headers=PRIVATE)

    async def owner(auth: AuthenticatedTransaction, tenant: UUID, person: UUID) -> bool:
        role = await founders_brain_review.role_of(auth.database, tenant, person)
        return role == "owner"

    async def standing(
        auth: AuthenticatedTransaction, tenant: UUID, person: UUID
    ) -> dict[str, Any]:
        """What stands here for this person: nothing at all where the brain is off."""
        db = auth.database
        if not await founders_brain.enabled(db, tenant):
            return {"on": False}
        owns = await owner(auth, tenant, person)
        if not await founders_brain_review.is_on(db, tenant):
            return {"on": False, **({"can_switch": True} if owns else {})}
        manages = await founders_brain.sees_private(db, tenant, person)
        return {
            "on": True,
            **({"can_switch": True} if owns else {}),
            **({"manages": True} if manages else {}),
            "mine": await seller_path.mine(db, tenant, person),
        }

    async def managing(
        auth: AuthenticatedTransaction,
        tenant: UUID,
        person: UUID,
        *,
        needs: Literal["look", "yes", "owner"] = "look",
    ) -> founders_brain_review.Gate:
        db = auth.database
        if not await founders_brain_review.is_on(db, tenant) or not (
            await founders_brain.sees_private(db, tenant, person)
        ):
            raise HTTPException(404, "Not found.", headers=PRIVATE)
        gate = await founders_brain_review.gate(db, tenant, person, datetime.now(UTC))
        if needs == "yes" and gate.approval is None:
            raise HTTPException(403, "Your owner arranges the training. Ask them.", headers=PRIVATE)
        if needs == "owner" and not await owner(auth, tenant, person):
            raise HTTPException(403, "Only the owner does this.", headers=PRIVATE)
        return gate

    async def managed(auth: AuthenticatedTransaction, tenant: UUID, person: UUID) -> dict[str, Any]:
        return await seller_path.manage(auth.database, tenant, person, datetime.now(UTC))

    @router.get("")
    async def read_mine(
        request: Request, response: Response, auth: AuthenticatedTransaction = read
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth)
        return await standing(auth, tenant, person)

    @router.put("/switch")
    async def switch(
        command: Switch,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth, writing=True)
        if not await founders_brain.enabled(auth.database, tenant):
            raise HTTPException(404, "Not found.", headers=PRIVATE)
        if not await owner(auth, tenant, person):
            raise HTTPException(403, "Only the owner does this.", headers=PRIVATE)
        await seller_path.switch(auth.database, tenant, command.on)
        return await standing(auth, tenant, person)

    @router.post("/read")
    async def read_step(
        command: Read,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth, writing=True)
        try:
            await seller_path.read_step(
                auth.database, tenant, person, command.key, command.words, datetime.now(UTC)
            )
        except seller_path.NotNow as error:
            raise refused(error) from None
        return await standing(auth, tenant, person)

    @router.post("/answers")
    async def answer(
        command: Pick,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth, writing=True)
        try:
            await seller_path.answer_check(
                auth.database,
                tenant,
                person,
                command.day,
                command.key,
                command.choice,
                datetime.now(UTC),
            )
        except seller_path.NotNow as error:
            raise refused(error) from None
        return await standing(auth, tenant, person)

    @router.get("/manage")
    async def manage(
        request: Request, response: Response, auth: AuthenticatedTransaction = read
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth)
        await managing(auth, tenant, person)
        return await managed(auth, tenant, person)

    @router.put("/plan")
    async def save_plan(
        command: Plan,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth, writing=True)
        await managing(auth, tenant, person, needs="yes")
        try:
            await seller_path.save_path(
                auth.database,
                tenant,
                [(day.title, day.steps) for day in command.days],
                command.must,
                command.seen,
            )
        except seller_path.NotNow as error:
            raise refused(error) from None
        return await managed(auth, tenant, person)

    @router.put("/questions/{key}")
    async def write_question(
        key: str,
        command: Written,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth, writing=True)
        gate = await managing(auth, tenant, person, needs="yes")
        assert gate.approval is not None
        try:
            await seller_path.save_check(
                auth.database, tenant, gate.approval, key, **command.model_dump()
            )
        except seller_path.NotNow as error:
            raise refused(error) from None
        return await managed(auth, tenant, person)

    @router.post("/questions/{key}/remove")
    async def remove_question(
        key: str,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth, writing=True)
        await managing(auth, tenant, person, needs="yes")
        try:
            await seller_path.drop_check(auth.database, tenant, key)
        except seller_path.NotNow as error:
            raise refused(error) from None
        return await managed(auth, tenant, person)

    @router.post("/people/{who}/start")
    async def start(
        who: UUID,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth, writing=True)
        await managing(auth, tenant, person, needs="owner")
        try:
            await seller_path.start(auth.database, tenant, person, who, datetime.now(UTC))
        except seller_path.NotNow as error:
            raise refused(error) from None
        return await managed(auth, tenant, person)

    @router.post("/people/{who}/stop")
    async def stop(
        who: UUID,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth, writing=True)
        await managing(auth, tenant, person, needs="owner")
        try:
            await seller_path.stop(auth.database, tenant, person, who, datetime.now(UTC))
        except seller_path.NotNow as error:
            raise refused(error) from None
        return await managed(auth, tenant, person)

    @router.put("/people/{who}/call")
    async def let_call(
        who: UUID,
        command: Switch,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth, writing=True)
        await managing(auth, tenant, person, needs="owner")
        try:
            await seller_path.let_call(
                auth.database, tenant, person, who, command.on, datetime.now(UTC)
            )
        except seller_path.NotNow as error:
            raise refused(error) from None
        return await managed(auth, tenant, person)

    app.include_router(router)
