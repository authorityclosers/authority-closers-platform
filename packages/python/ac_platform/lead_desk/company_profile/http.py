"""What a company sells and the set-up that comes from it (/v1/lead-desk/company-profile).

- ``GET  /trades``: the kinds of business and their closest ones, the same for everyone;
- ``GET  /``: the answers so far, the question to go on with, and the suggested stages;
- ``PUT  /answers/{question}``: one answer, kept at once, or "later";
- ``POST /use`` and ``POST /keep``: take the suggested stages, or leave everything as it is;
- ``GET  /card`` and ``POST /card/later``: the owner's one card on Home;
- ``POST /heard``: answers read from what a person said, for them to say yes to; nothing is
  saved;
- ``GET  /words``: the trade's words for whoever works the leads.

Owners, admins and managers answer; everybody who can open the leads reads the words. Same
workspace rule as the CRM's own routes. The work is in ``profile``.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import APIRouter, FastAPI, HTTPException, Request, Response
from sqlalchemy import select

from ac_platform.conversation_intelligence.sales_xray_tenants import SALES_XRAY_MEMBER_ROLES
from ac_platform.http.auth import require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.kernel.errors import DomainError
from ac_platform.lead_desk import sender
from ac_platform.lead_desk.company_profile import profile
from ac_platform.lead_desk.contracts import Command
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer, person_name
from ac_platform.tenancy.models import Membership, Organisation

PRIVATE = {"Cache-Control": "private, no-store", "Vary": "Cookie"}
NO_STORE = {"Cache-Control": "no-store"}


class Nothing(Command):
    """An empty body."""


def install_company_profile_http(application: FastAPI, ctx: RouteContext) -> None:
    router = APIRouter(prefix="/v1/lead-desk/company-profile", tags=["lead-desk"])
    settings = ctx.settings
    read_actor = getattr(ctx.require_actor, "read_only", ctx.require_actor)

    @asynccontextmanager
    async def desk_for(
        request: Request, response: Response, *, write: bool = False
    ) -> AsyncIterator[LeadDesk]:
        response.headers.update(PRIVATE)
        if not settings.is_sales_xray_host(request.url.hostname):
            raise HTTPException(404, "Leads are unavailable here.", headers=NO_STORE)
        if request.query_params:
            raise HTTPException(422, "Remove the extra address options.", headers=PRIVATE)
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
                if (
                    tenant_id is None
                    or tenant_id == settings.operations_tenant_id
                    or tenant_id == settings.public_learner_tenant_id
                ):
                    raise HTTPException(
                        403, "Leads work inside an organisation workspace.", headers=PRIVATE
                    )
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
                    ),
                )
        except profile.JourneyError as error:
            raise HTTPException(422, str(error), headers=PRIVATE) from None
        except DeskError as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None
        except DomainError:
            raise HTTPException(401, "Sign in to see your leads.", headers=PRIVATE) from None

    @router.get("/trades", response_model=profile.TradesView)
    async def trades_list(request: Request, response: Response) -> profile.TradesView:
        async with desk_for(request, response) as desk:
            desk._require_manager()
            return profile.trades_view()

    @router.get("", response_model=profile.ProfileView)
    async def profile_view(request: Request, response: Response) -> profile.ProfileView:
        async with desk_for(request, response) as desk:
            return await profile.view(desk)

    @router.put("/answers/{question}", response_model=profile.ProfileView)
    async def profile_answer(
        question: profile.Question,
        command: profile.AnswerCommand,
        request: Request,
        response: Response,
    ) -> profile.ProfileView:
        async with desk_for(request, response, write=True) as desk:
            return await profile.answer(desk, question, command)

    @router.post("/use", response_model=profile.ProfileView)
    async def profile_use(
        command: profile.UseCommand, request: Request, response: Response
    ) -> profile.ProfileView:
        async with desk_for(request, response, write=True) as desk:
            return await profile.use(desk, command)

    @router.post("/keep", response_model=profile.ProfileView)
    async def profile_keep(
        command: Nothing, request: Request, response: Response
    ) -> profile.ProfileView:
        async with desk_for(request, response, write=True) as desk:
            return await profile.keep(desk)

    @router.get("/card", response_model=profile.CardView)
    async def home_card(request: Request, response: Response) -> profile.CardView:
        async with desk_for(request, response) as desk:
            return await profile.card(desk)

    @router.post("/card/later", response_model=profile.CardView)
    async def home_card_later(
        command: Nothing, request: Request, response: Response
    ) -> profile.CardView:
        async with desk_for(request, response, write=True) as desk:
            return await profile.card_later(desk)

    @router.post("/heard", response_model=profile.HeardView, response_model_by_alias=True)
    async def said(
        command: profile.HeardCommand, request: Request, response: Response
    ) -> profile.HeardView:
        async with desk_for(request, response, write=True) as desk:
            return await profile.listen(desk, command)

    @router.get("/words", response_model=profile.WordsView)
    async def trade_words(request: Request, response: Response) -> profile.WordsView:
        async with desk_for(request, response) as desk:
            return await profile.words(desk)

    application.include_router(router)


__all__ = ["install_company_profile_http"]
