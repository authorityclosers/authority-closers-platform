"""A company's own Razorpay (``/v1/lead-desk/razorpay``): connect it, a payment link for a lead,
a look at a link, and the address Razorpay sends its messages to.

Razorpay is never asked while a lead or the settings are locked: what is needed is read first,
Razorpay is asked, and then the answer is written in one step."""

from __future__ import annotations

import asyncio
import hashlib
import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from typing import Annotated, Literal
from uuid import UUID

import httpx
from fastapi import APIRouter, FastAPI, HTTPException, Path, Request, Response
from sqlalchemy import select
from starlette.requests import ClientDisconnect

from ac_platform.conversation_intelligence.sales_xray_tenants import SALES_XRAY_MEMBER_ROLES
from ac_platform.http.auth import require_safe_origin
from ac_platform.http.rate_limits import WrongTries, client_identity
from ac_platform.http.request_limits import MAX_COMPANY_PAYMENT_BYTES
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.kernel.errors import DomainError
from ac_platform.lead_desk import sender
from ac_platform.lead_desk.contracts import Command, LeadSales, Model, PayLinkView
from ac_platform.lead_desk.money.amounts import PAISE
from ac_platform.lead_desk.products import line, wants
from ac_platform.lead_desk.razorpay import account, client, links
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer, person_name
from ac_platform.tenancy.models import Membership, Organisation

PRIVATE = {"Cache-Control": "private, no-store", "Vary": "Cookie"}
NO_STORE = {"Cache-Control": "no-store"}
MAX_MESSAGE = MAX_COMPANY_PAYMENT_BYTES
# Calls that Razorpay did not sign, from one address: to one company, and to none of ours.
WRONG_MOST, WRONG_SECONDS = 10, 600.0
LinkPath = Annotated[str, Path(pattern=r"^plink_[A-Za-z0-9]{4,40}$")]
RefundPath = Annotated[str, Path(pattern=r"^rfnd_[A-Za-z0-9]{4,40}$")]


class SaidSame(Command):
    """Whether a refund is the money a person had written down as given back."""

    same: bool


class Connected(Model):
    account: account.Account
    # The secret of its messages, said once: when it is new.
    secret: str | None = None


class RecentLink(Model):
    lead_id: UUID
    lead_name: str
    link: PayLinkView
    # In the Bin or deleted: its money is here, and there is no page to open.
    place: Literal["desk", "bin", "gone"] = "desk"


class PayPage(Model):
    account: account.Account
    links: tuple[RecentLink, ...]


def install_company_razorpay_http(
    application: FastAPI, ctx: RouteContext, *, http: httpx.AsyncClient | None = None
) -> None:
    """``http``: a made-up Razorpay, for the tests."""
    router = APIRouter(prefix="/v1/lead-desk/razorpay", tags=["lead-desk"])
    settings = ctx.settings
    read_actor = getattr(ctx.require_actor, "read_only", ctx.require_actor)
    wrong = WrongTries(most=WRONG_MOST, seconds=WRONG_SECONDS)

    @asynccontextmanager
    async def desk_for(
        request: Request, response: Response, *, write: bool = False
    ) -> AsyncIterator[LeadDesk]:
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
                sender.require_same(request, actor)
                tenant_id = actor.tenant_id
                outside = HTTPException(
                    403, "Leads work inside an organisation workspace.", headers=PRIVATE
                )
                if tenant_id is None or tenant_id in (
                    settings.operations_tenant_id,
                    settings.public_learner_tenant_id,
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
            raise HTTPException(401, "Sign in to see your leads.", headers=PRIVATE) from None

    @asynccontextmanager
    async def razorpay() -> AsyncIterator[None]:
        """Its refusals, said to the person."""
        try:
            yield
        except client.RazorpayError as error:
            status = 502 if error.kind == "busy" else 409
            raise HTTPException(status, str(error), headers=PRIVATE) from None

    def origin(request: Request) -> str:
        return settings.sales_xray_origin_for(request.url.hostname) or ""

    async def the_account(desk: LeadDesk, request: Request) -> account.Account:
        _, config = await desk.settings()
        return await account.view(
            desk,
            origin=origin(request),
            heard_at=await links.last_heard(desk.db, desk.tenant_id, account.hook_id(config)),
            events=links.EVENTS,
        )

    def api(keys: account.Keys) -> client.Api:
        return client.Api(keys.key_id, keys.secret, http)

    @router.get("", response_model=PayPage)
    async def pay_page(request: Request, response: Response) -> PayPage:
        async with desk_for(request, response) as desk:
            return PayPage(
                account=await the_account(desk, request),
                links=tuple(
                    RecentLink(
                        lead_id=one.lead_id,
                        lead_name=one.name,
                        link=wants.link_view(one.link),
                        place=one.place,
                    )
                    for one in await links.recent(desk)
                ),
            )

    @router.post("/connect", response_model=Connected)
    async def connect(command: account.Connect, request: Request, response: Response) -> Connected:
        """Keeps the company's keys once Razorpay accepted them."""
        async with desk_for(request, response, write=True) as desk:
            account.may_change(desk)
            if not (await the_account(desk, request)).ready:
                raise DeskError(409, account.NOT_HERE)
            keys = account.checked(command)
        async with razorpay():
            await api(keys).try_keys()
        async with desk_for(request, response, write=True) as desk:
            secret = await account.connect(desk, keys)
            return Connected(account=await the_account(desk, request), secret=secret)

    @router.post("/disconnect", response_model=Connected)
    async def disconnect(request: Request, response: Response) -> Connected:
        async with desk_for(request, response, write=True) as desk:
            await account.disconnect(desk)
            return Connected(account=await the_account(desk, request))

    @router.post("/hook", response_model=Connected)
    async def new_hook(request: Request, response: Response) -> Connected:
        """A new address and secret for its messages; the secret is said this once."""
        async with desk_for(request, response, write=True) as desk:
            secret = await account.new_hook(desk)
            return Connected(account=await the_account(desk, request), secret=secret)

    async def sales_of(desk: LeadDesk, lead_id: UUID) -> LeadSales:
        lead = await desk._lead(lead_id)
        await desk.db.refresh(lead)
        _, config = await desk.settings()
        return await desk._sales(lead, config) or LeadSales(products=False, pay=False)

    @router.post("/leads/{lead_id}/links", response_model=links.MadeLink, status_code=201)
    async def make_link(
        lead_id: UUID, command: links.NewLink, request: Request, response: Response
    ) -> links.MadeLink:
        """A payment link for this lead. The same request twice makes one."""
        async with desk_for(request, response, write=True) as desk:
            lead = await links.may_make(desk, lead_id)
            seen = await desk._command_seen(command.command_id)
            if seen is None:
                links.room(lead)
            else:
                sale = line.sale_line(seen.data)
                if seen.lead_id != lead.id or sale is None or sale.did != "link":
                    raise DeskError(409, "That request was already used.")
            reference = links.reference(desk.tenant_id, command.command_id)
            keys = await account.keys(desk)
            _, config = await desk.settings()
            words = links.words_for(lead, config, command.words)
            name, phone = lead.name, lead.phone
            ends = int(links.ends(command, desk.now).timestamp())
        async with razorpay():
            made = await api(keys).make(
                amount=command.amount * PAISE,
                reference=reference,
                words=words or "Payment",
                ends=ends,
                name=name,
                phone=phone if phone and phone.startswith("+") and "*" not in phone else None,
                lead=str(lead_id),
            )
            if made.amount != command.amount * PAISE:
                raise client.RazorpayError("refused")
        try:
            async with desk_for(request, response, write=True) as desk:
                one = await links.keep(desk, lead_id, command, made, words=words, test=keys.test)
                words = str(one.get("words") or "")
                return links.MadeLink(
                    link_id=made.id,
                    url=str(one["url"]),
                    message=links.message(words, int(one["amount"]), one["url"]),
                    sales=await sales_of(desk, lead_id),
                )
        except HTTPException:
            # The lead changed meanwhile and can't keep it: nobody is to pay by it.
            # A retry can recover a link that was already sent to the customer.
            if not made.recovered:
                with suppress(client.RazorpayError):
                    await api(keys).end(made.id)
            raise

    @router.post("/leads/{lead_id}/links/{link_id}/look", response_model=LeadSales)
    async def look(
        lead_id: UUID, link_id: LinkPath, request: Request, response: Response
    ) -> LeadSales:
        """Asks Razorpay how this link stands: for a page that is open while the customer pays,
        and where its messages aren't set up yet."""
        async with desk_for(request, response, write=True) as desk:
            home = await _home(desk, lead_id, link_id)
            keys = await account.keys(desk)
        async with razorpay():
            said = await api(keys).link(link_id)
        async with desk_for(request, response, write=True) as desk:
            await links.settle(
                links.desk_of(desk.db, desk.tenant_id, desk.viewer.person_id, desk.now),
                home,
                link_id,
                said.payments,
                ended=said.status in ("cancelled", "expired"),
            )
            return await sales_of(desk, lead_id)

    @router.post("/leads/{lead_id}/links/{link_id}/end", response_model=LeadSales)
    async def end(
        lead_id: UUID, link_id: LinkPath, request: Request, response: Response
    ) -> LeadSales:
        """Takes a link that nobody paid back; it stays in the list as ended."""
        async with desk_for(request, response, write=True) as desk:
            await links.may_make(desk, lead_id)
            home = await _home(desk, lead_id, link_id)
            keys = await account.keys(desk)
        async with razorpay():
            try:
                await api(keys).end(link_id)
            except client.RazorpayError as error:
                if error.kind != "refused":
                    raise
            # Paid a moment ago, or ended already: what it says now stands.
            said = await api(keys).link(link_id)
        async with desk_for(request, response, write=True) as desk:
            await links.settle(
                links.desk_of(desk.db, desk.tenant_id, desk.viewer.person_id, desk.now),
                home,
                link_id,
                said.payments,
                ended=said.status in ("cancelled", "expired"),
            )
            return await sales_of(desk, lead_id)

    @router.post("/leads/{lead_id}/refunds/{refund_id}", response_model=LeadSales)
    async def same_refund(
        lead_id: UUID,
        refund_id: RefundPath,
        command: SaidSame,
        request: Request,
        response: Response,
    ) -> LeadSales:
        """Razorpay told of a refund after a person had written money given back: is it the same
        money? Until one says so the smaller sum counts (twice.py)."""
        async with desk_for(request, response, write=True) as desk:
            lead = await desk._lead(lead_id)
            if not (desk.viewer.can_manage or lead.owner_person_id == desk.viewer.person_id):
                raise DeskError(403, "Only the lead's owner or a manager can say this.")
            by = desk.viewer.person_id
            its = links.desk_of(desk.db, desk.tenant_id, by, desk.now)
            lead = await links.say_same(its, lead_id, refund_id, command.same, by)
            if lead.stage != "won" and not desk.viewer.can_manage:
                raise DeskError(403, "That takes the whole sale back. Only a manager can.")
            return await sales_of(desk, lead_id)

    async def _home(desk: LeadDesk, lead_id: UUID, link_id: str) -> UUID:
        """The lead a link lies with: this one, or one merged into it."""
        lead = await desk._lead(lead_id)
        for one in (lead, *await links.joined(desk, lead)):
            if links.find(one, link_id) is not None:
                return one.id
        raise DeskError(404, "This payment link isn't here.")

    @router.post("/{hook_id}/webhook")
    async def webhook(hook_id: UUID, request: Request) -> dict[str, str]:
        """Razorpay's signed message. No cookie and no session: the company's own secret
        signs it. Razorpay sends for every company from the same few addresses, so wrong
        calls count for one address at one company; those to no company count by themselves."""
        if not settings.is_sales_xray_host(request.url.hostname):
            raise HTTPException(404, "Not here.", headers=NO_STORE)
        async with ctx.sessions() as database:
            whose = await account.by_hook(database, hook_id)
        caller = client_identity(
            request.scope,
            trusted_proxy_addresses=settings.rate_limit_trusted_proxy_addresses,
        )
        caller = f"{caller}:{hook_id.hex if whose is not None else ''}"
        # Looked at before the message is read; only a wrong one counts, so many right ones at
        # one moment all come in.
        if wait := wrong.wait(caller):
            raise HTTPException(
                429, "Too many wrong calls.", headers={**NO_STORE, "Retry-After": str(wait)}
            )
        if whose is None:
            wrong.begin(caller)
            raise HTTPException(401, "Bad signature.", headers=NO_STORE)
        raw = await _body(request)
        if not client.signed(whose[2], raw, request.headers.get("x-razorpay-signature")):
            wrong.begin(caller)
            raise HTTPException(401, "Bad signature.", headers=NO_STORE)
        wrong.right(caller)
        try:
            said = json.loads(raw)
        except (ValueError, RecursionError):
            raise HTTPException(422, "Not a message.", headers=NO_STORE) from None
        if not isinstance(said, dict):
            raise HTTPException(422, "Not a message.", headers=NO_STORE)
        event_id = request.headers.get("x-razorpay-event-id") or hashlib.sha256(raw).hexdigest()
        async with ctx.sessions() as database, database.begin():
            done = await links.heard(database, whose[0], event_id[:120], said, whose[1], hook_id)
            await account.heard_at(links.desk_of(database, whose[0], whose[1]), hook_id)
        return {"status": done}

    async def _body(request: Request) -> bytes:
        length = request.headers.get("content-length") or "0"
        if not length.isdecimal() or int(length[:12]) > MAX_MESSAGE:
            raise HTTPException(413, "Too large.", headers=NO_STORE)
        raw = bytearray()
        try:
            async with asyncio.timeout(15):
                async for chunk in request.stream():
                    if len(raw) + len(chunk) > MAX_MESSAGE:
                        raise HTTPException(413, "Too large.", headers=NO_STORE)
                    raw += chunk
        except (TimeoutError, ClientDisconnect):
            raise HTTPException(408, "It stopped.", headers=NO_STORE) from None
        return bytes(raw)

    application.include_router(router)


__all__ = ["install_company_razorpay_http"]
