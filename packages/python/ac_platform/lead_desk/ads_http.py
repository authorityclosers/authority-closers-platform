"""Campaigns and "Is tracking working?" (/v1/lead-desk, for those who manage leads).

- ``GET  /campaigns?days=7|30``: Meta and Google side by side (``ads_board``).
- ``POST /campaigns/refresh``: read both platforms' numbers now.
- ``GET  /tracking``: the five lines (``tracking``).
- ``POST /tracking/check``: ask Meta when it last heard each Pixel.
- ``PUT  /tracking/pixel``: the company's one Pixel, on every site with our line.
- ``POST /tracking/tests/{what}``: a marked test, to one platform.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Any, Literal
from uuid import UUID, uuid4

import httpx
from fastapi import APIRouter, FastAPI, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel
from sqlalchemy import select

from ac_platform.conversation_intelligence.sales_xray_tenants import SALES_XRAY_MEMBER_ROLES
from ac_platform.http.auth import require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.kernel.errors import DomainError
from ac_platform.lead_desk import ads_board, connected_apps, outbound, tracking, websites
from ac_platform.lead_desk.connectors import google_ads_api, google_spend, meta, meta_spend
from ac_platform.lead_desk.models import LeadDeskSettings
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer, person_name
from ac_platform.tenancy.models import Membership, Organisation

PRIVATE = {"Cache-Control": "private, no-store", "Vary": "Cookie"}
AGAIN = timedelta(minutes=1)  # read or asked this recently: shown as it is


class _Command(BaseModel):
    model_config = ConfigDict(
        extra="forbid", alias_generator=to_camel, populate_by_name=True, str_strip_whitespace=True
    )


class PixelCommand(_Command):
    pixel: str | None = Field(default=None, max_length=40)
    # "Use this one for both": sites with another ID of their own take the company's.
    everywhere: bool = False


class TestCommand(_Command):
    code: str | None = Field(default=None, max_length=40)
    site_id: UUID | None = None


class TestSent(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)
    ok: bool
    waiting: bool = False
    words: str
    # Lead forms: ask /integrations/tests/{test_id} until the lead is here.
    test_id: str | None = None
    lead_id: UUID | None = None


@asynccontextmanager
async def outside_client() -> AsyncIterator[httpx.AsyncClient]:
    """To Meta and Google (the tests put a fake here)."""
    async with httpx.AsyncClient(timeout=20, verify=await outbound.trusted()) as client:
        yield client


def install_ads_http(application: FastAPI, ctx: RouteContext) -> None:
    router = APIRouter(prefix="/v1/lead-desk", tags=["lead-desk"])
    settings = ctx.settings
    read_actor = getattr(ctx.require_actor, "read_only", ctx.require_actor)

    @asynccontextmanager
    async def desk_for(
        request: Request, response: Response, *, write: bool = False
    ) -> AsyncIterator[LeadDesk]:
        """The signed-in owner or admin's own workspace; nobody else gets past here."""
        response.headers.update(PRIVATE)
        if not settings.is_sales_xray_host(request.url.hostname):
            raise HTTPException(404, "Leads are unavailable here.", headers=PRIVATE)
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
                desk = LeadDesk(
                    auth.database,
                    Viewer(
                        person_id=actor.person_id,
                        tenant_id=tenant_id,
                        role=row[0],
                        name=person_name(row[1]),
                    ),
                )
                desk._require_manager()
                yield desk
        except DeskError as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None
        except DomainError:
            raise HTTPException(401, "Sign in to see your leads.", headers=PRIVATE) from None

    async def config_of(desk: LeadDesk) -> dict[str, Any]:
        row = await desk.db.get(LeadDeskSettings, desk.tenant_id)
        return dict((row.config if row else None) or {})

    # ----- Campaigns ----------------------------------------------------------------------

    @router.get("/campaigns", response_model=ads_board.Board, response_model_by_alias=True)
    async def campaigns(
        request: Request, response: Response, days: int = Query(default=30)
    ) -> ads_board.Board:
        async with desk_for(request, response) as desk:
            return await ads_board.board(desk, days)

    @router.post("/campaigns/refresh", response_model=ads_board.Board, response_model_by_alias=True)
    async def refresh(
        request: Request, response: Response, days: int = Query(default=30)
    ) -> ads_board.Board:
        """Read what both platforms' campaigns cost now, then show it."""
        now = datetime.now(UTC)
        async with desk_for(request, response, write=True) as desk:
            if days not in ads_board.PERIODS:
                raise DeskError(422, "Pick 7 or 30 days.")
            tenant_id = desk.tenant_id
            state = meta_spend.sync_state(await config_of(desk))
            tried = [
                google_spend.tried_at(source.config or {})
                for source in await ads_board.google_sources(desk)
                if source.active
            ]
        meta_cfg, google_cfg = meta.config(), google_ads_api.config()
        # The platforms are asked with no transaction of this request open.
        read_at = state["synced_at"]
        if meta_cfg and state["connected"] and not (read_at and now - read_at < AGAIN):
            await meta_spend.tick(
                ctx.sessions, meta_cfg, meta.Graph(meta_cfg), now=now, only=tenant_id
            )
        if google_cfg and any(at is None or now - at >= AGAIN for at in tried):
            await google_spend.tick(
                ctx.sessions, google_cfg, google_ads_api.Ads(google_cfg), now=now, only=tenant_id
            )
        async with desk_for(request, response) as desk:
            return await ads_board.board(desk, days)

    # ----- Is tracking working? -----------------------------------------------------------

    @router.get("/tracking", response_model=tracking.Tracking, response_model_by_alias=True)
    async def read_tracking(request: Request, response: Response) -> tracking.Tracking:
        async with desk_for(request, response) as desk:
            return await tracking.read(desk)

    @router.post("/tracking/check", response_model=tracking.Tracking, response_model_by_alias=True)
    async def check(request: Request, response: Response) -> tracking.Tracking:
        """Ask Meta when it last heard each of the company's Pixels."""
        async with desk_for(request, response, write=True) as desk:
            view = await tracking.read(desk)
            token, pixels = await tracking.pixels_to_ask(desk)
        now = datetime.now(UTC)
        if view.checked_at and now - view.checked_at < AGAIN / 4:
            return view
        async with outside_client() as client:
            heard = await tracking.ask_meta(client, token, pixels)
        async with desk_for(request, response, write=True) as desk:
            await tracking.keep(desk, {"heard": heard, "checked_at": int(now.timestamp())})
            return await tracking.read(desk)

    @router.put("/tracking/pixel", response_model=tracking.Tracking, response_model_by_alias=True)
    async def save_pixel(
        command: PixelCommand, request: Request, response: Response
    ) -> tracking.Tracking:
        async with desk_for(request, response, write=True) as desk:
            book = websites.SiteBook(desk, app_url="")
            await book.set_company_pixel(command.pixel, everywhere=command.everywhere)
            return await tracking.read(desk)

    @router.post("/tracking/tests/{what}", response_model=TestSent, response_model_by_alias=True)
    async def send_test(
        what: Literal["website", "forms", "conversions", "google"],
        command: TestCommand,
        request: Request,
        response: Response,
    ) -> TestSent:
        """One marked test. Nothing here can send a real lead or count as one."""
        if what == "website":
            async with desk_for(request, response, write=True) as desk:
                if command.site_id is None:
                    raise DeskError(422, "Pick a website.")
                book = websites.SiteBook(desk, app_url="")
                lead_id = await book.test_lead(command.site_id, command_id=uuid4())
                return TestSent(
                    ok=True,
                    words="The test lead is here, under Test leads. It counts nowhere.",
                    lead_id=lead_id,
                )
        if what == "forms":
            async with desk_for(request, response, write=True) as desk:
                found = await tracking.test_form(desk)
                if found is None:
                    raise DeskError(409, "Turn on a Facebook Page with a lead form first.")
                result = await connected_apps.test_lead(desk, *found)
                return TestSent(
                    ok=result.status == "passed",
                    waiting=result.status == "waiting",
                    words=result.words,
                    test_id=result.test_id,
                    lead_id=result.lead_id,
                )
        async with desk_for(request, response, write=True) as desk:
            async with outside_client() as client:
                config = await config_of(desk)
                if what == "conversions":
                    said = await tracking.test_meta(
                        client, config, desk.tenant_id, command.code or "", desk.now
                    )
                else:
                    said = await tracking.test_google(client, desk, config)
            change: dict[str, Any] = {"tests": {what: said}}
            if what == "conversions" and said["ok"]:
                change["code"] = command.code
            await tracking.keep(desk, change)
            return TestSent(ok=said["ok"], words=said["words"])

    application.include_router(router)
    google_spend.attach(application, ctx.sessions, settings.environment)
