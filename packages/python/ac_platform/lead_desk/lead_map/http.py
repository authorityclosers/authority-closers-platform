"""The map's reads (``/v1/lead-desk/map``), for anyone who works or reads leads.

- ``GET /map``: every place with its counts.
- ``GET /map/door``: whether there is any, so that no row leads to an empty map.
- ``GET /map/places/{key}?kind=leads|customers|ads``: who is there, 30 at a time.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import APIRouter, FastAPI, HTTPException, Query, Request, Response
from sqlalchemy import select

from ac_platform.conversation_intelligence.sales_xray_tenants import SALES_XRAY_MEMBER_ROLES
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.kernel.errors import DomainError
from ac_platform.lead_desk.lead_map import read
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer, person_name
from ac_platform.tenancy.models import Membership, Organisation

PRIVATE = {"Cache-Control": "private, no-store", "Vary": "Cookie"}


def install_lead_map_http(application: FastAPI, ctx: RouteContext) -> None:
    router = APIRouter(prefix="/v1/lead-desk/map", tags=["lead-desk"])
    site = ctx.settings
    read_actor = getattr(ctx.require_actor, "read_only", ctx.require_actor)

    @asynccontextmanager
    async def desk_for(request: Request, response: Response) -> AsyncIterator[LeadDesk]:
        response.headers.update(PRIVATE)
        if not site.is_sales_xray_host(request.url.hostname):
            raise HTTPException(404, "Leads are unavailable here.", headers=PRIVATE)
        try:
            async with asynccontextmanager(read_actor)(request) as auth:
                actor = auth.resolved.actor
                tenant_id = actor.tenant_id
                outside = HTTPException(
                    403, "Leads work inside an organisation workspace.", headers=PRIVATE
                )
                if tenant_id is None or tenant_id in (
                    site.operations_tenant_id,
                    site.public_learner_tenant_id,
                ):
                    raise outside
                row = (
                    await auth.database.execute(
                        select(Membership.role, Person)
                        .join(Person, Person.id == Membership.person_id)
                        .join(Organisation, Organisation.tenant_id == Membership.tenant_id)
                        .where(
                            Membership.tenant_id == tenant_id,
                            Membership.person_id == actor.person_id,
                            Membership.status == "active",
                            Membership.ended_at.is_(None),
                            Membership.role.in_(SALES_XRAY_MEMBER_ROLES),
                        )
                    )
                ).first()
                if row is None:
                    raise outside
                yield LeadDesk(
                    auth.database,
                    Viewer(
                        person_id=actor.person_id,
                        tenant_id=tenant_id,
                        role=row[0],
                        name=person_name(row[1]),
                    ),
                )
        except DeskError as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None
        except DomainError:
            raise HTTPException(401, "Sign in to see your map.", headers=PRIVATE) from None

    @router.get("", response_model=read.MapView)
    async def places(request: Request, response: Response) -> read.MapView:
        async with desk_for(request, response) as desk:
            return await read.everything(desk)

    @router.get("/door", response_model=read.DoorView)
    async def door(request: Request, response: Response) -> read.DoorView:
        async with desk_for(request, response) as desk:
            return await read.door(desk)

    @router.get("/places/{key}", response_model=read.PeopleView)
    async def people(
        key: str,
        request: Request,
        response: Response,
        kind: read.Kind = "leads",
        offset: int = Query(default=0, ge=0, le=100_000),
    ) -> read.PeopleView:
        async with desk_for(request, response) as desk:
            return await read.people(desk, key, kind, offset)

    application.include_router(router)
