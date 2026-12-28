"""Lead stages routes for the Sales XRay CRM (/v1/lead-desk/journey).

- ``GET /journey``: the business's stages, what each means, and how many leads sit in
  each (everyone in the workspace: sellers pick from them). Owners and admins change
  them: ``PUT /journey`` (the whole list), ``POST /journey/template`` (an industry
  profile), ``POST /journey/guess`` (what a name probably means, while typing).
- ``GET /journey/templates``: the industry profiles.
- ``GET /journey/history``: the last saves, newest first.
- ``POST /leads/{id}/stage``: move a lead to one of the business's stages without a
  call ("Site visit done"); the lead's owner or a manager. Lead OS (24 Oct 2026): the
  move goes through the stage list's moves (409 says where it can go), and gives what
  the stage needs (422 says what): a Lost or Junk reason, why a call didn't connect,
  the next follow-up, or the meeting.
- ``POST /leads/{id}/reopen``: back to work from Won, Lost or Junk, on the same lead.
- ``POST /leads/{id}/meetings`` books or moves the lead's meeting;
  ``POST /meetings/{id}/done`` (it happened) and ``POST /meetings/{id}/not-held``
  (missed or cancelled, and where the lead stands now).
- ``GET /board`` (every live stage as a column, each lead once) and
  ``GET /board/column`` (the next cards of one column).
- ``GET /journey/ads``: every ad platform: set up or not, where stages go, each stage's
  match in plain words, and what went lately. ``PUT /journey/ads/{platform}`` sets
  where and whether; ``PUT /journey/ads/{platform}/matches`` confirms matches;
  ``POST /journey/ads/events/{id}/retry`` tries a refused event again.
- ``GET /journey/summary``: one line for Connected apps.
- ``GET /pipelines``, ``POST /pipelines`` (a name, a kind of business and the lead
  sources it takes) and ``PATCH /pipelines/{key}``: the organisation's pipelines. Every
  stage route above takes ``?pipeline=`` (default ``main``); a lead's own routes use its
  pipeline. A pipeline also says what it is for (sales, partners, suppliers, experts), its
  word and who may open it (``purposes_write.py``): ``POST /pipelines/{key}/purpose/preview``
  says first what a change does. Somebody who may not open a list doesn't see it here.

Same workspace rule as the CRM's own routes: an organisation workspace, an active
member. Nothing here shows a price or cost.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID, uuid4

import httpx
from fastapi import APIRouter, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field
from sqlalchemy import select

from ac_platform.conversation_intelligence.sales_xray_tenants import SALES_XRAY_MEMBER_ROLES
from ac_platform.http.auth import require_safe_origin
from ac_platform.http.bounded_session import REPORT_SECONDS, in_time
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.kernel.errors import DomainError
from ac_platform.lead_desk import meetings as meeting_rows
from ac_platform.lead_desk import (
    outbound,
    purposes,
    purposes_write,
    routing_rules,
    sender,
    visit_tools,
)
from ac_platform.lead_desk.contracts import (
    DEAL_AMOUNT_MAX,
    Board,
    BulkJob,
    Contact,
    LeadDetail,
    MeetingClosed,
    MeetingCommand,
    MeetingDone,
    MeetingInput,
    MeetingMode,
    MoveVia,
    PipelineReport,
    Reopen,
    StageMove,
)
from ac_platform.lead_desk.journey import catalogue, engine, mapping, pipelines, signals
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.lead_desk.journey.model import Journey, JourneyError
from ac_platform.lead_desk.journey.providers import oauth
from ac_platform.lead_desk.journey.templates import (
    KIND_WORDS,
    LIST_KIND_WORDS,
    LIST_TEMPLATES,
    MILESTONE_KIND,
    MILESTONE_WORDS,
    TEMPLATES,
    guess_milestone,
    list_template,
    template,
)
from ac_platform.lead_desk.journey.transitions import needs_of
from ac_platform.lead_desk.models import LeadDeskSettings, LeadJourneyVersion, LeadMeeting
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer, owner_names, person_name
from ac_platform.lead_desk.vocabulary import Reason
from ac_platform.tenancy.models import Membership, Organisation

PRIVATE = {"Cache-Control": "private, no-store", "Vary": "Cookie"}
NO_STORE = {"Cache-Control": "no-store"}


class _Command(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True, str_strip_whitespace=True)


class _View(BaseModel):
    model_config = ConfigDict(populate_by_name=True)


# ----- shapes -----------------------------------------------------------------------------


class ReasonItem(_View):
    key: str
    label: str


class StageView(_View):
    key: str
    label: str
    kind: str
    kind_words: str = Field(alias="kindWords")
    milestone: str
    meaning: str
    archived: bool
    origin: str
    leads: int
    # Lead OS: where a lead may go from it (None: anywhere), what it asks on the way
    # in, its Lost or Junk reasons, and how long a lead may sit in it.
    moves: list[str] | None = None
    needs: list[str] | None = None
    reasons: list[ReasonItem] | None = None
    rot_hours: int | None = Field(default=None, alias="rotHours")
    # The stage editor (stages-views-sources.md §3): "Sellers see this", its colour token
    # (null: by its kind) and the first stage's name on the Cold Leads side.
    visible: bool = True
    color: str | None = None
    cold_label: str | None = Field(default=None, alias="coldLabel")
    # What the team is asked for before a lead comes in here, the usual rules counted in
    # (``needs`` is only what this list said itself).
    must_give: list[str] = Field(default_factory=list, alias="mustGive")


class JourneyView(_View):
    version: int
    industry: str | None
    saved_at: datetime | None = Field(alias="savedAt")
    saved_by: str | None = Field(alias="savedBy")
    stages: list[StageView]
    can_edit: bool = Field(alias="canEdit")
    kinds: dict[str, str]
    meanings: dict[str, str]
    pipeline: str = "main"


class PipelineView(_View):
    key: str
    name: str
    position: int
    main: bool
    # The lead source kinds whose new leads come here; main takes every other one.
    sources: list[str]
    industry: str | None
    leads: int
    # What the list is for, its own word ("creator") and who may open it (managers see
    # that). All left out for Sales.
    purpose: str = Field(default=purposes.SALES, exclude_if=lambda v: v == purposes.SALES)
    word: str | None = Field(default=None, exclude_if=lambda v: v is None)
    people: list[UUID] | None = Field(default=None, exclude_if=lambda v: v is None)


class PipelinesView(_View):
    pipelines: list[PipelineView]
    # Every lead source a pipeline can take, in the page's words.
    sources: dict[str, str]
    can_edit: bool = Field(alias="canEdit")
    # The purpose just changed: the job, for Undo (POST /leads/bulk-jobs/{id}/undo).
    job: BulkJob | None = Field(default=None, exclude_if=lambda v: v is None)


class PipelineCommand(_Command):
    name: str = Field(min_length=1, max_length=60)
    # A kind of business; a list that is not sales starts with its purpose's own stages.
    template: str | None = Field(default=None, min_length=1, max_length=40)
    sources: list[str] = Field(default_factory=list, max_length=12)
    purpose: purposes_write.Purpose = "sales"
    word: str | None = Field(default=None, max_length=60)
    people: list[UUID] | None = Field(default=None, max_length=purposes_write.MAX_PEOPLE)


class PipelineChange(_Command):
    name: str | None = Field(default=None, max_length=60)
    sources: list[str] | None = Field(default=None, max_length=12)
    # What it is for (the preview's numbers repeated), its word, and who may open it.
    command_id: UUID | None = Field(default=None, alias="commandId")
    purpose: purposes_write.Purpose | None = None
    word: str | None = Field(default=None, max_length=60)
    people: list[UUID] | None = Field(default=None, max_length=purposes_write.MAX_PEOPLE)
    # Where the people of today's stages go; given, the purpose's own stages are taken.
    places: dict[str, str] | None = Field(default=None, max_length=640)
    confirm_people: int | None = Field(default=None, alias="confirmPeople", ge=0)
    confirm_amount: int | None = Field(default=None, alias="confirmAmount", ge=0)


class PurposeCommand(_Command):
    purpose: purposes_write.Purpose
    people: list[UUID] | None = Field(default=None, max_length=purposes_write.MAX_PEOPLE)
    places: dict[str, str] | None = Field(default=None, max_length=640)


class TemplateStageView(_View):
    label: str
    kind: str
    milestone: str


class TemplateView(_View):
    id: str
    name: str
    blurb: str
    icon: str
    stages: list[TemplateStageView]


class ReasonCommand(_Command):
    key: str = Field(min_length=1, max_length=40)
    label: str = Field(min_length=1, max_length=60)


class StageCommand(_Command):
    key: str | None = Field(default=None, max_length=40)
    label: str = Field(max_length=60)
    kind: str | None = Field(default=None, max_length=16)
    milestone: str | None = Field(default=None, max_length=24)
    archived: bool = False
    origin: str | None = Field(default=None, max_length=16)
    ref: str | None = Field(default=None, max_length=80)
    # Lead OS rules; left out, a stage keeps what it had.
    moves: list[str] | None = Field(default=None, max_length=journeys.MAX_LIVE)
    needs: list[str] | None = Field(default=None, max_length=6)
    reasons: list[ReasonCommand] | None = Field(default=None, max_length=journeys.MAX_REASONS)
    rot_hours: int | None = Field(default=None, alias="rotHours", ge=1, le=journeys.MAX_ROT_HOURS)
    # The stage editor; left out, a stage keeps what it had ("" clears a colour or name).
    visible: bool | None = None
    color: str | None = Field(default=None, max_length=16)
    cold_label: str | None = Field(default=None, alias="coldLabel", max_length=60)


class JourneyCommand(_Command):
    expected_version: int = Field(alias="expectedVersion", ge=0)
    stages: list[StageCommand] = Field(min_length=1, max_length=journeys.MAX_ALL)
    # Where the leads of a stage the page removed go (its key -> a stage of the new list);
    # left out, they stay in the removed stage's kind (stages-views-sources.md §3).
    places: dict[str, str] = Field(default_factory=dict, alias="map")


class TemplateCommand(_Command):
    expected_version: int = Field(alias="expectedVersion", ge=0)
    template: str = Field(max_length=40)
    # Where the leads of today's columns go (today's stage key -> the new list's stage
    # key); a column left out keeps its leads where they stand (Lead OS, L4).
    places: dict[str, str] = Field(default_factory=dict, alias="map")


class TemplateLanding(_View):
    """Where the leads of one current stage land under a new list (Lead OS, L4)."""

    from_key: str = Field(alias="fromKey")
    from_label: str = Field(alias="fromLabel")
    to_label: str = Field(alias="toLabel")
    to_key: str = Field(alias="toKey")
    leads: int
    # The new list's stages these leads may be put in instead (the install's map).
    choices: list[str]


def wanted(command: TemplateCommand) -> dict[str, str]:
    """The install's map, bounded: one entry per stage of today's list at most."""
    if len(command.places) > journeys.MAX_ALL:
        raise JourneyError("Pick where leads go for fewer stages.")
    return dict(command.places)


class TemplatePreview(_View):
    template: str
    stages: list[StageView]
    landings: list[TemplateLanding]


class GuessCommand(_Command):
    label: str = Field(max_length=60)


class GuessView(_View):
    milestone: str
    meaning: str
    kind: str
    kind_words: str = Field(alias="kindWords")


class HistoryItem(_View):
    version: int
    note: str
    by: str | None
    at: datetime


class MeetingBody(_Command):
    starts_at: AwareDatetime = Field(alias="startsAt")
    duration_minutes: int = Field(default=30, alias="durationMinutes", ge=5, le=480)
    mode: MeetingMode
    link: str | None = Field(default=None, max_length=500)
    location: str | None = Field(default=None, max_length=300)
    agenda: str | None = Field(default=None, max_length=1000)

    def as_input(self) -> MeetingInput:
        return MeetingInput(
            starts_at=self.starts_at,
            duration_minutes=self.duration_minutes,
            mode=self.mode,
            link=self.link,
            location=self.location,
            agenda=self.agenda,
        )


class MoveCommand(_Command):
    command_id: UUID = Field(alias="commandId")
    expected_revision: int = Field(alias="expectedRevision", ge=1)
    step: str = Field(max_length=40)
    note: str | None = Field(default=None, max_length=500)
    # Lead OS: what the stage asks for (only what it needs is required).
    reason: str | None = Field(default=None, max_length=40)
    reason_note: str | None = Field(default=None, alias="reasonNote", max_length=500)
    nc_reason: Reason | None = Field(default=None, alias="ncReason")
    next_action_at: AwareDatetime | None = Field(default=None, alias="nextActionAt")
    next_action_note: str | None = Field(default=None, alias="nextActionNote", max_length=500)
    meeting: MeetingBody | None = None
    contact: Contact | None = None
    source: Literal["seller", "ai_suggestion"] = "seller"
    suggestion_ref: str | None = Field(default=None, alias="suggestionRef", max_length=120)
    via: MoveVia | None = None
    # Whole rupees; every move to Won needs it (revenue targets, migration 0150).
    amount: int | None = Field(default=None, ge=1, le=DEAL_AMOUNT_MAX)

    def as_move(self) -> StageMove:
        return StageMove(
            command_id=self.command_id,
            expected_revision=self.expected_revision,
            step=self.step,
            note=self.note,
            outcome_reason=self.reason,
            reason_note=self.reason_note,
            nc_reason=self.nc_reason,
            next_action_at=self.next_action_at,
            next_action_note=self.next_action_note,
            meeting=self.meeting.as_input() if self.meeting else None,
            contact=self.contact,
            source=self.source,
            suggestion_ref=self.suggestion_ref,
            via=self.via,
            amount=self.amount,
        )


class MoveView(_View):
    lead_id: UUID = Field(alias="leadId")
    revision: int
    stage: str
    step: str
    step_label: str = Field(alias="stepLabel")
    stage_at: datetime | None = Field(default=None, alias="stageAt")
    meeting_id: UUID | None = Field(default=None, alias="meetingId")


class MatchView(_View):
    stage_key: str = Field(alias="stageKey")
    stage_label: str = Field(alias="stageLabel")
    kind: str
    milestone: str
    suggested: str | None
    saved: str | None
    state: Literal["on", "off", "new"]
    words: str | None


class AdEventView(_View):
    id: UUID
    provider: str
    lead_id: UUID = Field(alias="leadId")
    lead_name: str = Field(alias="leadName")
    stage_label: str = Field(alias="stageLabel")
    event_name: str = Field(alias="eventName")
    status: str
    attempts: int
    event_time: datetime = Field(alias="eventTime")
    delivered_at: datetime | None = Field(alias="deliveredAt")
    error: str | None
    test: bool


class OptionView(_View):
    id: str
    words: str


class ProviderView(_View):
    id: str
    name: str
    brand: str
    naming: str
    learns: str
    reaches: str
    destination_words: str = Field(alias="destinationWords")
    manual_destination: str | None = Field(default=None, alias="manualDestination")
    connect_path: str | None = Field(default=None, alias="connectPath")
    available: bool
    configured: bool
    connected: bool
    destination: dict[str, str] | None
    on: bool
    test_code: str | None = Field(alias="testCode")
    since: datetime | None
    matches: list[MatchView]
    options: list[OptionView] = Field(default_factory=list)
    needs_check: int = Field(alias="needsCheck")
    confirmed_at: datetime | None = Field(alias="confirmedAt")
    counts: dict[str, int]
    last_delivered_at: datetime | None = Field(alias="lastDeliveredAt")
    waiting_on: str | None = Field(alias="waitingOn")


class AdsView(_View):
    version: int
    providers: list[ProviderView]
    recent: list[AdEventView]
    settling: int
    sends_at: datetime | None = Field(alias="sendsAt")


class DestinationCommand(_Command):
    destination_id: str = Field(alias="destinationId", min_length=1, max_length=64)
    destination_name: str = Field(alias="destinationName", min_length=1, max_length=120)
    on: bool
    test_code: str | None = Field(default=None, alias="testCode", max_length=32)
    # Google: "people who fill our forms are told" (kept with who said so and when).
    consent: bool = False


class QualityView(_View):
    score: float
    events: int
    keys: dict[str, int]


class DestinationView(_View):
    id: str
    name: str


class MatchesCommand(_Command):
    expected_version: int = Field(alias="expectedVersion", ge=0)
    events: dict[str, str | None]


class SuggestionView(_View):
    ref: str
    label: str
    source: str
    workflow: str
    milestone: str
    meaning: str
    kind: str
    kind_words: str = Field(alias="kindWords")


class LeadSuggestionView(_View):
    step: str
    label: str
    kind: str
    why: str
    at: datetime


class SummaryView(_View):
    stages: int
    industry: str | None
    providers_on: list[str] = Field(alias="providersOn")
    needs_check: int = Field(alias="needsCheck")
    last_delivered_at: datetime | None = Field(alias="lastDeliveredAt")


# Where each platform's Connect starts (Meta and Google: Lead sources' own routes).
CONNECT_PATHS: dict[str, str] = {
    "meta": "/v1/lead-desk/meta/connect",
    "google_ads": "/v1/lead-desk/google/connect",
    **{provider: f"/v1/lead-desk/{slug}/connect" for provider, slug in oauth.SLUGS.items()},
}

# Planned platforms, shown as coming while their adapters are not here yet.
_COMING: dict[str, tuple[str, str]] = {
    "google_ads": ("Google Ads", "googleads"),
    "linkedin": ("LinkedIn", "linkedin"),
    "tiktok": ("TikTok", "tiktok"),
    "microsoft_ads": ("Microsoft Ads", "microsoft"),
}


def waiting_words(provider: str, code: str | None) -> str | None:
    """Why events wait on the customer, in words, or None when nothing waits on them."""
    if code is None:
        return None
    if provider == "meta":
        if code in ("meta_190", "meta_102", "not_connected"):
            return "Meta ended the connection. Continue with Meta again to keep sending stages."
        if code in ("meta_10", "meta_3") or (code.startswith("meta_2") and len(code) == 8):
            return (
                "Meta didn't allow sending to this dataset. Continue with Meta again and allow "
                "your ad account and dataset."
            )
    if provider == "google_ads":
        if "terms_not_signed" in code or "conditions_not_signed" in code:
            return "In Google Ads, open Goals, then Settings, and accept the customer data terms."
        if "enhanced_conversions" in code:
            return (
                "In Google Ads, open Goals, then Settings, and turn on enhanced conversions "
                "for leads."
            )
        if "denied_consent" in code:
            return "Google says ad consent is denied in this Google Ads account. Check it there."
        if code == "google_consent":
            return "Say that the people on your forms are told, then your stages can go to Google."
        if "service_disabled" in code:
            return "Sending to Google is switched off in Sales XRay's Google project."
        if "invalid_conversion_action" in code or code == "google_no_action":
            return "Switch Google off and on again: its conversion actions are made anew."
        if code == "google_new_action":
            return None  # nobody has to do anything: Google needs a few hours (tracking.py)
        if code == "not_connected" or "permission" in code or "scope" in code:
            return "Continue with Google again and allow Sales XRay to manage conversions."
    if code == "not_connected":
        return "Connect it again to keep sending stages."
    return None


def _epoch(value: int | None) -> datetime | None:
    return datetime.fromtimestamp(value, UTC) if value else None


def journey_view(journey: Journey, counts: dict[str, int], can_edit: bool) -> JourneyView:
    kinds = KIND_WORDS if journey.sells else {**KIND_WORDS, **LIST_KIND_WORDS}
    return JourneyView(
        version=journey.version,
        industry=journey.industry,
        saved_at=journey.saved_at,
        saved_by=str(journey.saved_by) if journey.saved_by else None,
        stages=[
            StageView(
                key=stage.key,
                label=stage.label,
                kind=stage.kind,
                kind_words=kinds[stage.kind],
                milestone=stage.milestone,
                meaning=MILESTONE_WORDS[stage.milestone],
                archived=stage.archived,
                origin=stage.origin,
                leads=counts.get(stage.key, 0),
                moves=list(stage.moves) if stage.moves is not None else None,
                needs=list(stage.needs) if stage.needs is not None else None,
                reasons=[ReasonItem(key=key, label=label) for key, label in stage.reasons]
                if stage.reasons is not None
                else None,
                rot_hours=stage.rot_hours,
                visible=not stage.hidden,
                color=stage.color,
                cold_label=stage.cold_label,
                must_give=list(needs_of(stage)[0]),
            )
            for stage in journey.stages
        ],
        can_edit=can_edit,
        kinds=dict(KIND_WORDS if journey.sells else LIST_KIND_WORDS),
        meanings=dict(MILESTONE_WORDS),
        pipeline=journey.pipeline,
    )


def match_words(provider: str, name: str | None) -> str | None:
    if name is None:
        return None
    option = mapping.spec(provider).option(name)
    return option.words if option else f"“{name}”"


def install_journey_http(application: FastAPI, ctx: RouteContext) -> None:
    router = APIRouter(prefix="/v1/lead-desk", tags=["lead-desk"])
    settings = ctx.settings
    read_actor = getattr(ctx.require_actor, "read_only", ctx.require_actor)

    def same_host(request: Request) -> None:
        if not settings.is_sales_xray_host(request.url.hostname):
            raise HTTPException(404, "Leads are unavailable here.", headers=NO_STORE)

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
                yield LeadDesk(
                    auth.database,
                    Viewer(
                        person_id=actor.person_id,
                        tenant_id=tenant_id,
                        role=row[0],
                        name=person_name(row[1]),
                        session_id=actor.session_id,
                    ),
                )
        except JourneyError as error:
            raise HTTPException(422, str(error), headers=PRIVATE) from None
        except DeskError as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None
        except DomainError:
            raise HTTPException(401, "Sign in to see your leads.", headers=PRIVATE) from None

    async def current(desk: LeadDesk, pipeline: str = journeys.MAIN_PIPELINE) -> JourneyView:
        journey = await journeys.read(desk.db, desk.tenant_id, pipeline)
        counts = await journeys.lead_counts(desk.db, desk.tenant_id, journey)
        return journey_view(journey, counts, desk.viewer.can_manage)

    async def known(desk: LeadDesk, key: str) -> str:
        """The pipeline's key, when the organisation has it and this person may open it (422
        otherwise, in the same words)."""
        found = await purposes_write.opened(desk, await pipelines.listed(desk.db, desk.tenant_id))
        return pipelines.find(found, key).key

    async def pipelines_view(desk: LeadDesk) -> PipelinesView:
        found = await purposes_write.opened(desk, await pipelines.listed(desk.db, desk.tenant_id))
        rules = purposes.read(await purposes_write.config_of(desk))
        totals = await pipelines.lead_totals(desk.db, desk.tenant_id)
        views = []
        for item in found:
            journey = await journeys.read(desk.db, desk.tenant_id, item.key)
            rule = rules.get(item.key)
            views.append(
                PipelineView(
                    key=item.key,
                    name=item.name,
                    position=item.position,
                    main=item.main,
                    sources=list(item.sources),
                    industry=journey.industry,
                    leads=totals.get(item.key, 0),
                    purpose=rule.purpose if rule else purposes.SALES,
                    word=rule.word if rule else None,
                    people=sorted(rule.people, key=str)
                    if rule and desk.viewer.can_manage
                    else None,
                )
            )
        return PipelinesView(
            pipelines=views, sources=dict(pipelines.SOURCES), can_edit=desk.viewer.can_manage
        )

    # ----- routing rules (owner, 27 Oct 2026: "smarter" lead rules; lead_desk/routing_rules.py)

    @router.get(
        "/routing-rules",
        response_model=routing_rules.RoutingView,
        response_model_by_alias=True,
    )
    async def read_routing(request: Request, response: Response) -> routing_rules.RoutingView:
        """The workspace's routing rules, the sources and sellers they can name, and the form
        questions recent leads answered (owners and managers)."""
        async with desk_for(request, response) as desk:
            return await desk.routing_view()

    @router.put(
        "/routing-rules",
        response_model=routing_rules.RoutingView,
        response_model_by_alias=True,
    )
    async def save_routing(
        command: routing_rules.RoutingCommand, request: Request, response: Response
    ) -> routing_rules.RoutingView:
        """Replace the rules, top to bottom, under the settings' revision."""
        async with desk_for(request, response, write=True) as desk:
            return await desk.save_routing(command)

    @router.post(
        "/routing-rules/try",
        response_model=routing_rules.TryView,
        response_model_by_alias=True,
    )
    async def try_routing(
        lead: routing_rules.TryLead, request: Request, response: Response
    ) -> routing_rules.TryView:
        """Where a lead like this would go now, and why. Nothing is saved or given out."""
        async with desk_for(request, response) as desk:
            return await desk.try_routing(lead)

    # ----- pipelines ----------------------------------------------------------------------

    @router.get("/pipelines", response_model=PipelinesView, response_model_by_alias=True)
    async def list_pipelines(request: Request, response: Response) -> PipelinesView:
        async with desk_for(request, response) as desk:
            return await pipelines_view(desk)

    @router.post("/pipelines", response_model=PipelinesView, response_model_by_alias=True)
    async def create_pipeline(
        command: PipelineCommand, request: Request, response: Response
    ) -> PipelinesView:
        """A new pipeline with a kind of business's stages (or, for a list that is not sales,
        its purpose's own), taking the sources picked."""
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            sells = command.purpose == purposes.SALES
            profile = (
                next((item for item in TEMPLATES if item.id == command.template), None)
                if sells
                else list_template(command.purpose)
            )
            if profile is None:
                raise JourneyError("Pick one of the listed kinds of business.")
            made = await pipelines.create(
                desk.db,
                desk.tenant_id,
                name=command.name,
                sources=command.sources,
                by=desk.viewer.person_id,
                now=desk.now,
            )
            await purposes_write.start(
                desk, made.key, command.purpose, word=command.word, people=command.people
            )
            before = await journeys.read(desk.db, desk.tenant_id, made.key)
            await journeys.save(
                desk.db,
                desk.tenant_id,
                stages=journeys.from_profile(profile, before, {}, sells=sells),
                industry=profile.id,
                expected_version=before.version,
                note=f"Used the {profile.name} stages",
                by=desk.viewer.person_id,
                now=desk.now,
                pipeline=made.key,
            )
            return await pipelines_view(desk)

    @router.patch("/pipelines/{key}", response_model=PipelinesView, response_model_by_alias=True)
    async def change_pipeline(
        key: str, command: PipelineChange, request: Request, response: Response
    ) -> PipelinesView:
        """Rename a pipeline, pick the lead sources whose new leads come to it, or change what
        it is for, its word and who may open it."""
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            await pipelines.change(
                desk.db,
                desk.tenant_id,
                key,
                name=command.name,
                sources=command.sources,
                by=desk.viewer.person_id,
                now=desk.now,
            )
            job = None
            if (command.purpose, command.word, command.people) != (None, None, None):
                job = await purposes_write.change(
                    desk,
                    key,
                    job_id=command.command_id or uuid4(),
                    purpose=command.purpose,
                    word=command.word,
                    people=command.people,
                    places=command.places,
                    confirm_people=command.confirm_people,
                    confirm_amount=command.confirm_amount,
                )
            view = await pipelines_view(desk)
            return view.model_copy(update={"job": job}) if job is not None else view

    @router.post("/pipelines/{key}/purpose/preview", response_model=purposes_write.PurposePreview)
    async def preview_purpose(
        key: str, command: PurposeCommand, request: Request, response: Response
    ) -> purposes_write.PurposePreview:
        """What changing this list's purpose would do: who leaves or joins the sales numbers,
        the won money that goes with them, and where each of its stages goes."""
        async with desk_for(request, response, write=True) as desk:
            return await purposes_write.preview(
                desk, key, command.purpose, places=command.places, people=command.people
            )

    async def lock_settings(desk: LeadDesk) -> LeadDeskSettings:
        """The workspace's Lead Desk settings row, locked; made when missing. Writing
        these parts never moves the revision (not the team settings form)."""
        row = await desk.db.get(LeadDeskSettings, desk.tenant_id, with_for_update=True)
        if row is None:
            row = LeadDeskSettings(
                tenant_id=desk.tenant_id,
                revision=1,
                config={},
                updated_by_person_id=None,
                updated_at=desk.now,
            )
            desk.db.add(row)
        return row

    # ----- stages -------------------------------------------------------------------------

    @router.get("/journey", response_model=JourneyView, response_model_by_alias=True)
    async def journey(
        request: Request,
        response: Response,
        pipeline: str = Query(default=journeys.MAIN_PIPELINE, max_length=40),
    ) -> JourneyView:
        async with desk_for(request, response) as desk:
            return await current(desk, await known(desk, pipeline))

    @router.get(
        "/journey/templates", response_model=list[TemplateView], response_model_by_alias=True
    )
    async def journey_templates(
        request: Request,
        response: Response,
        pipeline: str = Query(default=journeys.MAIN_PIPELINE, max_length=40),
    ) -> list[TemplateView]:
        async with desk_for(request, response) as desk:
            config = await purposes_write.config_of(desk)
            sells = purposes.purpose_of(config, pipeline) == purposes.SALES
            return [
                TemplateView(
                    id=item.id,
                    name=item.name,
                    blurb=item.blurb,
                    icon=item.icon,
                    stages=[
                        TemplateStageView(label=s.label, kind=s.kind, milestone=s.milestone)
                        for s in item.stages
                    ],
                )
                for item in (TEMPLATES if sells else LIST_TEMPLATES)
            ]

    @router.put("/journey", response_model=JourneyView, response_model_by_alias=True)
    async def save_journey(
        command: JourneyCommand,
        request: Request,
        response: Response,
        pipeline: str = Query(default=journeys.MAIN_PIPELINE, max_length=40),
    ) -> JourneyView:
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            key = await known(desk, pipeline)
            before = await journeys.read(desk.db, desk.tenant_id, key)
            counts = await journeys.lead_counts(desk.db, desk.tenant_id, before)
            stages = journeys.build(
                [item.model_dump(exclude_none=True) for item in command.stages], before, counts
            )
            if len(command.places) > journeys.MAX_ALL:
                raise JourneyError("Pick where leads go for fewer stages.")
            draft = Journey(before.version + 1, before.industry, stages, pipeline=key)
            places = journeys.check_places(before, draft, command.places)
            after = await journeys.save(
                desk.db,
                desk.tenant_id,
                stages=stages,
                industry=before.industry,
                expected_version=command.expected_version,
                note=journeys.change_note(before, stages),
                by=desk.viewer.person_id,
                now=desk.now,
                pipeline=key,
            )
            if places:
                # A removed stage's leads go where the manager picked, history kept.
                await desk.place_leads(before, after, places)
            return await current(desk, key)

    @router.post("/journey/template", response_model=JourneyView, response_model_by_alias=True)
    async def use_template(
        command: TemplateCommand,
        request: Request,
        response: Response,
        pipeline: str = Query(default=journeys.MAIN_PIPELINE, max_length=40),
    ) -> JourneyView:
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            key = await known(desk, pipeline)
            before = await journeys.read(desk.db, desk.tenant_id, key)
            counts = await journeys.lead_counts(desk.db, desk.tenant_id, before)
            stages = journeys.from_template(command.template, before, counts, sells=before.sells)
            profile = template(command.template)
            assert profile is not None  # from_template refuses any other.
            draft = Journey(before.version + 1, command.template, stages, pipeline=key)
            places = journeys.check_places(before, draft, wanted(command))
            after = await journeys.save(
                desk.db,
                desk.tenant_id,
                stages=stages,
                industry=command.template,
                expected_version=command.expected_version,
                note=f"Used the {profile.name} stages",
                by=desk.viewer.person_id,
                now=desk.now,
                pipeline=key,
            )
            await desk.place_leads(before, after, places)
            return await current(desk, key)

    @router.post(
        "/journey/template/preview",
        response_model=TemplatePreview,
        response_model_by_alias=True,
    )
    async def preview_template(
        command: TemplateCommand,
        request: Request,
        response: Response,
        pipeline: str = Query(default=journeys.MAIN_PIPELINE, max_length=40),
    ) -> TemplatePreview:
        """What a kind of business's stages would look like here, and where today's leads
        would land, before anything is saved (the builder's Preview and Done steps)."""
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            key = await known(desk, pipeline)
            before = await journeys.read(desk.db, desk.tenant_id, key)
            counts = await journeys.lead_counts(desk.db, desk.tenant_id, before)
            stages = journeys.from_template(command.template, before, counts, sells=before.sells)
            after = Journey(before.version + 1, command.template, stages, pipeline=key)
            places = journeys.check_places(before, after, wanted(command))
            choices = journeys.place_choices(before, after)
            landings: dict[tuple[str, str], int] = {}
            for (kind, step), leads in (
                await journeys.lead_pairs(desk.db, desk.tenant_id, before)
            ).items():
                old = before.column(kind, step)
                new = journeys.landing(before, after, places, kind, step)
                pair = (old.key, new.key)
                landings[pair] = landings.get(pair, 0) + leads
            old_labels = {stage.key: stage.label for stage in before.board()}
            labels = {stage.key: stage.label for stage in after.board()}
            view = journey_view(after, {}, True)
            return TemplatePreview(
                template=command.template,
                stages=view.stages,
                landings=[
                    TemplateLanding(
                        from_key=old,
                        from_label=old_labels.get(old, old),
                        to_label=labels.get(new, new),
                        to_key=new,
                        leads=leads,
                        choices=list(choices.get(old, ())),
                    )
                    for (old, new), leads in sorted(landings.items(), key=lambda item: -item[1])
                ],
            )

    @router.post("/journey/guess", response_model=GuessView, response_model_by_alias=True)
    async def guess(command: GuessCommand, request: Request, response: Response) -> GuessView:
        async with desk_for(request, response):
            milestone = guess_milestone(command.label)
            kind = MILESTONE_KIND[milestone]
            return GuessView(
                milestone=milestone,
                meaning=MILESTONE_WORDS[milestone],
                kind=kind,
                kind_words=KIND_WORDS[kind],
            )

    @router.get(
        "/journey/suggestions",
        response_model=list[SuggestionView],
        response_model_by_alias=True,
    )
    async def suggestions(
        request: Request,
        response: Response,
        pipeline: str = Query(default=journeys.MAIN_PIPELINE, max_length=40),
    ) -> list[SuggestionView]:
        """Stages the business already uses in an app it connected (Pulse's workflow steps)
        that aren't stages here yet. Offered only: a manager adds one with a tap."""
        async with desk_for(request, response) as desk:
            desk._require_manager()
            row = await desk.db.get(LeadDeskSettings, desk.tenant_id)
            journey = await journeys.read(desk.db, desk.tenant_id, await known(desk, pipeline))
            found = catalogue.suggestions((row.config if row else None) or {}, journey)
            counts, terms = await signals.heard(desk.db, desk.tenant_id, desk.now)
            found += signals.business_suggestions(counts, terms, journey)
            return [SuggestionView(**item) for item in found]

    @router.get(
        "/leads/{lead_id}/stage-suggestion",
        response_model=LeadSuggestionView | None,
        response_model_by_alias=True,
    )
    async def lead_suggestion(
        lead_id: UUID, request: Request, response: Response
    ) -> LeadSuggestionView | None:
        """Where this lead's newest call says it got to, when that is further than its
        stage (null otherwise). Offered on the lead; a person confirms the move."""
        async with desk_for(request, response) as desk:
            lead = await desk._lead(lead_id)
            if not (desk.viewer.can_manage or lead.owner_person_id == desk.viewer.person_id):
                raise DeskError(403, "Only the lead's owner or a manager sees this.")
            journey = await journeys.read(desk.db, desk.tenant_id, journeys.pipeline_of(lead))
            found = await signals.lead_suggestion(
                desk.db, desk.tenant_id, lead.id, lead.stage, lead.step, journey
            )
            return LeadSuggestionView(**found) if found else None

    @router.get("/journey/history", response_model=list[HistoryItem], response_model_by_alias=True)
    async def history(
        request: Request,
        response: Response,
        pipeline: str = Query(default=journeys.MAIN_PIPELINE, max_length=40),
    ) -> list[HistoryItem]:
        async with desk_for(request, response) as desk:
            desk._require_manager()
            rows = (
                await desk.db.scalars(
                    select(LeadJourneyVersion)
                    .where(
                        LeadJourneyVersion.tenant_id == desk.tenant_id,
                        journeys.version_in(pipeline),
                    )
                    .order_by(LeadJourneyVersion.version.desc())
                    .limit(20)
                )
            ).all()
            names = await owner_names(desk.db, (row.created_by_person_id for row in rows))
            return [
                HistoryItem(
                    version=row.version,
                    note=row.note,
                    by=names.get(row.created_by_person_id) if row.created_by_person_id else None,
                    at=row.created_at,
                )
                for row in rows
            ]

    @router.post("/leads/{lead_id}/stage", response_model=MoveView, response_model_by_alias=True)
    async def move(
        lead_id: UUID, command: MoveCommand, request: Request, response: Response
    ) -> MoveView:
        """A lead moves to one of the business's stages without a call, through its
        stage list's moves (Lead OS). The same lead, one history line."""
        async with desk_for(request, response, write=True) as desk:
            lead = await desk.move(lead_id, command.as_move())
            # The lead's own pipeline's stages.
            journey = await journeys.read(desk.db, desk.tenant_id, journeys.pipeline_of(lead))
            shown = journey.resolve(lead.stage, lead.step)
            meeting = await meeting_rows.open_meeting(desk.db, desk.tenant_id, lead.id)
            return MoveView(
                lead_id=lead.id,
                revision=lead.revision,
                stage=lead.stage,
                step=shown.key if shown else lead.stage,
                step_label=shown.label if shown else lead.stage,
                stage_at=lead.stage_at,
                meeting_id=meeting.id if meeting else None,
            )

    @router.post("/leads/{lead_id}/reopen", response_model=LeadDetail, response_model_by_alias=True)
    async def reopen(
        lead_id: UUID, command: Reopen, request: Request, response: Response
    ) -> LeadDetail:
        """Back to work from Won, Lost or Junk: the stage it was closed from unless another
        is picked, with the next follow-up. Its history stays."""
        async with desk_for(request, response, write=True) as desk:
            lead = await desk.reopen(lead_id, command)
            return await desk.detail(lead.id)

    @router.post(
        "/leads/{lead_id}/meetings", response_model=LeadDetail, response_model_by_alias=True
    )
    async def schedule_meeting(
        lead_id: UUID, command: MeetingCommand, request: Request, response: Response
    ) -> LeadDetail:
        """Book the lead's meeting, or move the one booked (it stays one meeting)."""
        async with desk_for(request, response, write=True) as desk:
            lead = await desk.schedule_meeting(lead_id, command)
            return await desk.detail(lead.id)

    @router.get("/meetings/{meeting_id}/calendar")
    async def meeting_calendar(
        meeting_id: UUID, request: Request, response: Response
    ) -> dict[str, str]:
        async with desk_for(request, response) as desk:
            row = await desk.db.scalar(
                select(LeadMeeting).where(
                    LeadMeeting.tenant_id == desk.tenant_id, LeadMeeting.id == meeting_id
                )
            )
            if row is None:
                raise DeskError(404, "This meeting isn't on your desk.")
            lead, _ = await desk._readable(row.lead_id)
            if lead.binned_at is not None:
                raise DeskError(404, "This meeting isn't on your desk.")
            return visit_tools.calendar(row, lead.name, desk.now)

    @router.get("/reports/visits")
    async def visit_metrics(
        request: Request,
        response: Response,
        period: Literal["7", "30", "this_month", "last_month"] = "this_month",
        scope: Literal["mine", "team"] = "team",
    ) -> dict[str, int | str]:
        async with desk_for(request, response) as desk:
            return await visit_tools.metrics(desk, period, scope)

    @router.post(
        "/meetings/{meeting_id}/done", response_model=LeadDetail, response_model_by_alias=True
    )
    async def meeting_done(
        meeting_id: UUID, command: MeetingDone, request: Request, response: Response
    ) -> LeadDetail:
        async with desk_for(request, response, write=True) as desk:
            lead = await desk.meeting_done(meeting_id, command)
            return await desk.detail(lead.id)

    @router.post(
        "/meetings/{meeting_id}/not-held",
        response_model=LeadDetail,
        response_model_by_alias=True,
    )
    async def meeting_not_held(
        meeting_id: UUID, command: MeetingClosed, request: Request, response: Response
    ) -> LeadDetail:
        async with desk_for(request, response, write=True) as desk:
            lead = await desk.meeting_not_held(meeting_id, command)
            return await desk.detail(lead.id)

    @router.get("/reports/pipeline", response_model=PipelineReport, response_model_by_alias=True)
    async def pipeline_report(
        request: Request,
        response: Response,
        days: int = Query(default=30),
        pipeline: str = Query(default=journeys.MAIN_PIPELINE, min_length=1, max_length=40),
        owner: UUID | None = None,
        source: str | None = Query(default=None, max_length=16),
    ) -> PipelineReport:
        """The pipeline's numbers: each lead once; conversions from history, Junk left
        out; Lost reasons, Junk by source, overdue and no next step; per seller and
        source. A seller sees their own leads' numbers."""
        async with in_time(REPORT_SECONDS), desk_for(request, response) as desk:
            return await desk.pipeline_report(
                days=days, pipeline=pipeline, owner=owner, source=source
            )

    @router.get("/board", response_model=Board, response_model_by_alias=True)
    async def board(
        request: Request,
        response: Response,
        pipeline: str = Query(default=journeys.MAIN_PIPELINE, min_length=1, max_length=40),
        owner: UUID | None = None,
        source: str | None = Query(default=None, max_length=16),
        q: str | None = Query(default=None, max_length=80),
        fresh: Literal["1"] | None = None,
    ) -> Board:
        """The pipeline board: every live stage a column, grouped Active, Won, Lost and
        Junk, each lead in exactly one column; the first cards of each."""
        async with desk_for(request, response) as desk:
            return await desk.board(
                pipeline=pipeline, owner=owner, source=source, search=q, fresh=fresh == "1"
            )

    @router.get("/board/column", response_model=Board, response_model_by_alias=True)
    async def board_column(
        request: Request,
        response: Response,
        step: str = Query(min_length=1, max_length=40),
        cursor: int = Query(default=0, ge=0, le=100_000),
        pipeline: str = Query(default=journeys.MAIN_PIPELINE, min_length=1, max_length=40),
        owner: UUID | None = None,
        source: str | None = Query(default=None, max_length=16),
        q: str | None = Query(default=None, max_length=80),
        fresh: Literal["1"] | None = None,
    ) -> Board:
        """One column's next cards (the board's "Show more")."""
        async with desk_for(request, response) as desk:
            return await desk.board(
                pipeline=pipeline,
                owner=owner,
                source=source,
                search=q,
                step=step,
                cursor=cursor,
                fresh=fresh == "1",
            )

    # ----- ad platforms -----------------------------------------------------------------

    async def ads_view(desk: LeadDesk) -> AdsView:
        row = await desk.db.get(LeadDeskSettings, desk.tenant_id)
        config = dict((row.config if row else None) or {})
        journey = await journeys.read(desk.db, desk.tenant_id)
        facts = await engine.summary(desk.db, desk.tenant_id, desk.now)
        waits, sends_at = await engine.settling(desk.db, desk.tenant_id, config, journey, desk.now)
        providers: list[ProviderView] = []
        for provider in mapping.available():
            adapter = mapping.module(provider)
            info = mapping.spec(provider)
            saved = mapping.read(config, provider)
            found = mapping.matches(provider, journey, saved)
            providers.append(
                ProviderView(
                    id=provider,
                    name=info.name,
                    brand=info.brand,
                    naming=info.naming,
                    learns=info.learns,
                    reaches=info.reaches,
                    destination_words=info.destination,
                    manual_destination=getattr(adapter, "MANUAL", None),
                    connect_path=CONNECT_PATHS.get(provider),
                    available=True,
                    configured=adapter.configured(),
                    connected=await mapping.is_connected(provider, desk.db, desk.tenant_id, config),
                    destination={
                        "id": saved.destination_id,
                        "name": saved.destination_name or saved.destination_id,
                    }
                    if saved.destination_id
                    else None,
                    on=saved.on,
                    test_code=saved.test_code,
                    since=_epoch(saved.since),
                    options=[OptionView(id=item.id, words=item.words) for item in info.options],
                    matches=[
                        MatchView(
                            stage_key=item.stage.key,
                            stage_label=item.stage.label,
                            kind=item.stage.kind,
                            milestone=item.stage.milestone,
                            suggested=item.suggested,
                            saved=item.saved,
                            state=item.state,
                            words=match_words(
                                provider, item.saved if item.state != "new" else item.suggested
                            ),
                        )
                        for item in found
                    ],
                    needs_check=sum(
                        1 for item in found if item.state == "new" and item.suggested is not None
                    ),
                    confirmed_at=_epoch(saved.confirmed_at),
                    counts=facts["counts"].get(provider, {}),
                    last_delivered_at=facts["last_delivered_at"].get(provider),
                    waiting_on=waiting_words(provider, facts["waiting_on"].get(provider)),
                )
            )
        for provider, (name, brand) in _COMING.items():
            if provider in mapping.MODULES:
                continue
            providers.append(
                ProviderView(
                    id=provider,
                    name=name,
                    brand=brand,
                    naming="action",
                    learns="",
                    reaches="",
                    destination_words="",
                    available=False,
                    configured=False,
                    connected=False,
                    destination=None,
                    on=False,
                    test_code=None,
                    since=None,
                    matches=[],
                    needs_check=0,
                    confirmed_at=None,
                    counts={},
                    last_delivered_at=None,
                    waiting_on=None,
                )
            )
        labels = {stage.key: stage.label for stage in journey.stages}
        return AdsView(
            version=journey.version,
            providers=providers,
            recent=[
                AdEventView(
                    id=item["id"],
                    provider=item["provider"],
                    lead_id=item["lead_id"],
                    lead_name=item["lead_name"],
                    stage_label=labels.get(item["stage_key"], item["event_name"]),
                    event_name=item["event_name"],
                    status=item["status"],
                    attempts=item["attempts"],
                    event_time=item["event_time"],
                    delivered_at=item["delivered_at"],
                    error=item["error"],
                    test=item["test"],
                )
                for item in facts["recent"]
            ],
            settling=waits,
            sends_at=sends_at,
        )

    @router.get("/journey/ads", response_model=AdsView, response_model_by_alias=True)
    async def ads(request: Request, response: Response) -> AdsView:
        async with desk_for(request, response) as desk:
            desk._require_manager()
            return await ads_view(desk)

    @router.put("/journey/ads/{provider}", response_model=AdsView, response_model_by_alias=True)
    async def save_destination(
        provider: str, command: DestinationCommand, request: Request, response: Response
    ) -> AdsView:
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            adapter = mapping.module(provider)
            if not adapter.DESTINATION.fullmatch(command.destination_id):
                info = adapter.SPEC
                raise DeskError(422, f"Pick one of your {info.name} {info.destination}s.")
            if command.test_code and not adapter.TEST_CODE.fullmatch(command.test_code):
                raise DeskError(422, "Copy the test code exactly as the platform shows it.")
            extra: dict[str, Any] = {}
            if command.on and hasattr(adapter, "CONSENT"):
                # Only read here: the row itself is taken under its lock further down.
                before = await desk.db.scalar(
                    select(LeadDeskSettings.config).where(
                        LeadDeskSettings.tenant_id == desk.tenant_id
                    )
                )
                saved = mapping.read(dict(before or {}), provider)
                kept = saved.extra.get(adapter.CONSENT)
                if command.consent:
                    kept = {"at": mapping.epoch(desk.now), "by": str(desk.viewer.person_id)}
                if not isinstance(kept, dict):
                    raise DeskError(
                        422, "First say that the people who fill your forms are told about this."
                    )
                extra[adapter.CONSENT] = kept
                made_at = saved.extra.get(adapter.MADE_AT)
                if saved.destination_id == command.destination_id and made_at:
                    # Off and on again: Google's new conversion actions are no older for it.
                    extra[adapter.MADE_AT] = made_at
            prepare = getattr(adapter, "prepare", None)
            if command.on and prepare is not None:
                # Before any lock: this asks the platform (Google makes its conversion
                # actions in the business's account).
                try:
                    async with httpx.AsyncClient(
                        timeout=20, verify=await outbound.trusted()
                    ) as client:
                        extra |= await prepare(
                            desk.db, desk.tenant_id, command.destination_id, client
                        )
                except ValueError as error:
                    raise DeskError(409, str(error)) from None
            row = await lock_settings(desk)
            config = dict(row.config or {})
            if command.on and not mapping.read(config, provider).events:
                # First switch-on: the engine's matches are confirmed with it.
                journey = await journeys.read(desk.db, desk.tenant_id)
                config = mapping.confirmed(
                    config,
                    provider,
                    journey,
                    mapping.suggestions(provider, journey),
                    by=desk.viewer.person_id,
                    now=mapping.epoch(desk.now),
                )
            row.config = mapping.destination_saved(
                config,
                provider,
                destination_id=command.destination_id,
                destination_name=command.destination_name,
                on=command.on,
                test_code=command.test_code or None,
                now=mapping.epoch(desk.now),
                extra=extra,
            )
            await desk.db.flush()
            return await ads_view(desk)

    @router.get(
        "/journey/ads/{provider}/quality",
        response_model=QualityView | None,
        response_model_by_alias=True,
    )
    async def ads_quality(
        provider: str, request: Request, response: Response
    ) -> QualityView | None:
        """How well the platform matches this business's events (Meta's event match
        quality, 0-10), read from the platform each time; null when it has none."""
        adapter = mapping.module(provider)
        read = getattr(adapter, "quality", None)
        async with desk_for(request, response) as desk:
            desk._require_manager()
            row = await desk.db.get(LeadDeskSettings, desk.tenant_id)
            config = dict((row.config if row else None) or {})
            tenant_id = desk.tenant_id
        destination = mapping.read(config, provider).destination_id
        if read is None or not destination:
            return None
        # The platform is asked with no transaction of ours open.
        async with httpx.AsyncClient(timeout=10, verify=await outbound.trusted()) as client:
            found = await read(client, config=config, tenant_id=tenant_id, destination=destination)
        if not found:
            return None
        return QualityView(score=found["score"], events=found["events"], keys=found["keys"])

    @router.get(
        "/journey/ads/{provider}/destinations",
        response_model=list[DestinationView],
        response_model_by_alias=True,
    )
    async def destinations(
        provider: str, request: Request, response: Response
    ) -> list[DestinationView]:
        """Where this platform's events can go: Meta's datasets, Google's Ads accounts."""
        async with desk_for(request, response) as desk:
            desk._require_manager()
            adapter = mapping.module(provider)
            row = await desk.db.get(LeadDeskSettings, desk.tenant_id)
            config = dict((row.config if row else None) or {})
            found = await adapter.destinations(desk.db, desk.tenant_id, config)
            return [DestinationView(id=item["id"], name=item["name"]) for item in found]

    @router.put(
        "/journey/ads/{provider}/matches", response_model=AdsView, response_model_by_alias=True
    )
    async def confirm_matches(
        provider: str, command: MatchesCommand, request: Request, response: Response
    ) -> AdsView:
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            journey = await journeys.read(desk.db, desk.tenant_id)
            if journey.version != command.expected_version:
                raise DeskError(409, "The stages changed just now. Check the matches again.")
            row = await lock_settings(desk)
            row.config = mapping.confirmed(
                dict(row.config or {}),
                provider,
                journey,
                command.events,
                by=desk.viewer.person_id,
                now=mapping.epoch(desk.now),
            )
            await desk.db.flush()
            return await ads_view(desk)

    @router.post(
        "/journey/ads/events/{conversion_id}/retry",
        response_model=AdsView,
        response_model_by_alias=True,
    )
    async def retry(conversion_id: UUID, request: Request, response: Response) -> AdsView:
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            if not await engine.retry(desk.db, desk.tenant_id, conversion_id, desk.now):
                raise DeskError(
                    409, "That event can't be sent again: it went already, or is too old."
                )
            await desk.db.flush()
            return await ads_view(desk)

    @router.get("/journey/summary", response_model=SummaryView, response_model_by_alias=True)
    async def summary(request: Request, response: Response) -> SummaryView:
        async with desk_for(request, response) as desk:
            row = await desk.db.get(LeadDeskSettings, desk.tenant_id)
            config: dict[str, Any] = dict((row.config if row else None) or {})
            journey = await journeys.read(desk.db, desk.tenant_id)
            facts = await engine.summary(desk.db, desk.tenant_id, desk.now)
            on = [p for p in mapping.available() if mapping.read(config, p).ready]
            checks = sum(
                1
                for p in on
                for item in mapping.matches(p, journey, mapping.read(config, p))
                if item.state == "new" and item.suggested is not None
            )
            delivered = [at for at in facts["last_delivered_at"].values() if at is not None]
            return SummaryView(
                stages=len(journey.live),
                industry=journey.industry,
                providers_on=on,
                needs_check=checks,
                last_delivered_at=max(delivered, default=None),
            )

    # ----- connecting LinkedIn, TikTok and Microsoft Advertising -------------------------

    def app_url(request: Request) -> str:
        # Back to the address the person started on, where their host-only session cookie
        # is (salesxray.in or the old address, 2 Nov 2026).
        return settings.sales_xray_origin_for(request.url.hostname) or ""

    def install_connect(provider: str, slug: str) -> None:
        adapter = mapping.module(provider)

        @router.get(f"/{slug}/connect", response_model=None, name=f"{slug}_connect")
        async def connect(request: Request, response: Response) -> Response:
            """Start Connect: to the platform's sign-in, back to the callback."""
            cfg = oauth.app(provider)
            async with desk_for(request, response) as desk:
                desk._require_manager()
                if cfg is None:
                    raise DeskError(404, f"{adapter.SPEC.name} isn't set up here yet.")
                state = oauth.make_state(
                    cfg, tenant_id=desk.tenant_id, person_id=desk.viewer.person_id
                )
            url = adapter.consent_url(
                cfg, redirect_uri=f"{app_url(request)}/v1/lead-desk/{slug}/callback", state=state
            )
            return RedirectResponse(url, status_code=303, headers=PRIVATE)

        @router.get(f"/{slug}/callback", response_model=None, name=f"{slug}_callback")
        async def callback(request: Request, response: Response) -> Response:
            """The platform sends the person back here: keep its tokens, sealed."""

            def done(outcome: str) -> Response:
                url = f"{app_url(request)}/leads?tab=stages&{slug}={outcome}"
                return RedirectResponse(url, status_code=303, headers=PRIVATE)

            if request.query_params.get("error"):
                return done("cancelled")
            params = request.query_params
            code = params.get("code") or params.get("auth_code") or ""
            state = params.get("state", "")
            cfg = oauth.app(provider)
            if not code or not state or cfg is None:
                return done("failed")
            async with desk_for(request, response) as desk:
                desk._require_manager()
                try:
                    oauth.read_state(
                        cfg, state, tenant_id=desk.tenant_id, person_id=desk.viewer.person_id
                    )
                except oauth.ConnectError:
                    return done("failed")
                tenant_id, person_id = desk.tenant_id, desk.viewer.person_id
            # The platform is asked with no transaction of ours open.
            try:
                async with httpx.AsyncClient(timeout=20, verify=await outbound.trusted()) as client:
                    tokens, accounts = await adapter.finish(
                        client,
                        cfg,
                        code=code,
                        redirect_uri=f"{app_url(request)}/v1/lead-desk/{slug}/callback",
                    )
            except (oauth.ConnectError, httpx.HTTPError, ValueError):
                return done("failed")
            async with desk_for(request, response, write=True, origin=False) as desk:
                if desk.tenant_id != tenant_id:
                    return done("failed")
                row = await lock_settings(desk)
                row.config = oauth.saved(
                    row.config or {},
                    cfg,
                    desk.tenant_id,
                    tokens=tokens,
                    accounts=accounts,
                    by=person_id,
                )
                await desk.db.flush()
            return done("connected")

    for provider, slug in oauth.SLUGS.items():
        install_connect(provider, slug)

    application.include_router(router)
