"""/v1/lead-desk/payments: the workspace's payments for its own people, and the one address
Razorpay's signed webhook posts to (no session; the signature is the only authority)."""

from __future__ import annotations

import asyncio
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, FastAPI, HTTPException, Query, Request, Response
from sqlalchemy import select
from starlette.requests import ClientDisconnect

from ac_platform.http.auth import require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.kernel.errors import DomainError
from ac_platform.lead_desk.connectors import meta
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.payments import razorpay, service
from ac_platform.lead_desk.payments.contracts import (
    Connect,
    Connected,
    DecidePayment,
    LeadPayments,
    LinkPayment,
    PaymentSettings,
    PaymentsPage,
    PaymentView,
    RecordPayment,
    SaveRules,
    View,
)
from ac_platform.lead_desk.store import LeadDesk, Viewer, person_name
from ac_platform.tenancy.models import Membership, Organisation

PRIVATE = {"Cache-Control": "private, no-store", "Vary": "Cookie"}
NO_STORE = {"Cache-Control": "no-store"}


def seal_key() -> bytes | None:
    """The key the connectors' tokens are sealed with, or None when this server has none."""
    return meta.token_key(os.environ.get("AC_LEAD_DESK_TOKEN_KEY") or "")


def install(application: FastAPI, ctx: RouteContext) -> None:
    router = APIRouter(prefix="/v1/lead-desk/payments", tags=["lead-payments"])
    read_actor = getattr(ctx.require_actor, "read_only", ctx.require_actor)

    def host(request: Request) -> None:
        if not ctx.settings.is_sales_xray_host(request.url.hostname):
            raise HTTPException(404, "Payments aren't available here.", headers=NO_STORE)

    def app_url() -> str:
        # What Razorpay keeps is the canonical address, whichever one the person is on.
        return ctx.settings.sales_xray_origin_for(None) or ""

    @asynccontextmanager
    async def desk_for(
        request: Request, response: Response, *, write: bool = False
    ) -> AsyncIterator[LeadDesk]:
        response.headers.update(PRIVATE)
        host(request)
        try:
            if write:
                require_safe_origin(request, ctx.settings)
            async with asynccontextmanager(ctx.require_actor if write else read_actor)(
                request
            ) as auth:
                actor = auth.resolved.actor
                tenant = actor.tenant_id
                found = None
                if tenant is not None and tenant not in {
                    ctx.settings.operations_tenant_id,
                    ctx.settings.public_learner_tenant_id,
                }:
                    found = (
                        await auth.database.execute(
                            select(Membership.role, Person)
                            .join(Person, Person.id == Membership.person_id)
                            .join(Organisation, Organisation.tenant_id == Membership.tenant_id)
                            .where(
                                Membership.tenant_id == tenant,
                                Membership.person_id == actor.person_id,
                                Membership.status == "active",
                                Membership.ended_at.is_(None),
                            )
                        )
                    ).first()
                if tenant is None or found is None:
                    raise HTTPException(
                        403, "Payments work inside an organisation workspace.", headers=PRIVATE
                    )
                yield LeadDesk(
                    auth.database,
                    Viewer(
                        actor.person_id, tenant, found[0], person_name(found[1]), actor.session_id
                    ),
                )
        except DeskError as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None
        except DomainError:
            raise HTTPException(
                403 if write else 401, "Sign in and use this Sales XRay page.", headers=PRIVATE
            ) from None

    @router.get("", response_model=PaymentsPage, response_model_by_alias=True)
    async def payments(
        request: Request,
        response: Response,
        view: View = "all",
        offset: Annotated[int, Query(ge=0, le=100_000)] = 0,
    ) -> PaymentsPage:
        async with desk_for(request, response) as desk:
            return await service.page(desk, view, offset)

    @router.get("/settings", response_model=PaymentSettings, response_model_by_alias=True)
    async def settings(request: Request, response: Response) -> PaymentSettings:
        async with desk_for(request, response) as desk:
            return await service.settings(
                desk, app_url=app_url(), can_connect=seal_key() is not None
            )

    @router.put("/settings", response_model=PaymentSettings, response_model_by_alias=True)
    async def save_settings(
        command: SaveRules, request: Request, response: Response
    ) -> PaymentSettings:
        async with desk_for(request, response, write=True) as desk:
            await service.save_rules(desk, command)
            return await service.settings(
                desk, app_url=app_url(), can_connect=seal_key() is not None
            )

    @router.post("/razorpay", response_model=Connected, response_model_by_alias=True)
    async def connect(command: Connect, request: Request, response: Response) -> Connected:
        key = seal_key()
        if key is None:
            raise HTTPException(409, "Payments can't be connected here yet.", headers=PRIVATE)
        async with desk_for(request, response, write=True) as desk:
            return await service.connect(desk, command.mode, key=key, app_url=app_url())

    @router.delete("/razorpay/{account_id}", status_code=204)
    async def disconnect(account_id: UUID, request: Request, response: Response) -> Response:
        async with desk_for(request, response, write=True) as desk:
            await service.disconnect(desk, account_id)
        return Response(status_code=204, headers=PRIVATE)

    @router.post("/razorpay/{account_id}")
    async def heard(account_id: UUID, request: Request) -> Response:
        """Razorpay says something happened. Razorpay sends again until it gets a 200."""
        host(request)
        raw = bytearray()
        try:
            async with asyncio.timeout(15):
                async for chunk in request.stream():
                    raw.extend(chunk)
                    if len(raw) > razorpay.MAX_BODY:
                        raise HTTPException(413, "That's too large.", headers=NO_STORE)
        except (TimeoutError, ClientDisconnect):
            raise HTTPException(408, "The message stopped.", headers=NO_STORE) from None
        try:
            await service.receive(
                ctx.sessions,
                account_id,
                bytes(raw),
                request.headers.get("x-razorpay-signature"),
                key=seal_key(),
                now=datetime.now(UTC),
            )
        except service.NoAccount:
            raise HTTPException(404, "Nothing is connected here.", headers=NO_STORE) from None
        except razorpay.BadSignature:
            raise HTTPException(400, "The signature doesn't match.", headers=NO_STORE) from None
        return Response(status_code=200, headers=NO_STORE)

    @router.get("/leads/{lead_id}", response_model=LeadPayments)
    async def lead_payments(lead_id: UUID, request: Request, response: Response) -> LeadPayments:
        async with desk_for(request, response) as desk:
            return await service.for_lead(desk, await desk._lead(lead_id))

    @router.post("/leads/{lead_id}", response_model=LeadPayments)
    async def record(
        lead_id: UUID, command: RecordPayment, request: Request, response: Response
    ) -> LeadPayments:
        async with desk_for(request, response, write=True) as desk:
            await service.record(desk, lead_id, command)
            return await service.for_lead(desk, await desk._lead(lead_id))

    @router.post("/{payment_id}/decision", response_model=PaymentView)
    async def decide(
        payment_id: UUID, command: DecidePayment, request: Request, response: Response
    ) -> PaymentView:
        async with desk_for(request, response, write=True) as desk:
            return (await service.views(desk, [await service.decide(desk, payment_id, command)]))[0]

    @router.post("/{payment_id}/lead", response_model=PaymentView)
    async def link(
        payment_id: UUID, command: LinkPayment, request: Request, response: Response
    ) -> PaymentView:
        async with desk_for(request, response, write=True) as desk:
            row = await service.link(desk, payment_id, command.lead_id)
            return (await service.views(desk, [row]))[0]

    application.include_router(router)
