"""The lead desk of one signed-in request: this host, this organisation, this person's role."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import HTTPException, Request, Response
from sqlalchemy import select

from ac_platform.conversation_intelligence.sales_xray_tenants import SALES_XRAY_MEMBER_ROLES
from ac_platform.http.auth import require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.kernel.errors import DomainError
from ac_platform.lead_desk import sender
from ac_platform.lead_desk.store import LeadDesk, Viewer, person_name
from ac_platform.tenancy.models import Membership, Organisation

PRIVATE = {"Cache-Control": "private, no-store", "Vary": "Cookie"}


@asynccontextmanager
async def desk_of(
    ctx: RouteContext, request: Request, response: Response, *, write: bool = False
) -> AsyncIterator[LeadDesk]:
    """One transaction with the viewer's desk; every refusal is private and says what to do."""
    settings = ctx.settings
    response.headers.update(PRIVATE)
    if not settings.is_sales_xray_host(request.url.hostname):
        raise HTTPException(404, "This is unavailable here.", headers=PRIVATE)
    if request.query_params:
        raise HTTPException(422, "Remove the extra address options.", headers=PRIVATE)
    if write:
        try:
            require_safe_origin(request, settings)
        except DomainError:
            raise HTTPException(
                403, "Use this Sales XRay page to continue.", headers=PRIVATE
            ) from None
    read_actor = getattr(ctx.require_actor, "read_only", ctx.require_actor)
    try:
        async with asynccontextmanager(ctx.require_actor if write else read_actor)(request) as auth:
            actor = auth.resolved.actor
            if write:
                sender.require_same(request, actor)
            tenant_id = actor.tenant_id
            if tenant_id is None or tenant_id in (
                settings.operations_tenant_id,
                settings.public_learner_tenant_id,
            ):
                raise HTTPException(403, "Open your organisation first.", headers=PRIVATE)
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
                raise HTTPException(403, "Open your organisation first.", headers=PRIVATE)
            yield LeadDesk(
                auth.database,
                Viewer(
                    person_id=actor.person_id,
                    tenant_id=tenant_id,
                    role=row[0],
                    name=person_name(row[1]),
                    session_id=actor.session_id,
                ),
            )
    except DomainError:
        raise HTTPException(401, "Sign in to go on.", headers=PRIVATE) from None


__all__ = ["PRIVATE", "desk_of"]
