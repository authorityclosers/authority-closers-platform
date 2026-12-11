"""Connector endpoints for the Sales Xray CRM (/v1/lead-desk).

Google Ads lead forms post to ``/capture/{source_id}/google-ads``. The source is
the CRM's own website-form source (kind ``webhook``) labelled "Google Ads lead
form"; Google's ``google_key`` is that source's key, so no session is needed and
the source key stays the only authority, exactly as for website forms.

Meta Lead Ads live under ``/meta``: a manager connects with Meta, picks Pages and
forms, and Meta's signed webhook brings each new lead (see ``connectors.meta``). A
pull every few minutes reads the same leads, because Meta holds webhooks while an
app is in development mode (see ``connectors.meta_pull``).

Google Ads lead forms can also be connected under ``/google``: Continue with Google,
turn an account on, and Sales Xray writes its own webhook into the account's lead
forms and reads new submissions every 10 minutes (``connectors.google_ads_api``,
``connectors.google_pull``). Each account is a kind ``webhook`` source marked
``config.connector = "google_ads"``, so its leads come in through the same
``/capture/{source_id}/google-ads`` route and key check as a by-hand lead form.
"""

from __future__ import annotations

import asyncio
import json
import logging
import secrets
import time
from collections.abc import AsyncIterator, Callable, Mapping
from contextlib import asynccontextmanager, suppress
from dataclasses import asdict
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Any, Literal
from uuid import UUID, uuid4, uuid5

from fastapi import APIRouter, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse, PlainTextResponse, RedirectResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import cast, func, select
from sqlalchemy.dialects.postgresql import JSONB
from starlette.requests import ClientDisconnect

from ac_platform.audit.service import append_audit_event
from ac_platform.conversation_intelligence.sales_xray_tenants import SALES_XRAY_MEMBER_ROLES
from ac_platform.conversation_intelligence.synthetic_import_models import (
    ConversationSandboxOrganisation,
)
from ac_platform.http.auth import require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.kernel.errors import DomainError
from ac_platform.lead_desk import duplicate_intake
from ac_platform.lead_desk.connectors import (
    app_return,
    google_ads,
    google_files,
    google_pull,
    meta,
    meta_backfill,
    meta_capi,
    meta_pull,
    meta_spend,
    meta_wizard,
    meta_wizard_routing,
    meta_wizard_suggestions,
)
from ac_platform.lead_desk.connectors import google_ads_api as gads
from ac_platform.lead_desk.connectors.app_return import AppComplete, AppCompleted
from ac_platform.lead_desk.contracts import ImportPreview, Reassign
from ac_platform.lead_desk.intake import Intake, token_hash
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadSource
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer, owner_names, person_name
from ac_platform.tenancy.models import Membership, Organisation, Tenant

log = logging.getLogger(__name__)
NO_STORE = {"Cache-Control": "no-store"}
PRIVATE = {"Cache-Control": "private, no-store", "Vary": "Cookie"}
_MAX_BODY = 64 * 1024
_MAX_WEBHOOK = 256 * 1024
_MAX_SOURCES = 20


class MetaForm(BaseModel):
    id: str
    name: str
    status: str
    # How many leads Meta holds for the form (its last 90 days and older), when Meta says.
    leads: int | None = None


class WizardPage(BaseModel):
    page_id: str
    name: str
    picture: str | None = None
    active: bool
    picked_by: str | None = None
    picked_by_you: bool = False
    picked_at: datetime | None = None
    forms: Literal["all"] | list[str]
    form_count: int | None = None
    forms_sending: int = 0
    last_lead_at: datetime | None = None
    leads_7: int = 0
    problem: str | None = None
    routing: meta_wizard_routing.Plan | None = None
    paused_forms: list[str] = Field(default_factory=list)
    paused: bool = False


class WizardPages(BaseModel):
    configured: bool
    hidden: int
    pages: list[WizardPage]


class WizardDelivery(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool


class WizardWaitingLead(BaseModel):
    id: UUID
    revision: int
    name: str
    form_id: str | None = None
    received_at: datetime


class WizardWaiting(BaseModel):
    total: int
    leads: list[WizardWaitingLead]


class WizardAssignWaiting(BaseModel):
    model_config = ConfigDict(extra="forbid")
    person_id: UUID
    command_id: UUID
    leads: dict[UUID, int] = Field(min_length=1, max_length=20)


class WizardForm(meta_wizard.Rollup):
    id: str
    name: str
    status: str
    created_time: datetime | None = None
    questions: list[dict[str, str]]
    group: Literal["suggested", "other", "old"]
    reason: str | None = None
    possible_copy_of: str | None = None
    suggested: bool = False
    confidence: float | None = None
    rank: int | None = None
    explanation: str | None = None
    explanation_pending: bool = False


class MetaBackfill(BaseModel):
    """Bringing in the older leads Meta still keeps (90 days) for one Page."""

    model_config = ConfigDict(populate_by_name=True)
    state: Literal["running", "done", "blocked"]
    created: int
    seen: int
    # Read from Meta and already here: linked to the lead imported earlier, a real
    # repeat (sent again after the lead was made), or this very Meta lead.
    linked: int = 0
    repeat: int = 0
    known: int = 0
    forms: int = 0
    since: str | None = None
    # The older leads asked for: those sent in these days before the Page went on.
    days: int | None = None
    until: str | None = None
    started_at: str | None = Field(default=None, alias="startedAt")
    finished_at: str | None = Field(default=None, alias="finishedAt")
    error: str | None = None


class MetaProblem(BaseModel):
    """Why Meta last refused this Page, and what kind of fix it needs."""

    kind: Literal["token", "permission", "lead_access", "other"]
    text: str
    at: str | None = None


class MetaAccount(BaseModel):
    """The Facebook account a Page was shared through, as Meta names it, and when it was
    first connected here (its first Page's time, for one connected before that was kept)."""

    model_config = ConfigDict(populate_by_name=True)
    id: str | None = None
    name: str
    picture: str | None = None
    connected_at: str | None = Field(default=None, alias="connectedAt")


class MetaAssign(BaseModel):
    """A Page's "Who gets these leads?" (owner, 2 Nov 2026)."""

    model_config = ConfigDict(populate_by_name=True)
    mode: Literal["share", "one", "none"]
    person_id: str | None = Field(default=None, alias="personId")


class AssignPage(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)
    mode: Literal["share", "one", "none"]
    person_id: UUID | None = Field(default=None, alias="personId")


class MetaPage(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    page_id: str = Field(alias="pageId")
    name: str
    active: bool
    account: MetaAccount | None = None
    forms: Literal["all"] | list[str]
    received: int
    last_received_at: str | None = Field(default=None, alias="lastReceivedAt")
    last_pulled_at: str | None = Field(default=None, alias="lastPulledAt")
    # The forms whose leads come in: every form on the Page for "all" (new ones too).
    forms_covered: list[MetaForm] = Field(default_factory=list, alias="formsCovered")
    # Every form on the Page, picked or not, paused and archived ones too.
    forms_on_page: list[MetaForm] = Field(default_factory=list, alias="formsOnPage")
    backfill: MetaBackfill | None = None
    problem: MetaProblem | None = None
    # When it was switched on (only leads sent since come in by themselves).
    connected_at: str | None = Field(default=None, alias="connectedAt")
    # A real form has sent it a lead, not only Meta's testing tool.
    real_leads: bool = Field(default=False, alias="realLeads")
    # Removed by a manager: off and out of the list, until put back.
    removed: bool = False
    # Who gets its new leads: shared between the sellers, one seller, or left for the owner.
    assign: MetaAssign = Field(default_factory=lambda: MetaAssign(mode="share"))


class MetaStatus(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    configured: bool
    pages: list[MetaPage]


class DisconnectMeta(BaseModel):
    """Disconnect Facebook entirely: without confirm, only what would stop is counted."""

    model_config = ConfigDict(extra="forbid")
    confirm: bool = False


class MetaDisconnected(BaseModel):
    """What disconnecting Facebook stops (asked first, done false) or stopped (done true)."""

    model_config = ConfigDict(populate_by_name=True)
    done: bool
    # Facebook accounts and Pages connected here, and the Pages and forms bringing leads.
    accounts: int
    pages: int
    pages_on: int = Field(alias="pagesOn")
    forms_on: int = Field(alias="formsOn")
    # Leads from Facebook already here: they stay, with their history.
    leads_kept: int = Field(alias="leadsKept")
    # Meta took back the workspace's sign-in (false before confirm, when there was none,
    # or when Meta didn't answer: the tokens are dropped here all the same).
    revoked: bool = False
    status: MetaStatus


class ConnectPage(BaseModel):
    model_config = ConfigDict(extra="forbid")
    forms: Literal["all"] | list[str] = Field(default="all", max_length=meta.MAX_FORMS)
    wizard: bool = False
    routing: meta_wizard_routing.Plan | None = None


class Connected(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    page: MetaPage
    # Switching a Page on files no lead from before it (owner, 2 Nov 2026): always 0 now,
    # kept for the apps already installed.
    imported: int
    linked: int = 0


class BackfillPage(BaseModel):
    """Which forms to bring older leads in from (none named: every form the Page takes),
    and how far back before the Page went on: 7, 30 or all 90 days Meta keeps."""

    model_config = ConfigDict(extra="forbid")
    forms: list[str] | None = Field(default=None, max_length=100)
    days: Literal[7, 30, 90] = 90


class OlderCount(BaseModel):
    days: int
    leads: int


class OlderCounts(BaseModel):
    """How many older leads Meta keeps for a Page, before anything is filed: those sent in
    the last 7, 30 and 90 days before it went on (before now, while it is off)."""

    model_config = ConfigDict(populate_by_name=True)
    until: str
    counts: list[OlderCount]
    # Meta held more than were read to count: the numbers are "at least".
    capped: bool = False


class BackfillStarted(BaseModel):
    """The first slice of older leads filed now; the rest follow in the background."""

    model_config = ConfigDict(populate_by_name=True)
    page: MetaPage
    imported: int


class MetaDataset(BaseModel):
    id: str
    name: str


class MetaAdAccount(BaseModel):
    id: str
    name: str


class AdAccountChoice(BaseModel):
    id: str
    name: str
    on: bool


class AdAccountsView(BaseModel):
    """Every ad account the connection can see, and which of them count here."""

    model_config = ConfigDict(populate_by_name=True)
    accounts: list[AdAccountChoice]
    #: False while the workspace never chose: every account counts (the old way).
    chosen: bool


class AdAccountsCommand(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)
    account_ids: list[Annotated[str, Field(pattern=r"^act_[0-9]{5,20}$")]] = Field(
        alias="accountIds", max_length=meta_spend.MAX_ACCOUNTS
    )


class AdAccountsSaved(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    account_ids: list[str] = Field(alias="accountIds")
    removed_rows: int = Field(alias="removedRows")


class MetaDatasets(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    ad_accounts: list[MetaAdAccount] = Field(alias="adAccounts")
    datasets: list[MetaDataset]


class NewDataset(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)
    ad_account_id: str = Field(alias="adAccountId", pattern=r"^act_[0-9]{5,20}$")
    name: str = Field(min_length=1, max_length=60)


class ConversionsCommand(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)
    dataset_id: str = Field(alias="datasetId", pattern=r"^[0-9]{5,20}$")
    dataset_name: str = Field(alias="datasetName", min_length=1, max_length=120)
    on: bool
    events: dict[str, str | None] | None = None
    test_code: str | None = Field(default=None, alias="testCode", max_length=32)


class ConversionEventView(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    id: UUID
    lead_id: UUID = Field(alias="leadId")
    lead_name: str = Field(alias="leadName")
    stage: str
    event_name: str = Field(alias="eventName")
    status: str
    attempts: int
    event_time: datetime = Field(alias="eventTime")
    delivered_at: datetime | None = Field(default=None, alias="deliveredAt")
    error: str | None = None


class SpendCampaignView(BaseModel):
    """One campaign's spend and what each lead from it cost (amounts as decimal text)."""

    model_config = ConfigDict(populate_by_name=True)
    campaign_id: str = Field(alias="campaignId")
    campaign_name: str = Field(alias="campaignName")
    ad_account_id: str = Field(alias="adAccountId")
    currency: str
    spend: str
    impressions: int
    clicks: int
    meta_leads: int = Field(alias="metaLeads")
    leads: int
    won: int
    per_lead: str | None = Field(default=None, alias="perLead")
    per_customer: str | None = Field(default=None, alias="perCustomer")


class SpendTotalView(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    currency: str
    spend: str
    leads: int
    won: int
    per_lead: str | None = Field(default=None, alias="perLead")


class SpendView(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    configured: bool
    connected: bool
    synced_at: datetime | None = Field(default=None, alias="syncedAt")
    error: str | None = None
    accounts: int | None = None
    needs_ads_read: bool = Field(default=False, alias="needsAdsRead")
    start: date
    end: date
    totals: list[SpendTotalView]
    campaigns: list[SpendCampaignView]


class ConversionsView(BaseModel):
    """Lead stages going back to the organisation's Meta dataset, and how it's going."""

    model_config = ConfigDict(populate_by_name=True)
    configured: bool
    connected: bool
    connection_expires_at: str | None = Field(default=None, alias="connectionExpiresAt")
    dataset: MetaDataset | None = None
    on: bool
    events: dict[str, str | None]
    test_code: str | None = Field(default=None, alias="testCode")
    since: str | None = None
    counts: dict[str, int]
    last_delivered_at: str | None = Field(default=None, alias="lastDeliveredAt")
    waiting_on: str | None = Field(default=None, alias="waitingOn")
    # Stage changes that go once they settle (5 minutes), and when the first goes.
    settling: int = 0
    sends_at: str | None = Field(default=None, alias="sendsAt")
    recent: list[ConversionEventView]


class GoogleAccount(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    customer_id: str = Field(alias="customerId")
    name: str
    active: bool
    test: bool
    received: int
    last_received_at: str | None = Field(default=None, alias="lastReceivedAt")
    last_pulled_at: str | None = Field(default=None, alias="lastPulledAt")
    forms: int | None = None
    sending: int | None = None
    other: int | None = None
    failed: int | None = None


class GoogleStatus(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    configured: bool
    accounts: list[GoogleAccount]


class GoogleConnected(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    account: GoogleAccount
    imported: int


class GooglePull(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    account: GoogleAccount
    fetched: int
    created: int
    repeat: int
    known: int
    skipped: int


class PullResult(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    page: MetaPage
    fetched: int
    created: int
    repeat: int
    known: int
    skipped: int


# The Settings → Connected apps cards each connect can come back to (see app_return).
META_CARDS: tuple[str, ...] = ("meta_leads",)
# The last Meta return this workspace finished (state nonce and result): a replay of it
# is answered, not swapped again.
CALLBACK_DONE = "meta_callback_done"
GOOGLE_CARDS: tuple[str, ...] = ("google_ads", google_files.CARD)


def install_connectors_http(application: FastAPI, ctx: RouteContext) -> None:
    router = APIRouter(prefix="/v1/lead-desk", tags=["lead-desk"])
    settings = ctx.settings
    read_actor = getattr(ctx.require_actor, "read_only", ctx.require_actor)

    def app_url(request: Request | None = None) -> str:
        # A provider's redirect comes back to the address the person started on, where their
        # host-only session cookie is (salesxray.in or the old address, 2 Nov 2026). Links
        # kept for later (webhooks, intake) use the canonical address.
        host = request.url.hostname if request is not None else None
        return settings.sales_xray_origin_for(host) or ""

    def same_host(request: Request) -> None:
        if not settings.is_sales_xray_host(request.url.hostname):
            raise HTTPException(404, "Leads are unavailable here.", headers=NO_STORE)

    def meta_config() -> meta.MetaConfig:
        cfg = meta.config()
        if cfg is None:
            raise HTTPException(
                409,
                "Meta isn't set up for Sales Xray yet: AC's Meta app is missing.",
                headers=PRIVATE,
            )
        return cfg

    def callback_url(request: Request) -> str:
        return f"{app_url(request)}/v1/lead-desk/meta/callback"

    # The same workspace rule as the CRM's own routes: a signed-in member of an
    # organisation workspace. ``origin`` is off only for Meta's redirect back, which a
    # browser makes as a top-level navigation; the signed state guards that one.
    @asynccontextmanager
    async def desk_for(
        request: Request, response: Response, *, write: bool = False, origin: bool = True
    ) -> AsyncIterator[LeadDesk]:
        response.headers.update(PRIVATE)
        same_host(request)
        if write and origin:
            try:
                require_safe_origin(request, settings)
            except DomainError:
                raise HTTPException(
                    403, "Use this Sales Xray page to continue.", headers=PRIVATE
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
                sandbox = (
                    await auth.database.scalar(
                        select(ConversationSandboxOrganisation.tenant_id).where(
                            ConversationSandboxOrganisation.tenant_id == tenant_id
                        )
                    )
                ) is not None
                yield LeadDesk(
                    auth.database,
                    Viewer(
                        person_id=actor.person_id,
                        tenant_id=tenant_id,
                        role=row[0],
                        name=person_name(row[1]),
                    ),
                    call_mode="simulated",
                    sandbox=sandbox,
                )
        except DeskError as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None
        except (meta.MetaError, gads.GoogleAdsApiError) as error:
            raise HTTPException(502, str(error), headers=PRIVATE) from None
        except DomainError:
            raise HTTPException(401, "Sign in to see your leads.", headers=PRIVATE) from None

    # ----- Google Ads lead forms ------------------------------------------------------

    @router.post("/capture/{source_id}/google-ads")
    async def google_ads_lead(
        source_id: UUID, request: Request, response: Response
    ) -> dict[str, Any]:
        """Google Ads sends one lead form submission. No cookie, no session."""
        response.headers.update(NO_STORE)
        same_host(request)
        payload = _json_object(await _body(request, _MAX_BODY))
        try:
            token = google_ads.google_key(payload)
            record = google_ads.to_record(payload)
        except google_ads.GoogleAdsError as error:
            raise HTTPException(422, str(error), headers=NO_STORE) from None
        try:
            async with ctx.sessions() as database, database.begin():
                lead_id, outcome = await Intake.capture(
                    database,
                    source_id,
                    token,
                    record,
                    app_url=app_url(),
                    # Google's "Send test data" (owner, 27 Oct 2026): kept apart as test data.
                    test_data=payload.get("is_test") is True,
                    kind="google_ads",
                )
        except DeskError as error:
            raise HTTPException(error.status, str(error), headers=NO_STORE) from None
        return {"received": outcome != "skipped", "outcome": outcome, "lead_id": lead_id}

    # ----- Meta Lead Ads --------------------------------------------------------------

    async def meta_sources(desk: LeadDesk) -> list[LeadSource]:
        return list(
            (
                await desk.db.scalars(
                    select(LeadSource)
                    .where(LeadSource.tenant_id == desk.viewer.tenant_id, LeadSource.kind == "meta")
                    .order_by(LeadSource.created_at)
                )
            ).all()
        )

    def page_view(source: LeadSource, *, real: bool = False) -> MetaPage:
        config = source.config or {}
        forms = config.get("forms", "all")
        forms = forms if forms == "all" or isinstance(forms, list) else "all"
        return MetaPage(
            connected_at=_epoch_iso(meta_backfill.connected_at(config)),
            real_leads=real,
            removed=config.get("removed") is True,
            assign=_assign_view(config),
            page_id=str(config.get("page_id", "")),
            name=str(config.get("page_name") or source.label),
            active=bool(source.active),
            forms=forms,
            received=int(source.received or 0),
            last_received_at=source.last_received_at.isoformat()
            if source.last_received_at
            else None,
            last_pulled_at=_epoch_iso(config.get("last_pulled_at")),
            forms_covered=[
                form
                for form in _covered(config.get("form_list"), forms)
                if meta.wants_page_form(config, form.id)
            ],
            forms_on_page=_covered(config.get("form_list"), "all"),
            account=_account_view(config.get("account")),
            backfill=_backfill_view(meta_backfill.state(config)),
            problem=_problem_view(config.get("last_error")),
        )

    async def page_source(desk: LeadDesk, page_id: str) -> LeadSource:
        for source in await meta_sources(desk):
            config = source.config or {}
            # A Page whose Facebook account was disconnected has no token: not connected.
            if str(config.get("page_id")) == page_id and isinstance(config.get("token"), dict):
                return source
        raise DeskError(
            404, "That Page isn't connected to this workspace. Continue with Meta first."
        )

    @router.get("/meta/wizard/pages", response_model=WizardPages)
    async def wizard_pages(request: Request, response: Response) -> WizardPages:
        async with desk_for(request, response) as desk:
            desk._require_manager()
            sources = await meta_sources(desk)
            visible = [source for source in sources if meta_wizard.visible(source, desk)]
            owners: dict[UUID, UUID] = {}
            for source in visible:
                try:
                    owners[source.id] = UUID(
                        source.config.get("picked_by") or str(source.created_by_person_id)
                    )
                except (TypeError, ValueError):
                    owners[source.id] = source.created_by_person_id
            names = await owner_names(desk.db, owners.values())
            views = [(source, page_view(source)) for source in visible]
            stats = await meta_wizard.history(
                desk, {form.id for _, view in views for form in view.forms_on_page}
            )
            pages = []
            for source, view in views:
                rollups = [stats[form.id] for form in view.forms_on_page if form.id in stats]
                pages.append(
                    WizardPage(
                        page_id=view.page_id,
                        name=view.name,
                        picture=source.config.get("page_picture"),
                        active=view.active,
                        picked_by=names.get(owners[source.id]),
                        picked_by_you=owners[source.id] == desk.viewer.person_id,
                        picked_at=meta_wizard.form_date(_epoch_iso(source.config.get("picked_at")))
                        or meta_wizard.form_date(view.connected_at)
                        or source.created_at,
                        forms=view.forms,
                        form_count=len(view.forms_on_page)
                        if "form_list" in source.config
                        else None,
                        forms_sending=sum(form.status == "ACTIVE" for form in view.forms_covered)
                        if view.active
                        else 0,
                        last_lead_at=max(
                            (row.last_lead_at for row in rollups if row.last_lead_at), default=None
                        ),
                        leads_7=sum(row.leads_7 for row in rollups),
                        problem=view.problem.text if view.problem else None,
                        routing=source.config.get("wizard_routing"),
                        paused_forms=source.config.get("paused_forms", []),
                        paused=bool(source.config.get("wizard_paused")),
                    )
                )
            _, settings = await desk.settings()
            hidden = meta_wizard.hidden_pages(
                settings.get(meta_capi.CONNECTION), str(desk.viewer.person_id)
            )
            return WizardPages(configured=meta.config() is not None, hidden=hidden, pages=pages)

    @router.post("/meta/wizard/pages/{page_id}/forms", response_model=list[WizardForm])
    async def wizard_forms(
        page_id: str, request: Request, response: Response, refresh: bool = False
    ) -> list[WizardForm]:
        cfg = meta_config()
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            source = await page_source(desk, page_id)
            await desk.db.refresh(source, with_for_update=True)
            if not meta_wizard.visible(source, desk):
                raise DeskError(404, "Pick a Page connected to this workspace.")
            now = int(desk.now.timestamp())
            forms = meta_wizard.cached_forms(source.config, now=now)
            if forms is None or refresh:
                token = meta.unseal(cfg.token_key, source.config["token"], page_id=page_id)
                forms = await meta.Graph(cfg).forms(page_id, token)
                source.config = meta_backfill.remember_forms(source.config, forms, now=now)
            stats = await meta_wizard.history(desk, {str(form["id"]) for form in forms})
            copies = meta_wizard.possible_copies(forms)
            result = []
            for form in forms:
                rollup = stats.get(str(form["id"]), meta_wizard.Rollup())
                group, reason = meta_wizard.placement(
                    form, rollup, page_running=source.active, now=desk.now
                )
                copy_of = copies.get(str(form["id"]))
                if copy_of and not rollup.ad_leads_30 and group != "old":
                    group, reason = "other", f"Possible copy of {copy_of}"
                result.append(
                    WizardForm(
                        id=str(form["id"]),
                        name=form["name"],
                        status=form.get("status") or "",
                        created_time=meta_wizard.form_date(form.get("created_time")),
                        questions=form.get("questions") or [],
                        group=group,
                        reason=reason,
                        possible_copy_of=copy_of,
                        **rollup.model_dump(),
                    )
                )
            candidates = [
                {
                    "id": form.id,
                    "name": form.name,
                    "made": form.created_time.isoformat() if form.created_time else None,
                    "ad_leads_30": form.ad_leads_30,
                    "campaign": form.last_campaign,
                    "reason": form.reason,
                }
                for form in result
                if form.group == "suggested"
            ]
            explanations, pending = await meta_wizard_suggestions.offered(desk, source, candidates)
            for view in result:
                if view.group != "suggested":
                    continue
                detail = explanations.get(view.id, {})
                view.suggested = True
                view.confidence = detail.get("confidence")
                view.explanation = detail.get("reason")
                view.rank = detail.get("rank")
                view.explanation_pending = pending
            return result

    @router.get("/meta/status", response_model=MetaStatus, response_model_by_alias=True)
    async def meta_status(request: Request, response: Response) -> MetaStatus:
        async with desk_for(request, response) as desk:
            desk._require_manager()
            return await status_view(desk)

    async def status_view(desk: LeadDesk) -> MetaStatus:
        """Every connected Page (a disconnected account's are gone), each saying whether a
        real form has sent it a lead, and when its Facebook account was first connected."""
        sources = [
            source
            for source in await meta_sources(desk)
            if isinstance((source.config or {}).get("token"), dict)
        ]
        labels = {source.label for source in sources}
        real = (
            set(
                (
                    await desk.db.scalars(
                        select(Lead.source_label)
                        .where(
                            Lead.tenant_id == desk.viewer.tenant_id,
                            Lead.source == "meta",
                            Lead.test_data.is_(False),
                            Lead.source_label.in_(labels),
                        )
                        .distinct()
                    )
                ).all()
            )
            if labels
            else set()
        )
        first: dict[str, datetime] = {}
        for source in sources:
            key = _account_id(source.config or {})
            first[key] = min(first.get(key, source.created_at), source.created_at)
        pages = []
        for source in sources:
            page = page_view(source, real=source.label in real)
            if page.account is not None and page.account.connected_at is None:
                page.account.connected_at = first[_account_id(source.config or {})].isoformat()
            pages.append(page)
        return MetaStatus(configured=meta.config() is not None, pages=pages)

    # ----- Connect from the Sales Xray app (system browser; see app_return) ----------

    def app_challenge(value: str | None) -> str | None:
        if value is None:
            return None
        if not app_return.CHALLENGE.fullmatch(value):
            raise HTTPException(422, "Start again from the Sales Xray app.", headers=PRIVATE)
        return value

    def started(url: str, reply: str | None) -> Response:
        """The provider's sign-in: a redirect for a browser, or JSON for the app's page."""
        if reply == "json":
            return JSONResponse({"url": url}, headers=PRIVATE)
        return RedirectResponse(url, status_code=303, headers=PRIVATE)

    def back_card(return_to: str | None, card: str | None, allowed: tuple[str, ...]) -> str | None:
        """A connect started from Settings → Connected apps comes back to its card."""
        try:
            return app_return.settings_card(return_to, card, allowed=allowed)
        except ValueError:
            raise HTTPException(422, "Start again from Settings.", headers=PRIVATE) from None

    def returning(body: Callable[[], dict[str, Any]], allowed: tuple[str, ...]) -> str | None:
        try:
            return app_return.card_of(body(), allowed)
        except (meta.MetaError, gads.GoogleAdsApiError):
            return None

    def from_app(body: Callable[[], dict[str, Any]]) -> bool:
        try:
            return bool(body().get("a"))
        except (meta.MetaError, gads.GoogleAdsApiError):
            return False

    def hand_off(
        provider: app_return.Provider, key: bytes, request: Request, *, hub_sources: bool = False
    ) -> Response:
        """The provider came back in the phone's browser: hand the result to the app."""
        params = request.query_params
        if params.get("error"):
            return app_return.return_page(provider, result="cancelled", hub_sources=hub_sources)
        code, state = params.get("code", ""), params.get("state", "")
        if not code:
            return app_return.return_page(provider, result="failed", hub_sources=hub_sources)
        return app_return.return_page(
            provider,
            handoff=app_return.seal(key, provider=provider, code=code[:2048], state=state),
            hub_sources=hub_sources,
        )

    def handed_off(
        key: bytes, command: AppComplete, provider: app_return.Provider
    ) -> tuple[str, str]:
        try:
            return app_return.open_(key, command.handoff, provider=provider)
        except app_return.HandoffError as error:
            raise DeskError(422, str(error)) from None

    def check_verifier(body: dict[str, Any], verifier: str) -> None:
        if not app_return.answers(body.get("a"), verifier):
            raise DeskError(403, "That didn't come from this app. Connect again.")

    @router.get("/meta/connect-sources", response_model=None)
    @router.get("/meta/connect-another", response_model=None)
    @router.get("/meta/connect", response_model=None)
    async def meta_connect(
        request: Request,
        response: Response,
        app_challenge_value: str | None = Query(default=None, alias="app_challenge"),
        reply: str | None = Query(default=None, alias="format"),
        return_to: str | None = Query(default=None),
        card: str | None = Query(default=None),
        switch: bool = Query(default=False),
        wizard: bool = Query(default=False),
    ) -> Response:
        cfg = meta_config()
        challenge = app_challenge(app_challenge_value)
        settings_card = back_card(return_to, card, META_CARDS)
        async with desk_for(request, response) as desk:
            desk._require_manager()
            state = meta.make_state(
                cfg.app_secret,
                tenant_id=desk.viewer.tenant_id,
                person_id=desk.viewer.person_id,
                app_challenge=challenge,
                card=settings_card,
                hub_sources=request.url.path.endswith(("/connect-sources", "/connect-another")),
                wizard=wizard and challenge is None,
            )
        return started(
            meta.dialog_url(
                cfg,
                redirect_uri=callback_url(request),
                state=state,
                switch=switch or request.url.path.endswith("/connect-another"),
            ),
            reply,
        )

    @router.get("/meta/callback", response_model=None)
    async def meta_callback(request: Request, response: Response) -> Response:
        cfg = meta_config()
        state = request.query_params.get("state", "")
        if from_app(lambda: meta.peek_state(cfg.app_secret, state)):
            return hand_off(
                "meta",
                cfg.token_key,
                request,
                hub_sources=meta.peek_state(cfg.app_secret, state).get("hs") is True,
            )
        card = returning(lambda: meta.peek_state(cfg.app_secret, state), META_CARDS)
        try:
            state_body = meta.peek_state(cfg.app_secret, state)
        except meta.MetaError:
            state_body = {}
        hub_sources = state_body.get("hs") is True
        wizard = state_body.get("w") is True
        back_path = "/organisation?tab=leads&part=sources" if hub_sources else "/leads?tab=sources"
        back = f"{app_url(request)}{back_path}"

        def done(outcome: str) -> Response:
            if wizard:
                return RedirectResponse(
                    f"{app_url(request)}/connect-leads/meta/page?meta={outcome}",
                    status_code=303,
                    headers=PRIVATE,
                )
            url = (
                app_return.settings_url(app_url(request), card, outcome)
                if card
                else f"{back}&meta={outcome}"
            )
            return RedirectResponse(url, status_code=303, headers=PRIVATE)

        if request.query_params.get("error"):
            return done("cancelled")
        code = request.query_params.get("code", "")
        if not code or not state:
            return done("failed")
        async with desk_for(request, response, write=True, origin=False) as desk:
            desk._require_manager()
            try:
                body = meta.read_state(
                    cfg.app_secret,
                    state,
                    tenant_id=desk.viewer.tenant_id,
                    person_id=desk.viewer.person_id,
                )
            except meta.MetaError:
                return done("failed")
            # A browser can deliver one Meta return twice (a worker or a double
            # navigation); Meta's code works once. The settings row is locked first, so
            # the second return waits for the first, then answers with the first's result
            # instead of swapping the spent code (which was a 502 after a good connect).
            row = await lead_settings(desk)
            nonce = str(body.get("n") or "")
            seen = (row.config or {}).get(CALLBACK_DONE)
            if nonce and isinstance(seen, dict) and seen.get("n") == nonce:
                return done(str(seen.get("result") or "connected"))
            try:
                found = await finish_meta(desk, cfg, code, callback_url(request), wizard=wizard)
            except meta.MetaError:
                if wizard:
                    return done("failed")
                # Meta refused the swap: never a 502 page. If this workspace already has
                # its Facebook connection (an earlier return finished it), show that.
                connected = bool((row.config or {}).get(meta_capi.CONNECTION)) or any(
                    "disconnected_at" not in (source.config or {})
                    for source in await meta_sources(desk)
                )
                return done("connected" if connected else "failed")
            if nonce:
                row.config = {**(row.config or {}), CALLBACK_DONE: {"n": nonce, "result": found}}
        return done(found)

    @router.post("/meta/app-complete", response_model=AppCompleted)
    async def meta_app_complete(
        command: AppComplete, request: Request, response: Response
    ) -> AppCompleted:
        """The app is back from Meta: finish the Connect on this person's own session."""
        cfg = meta_config()
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            code, state = handed_off(cfg.token_key, command, "meta")
            try:
                body = meta.read_state(
                    cfg.app_secret,
                    state,
                    tenant_id=desk.viewer.tenant_id,
                    person_id=desk.viewer.person_id,
                )
            except meta.MetaError as error:
                raise DeskError(403, str(error)) from None
            check_verifier(body, command.verifier)
            return AppCompleted(result=await finish_meta(desk, cfg, code, callback_url(request)))

    async def finish_meta(
        desk: LeadDesk, cfg: meta.MetaConfig, code: str, redirect_uri: str, *, wizard: bool = False
    ) -> str:
        """Swap Meta's code, keep the organisation's connection and its Pages (off)."""
        graph = meta.Graph(cfg)
        user = await graph.user_token(code=code, redirect_uri=redirect_uri)
        pages = await graph.pages(user.token)
        if wizard:
            pages = meta_wizard.scope_grants(pages, await graph.token_permissions(user.token))
            if not pages:
                return "nopages"
        # Who shared these Pages: each Page shows the account it came through, so a team
        # with several Facebook accounts sees which is which (bug report #8).
        account = await graph.me(user.token)
        # The organisation's own connection, sealed to it: it lists and writes the
        # datasets that lead stages go back to (Conversions API for CRM).
        row = await lead_settings(desk)
        row.config = {
            **(row.config or {}),
            meta_capi.CONNECTION: {
                "token": meta.seal(
                    cfg.token_key,
                    user.token,
                    page_id=meta_capi.connection_bound(desk.viewer.tenant_id),
                ),
                "expires_at": user.expires_at,
                "by": str(desk.viewer.person_id),
                "at": int(time.time()),
                # Whose it is, so disconnecting that Facebook account drops it too.
                **({"account": str(account["id"])} if account.get("id") else {}),
            },
        }
        now = int(time.time())

        def shared_by(prior: object) -> dict[str, Any]:
            """The account, keeping when it was first connected here (owner, 2 Nov 2026)."""
            kept = None
            if isinstance(prior, dict) and prior.get("id") == account.get("id"):
                kept = prior.get("at")
            return {**account, "at": kept or now}

        existing = {str((s.config or {}).get("page_id")): s for s in await meta_sources(desk)}
        count = int(
            await desk.db.scalar(
                select(func.count()).where(LeadSource.tenant_id == desk.viewer.tenant_id)
            )
            or 0
        )
        wizard_fields = (
            {
                "wizard_candidate": {
                    "by": str(desk.viewer.person_id),
                    "until": now + meta_wizard.CANDIDATE_SECONDS,
                }
            }
            if wizard
            else {}
        )
        saved = 0
        hidden = 0
        for page in pages:
            source = existing.get(page["id"])
            if wizard and await page_on_elsewhere(page["id"], source.id if source else None):
                hidden += 1
                continue
            if wizard and source is not None and source.config.get("removed") is True:
                continue
            sealed = meta.seal(cfg.token_key, page["token"], page_id=page["id"])
            saved += 1
            if source is not None:
                source.config = {
                    # Connected again: a disconnected account's Page is back, off.
                    **{k: v for k, v in (source.config or {}).items() if k != "disconnected_at"},
                    "page_name": page["name"],
                    "page_picture": page.get("picture"),
                    "token": sealed,
                    **(wizard_fields if not source.active else {}),
                    **(
                        {"account": shared_by((source.config or {}).get("account"))}
                        if account
                        else {}
                    ),
                }
                source.label = f"Meta · {page['name']}"[:120]
                source.updated_at = desk.now
                continue
            if count >= _MAX_SOURCES:
                break
            count += 1
            desk.db.add(
                LeadSource(
                    id=uuid4(),
                    tenant_id=desk.viewer.tenant_id,
                    kind="meta",
                    label=f"Meta · {page['name']}"[:120],
                    token_sha256=None,
                    config={
                        "page_id": page["id"],
                        "page_name": page["name"],
                        "page_picture": page.get("picture"),
                        "token": sealed,
                        "forms": "all",
                        **wizard_fields,
                        **({"account": shared_by(None)} if account else {}),
                    },
                    active=False,
                    received=0,
                    created_by_person_id=desk.viewer.person_id,
                    created_at=desk.now,
                    updated_at=desk.now,
                )
            )
        if wizard:
            row.config = {
                **row.config,
                meta_capi.CONNECTION: {**row.config[meta_capi.CONNECTION], "hidden_pages": hidden},
            }
        await desk.db.flush()
        return "connected" if (saved if wizard else pages) else "nopages"

    # ----- lead stages back to Meta (Conversions API for CRM) -------------------------

    async def lead_settings(desk: LeadDesk) -> LeadDeskSettings:
        """The workspace's Lead Desk settings row, locked; made when missing. Writing
        the Meta parts never moves the revision (not the team settings form)."""
        row = await desk.db.get(LeadDeskSettings, desk.viewer.tenant_id, with_for_update=True)
        if row is None:
            row = LeadDeskSettings(
                tenant_id=desk.viewer.tenant_id,
                revision=1,
                config={},
                updated_by_person_id=None,
                updated_at=desk.now,
            )
            desk.db.add(row)
        return row

    def connection(desk: LeadDesk, row: LeadDeskSettings | None, cfg: meta.MetaConfig) -> str:
        token = (
            meta_capi.connection_token(row.config or {}, cfg, desk.viewer.tenant_id)
            if row is not None
            else None
        )
        if token is None:
            raise DeskError(409, "Continue with Meta again, so Sales Xray can see your datasets.")
        return token

    async def conversions_view(desk: LeadDesk) -> ConversionsView:
        row = await desk.db.get(LeadDeskSettings, desk.viewer.tenant_id)
        config = (row.config if row is not None else None) or {}
        cfg = meta.config()
        chosen = meta_capi.read_settings(config)
        box = config.get(meta_capi.CONNECTION)
        facts = await meta_capi.summary(desk.db, desk.viewer.tenant_id, desk.now, settings=chosen)
        return ConversionsView(
            configured=cfg is not None,
            connected=cfg is not None
            and meta_capi.connection_token(config, cfg, desk.viewer.tenant_id) is not None,
            connection_expires_at=_epoch_iso(box.get("expires_at"))
            if isinstance(box, dict)
            else None,
            dataset=MetaDataset(id=chosen.dataset_id, name=chosen.dataset_name) if chosen else None,
            on=bool(chosen and chosen.on),
            events=chosen.events if chosen else dict(meta_capi.DEFAULT_EVENTS),
            test_code=chosen.test_code if chosen else None,
            since=_epoch_iso(chosen.since) if chosen else None,
            counts=facts["counts"],
            last_delivered_at=facts["last_delivered_at"].isoformat()
            if facts["last_delivered_at"]
            else None,
            waiting_on=_waiting_words(facts["waiting_on"]),
            settling=facts["settling"],
            sends_at=facts["sends_at"].isoformat() if facts["sends_at"] else None,
            recent=[ConversionEventView(**item) for item in facts["recent"]],
        )

    @router.get("/meta/conversions", response_model=ConversionsView, response_model_by_alias=True)
    async def meta_conversions(request: Request, response: Response) -> ConversionsView:
        async with desk_for(request, response) as desk:
            desk._require_manager()
            return await conversions_view(desk)

    # ----- ad spend per campaign (Marketing API, ads_read) ------------------------------

    def money(value: Any) -> str | None:
        return f"{value:.2f}" if value is not None else None

    async def spend_view(desk: LeadDesk, days: int) -> SpendView:
        end = desk.now.date()
        start = end - timedelta(days=days - 1)
        row = await desk.db.get(LeadDeskSettings, desk.viewer.tenant_id)
        state = meta_spend.sync_state((row.config if row else None) or {})
        campaigns = await meta_spend.report(desk.db, desk.viewer.tenant_id, start=start, end=end)
        return SpendView(
            configured=meta.config() is not None,
            connected=state["connected"],
            synced_at=state["synced_at"],
            error=state["error"],
            accounts=state["accounts"],
            needs_ads_read=state["needs_ads_read"],
            start=start,
            end=end,
            totals=[
                SpendTotalView(
                    currency=currency,
                    spend=money(bucket["spend"]) or "0.00",
                    leads=bucket["leads"],
                    won=bucket["won"],
                    per_lead=money(bucket["per_lead"]),
                )
                for currency, bucket in meta_spend.totals(campaigns).items()
            ],
            campaigns=[
                SpendCampaignView(
                    campaign_id=item.campaign_id,
                    campaign_name=item.campaign_name,
                    ad_account_id=item.ad_account_id,
                    currency=item.currency,
                    spend=money(item.spend) or "0.00",
                    impressions=item.impressions,
                    clicks=item.clicks,
                    meta_leads=item.meta_leads,
                    leads=item.leads,
                    won=item.won,
                    per_lead=money(item.per_lead),
                    per_customer=money(item.per_customer),
                )
                for item in campaigns[:200]
            ],
        )

    @router.get("/meta/spend", response_model=SpendView, response_model_by_alias=True)
    async def meta_spend_report(
        request: Request, response: Response, days: int = Query(default=30, ge=1, le=92)
    ) -> SpendView:
        """What each Meta campaign spent and what each lead from it cost (managers)."""
        async with desk_for(request, response) as desk:
            desk._require_manager()
            return await spend_view(desk, days)

    @router.post("/meta/spend/refresh", response_model=SpendView, response_model_by_alias=True)
    async def meta_spend_refresh(
        request: Request, response: Response, days: int = Query(default=30, ge=1, le=92)
    ) -> SpendView:
        """Read the spend from Meta now (the last 30 days), then show it."""
        cfg = meta_config()
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            tenant_id = desk.viewer.tenant_id
        # Meta is asked with no transaction of this request open.
        await meta_spend.tick(
            ctx.sessions, cfg, meta.Graph(cfg), now=datetime.now(UTC), only=tenant_id
        )
        async with desk_for(request, response) as desk:
            return await spend_view(desk, days)

    @router.get("/meta/ad-accounts", response_model=AdAccountsView, response_model_by_alias=True)
    async def meta_ad_accounts(request: Request, response: Response) -> AdAccountsView:
        """The ad accounts the connection can see, and which of them the spend counts."""
        cfg = meta_config()
        async with desk_for(request, response) as desk:
            desk._require_manager()
            row = await desk.db.get(LeadDeskSettings, desk.viewer.tenant_id)
            token = connection(desk, row, cfg)
            chosen = meta_spend.chosen_accounts((row.config if row else None) or {})
        # Meta is asked with no transaction of this request open.
        shared = (await meta.Graph(cfg).ad_accounts(token))[: meta_spend.MAX_ACCOUNTS]
        return AdAccountsView(
            accounts=[
                AdAccountChoice(
                    id=item["id"], name=item["name"], on=chosen is None or item["id"] in chosen
                )
                for item in shared
            ],
            chosen=chosen is not None,
        )

    @router.put("/meta/ad-accounts", response_model=AdAccountsSaved, response_model_by_alias=True)
    async def meta_save_ad_accounts(
        command: AdAccountsCommand, request: Request, response: Response
    ) -> AdAccountsSaved:
        """Choose which ad accounts count. The spend already stored for an account that
        is left out is removed in the same transaction, so the numbers drop at once."""
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            row = await lead_settings(desk)
            chosen = meta_spend.save_choice(row, command.account_ids)
            removed = await meta_spend.drop_unchosen(desk.db, desk.viewer.tenant_id, chosen)
            await desk.db.flush()
            return AdAccountsSaved(account_ids=chosen, removed_rows=removed)

    @router.get("/meta/datasets", response_model=MetaDatasets, response_model_by_alias=True)
    async def meta_datasets(request: Request, response: Response) -> MetaDatasets:
        """The datasets and ad accounts the organisation shared when it connected."""
        cfg = meta_config()
        async with desk_for(request, response) as desk:
            desk._require_manager()
            token = connection(
                desk, await desk.db.get(LeadDeskSettings, desk.viewer.tenant_id), cfg
            )
            graph = meta.Graph(cfg)
            return MetaDatasets(
                ad_accounts=[MetaAdAccount(**item) for item in await graph.ad_accounts(token)],
                datasets=[MetaDataset(**item) for item in await graph.datasets(token)],
            )

    @router.post("/meta/datasets", response_model=MetaDataset, status_code=201)
    async def meta_new_dataset(
        command: NewDataset, request: Request, response: Response
    ) -> MetaDataset:
        """A new dataset in one of the organisation's ad accounts."""
        cfg = meta_config()
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            token = connection(
                desk, await desk.db.get(LeadDeskSettings, desk.viewer.tenant_id), cfg
            )
            made = await meta.Graph(cfg).create_dataset(
                token, ad_account_id=command.ad_account_id, name=command.name.strip()
            )
            return MetaDataset(**made)

    @router.put("/meta/conversions", response_model=ConversionsView, response_model_by_alias=True)
    async def meta_save_conversions(
        command: ConversionsCommand, request: Request, response: Response
    ) -> ConversionsView:
        """Pick the dataset, name each stage's event, switch sending on or off."""
        meta_config()
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            row = await lead_settings(desk)
            try:
                row.config = meta_capi.saved(
                    row.config or {},
                    dataset_id=command.dataset_id,
                    dataset_name=command.dataset_name,
                    on=command.on,
                    events=command.events,
                    test_code=command.test_code or None,
                    now=int(time.time()),
                    by=desk.viewer.person_id,
                )
            except meta_capi.ConversionsError as error:
                raise DeskError(422, str(error)) from None
            await desk.db.flush()
            return await conversions_view(desk)

    @router.post(
        "/meta/conversions/{conversion_id}/retry",
        response_model=ConversionsView,
        response_model_by_alias=True,
    )
    async def meta_retry_conversion(
        conversion_id: UUID, request: Request, response: Response
    ) -> ConversionsView:
        """Send an event Meta refused once more, while it is under 7 days old."""
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            if not await meta_capi.retry(desk.db, desk.viewer.tenant_id, conversion_id, desk.now):
                raise DeskError(
                    409, "That event can't be sent again: it went already, or is too old."
                )
            await desk.db.flush()
            return await conversions_view(desk)

    @router.get("/meta/pages/{page_id}/forms", response_model=list[MetaForm])
    async def meta_forms(page_id: str, request: Request, response: Response) -> list[MetaForm]:
        cfg = meta_config()
        async with desk_for(request, response) as desk:
            desk._require_manager()
            source = await page_source(desk, page_id)
            token = meta.unseal(cfg.token_key, source.config["token"], page_id=page_id)
            return [MetaForm(**form) for form in await meta.Graph(cfg).forms(page_id, token)]

    @router.get("/meta/wizard/pages/{page_id}/forms/{form_id}/verify")
    async def wizard_verify(
        page_id: str, form_id: str, request: Request, response: Response
    ) -> dict[str, Any]:
        cfg = meta_config()
        async with desk_for(request, response) as desk:
            desk._require_manager()
            source = await page_source(desk, page_id)
            if not meta_wizard.visible(source, desk):
                raise DeskError(404, "Pick a Page connected to this workspace.")
            token = meta.unseal(cfg.token_key, source.config["token"], page_id=page_id)
            graph = meta.Graph(cfg)
            listed = await graph.forms(page_id, token)
            if not any(form["id"] == form_id for form in listed):
                raise DeskError(404, "This form isn't on the Page.")
            await graph.require_lead_access(page_id, token)
            subscribed = await graph.lead_subscribed(page_id, token) if source.active else False
            stats = await meta_wizard.history(desk, {form_id})
            return {
                "subscribed": subscribed,
                "last_lead_at": stats.get(form_id, meta_wizard.Rollup()).last_lead_at,
            }

    @router.get("/meta/wizard/pages/{page_id}/waiting", response_model=WizardWaiting)
    async def wizard_waiting(page_id: str, request: Request, response: Response) -> WizardWaiting:
        async with desk_for(request, response) as desk:
            desk._require_manager()
            source = await page_source(desk, page_id)
            if not source.active or not meta_wizard.visible(source, desk):
                raise DeskError(404, "Pick an active Page in this workspace.")
            query = meta_wizard.waiting_leads(desk.tenant_id, page_id)
            arrived = func.coalesce(Lead.received_at, Lead.created_at)
            leads = await desk.db.scalars(query.order_by(arrived.desc(), Lead.id).limit(20))
            total = await desk.db.scalar(select(func.count()).select_from(query.subquery()))
            return WizardWaiting(
                total=total or 0,
                leads=[
                    WizardWaitingLead(
                        id=lead.id,
                        revision=lead.revision,
                        name=lead.name,
                        form_id=lead.payload["meta"].get("form_id"),
                        received_at=lead.received_at or lead.created_at,
                    )
                    for lead in leads
                ],
            )

    @router.post("/meta/wizard/pages/{page_id}/waiting")
    async def wizard_assign_waiting(
        page_id: str, command: WizardAssignWaiting, request: Request, response: Response
    ) -> dict[str, int]:
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            source = await page_source(desk, page_id)
            if not source.active or not meta_wizard.visible(source, desk):
                raise DeskError(404, "Pick an active Page in this workspace.")
            query = meta_wizard.waiting_leads(desk.tenant_id, page_id)
            locked = set(
                await desk.db.scalars(
                    query.with_only_columns(Lead.id)
                    .where(Lead.id.in_(command.leads))
                    .order_by(Lead.id)
                    .with_for_update()
                )
            )
            for lead_id, revision in sorted(command.leads.items()):
                one = uuid5(command.command_id, str(lead_id))
                if lead_id not in locked and await desk._command_seen(one) is None:
                    raise DeskError(409, "These leads changed. Review the list again.")
                await desk.reassign(
                    lead_id,
                    Reassign(
                        command_id=one, person_id=command.person_id, expected_revision=revision
                    ),
                )
            return {"assigned": len(command.leads)}

    @router.post("/meta/wizard/pages/{page_id}/delivery")
    async def wizard_page_delivery(
        page_id: str, command: WizardDelivery, request: Request, response: Response
    ) -> WizardDelivery:
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            source = await page_source(desk, page_id)
            await desk.db.refresh(source, with_for_update=True)
            if not source.active or not meta_wizard.visible(source, desk):
                raise DeskError(404, "Pick an active Page in this workspace.")
            source.config = {**source.config, "wizard_paused": not command.enabled}
            source.updated_at = desk.now
            await desk.db.flush()
            return command

    @router.post("/meta/wizard/pages/{page_id}/forms/{form_id}/delivery")
    async def wizard_delivery(
        page_id: str, form_id: str, command: WizardDelivery, request: Request, response: Response
    ) -> dict[str, Any]:
        cfg = meta_config()
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            source = await page_source(desk, page_id)
            await desk.db.refresh(source, with_for_update=True)
            if not source.active or not meta_wizard.visible(source, desk):
                raise DeskError(404, "Pick an active Page in this workspace.")
            token = meta.unseal(cfg.token_key, source.config["token"], page_id=page_id)
            listed = await meta.Graph(cfg).forms(page_id, token)
            row = next((form for form in listed if form["id"] == form_id), None)
            if row is None or (command.enabled and row.get("status") != "ACTIVE"):
                raise DeskError(422, "Choose an active form from this Page.")
            config = meta_wizard.delivery(source.config, form_id, enabled=command.enabled)
            source.config = meta_backfill.remember_forms(
                config, listed, now=int(desk.now.timestamp())
            )
            source.updated_at = desk.now
            await desk.db.flush()
            return {"enabled": command.enabled}

    @router.get(
        "/meta/pages/{page_id}/older", response_model=OlderCounts, response_model_by_alias=True
    )
    async def meta_older_count(
        page_id: str,
        request: Request,
        response: Response,
        forms: str | None = Query(default=None, max_length=2000),
    ) -> OlderCounts:
        """How many older leads there are to bring in, read from Meta (only when each was
        sent) before anything is filed: the forms named (comma-separated), else the forms
        the Page takes, else every form on it."""
        cfg = meta_config()
        async with desk_for(request, response) as desk:
            desk._require_manager()
            source = await page_source(desk, page_id)
            config = dict(source.config or {})
            token = meta.unseal(cfg.token_key, config["token"], page_id=page_id)
            graph = meta.Graph(cfg)
            picked = [form for form in (forms or "").split(",") if form][:100]
            taken = config.get("forms", "all")
            if picked:
                form_ids = picked
            elif isinstance(taken, list) and taken:
                form_ids = [str(form) for form in taken]
            else:
                form_ids = [str(form["id"]) for form in await graph.forms(page_id, token)]
            connected = meta_backfill.connected_at(config) if source.active else None
            until = connected or int(time.time())
            read = await graph.lead_times(
                form_ids, token, since=until - max(meta.OLDER_DAYS) * 86400
            )
        sent = [at for at in read if at < until]
        return OlderCounts(
            until=_epoch_iso(until) or "",
            counts=[
                OlderCount(days=days, leads=sum(at >= until - days * 86400 for at in sent))
                for days in meta.OLDER_DAYS
            ],
            capped=len(read) >= meta.COUNT_MAX,
        )

    @router.post("/meta/pages/{page_id}", response_model=Connected, response_model_by_alias=True)
    async def meta_connect_page(
        page_id: str, command: ConnectPage, request: Request, response: Response
    ) -> Connected:
        cfg = meta_config()
        # Before Meta is asked to send leads: one sent while this request runs is new.
        now = int(time.time())
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            if command.routing and not command.wizard:
                raise DeskError(422, "Save the Page plan in Connect leads.")
            if command.routing:
                # Lock in the same order as the Facebook callback (settings then Page).
                await desk.db.get(LeadDeskSettings, desk.tenant_id, with_for_update=True)
            if command.wizard:
                await desk.db.execute(
                    select(
                        func.pg_advisory_xact_lock(func.hashtextextended(f"meta-page:{page_id}", 0))
                    )
                )
            source = await page_source(desk, page_id)
            await desk.db.refresh(source, with_for_update=True)
            if command.wizard and not meta_wizard.visible(source, desk):
                raise DeskError(404, "Pick a Page connected to this workspace.")
            if command.wizard and await page_on_elsewhere(page_id, source.id):
                raise DeskError(409, "This Page is already sending leads to another workspace.")
            # "all" (the default) reads every form on the Page each time, so a form made
            # later comes in by itself; a list keeps to the forms picked.
            forms = (
                command.forms
                if command.forms == "all"
                else [str(f)[:40] for f in command.forms][: meta.MAX_FORMS]
            )
            plan = command.routing.model_dump(mode="json") if command.routing else None
            if (
                command.wizard
                and source.active
                and meta_wizard.same_forms(source.config.get("forms"), forms)
                and (not plan or not source.config.get("paused_forms"))
                and not source.config.get("wizard_paused")
                and (plan is None or source.config.get("wizard_routing") == plan)
            ):
                return Connected(page=page_view(source), imported=0)
            token = meta.unseal(cfg.token_key, source.config["token"], page_id=page_id)
            graph = meta.Graph(cfg)
            await graph.require_lead_access(page_id, token)
            if not command.wizard:
                await graph.subscribe(page_id, token)
            listed = await graph.forms(page_id, token)
            if (
                command.wizard
                and isinstance(forms, list)
                and meta_wizard.duplicates_or_inactive(forms, listed)
            ):
                raise DeskError(422, "Choose active forms from this Page and try again.")
            before = {**source.config, "forms": forms}
            if command.wizard:
                before.pop("wizard_paused", None)
            if command.routing:
                rules = await meta_wizard_routing.apply(desk, source, command.routing, forms)
                before.pop(meta_backfill.ASSIGN, None)
                before.pop("paused_forms", None)
                before["wizard_rules"] = rules
                before["wizard_routing"] = plan
            if command.wizard and not source.active:
                await graph.subscribe(page_id, token)
            config = meta_backfill.remember_forms(before, listed, now=now)
            if not source.active:
                # Switched on: only leads sent from now on come in (owner, 2 Nov 2026).
                # Nothing older is filed and no older leads start: a manager brings
                # those in on purpose ("Bring in older leads"). Changing the forms of a
                # Page that is on keeps its time, so no lead waiting for the pull is lost.
                config = {
                    **{
                        k: v
                        for k, v in config.items()
                        if k not in {"last_error", meta_backfill.KEY, "removed", "wizard_candidate"}
                    },
                    meta_backfill.CONNECTED: now,
                    "last_pulled_at": now,
                    "picked_by": str(desk.viewer.person_id),
                    "picked_at": now,
                }
            source.config = config
            source.active = True
            source.updated_at = desk.now
            await desk.db.flush()
            return Connected(page=page_view(source), imported=0)

    @router.post(
        "/meta/pages/{page_id}/backfill",
        response_model=BackfillStarted,
        response_model_by_alias=True,
    )
    async def meta_backfill_page(
        page_id: str, request: Request, response: Response, command: BackfillPage | None = None
    ) -> BackfillStarted:
        """Bring in this Page's older leads: those sent in the 7, 30 or 90 days before it
        went on, from every form it takes or from the forms named (paused and archived ones
        too), as older enquiries on Cold. Leads already here are linked or skipped; the
        first slice is filed now and the rest in the background."""
        cfg = meta_config()
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            source = await page_source(desk, page_id)
            if not source.active:
                raise DeskError(409, "Turn this Page on first.")
            await desk.db.refresh(source, with_for_update=True)
            token = meta.unseal(cfg.token_key, source.config["token"], page_id=page_id)
            graph = meta.Graph(cfg)
            await graph.require_lead_access(page_id, token)
            forms = source.config.get("forms", "all")
            listed = await graph.forms(page_id, token)
            form_ids = (
                [form["id"] for form in listed]
                if forms == "all" or not isinstance(forms, list)
                else [str(form) for form in forms]
            )
            if command is not None and command.forms:
                # The forms the manager picked, whether or not the Page takes them live.
                on_page = {str(form["id"]) for form in listed}
                form_ids = [form for form in dict.fromkeys(command.forms) if form in on_page]
                if not form_ids:
                    raise DeskError(422, "Those forms aren't on this Page any more.")
            now = int(time.time())
            source.config = meta_backfill.begin(
                meta_backfill.remember_forms(source.config, listed),
                form_ids=form_ids,
                now=now,
                days=command.days if command is not None else meta.BACKFILL_DAYS,
            )
            ads = await meta_capi.ads_token(desk.db, cfg, desk.viewer.tenant_id)
            imported = await meta_backfill.step(desk, source, graph, cfg, now=now, ads_token=ads)
            source.updated_at = desk.now
            await desk.db.flush()
            return BackfillStarted(page=page_view(source), imported=imported)

    async def page_on_elsewhere(page_id: str, source_id: UUID | None) -> bool:
        """Another source that is on, in this workspace or another, still takes this Page.

        Meta keeps one lead subscription per Page and app, so telling Meta to stop would
        stop theirs too. On 2 Nov 2026 Wise Life switched off its copy of iSolar's Page;
        the iSolar workspace's webhook went quiet and its leads waited for the ten-minute
        pull for two weeks."""
        async with ctx.sessions() as database:
            other = await database.scalar(
                select(LeadSource.id)
                .where(
                    LeadSource.kind == "meta",
                    LeadSource.active.is_(True),
                    LeadSource.id != source_id,
                    func.jsonb_extract_path_text(cast(LeadSource.config, JSONB), "page_id")
                    == page_id,
                )
                .limit(1)
            )
        return other is not None

    @router.post(
        "/meta/pages/{page_id}/disconnect", response_model=MetaPage, response_model_by_alias=True
    )
    async def meta_disconnect(page_id: str, request: Request, response: Response) -> MetaPage:
        cfg = meta_config()
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            source = await page_source(desk, page_id)
            try:
                if not await page_on_elsewhere(page_id, source.id):
                    token = meta.unseal(cfg.token_key, source.config["token"], page_id=page_id)
                    # The manager is waiting: give Meta a few seconds, not twenty.
                    await meta.Graph(cfg, timeout=6).unsubscribe(page_id, token)
            except meta.MetaError:
                pass  # Already gone at Meta's end; switching it off here is what matters.
            source.active = False
            source.updated_at = desk.now
            await desk.db.flush()
            return page_view(source)

    async def stop_page(cfg: meta.MetaConfig, source: LeadSource, page_id: str) -> None:
        """Switch a Page off: Meta stops sending its leads, and the pull skips it."""
        if (
            source.active
            and isinstance((source.config or {}).get("token"), dict)
            and not await page_on_elsewhere(page_id, source.id)
        ):
            try:
                token = meta.unseal(cfg.token_key, source.config["token"], page_id=page_id)
                await meta.Graph(cfg, timeout=6).unsubscribe(page_id, token)
            except meta.MetaError:
                pass  # Already gone at Meta's end; switching it off here is what matters.
        source.active = False

    @router.post(
        "/meta/accounts/{account_id}/disconnect",
        response_model=MetaStatus,
        response_model_by_alias=True,
    )
    async def meta_disconnect_account(
        account_id: str, request: Request, response: Response
    ) -> MetaStatus:
        """Disconnect one Facebook account (owner, 2 Nov 2026: a wrong account brought in
        many Pages): every Page shared through it stops (no webhook, no pull) and its
        token is dropped, as is the workspace's Meta connection when it is this account's.
        Leads already filed stay, with their history; connecting it again brings its Pages
        back, off."""
        cfg = meta_config()
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            sources = [
                source
                for source in await meta_sources(desk)
                if _account_id(source.config or {}) == account_id[:40]
                and isinstance((source.config or {}).get("token"), dict)
            ]
            if not sources:
                raise DeskError(404, "That Facebook account isn't connected here.")
            for source in sources:
                await desk.db.refresh(source, with_for_update=True)
                config = dict(source.config or {})
                await stop_page(cfg, source, str(config.get("page_id") or ""))
                config.pop("token", None)
                source.config = {**config, "disconnected_at": int(time.time())}
                source.updated_at = desk.now
            row = await lead_settings(desk)
            box = (row.config or {}).get(meta_capi.CONNECTION)
            revoked = False
            if isinstance(box, dict) and box.get("account") == account_id:
                revoked = await drop_connection(desk, cfg, row)
            await desk.db.flush()
            await append_audit_event(
                desk.db,
                tenant_id=desk.viewer.tenant_id,
                actor_person_id=desk.viewer.person_id,
                action="lead_desk.meta_account_disconnected",
                resource_type="lead_desk_meta",
                resource_id=account_id[:40],
                reason="A Facebook account was disconnected",
                payload={"pages": len(sources), "revoked": revoked},
            )
            return await status_view(desk)

    async def drop_connection(desk: LeadDesk, cfg: meta.MetaConfig, row: LeadDeskSettings) -> bool:
        """Ask Meta to take back the workspace's sign-in, then forget it here. True when
        Meta said yes; a sign-in Meta already dropped (or no answer) is forgotten anyway."""
        token = meta_capi.connection_token(row.config or {}, cfg, desk.viewer.tenant_id)
        revoked = False
        if token:
            try:
                await meta.Graph(cfg, timeout=6).revoke(token)
                revoked = True
            except meta.MetaError:
                pass
        row.config = {k: v for k, v in (row.config or {}).items() if k != meta_capi.CONNECTION}
        return revoked

    @router.post("/meta/disconnect", response_model=MetaDisconnected, response_model_by_alias=True)
    async def meta_disconnect_all(
        command: DisconnectMeta, request: Request, response: Response
    ) -> MetaDisconnected:
        """Disconnect Facebook entirely (owner bug reports 111 and 112, 29 Oct 2026: "an
        option to remove the connected entire facebook account"; built 20 Nov 2026).
        Asked first: without confirm it only counts what would stop. With confirm, Meta is
        asked to take back the workspace's sign-in, every Page of every Facebook account
        stops (no webhook, no pull, no lead forms read) and every token is dropped, as is
        the Conversions connection. Leads already filed stay, with their history.
        Connecting again brings the Pages back, off. One audit event says who and what."""
        cfg = meta_config()
        async with desk_for(request, response, write=command.confirm) as desk:
            desk._require_manager()
            sources = [
                source
                for source in await meta_sources(desk)
                if isinstance((source.config or {}).get("token"), dict)
            ]
            settings = await desk.db.get(LeadDeskSettings, desk.viewer.tenant_id)
            signed_in = isinstance(
                ((settings.config if settings else None) or {}).get(meta_capi.CONNECTION), dict
            )
            if not sources and not signed_in:
                raise DeskError(404, "Facebook isn't connected here.")
            on = [source for source in sources if source.active]
            accounts = len({_account_id(source.config or {}) for source in sources})
            forms_on = sum(
                len(
                    _covered(
                        (source.config or {}).get("form_list"),
                        (source.config or {}).get("forms", "all"),
                    )
                )
                for source in on
            )
            kept = int(
                await desk.db.scalar(
                    select(func.count()).where(
                        Lead.tenant_id == desk.viewer.tenant_id,
                        Lead.source == "meta",
                        Lead.binned_at.is_(None),
                        Lead.test_data.is_(False),
                    )
                )
                or 0
            )
            revoked = False
            if command.confirm:
                at = int(time.time())
                for source in sources:
                    await desk.db.refresh(source, with_for_update=True)
                    config = dict(source.config or {})
                    await stop_page(cfg, source, str(config.get("page_id") or ""))
                    config.pop("token", None)
                    source.config = {**config, "disconnected_at": at}
                    source.updated_at = desk.now
                revoked = await drop_connection(desk, cfg, await lead_settings(desk))
                await desk.db.flush()
                await append_audit_event(
                    desk.db,
                    tenant_id=desk.viewer.tenant_id,
                    actor_person_id=desk.viewer.person_id,
                    action="lead_desk.meta_disconnected",
                    resource_type="lead_desk_meta",
                    resource_id="all",
                    reason="Facebook was disconnected",
                    payload={
                        "accounts": accounts,
                        "pages": len(sources),
                        "pages_on": len(on),
                        "forms_on": forms_on,
                        "leads_kept": kept,
                        "revoked": revoked,
                    },
                )
            return MetaDisconnected(
                done=command.confirm,
                accounts=accounts,
                pages=len(sources),
                pages_on=len(on),
                forms_on=forms_on,
                leads_kept=kept,
                revoked=revoked,
                status=await status_view(desk),
            )

    @router.post(
        "/meta/pages/{page_id}/remove", response_model=MetaPage, response_model_by_alias=True
    )
    async def meta_remove_page(page_id: str, request: Request, response: Response) -> MetaPage:
        """Remove a Page from the list: switched off and hidden, until put back."""
        cfg = meta_config()
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            source = await page_source(desk, page_id)
            await desk.db.refresh(source, with_for_update=True)
            await stop_page(cfg, source, page_id)
            source.config = {**(source.config or {}), "removed": True}
            source.updated_at = desk.now
            await desk.db.flush()
            return page_view(source)

    @router.post(
        "/meta/pages/{page_id}/assign", response_model=MetaPage, response_model_by_alias=True
    )
    async def meta_assign_page(
        page_id: str, command: AssignPage, request: Request, response: Response
    ) -> MetaPage:
        """Who gets this Page's new leads (owner, 2 Nov 2026): shared between the sellers,
        all to one seller, or left for the owner to assign."""
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            source = await page_source(desk, page_id)
            await desk.db.refresh(source, with_for_update=True)
            if command.mode == "one":
                if command.person_id is None:
                    raise DeskError(422, "Pick the seller.")
                await desk._require_seller(command.person_id)
            choice: dict[str, Any] = {"mode": command.mode}
            if command.mode == "one":
                choice["person"] = str(command.person_id)
            source.config = {**(source.config or {}), meta_backfill.ASSIGN: choice}
            source.updated_at = desk.now
            await desk.db.flush()
            return page_view(source)

    @router.post(
        "/meta/pages/{page_id}/restore", response_model=MetaPage, response_model_by_alias=True
    )
    async def meta_restore_page(page_id: str, request: Request, response: Response) -> MetaPage:
        """Put a removed Page back in the list, off: switching it on is a choice of its own."""
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            source = await page_source(desk, page_id)
            await desk.db.refresh(source, with_for_update=True)
            source.config = {k: v for k, v in (source.config or {}).items() if k != "removed"}
            source.updated_at = desk.now
            await desk.db.flush()
            return page_view(source)

    @router.post(
        "/meta/pages/{page_id}/pull", response_model=PullResult, response_model_by_alias=True
    )
    async def meta_pull_page(page_id: str, request: Request, response: Response) -> PullResult:
        """Fetch this Page's new leads now, without waiting for the scheduled pull."""
        cfg = meta_config()
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            source = await page_source(desk, page_id)
            if not source.active:
                raise DeskError(409, "Switch this Page on first: pick its forms and connect it.")
            await desk.db.refresh(source, with_for_update=True)
            ads = await meta_capi.ads_token(desk.db, cfg, desk.viewer.tenant_id)
            counts = await meta_pull.pull_source(
                desk, source, meta.Graph(cfg), cfg, now=int(time.time()), ads_token=ads
            )
            source.updated_at = desk.now
            await desk.db.flush()
            return PullResult(page=page_view(source), **asdict(counts))

    @router.get("/meta/webhook", response_class=PlainTextResponse)
    async def meta_verify(request: Request) -> PlainTextResponse:
        """Meta checks the callback address once when the webhook is set up."""
        same_host(request)
        cfg = meta_config()
        params = request.query_params
        if (
            params.get("hub.mode") == "subscribe"
            and params.get("hub.verify_token") == cfg.verify_token
            and params.get("hub.challenge")
        ):
            return PlainTextResponse(params["hub.challenge"][:200], headers=NO_STORE)
        raise HTTPException(403, "Unknown verify token.", headers=NO_STORE)

    @router.post("/meta/webhook")
    async def meta_webhook(request: Request) -> dict[str, Any]:
        """Meta's signed notice of new leads. No cookie, no session; the app secret signs it."""
        same_host(request)
        cfg = meta_config()
        raw = await _body(request, _MAX_WEBHOOK)
        if not meta.signature_ok(cfg.app_secret, raw, request.headers.get("x-hub-signature-256")):
            raise HTTPException(401, "Bad signature.", headers=NO_STORE)
        events = meta.lead_events(_json_object(raw))
        filed = 0
        graph = meta.Graph(cfg)
        for event in events:
            try:
                # Only this Page's sources, read without a lock; Meta is asked for the
                # lead before anything is locked, then the source is locked to file it.
                async with ctx.sessions() as database:
                    matches = [
                        (source.id, dict(source.config or {}), source.tenant_id)
                        for source in (
                            await database.scalars(
                                select(LeadSource).where(
                                    LeadSource.kind == "meta",
                                    LeadSource.active.is_(True),
                                    func.jsonb_extract_path_text(
                                        cast(LeadSource.config, JSONB), "page_id"
                                    )
                                    == event.page_id,
                                )
                            )
                        ).all()
                    ]
                for source_id, config, tenant_id in matches:
                    # A form the Page was not set to take: the lead is kept, parked (on
                    # Cold, given to nobody), never dropped (9 Dec 2026).
                    token = meta.unseal(cfg.token_key, config["token"], page_id=event.page_id)
                    lead = await graph.lead(event.leadgen_id, token)
                    # The webhook names the ad even when Graph's lead does not.
                    async with ctx.sessions() as database:
                        ads = await meta_capi.ads_token(database, cfg, tenant_id)
                    await meta.enrich_leads(
                        graph,
                        [lead],
                        ads,
                        ad_ids={event.leadgen_id: event.ad_id} if event.ad_id else None,
                    )
                    if event.form_id and not lead.get("form_id"):
                        lead["form_id"] = event.form_id
                    async with ctx.sessions() as database, database.begin():
                        source = await database.scalar(
                            select(LeadSource)
                            .where(LeadSource.id == source_id, LeadSource.active.is_(True))
                            .with_for_update()
                        )
                        if source is None:
                            continue
                        desk = LeadDesk(
                            database,
                            Viewer(
                                person_id=source.created_by_person_id,
                                tenant_id=source.tenant_id,
                                role="system",
                                name=source.label,
                            ),
                        )
                        made: list[UUID] = []
                        parked = not meta.wants_page_form(source.config, event.form_id)
                        outcome = await meta_backfill.file_lead(
                            desk,
                            source,
                            lead,
                            page_name=str(config.get("page_name") or ""),
                            made=made,
                            parked=parked,
                        )
                        if parked:
                            source.config = meta_backfill.note_parked(
                                dict(source.config or {}),
                                lead,
                                outcome,
                                now=int(desk.now.timestamp()),
                            )
                        await duplicate_intake.after_intake(desk, made)
                        filed += outcome in {"created", "repeat"}
            except (meta.MetaError, DeskError) as error:
                # Meta retries a delivery that fails; one bad lead must not block the rest.
                log.warning("meta lead %s not filed: %s", event.leadgen_id, error)
        return {"received": len(events), "filed": filed}

    # ----- Google Ads lead forms, connected ------------------------------------------

    def google_config() -> gads.GoogleAdsConfig:
        cfg = gads.config()
        if cfg is None:
            raise HTTPException(
                409,
                "Google Ads isn't set up for Sales Xray yet: AC's Google Ads app is missing.",
                headers=PRIVATE,
            )
        return cfg

    def google_callback_url(request: Request) -> str:
        return f"{app_url(request)}/v1/lead-desk/google/callback"

    async def google_sources(desk: LeadDesk) -> list[LeadSource]:
        rows = (
            await desk.db.scalars(
                select(LeadSource)
                .where(LeadSource.tenant_id == desk.viewer.tenant_id, LeadSource.kind == "webhook")
                .order_by(LeadSource.created_at)
            )
        ).all()
        return [row for row in rows if gads.is_connector(row)]

    def account_view(source: LeadSource) -> GoogleAccount:
        config = source.config or {}
        hooks = config.get("webhooks")
        counts = (
            {
                name: int(hooks[name])
                for name in ("forms", "sending", "other", "failed")
                if isinstance(hooks.get(name), int)
            }
            if isinstance(hooks, dict)
            else {}
        )
        return GoogleAccount(
            customer_id=str(config.get("customer_id", "")),
            name=str(config.get("account_name") or source.label),
            active=bool(source.active),
            test=bool(config.get("test")),
            received=int(source.received or 0),
            last_received_at=source.last_received_at.isoformat()
            if source.last_received_at
            else None,
            last_pulled_at=_epoch_iso(config.get("last_pulled_at")),
            **counts,
        )

    async def account_source(desk: LeadDesk, customer_id: str) -> LeadSource:
        for source in await google_sources(desk):
            if str((source.config or {}).get("customer_id")) == customer_id:
                return source
        raise DeskError(
            404, "That Google Ads account isn't connected here. Continue with Google first."
        )

    @router.get("/google/status", response_model=GoogleStatus, response_model_by_alias=True)
    async def google_status(request: Request, response: Response) -> GoogleStatus:
        async with desk_for(request, response) as desk:
            desk._require_manager()
            return GoogleStatus(
                configured=gads.config() is not None,
                accounts=[account_view(source) for source in await google_sources(desk)],
            )

    @router.get("/google/connect", response_model=None)
    async def google_connect(
        request: Request,
        response: Response,
        app_challenge_value: str | None = Query(default=None, alias="app_challenge"),
        reply: str | None = Query(default=None, alias="format"),
        return_to: str | None = Query(default=None),
        card: str | None = Query(default=None),
    ) -> Response:
        cfg = google_config()
        challenge = app_challenge(app_challenge_value)
        settings_card = back_card(return_to, card, GOOGLE_CARDS)
        async with desk_for(request, response) as desk:
            desk._require_manager()
            state = gads.make_state(
                cfg,
                tenant_id=desk.viewer.tenant_id,
                person_id=desk.viewer.person_id,
                app_challenge=challenge,
                card=settings_card,
            )
        return started(
            gads.consent_url(cfg, redirect_uri=google_callback_url(request), state=state), reply
        )

    @router.get("/google/callback", response_model=None)
    async def google_callback(request: Request, response: Response) -> Response:
        cfg = google_config()
        state = request.query_params.get("state", "")
        if from_app(lambda: gads.peek_state(cfg, state)):
            return hand_off("google", cfg.token_key, request)
        card = returning(lambda: gads.peek_state(cfg, state), GOOGLE_CARDS)
        back = f"{app_url(request)}/leads?tab=sources"

        def done(outcome: str) -> Response:
            url = (
                app_return.settings_url(app_url(request), card, outcome)
                if card
                else f"{back}&google={outcome}"
            )
            return RedirectResponse(url, status_code=303, headers=PRIVATE)

        if request.query_params.get("error"):
            return done("cancelled")
        code = request.query_params.get("code", "")
        if not code or not state:
            return done("failed")
        async with desk_for(request, response, write=True, origin=False) as desk:
            desk._require_manager()
            gads.read_state(
                cfg, state, tenant_id=desk.viewer.tenant_id, person_id=desk.viewer.person_id
            )
            if card == google_files.CARD:
                found = await finish_files(desk, cfg, code, google_callback_url(request))
            else:
                found = await finish_google(desk, cfg, code, google_callback_url(request))
        return done(found)

    @router.post("/google/app-complete", response_model=AppCompleted)
    async def google_app_complete(
        command: AppComplete, request: Request, response: Response
    ) -> AppCompleted:
        """The app is back from Google: finish the Connect on this person's own session."""
        cfg = google_config()
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            code, state = handed_off(cfg.token_key, command, "google")
            try:
                body = gads.read_state(
                    cfg, state, tenant_id=desk.viewer.tenant_id, person_id=desk.viewer.person_id
                )
            except gads.GoogleAdsApiError as error:
                raise DeskError(403, str(error)) from None
            check_verifier(body, command.verifier)
            if app_return.card_of(body, GOOGLE_CARDS) == google_files.CARD:
                return AppCompleted(
                    result=await finish_files(desk, cfg, code, google_callback_url(request))
                )
            return AppCompleted(
                result=await finish_google(desk, cfg, code, google_callback_url(request))
            )

    # ----- Google Sheets and Drive (slice 1: connectors/google_files.py) -----------------

    async def finish_files(
        desk: LeadDesk, cfg: gads.GoogleAdsConfig, code: str, redirect_uri: str
    ) -> str:
        """Swap Google's code and keep it as the organisation's Google connection."""
        try:
            granted = await google_files.Files(cfg).exchange(code=code, redirect_uri=redirect_uri)
        except google_files.GoogleFilesError as error:
            log.warning("google files connect failed: %s", error)
            return "failed"
        await google_files.keep(
            desk.db,
            cfg,
            tenant_id=desk.viewer.tenant_id,
            person_id=desk.viewer.person_id,
            granted=granted,
            now=desk.now,
        )
        return "connected"

    async def files_status(desk: LeadDesk) -> google_files.FilesStatus:
        connection = await google_files.live(desk.db, desk.viewer.tenant_id)
        who = connection.connected_by_person_id if connection is not None else None
        names = await desk._names([who]) if who is not None else {}
        return google_files.status(gads.config(), connection, names.get(who) if who else None)

    async def files_access(desk: LeadDesk) -> tuple[gads.GoogleAdsConfig, Any, str]:
        """The connection and its token, read for a call to Google made after this block."""
        cfg = google_config()
        desk._require_manager()
        connection = await google_files.live(desk.db, desk.viewer.tenant_id)
        if connection is None:
            raise DeskError(409, "Connect Google first: Settings, Connected apps, Google.")
        try:
            refresh = google_files.unseal(cfg, desk.viewer.tenant_id, connection.token)
        except google_files.GoogleFilesError as error:
            raise DeskError(409, str(error)) from None
        return cfg, connection, refresh

    @router.get(
        "/google/files", response_model=google_files.FilesStatus, response_model_by_alias=True
    )
    async def google_files_status(request: Request, response: Response) -> google_files.FilesStatus:
        """Settings, Connected apps, Google: Sheets and Drive (owners and admins)."""
        async with desk_for(request, response) as desk:
            desk._require_manager()
            return await files_status(desk)

    @router.get("/google/files/connect", response_model=None)
    async def google_files_connect(
        request: Request,
        response: Response,
        app_challenge_value: str | None = Query(default=None, alias="app_challenge"),
        reply: str | None = Query(default=None, alias="format"),
    ) -> Response:
        """Continue with Google for Sheets and Drive: the files you choose, nothing else."""
        cfg = google_config()
        challenge = app_challenge(app_challenge_value)
        async with desk_for(request, response) as desk:
            desk._require_manager()
            state = gads.make_state(
                cfg,
                tenant_id=desk.viewer.tenant_id,
                person_id=desk.viewer.person_id,
                app_challenge=challenge,
                card=google_files.CARD,
            )
        return started(
            google_files.consent_url(cfg, redirect_uri=google_callback_url(request), state=state),
            reply,
        )

    @router.post(
        "/google/files/disconnect",
        response_model=google_files.FilesStatus,
        response_model_by_alias=True,
    )
    async def google_files_disconnect(
        request: Request, response: Response
    ) -> google_files.FilesStatus:
        """Stop every use of the Google connection, and ask Google to forget the grant."""
        token: str | None = None
        cfg = gads.config()
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            connection = await google_files.live(desk.db, desk.viewer.tenant_id, lock=True)
            if connection is not None:
                if cfg is not None:
                    with suppress(google_files.GoogleFilesError):
                        token = google_files.unseal(cfg, desk.viewer.tenant_id, connection.token)
                connection.revoked_at = desk.now
                connection.updated_at = desk.now
                await desk.db.flush()
            status = await files_status(desk)
        if token is not None and cfg is not None:
            await google_files.Files(cfg).revoke(token)
        return status

    @router.get("/google/picker", response_model=google_files.PickerView)
    async def google_picker(request: Request, response: Response) -> google_files.PickerView:
        """What Google's file picker needs in this browser (owners and admins)."""
        async with desk_for(request, response) as desk:
            cfg, _, refresh = await files_access(desk)
        ids = google_files.picker(cfg)
        if ids is None:
            raise HTTPException(409, "Google's file picker isn't set up yet.", headers=PRIVATE)
        try:
            access = await google_files.Files(cfg).access_token(refresh)
        except google_files.GoogleFilesError as error:
            raise HTTPException(409, str(error), headers=PRIVATE) from None
        return google_files.PickerView(
            client_id=ids.client_id, api_key=ids.api_key, app_id=ids.app_id, access_token=access
        )

    @router.post("/imports/google-sheet", response_model=ImportPreview)
    async def import_google_sheet(
        command: google_files.SheetImport, request: Request, response: Response
    ) -> ImportPreview:
        """A Sheet picked in Google's file picker, read into the import preview. The import
        then commits as a file's does (POST /imports)."""
        async with desk_for(request, response) as desk:
            cfg, _, refresh = await files_access(desk)
        try:
            client = google_files.Files(cfg)
            title, tab, rows = await client.sheet(
                await client.access_token(refresh), command.spreadsheet_id, command.tab
            )
        except google_files.GoogleFilesError as error:
            raise HTTPException(422, str(error), headers=PRIVATE) from None
        if len(rows) < 2:
            raise HTTPException(422, "That Sheet has no rows under its headings.", headers=PRIVATE)
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            name = f"{title} · {tab}.csv"[:200]
            return await Intake(desk, app_url=app_url()).preview(name, google_files.as_csv(rows))

    @router.post(
        "/google/sheet-copy", response_model=google_files.FilesStatus, response_model_by_alias=True
    )
    async def google_sheet_copy(request: Request, response: Response) -> google_files.FilesStatus:
        """Keep a copy in Google Sheets: a "Sales X-Ray" folder and Sheet in the connected
        Google account; every new lead from now on is added as a row."""
        async with desk_for(request, response) as desk:
            cfg, connection, refresh = await files_access(desk)
            folder = (connection.config or {}).get("folder_id")
            workspace = await desk.db.scalar(
                select(Tenant.name).where(Tenant.id == desk.viewer.tenant_id)
            )
        name = workspace or "leads"
        try:
            client = google_files.Files(cfg)
            access = await client.access_token(refresh)
            if not folder:
                folder = await client.folder(access, f"Sales X-Ray · {name}"[:120])
            sheet_id, url = await client.copy_sheet(
                access, f"Sales X-Ray leads · {name}"[:120], folder
            )
        except google_files.GoogleFilesError as error:
            raise HTTPException(422, str(error), headers=PRIVATE) from None
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            current = await google_files.live(desk.db, desk.viewer.tenant_id, lock=True)
            if current is None:
                raise DeskError(409, "Connect Google first: Settings, Connected apps, Google.")
            current.config = {
                **(current.config or {}),
                "folder_id": folder,
                "copy": {
                    "on": True,
                    "sheet_id": sheet_id,
                    "url": url,
                    "started_at": desk.now.isoformat(),
                    "sent": 0,
                    "problem": None,
                },
            }
            current.updated_at = desk.now
            await desk.db.flush()
            return await files_status(desk)

    @router.delete(
        "/google/sheet-copy", response_model=google_files.FilesStatus, response_model_by_alias=True
    )
    async def google_sheet_copy_off(
        request: Request, response: Response
    ) -> google_files.FilesStatus:
        """Stop adding rows. The Sheet is the organisation's, and stays."""
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            current = await google_files.live(desk.db, desk.viewer.tenant_id, lock=True)
            if current is not None and isinstance((current.config or {}).get("copy"), dict):
                current.config = {**current.config, "copy": {**current.config["copy"], "on": False}}
                current.updated_at = desk.now
                await desk.db.flush()
            return await files_status(desk)

    async def finish_google(
        desk: LeadDesk, cfg: gads.GoogleAdsConfig, code: str, redirect_uri: str
    ) -> str:
        """Swap Google's code and keep each Ads account it can see (off until turned on)."""
        ads = gads.Ads(cfg)
        try:
            refresh = await ads.refresh_token(code=code, redirect_uri=redirect_uri)
            accounts = await ads.accounts(await ads.access_token(refresh))
        except gads.GoogleAdsApiError as error:
            log.warning("google ads connect failed: %s", error)
            return "failed"
        existing = {str((s.config or {}).get("customer_id")): s for s in await google_sources(desk)}
        count = int(
            await desk.db.scalar(
                select(func.count()).where(LeadSource.tenant_id == desk.viewer.tenant_id)
            )
            or 0
        )
        for account in accounts:
            details = {
                "account_name": account.name,
                "login_customer_id": account.login_customer_id,
                "test": account.test,
                "token": gads.seal(
                    cfg.token_key, refresh, customer_id=account.customer_id, what="token"
                ),
            }
            source = existing.get(account.customer_id)
            if source is not None:
                source.config = {**(source.config or {}), **details}
                source.label = f"Google Ads · {account.name}"[:120]
                source.updated_at = desk.now
                continue
            if count >= _MAX_SOURCES:
                break
            count += 1
            key = secrets.token_urlsafe(32)
            desk.db.add(
                LeadSource(
                    id=uuid4(),
                    tenant_id=desk.viewer.tenant_id,
                    kind="webhook",
                    label=f"Google Ads · {account.name}"[:120],
                    token_sha256=token_hash(key),
                    config={
                        "connector": gads.CONNECTOR,
                        "customer_id": account.customer_id,
                        **details,
                        "key": gads.seal(
                            cfg.token_key, key, customer_id=account.customer_id, what="key"
                        ),
                        "forms": "all",
                    },
                    active=False,
                    received=0,
                    created_by_person_id=desk.viewer.person_id,
                    created_at=desk.now,
                    updated_at=desk.now,
                )
            )
        await desk.db.flush()
        return "connected" if accounts else "noaccounts"

    @router.post(
        "/google/accounts/{customer_id}",
        response_model=GoogleConnected,
        response_model_by_alias=True,
    )
    async def google_turn_on(
        customer_id: str, request: Request, response: Response
    ) -> GoogleConnected:
        """Write Sales Xray's webhook into the account's lead forms; bring in the last 30 days."""
        cfg = google_config()
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            source = await account_source(desk, customer_id)
            await desk.db.refresh(source, with_for_update=True)
            ads = gads.Ads(cfg)
            await google_pull.ensure_webhooks(source, ads, cfg, app_url=app_url())
            source.active = True
            source.updated_at = desk.now
            counts = await google_pull.pull_source(desk, source, ads, cfg, now=int(time.time()))
            await desk.db.flush()
            return GoogleConnected(account=account_view(source), imported=counts.created)

    @router.post(
        "/google/accounts/{customer_id}/disconnect",
        response_model=GoogleAccount,
        response_model_by_alias=True,
    )
    async def google_switch_off(
        customer_id: str, request: Request, response: Response
    ) -> GoogleAccount:
        """No new leads from this account. Its forms keep the address; their posts are refused
        while it is off, and turning it on again brings in what was missed (30 days)."""
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            source = await account_source(desk, customer_id)
            source.active = False
            source.updated_at = desk.now
            await desk.db.flush()
            return account_view(source)

    @router.post(
        "/google/accounts/{customer_id}/pull",
        response_model=GooglePull,
        response_model_by_alias=True,
    )
    async def google_check_now(
        customer_id: str, request: Request, response: Response
    ) -> GooglePull:
        """Fetch this account's new leads now, and point any new lead forms at Sales Xray."""
        cfg = google_config()
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            source = await account_source(desk, customer_id)
            if not source.active:
                raise DeskError(409, "Turn this account on first.")
            await desk.db.refresh(source, with_for_update=True)
            ads = gads.Ads(cfg)
            await google_pull.ensure_webhooks(source, ads, cfg, app_url=app_url())
            counts = await google_pull.pull_source(desk, source, ads, cfg, now=int(time.time()))
            source.updated_at = desk.now
            await desk.db.flush()
            return GooglePull(account=account_view(source), **asdict(counts))

    application.include_router(router)
    meta_pull.attach(application, ctx.sessions, settings.environment)
    meta_capi.attach(application, ctx.sessions, settings.environment)
    meta_spend.attach(application, ctx.sessions, settings.environment)
    google_pull.attach(application, ctx.sessions, settings.environment)


def _epoch_iso(value: object) -> str | None:
    if isinstance(value, int) and not isinstance(value, bool) and value > 0:
        return datetime.fromtimestamp(value, UTC).isoformat()
    return None


def _waiting_words(code: str | None) -> str | None:
    """Why events wait on the customer, in words, or None when nothing waits on them."""
    if code in ("meta_190", "meta_102", "not_connected"):
        return "Meta ended the connection. Continue with Meta again to keep sending stages."
    permission = code in ("meta_10", "meta_3") or (
        code is not None and code.startswith("meta_2") and len(code) == 8
    )
    if permission:
        return (
            "Meta didn't allow sending to this dataset. Continue with Meta again and allow "
            "your ad account and dataset."
        )
    return None


def _account_view(value: object) -> MetaAccount | None:
    if not isinstance(value, dict) or not value.get("name"):
        return None
    picture = value.get("picture")
    return MetaAccount(
        id=str(value["id"])[:40] if value.get("id") else None,
        name=str(value["name"])[:100],
        picture=picture if isinstance(picture, str) and picture.startswith("https://") else None,
        connected_at=_epoch_iso(value.get("at")),
    )


def _assign_view(config: Mapping[str, Any]) -> MetaAssign:
    mode, person = meta_backfill.assign_choice(config)
    return MetaAssign(mode=mode, person_id=str(person) if person else None)


def _account_id(config: Mapping[str, Any]) -> str:
    """The id of the Facebook account a Page was shared through; "none" when Meta never
    said (Pages connected before accounts were kept)."""
    account = config.get("account")
    value = account.get("id") if isinstance(account, Mapping) else None
    return str(value)[:40] if value else "none"


def _covered(form_list: object, forms: object) -> list[MetaForm]:
    """The forms whose leads come in, from the Page's last known list of forms."""
    known = [
        MetaForm(
            id=str(item["id"]),
            name=str(item.get("name") or item["id"]),
            status=str(item.get("status") or ""),
            leads=item.get("leads") if isinstance(item.get("leads"), int) else None,
        )
        for item in (form_list if isinstance(form_list, list) else [])
        if isinstance(item, dict) and item.get("id")
    ]
    if forms == "all" or not isinstance(forms, list):
        return known
    picked = {str(form) for form in forms}
    return [form for form in known if form.id in picked]


def _backfill_view(state: dict[str, Any] | None) -> MetaBackfill | None:
    if state is None or state.get("state") not in ("running", "done", "blocked"):
        return None
    return MetaBackfill(
        state=state["state"],
        created=int(state.get("created") or 0),
        seen=int(state.get("seen") or 0),
        linked=int(state.get("linked") or 0),
        repeat=int(state.get("repeat") or 0),
        known=int(state.get("known") or 0),
        forms=len(state.get("forms") or []),
        since=_epoch_iso(state.get("since")),
        days=state["days"] if isinstance(state.get("days"), int) else None,
        until=_epoch_iso(state.get("until")),
        started_at=_epoch_iso(state.get("started_at")),
        finished_at=_epoch_iso(state.get("finished_at")),
        error=str(state["error"])[:300] if state.get("error") else None,
    )


def _problem_view(value: object) -> MetaProblem | None:
    if not isinstance(value, dict) or not value.get("text"):
        return None
    kind = value.get("kind")
    return MetaProblem(
        kind=kind if kind in ("token", "permission", "lead_access") else "other",
        text=str(value["text"])[:300],
        at=_epoch_iso(value.get("at")),
    )


async def _body(request: Request, limit: int) -> bytes:
    raw = bytearray()
    try:
        async with asyncio.timeout(15):
            async for chunk in request.stream():
                if len(raw) + len(chunk) > limit:
                    raise HTTPException(413, "That's too large to send.", headers=NO_STORE)
                raw.extend(chunk)
    except (TimeoutError, ClientDisconnect):
        raise HTTPException(408, "The upload stopped. Try again.", headers=NO_STORE) from None
    return bytes(raw)


def _json_object(raw: bytes) -> dict[str, Any]:
    try:
        value = json.loads(raw)
    except (UnicodeDecodeError, ValueError, RecursionError):
        raise HTTPException(422, "Send the lead as JSON.", headers=NO_STORE) from None
    if not isinstance(value, dict):
        raise HTTPException(422, "Send one lead as a JSON object.", headers=NO_STORE)
    return value
