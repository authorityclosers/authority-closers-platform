"""A company's products (``/v1/lead-desk/products``): the page, one product, its picture, a list
from a file or a website, what a lead wants, a buyer's name on a picture, and offers. The work
is in ``book`` and ``offering``.

A list is looked at first (``/list/check``, ``/site/check``): nothing is changed. What the person
then takes comes back as rows (``/take``). Pictures of a website are fetched one by one after
that (``/{id}/picture/from``), so a slow shop never holds up the list."""

from __future__ import annotations

import asyncio
import base64
import binascii
import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated
from urllib.parse import unquote
from uuid import UUID

import httpx
from fastapi import APIRouter, FastAPI, HTTPException, Path, Query, Request, Response
from sqlalchemy import select

from ac_platform.conversation_intelligence.sales_xray_tenants import SALES_XRAY_MEMBER_ROLES
from ac_platform.http.auth import require_safe_origin
from ac_platform.http.request_limits import MAX_PRICE_LIST_BYTES
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.kernel.errors import DomainError
from ac_platform.lead_desk import sender
from ac_platform.lead_desk.capture import CaptureError, read_file
from ac_platform.lead_desk.contracts import Command, LeadSales, Model
from ac_platform.lead_desk.products import book, fetch, offering, pictures, sheet, site
from ac_platform.lead_desk.products.cover import CoverIn
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer, person_name
from ac_platform.lead_desk.whatsapp import media as files
from ac_platform.partner_events.delivery import resolve_host
from ac_platform.tenancy.models import Membership, Organisation

PRIVATE = {"Cache-Control": "private, no-store", "Vary": "Cookie"}
NO_STORE = {"Cache-Control": "no-store"}
MAX_FILE_BYTES = MAX_PRICE_LIST_BYTES
ProductPath = Annotated[str, Path(pattern=r"^[0-9a-f]{12}$")]
MadePath = Annotated[str, Path(pattern=r"^[0-9a-f]{12}$")]
Days = Annotated[int, Query(ge=1, le=366)]


class SiteCommand(Command):
    address: str


class PictureFrom(Command):
    url: book.Link


class CoverPicture(Model):
    picture: UUID


def install_products_http(
    application: FastAPI,
    ctx: RouteContext,
    *,
    client: httpx.AsyncClient | None = None,
    resolve: fetch.Resolver = resolve_host,
) -> None:
    """``client`` and ``resolve``: a made-up website, for the tests."""
    router = APIRouter(prefix="/v1/lead-desk/products", tags=["lead-desk"])
    settings = ctx.settings
    store = files.MediaStore(settings.sales_xray_storage_root)
    read_actor = getattr(ctx.require_actor, "read_only", ctx.require_actor)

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
        except (DeskError, CaptureError) as error:
            status = error.status if isinstance(error, DeskError) else 422
            raise HTTPException(status, str(error), headers=PRIVATE) from None
        except DomainError:
            raise HTTPException(401, "Sign in to see your leads.", headers=PRIVATE) from None

    async def the_body(request: Request, most: int, words: str) -> bytes:
        raw = bytearray()
        async for chunk in request.stream():
            raw += chunk
            if len(raw) > most:
                raise HTTPException(413, words, headers=PRIVATE)
        if not raw:
            raise HTTPException(422, "The file is empty.", headers=PRIVATE)
        return bytes(raw)

    @asynccontextmanager
    async def opener() -> AsyncIterator[fetch.Opener]:
        mine = await fetch.opener(client)
        try:
            yield fetch.Opener(mine, resolve)
        finally:
            if client is None:
                await mine.aclose()

    async def may_change(request: Request, response: Response) -> None:
        """Asked before anything travels; the database is free again while it does."""
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()

    @router.get("", response_model=book.ProductsPage)
    async def products_page(
        request: Request, response: Response, days: Days = 90
    ) -> book.ProductsPage:
        async with desk_for(request, response) as desk:
            return await book.Shelf(desk).page(days)

    @router.post("", response_model=book.ProductsPage, status_code=201)
    async def product_add(
        command: book.NewProduct, request: Request, response: Response
    ) -> book.ProductsPage:
        async with desk_for(request, response, write=True) as desk:
            return await book.Shelf(desk).add(command)

    @router.patch("/{product_id}", response_model=book.ProductsPage)
    async def product_change(
        product_id: ProductPath, command: book.ChangeProduct, request: Request, response: Response
    ) -> book.ProductsPage:
        async with desk_for(request, response, write=True) as desk:
            return await book.Shelf(desk).change(product_id, command)

    @router.put("/{product_id}/picture", response_model=book.ProductsPage)
    async def product_picture(
        product_id: ProductPath, request: Request, response: Response
    ) -> book.ProductsPage:
        """The request body is the picture itself (JPEG, PNG or WebP)."""
        await may_change(request, response)
        raw = await the_body(request, pictures.MOST_BYTES, "Keep the picture under 12 MB.")
        return await hang(product_id, raw, request, response)

    @router.post("/{product_id}/picture/from", response_model=book.ProductsPage)
    async def product_picture_from(
        product_id: ProductPath, command: PictureFrom, request: Request, response: Response
    ) -> book.ProductsPage:
        """The picture a website shows for it, fetched by the rules of ``fetch``."""
        await may_change(request, response)
        async with opener() as look:
            got = await look.get(
                command.url,
                limit=fetch.PICTURE_BYTES,
                accept="image/jpeg,image/png,image/webp;q=0.8",
            )
        if got is None or got.cut:
            raise HTTPException(422, "This picture didn't open.", headers=PRIVATE)
        return await hang(product_id, got.data, request, response)

    async def hang(
        product_id: str, raw: bytes, request: Request, response: Response
    ) -> book.ProductsPage:
        light = await made_light(raw, pictures.SIDE)
        async with desk_for(request, response, write=True) as desk:

            async def keep(name: str) -> UUID:
                return await pictures.keep(desk, store, data=light, name=name)

            return await book.Shelf(desk).set_picture(product_id, keep)

    @router.get("/pictures/{media_id}", response_model=None)
    async def product_picture_file(
        media_id: UUID, request: Request, response: Response
    ) -> Response:
        async with desk_for(request, response) as desk:
            row = await book.Shelf(desk).picture(media_id)
            key, digest, kind = row.storage_key, row.sha256, row.content_type
        return await shown(key, digest, kind)

    async def shown(key: str, digest: str, kind: str) -> Response:
        try:
            data = await asyncio.to_thread(store.read, key, expected_sha256=digest)
        except files.MediaError as error:
            raise HTTPException(404, str(error), headers=PRIVATE) from None
        # A picture never changes under its id: this browser may keep it.
        return Response(
            data,
            media_type=kind,
            headers={
                "Cache-Control": "private, max-age=604800, immutable",
                "Vary": "Cookie",
                "X-Content-Type-Options": "nosniff",
            },
        )

    @router.post("/{product_id}/covers/picture", response_model=CoverPicture, status_code=201)
    async def cover_picture(
        product_id: ProductPath, request: Request, response: Response
    ) -> CoverPicture:
        """A picture for a buyer's name, before its places are marked: nobody else sees it yet.
        The request body is the picture itself."""
        await may_change(request, response)
        raw = await the_body(request, pictures.MOST_BYTES, "Keep the picture under 12 MB.")
        light = await made_light(raw, pictures.PREVIEW)
        async with desk_for(request, response, write=True) as desk:
            product = book.Shelf._of(await book.Shelf(desk).all(), product_id)
            return CoverPicture(
                picture=await pictures.keep(desk, store, data=light, name=product.name)
            )

    async def made_light(raw: bytes, side: int) -> bytes:
        try:
            return await asyncio.to_thread(pictures.light, raw, side)
        except DeskError as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None

    @router.put("/{product_id}/covers/{cover_id}", response_model=book.ProductsPage)
    async def cover_put(
        product_id: ProductPath,
        cover_id: MadePath,
        command: CoverIn,
        request: Request,
        response: Response,
    ) -> book.ProductsPage:
        async with desk_for(request, response, write=True) as desk:
            return await book.Shelf(desk).put_cover(product_id, cover_id, command)

    @router.delete("/{product_id}/covers/{cover_id}", response_model=book.ProductsPage)
    async def cover_drop(
        product_id: ProductPath, cover_id: MadePath, request: Request, response: Response
    ) -> book.ProductsPage:
        async with desk_for(request, response, write=True) as desk:
            return await book.Shelf(desk).drop_cover(product_id, cover_id)

    @router.post("/leads/{lead_id}/names", response_model=LeadSales)
    async def name_add(
        lead_id: UUID, command: offering.NewName, request: Request, response: Response
    ) -> LeadSales:
        """A buyer's name, or logo, on a picture of the product, kept on the lead."""
        async with desk_for(request, response) as desk:
            await offering.Counter(desk)._lead(lead_id, lock=False)
        try:
            picture = await asyncio.to_thread(offering.preview, command.picture)
        except DeskError as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None
        async with desk_for(request, response, write=True) as desk:
            return await offering.Counter(desk).add_name(lead_id, command, picture, store)

    @router.delete("/leads/{lead_id}/names/{name_id}", response_model=LeadSales)
    async def name_drop(
        lead_id: UUID, name_id: MadePath, request: Request, response: Response
    ) -> LeadSales:
        async with desk_for(request, response, write=True) as desk:
            return await offering.Counter(desk).drop_name(lead_id, name_id)

    @router.get("/leads/{lead_id}/names/{name_id}/picture", response_model=None)
    async def name_picture(
        lead_id: UUID, name_id: MadePath, request: Request, response: Response
    ) -> Response:
        async with desk_for(request, response) as desk:
            media_id = await offering.Counter(desk).picture_of(lead_id, name_id)
            row = await pictures.one(desk, media_id)
            key, digest, kind = row.storage_key, row.sha256, row.content_type
        return await shown(key, digest, kind)

    @router.post("/leads/{lead_id}/offers", response_model=offering.MadeOffer)
    async def offer_make(
        lead_id: UUID, command: offering.NewOffer, request: Request, response: Response
    ) -> offering.MadeOffer:
        async with desk_for(request, response, write=True) as desk:
            return await offering.Counter(desk).make(lead_id, command)

    @router.post("/leads/{lead_id}/offers/check", response_model=offering.AskedOffer)
    async def offer_check(
        lead_id: UUID, command: offering.NewOffer, request: Request, response: Response
    ) -> offering.AskedOffer:
        """What the offer would cost now; asked before a payment link is made for it."""
        async with desk_for(request, response) as desk:
            return await offering.Counter(desk).look(lead_id, command)

    @router.post("/leads/{lead_id}/offers/{offer_id}/sent", response_model=offering.OfferSent)
    async def offer_sent(
        lead_id: UUID,
        offer_id: MadePath,
        command: offering.SentOffer,
        request: Request,
        response: Response,
    ) -> offering.OfferSent:
        """It left with the person's own phone or WhatsApp."""
        async with desk_for(request, response, write=True) as desk:
            return await offering.Counter(desk).sent(lead_id, offer_id, command.command_id)

    @router.post("/list/check", response_model=book.FoundList)
    async def list_check(
        request: Request,
        response: Response,
        file: Annotated[str, Query(min_length=1, max_length=400)],
        tab: Annotated[str | None, Query(max_length=200)] = None,
        columns: Annotated[str, Query(max_length=4000)] = "",
    ) -> book.FoundList:
        """What a file would bring. ``columns``: base64 JSON of what the person picked."""
        await may_change(request, response)
        raw = await the_body(request, MAX_FILE_BYTES, "Send a file under 2 MB.")
        try:
            table = await asyncio.to_thread(
                read_file, unquote(file), raw, tab or None, sheet.headings
            )
            known = sheet.understand(table, picked(columns))
            rows, left = sheet.rows_of(table, known) if "name" in known.columns else ([], [])
        except CaptureError as error:
            raise HTTPException(422, str(error), headers=PRIVATE) from None
        async with desk_for(request, response) as desk:
            return await book.Shelf(desk).looked(
                rows,
                left=tuple(
                    book.LeftRow(at=one.at, said=one.said, fault=one.fault) for one in left[:200]
                ),
                columns=tuple(
                    book.ColumnView(name=name, header=header)
                    for name, header in known.columns.items()
                ),
                headers=table.headers[:60],
                pieces=tuple(sorted(known.pieces.values())),
                tabs=tuple(one.name for one in table.tabs)[:40],
                tab=table.tab,
            )

    @router.post("/site/check", response_model=book.FoundList)
    async def site_check(
        command: SiteCommand, request: Request, response: Response
    ) -> book.FoundList:
        """What the company's website sells; nothing is changed."""
        await may_change(request, response)
        try:
            async with asyncio.timeout(45), opener() as look:
                found = await site.look(command.address[:500], look)
        except TimeoutError:
            raise HTTPException(
                422, "The website took too long. Try again, or bring in a file.", headers=PRIVATE
            ) from None
        except DeskError as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None
        async with desk_for(request, response) as desk:
            return await book.Shelf(desk).looked(found.rows, host=found.host, by=found.by)

    @router.post("/take", response_model=book.Taken)
    async def take(command: book.TakeList, request: Request, response: Response) -> book.Taken:
        async with desk_for(request, response, write=True) as desk:
            return await book.Shelf(desk).take(command)

    @router.post("/lists/{batch}/undo", response_model=book.ProductsPage)
    async def take_undo(
        batch: ProductPath, request: Request, response: Response
    ) -> book.ProductsPage:
        async with desk_for(request, response, write=True) as desk:
            return await book.Shelf(desk).undo(batch)

    @router.put("/leads/{lead_id}", response_model=LeadSales)
    async def lead_wants(
        lead_id: UUID, command: book.LeadWants, request: Request, response: Response
    ) -> LeadSales:
        async with desk_for(request, response, write=True) as desk:
            return await book.Shelf(desk).want(lead_id, command)

    application.include_router(router)


def picked(columns: str) -> dict[str, str]:
    """The columns a person chose, by what each of them holds."""
    if not columns:
        return {}
    try:
        said = json.loads(base64.b64decode(columns, validate=True))
    except (binascii.Error, ValueError):
        raise CaptureError("Pick the columns again.") from None
    if not isinstance(said, dict):
        raise CaptureError("Pick the columns again.")
    return {
        str(name): str(header)
        for name, header in said.items()
        if name in sheet.COLUMNS and isinstance(header, str)
    }
