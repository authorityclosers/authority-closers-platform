"""Moving people between a company's lists, over the Sales XRay CRM's API (/v1/lead-desk).

- ``POST /lists/move/preview``: who moves, where each of today's stages goes, how many leave
  or join the sales numbers and the won money that goes with them, and which owners couldn't
  open the new list. Nothing is changed.
- ``POST /lists/move``: move them (owners, admins and managers), with Undo for 48 hours by the
  bulk changes' own ``POST /leads/bulk-jobs/{id}/undo``.
- ``GET /lists/leads/{id}``: whether somebody in a list that is not sales asks to buy, so
  their page can offer to move them to Sales. Nobody is ever moved silently.

What a list is for, its word and who may open it are on ``/pipelines`` (journey/http.py).
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from uuid import UUID

from fastapi import APIRouter, FastAPI, HTTPException, Request, Response
from sqlalchemy import select

from ac_platform.conversation_intelligence.sales_xray_tenants import SALES_XRAY_MEMBER_ROLES
from ac_platform.http.auth import require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.kernel.errors import DomainError
from ac_platform.lead_desk import list_moves, sender
from ac_platform.lead_desk.contracts import BulkJob
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer, person_name
from ac_platform.tenancy.models import Membership, Organisation

PRIVATE = {"Cache-Control": "private, no-store", "Vary": "Cookie"}
NO_STORE = {"Cache-Control": "no-store"}


def install_lists_http(application: FastAPI, ctx: RouteContext) -> None:
    router = APIRouter(prefix="/v1/lead-desk/lists", tags=["lead-desk"])
    settings = ctx.settings
    read_actor = getattr(ctx.require_actor, "read_only", ctx.require_actor)

    @asynccontextmanager
    async def desk_for(
        request: Request, response: Response, *, write: bool = False
    ) -> AsyncIterator[LeadDesk]:
        """The CRM's own rule: this host, this page, an active member of an organisation."""
        response.headers.update(PRIVATE)
        if not settings.is_sales_xray_host(request.url.hostname):
            raise HTTPException(404, "Leads are unavailable here.", headers=NO_STORE)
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
                actor = auth.resolved.actor
                if write:
                    sender.require_same(request, actor)
                tenant_id = actor.tenant_id
                row = None
                if tenant_id is not None and tenant_id not in (
                    settings.operations_tenant_id,
                    settings.public_learner_tenant_id,
                ):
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
                if tenant_id is None or row is None:
                    raise HTTPException(
                        403, "Leads work inside an organisation workspace.", headers=PRIVATE
                    )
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
        except DeskError as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None
        except DomainError:
            raise HTTPException(401, "Sign in to see your leads.", headers=PRIVATE) from None

    @router.post("/move/preview", response_model=list_moves.MovePreview)
    async def preview_move(
        command: list_moves.MoveSelection, request: Request, response: Response
    ) -> list_moves.MovePreview:
        """What moving these people would do. Nothing is changed."""
        async with desk_for(request, response, write=True) as desk:
            return await list_moves.preview(desk, command)

    @router.post("/move", response_model=BulkJob, response_model_by_alias=True)
    async def move(command: list_moves.MoveLists, request: Request, response: Response) -> BulkJob:
        """Move them to the list picked; undoable for 48 hours."""
        async with desk_for(request, response, write=True) as desk:
            return await list_moves.move(desk, command)

    @router.get("/leads/{lead_id}", response_model=list_moves.AsksToBuy)
    async def asks_to_buy(
        lead_id: UUID, request: Request, response: Response
    ) -> list_moves.AsksToBuy:
        """Whether this person, who isn't in Sales, asks the price or to buy."""
        async with desk_for(request, response) as desk:
            return await list_moves.asks_to_buy(desk, lead_id)

    application.include_router(router)
