"""What do I say, on a lead (``/v1/lead-desk``): the approved answers and the way to the
founder. The work is in ``say``; the owner's switch in ``switch``."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from uuid import UUID

from fastapi import APIRouter, FastAPI, HTTPException, Request, Response
from sqlalchemy import select

from ac_platform.ask_dipak.founders_brain import Busy
from ac_platform.conversation_intelligence.sales_xray_tenants import SALES_XRAY_MEMBER_ROLES
from ac_platform.http.auth import require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.kernel.errors import DomainError
from ac_platform.lead_desk import sender
from ac_platform.lead_desk.say import held, prices, say, switch
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer, person_name
from ac_platform.tenancy.models import Membership, Organisation

PRIVATE = {"Cache-Control": "private, no-store", "Vary": "Cookie"}
NO_STORE = {"Cache-Control": "no-store"}


def install_say_http(application: FastAPI, ctx: RouteContext) -> None:
    router = APIRouter(prefix="/v1/lead-desk", tags=["lead-desk"])
    site = ctx.settings
    read_actor = getattr(ctx.require_actor, "read_only", ctx.require_actor)

    @asynccontextmanager
    async def desk_for(
        request: Request, response: Response, *, write: bool = False
    ) -> AsyncIterator[LeadDesk]:
        response.headers.update(PRIVATE)
        if not site.is_sales_xray_host(request.url.hostname):
            raise HTTPException(404, "Leads are unavailable here.", headers=NO_STORE)
        if write:
            try:
                require_safe_origin(request, site)
            except DomainError:
                raise HTTPException(
                    403, "Use this Sales XRay page to continue.", headers=PRIVATE
                ) from None
        try:
            async with asynccontextmanager(ctx.require_actor if write else read_actor)(
                request
            ) as auth:
                actor = auth.resolved.actor
                sender.require_same(request, actor)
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
        except Busy:
            raise HTTPException(503, "Busy for a moment. Try again.", headers=PRIVATE) from None
        except DomainError:
            raise HTTPException(401, "Sign in to see your leads.", headers=PRIVATE) from None

    @router.get("/say", response_model=switch.SaySettings)
    async def say_settings(request: Request, response: Response) -> switch.SaySettings:
        async with desk_for(request, response) as desk:
            return await switch.view(desk)

    @router.put("/say", response_model=switch.SaySettings)
    async def say_settings_save(
        command: switch.SayCommand, request: Request, response: Response
    ) -> switch.SaySettings:
        async with desk_for(request, response, write=True) as desk:
            return await switch.save(desk, command)

    @router.get("/leads/{lead_id}/say", response_model=say.SayPage)
    async def say_page(lead_id: UUID, request: Request, response: Response) -> say.SayPage:
        async with desk_for(request, response) as desk:
            return await say.page(desk, lead_id)

    @router.post("/leads/{lead_id}/say/find", response_model=say.SayFound)
    async def say_find(
        lead_id: UUID, command: say.SayWords, request: Request, response: Response
    ) -> say.SayFound:
        async with desk_for(request, response, write=True) as desk:
            return await say.find(desk, lead_id, command)

    @router.post("/leads/{lead_id}/say/ask", response_model=say.SayAsked)
    async def say_ask(
        lead_id: UUID, command: say.SayQuestion, request: Request, response: Response
    ) -> say.SayAsked:
        async with desk_for(request, response, write=True) as desk:
            return await say.ask(desk, lead_id, command)

    @router.post("/leads/{lead_id}/say/check", response_model=held.Checked)
    async def say_check(
        lead_id: UUID, command: held.CheckWords, request: Request, response: Response
    ) -> held.Checked:
        async with desk_for(request, response) as desk:
            return await held.look(desk, lead_id, command)

    @router.get("/say/prices", response_model=prices.WaitingPrices)
    async def say_prices(request: Request, response: Response) -> prices.WaitingPrices:
        async with desk_for(request, response) as desk:
            return await prices.waiting(desk)

    @router.get("/leads/{lead_id}/say/price", response_model=prices.LeadPrices)
    async def say_price(lead_id: UUID, request: Request, response: Response) -> prices.LeadPrices:
        async with desk_for(request, response) as desk:
            return await prices.read(desk, lead_id)

    @router.post("/leads/{lead_id}/say/price", response_model=prices.LeadPrices)
    async def say_price_ask(
        lead_id: UUID, command: prices.PriceAsk, request: Request, response: Response
    ) -> prices.LeadPrices:
        async with desk_for(request, response, write=True) as desk:
            return await prices.ask(desk, lead_id, command)

    @router.post("/leads/{lead_id}/say/price/{ask_id}/answer", response_model=prices.LeadPrices)
    async def say_price_answer(
        lead_id: UUID,
        ask_id: UUID,
        command: prices.PriceAnswer,
        request: Request,
        response: Response,
    ) -> prices.LeadPrices:
        async with desk_for(request, response, write=True) as desk:
            return await prices.answer(desk, lead_id, ask_id, command)

    @router.post("/leads/{lead_id}/say/price/{ask_id}/back", response_model=prices.LeadPrices)
    async def say_price_back(
        lead_id: UUID,
        ask_id: UUID,
        command: prices.PriceBack,
        request: Request,
        response: Response,
    ) -> prices.LeadPrices:
        async with desk_for(request, response, write=True) as desk:
            return await prices.back(desk, lead_id, ask_id, command)

    application.include_router(router)
