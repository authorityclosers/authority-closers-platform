"""Money to collect (``/v1/lead-desk/money``): the page, one customer, a list the company has,
reminders and where the money goes. The work is in ``book``, ``remind`` and ``settings``.

A list is sent twice as the same bytes: ``/money/list/check`` says what was understood,
``/money/list`` puts it in; the second names the digest of the first, so what was looked at is
what comes in."""

from __future__ import annotations

import asyncio
import base64
import binascii
import hashlib
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, FastAPI, HTTPException, Query, Request, Response
from sqlalchemy import select

from ac_platform.conversation_intelligence.sales_xray_tenants import SALES_XRAY_MEMBER_ROLES
from ac_platform.http.auth import require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.kernel.errors import DomainError
from ac_platform.lead_desk import sender
from ac_platform.lead_desk.capture import CaptureError, Sheet, read_file
from ac_platform.lead_desk.contracts import Model
from ac_platform.lead_desk.money import book, commission, remind, settings, sheet
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer, person_name
from ac_platform.lead_desk.whatsapp import cloud
from ac_platform.tenancy.models import Membership, Organisation

PRIVATE = {"Cache-Control": "private, no-store", "Vary": "Cookie"}
NO_STORE = {"Cache-Control": "no-store"}
MAX_FILE_BYTES = 900 * 1024


class Reminded(Model):
    """How the reminder went, and the customer as they stand now."""

    sent: bool
    problem: str | None
    money: book.PersonMoney


def _read(
    name: str, data: bytes, tab: str | None, chosen: dict[str, str]
) -> tuple[Sheet, sheet.Understood]:
    table = read_file(name, data, tab, sheet.headings)
    return table, sheet.understand(table, chosen)


def install_money_http(application: FastAPI, ctx: RouteContext) -> None:
    router = APIRouter(prefix="/v1/lead-desk/money", tags=["lead-desk"])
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
        except (DeskError, CaptureError) as error:
            status = error.status if isinstance(error, DeskError) else 422
            raise HTTPException(status, str(error), headers=PRIVATE) from None
        except cloud.WhatsAppError as error:
            raise HTTPException(502, str(error), headers=PRIVATE) from None
        except DomainError:
            raise HTTPException(401, "Sign in to see your leads.", headers=PRIVATE) from None

    async def the_file(request: Request) -> bytes:
        raw = bytearray()
        async for chunk in request.stream():
            raw += chunk
            if len(raw) > MAX_FILE_BYTES:
                raise HTTPException(
                    413, "Send a file under 900 KB, or split the list.", headers=PRIVATE
                )
        if not raw:
            raise HTTPException(422, "The file is empty.", headers=PRIVATE)
        return bytes(raw)

    @router.get("", response_model=book.MoneyPage)
    async def money_page(request: Request, response: Response) -> book.MoneyPage:
        async with desk_for(request, response) as desk:
            return await book.Book(desk).page()

    @router.post("", response_model=book.PersonMoney, status_code=201)
    async def money_add(
        command: book.NewDue, request: Request, response: Response
    ) -> book.PersonMoney:
        async with desk_for(request, response, write=True) as desk:
            return await book.Book(desk).add(command)

    @router.get("/sold", response_model=book.SoldLeads)
    async def money_sold(request: Request, response: Response) -> book.SoldLeads:
        async with desk_for(request, response) as desk:
            return await book.Book(desk).sold()

    @router.get("/settings", response_model=settings.SettingsView)
    async def money_settings(request: Request, response: Response) -> settings.SettingsView:
        async with desk_for(request, response) as desk:
            return await remind.settings_view(desk)

    @router.put("/settings", response_model=settings.SettingsView)
    async def money_settings_save(
        command: settings.SettingsCommand, request: Request, response: Response
    ) -> settings.SettingsView:
        async with desk_for(request, response, write=True) as desk:
            return await remind.save_settings(desk, command)

    @router.post("/list/check", response_model=book.ListCheck)
    async def money_list_check(
        request: Request,
        response: Response,
        file: Annotated[str, Query(min_length=1, max_length=200)],
        tab: Annotated[str | None, Query(max_length=100)] = None,
        pick_name: Annotated[str | None, Query(max_length=200)] = None,
        pick_phone: Annotated[str | None, Query(max_length=200)] = None,
        pick_amount: Annotated[str | None, Query(max_length=200)] = None,
        pick_due: Annotated[str | None, Query(max_length=200)] = None,
    ) -> book.ListCheck:
        data = await the_file(request)
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            table, how = await asyncio.to_thread(
                _read, file, data, tab, picked(pick_name, pick_phone, pick_amount, pick_due)
            )
            return await book.Book(desk).check_list(
                file, hashlib.sha256(data).hexdigest(), table, how
            )

    @router.post("/list", response_model=book.ListDone, status_code=201)
    async def money_list(
        request: Request,
        response: Response,
        file: Annotated[str, Query(min_length=1, max_length=200)],
        command_id: UUID,
        digest: Annotated[str, Query(min_length=64, max_length=64)],
        tab: Annotated[str | None, Query(max_length=100)] = None,
        pick_name: Annotated[str | None, Query(max_length=200)] = None,
        pick_phone: Annotated[str | None, Query(max_length=200)] = None,
        pick_amount: Annotated[str | None, Query(max_length=200)] = None,
        pick_due: Annotated[str | None, Query(max_length=200)] = None,
        new: Annotated[list[int] | None, Query(max_length=500)] = None,
    ) -> book.ListDone:
        data = await the_file(request)
        if hashlib.sha256(data).hexdigest() != digest:
            raise HTTPException(409, "The file changed. Check it again.", headers=PRIVATE)
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            table, how = await asyncio.to_thread(
                _read, file, data, tab, picked(pick_name, pick_phone, pick_amount, pick_due)
            )
            return await book.Book(desk).take_list(command_id, file, table, how, new or ())

    @router.post("/list/{file_id}/undo", response_model=book.ListDone)
    async def money_list_undo(
        file_id: UUID, command: book.Once, request: Request, response: Response
    ) -> book.ListDone:
        async with desk_for(request, response, write=True) as desk:
            return await book.Book(desk).undo_list(file_id, command)

    # ----- commission: before "/{lead_id}", which would read these as a customer -----

    @router.get("/commission", response_model=commission.CommissionPage)
    async def commission_page(request: Request, response: Response) -> commission.CommissionPage:
        """The owner sees everyone's; everybody else only their own."""
        async with desk_for(request, response) as desk:
            return await commission.Commission(desk).page()

    @router.put("/commission", response_model=commission.CommissionPage)
    async def commission_choices(
        command: commission.ChoicesCommand, request: Request, response: Response
    ) -> commission.CommissionPage:
        async with desk_for(request, response, write=True) as desk:
            return await commission.Commission(desk).save_choices(command)

    @router.post("/commission/decide", response_model=commission.CommissionPage)
    async def commission_decide(
        command: commission.DecideCommand, request: Request, response: Response
    ) -> commission.CommissionPage:
        async with desk_for(request, response, write=True) as desk:
            return await commission.Commission(desk).decide(command)

    @router.post("/commission/same", response_model=commission.CommissionPage)
    async def commission_same(
        command: commission.SameCommand, request: Request, response: Response
    ) -> commission.CommissionPage:
        """Whether a link's payment and a typed one are one payment, for commission."""
        async with desk_for(request, response, write=True) as desk:
            return await commission.Commission(desk).same(command)

    @router.post("/commission/cost", response_model=commission.CommissionPage)
    async def commission_cost(
        command: commission.CostCommand, request: Request, response: Response
    ) -> commission.CommissionPage:
        """The owner says what an order cost."""
        async with desk_for(request, response, write=True) as desk:
            return await commission.Commission(desk).cost(command)

    @router.post("/commission/seen", response_model=commission.CommissionPage)
    async def commission_seen(
        command: commission.SeenCommand, request: Request, response: Response
    ) -> commission.CommissionPage:
        async with desk_for(request, response, write=True) as desk:
            return await commission.Commission(desk).seen(command)

    @router.get("/commission/products/{product_id}/cost", response_model=commission.ProductCost)
    async def product_cost(
        product_id: str, request: Request, response: Response
    ) -> commission.ProductCost:
        """What a product costs the company: the owner, and an admin where the owner said so."""
        async with desk_for(request, response) as desk:
            return await commission.Commission(desk).product_cost(product_id)

    @router.put("/commission/products/{product_id}/cost", response_model=commission.ProductCost)
    async def product_cost_save(
        product_id: str, command: commission.ProductCostIn, request: Request, response: Response
    ) -> commission.ProductCost:
        async with desk_for(request, response, write=True) as desk:
            return await commission.Commission(desk).save_product_cost(product_id, command)

    @router.get("/commission/products/{product_id}/earn", response_model=commission.EarnView)
    async def product_earn(
        product_id: str, request: Request, response: Response
    ) -> commission.EarnView:
        """What the person who asks earns on a piece."""
        async with desk_for(request, response) as desk:
            return await commission.Commission(desk).earn(product_id)

    @router.post("/commission/lines/{line_id}/order", response_model=commission.SellerView)
    async def commission_order(
        line_id: str, command: commission.OrderCommand, request: Request, response: Response
    ) -> commission.SellerView:
        """The owner says whether a line is for the first order."""
        async with desk_for(request, response, write=True) as desk:
            return await commission.Commission(desk).order(line_id, command)

    @router.post("/commission/payouts/{payout_id}/undo", response_model=commission.SellerView)
    async def commission_unpay(
        payout_id: str, request: Request, response: Response
    ) -> commission.SellerView:
        async with desk_for(request, response, write=True) as desk:
            return await commission.Commission(desk).unpay(payout_id)

    @router.get("/commission/{person_id}", response_model=commission.SellerView)
    async def commission_seller(
        person_id: UUID, request: Request, response: Response
    ) -> commission.SellerView:
        async with desk_for(request, response) as desk:
            return await commission.Commission(desk).seller(person_id)

    @router.put("/commission/{person_id}/rule", response_model=commission.CommissionPage)
    async def commission_rule(
        person_id: UUID, command: commission.RuleCommand, request: Request, response: Response
    ) -> commission.CommissionPage:
        async with desk_for(request, response, write=True) as desk:
            return await commission.Commission(desk).save_rule(person_id, command)

    @router.post("/commission/{person_id}/paid", response_model=commission.SellerView)
    async def commission_paid(
        person_id: UUID, command: commission.PaidCommand, request: Request, response: Response
    ) -> commission.SellerView:
        async with desk_for(request, response, write=True) as desk:
            return await commission.Commission(desk).pay(person_id, command)

    @router.get("/{lead_id}", response_model=book.PersonMoney)
    async def money_person(lead_id: UUID, request: Request, response: Response) -> book.PersonMoney:
        async with desk_for(request, response) as desk:
            return await book.Book(desk).person(lead_id)

    @router.put("/{lead_id}/dues/{due_id}", response_model=book.PersonMoney)
    async def money_change(
        lead_id: UUID,
        due_id: str,
        command: book.ChangeDue,
        request: Request,
        response: Response,
    ) -> book.PersonMoney:
        async with desk_for(request, response, write=True) as desk:
            return await book.Book(desk).change(lead_id, due_id, command)

    @router.post("/{lead_id}/dues/{due_id}/off", response_model=book.PersonMoney)
    async def money_take_off(
        lead_id: UUID, due_id: str, command: book.TakeOff, request: Request, response: Response
    ) -> book.PersonMoney:
        async with desk_for(request, response, write=True) as desk:
            return await book.Book(desk).take_off(lead_id, due_id, command)

    @router.post("/{lead_id}/paid", response_model=book.PersonMoney)
    async def money_paid(
        lead_id: UUID, command: book.Paid, request: Request, response: Response
    ) -> book.PersonMoney:
        async with desk_for(request, response, write=True) as desk:
            return await book.Book(desk).paid(lead_id, command)

    @router.post("/{lead_id}/paid/{pay_id}/undo", response_model=book.PersonMoney)
    async def money_paid_undo(
        lead_id: UUID, pay_id: str, command: book.Once, request: Request, response: Response
    ) -> book.PersonMoney:
        async with desk_for(request, response, write=True) as desk:
            return await book.Book(desk).undo_paid(lead_id, pay_id, command)

    @router.post("/{lead_id}/paid/{pay_id}/same", response_model=book.PersonMoney)
    async def money_paid_same(
        lead_id: UUID, pay_id: str, command: book.Same, request: Request, response: Response
    ) -> book.PersonMoney:
        """Whether a payment by link and a typed one of the same amount are one."""
        async with desk_for(request, response, write=True) as desk:
            return await book.Book(desk).same(lead_id, pay_id, command)

    @router.post("/{lead_id}/promise", response_model=book.PersonMoney)
    async def money_promise(
        lead_id: UUID, command: book.Promise, request: Request, response: Response
    ) -> book.PersonMoney:
        async with desk_for(request, response, write=True) as desk:
            return await book.Book(desk).promise(lead_id, command)

    @router.get("/{lead_id}/remind", response_model=remind.AskView)
    async def money_remind_view(
        lead_id: UUID,
        request: Request,
        response: Response,
        language: remind.Language | None = None,
    ) -> remind.AskView:
        async with desk_for(request, response) as desk:
            return await remind.preview(desk, lead_id, language)

    @router.post("/{lead_id}/remind", response_model=Reminded)
    async def money_remind(
        lead_id: UUID, command: remind.AskCommand, request: Request, response: Response
    ) -> Reminded:
        cfg = cloud.config()
        if cfg is None:
            raise HTTPException(409, "WhatsApp isn't set up here yet.", headers=PRIVATE)
        qr = None
        if command.qr:
            try:
                qr = base64.b64decode(command.qr, validate=True)
            except (binascii.Error, ValueError):
                raise HTTPException(422, "The QR must be a picture.", headers=PRIVATE) from None
        async with desk_for(request, response, write=True) as desk:
            message = await remind.by_hand(desk, cfg, cloud.Cloud(cfg), lead_id, command, qr)
            return Reminded(
                sent=message.status != "failed",
                problem=message.error_title if message.status == "failed" else None,
                money=await book.Book(desk).person(lead_id),
            )

    @router.post("/{lead_id}/reminded", response_model=book.PersonMoney)
    async def money_reminded(
        lead_id: UUID, command: book.Once, request: Request, response: Response
    ) -> book.PersonMoney:
        async with desk_for(request, response, write=True) as desk:
            await remind.by_own(desk, lead_id, command)
            return await book.Book(desk).person(lead_id)

    application.include_router(router)


def picked(
    name: str | None, phone: str | None, amount: str | None, due: str | None
) -> dict[str, str]:
    """The columns the person picked themselves; an empty one: the list has none."""
    given = {"name": name, "phone": phone, "amount": amount, "due": due}
    return {key: value for key, value in given.items() if value is not None}
