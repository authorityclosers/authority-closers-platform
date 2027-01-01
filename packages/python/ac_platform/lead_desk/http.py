"""Lead Desk API on the Sales XRay account session (/v1/lead-desk).

Reads and writes use the signed-in person's current organisation workspace.
The website-form capture endpoint is the one exception: it has no session,
and the source's own key is its authority.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import date
from typing import Annotated, Any, Literal
from urllib.parse import parse_qsl, unquote
from uuid import UUID

import structlog
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from pydantic import AwareDatetime, BaseModel, ConfigDict
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError
from starlette.requests import ClientDisconnect

from ac_platform.conversation_intelligence.sales_xray_tenants import SALES_XRAY_MEMBER_ROLES
from ac_platform.conversation_intelligence.synthetic_import_models import (
    ConversationSandboxOrganisation,
)
from ac_platform.http.auth import require_safe_origin
from ac_platform.http.bounded_session import _GAVE_UP as GAVE_UP
from ac_platform.http.bounded_session import LOCK_TIMEOUT_MS, REPORT_SECONDS, busy, in_time
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.integrations.ai_writes import IN_APP, AiWrites, AiWritesSettings
from ac_platform.kernel.errors import DomainError
from ac_platform.lead_desk import (
    apns,
    bulk_jobs,
    capture_guard,
    capture_refusals,
    chat_push,
    choices,
    digest_push,
    due_soon,
    duplicate_queue,
    finder,
    home_now,
    leave,
    list_tools,
    load,
    merging,
    months,
    notify_prefs,
    older_leads,
    outreach,
    owner_alerts,
    paid_push,
    permission,
    price_talk,
    pulse,
    push,
    recording_guard,
    refunds,
    report_push,
    response_ladder,
    response_queue,
    revenue_push,
    saved_views,
    sender,
    shelf,
    simulation,
    spool,
    task_push,
    worths,
)
from ac_platform.lead_desk import revenue as revenue_engine
from ac_platform.lead_desk import tags as lead_tags
from ac_platform.lead_desk import tasks as task_book
from ac_platform.lead_desk import team as team_engine
from ac_platform.lead_desk.activity_summary import ActivitySummary, summarize
from ac_platform.lead_desk.capture import CaptureError, read_file
from ac_platform.lead_desk.contracts import (
    ActivityPage,
    AlertText,
    Badge,
    BringBack,
    BulkDone,
    BulkGuard,
    BulkGuardCommand,
    BulkJob,
    BulkJobCommand,
    BulkJobs,
    BulkLeads,
    BulkUndone,
    CallConfirmation,
    CallMistake,
    CallOutcomes,
    CallOutcomesResult,
    CallPrivacy,
    CallRecord,
    CallReport,
    CampaignStatusCommand,
    CampaignStatusSaved,
    DealAmountCommand,
    DeleteLead,
    DeleteLeads,
    Desk,
    DeviceCommand,
    DeviceView,
    Disposition,
    DistributeLeads,
    Distribution,
    DuplicateBand,
    DuplicateCompare,
    DuplicateQueue,
    Effort,
    FileCheck,
    FollowUp,
    HistoryCheck,
    ImportCommand,
    ImportPreview,
    ImportResult,
    Imports,
    ImportUndone,
    LeadDetail,
    LeadDue,
    LeadEdit,
    LeadMade,
    LeadMatch,
    LeadPage,
    LeadsDeleted,
    LeadSince,
    LeadSort,
    LeadsPerDay,
    LeadsShelved,
    LeadTagsChange,
    LeadTagsChanged,
    Me,
    MergeLeads,
    MergeList,
    MergeView,
    MessageSent,
    Moved,
    MovePipeline,
    MyDayView,
    NewLead,
    NewSource,
    NoteCommand,
    NotSame,
    NudgesCommand,
    OutreachGuard,
    OutreachPage,
    OutreachRules,
    OutreachRulesCommand,
    OverrideCommand,
    OverrideView,
    OwnTaskCommand,
    Performance,
    PermitState,
    PhoneBook,
    PhoneCall,
    PhoneHealth,
    PhoneLog,
    PhoneLogged,
    PhoneLogResult,
    PhoneReport,
    PriceCommand,
    PriceListCommand,
    PushConfig,
    Reassign,
    RecordingCall,
    RecordingCommand,
    RefundCommand,
    RepRules,
    RestoreLeads,
    ResultUndo,
    RevenueBreakdownView,
    RevenueSettingsCommand,
    RevenueTargetsCommand,
    RevenueTargetsView,
    RevenueView,
    SavedView,
    SavedViewCommand,
    SavedViewDelete,
    SavedViewEdit,
    SavedViews,
    SearchResult,
    SeedCommand,
    SellerLoads,
    SellerTargets,
    SenderCommand,
    SenderEdit,
    SenderPause,
    Senders,
    SenderView,
    SettingsCommand,
    ShelveLeads,
    SimulationPick,
    Soon,
    Sources,
    SourceView,
    TagCommand,
    TagDelete,
    TagEdit,
    Tags,
    TagView,
    TakingLeads,
    TargetsCommand,
    TaskAction,
    TaskBucket,
    TaskChange,
    TaskCommand,
    TaskList,
    TaskSnooze,
    TaskView,
    Team,
    TeamTargets,
    TeamTargetsCommand,
    TouchCommand,
    TouchLogged,
    TouchPage,
    UndoImport,
    UndoMerge,
    WorkDay,
    WorkHoursCommand,
    WorthCommand,
)
from ac_platform.lead_desk.imports import ImportBook
from ac_platform.lead_desk.intake import MAX_FILE_BYTES, Intake
from ac_platform.lead_desk.leakage import service as leakage_engine
from ac_platform.lead_desk.leakage import settings as leakage_settings
from ac_platform.lead_desk.leakage.contracts import (
    LeakageLeads,
    LeakageReport,
    LeakageSettingsCommand,
    LeakageSettingsView,
    PeriodKey,
)
from ac_platform.lead_desk.razorpay.twice import CameBack
from ac_platform.lead_desk.sides import Side, SideNumbers, side_numbers
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer, person_name
from ac_platform.lead_desk.vocabulary import STAGES
from ac_platform.lead_desk.work_views import FollowUpWhen, WorkView
from ac_platform.tenancy.models import Membership, Organisation

PRIVATE = {"Cache-Control": "private, no-store", "Vary": "Cookie"}
LEAKAGE_FILTERS = frozenset({"period", "start", "end", "person", "course", "source"})
events_log = structlog.get_logger(__name__)  # stdlib info lines don't reach the journal
_CAPTURE_MAX = 64 * 1024
_FILE_NAME = re.compile(r"[^\w .()\-]+")


def _leakage_asked(
    period: PeriodKey = "quarter",
    start: date | None = None,
    end: date | None = None,
    person: UUID | None = None,
    course: Annotated[str | None, Query(max_length=200)] = None,
    source: Annotated[str | None, Query(max_length=200)] = None,
) -> leakage_engine.Asked:
    """The report's period and filters, the same on every address of it."""
    return leakage_engine.Asked(period, start, end, person, course or None, source or None)


LeakageAsked = Annotated[leakage_engine.Asked, Depends(_leakage_asked)]


class _Active(BaseModel):
    model_config = ConfigDict(extra="forbid")
    active: bool


def install_lead_desk_http(application: FastAPI, ctx: RouteContext) -> None:
    router = APIRouter(prefix="/v1/lead-desk", tags=["lead-desk"])
    read_actor = getattr(
        ctx.require_actor, "desk_read", getattr(ctx.require_actor, "read_only", ctx.require_actor)
    )
    settings = ctx.settings

    def app_url() -> str:
        return str(settings.sales_xray_app_url or "").rstrip("/")

    def same_host(request: Request) -> None:
        if not settings.is_sales_xray_host(request.url.hostname):
            raise HTTPException(404, "Leads are unavailable here.", headers=PRIVATE)

    @asynccontextmanager
    async def desk_for(
        request: Request, response: Response, *, write: bool = False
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
                        session_id=actor.session_id,
                    ),
                    # Sandbox organisations practise with sample recordings. Everyone
                    # else calls from their own phone: the desk opens the dialer and
                    # logs the call. Provider-routed calling (AUT-1004) is separate.
                    call_mode="simulated" if sandbox else "phone",
                    sandbox=sandbox,
                )
        except DeskError as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None
        except DomainError:
            raise HTTPException(401, "Sign in to see your leads.", headers=PRIVATE) from None

    def no_query(request: Request, allowed: frozenset[str] = frozenset()) -> None:
        if any(name not in allowed for name in request.query_params):
            raise HTTPException(422, "Remove the extra address options.", headers=PRIVATE)

    def pipeline_key(pipeline: str | None) -> str | None:
        if pipeline is not None and not 0 < len(pipeline) <= 40:
            raise HTTPException(422, "Choose a pipeline.", headers=PRIVATE)
        return pipeline

    @router.get("", response_model=Desk, response_model_by_alias=True)
    async def desk(
        request: Request,
        response: Response,
        pipeline: str | None = None,
        fresh: Literal["1"] | None = None,
    ) -> Desk:
        # ?pipeline=: one pipeline's day, so Start calling works one at a time.
        no_query(request, frozenset({"pipeline", "fresh"}))
        async with desk_for(request, response) as lead_desk:
            return await lead_desk.desk(pipeline_key(pipeline), fresh=fresh == "1")

    @router.get("/next", response_model=LeadDetail | None, response_model_by_alias=True)
    async def next_lead(
        request: Request,
        response: Response,
        skip: UUID | None = None,
        pipeline: str | None = None,
        fresh: Literal["1"] | None = None,
    ) -> LeadDetail | None:
        no_query(request, frozenset({"skip", "pipeline", "fresh"}))
        async with desk_for(request, response) as lead_desk:
            return await lead_desk.next_lead(skip, pipeline_key(pipeline), fresh=fresh == "1")

    @router.get("/leads", response_model=LeadPage, response_model_by_alias=True)
    async def leads(
        request: Request,
        response: Response,
        scope: Literal["mine", "team", "unassigned"] = "mine",
        stage: str | None = None,
        search: str | None = None,
        offset: int = 0,
        test: Literal["only", "none"] | None = None,
        owner: UUID | None = None,
        pipeline: str | None = None,
        sort: LeadSort | None = None,
        order: Literal["asc", "desc"] | None = None,
        source: str | None = Query(default=None, max_length=120),
        due: LeadDue | None = None,
        contact: LeadSince | None = None,
        created: LeadMade | None = None,
        duplicates: Literal["review"] | None = None,
        side: Side | None = None,
        view: WorkView | Literal["older"] | None = None,
        fresh: Literal["1"] | None = None,
        age: older_leads.AgeBand | None = None,
        owner_state: older_leads.OwnerState | None = None,
        step: str | None = Query(default=None, max_length=40),
        when: FollowUpWhen | None = None,
        older: Literal["only"] | None = None,
        since: date | None = None,
        until: date | None = None,
        shelf: Literal["archived", "bin"] | None = None,
        tag: UUID | None = None,
        catalogue: str | None = Query(default=None, max_length=200),
        campaign: str | None = Query(default=None, max_length=200),
        ad_set: str | None = Query(default=None, max_length=200),
        ad: str | None = Query(default=None, max_length=200),
        form: str | None = Query(default=None, max_length=200),
        page: str | None = Query(default=None, max_length=200),
        import_batch: UUID | None = None,
        interest: str | None = Query(default=None, max_length=200),
        moved: Moved | None = None,
        moved_from: date | None = None,
        moved_to: date | None = None,
        call_permit: permission.PermitFilter | None = None,
        whatsapp_permit: PermitState | None = None,
        worth: Literal["1"] | None = None,
    ) -> LeadPage:
        no_query(
            request,
            frozenset(
                {
                    "worth",
                    "interest",
                    "tag",
                    "catalogue",
                    "campaign",
                    "ad_set",
                    "ad",
                    "form",
                    "page",
                    "import_batch",
                    "shelf",
                    "scope",
                    "stage",
                    "search",
                    "offset",
                    "test",
                    "older",
                    "fresh",
                    "age",
                    "owner_state",
                    "owner",
                    "pipeline",
                    "sort",
                    "order",
                    "source",
                    "due",
                    "contact",
                    "created",
                    "duplicates",
                    "side",
                    "view",
                    "step",
                    "when",
                    "since",
                    "until",
                    "moved",
                    "moved_from",
                    "moved_to",
                    "call_permit",
                    "whatsapp_permit",
                }
            ),
        )
        if since is not None and until is not None and until < since:
            raise HTTPException(422, "Choose a start date before the end date.", headers=PRIVATE)
        if pipeline is not None and not 0 < len(pipeline) <= 40:
            raise HTTPException(422, "Choose a pipeline.", headers=PRIVATE)
        if stage is not None and stage != "open" and stage not in STAGES:
            raise HTTPException(422, "Choose a lead stage.", headers=PRIVATE)
        if not 0 <= offset <= 100_000 or (search is not None and len(search) > 80):
            raise HTTPException(422, "Search with fewer words.", headers=PRIVATE)
        async with desk_for(request, response) as lead_desk:
            return await lead_desk.leads(
                scope=scope,
                stage=stage,
                search=search,
                offset=offset,
                test_only=test == "only",
                no_test=test == "none",
                older_only=older == "only",
                owner=owner,
                pipeline=pipeline,
                sort=sort,
                descending=None if order is None else order == "desc",
                source=source,
                due=due,
                contact=contact,
                created=created,
                duplicates=duplicates == "review",
                side=side,
                view=None if view == "older" else view,
                inactive_only=view == "older",
                fresh=fresh == "1",
                age=age,
                owner_state=owner_state,
                step=step,
                when=when,
                since=since,
                until=until,
                shelf=shelf,
                tag=tag,
                catalogue=catalogue,
                campaign=campaign,
                ad_set=ad_set,
                ad=ad,
                form=form,
                page=page,
                import_batch=import_batch,
                interest=interest,
                moved=moved,
                moved_from=moved_from,
                moved_to=moved_to,
                call_permit=call_permit,
                whatsapp_permit=whatsapp_permit,
                worth=worth == "1",
            )

    @router.get("/permission", response_model=permission.PermissionView)
    async def read_permission(request: Request, response: Response) -> permission.PermissionView:
        """Ask before calling: whether it is on here, and whom Start calling takes."""
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await permission.settings_view(lead_desk)

    @router.put("/permission", response_model=permission.PermissionView)
    async def save_permission(
        command: permission.PermissionCommand, request: Request, response: Response
    ) -> permission.PermissionView:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await permission.save_settings(lead_desk, command)

    @router.post("/permission/file", response_model=permission.PermitFile)
    async def permission_file(
        request: Request,
        response: Response,
        file: Annotated[str, Query(min_length=1, max_length=200)],
        command_id: UUID | None = None,
        digest: Annotated[str | None, Query(min_length=64, max_length=64)] = None,
    ) -> permission.PermitFile:
        """Who may be called, from a file: first only read (no ``command_id``), then the same
        bytes again to put it in."""
        no_query(request, frozenset({"file", "command_id", "digest"}))
        data = await _body(request, MAX_FILE_BYTES)
        found = hashlib.sha256(data).hexdigest()
        if command_id is not None and digest != found:
            raise HTTPException(409, "The file changed. Check it again.", headers=PRIVATE)
        async with desk_for(request, response, write=True) as lead_desk:
            lead_desk._require_manager()
            try:
                table = await asyncio.to_thread(read_file, file, data)
            except CaptureError as error:
                raise DeskError(422, str(error)) from None
            return await permission.from_file(lead_desk, file, found, table, command_id=command_id)

    @router.post(
        "/leads/{lead_id}/permission", response_model=LeadDetail, response_model_by_alias=True
    )
    async def note_permission(
        lead_id: UUID, command: permission.PermitNote, request: Request, response: Response
    ) -> LeadDetail:
        """What this person answered to a phone call or to WhatsApp."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_desk.detail(await permission.note(lead_desk, lead_id, command))

    @router.get("/sides", response_model=SideNumbers, response_model_by_alias=True)
    async def sides(
        request: Request,
        response: Response,
        scope: Literal["mine", "team"] = "mine",
        fresh: Literal["1"] | None = None,
        pipeline: str | None = None,
    ) -> SideNumbers:
        """Inbound Leads and Cold Leads: each side's three header numbers, for the same
        people as the list (Dipak, 30 Oct 2026)."""
        no_query(request, frozenset({"scope", "fresh", "pipeline"}))
        async with desk_for(request, response) as lead_desk:
            return await side_numbers(
                lead_desk, scope=scope, fresh=fresh == "1", pipeline=pipeline_key(pipeline)
            )

    @router.get("/activity", response_model=ActivityPage, response_model_by_alias=True)
    async def activity(
        request: Request,
        response: Response,
        day: WorkDay = "today",
        before: AwareDatetime | None = None,
        person: UUID | None = None,
        team: bool = False,
        kind: Literal["call"] | None = None,
        of: str | None = None,
        outcome: Literal["connected"] | None = None,
    ) -> ActivityPage:
        """My work: what a seller did, newest first, today, yesterday or this week; with
        team=1, the whole team's day for those who see the team (Home's Team today);
        with kind=call, the calls alone (Calls opened from a number); of=2026-10 is the calls
        out that one whole month's Growth counts, and outcome=connected those of them that
        connected."""
        no_query(request, frozenset({"day", "before", "person", "team", "kind", "of", "outcome"}))
        if (of is None and outcome is not None) or (of is not None and kind != "call"):
            raise HTTPException(422, "A month lists its calls: kind=call with of.", headers=PRIVATE)
        async with desk_for(request, response) as lead_desk:
            return await lead_desk.activity(
                day=day,
                before=before,
                person=person,
                team=team,
                calls=kind == "call",
                month=months.first_of(of) if of is not None else None,
                connected=outcome == "connected",
            )

    @router.get("/activity/summary", response_model=ActivitySummary, response_model_by_alias=True)
    async def activity_summary(
        request: Request,
        response: Response,
        days: int = Query(default=30, ge=1, le=90),
        person: UUID | None = None,
        team: bool = False,
    ) -> ActivitySummary:
        no_query(request, frozenset({"days", "person", "team"}))
        async with desk_for(request, response) as lead_desk:
            return await summarize(lead_desk, days=days, person=person, team=team)

    @router.get("/notes", response_model=ActivityPage, response_model_by_alias=True)
    async def list_notes(
        request: Request,
        response: Response,
        q: str | None = None,
        before: AwareDatetime | None = None,
    ) -> ActivityPage:
        """Notes: what people wrote on your leads, newest first; with q, what says it."""
        no_query(request, frozenset({"q", "before"}))
        async with desk_for(request, response) as lead_desk:
            return await finder.notes(lead_desk, q=q, before=before)

    @router.get("/search", response_model=SearchResult, response_model_by_alias=True)
    async def search_desk(
        request: Request, response: Response, q: str = "", older_marks: Literal["1"] | None = None
    ) -> SearchResult:
        """A few words across leads, notes and open tasks."""
        no_query(request, frozenset({"q", "older_marks"}))
        async with desk_for(request, response) as lead_desk:
            return await finder.search(lead_desk, q, mark_older=older_marks == "1")

    @router.get("/leads/source-options")
    async def lead_source_options(
        request: Request, response: Response, pipeline: str | None = None
    ) -> dict[str, list[dict[str, str]]]:
        no_query(request, frozenset({"pipeline"}))
        async with desk_for(request, response) as lead_desk:
            return await list_tools.source_options(lead_desk, pipeline_key(pipeline))

    @router.get("/leads/interests", response_model=choices.Interests, response_model_by_alias=True)
    async def lead_interests(request: Request, response: Response) -> choices.Interests:
        """The company's most used "Interested in" values: the after-call quick pick and the
        Leads filter (SX-AFTERCALL, 19 Dec 2026)."""
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await lead_desk.interest_choices()

    @router.post("/leads/export")
    async def export_leads(
        request: Request, response: Response, command: list_tools.ExportCommand
    ) -> Response:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            content = await list_tools.export_file(lead_desk, command)
        mime = (
            "text/csv; charset=utf-8"
            if command.format == "csv"
            else "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        )
        return Response(
            content,
            media_type=mime,
            headers={
                **PRIVATE,
                "Content-Disposition": f'attachment; filename="leads.{command.format}"',
            },
        )

    @router.post("/leads/removal-impact", response_model=list_tools.RemovalImpact)
    async def removal_impact(
        request: Request, response: Response, command: list_tools.ImpactCommand
    ) -> list_tools.RemovalImpact:
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await list_tools.impact(lead_desk, command)

    @router.get("/leads/match", response_model=LeadMatch, response_model_by_alias=True)
    async def match_lead(request: Request, response: Response, phone: str = "") -> LeadMatch:
        """Is this number already a lead? Add lead asks while a number is typed."""
        no_query(request, frozenset({"phone"}))
        if not 0 < len(phone) <= 40:
            raise HTTPException(422, "Enter a phone number.", headers=PRIVATE)
        async with desk_for(request, response) as lead_desk:
            return await lead_desk.match(phone)

    @router.get("/leads/per-day", response_model=LeadsPerDay, response_model_by_alias=True)
    async def leads_per_day(
        request: Request,
        response: Response,
        since: date,
        until: date,
        side: Side | None = None,
    ) -> LeadsPerDay:
        """Leads that came in each day, by when the person sent them: owners and managers
        (owner, 16 Nov 2026)."""
        no_query(request, frozenset({"since", "until", "side"}))
        async with desk_for(request, response) as lead_desk:
            return await lead_desk.leads_per_day(since=since, until=until, side=side)

    @router.post("/leads/bulk", response_model=BulkDone, response_model_by_alias=True)
    async def bulk_leads(command: BulkLeads, request: Request, response: Response) -> BulkDone:
        """Owners and admins give, move or re-stage many leads at once."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_desk.bulk(command)

    @router.post("/leads/distribute", response_model=Distribution, response_model_by_alias=True)
    async def distribute_leads(
        command: DistributeLeads, request: Request, response: Response
    ) -> Distribution:
        """Owners and managers give chosen or unassigned leads out by a rule; a preview
        changes nothing and names no lead."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await team_engine.distribute_leads(lead_desk, command)

    @router.get("/duplicates", response_model=DuplicateQueue, response_model_by_alias=True)
    async def duplicates(
        request: Request, response: Response, band: DuplicateBand | None = None
    ) -> DuplicateQueue:
        """Owners and managers: the leads that may be one person, the likeliest first."""
        no_query(request, frozenset({"band"}))
        async with desk_for(request, response) as lead_desk:
            return await duplicate_queue.queue(lead_desk, band)

    @router.post("/duplicates/scan", response_model=DuplicateQueue, response_model_by_alias=True)
    async def scan_duplicates(request: Request, response: Response) -> DuplicateQueue:
        """Look for duplicates now, as the six-hourly scan does."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await duplicate_queue.scan_now(lead_desk)

    @router.get(
        "/duplicates/{pair_id}", response_model=DuplicateCompare, response_model_by_alias=True
    )
    async def duplicate(pair_id: UUID, request: Request, response: Response) -> DuplicateCompare:
        """One pair side by side, with the lead a merge keeps and who would have it."""
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await duplicate_queue.compare(lead_desk, pair_id)

    @router.post(
        "/duplicates/{pair_id}/not-same",
        response_model=DuplicateQueue,
        response_model_by_alias=True,
    )
    async def not_same(
        pair_id: UUID, command: NotSame, request: Request, response: Response
    ) -> DuplicateQueue:
        """Two different people: the pair leaves the queue for good."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await duplicate_queue.not_same(lead_desk, pair_id, command)

    @router.post("/duplicates/merge", response_model=MergeView, response_model_by_alias=True)
    async def merge_leads(command: MergeLeads, request: Request, response: Response) -> MergeView:
        """Owners and managers merge two leads that are one person; undone within 30 days."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await merging.merge(lead_desk, command)

    @router.get("/merges", response_model=MergeList, response_model_by_alias=True)
    async def merges(request: Request, response: Response) -> MergeList:
        """Owners and managers: the merges that can still be taken back, the newest first."""
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await merging.recent(lead_desk)

    @router.post("/merges/{merge_id}/undo", response_model=MergeView, response_model_by_alias=True)
    async def undo_merge(
        merge_id: UUID, command: UndoMerge, request: Request, response: Response
    ) -> MergeView:
        """Put a merge back: every moved row returns to the lead merged away."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await merging.unmerge(lead_desk, merge_id, command)

    @router.get("/team/load", response_model=SellerLoads, response_model_by_alias=True)
    async def seller_loads(
        request: Request, response: Response, side: Side = "inbound"
    ) -> SellerLoads:
        """Each seller's open, late, due-today and untouched leads on one side (load.py)."""
        no_query(request, frozenset({"side"}))
        async with desk_for(request, response) as lead_desk:
            return await load.seller_loads(lead_desk, side)

    @router.get("/views", response_model=SavedViews, response_model_by_alias=True)
    async def saved_views_list(
        request: Request, response: Response, counts: bool = False
    ) -> SavedViews:
        """The team's saved views, then my own; ``counts=true`` adds each view's number."""
        no_query(request, frozenset({"counts"}))
        async with desk_for(request, response) as lead_desk:
            return await saved_views.listed(lead_desk, counts=counts)

    @router.post("/views", response_model=SavedView, response_model_by_alias=True, status_code=201)
    async def save_view(
        command: SavedViewCommand, request: Request, response: Response
    ) -> SavedView:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await saved_views.create(lead_desk, command)

    @router.put("/views/{view_id}", response_model=SavedView, response_model_by_alias=True)
    async def edit_view(
        view_id: UUID, command: SavedViewEdit, request: Request, response: Response
    ) -> SavedView:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await saved_views.edit(lead_desk, view_id, command)

    @router.post("/views/{view_id}/delete", response_model=SavedViews, response_model_by_alias=True)
    async def delete_view(
        view_id: UUID, command: SavedViewDelete, request: Request, response: Response
    ) -> SavedViews:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await saved_views.delete(lead_desk, view_id, command)

    @router.get("/tags", response_model=Tags, response_model_by_alias=True)
    async def tags_list(request: Request, response: Response) -> Tags:
        """The workspace's tags in order, each with its number of leads (tags.py)."""
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await lead_tags.listed(lead_desk)

    @router.post("/tags", response_model=TagView, response_model_by_alias=True, status_code=201)
    async def make_tag(command: TagCommand, request: Request, response: Response) -> TagView:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_tags.create(lead_desk, command)

    @router.put("/tags/{tag_id}", response_model=TagView, response_model_by_alias=True)
    async def edit_tag(
        tag_id: UUID, command: TagEdit, request: Request, response: Response
    ) -> TagView:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_tags.edit(lead_desk, tag_id, command)

    @router.post("/tags/{tag_id}/delete", response_model=Tags, response_model_by_alias=True)
    async def delete_tag(
        tag_id: UUID, command: TagDelete, request: Request, response: Response
    ) -> Tags:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_tags.remove(lead_desk, tag_id, command)

    @router.post(
        "/leads/{lead_id}/tags", response_model=LeadTagsChanged, response_model_by_alias=True
    )
    async def lead_tags_change(
        lead_id: UUID, command: LeadTagsChange, request: Request, response: Response
    ) -> LeadTagsChanged:
        """Add or take off tags on one lead; ``new`` makes a tag by name on the way."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_tags.on_lead(lead_desk, lead_id, command)

    # ----- the outreach log (v1.95, outreach.py) -----------------------------------------

    @router.get("/leads/{lead_id}/outreach", response_model=OutreachGuard)
    async def lead_outreach(
        lead_id: UUID, request: Request, response: Response, channel: str | None = None
    ) -> OutreachGuard:
        """The touch counter and cadence guard for one lead and channel (WhatsApp when it has
        a phone, else email)."""
        no_query(request, frozenset({"channel"}))
        async with desk_for(request, response) as lead_desk:
            return await outreach.lead_outreach(lead_desk, lead_id, channel)

    @router.get("/leads/{lead_id}/touches", response_model=TouchPage)
    async def lead_touches(
        lead_id: UUID, request: Request, response: Response, cursor: str | None = None
    ) -> TouchPage:
        """The lead's touches, newest first (the touch sheet, "All touches for this lead")."""
        no_query(request, frozenset({"cursor"}))
        async with desk_for(request, response) as lead_desk:
            return await outreach.page_for(lead_desk, lead_id, cursor)

    @router.post("/leads/{lead_id}/touches", response_model=TouchLogged, status_code=201)
    async def log_touch(
        lead_id: UUID, command: TouchCommand, request: Request, response: Response
    ) -> TouchLogged:
        """Log a touch: a call from another phone, an email from Gmail, a PDF handed over, or a
        mailto/sms link the app opened (``via: app_link``)."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await outreach.log_touch(lead_desk, lead_id, command)

    @router.post("/leads/{lead_id}/overrides", response_model=OverrideView, status_code=201)
    async def grant_override(
        lead_id: UUID, command: OverrideCommand, request: Request, response: Response
    ) -> OverrideView:
        """A manager's one-time "send anyway" for this lead and channel (30 minutes)."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await outreach.grant_override(lead_desk, lead_id, command)

    @router.post("/outreach/guard", response_model=BulkGuard)
    async def outreach_bulk_guard(
        command: BulkGuardCommand, request: Request, response: Response
    ) -> BulkGuard:
        """The guard for up to 500 leads: "38 ok · 4 warned · 6 held (3 said stop)"."""
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await outreach.bulk(lead_desk, command)

    @router.get("/outreach", response_model=OutreachPage)
    async def outreach_view(
        request: Request,
        response: Response,
        view: Literal["leads", "touches"] = "leads",
        by: str | None = Query(default=None, max_length=80),
        channel: str | None = None,
        date_from: str | None = Query(default=None, alias="from", max_length=10),
        date_to: str | None = Query(default=None, alias="to", max_length=10),
        replied: Literal["any", "replied", "no_reply"] = "any",
        over: bool = False,
        cursor: str | None = Query(default=None, max_length=120),
        limit: int = Query(default=50, ge=1, le=100),
        pipeline: str | None = None,
    ) -> OutreachPage:
        """What the team sent (v1.95.3): by lead or by message, filtered by who, channel,
        dates, replies and limits; a seller's own only."""
        no_query(
            request,
            frozenset(
                {
                    "view",
                    "by",
                    "channel",
                    "from",
                    "to",
                    "replied",
                    "over",
                    "cursor",
                    "limit",
                    "pipeline",
                }
            ),
        )
        async with desk_for(request, response) as lead_desk:
            return await outreach.outreach_page(
                lead_desk,
                view=view,
                by=by,
                channel=channel,
                date_from=outreach.day_param(date_from),
                date_to=outreach.day_param(date_to),
                replied=replied,
                over=over,
                cursor=cursor,
                limit=limit,
                pipeline=pipeline_key(pipeline),
            )

    @router.get("/outreach/rules", response_model=OutreachRules)
    async def outreach_rules(request: Request, response: Response) -> OutreachRules:
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await outreach.rules_view(lead_desk)

    @router.put("/outreach/rules", response_model=OutreachRules)
    async def save_outreach_rules(
        command: OutreachRulesCommand, request: Request, response: Response
    ) -> OutreachRules:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await outreach.save_rules(lead_desk, command)

    @router.get("/outreach/senders", response_model=Senders)
    async def outreach_senders(request: Request, response: Response) -> Senders:
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await outreach.senders(lead_desk)

    @router.post("/outreach/senders", response_model=SenderView, status_code=201)
    async def add_outreach_sender(
        command: SenderCommand, request: Request, response: Response
    ) -> SenderView:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await outreach.create_sender(lead_desk, command)

    @router.put("/outreach/senders/{sender_id}", response_model=SenderView)
    async def edit_outreach_sender(
        sender_id: UUID, command: SenderEdit, request: Request, response: Response
    ) -> SenderView:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await outreach.edit_sender(lead_desk, sender_id, command)

    @router.post("/outreach/senders/{sender_id}/pause", response_model=SenderView)
    async def pause_outreach_sender(
        sender_id: UUID, command: SenderPause, request: Request, response: Response
    ) -> SenderView:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await outreach.pause_sender(lead_desk, sender_id, command)

    @router.post("/leads/bulk-jobs", response_model=BulkJob, response_model_by_alias=True)
    async def run_bulk_job(
        command: BulkJobCommand, request: Request, response: Response
    ) -> BulkJob:
        """A bulk change on a frozen selection (ids, or a list's filter), undoable for 30
        minutes (bulk_jobs.py)."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await bulk_jobs.run(lead_desk, command)

    @router.get("/leads/bulk-jobs", response_model=BulkJobs, response_model_by_alias=True)
    async def bulk_job_history(
        request: Request, response: Response, limit: int = 20, given_from: UUID | None = None
    ) -> BulkJobs:
        """The workspace's recent bulk changes, newest first: the action history; or one
        seller's leads given out since yesterday."""
        no_query(request, frozenset({"limit", "given_from"}))
        async with desk_for(request, response) as lead_desk:
            return await bulk_jobs.history(lead_desk, limit, given_from=given_from)

    @router.get("/leads/bulk-jobs/{job_id}", response_model=BulkJob, response_model_by_alias=True)
    async def bulk_job(job_id: UUID, request: Request, response: Response) -> BulkJob:
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await bulk_jobs.one_job(lead_desk, job_id)

    @router.post(
        "/leads/bulk-jobs/{job_id}/undo",
        response_model=BulkUndone,
        response_model_by_alias=True,
    )
    async def undo_bulk_job(job_id: UUID, request: Request, response: Response) -> BulkUndone:
        """Undo a bulk change: every lead not changed since goes back; once per job."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await bulk_jobs.undo(lead_desk, job_id)

    @router.post("/leads/archive", response_model=LeadsShelved, response_model_by_alias=True)
    async def archive_leads(
        command: ShelveLeads, request: Request, response: Response
    ) -> LeadsShelved:
        """Owners, admins and managers archive leads: off every list, restorable (shelf.py)."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await shelf.move(lead_desk, "archive", command.command_id, command.lead_ids)

    @router.post("/leads/bin", response_model=LeadsShelved, response_model_by_alias=True)
    async def bin_leads(command: ShelveLeads, request: Request, response: Response) -> LeadsShelved:
        """Owners and admins delete leads to the Bin: restorable for 30 days (shelf.py)."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await shelf.move(lead_desk, "bin", command.command_id, command.lead_ids)

    @router.post("/leads/restore", response_model=LeadsShelved, response_model_by_alias=True)
    async def restore_leads(
        command: RestoreLeads, request: Request, response: Response
    ) -> LeadsShelved:
        """Bring leads back from Archived (managers too) or the Bin (owners and admins)."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await shelf.move(
                lead_desk,
                "restore_archive" if command.from_ == "archive" else "restore_bin",
                command.command_id,
                command.lead_ids,
            )

    @router.post("/leads/purge", response_model=LeadsDeleted, response_model_by_alias=True)
    async def purge_leads(
        command: DeleteLeads, request: Request, response: Response
    ) -> LeadsDeleted:
        """Owners and admins delete leads in the Bin for good now (the Bin's own purge)."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await shelf.purge(lead_desk, command.command_id, command.lead_ids)

    @router.post("/leads/delete", response_model=LeadsDeleted, response_model_by_alias=True)
    async def delete_leads(
        command: DeleteLeads, request: Request, response: Response
    ) -> LeadsDeleted:
        """Owners and admins delete chosen leads for good, after a confirm (audited)."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_desk.delete_leads(command)

    @router.post("/leads", response_model=LeadDetail, response_model_by_alias=True, status_code=201)
    async def add_lead(command: NewLead, request: Request, response: Response) -> LeadDetail:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_desk.add(command)

    @router.get("/leads/{lead_id}", response_model=LeadDetail, response_model_by_alias=True)
    async def lead(
        lead_id: UUID,
        request: Request,
        response: Response,
        older_marks: Literal["1"] | None = None,
        include_report: bool = False,
    ) -> LeadDetail:
        # ?include_report=1: each call in the history carries its report (event.report).
        no_query(request, frozenset({"older_marks", "include_report"}))
        async with desk_for(request, response) as lead_desk:
            return await lead_desk.detail(
                lead_id, mark_older=older_marks == "1", include_report=include_report
            )

    @router.post("/leads/{lead_id}/bring-back")
    async def bring_back(
        lead_id: UUID, command: BringBack, request: Request, response: Response
    ) -> dict[str, bool]:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            await lead_desk.bring_back(lead_id, command)
        return {"scheduled": True}

    @router.post(
        "/leads/{lead_id}/delete", response_model=LeadsDeleted, response_model_by_alias=True
    )
    async def delete_lead(
        lead_id: UUID, command: DeleteLead, request: Request, response: Response
    ) -> LeadsDeleted:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_desk.delete_leads(
                DeleteLeads(command_id=command.command_id, lead_ids=(lead_id,)), one=True
            )

    @router.post(
        "/leads/{lead_id}/dispose", response_model=LeadDetail, response_model_by_alias=True
    )
    async def dispose(
        lead_id: UUID, command: Disposition, request: Request, response: Response
    ) -> LeadDetail:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_desk.dispose(lead_id, command)

    @router.post(
        "/leads/{lead_id}/results/{event_id}/undo",
        response_model=LeadDetail,
        response_model_by_alias=True,
    )
    async def undo_result(
        lead_id: UUID, event_id: UUID, command: ResultUndo, request: Request, response: Response
    ) -> LeadDetail:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_desk.undo_result(lead_id, event_id, command)

    @router.patch("/leads/{lead_id}", response_model=LeadDetail, response_model_by_alias=True)
    async def edit_lead(
        lead_id: UUID, command: LeadEdit, request: Request, response: Response
    ) -> LeadDetail:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_desk.edit(lead_id, command)

    # ----- targets (team engine) ------------------------------------------------------

    @router.get("/targets", response_model=SellerTargets, response_model_by_alias=True)
    async def read_targets(
        request: Request, response: Response, person: UUID | None = None
    ) -> SellerTargets:
        """A seller's targets today and their progress; a manager may read a seller's."""
        no_query(request, frozenset({"person"}))
        async with desk_for(request, response) as lead_desk:
            return await team_engine.seller_targets(lead_desk, person)

    @router.put("/targets", response_model=SellerTargets, response_model_by_alias=True)
    async def write_targets(
        command: TargetsCommand, request: Request, response: Response
    ) -> SellerTargets:
        """An owner or manager sets a seller's daily and weekly targets from a day on."""
        async with desk_for(request, response, write=True) as lead_desk:
            return await team_engine.set_targets(lead_desk, command)

    # ----- revenue targets (owner meeting 28 Oct 2026; migration 0150) ------------------

    @router.get("/revenue", response_model=RevenueView, response_model_by_alias=True)
    async def read_revenue(
        request: Request, response: Response, scope: Literal["mine", "team"] = "mine"
    ) -> RevenueView:
        """This month's revenue against target, mine or the team's, and what it takes."""
        no_query(request, frozenset({"scope"}))
        async with desk_for(request, response) as lead_desk:
            return await revenue_engine.revenue(lead_desk, scope)

    @router.get("/revenue/targets", response_model=RevenueTargetsView, response_model_by_alias=True)
    async def read_revenue_targets(
        request: Request, response: Response, month: date | None = None
    ) -> RevenueTargetsView:
        """A month's revenue targets and the workspace's two revenue settings."""
        no_query(request, frozenset({"month"}))
        async with desk_for(request, response) as lead_desk:
            return await revenue_engine.targets_view(lead_desk, month)

    @router.put("/revenue/targets", response_model=RevenueTargetsView, response_model_by_alias=True)
    async def write_revenue_targets(
        command: RevenueTargetsCommand, request: Request, response: Response
    ) -> RevenueTargetsView:
        """The organisation's and sellers' monthly targets (0 clears one)."""
        async with desk_for(request, response, write=True) as lead_desk:
            return await revenue_engine.set_targets(lead_desk, command)

    @router.put(
        "/revenue/settings", response_model=RevenueTargetsView, response_model_by_alias=True
    )
    async def write_revenue_settings(
        command: RevenueSettingsCommand, request: Request, response: Response
    ) -> RevenueTargetsView:
        """Whether sellers set their own target, and the typical deal size."""
        async with desk_for(request, response, write=True) as lead_desk:
            return await revenue_engine.save_settings(lead_desk, command)

    @router.put("/revenue/prices", response_model=RevenueTargetsView, response_model_by_alias=True)
    async def write_price_list(
        command: PriceListCommand, request: Request, response: Response
    ) -> RevenueTargetsView:
        """The company's price list, where one price is not enough (worth.py)."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await worths.save_prices(lead_desk, command)

    @router.get(
        "/revenue/breakdown", response_model=RevenueBreakdownView, response_model_by_alias=True
    )
    async def read_revenue_breakdown(
        request: Request, response: Response, days: int = 30
    ) -> RevenueBreakdownView:
        """Revenue won in 7, 30 or 90 days by seller and by Inbound or Cold."""
        no_query(request, frozenset({"days"}))
        async with desk_for(request, response) as lead_desk:
            return await revenue_engine.breakdown(lead_desk, days)

    @router.get("/home/now", response_model=home_now.HomeNow, response_model_by_alias=True)
    async def read_home_now(request: Request, response: Response) -> home_now.HomeNow:
        """What the company has right now, for the picture the team's Home opens on."""
        no_query(request)
        async with in_time(REPORT_SECONDS), desk_for(request, response) as lead_desk:
            return await home_now.home_now(lead_desk)

    # ----- revenue leakage (owner, 22 Dec 2026) -----------------------------------------

    @asynccontextmanager
    async def leakage_time(
        request: Request, response: Response
    ) -> AsyncIterator[leakage_engine.SignIn]:
        """The report and its lists within their time (http/bounded_session): they sign in
        anew for each short look, with a limit on every lock and statement, and answer that
        Sales XRay is busy before the web stops waiting."""

        @asynccontextmanager
        async def sign_in() -> AsyncIterator[LeadDesk]:
            async with desk_for(request, response) as lead_desk:
                most = int(leakage_engine.BUDGET * 1000)
                await lead_desk.db.execute(text(f"SET LOCAL lock_timeout = '{LOCK_TIMEOUT_MS}ms'"))
                await lead_desk.db.execute(text(f"SET LOCAL statement_timeout = '{most}ms'"))
                yield lead_desk

        try:
            async with asyncio.timeout(leakage_engine.BUDGET):
                yield sign_in
        except TimeoutError:
            raise busy() from None
        except DBAPIError as error:
            if getattr(error.orig, "sqlstate", None) in GAVE_UP:
                raise busy() from None
            raise

    @router.get("/leakage", response_model=LeakageReport, response_model_by_alias=True)
    async def read_leakage(
        request: Request,
        response: Response,
        asked: LeakageAsked,
    ) -> LeakageReport:
        """What goes wrong with the leads the company already gets, and what it could earn
        more without it, measured on its own leads (whoever sees the team)."""
        no_query(request, LEAKAGE_FILTERS)
        async with leakage_time(request, response) as sign_in:
            return await leakage_engine.report(sign_in, asked)

    @router.get("/leakage/leads", response_model=LeakageLeads, response_model_by_alias=True)
    async def read_leakage_leads(
        request: Request,
        response: Response,
        asked: LeakageAsked,
        key: str,
        group: leakage_engine.Group = "affected",
        after: int = 0,
    ) -> LeakageLeads:
        """The leads behind one number of the report, forty at a time: those with the
        problem, those it is compared with, or those that wait now."""
        no_query(request, LEAKAGE_FILTERS | {"key", "group", "after"})
        async with leakage_time(request, response) as sign_in:
            return await leakage_engine.leads(sign_in, asked, key=key, group=group, after=after)

    @router.get(
        "/leakage/settings", response_model=LeakageSettingsView, response_model_by_alias=True
    )
    async def read_leakage_settings(request: Request, response: Response) -> LeakageSettingsView:
        """What the report counts by: how long a lead takes to buy, when one is quiet, the
        calls a lead should get, a sale's usual value and the days off."""
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await leakage_settings.show(lead_desk)

    @router.put(
        "/leakage/settings", response_model=LeakageSettingsView, response_model_by_alias=True
    )
    async def write_leakage_settings(
        command: LeakageSettingsCommand, request: Request, response: Response
    ) -> LeakageSettingsView:
        """An owner or admin sets what the report counts by; a field left out stays."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await leakage_settings.save(lead_desk, command)

    @router.put(
        "/leads/{lead_id}/deal-amount", response_model=LeadDetail, response_model_by_alias=True
    )
    async def write_deal_amount(
        lead_id: UUID, command: DealAmountCommand, request: Request, response: Response
    ) -> LeadDetail:
        """Add or correct what a Won lead was worth."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await revenue_engine.set_amount(lead_desk, lead_id, command)

    @router.post("/leads/{lead_id}/worth", response_model=LeadDetail, response_model_by_alias=True)
    async def write_worth(
        lead_id: UUID, command: WorthCommand, request: Request, response: Response
    ) -> LeadDetail:
        """What an open lead may bring: an amount, or how many it wants (worth.py)."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await worths.put(lead_desk, lead_id, command)

    @router.post("/leads/{lead_id}/refund", response_model=LeadDetail, response_model_by_alias=True)
    async def write_refund(
        lead_id: UUID, command: RefundCommand, request: Request, response: Response
    ) -> LeadDetail | JSONResponse:
        """Money given back on a Won lead: a part of it, or the whole sale (refunds.py). 409
        with ``came_back`` where Razorpay told of that amount already: the page asks, and sends
        their ids in ``another_than`` when it is another refund. 409 with ``rest_open`` where
        all that came in goes back while a part is still to pay: ``rest`` answers it."""
        no_query(request)
        asked: CameBack | refunds.RestOpen | None = None
        try:
            async with desk_for(request, response, write=True) as lead_desk:
                try:
                    return await refunds.refund(lead_desk, lead_id, command)
                except (CameBack, refunds.RestOpen) as question:
                    asked = question
                    raise
        except HTTPException:
            if asked is None:
                raise
        more: dict[str, Any] = (
            {"rest_open": asked.said()}
            if isinstance(asked, refunds.RestOpen)
            else {"came_back": [one.said() for one in asked.found]}
        )
        said = {"detail": str(asked), **more}
        return JSONResponse(said, status_code=409, headers=PRIVATE)

    @router.get("/response-ladder", response_model=response_ladder.View)
    async def response_ladder_read(request: Request, response: Response) -> response_ladder.View:
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await response_ladder.view(lead_desk)

    @router.put("/response-ladder", response_model=response_ladder.View)
    async def response_ladder_save(
        command: response_ladder.Settings, request: Request, response: Response
    ) -> response_ladder.View:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await response_ladder.save(lead_desk, command)

    @router.get("/work-queue", response_model=response_queue.View)
    async def response_queue_read(
        request: Request, response: Response, fresh: Literal["1"] | None = None
    ) -> response_queue.View:
        no_query(request, frozenset({"fresh"}))
        async with desk_for(request, response) as lead_desk:
            return await response_queue.view(lead_desk, fresh_only=fresh == "1")

    @router.get("/my-day", response_model=MyDayView, response_model_by_alias=True)
    async def read_my_day(
        request: Request, response: Response, person: UUID | None = None
    ) -> MyDayView:
        """The seller's work, ranked with why, today's numbers and targets, and what to
        show when today is empty; a manager may read a seller's."""
        no_query(request, frozenset({"person"}))
        async with desk_for(request, response) as lead_desk:
            return await team_engine.my_day_for(lead_desk, person)

    @router.get("/targets/team", response_model=TeamTargets, response_model_by_alias=True)
    async def read_team_targets(request: Request, response: Response) -> TeamTargets:
        """Every seller with targets, and how each is doing (owners and managers)."""
        async with desk_for(request, response) as lead_desk:
            return TeamTargets(sellers=await team_engine.team_progress(lead_desk))

    @router.put("/targets/team", response_model=TeamTargets, response_model_by_alias=True)
    async def write_team_targets(
        command: TeamTargetsCommand, request: Request, response: Response
    ) -> TeamTargets:
        """The same targets for several sellers, from today (owners and managers)."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return TeamTargets(sellers=await team_engine.set_team_targets(lead_desk, command))

    # ----- tasks (work-memory engine) ------------------------------------------------

    @router.post("/leads/{lead_id}/tasks", response_model=TaskView, response_model_by_alias=True)
    async def add_task(
        lead_id: UUID, command: TaskCommand, request: Request, response: Response
    ) -> TaskView:
        """A task on a lead: call back, WhatsApp, email, send a file, a meeting or other."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await task_book.TaskBook(lead_desk).create(lead_id, command)

    @router.post("/tasks", response_model=TaskView, response_model_by_alias=True)
    async def add_own_task(
        command: OwnTaskCommand, request: Request, response: Response
    ) -> TaskView:
        """A task of your own, on no lead (owner order, 30 Oct 2026): on your list. A
        manager may give one to a seller: on theirs."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await task_book.TaskBook(lead_desk).create(
                None, command, owner=command.owner_person_id
            )

    @router.get("/tasks", response_model=TaskList, response_model_by_alias=True)
    async def list_tasks(
        request: Request,
        response: Response,
        view: TaskBucket = "today",
        person: UUID | None = None,
    ) -> TaskList:
        """A seller's open tasks: overdue, today or upcoming, and how many of each."""
        no_query(request, frozenset({"view", "person"}))
        async with desk_for(request, response) as lead_desk:
            return await task_book.TaskBook(lead_desk).listing(view, person)

    @router.patch("/tasks/{task_id}", response_model=TaskView, response_model_by_alias=True)
    async def change_task(
        task_id: UUID, command: TaskChange, request: Request, response: Response
    ) -> TaskView:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await task_book.TaskBook(lead_desk).change(task_id, command)

    @router.post("/tasks/{task_id}/snooze", response_model=TaskView, response_model_by_alias=True)
    async def snooze_task(
        task_id: UUID, command: TaskSnooze, request: Request, response: Response
    ) -> TaskView:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await task_book.TaskBook(lead_desk).snooze(task_id, command)

    @router.post("/tasks/{task_id}/{action}", response_model=TaskView, response_model_by_alias=True)
    async def act_on_task(
        task_id: UUID,
        action: Literal["done", "undo", "cancel"],
        command: TaskAction,
        request: Request,
        response: Response,
    ) -> TaskView:
        """Done in one tap; undo; cancel."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            book = task_book.TaskBook(lead_desk)
            if action == "done":
                return await book.done(task_id, command)
            if action == "undo":
                return await book.undo(task_id, command)
            return await book.cancel(task_id, command)

    # Changes from AI apps and API keys (docs/product/ai-writes.md): the list, undo,
    # and the owner's switch.
    @router.get("/ai-changes")
    async def ai_changes(
        request: Request, response: Response, lead_id: UUID | None = None
    ) -> dict[str, Any]:
        no_query(request, frozenset({"lead_id"}))
        async with desk_for(request, response) as lead_desk:
            return await AiWrites(lead_desk, IN_APP).changes(lead_id=lead_id)

    @router.post("/ai-changes/{change_id}/undo")
    async def undo_ai_change(
        change_id: UUID, request: Request, response: Response
    ) -> dict[str, Any]:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await AiWrites(lead_desk, IN_APP).undo(change_id)

    @router.get("/ai-writes")
    async def ai_writes(request: Request, response: Response) -> dict[str, Any]:
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await AiWrites(lead_desk, IN_APP).describe()

    @router.put("/ai-writes")
    async def save_ai_writes(
        body: AiWritesSettings, request: Request, response: Response
    ) -> dict[str, Any]:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await AiWrites(lead_desk, IN_APP).save_settings(
                # What the page sent; an action it doesn't show keeps what is saved.
                body.expected_revision,
                body.model_dump(exclude={"expected_revision"}, exclude_unset=True),
            )

    @router.post("/leads/{lead_id}/notes", response_model=LeadDetail, response_model_by_alias=True)
    async def add_note(
        lead_id: UUID, command: NoteCommand, request: Request, response: Response
    ) -> LeadDetail:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_desk.note(lead_id, command)

    @router.post("/leads/{lead_id}/price", response_model=LeadDetail, response_model_by_alias=True)
    async def save_price(
        lead_id: UUID, command: PriceCommand, request: Request, response: Response
    ) -> LeadDetail:
        """Add, correct or take off the price that came up with a lead (price_talk.py)."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await price_talk.save(lead_desk, lead_id, command)

    @router.post(
        "/leads/{lead_id}/follow-up", response_model=LeadDetail, response_model_by_alias=True
    )
    async def follow_up(
        lead_id: UUID, command: FollowUp, request: Request, response: Response
    ) -> LeadDetail:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_desk.follow_up(lead_id, command)

    @router.post(
        "/leads/{lead_id}/messages", response_model=LeadDetail, response_model_by_alias=True
    )
    async def message(
        lead_id: UUID, command: MessageSent, request: Request, response: Response
    ) -> LeadDetail:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_desk.message(lead_id, command)

    @router.get("/capture-guard", response_model=capture_guard.CaptureGuard)
    async def capture_guard_read(
        request: Request,
        response: Response,
        days: int = Query(default=7, ge=1, le=31),
        event_id: UUID | None = None,
    ) -> capture_guard.CaptureGuard:
        no_query(request, frozenset({"days", "event_id"}))
        async with desk_for(request, response) as lead_desk:
            return await capture_guard.read(lead_desk, days=days, event_id=event_id)

    @router.get("/badge", response_model=Badge, response_model_by_alias=True)
    async def badge(
        request: Request,
        response: Response,
        fresh: Literal["1"] | None = None,
        pipeline: str | None = None,
    ) -> Badge:
        no_query(request, frozenset({"fresh", "pipeline"}))
        async with desk_for(request, response) as lead_desk:
            return await lead_desk.badge(fresh=fresh == "1", pipeline=pipeline_key(pipeline))

    @router.get("/alert", response_model=AlertText, response_model_by_alias=True)
    async def alert_summary(
        request: Request,
        response: Response,
        kind: Literal["nudge", "digest", "sweep"] | None = None,
    ) -> AlertText:
        """The words on a phone alert for several leads at once; with kind=nudge, on the
        seller's latest nudge or payment (team engine); with digest or sweep, the day's
        follow-ups or what is late and new, counted now (demo notifications)."""
        no_query(request, frozenset({"kind"}))
        async with desk_for(request, response) as lead_desk:
            if kind == "nudge":
                # A payment or a sale goes to a phone as a nudge does (``paid_push``).
                paid = await paid_push.words(lead_desk)
                return paid or await team_engine.nudge_words(lead_desk)
            if kind in ("digest", "sweep"):
                return await digest_push.words(lead_desk, kind)
            # A task of their own (no lead) just reminded (Dipak #12, 18 Dec 2026): its words,
            # unless a test, a milestone or an owner alert went to this person after it (the
            # push carries no id, so the newest wins; Codex's review on release PR 848). The
            # helpers answer for what went within their window before "now": asked as of the
            # window's length after the reminder, they answer only for what went after it.
            personal = await task_push.words(lead_desk)
            if personal is not None:
                text, sent_at = personal
                after = sent_at + task_push.NEWER_WITHIN
                return (
                    await notify_prefs.test_words(lead_desk, now=after)
                    or await revenue_push.words(lead_desk, now=after)
                    or await owner_alerts.words(lead_desk, now=after)
                    or text
                )
            # A revenue milestone just sent to this person (competitor teardown #27).
            milestone = await revenue_push.words(lead_desk)
            if milestone is not None:
                return milestone
            # A test this person just sent, or an owner alert with no lead just sent
            # (idle sellers, the day's summary).
            test = await notify_prefs.test_words(lead_desk)
            owner = test or await owner_alerts.words(lead_desk)
            if owner is not None:
                return owner
            # Their phone stopped recording, unless a lead alert went after it.
            from ac_platform.call_ai import capture_stopped

            stopped = await capture_stopped.words(lead_desk)
            if stopped is not None and not await task_push.newer_lead(lead_desk, stopped[1]):
                return stopped[0]
            # The Founders Brain's news (18 Dec 2026), unless a lead alert went after it.
            from ac_platform.ask_dipak import founders_brain_notice

            brain = await founders_brain_notice.words(lead_desk)
            if brain is not None and not await task_push.newer_lead(lead_desk, brain[1]):
                return brain[0]
            return await lead_desk.alert_summary()

    @router.get("/soon", response_model=Soon, response_model_by_alias=True)
    async def due_within_the_hour(request: Request, response: Response) -> Soon:
        """The soonest of my follow-ups, tasks and meetings due within the hour (the red
        banner)."""
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await due_soon.soon(lead_desk)

    @router.get("/pulse", response_model=pulse.Pulse, response_model_by_alias=True)
    async def leads_pulse(
        request: Request,
        response: Response,
        mark: str | None = Query(default=None, max_length=64),
    ) -> pulse.Pulse:
        """Has anything on my leads changed since ``mark``: the app's one question a minute,
        with the badge when it has, and what is due within the hour."""
        no_query(request, frozenset({"mark"}))
        async with desk_for(request, response) as lead_desk:
            return await pulse.read(lead_desk, mark)

    @router.get("/leads/{lead_id}/alert", response_model=AlertText, response_model_by_alias=True)
    async def alert_text(lead_id: UUID, request: Request, response: Response) -> AlertText:
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            from ac_platform.lead_desk.response_ladder import words

            # Somebody just paid, or the lead was won: it is no lead to call any more.
            paid = await paid_push.words(lead_desk, lead_id)
            if paid is not None:
                return paid
            # They just wrote on WhatsApp: what they said, and the way to the chat.
            wrote = await chat_push.words(lead_desk, lead_id)
            if wrote is not None:
                return wrote
            # A call push just sent to this seller for this lead (report ready, or its
            # commitments), while it is the lead's latest alert.
            ready = await report_push.call_words(lead_desk, lead_id)
            if ready is not None:
                return ready
            ladder = await words(lead_desk, lead_id)
            if ladder is not None:
                return ladder
            # An owner alert about this lead just sent to this owner or admin.
            owner = await owner_alerts.words(lead_desk, lead_id=lead_id)
            return owner or await lead_desk.alert_text(lead_id)

    @router.get("/push", response_model=PushConfig, response_model_by_alias=True)
    async def push_config(request: Request, response: Response) -> PushConfig:
        no_query(request)
        async with desk_for(request, response):
            return push.client_config(push.config(), iphone=apns.config() is not None)

    @router.post("/devices", response_model=DeviceView, response_model_by_alias=True)
    async def register_device(
        command: DeviceCommand, request: Request, response: Response
    ) -> DeviceView:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return DeviceView(registered=await lead_desk.register_device(command))

    @router.post("/devices/forget", response_model=DeviceView, response_model_by_alias=True)
    async def forget_device(
        command: DeviceCommand, request: Request, response: Response
    ) -> DeviceView:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return DeviceView(registered=await lead_desk.forget_device(command))

    @router.post("/leads/{lead_id}/assign", response_model=LeadDetail, response_model_by_alias=True)
    async def assign(
        lead_id: UUID, command: Reassign, request: Request, response: Response
    ) -> LeadDetail:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_desk.reassign(lead_id, command)

    @router.post(
        "/leads/{lead_id}/pipeline", response_model=LeadDetail, response_model_by_alias=True
    )
    async def move_pipeline(
        lead_id: UUID, command: MovePipeline, request: Request, response: Response
    ) -> LeadDetail:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_desk.move_pipeline(
                lead_id,
                pipeline=command.pipeline,
                expected_revision=command.expected_revision,
                command_id=command.command_id,
            )

    @router.post("/leads/{lead_id}/simulation", response_model=SimulationPick)
    async def simulation_pick(
        lead_id: UUID, request: Request, response: Response
    ) -> SimulationPick:
        no_query(request)
        samples = simulation.catalogue(settings.lead_desk_simulation_root)
        if not samples:
            raise HTTPException(503, "Simulated calls aren't set up here yet.", headers=PRIVATE)
        async with desk_for(request, response, write=True) as lead_desk:
            lead, business, owner_name = await lead_desk.simulation_target(lead_id)
            sample = simulation.pick(
                samples,
                language=lead.language,
                business=business,
                seed=f"{lead.id}:{lead.calls}",
            )
            if sample is None or lead.owner_person_id is None:
                raise HTTPException(503, "No test recording fits this lead.", headers=PRIVATE)
            return SimulationPick(
                sample_id=sample.sample_id,
                duration_seconds=round(sample.duration_ms / 1000),
                language_mix=sample.language_mix,
                business_name=sample.business_name,
                owner_person_id=lead.owner_person_id,
                owner_name=owner_name,
            )

    @router.get("/simulation/{sample_id}/audio")
    async def simulation_audio(sample_id: str, request: Request, response: Response) -> Any:
        no_query(request)
        path = simulation.audio_path(settings.lead_desk_simulation_root, sample_id)
        if path is None:
            raise HTTPException(404, "That test recording isn't here.", headers=PRIVATE)
        async with desk_for(request, response):
            pass  # Any signed-in desk may fetch the fictional recordings.
        return FileResponse(
            path,
            media_type="audio/mpeg",
            filename=f"{sample_id}.mp3",
            headers=PRIVATE,
        )

    @router.post("/leads/{lead_id}/calls", response_model=LeadDetail, response_model_by_alias=True)
    async def record_call(
        lead_id: UUID, command: CallRecord, request: Request, response: Response
    ) -> LeadDetail:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_desk.record_call(
                lead_id,
                command_id=command.command_id,
                submission_id=command.submission_id,
                simulated=command.simulated,
                duration_seconds=command.duration_seconds,
                sample=command.sample,
            )

    @router.post(
        "/leads/{lead_id}/calls/phone", response_model=LeadDetail, response_model_by_alias=True
    )
    async def record_phone_call(
        lead_id: UUID, command: PhoneCall, request: Request, response: Response
    ) -> LeadDetail:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_desk.record_call(
                lead_id,
                command_id=command.command_id,
                submission_id=None,
                simulated=False,
                duration_seconds=command.duration_seconds,
                away=True,
                tracked_started_at=command.tracked_started_at,
            )

    @router.post("/recording-call", response_model=PhoneLogged, response_model_by_alias=True)
    async def recording_call(
        command: RecordingCall, request: Request, response: Response
    ) -> PhoneLogged:
        no_query(request)
        # A refused recording leaves a trail (G2, 10 Dec 2026): one log line with its reason
        # (never the number), and a marker on its lead, kept although the call is refused.
        status, detail = 409, ""
        async with desk_for(request, response, write=True) as lead_desk:
            identity = request.headers.getlist("x-auto-capture-identity")
            expected = f"{lead_desk.viewer.tenant_id}:{lead_desk.viewer.person_id}"
            if identity and identity != [expected]:
                events_log.warning(
                    "recording_call_refused",
                    reason="other_identity",
                    status=409,
                    lead_id=None,
                    seconds=command.duration_seconds,
                    tenant_id=str(lead_desk.viewer.tenant_id),
                    person_id=str(lead_desk.viewer.person_id),
                )
                raise HTTPException(
                    409, "This call belongs to another workspace or seller.", headers=PRIVATE
                )
            try:
                # The refusal undoes only the recording's own work; its trail is kept.
                async with lead_desk.db.begin_nested():
                    return await lead_desk.recording_call(command)
            except DeskError as error:
                refused = await capture_refusals.record(lead_desk, command, error)
                status, detail = refused.status, str(error)
            events_log.warning(
                "recording_call_refused",
                reason=refused.reason,
                status=refused.status,
                lead_id=str(refused.lead_id) if refused.lead_id else None,
                seconds=command.duration_seconds,
                tenant_id=str(lead_desk.viewer.tenant_id),
                person_id=str(lead_desk.viewer.person_id),
                trail=refused.recorded,
            )
        raise HTTPException(status, detail, headers=PRIVATE)

    @router.get("/phone-book", response_model=PhoneBook, response_model_by_alias=True)
    async def phone_book(request: Request, response: Response) -> PhoneBook:
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await lead_desk.phone_book()

    @router.post("/phone-log", response_model=PhoneLogResult, response_model_by_alias=True)
    async def phone_log(command: PhoneLog, request: Request, response: Response) -> PhoneLogResult:
        """Work calls the phone app found in the phone's call history (UX study item 5)."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            identity = request.headers.getlist("x-auto-capture-identity")
            expected = f"{lead_desk.viewer.tenant_id}:{lead_desk.viewer.person_id}"
            if identity and identity != [expected]:
                raise DeskError(409, "The workspace changed. Open it again.")
            return await lead_desk.log_phone_calls(command)

    @router.post(
        "/leads/{lead_id}/calls/{event_id}/confirmation",
        response_model=LeadDetail,
        response_model_by_alias=True,
    )
    async def confirm_phone_call(
        lead_id: UUID,
        event_id: UUID,
        command: CallConfirmation,
        request: Request,
        response: Response,
    ) -> LeadDetail:
        from .call_evidence import confirm

        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            await confirm(lead_desk, lead_id, event_id, command)
            return await lead_desk.detail(lead_id)

    @router.post("/call-outcomes", response_model=CallOutcomesResult, response_model_by_alias=True)
    async def call_outcomes(
        command: CallOutcomes, request: Request, response: Response
    ) -> CallOutcomesResult:
        """Outcomes for the seller's own dials from what their phone kept (its recordings)."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            identity = request.headers.getlist("x-auto-capture-identity")
            expected = f"{lead_desk.viewer.tenant_id}:{lead_desk.viewer.person_id}"
            if identity and identity != [expected]:
                raise HTTPException(
                    409, "These calls belong to another workspace or seller.", headers=PRIVATE
                )
            return await lead_desk.fill_call_outcomes(command)

    @router.post(
        "/leads/{lead_id}/calls/mistake", response_model=LeadDetail, response_model_by_alias=True
    )
    async def call_mistake(
        lead_id: UUID, command: CallMistake, request: Request, response: Response
    ) -> LeadDetail:
        """Called by mistake: the call just placed counts nowhere, the lead stays as it was."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_desk.call_mistake(lead_id, command)

    @router.post(
        "/calls/{event_id}/private", response_model=LeadDetail, response_model_by_alias=True
    )
    async def call_privacy(
        event_id: UUID, command: CallPrivacy, request: Request, response: Response
    ) -> LeadDetail:
        """Mark private (Salestrail's untracked call): the seller's own phone-logged call only."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_desk.set_call_privacy(event_id, command)

    @router.post(
        "/leads/{lead_id}/recordings", response_model=LeadDetail, response_model_by_alias=True
    )
    async def attach_recording(
        lead_id: UUID, command: RecordingCommand, request: Request, response: Response
    ) -> LeadDetail:
        no_query(request)
        try:
            async with desk_for(request, response, write=True) as lead_desk:
                # A seller links their own uploads only (a call they uploaded by hand, from
                # another number too; recording_guard.may_link).
                await recording_guard.may_link(lead_desk, command.submission_id)
                return await lead_desk.attach_recording(
                    lead_id,
                    command_id=command.command_id,
                    submission_id=command.submission_id,
                    call_event_id=command.call_event_id,
                    app_call=command.app_call,
                )
        except HTTPException as refused:
            if refused.status_code != 409 or refused.detail != recording_guard.DUPLICATE:
                raise
            # The same audio is on another call (recording_guard.py): the refusal rolled its
            # transaction back, so its audit event goes in a new one.
            async with desk_for(request, response, write=True) as lead_desk:
                await recording_guard.record(
                    lead_desk, lead_id, command.submission_id, command.call_event_id
                )
            raise

    @router.get(
        "/calls/{submission_id}/lead",
        response_model=LeadDetail | None,
        response_model_by_alias=True,
    )
    async def call_lead(
        submission_id: UUID, request: Request, response: Response
    ) -> LeadDetail | None:
        """The lead this call belongs to, if the viewer may open it; null otherwise (the
        Report's Apply chips, competitor teardown #24)."""
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await lead_desk.lead_for_call(submission_id)

    @router.get("/team", response_model=Team, response_model_by_alias=True)
    async def team(request: Request, response: Response) -> Team:
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await lead_desk.team()

    @router.get("/team/choices", response_model=choices.TeamChoices, response_model_by_alias=True)
    async def team_choices(
        request: Request, response: Response, days: int = choices.DAYS
    ) -> choices.TeamChoices:
        """What a seller's languages, areas and products are picked from: the values the
        organisation's leads carry, with counts (owners and admins; owner bug #49)."""
        no_query(request, frozenset({"days"}))
        if not 7 <= days <= 365:
            raise HTTPException(422, "Pick between 7 and 365 days.", headers=PRIVATE)
        async with desk_for(request, response) as lead_desk:
            return await lead_desk.team_choices(days)

    @router.post("/team/choices/fit", response_model=choices.FitView)
    async def choices_fit(
        command: choices.FitCommand, request: Request, response: Response
    ) -> choices.FitView:
        """How many of last month's leads a seller profile would take: a read, nothing
        is saved."""
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await lead_desk.choices_fit(command)

    @router.put("/team/{person_id}", response_model=Team, response_model_by_alias=True)
    async def save_rep(
        person_id: UUID, command: RepRules, request: Request, response: Response
    ) -> Team:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_desk.save_rep(person_id, command)

    @router.get("/reports/calls", response_model=CallReport, response_model_by_alias=True)
    async def call_report(request: Request, response: Response) -> CallReport:
        """Calls by seller by day for a date range (managers; the page makes the CSV)."""
        no_query(request, frozenset({"start", "end"}))
        try:
            start = date.fromisoformat(request.query_params.get("start", ""))
            end = date.fromisoformat(request.query_params.get("end", ""))
        except ValueError:
            raise HTTPException(422, "Pick a start and an end date.", headers=PRIVATE) from None
        async with desk_for(request, response) as lead_desk:
            return await lead_desk.call_report(start, end)

    @router.get("/reports/performance", response_model=Performance, response_model_by_alias=True)
    async def performance(
        request: Request, response: Response, days: int = 7, of: str | None = None
    ) -> Performance:
        """How sales went over today, 7 or 30 days, or in one month, of=2026-10 (owners and
        admins; Home and Growth)."""
        no_query(request, frozenset({"days", "of"}))
        async with in_time(REPORT_SECONDS), desk_for(request, response) as lead_desk:
            return await lead_desk.performance(days, whole=months.first_of(of) if of else None)

    @router.get("/performance/months", response_model=months.Months, response_model_by_alias=True)
    async def performance_months(request: Request, response: Response) -> months.Months:
        """The months Growth can show, newest first, back to the first lead or call."""
        no_query(request)
        async with in_time(REPORT_SECONDS), desk_for(request, response) as lead_desk:
            return await months.seen(lead_desk)

    @router.get("/performance/sellers", response_model=Effort, response_model_by_alias=True)
    async def effort(
        request: Request,
        response: Response,
        days: int = 1,
        month: bool = False,
        on: date | None = None,
        of: str | None = None,
    ) -> Effort:
        """The Performance page: each seller's effort with Inbound and Cold apart (owners and
        admins see every seller; a seller their own); month=1 is this month so far; on is
        one chosen day for Home's date (India time, up to 90 days back); of=2026-10 is one
        whole month, however long ago."""
        no_query(request, frozenset({"days", "month", "on", "of"}))
        async with in_time(REPORT_SECONDS), desk_for(request, response) as lead_desk:
            return await lead_desk.effort(
                days, month=month, chosen=on, whole=months.first_of(of) if of else None
            )

    @router.get("/me", response_model=Me, response_model_by_alias=True)
    async def me(request: Request, response: Response) -> Me:
        """Whether new leads come to me: the account sheet's switch (UX study item 8)."""
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await lead_desk.me()

    @router.get("/availability", response_model=leave.AvailabilityList)
    async def availability(request: Request, response: Response) -> leave.AvailabilityList:
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await leave.read(lead_desk)

    @router.get("/availability/me", response_model=leave.AvailabilityView)
    async def my_availability(request: Request, response: Response) -> leave.AvailabilityView:
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return (await leave.read(lead_desk, lead_desk.viewer.person_id)).people[0]

    @router.put("/availability/{person_id}", response_model=leave.AvailabilityView)
    async def set_availability(
        person_id: UUID, command: leave.AvailabilityCommand, request: Request, response: Response
    ) -> leave.AvailabilityView:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await leave.save(lead_desk, person_id, command)

    @router.put("/me/taking", response_model=Me, response_model_by_alias=True)
    async def set_taking(command: TakingLeads, request: Request, response: Response) -> Me:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_desk.set_taking(command)

    @router.post("/me/phone", response_model=PhoneHealth, response_model_by_alias=True)
    async def report_phone(
        command: PhoneReport, request: Request, response: Response
    ) -> PhoneHealth:
        """The seller's phone setup checklist, from the page inside the phone app (item 7)."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_desk.report_phone(command)

    @router.put("/settings", response_model=Team, response_model_by_alias=True)
    async def save_settings(command: SettingsCommand, request: Request, response: Response) -> Team:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_desk.save_settings(command)

    @router.put("/nudges", response_model=Team, response_model_by_alias=True)
    async def save_nudges(command: NudgesCommand, request: Request, response: Response) -> Team:
        """Nudges on for the workspace (off by default), and off for chosen sellers."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await team_engine.save_nudges(lead_desk, command)

    @router.put("/work-hours", response_model=Team, response_model_by_alias=True)
    async def save_work_hours(
        command: WorkHoursCommand, request: Request, response: Response
    ) -> Team:
        """The team's work days and hours; outside them calls stay on phones and leads wait."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await lead_desk.save_work_hours(command)

    @router.post("/sweep")
    async def sweep(request: Request, response: Response) -> dict[str, int]:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            lead_desk._require_manager()
            return {"moved": await lead_desk.sweep()}

    @router.post("/imports/preview", response_model=ImportPreview)
    async def preview(request: Request, response: Response) -> ImportPreview:
        no_query(request)
        name = _FILE_NAME.sub("", request.headers.get("x-file-name", "leads.csv"))[:200] or "leads"
        # An Excel file's sheet picked by name (URL-encoded); none: the first with leads.
        sheet = unquote(request.headers.get("x-sheet", ""))[:100].strip() or None
        data = await _body(request, MAX_FILE_BYTES)
        async with desk_for(request, response, write=True) as lead_desk:
            return await Intake(lead_desk, app_url=app_url()).preview(name, data, sheet)

    @router.post("/imports", response_model=ImportResult)
    async def commit_import(
        command: ImportCommand, request: Request, response: Response
    ) -> ImportResult:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await Intake(lead_desk, app_url=app_url()).commit(command)

    @router.post("/imports/check", response_model=FileCheck)
    async def file_check(command: ImportCommand, request: Request, response: Response) -> FileCheck:
        """A file of new leads before it is brought in: what each stage word becomes, whose
        each owner name is and how many new leads keep it, and what becomes of every column.
        Writes nothing (owner's import study, 16 Nov 2026)."""
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await Intake(lead_desk, app_url=app_url()).check(command)

    @router.post("/imports/history-check", response_model=HistoryCheck)
    async def history_check(
        command: ImportCommand, request: Request, response: Response
    ) -> HistoryCheck:
        """A file of old leads before it is brought in: its stage words and the stage each
        reads as, how its dates read, its campaigns. Writes nothing (owner, 2 Nov 2026)."""
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await Intake(lead_desk, app_url=app_url()).history_check(command)

    @router.get("/imports", response_model=Imports, response_model_by_alias=True)
    async def recent_imports(request: Request, response: Response) -> Imports:
        """Import history: the last 48 hours' imports, for owners and admins."""
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await ImportBook(lead_desk).recent()

    @router.post(
        "/imports/{import_id}/undo", response_model=ImportUndone, response_model_by_alias=True
    )
    async def undo_import(
        import_id: UUID, command: UndoImport, request: Request, response: Response
    ) -> ImportUndone:
        """Undo import: its untouched leads go, the worked ones stay with why (audited)."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await ImportBook(lead_desk).undo(import_id, command)

    @router.get("/older-settings", response_model=older_leads.Preview)
    async def older_settings(request: Request, response: Response) -> older_leads.Preview:
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await older_leads.preview(lead_desk)

    @router.put("/older-settings")
    async def save_older_settings(
        command: older_leads.SaveSetting, request: Request, response: Response
    ) -> dict[str, Any]:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await older_leads.save(lead_desk, command, settings)

    @router.get("/sources", response_model=Sources, response_model_by_alias=True)
    async def sources(request: Request, response: Response) -> Sources:
        no_query(request)
        async with desk_for(request, response) as lead_desk:
            return await Intake(lead_desk, app_url=app_url()).sources(meta_ready=False)

    @router.post("/sources", response_model=SourceView, status_code=201)
    async def add_source(command: NewSource, request: Request, response: Response) -> SourceView:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await Intake(lead_desk, app_url=app_url()).add_source(command)

    @router.post("/sources/{source_id}/rotate", response_model=SourceView)
    async def rotate(source_id: UUID, request: Request, response: Response) -> SourceView:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await Intake(lead_desk, app_url=app_url()).rotate(source_id)

    @router.post("/sources/{source_id}/active", response_model=SourceView)
    async def set_active(
        source_id: UUID, command: _Active, request: Request, response: Response
    ) -> SourceView:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await Intake(lead_desk, app_url=app_url()).set_active(source_id, command.active)

    @router.post("/campaigns/status", response_model=CampaignStatusSaved)
    async def campaign_status(
        command: CampaignStatusCommand, request: Request, response: Response
    ) -> CampaignStatusSaved:
        """An owner or admin marks a campaign Live, Paused or Ended (owner, 2 Nov 2026)."""
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            revision = await lead_desk.set_campaign_status(command)
            return CampaignStatusSaved(key=command.key, status=command.status, revision=revision)

    @router.post("/sources/{source_id}/sync", response_model=ImportResult)
    async def sync(source_id: UUID, request: Request, response: Response) -> ImportResult:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await Intake(lead_desk, app_url=app_url()).sync_sheet(source_id)

    @router.post("/sandbox/seed", response_model=ImportResult)
    async def seed(command: SeedCommand, request: Request, response: Response) -> ImportResult:
        no_query(request)
        async with desk_for(request, response, write=True) as lead_desk:
            return await Intake(lead_desk, app_url=app_url()).seed_sandbox(command)

    @router.post("/capture/{source_id}", status_code=202)
    async def capture(source_id: UUID, request: Request, response: Response) -> dict[str, Any]:
        """A website form or another system sends one lead. No cookie, no session. The lead
        is kept, or refused with the reason (422)."""
        response.headers.update({"Cache-Control": "no-store"})
        same_host(request)
        token = (
            request.headers.get("x-lead-desk-key")
            or request.headers.get("authorization", "").removeprefix("Bearer ").strip()
            or request.query_params.get("key", "")
        )
        if not token or len(token) > 128:
            raise HTTPException(401, "Send the source key.", headers={"Cache-Control": "no-store"})
        record = _record(await _body(request, _CAPTURE_MAX), request.headers.get("content-type"))
        record.pop("key", None)
        try:
            async with ctx.sessions() as database, database.begin():
                lead_id, outcome = await Intake.capture(
                    database, source_id, token, record, app_url=app_url()
                )
        except DeskError as error:
            raise HTTPException(
                error.status, str(error), headers={"Cache-Control": "no-store"}
            ) from None
        if outcome == "skipped":
            raise HTTPException(
                422,
                "This lead has no name, phone number or email, so it wasn't saved. "
                "Send at least one of them.",
                headers={"Cache-Control": "no-store"},
            )
        return {"received": True, "outcome": outcome, "lead_id": lead_id}

    application.include_router(router)
    # The Bin's 30-day purge (shelf.py): off since 20 Nov 2026 (shelf.AUTOMATIC_PURGE).
    shelf.attach(application, ctx.sessions, settings.environment)
    push.attach(application, ctx.sessions, settings.environment)
    # Leads a release's hold kept for later (lead_desk/spool.py), filed every minute.
    spool.attach(application, ctx.sessions, settings.environment, app_url=app_url())


async def _body(request: Request, limit: int) -> bytes:
    raw = bytearray()
    try:
        async with asyncio.timeout(15):
            async for chunk in request.stream():
                if len(raw) + len(chunk) > limit:
                    raise HTTPException(413, "That's too large to send.", headers=PRIVATE)
                raw.extend(chunk)
    except (TimeoutError, ClientDisconnect):
        raise HTTPException(408, "The upload stopped. Try again.", headers=PRIVATE) from None
    return bytes(raw)


def _record(raw: bytes, content_type: str | None) -> dict[str, Any]:
    kind = (content_type or "").split(";", 1)[0].strip().lower()
    try:
        if kind == "application/x-www-form-urlencoded":
            pairs = parse_qsl(raw.decode(), keep_blank_values=False, max_num_fields=200)
            return {name[:120]: value[:2000] for name, value in pairs}
        value = json.loads(raw)
    except (UnicodeDecodeError, ValueError, RecursionError):
        raise HTTPException(
            422, "Send the lead as JSON or as a form.", headers={"Cache-Control": "no-store"}
        ) from None
    if not isinstance(value, dict):
        raise HTTPException(
            422, "Send one lead as a JSON object.", headers={"Cache-Control": "no-store"}
        )
    return value
