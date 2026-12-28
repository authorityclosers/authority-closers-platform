"""The signed-in person's companies: which are tests, and deleting one with a way back.

- ``GET  /v1/me/companies``: the open ones with their test mark, and the closed ones this
  person owns with the day until which each can come back;
- ``GET  /v1/me/companies/{id}/closing``: what deleting it takes out of sight, and what
  stands in the way;
- ``POST /v1/me/companies/{id}/close``: delete it (owner, its name typed, a new sign-in);
- ``POST /v1/me/companies/{id}/return``: take it back, by any of its owners;
- ``PUT  /v1/me/companies/{id}/test``: it is a test, or it is none (and then, whether the
  people in it are real);
- ``POST /v1/me/companies/clear-tests``: every company this owner made as a test away at once,
  but none with anybody else or anything real in it: that one asks for its name like any other.

The rules are in ``organisations/closing``. ``/v1/me/sales-xray-workspaces`` keeps its shape:
installed apps read it strictly.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from fastapi import APIRouter, FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from ac_platform.http.auth import AuthenticatedTransaction, require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.identity.sign_in_methods import FRESH_SIGN_IN, session_is_fresh
from ac_platform.kernel.errors import DomainError
from ac_platform.lead_desk.company_marks import test_companies
from ac_platform.lead_desk.models import LeadDeskSettings
from ac_platform.lead_desk.practice_leads import people_in
from ac_platform.organisations import closing

ORDER = 1280
PRIVATE = {"Cache-Control": "private, no-store", "Vary": "Cookie"}
WORDS = {
    "confirm": "Type the organisation's name as it stands here.",
    "fresh_sign_in": "For your safety, sign in again, then delete it within 10 minutes.",
    "owner_only": "Only an owner can do this.",
    "not_found": "This organisation is not here.",
    "not_open": "This organisation is closed already.",
    "answered": "Somebody answered this before you, and the leads stayed tests. "
    "Open a lead's menu to make it a real one.",
    "by_name": "This organisation goes only by its name. Delete it under Delete.",
    "plan_renews": "Stop the plan's renewal in Plan & billing first.",
    "too_late": "The 30 days are over. Write to us and we'll look.",
    "busy": "Somebody is working in it right now. Try again in a moment.",
}


class CloseRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    confirm: str = Field(max_length=200)


class TestRequest(BaseModel):
    __test__ = False
    model_config = ConfigDict(extra="forbid")
    test: bool
    # Asked once when a test becomes real: the people in it are real too.
    people_real: bool = False


def _refusal(error: closing.ClosingError) -> HTTPException:
    return HTTPException(
        error.status, {"code": error.code, "message": WORDS[error.code]}, headers=PRIVATE
    )


def install(app: FastAPI, ctx: RouteContext) -> None:
    router = APIRouter(prefix="/v1/me/companies", tags=["identity"])
    settings = ctx.settings
    ours = {settings.operations_tenant_id, settings.public_learner_tenant_id}
    read_actor = getattr(ctx.require_actor, "read_only", ctx.require_actor)

    @asynccontextmanager
    async def person(
        request: Request, response: Response, *, write: bool = False
    ) -> AsyncIterator[AuthenticatedTransaction]:
        response.headers.update(PRIVATE)
        if not settings.is_sales_xray_host(request.url.hostname):
            raise HTTPException(404, "This is unavailable here.", headers=PRIVATE)
        if write:
            try:
                require_safe_origin(request, settings)
            except DomainError:
                raise HTTPException(
                    403, "Use this Sales XRay page to continue.", headers=PRIVATE
                ) from None
        try:
            async with asynccontextmanager(ctx.require_actor if write else read_actor)(
                request
            ) as auth:
                if write and getattr(request.state, "staff_key", False) is True:
                    raise HTTPException(403, "Sign in to change this.", headers=PRIVATE)
                yield auth
        except closing.ClosingError as error:
            raise _refusal(error) from None
        except DomainError:
            raise HTTPException(401, "Sign in to see this.", headers=PRIVATE) from None

    async def listed(auth: AuthenticatedTransaction) -> dict[str, Any]:
        me = auth.resolved.actor.person_id
        open_ones = [
            item
            for item in await auth.identity.repository.list_active_organisations(me)
            if item[0] not in ours
        ]
        tests = set(
            await auth.database.scalars(
                test_companies().where(
                    LeadDeskSettings.tenant_id.in_([item[0] for item in open_ones])
                )
            )
        )
        owned = {tenant for tenant, _, role in open_ones if role == "owner"}
        clears = await closing.one_tap(auth.database, tests & owned)
        people = await people_in(auth.database, tests & owned)
        return {
            "companies": [
                {
                    "id": str(tenant),
                    "name": name,
                    "role": role,
                    "test": tenant in tests,
                    # Whether "Clear all tests" takes it.
                    "clears": tenant in clears,
                    # Test leads in it that may be real people, for its owner.
                    "people": people.get(tenant, 0),
                }
                for tenant, name, role in open_ones
            ],
            "closed": [
                {
                    "id": str(one.tenant_id),
                    "name": one.name,
                    "test": one.test,
                    "closed_at": one.closed_at.isoformat(),
                    "until": one.until.isoformat(),
                    "by": one.by,
                    "via": one.via,
                }
                for one in await closing.closed_of(auth.database, me)
                if one.until >= datetime.now(UTC)
            ],
        }

    @router.get("")
    async def companies(request: Request, response: Response) -> dict[str, Any]:
        async with person(request, response) as auth:
            return await listed(auth)

    @router.post("/clear-tests")
    async def clear_tests(request: Request, response: Response) -> dict[str, Any]:
        async with person(request, response, write=True) as auth:
            actor = auth.resolved.actor
            mine = [
                tenant
                for tenant, _, role in await auth.identity.repository.list_active_organisations(
                    actor.person_id
                )
                if role == "owner" and tenant not in ours
            ]
            for tenant in sorted(await closing.one_tap(auth.database, mine)):
                await closing.close(
                    auth.database,
                    tenant,
                    person_id=actor.person_id,
                    session_id=actor.session_id,
                    now=datetime.now(UTC),
                    via="tests",
                )
            return await listed(auth)

    @router.get("/{company}/closing")
    async def what_goes(company: UUID, request: Request, response: Response) -> dict[str, Any]:
        async with person(request, response) as auth:
            actor, now = auth.resolved.actor, datetime.now(UTC)
            if company in ours or not await closing.is_owner(
                auth.database, company, actor.person_id
            ):
                raise closing.ClosingError(403, "owner_only")
            goes = await closing.what_goes(auth.database, company, actor.person_id, now)
            return {
                "id": str(company),
                "name": goes.name,
                "test": goes.test,
                "people": goes.people,
                "leads": goes.leads,
                "recordings": goes.recordings,
                "connections": goes.connections,
                "paid_seats": goes.paid_seats,
                "plan_renews": goes.plan_renews,
                "other_owners": list(goes.other_owners),
                "days_back": closing.DAYS_BACK,
                "fresh_sign_in": await session_is_fresh(auth.database, actor.session_id, now),
                "fresh_minutes": int(FRESH_SIGN_IN.total_seconds() // 60),
            }

    @router.post("/{company}/close")
    async def close(
        company: UUID, body: CloseRequest, request: Request, response: Response
    ) -> dict[str, Any]:
        async with person(request, response, write=True) as auth:
            actor, now = auth.resolved.actor, datetime.now(UTC)
            if company in ours or not await closing.is_owner(
                auth.database, company, actor.person_id
            ):
                raise closing.ClosingError(403, "owner_only")
            if not await session_is_fresh(auth.database, actor.session_id, now):
                raise closing.ClosingError(403, "fresh_sign_in")
            name = await auth.database.scalar(
                select(closing.Tenant.name).where(closing.Tenant.id == company)
            )
            if not closing.same_name(body.confirm, name or ""):
                raise closing.ClosingError(422, "confirm")
            until = await closing.close(
                auth.database,
                company,
                person_id=actor.person_id,
                session_id=actor.session_id,
                now=now,
            )
            return {"until": until.isoformat(), **await listed(auth)}

    @router.post("/{company}/return")
    async def take_back(company: UUID, request: Request, response: Response) -> dict[str, Any]:
        async with person(request, response, write=True) as auth:
            actor = auth.resolved.actor
            await closing.take_back(
                auth.database,
                company,
                person_id=actor.person_id,
                session_id=actor.session_id,
                now=datetime.now(UTC),
            )
            return await listed(auth)

    @router.put("/{company}/test")
    async def set_test(
        company: UUID, body: TestRequest, request: Request, response: Response
    ) -> dict[str, Any]:
        async with person(request, response, write=True) as auth:
            actor = auth.resolved.actor
            if company in ours:
                raise closing.ClosingError(403, "owner_only")
            await closing.set_test(
                auth.database,
                company,
                body.test,
                person_id=actor.person_id,
                session_id=actor.session_id,
                now=datetime.now(UTC),
                people_real=body.people_real,
            )
            return await listed(auth)

    app.include_router(router)
