"""Owner alerts and the day's summary (/v1/lead-desk/owner-alerts, owners and admins;
competitor teardown 19 and 20, 1 Nov 2026).

- ``GET  /owner-alerts``: the switches, and this person's summary days.
- ``PUT  /owner-alerts``: save them.
- ``GET  /owner-alerts/list?kind=``: everything of that kind past its limit now (the list
  an alert opens).
- ``GET  /owner-alerts/summary``: today so far, per seller (the page the summary opens).
- ``POST /owner-alerts/summary/test``: the summary to this person's own phones now.
- ``GET|PUT /notifications``: anyone's own notification choices (teardown 26).
- ``POST /notifications/test``: a test to this person's own phones now.
- ``GET|PUT /sounds``: the sound for each moment, the team's and this person's own (round-2
  board 4, 20 Nov 2026); ``PUT /sounds/team``: the team's sounds (owners, admins, managers).
- ``GET|PUT /layout``: this person's desktop layout, Classic or New, and the company default
  (owner, 11 Dec 2026); ``PUT /layout/invite``: "Not now" to the one-time invite;
  ``PUT /settings/layout``: the company default (owners and admins). See ``layout_prefs``.

Same workspace rule as the CRM's own routes. The work is in ``owner_alerts``.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
from fastapi import APIRouter, FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict
from sqlalchemy import select

from ac_platform.conversation_intelligence.sales_xray_tenants import SALES_XRAY_MEMBER_ROLES
from ac_platform.http.auth import require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.kernel.errors import DomainError
from ac_platform.lead_desk import (
    layout_prefs,
    notify_prefs,
    outbound,
    owner_alerts,
    push,
    sound_prefs,
)
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer, person_name
from ac_platform.tenancy.models import Membership, Organisation

PRIVATE = {"Cache-Control": "private, no-store", "Vary": "Cookie"}
NO_STORE = {"Cache-Control": "no-store"}


class TestSent(BaseModel):
    """How the test went: the phones it went to, and whether phone alerts work here."""

    model_config = ConfigDict(extra="forbid", frozen=True)
    phones: int
    sent: int
    ready: bool


def install_owner_alerts_http(application: FastAPI, ctx: RouteContext) -> None:
    router = APIRouter(prefix="/v1/lead-desk", tags=["lead-desk"])
    settings = ctx.settings
    read_actor = getattr(ctx.require_actor, "read_only", ctx.require_actor)

    def same_host(request: Request) -> None:
        if not settings.is_sales_xray_host(request.url.hostname):
            raise HTTPException(404, "Leads are unavailable here.", headers=NO_STORE)

    def no_query(request: Request, allowed: frozenset[str] = frozenset()) -> None:
        if any(name not in allowed for name in request.query_params):
            raise HTTPException(422, "Remove the extra address options.", headers=PRIVATE)

    @asynccontextmanager
    async def desk_for(
        request: Request, response: Response, *, write: bool = False, manager: bool = True
    ) -> AsyncIterator[LeadDesk]:
        response.headers.update(PRIVATE)
        same_host(request)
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
                        .where(
                            Membership.tenant_id == tenant_id,
                            Membership.person_id == actor.person_id,
                            Membership.status == "active",
                            Membership.ended_at.is_(None),
                            Membership.role.in_(SALES_XRAY_MEMBER_ROLES),
                        )
                    )
                ).first()
                organisation = await auth.database.scalar(
                    select(Organisation.tenant_id).where(Organisation.tenant_id == tenant_id)
                )
                if row is None or organisation is None:
                    raise HTTPException(
                        403, "Leads work inside an organisation workspace.", headers=PRIVATE
                    )
                desk = LeadDesk(
                    auth.database,
                    Viewer(
                        person_id=actor.person_id,
                        tenant_id=tenant_id,
                        role=row[0],
                        name=person_name(row[1]),
                    ),
                )
                if manager:
                    desk._require_manager()
                yield desk
        except DeskError as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None
        except DomainError:
            raise HTTPException(401, "Sign in to see your leads.", headers=PRIVATE) from None

    @router.get(
        "/owner-alerts",
        response_model=owner_alerts.OwnerAlertsView,
        response_model_by_alias=True,
    )
    async def owner_alerts_view(
        request: Request, response: Response
    ) -> owner_alerts.OwnerAlertsView:
        no_query(request)
        async with desk_for(request, response) as desk:
            return await owner_alerts.view(desk)

    @router.put(
        "/owner-alerts",
        response_model=owner_alerts.OwnerAlertsView,
        response_model_by_alias=True,
    )
    async def owner_alerts_save(
        command: owner_alerts.OwnerAlertsCommand, request: Request, response: Response
    ) -> owner_alerts.OwnerAlertsView:
        no_query(request)
        async with desk_for(request, response, write=True) as desk:
            return await owner_alerts.save(desk, command)

    @router.get(
        "/owner-alerts/list",
        response_model=owner_alerts.OwnerAlertList,
        response_model_by_alias=True,
    )
    async def owner_alerts_list(
        kind: owner_alerts.Kind, request: Request, response: Response
    ) -> owner_alerts.OwnerAlertList:
        no_query(request, frozenset({"kind"}))
        async with desk_for(request, response) as desk:
            return await owner_alerts.alert_list(desk, kind)

    @router.get(
        "/owner-alerts/summary",
        response_model=owner_alerts.DaySummary,
        response_model_by_alias=True,
    )
    async def owner_alerts_summary(request: Request, response: Response) -> owner_alerts.DaySummary:
        no_query(request)
        async with desk_for(request, response) as desk:
            return await owner_alerts.day_summary(
                desk.db, desk.tenant_id, desk.viewer.person_id, now=desk.now
            )

    @router.post("/owner-alerts/summary/test", response_model=TestSent)
    async def owner_alerts_summary_test(request: Request, response: Response) -> TestSent:
        no_query(request)
        async with desk_for(request, response, write=True) as desk:
            test = await owner_alerts.summary_test(desk)
        # Kept first (the app reads the words as the push arrives), then sent.
        cfg = push.config()
        if test.alert is None or cfg is None:
            return TestSent(phones=test.phones, sent=0, ready=cfg is not None)
        async with httpx.AsyncClient(timeout=15, verify=await outbound.trusted()) as client:
            sent, _ = await push.send([test.alert], push.Fcm(cfg), client)
        return TestSent(phones=test.phones, sent=sent, ready=True)

    @router.get(
        "/notifications",
        response_model=notify_prefs.NotifyView,
        response_model_by_alias=True,
    )
    async def notifications_view(request: Request, response: Response) -> notify_prefs.NotifyView:
        no_query(request)
        async with desk_for(request, response, manager=False) as desk:
            return await notify_prefs.view(desk)

    @router.put(
        "/notifications",
        response_model=notify_prefs.NotifyView,
        response_model_by_alias=True,
    )
    async def notifications_save(
        command: notify_prefs.NotifyCommand, request: Request, response: Response
    ) -> notify_prefs.NotifyView:
        no_query(request)
        async with desk_for(request, response, write=True, manager=False) as desk:
            return await notify_prefs.save(desk, command)

    @router.post("/notifications/test", response_model=TestSent)
    async def notifications_test(request: Request, response: Response) -> TestSent:
        no_query(request)
        async with desk_for(request, response, write=True, manager=False) as desk:
            test = await notify_prefs.test(desk)
        # Kept first (the app reads the words as the push arrives), then sent.
        cfg = push.config()
        if not test.tokens or cfg is None:
            return TestSent(phones=len(test.tokens), sent=0, ready=cfg is not None)
        fcm = push.Fcm(cfg)
        sent = 0
        async with httpx.AsyncClient(timeout=15, verify=await outbound.trusted()) as client:
            for token in test.tokens:
                sent += await fcm.send(client, token, test.data()) == "sent"
        return TestSent(phones=len(test.tokens), sent=sent, ready=True)

    @router.get("/sounds", response_model=sound_prefs.SoundsView)
    async def sounds_view(request: Request, response: Response) -> sound_prefs.SoundsView:
        no_query(request)
        async with desk_for(request, response, manager=False) as desk:
            return await sound_prefs.view(desk)

    @router.put("/sounds", response_model=sound_prefs.SoundsView)
    async def sounds_save(
        command: sound_prefs.MySoundsCommand, request: Request, response: Response
    ) -> sound_prefs.SoundsView:
        no_query(request)
        async with desk_for(request, response, write=True, manager=False) as desk:
            return await sound_prefs.save_mine(desk, command)

    @router.put("/sounds/team", response_model=sound_prefs.SoundsView)
    async def sounds_team_save(
        command: sound_prefs.TeamSoundsCommand, request: Request, response: Response
    ) -> sound_prefs.SoundsView:
        no_query(request)
        async with desk_for(request, response, write=True) as desk:
            return await sound_prefs.save_team(desk, command)

    @router.get("/layout", response_model=layout_prefs.LayoutView)
    async def layout_view(request: Request, response: Response) -> layout_prefs.LayoutView:
        no_query(request)
        async with desk_for(request, response, manager=False) as desk:
            return await layout_prefs.view(desk)

    @router.put("/layout", response_model=layout_prefs.LayoutView)
    async def layout_save(
        command: layout_prefs.LayoutCommand, request: Request, response: Response
    ) -> layout_prefs.LayoutView:
        no_query(request)
        async with desk_for(request, response, write=True, manager=False) as desk:
            return await layout_prefs.save_mine(desk, command)

    @router.put("/layout/invite", response_model=layout_prefs.LayoutView)
    async def layout_invite_answer(
        command: layout_prefs.InviteCommand, request: Request, response: Response
    ) -> layout_prefs.LayoutView:
        no_query(request)
        async with desk_for(request, response, write=True, manager=False) as desk:
            return await layout_prefs.answer_invite(desk, command)

    @router.put("/settings/layout", response_model=layout_prefs.LayoutView)
    async def layout_team_save(
        command: layout_prefs.TeamLayoutCommand, request: Request, response: Response
    ) -> layout_prefs.LayoutView:
        """The company default: owners and admins only (layout_prefs.save_team checks)."""
        no_query(request)
        async with desk_for(request, response, write=True, manager=False) as desk:
            return await layout_prefs.save_team(desk, command)

    application.include_router(router)
