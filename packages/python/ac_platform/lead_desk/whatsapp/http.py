"""WhatsApp and first-response routes for the Sales XRay CRM (/v1/lead-desk).

- ``/whatsapp/*``: connect the organisation's own number (Embedded Signup's code),
  auto replies, templates, the inbox, and Meta's signed webhook.
- ``/whatsapp/media``, ``/whatsapp/campaigns``, ``/whatsapp/analytics`` (0162): the
  workspace's WhatsApp files, broadcasts and drip sequences, and what they did.
- ``/leads/{id}/whatsapp``: one lead's conversation, sending (24-hour window and
  opt-in rules), and the seller's record of the person's yes.
- ``/sla`` and ``/reports/sla``: the first-response target and how the team is doing.
- ``/whatsapp/not-leads``: the numbers that never become leads by writing in (owners
  and admins; sx-wa-inbound-ignore, ``not_leads.py``).

Same workspace rule as the CRM's own routes: a signed-in member of an organisation
workspace; managers (owners and admins) set things up, sellers see their own leads.
"""

from __future__ import annotations

import hashlib
import json
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import asdict
from datetime import UTC, date, datetime, time, timedelta
from typing import Annotated, Any, Literal
from uuid import UUID, uuid5

import structlog
from fastapi import APIRouter, FastAPI, HTTPException, Path, Query, Request, Response
from fastapi.responses import JSONResponse, PlainTextResponse, RedirectResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from ac_platform.conversation_intelligence.sales_xray_tenants import SALES_XRAY_MEMBER_ROLES
from ac_platform.http.auth import require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.kernel.errors import DomainError
from ac_platform.lead_desk import sla
from ac_platform.lead_desk.chats import reads as chat_reads
from ac_platform.lead_desk.connectors import app_return, meta
from ac_platform.lead_desk.connectors.app_return import AppComplete, AppCompleted
from ac_platform.lead_desk.models import (
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
    LeadWhatsAppTemplate,
)
from ac_platform.lead_desk.social import inbox as social_inbox
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer, person_name
from ac_platform.lead_desk.whatsapp import campaigns as wa_campaigns
from ac_platform.lead_desk.whatsapp import cloud, dispatch, inbox, not_leads, reach, runner
from ac_platform.lead_desk.whatsapp import media as wa_media
from ac_platform.tenancy.models import Membership, Organisation

log = logging.getLogger(__name__)
events = structlog.get_logger(__name__)


def signup_log(outcome: str, params: Any = None, *, detail: str | None = None) -> None:
    """Each Embedded Signup outcome in the journal (structlog: the stdlib logger's lines
    don't reach it): Meta's own error words when it sent any, never a code or a token."""
    found = params if params is not None else {}

    def part(name: str, limit: int) -> str | None:
        return " ".join(str(found.get(name) or "").split())[:limit] or None

    events.info(
        "lead_desk_whatsapp_signup",
        outcome=outcome,
        error=part("error", 60),
        reason=part("error_reason", 60),
        meta_code=part("error_code", 12),
        meta_said=part("error_description", 200) or part("error_message", 200),
        detail=" ".join((detail or "").split())[:200] or None,
    )


PRIVATE = {"Cache-Control": "private, no-store", "Vary": "Cookie"}
NO_STORE = {"Cache-Control": "no-store"}
_MAX_WEBHOOK = 3 * 1024 * 1024  # Meta sends up to 3 MB


class _Command(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True, str_strip_whitespace=True)


class MediaRule(_Command):
    stage: str | None = Field(default=None, max_length=16)
    form: str | None = Field(default=None, max_length=120)
    media_id: UUID = Field(alias="mediaId")


class FirstReply(_Command):
    on: bool = False
    template: str | None = Field(default=None, max_length=512)
    language: str | None = Field(default=None, max_length=16)
    consent_question: str | None = Field(default=None, alias="consentQuestion", max_length=200)
    # "form_yes": ad leads whose form said yes; "every_lead": every new lead, once a
    # manager confirms (``agreed``) that people agreed to WhatsApp. ``agreedAt`` is read only.
    who: Literal["form_yes", "every_lead"] = "form_yes"
    agreed: bool = False
    agreed_at: datetime | None = Field(default=None, alias="agreedAt")
    # A file from the workspace's WhatsApp files (0162), and rules where the stage or the
    # ad form picks another one.
    media_id: UUID | None = Field(default=None, alias="mediaId")
    media_rules: list[MediaRule] = Field(default_factory=list, alias="mediaRules", max_length=20)


class OutOfHours(_Command):
    on: bool = False
    text: str | None = Field(default=None, max_length=1000)


class AutoReplies(_Command):
    first_reply: FirstReply = Field(default_factory=FirstReply, alias="firstReply")
    out_of_hours: OutOfHours = Field(default_factory=OutOfHours, alias="outOfHours")


class DispatchCommand(_Command):
    mode: Literal["MANUAL_ONLY", "DRY_RUN", "ALLOWLIST_ONLY", "LIVE"]
    allowlist: list[str] = Field(default_factory=list, max_length=100)
    paused: bool = True
    revision: int = Field(ge=0)
    command_id: UUID = Field(alias="commandId")
    reason: Literal["test", "rollout", "incident", "review"]
    confirm_live: bool = Field(default=False, alias="confirmLive")


class BlockView(BaseModel):
    """What keeps a number's automatic replies from leads, and where a person cures it."""

    key: str
    short: str
    reason: str
    fix: str
    page: str | None = None
    action: str | None = None


class ReasonView(BaseModel):
    key: str
    words: str
    count: int


class MissedView(BaseModel):
    """New leads who got no first message lately, and why (whatsapp/reach.py)."""

    days: int
    count: int
    reasons: list[ReasonView]


class MissedLeadView(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    lead_id: UUID = Field(alias="leadId")
    name: str
    at: datetime
    reason: str
    # Someone has called or written to them since.
    contacted: bool
    # They can be sent it by a person: a WhatsApp number and a recorded yes.
    ready: bool
    # Only their yes to WhatsApp is missing.
    needs_yes: bool = Field(alias="needsYes")
    # Their message's id, the same for everyone who has the list open.
    command_id: UUID | None = Field(alias="commandId")
    # The template's blanks for them: their first name and the business.
    values: list[str]


class MissedLeadsView(MissedView):
    model_config = ConfigDict(populate_by_name=True)
    leads: list[MissedLeadView]


class NumberView(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    id: UUID
    display_number: str = Field(alias="displayNumber")
    verified_name: str | None = Field(default=None, alias="verifiedName")
    quality: str | None = None
    auto_replies: AutoReplies = Field(alias="autoReplies")
    dispatch_policy: dict[str, Any] = Field(default_factory=dict, alias="dispatchPolicy")
    # For owners and admins, on the settings' own read; None elsewhere.
    blocks: list[BlockView] | None = None
    missed: MissedView | None = None
    # Whose phone "Send me a test" goes to.
    test_phone: str | None = Field(default=None, alias="testPhone")


class TemplateView(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    name: str
    language: str
    category: str
    status: str
    text: str
    parts: int
    rejected_reason: str | None = Field(default=None, alias="rejectedReason")
    # "document", "image" or "video" when its header carries a file (each send needs one).
    file: str | None = None


class WhatsAppStatus(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    configured: bool
    app_id: str | None = Field(default=None, alias="appId")
    config_id: str | None = Field(default=None, alias="configId")
    graph_version: str | None = Field(default=None, alias="graphVersion")
    numbers: list[NumberView]
    templates: list[TemplateView]


class ConnectCommand(_Command):
    code: str = Field(min_length=4, max_length=2000)
    waba_id: str = Field(alias="wabaId", pattern=r"^[0-9]{5,32}$")
    phone_number_id: str = Field(alias="phoneNumberId", pattern=r"^[0-9]{5,32}$")


class NewTemplate(_Command):
    name: str = Field(pattern=r"^[a-z0-9_]{1,512}$")
    language: str = Field(pattern=r"^[a-z]{2,3}(_[A-Z]{2})?$")
    category: Literal["MARKETING", "UTILITY"]
    body: str = Field(min_length=1, max_length=1024)
    example: list[str] = Field(default_factory=list, max_length=10)
    # A file from the workspace's WhatsApp files: the template gets a file header of its
    # kind, with this file as Meta's example.
    media_id: UUID | None = Field(default=None, alias="mediaId")


class MediaView(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    id: UUID
    label: str
    kind: str
    filename: str
    content_type: str = Field(alias="contentType")
    size_bytes: int = Field(alias="sizeBytes")
    created_at: datetime = Field(alias="createdAt")


class CampaignStep(_Command):
    template: str = Field(min_length=1, max_length=512)
    language: str = Field(min_length=1, max_length=16)
    # {name} becomes the lead's first name, {business} the workspace's name. Left empty,
    # the template's {{1}} and {{2}} get those two.
    values: list[str] = Field(default_factory=list, max_length=10)
    media_id: UUID | None = Field(default=None, alias="mediaId")
    # When it goes, after the lead joined (a sequence): days, or minutes for finer steps.
    after_days: int | None = Field(default=None, alias="afterDays", ge=0, le=90)
    after_minutes: int | None = Field(default=None, alias="afterMinutes", ge=0, le=129600)

    def stored(self) -> dict[str, Any]:
        minutes = (
            self.after_minutes
            if self.after_minutes is not None
            else (self.after_days or 0) * 24 * 60
        )
        return {
            "template": self.template,
            "language": self.language,
            "values": self.values,
            "media_id": self.media_id,
            "after_minutes": minutes,
        }


class CampaignTrigger(_Command):
    on: Literal["new_lead", "stage"] = "new_lead"
    stage: str | None = Field(default=None, max_length=16)


class CampaignFilters(_Command):
    stages: list[str] = Field(default_factory=list, max_length=20)
    sources: list[str] = Field(default_factory=list, max_length=20)
    owners: list[UUID] = Field(default_factory=list, max_length=50)
    lead_ids: list[UUID] = Field(default_factory=list, alias="leadIds", max_length=5000)
    city: str | None = Field(default=None, max_length=120)
    since: datetime | None = None


class CampaignCommand(_Command):
    """A broadcast (``filters``, ``sendAt``, ``perMinute``; ``confirm`` is the count the
    preview showed) or a sequence (``trigger``, ``agreed``: the manager's word that people
    who reach them agreed to WhatsApp)."""

    command_id: UUID = Field(alias="commandId")
    kind: Literal["broadcast", "sequence"]
    name: str = Field(min_length=1, max_length=80)
    number_id: UUID | None = Field(default=None, alias="numberId")
    steps: list[CampaignStep] = Field(min_length=1, max_length=10)
    trigger: CampaignTrigger | None = None
    filters: CampaignFilters | None = None
    send_at: datetime | None = Field(default=None, alias="sendAt")
    per_minute: int = Field(default=60, alias="perMinute", ge=1, le=600)
    confirm: int | None = Field(default=None, ge=0)
    agreed: bool = False


class CampaignStatusCommand(_Command):
    status: Literal["live", "paused", "ended"]


class CampaignNumbers(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    people: dict[str, int]
    reasons: dict[str, int]
    sent: int
    delivered: int
    read: int
    failed: int
    replied: int
    won: int


class CampaignView(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    id: UUID
    kind: str
    name: str
    status: str
    number_id: UUID = Field(alias="numberId")
    steps: list[dict[str, Any]]
    audience: dict[str, Any]
    send_at: datetime | None = Field(default=None, alias="sendAt")
    per_minute: int = Field(alias="perMinute")
    created_at: datetime = Field(alias="createdAt")
    ended_at: datetime | None = Field(default=None, alias="endedAt")
    numbers: CampaignNumbers


class AnalyticsRow(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    sent_by: str = Field(alias="sentBy")
    campaign_id: UUID | None = Field(default=None, alias="campaignId")
    campaign: str | None = None
    template: str | None = None
    sent: int
    delivered: int
    read: int
    failed: int
    replied: int
    won: int


class AnalyticsView(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    since: datetime
    rows: list[AnalyticsRow]


class MessageView(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    id: UUID
    direction: Literal["in", "out"]
    kind: str
    text: str | None = None
    template: str | None = None
    status: str
    error: str | None = None
    auto: str | None = None
    at: datetime
    by: str | None = None


class ConversationView(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    configured: bool
    connected: bool
    numbers: list[NumberView]
    messages: list[MessageView]
    window_open: bool = Field(alias="windowOpen")
    window_closes_at: datetime | None = Field(default=None, alias="windowClosesAt")
    opted_in: bool = Field(alias="optedIn")
    opt_in_how: str | None = Field(default=None, alias="optInHow")
    templates: list[TemplateView]


class SendCommand(_Command):
    command_id: UUID = Field(alias="commandId")
    number_id: UUID | None = Field(default=None, alias="numberId")
    text: str | None = Field(default=None, max_length=4096)
    template: str | None = Field(default=None, max_length=512)
    language: str | None = Field(default=None, max_length=16)
    values: list[str] = Field(default_factory=list, max_length=10)
    # A file from the workspace's WhatsApp files: in a file-header template, or on its own
    # (``text`` as its caption) inside the 24-hour window.
    media_id: UUID | None = Field(default=None, alias="mediaId")


WhatsAppAddress = Annotated[str, Path(pattern=cloud.WA_ID.pattern)]


class TeamReplyCommand(_Command):
    command_id: UUID = Field(alias="commandId")
    text: str = Field(min_length=1, max_length=4096)


class BulkWhatsAppCommand(_Command):
    """One approved template to many leads (owners and admins). `confirm` is the count the
    preview showed: a send never goes to more people than the person agreed to."""

    command_id: UUID | None = Field(default=None, alias="commandId")
    lead_ids: list[UUID] = Field(alias="leadIds", min_length=1, max_length=500)
    number_id: UUID | None = Field(default=None, alias="numberId")
    template: str = Field(min_length=1, max_length=512)
    language: str = Field(min_length=1, max_length=16)
    values: list[str] = Field(default_factory=list, max_length=10)
    confirm: int | None = Field(default=None, ge=0)


class SkipView(BaseModel):
    reason: str
    words: str
    count: int


class CampaignPreview(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    ready: int
    skipped: list[SkipView]
    limit: int


class BulkWhatsAppView(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    ready: int
    skipped: list[SkipView]
    sent: int = 0
    failed: int = 0
    text: str
    limit: int


class OptInCommand(_Command):
    command_id: UUID = Field(alias="commandId")
    agreed: bool
    how: str = Field(default="", max_length=200)


class ThreadView(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    lead_id: UUID | None = Field(default=None, alias="leadId")
    lead_name: str = Field(alias="leadName")
    last_text: str | None = Field(default=None, alias="lastText")
    last_at: datetime = Field(alias="lastAt")
    waiting: bool
    window_open: bool = Field(alias="windowOpen")
    # For the Chats screen; read as optional by older pages.
    account_id: UUID | None = Field(default=None, alias="accountId")
    place: str | None = None
    last_kind: str = Field(default="text", alias="lastKind")
    last_direction: str = Field(default="in", alias="lastDirection")
    last_status: str = Field(default="received", alias="lastStatus")
    waiting_since: datetime | None = Field(default=None, alias="waitingSince")
    window_closes_at: datetime | None = Field(default=None, alias="windowClosesAt")
    owner_id: UUID | None = Field(default=None, alias="ownerId")
    owner_name: str | None = Field(default=None, alias="ownerName")
    # No lead, on purpose: a team member ("team") or a number on the Not leads list
    # ("list"). Read as optional by older pages.
    not_lead: Literal["team", "list"] | None = Field(default=None, alias="notLead")
    wa_id: str | None = Field(default=None, alias="waId")
    binned: bool = False
    key: str | None = None


class ChatThreadView(ThreadView):
    """One conversation on the Chats screen, whichever channel it is on."""

    key: str  # the channel, the account and a hash of the person's id: stable, opaque
    channel: Literal["whatsapp", "messenger", "instagram"]
    # Lead read marks follow the person across devices. Team chats use local seen marks.
    unread: int | None = 0


class ChatsSla(BaseModel):
    on: bool
    minutes: int


class ChatsView(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    generated_at: datetime = Field(alias="generatedAt")
    sla: ChatsSla
    threads: list[ChatThreadView]


CHATS_LIMIT = 200


def _person_key(*parts: object) -> str:
    return hashlib.sha256(":".join(str(part) for part in parts).encode()).hexdigest()[:16]


class NotLeadEntry(_Command):
    number: str = Field(min_length=1, max_length=32)
    label: str | None = Field(default=None, max_length=not_leads.LABEL_MAX)


class NotLeadsCommand(_Command):
    """Owners and admins replace the Not leads list (sx-wa-inbound-ignore)."""

    entries: list[NotLeadEntry] = Field(default_factory=list, max_length=not_leads.MOST)
    expected_revision: int = Field(alias="expectedRevision", ge=0)
    command_id: UUID = Field(alias="commandId")


class NotLeadsView(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    revision: int
    entries: list[NotLeadEntry]
    # How many members' profile phones are never leads either (not listed here).
    team: int
    can_edit: bool = Field(alias="canEdit")


class SlaView(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    on: bool
    minutes: int
    alert_managers: bool = Field(alias="alertManagers")
    targets: list[int]


class SlaCommand(_Command):
    on: bool
    minutes: int
    alert_managers: bool = Field(default=False, alias="alertManagers")


class SellerSlaView(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    person_id: UUID | None = Field(default=None, alias="personId")
    name: str
    leads: int
    in_time: int = Field(alias="inTime")
    breached: int
    waiting: int
    median_minutes: int | None = Field(default=None, alias="medianMinutes")


class LateView(BaseModel):
    """A lead waiting for a person past the target right now."""

    model_config = ConfigDict(populate_by_name=True)
    lead_id: UUID = Field(alias="leadId")
    lead_name: str = Field(alias="leadName")
    seller: str
    minutes_late: int = Field(alias="minutesLate")


class SlaReport(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    settings: SlaView
    start: date
    end: date
    sellers: list[SellerSlaView]
    late: list[LateView] = Field(default_factory=list)


# The Settings → Connected apps card a WhatsApp connect can come back to.
WHATSAPP_CARDS: tuple[str, ...] = ("whatsapp",)


def install_whatsapp_http(application: FastAPI, ctx: RouteContext) -> None:
    router = APIRouter(prefix="/v1/lead-desk", tags=["lead-desk"])
    settings = ctx.settings
    read_actor = getattr(ctx.require_actor, "read_only", ctx.require_actor)
    media_store = wa_media.MediaStore(settings.sales_xray_storage_root)

    def same_host(request: Request) -> None:
        if not settings.is_sales_xray_host(request.url.hostname):
            raise HTTPException(404, "Leads are unavailable here.", headers=NO_STORE)

    def whatsapp_config() -> cloud.WhatsAppConfig:
        cfg = cloud.config()
        if cfg is None:
            raise HTTPException(
                409,
                "WhatsApp isn't set up for Sales XRay yet: AC's WhatsApp app is missing.",
                headers=PRIVATE,
            )
        return cfg

    @asynccontextmanager
    async def desk_for(
        request: Request, response: Response, *, write: bool = False, origin: bool = True
    ) -> AsyncIterator[LeadDesk]:
        response.headers.update(PRIVATE)
        same_host(request)
        # ``origin`` is off only for Meta's redirect back, a top-level navigation that
        # the signed state guards.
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
                    ),
                )
        except DeskError as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None
        except cloud.WhatsAppError as error:
            raise HTTPException(502, str(error), headers=PRIVATE) from None
        except DomainError:
            raise HTTPException(401, "Sign in to see your leads.", headers=PRIVATE) from None

    def template_view(template: Any) -> TemplateView:
        body = cloud.template_text(template.components)
        return TemplateView(
            name=template.name,
            language=template.language,
            category=template.category,
            status=template.status,
            text=body,
            parts=cloud.placeholders(body),
            rejected_reason=template.rejected_reason,
            file=cloud.media_header(template.components or []),
        )

    def number_view(row: LeadWhatsAppNumber, *, manager: bool = False) -> NumberView:
        rules = inbox.number_config(row)
        return NumberView(
            id=row.id,
            display_number=row.display_number,
            verified_name=row.verified_name,
            quality=row.quality,
            dispatch_policy={
                **dispatch.policy(row.config),
                "allowlist": dispatch.policy(row.config)["allowlist"] if manager else [],
                "enforced": dispatch.enabled(),
                "globalStop": dispatch.stopped(),
            },
            auto_replies=AutoReplies(
                first_reply=FirstReply(
                    on=rules["first_reply"]["on"],
                    template=rules["first_reply"]["template"],
                    language=rules["first_reply"]["language"],
                    consent_question=rules["first_reply"]["consent_question"],
                    who=rules["first_reply"].get("who") or "form_yes",
                    agreed=bool(rules["first_reply"].get("agreed_at")),
                    agreed_at=rules["first_reply"].get("agreed_at"),
                    media_id=rules["first_reply"].get("media_id"),
                    media_rules=[
                        MediaRule(
                            stage=rule.get("stage") or None,
                            form=rule.get("form") or None,
                            media_id=rule["media_id"],
                        )
                        for rule in rules["first_reply"].get("media_rules") or []
                        if isinstance(rule, dict) and rule.get("media_id")
                    ],
                ),
                out_of_hours=OutOfHours(
                    on=rules["out_of_hours"]["on"], text=rules["out_of_hours"]["text"]
                ),
            ),
        )

    def missed_view(items: list[reach.Missed]) -> MissedView:
        return MissedView(
            days=reach.MISSED_DAYS,
            count=len(items),
            reasons=[
                ReasonView(key=key, words=reach.REASONS[key], count=count)
                for key, count in reach.by_reason(items)
            ],
        )

    async def settings_view(desk: LeadDesk, row: LeadWhatsAppNumber) -> NumberView:
        """A number on its settings' screens: for a manager also what keeps its automatic
        replies from leads and who missed theirs."""
        view = number_view(row, manager=desk.viewer.can_manage)
        if not desk.viewer.can_manage:
            return view
        country = await not_leads.country(desk.db, desk.tenant_id)
        return view.model_copy(
            update={
                "blocks": [
                    BlockView(**asdict(block)) for block in await reach.blocks(desk.db, row)
                ],
                "missed": missed_view(await reach.missed(desk.db, row, now=desk.now)),
                "test_phone": await reach.own_phone(desk.db, row, desk.viewer.person_id, country),
            }
        )

    async def status_view(desk: LeadDesk) -> WhatsAppStatus:
        cfg = cloud.config()
        rows = await inbox.numbers(desk.db, desk.tenant_id)
        templates: list[LeadWhatsAppTemplate] = []
        for row in rows:
            templates.extend(
                (
                    await desk.db.scalars(
                        select(LeadWhatsAppTemplate)
                        .where(
                            LeadWhatsAppTemplate.tenant_id == desk.tenant_id,
                            LeadWhatsAppTemplate.waba_id == row.waba_id,
                        )
                        .order_by(LeadWhatsAppTemplate.name, LeadWhatsAppTemplate.language)
                    )
                ).all()
            )
        unique = {(t.waba_id, t.name, t.language): t for t in templates}
        return WhatsAppStatus(
            configured=cfg is not None,
            app_id=cfg.app_id if cfg else None,
            config_id=cfg.config_id if cfg else None,
            graph_version=cfg.graph_version if cfg else None,
            numbers=[await settings_view(desk, row) for row in rows],
            templates=[template_view(t) for t in unique.values()],
        )

    @router.get("/whatsapp/status", response_model=WhatsAppStatus, response_model_by_alias=True)
    async def whatsapp_status(request: Request, response: Response) -> WhatsAppStatus:
        async with desk_for(request, response) as desk:
            desk._require_manager()
            return await status_view(desk)

    def app_url(request: Request) -> str:
        # Back to the address the person started on, where their host-only session cookie
        # is (salesxray.in or the old address, 2 Nov 2026).
        return settings.sales_xray_origin_for(request.url.hostname) or ""

    def callback_url(request: Request) -> str:
        return f"{app_url(request)}/v1/lead-desk/whatsapp/callback"

    @router.get("/whatsapp/start", response_model=None)
    async def whatsapp_start(
        request: Request,
        response: Response,
        app_challenge: str | None = Query(default=None),
        reply: str | None = Query(default=None, alias="format"),
        return_to: str | None = Query(default=None),
        card: str | None = Query(default=None),
        business_app: bool = Query(default=False),
    ) -> Response:
        """Connect WhatsApp: off to Meta's Embedded Signup, back to the callback. From
        the Sales XRay app, with ``app_challenge``, it finishes in the app (app_return);
        from Settings → Connected apps, with ``return_to``, it comes back there."""
        cfg = whatsapp_config()
        if app_challenge is not None and not app_return.CHALLENGE.fullmatch(app_challenge):
            raise HTTPException(422, "Start again from the Sales XRay app.", headers=PRIVATE)
        try:
            settings_card = app_return.settings_card(return_to, card, allowed=WHATSAPP_CARDS)
        except ValueError:
            raise HTTPException(422, "Start again from Settings.", headers=PRIVATE) from None
        async with desk_for(request, response) as desk:
            desk._require_manager()
            state = meta.make_state(
                cfg.app_secret,
                tenant_id=desk.tenant_id,
                person_id=desk.viewer.person_id,
                app_challenge=app_challenge,
                card=settings_card,
            )
        url = cloud.dialog_url(
            cfg, redirect_uri=callback_url(request), state=state, business_app=business_app
        )
        if reply == "json":
            return JSONResponse({"url": url}, headers=PRIVATE)
        return RedirectResponse(url, status_code=303, headers=PRIVATE)

    async def finish_whatsapp(
        desk: LeadDesk, cfg: cloud.WhatsAppConfig, code: str, redirect_uri: str
    ) -> str:
        """Swap Embedded Signup's code and connect every number the customer shared."""
        api = cloud.Cloud(cfg)
        try:
            token = await api.exchange(code, redirect_uri=redirect_uri)
            rows = await inbox.connect_shared(desk, cfg, api, token)
        except (HTTPException, cloud.WhatsAppError) as error:
            signup_log("failed", detail=str(getattr(error, "detail", None) or error))
            raise
        signup_log("connected" if rows else "nonumbers")
        for row in rows:
            try:
                await inbox.sync_templates(desk.db, cfg, api, row, now=desk.now)
            except cloud.WhatsAppError as error:
                log.warning("whatsapp templates not synced on connect: %s", error)
        return "connected" if rows else "nonumbers"

    @router.post("/whatsapp/app-complete", response_model=AppCompleted)
    async def whatsapp_app_complete(
        command: AppComplete, request: Request, response: Response
    ) -> AppCompleted:
        """The app is back from Meta: finish connecting WhatsApp on this person's session."""
        cfg = whatsapp_config()
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            try:
                code, state = app_return.open_(cfg.token_key, command.handoff, provider="whatsapp")
            except app_return.HandoffError as error:
                raise DeskError(422, str(error)) from None
            try:
                body = meta.read_state(
                    cfg.app_secret, state, tenant_id=desk.tenant_id, person_id=desk.viewer.person_id
                )
            except meta.MetaError as error:
                raise DeskError(403, str(error)) from None
            if not app_return.answers(body.get("a"), command.verifier):
                raise DeskError(403, "That didn't come from this app. Connect again.")
            return AppCompleted(
                result=await finish_whatsapp(desk, cfg, code, callback_url(request))
            )

    @router.get("/whatsapp/callback", response_model=None)
    async def whatsapp_callback(request: Request, response: Response) -> Response:
        """Meta's Embedded Signup came back: connect every number the customer shared."""
        cfg = whatsapp_config()
        state_value = request.query_params.get("state", "")
        try:
            peeked = meta.peek_state(cfg.app_secret, state_value)
        except meta.MetaError:
            peeked = {}
        app_started = bool(peeked.get("a"))
        card = app_return.card_of(peeked, WHATSAPP_CARDS)
        if app_started:
            # In the phone's browser, with no Sales Xray session: hand back to the app.
            params = request.query_params
            if params.get("error"):
                signup_log("cancelled", params)
                return app_return.return_page("whatsapp", result="cancelled")
            if not params.get("code"):
                signup_log("failed", params, detail="no code from Meta")
                return app_return.return_page("whatsapp", result="failed")
            return app_return.return_page(
                "whatsapp",
                handoff=app_return.seal(
                    cfg.token_key,
                    provider="whatsapp",
                    code=params["code"][:2048],
                    state=state_value,
                ),
            )

        def done(outcome: str) -> Response:
            # Always Settings → Connected apps, at the card it started from or the
            # WhatsApp card (the old Integrations address now opens Developers).
            url = app_return.settings_url(app_url(request), card or "whatsapp", outcome)
            return RedirectResponse(url, status_code=303, headers=PRIVATE)

        if request.query_params.get("error"):
            signup_log("cancelled", request.query_params)
            return done("cancelled")
        code = request.query_params.get("code", "")
        state = request.query_params.get("state", "")
        if not code or not state:
            signup_log("failed", request.query_params, detail="no code from Meta")
            return done("failed")
        try:
            async with desk_for(request, response, write=True, origin=False) as desk:
                desk._require_manager()
                try:
                    meta.read_state(
                        cfg.app_secret,
                        state,
                        tenant_id=desk.tenant_id,
                        person_id=desk.viewer.person_id,
                    )
                except meta.MetaError:
                    signup_log("failed", detail="the start doesn't match this person")
                    return done("failed")
                outcome = await finish_whatsapp(desk, cfg, code, callback_url(request))
        except HTTPException as error:
            if error.status_code in (401, 403):
                raise
            log.warning("whatsapp connect failed: %s", error.detail)
            return done("failed")
        return done(outcome)

    @router.post("/whatsapp/connect", response_model=WhatsAppStatus, response_model_by_alias=True)
    async def whatsapp_connect(
        command: ConnectCommand, request: Request, response: Response
    ) -> WhatsAppStatus:
        """Embedded Signup finished in the page: connect the number it returned."""
        cfg = whatsapp_config()
        async with desk_for(request, response, write=True) as desk:
            api = cloud.Cloud(cfg)
            row = await inbox.connect(
                desk,
                cfg,
                api,
                code=command.code,
                waba_id=command.waba_id,
                phone_number_id=command.phone_number_id,
            )
            try:
                await inbox.sync_templates(desk.db, cfg, api, row, now=desk.now)
            except cloud.WhatsAppError as error:
                log.warning("whatsapp templates not synced on connect: %s", error)
            return await status_view(desk)

    @router.post(
        "/whatsapp/numbers/{number_id}/disconnect",
        response_model=WhatsAppStatus,
        response_model_by_alias=True,
    )
    async def whatsapp_disconnect(
        number_id: UUID, request: Request, response: Response
    ) -> WhatsAppStatus:
        async with desk_for(request, response, write=True) as desk:
            await inbox.disconnect(desk, number_id)
            return await status_view(desk)

    @router.put(
        "/whatsapp/numbers/{number_id}/dispatch-policy",
        response_model=WhatsAppStatus,
        response_model_by_alias=True,
    )
    async def whatsapp_dispatch_policy(
        number_id: UUID, command: DispatchCommand, request: Request, response: Response
    ) -> WhatsAppStatus:
        async with desk_for(request, response, write=True) as desk:
            await dispatch.change(desk, number_id, **command.model_dump())
            return await status_view(desk)

    @router.get(
        "/whatsapp/numbers/{number_id}/missed",
        response_model=MissedLeadsView,
        response_model_by_alias=True,
    )
    async def whatsapp_missed(
        number_id: UUID, request: Request, response: Response
    ) -> MissedLeadsView:
        """The leads who got no first message lately. Read only: each one's message is sent by
        a person, through the lead's own send and its checks."""
        async with desk_for(request, response) as desk:
            desk._require_manager()
            row = await inbox.number(desk.db, desk.tenant_id, number_id)
            items = await reach.missed(desk.db, row, now=desk.now)
            return MissedLeadsView(
                **missed_view(items).model_dump(),
                leads=[
                    MissedLeadView(
                        lead_id=item.lead_id,
                        name=item.name,
                        at=item.at,
                        reason=reach.REASONS[item.reason],
                        contacted=item.contacted,
                        ready=item.ready,
                        needs_yes=item.needs_yes,
                        command_id=item.command_id,
                        values=item.values,
                    )
                    for item in await reach.to_send(desk.db, row, items[: reach.LISTED])
                ],
            )

    @router.put(
        "/whatsapp/numbers/{number_id}/auto-replies",
        response_model=WhatsAppStatus,
        response_model_by_alias=True,
    )
    async def whatsapp_auto_replies(
        number_id: UUID, command: AutoReplies, request: Request, response: Response
    ) -> WhatsAppStatus:
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            row = await desk.db.scalar(
                select(LeadWhatsAppNumber)
                .where(
                    LeadWhatsAppNumber.id == number_id,
                    LeadWhatsAppNumber.tenant_id == desk.tenant_id,
                    LeadWhatsAppNumber.status == "active",
                )
                # Match policy saves: serialize config writers without queuing
                # behind message FK readers and delaying a later pause request.
                .with_for_update(key_share=True)
                .execution_options(populate_existing=True)
            )
            if row is None:
                raise DeskError(404, "That WhatsApp number isn't connected here.")
            templates = await inbox.approved_templates(desk.db, row)
            approved = {(t.name, t.language) for t in templates}
            inbox.save_auto_replies(
                row,
                {
                    "first_reply": command.first_reply.model_dump(),
                    "out_of_hours": command.out_of_hours.model_dump(),
                },
                approved,
                by=desk.viewer.person_id,
                now=desk.now,
                files={m.id: m.kind for m in await wa_media.library(desk.db, desk.tenant_id)},
                headers={
                    (t.name, t.language): cloud.media_header(t.components or []) for t in templates
                },
                blanks={
                    (t.name, t.language): cloud.placeholders(
                        cloud.template_text(t.components or [])
                    )
                    for t in templates
                },
            )
            row.updated_at = desk.now
            await desk.db.flush()
            return await status_view(desk)

    @router.post(
        "/whatsapp/numbers/{number_id}/templates/sync",
        response_model=WhatsAppStatus,
        response_model_by_alias=True,
    )
    async def whatsapp_sync_templates(
        number_id: UUID, request: Request, response: Response
    ) -> WhatsAppStatus:
        cfg = whatsapp_config()
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            row = await inbox.number(desk.db, desk.tenant_id, number_id)
            await inbox.sync_templates(desk.db, cfg, cloud.Cloud(cfg), row, now=desk.now)
            await desk.db.flush()
            return await status_view(desk)

    @router.post(
        "/whatsapp/numbers/{number_id}/templates",
        response_model=WhatsAppStatus,
        response_model_by_alias=True,
        status_code=201,
    )
    async def whatsapp_new_template(
        number_id: UUID, command: NewTemplate, request: Request, response: Response
    ) -> WhatsAppStatus:
        cfg = whatsapp_config()
        async with desk_for(request, response, write=True) as desk:
            row = await inbox.number(desk.db, desk.tenant_id, number_id)
            await inbox.create_template(
                desk,
                cfg,
                cloud.Cloud(cfg),
                row,
                name=command.name,
                language=command.language,
                category=command.category,
                body=command.body,
                example=command.example,
                media_id=command.media_id,
                store=media_store,
            )
            await desk.db.flush()
            return await status_view(desk)

    @router.delete(
        "/whatsapp/numbers/{number_id}/templates/{name}",
        response_model=WhatsAppStatus,
        response_model_by_alias=True,
    )
    async def whatsapp_delete_template(
        number_id: UUID, name: str, request: Request, response: Response
    ) -> WhatsAppStatus:
        cfg = whatsapp_config()
        async with desk_for(request, response, write=True) as desk:
            row = await inbox.number(desk.db, desk.tenant_id, number_id)
            await inbox.delete_template(desk, cfg, cloud.Cloud(cfg), row, name=name)
            await desk.db.flush()
            return await status_view(desk)

    async def message_views(
        desk: LeadDesk, messages: list[LeadWhatsAppMessage]
    ) -> list[MessageView]:
        names = await desk._names(m.sent_by_person_id for m in messages)
        return [
            MessageView(
                id=m.id,
                direction="in" if m.direction == "in" else "out",
                kind=m.kind,
                text=m.body,
                template=m.template_name,
                status=m.status,
                error=reach.plain(m),
                auto=m.auto,
                at=m.meta_time or m.created_at,
                by=names.get(m.sent_by_person_id) if m.sent_by_person_id else None,
            )
            for m in messages
        ]

    async def conversation_view(desk: LeadDesk, lead_id: UUID) -> ConversationView:
        chat = await inbox.conversation(desk, lead_id)
        templates: list[TemplateView] = []
        for row in chat.numbers[:1]:
            templates = [template_view(t) for t in await inbox.approved_templates(desk.db, row)]
        open_now = cloud.window_open(chat.last_inbound, desk.now)
        return ConversationView(
            configured=cloud.config() is not None,
            connected=bool(chat.numbers),
            numbers=[number_view(row, manager=desk.viewer.can_manage) for row in chat.numbers],
            messages=await message_views(desk, chat.messages),
            window_open=open_now,
            window_closes_at=cloud.window_closes(chat.last_inbound) if open_now else None,
            opted_in=chat.opted_in,
            opt_in_how=chat.opt_in_how,
            templates=templates,
        )

    async def team_conversation_view(
        desk: LeadDesk, number_id: UUID, wa_id: str
    ) -> ConversationView:
        chat = await inbox.team_conversation(desk, number_id, wa_id)
        open_now = cloud.window_open(chat.last_inbound, desk.now)
        return ConversationView(
            configured=cloud.config() is not None,
            connected=chat.number.status == "active",
            numbers=[number_view(chat.number, manager=False)],
            messages=await message_views(desk, chat.messages),
            window_open=open_now,
            window_closes_at=cloud.window_closes(chat.last_inbound) if open_now else None,
            opted_in=False,
            templates=[],
        )

    @router.get(
        "/whatsapp/chats/{number_id}/{wa_id}",
        response_model=ConversationView,
        response_model_by_alias=True,
    )
    async def team_whatsapp(
        number_id: UUID, wa_id: WhatsAppAddress, request: Request, response: Response
    ) -> ConversationView:
        async with desk_for(request, response) as desk:
            return await team_conversation_view(desk, number_id, wa_id)

    @router.post(
        "/whatsapp/chats/{number_id}/{wa_id}",
        response_model=ConversationView,
        response_model_by_alias=True,
    )
    async def team_whatsapp_send(
        number_id: UUID,
        wa_id: WhatsAppAddress,
        command: TeamReplyCommand,
        request: Request,
        response: Response,
    ) -> ConversationView:
        async with desk_for(request, response, write=True) as desk:
            cfg = whatsapp_config()
            await inbox.send_team_reply(
                desk,
                cfg,
                cloud.Cloud(cfg),
                number_id,
                wa_id,
                command_id=command.command_id,
                body=command.text,
            )
            return await team_conversation_view(desk, number_id, wa_id)

    @router.get(
        "/leads/{lead_id}/whatsapp", response_model=ConversationView, response_model_by_alias=True
    )
    async def lead_whatsapp(
        lead_id: UUID, request: Request, response: Response
    ) -> ConversationView:
        async with desk_for(request, response) as desk:
            return await conversation_view(desk, lead_id)

    @router.post(
        "/leads/{lead_id}/whatsapp", response_model=ConversationView, response_model_by_alias=True
    )
    async def lead_whatsapp_send(
        lead_id: UUID, command: SendCommand, request: Request, response: Response
    ) -> ConversationView:
        cfg = whatsapp_config()
        async with desk_for(request, response, write=True) as desk:
            message = await inbox.send(
                desk,
                cfg,
                cloud.Cloud(cfg),
                lead_id,
                command_id=command.command_id,
                number_id=command.number_id,
                body=command.text,
                template=command.template,
                language=command.language,
                values=command.values,
                media_id=command.media_id,
                store=media_store,
            )
            await desk.db.flush()
            view = await conversation_view(desk, lead_id)
            if message.status == "failed":
                response.headers["X-WhatsApp-Error"] = "1"
            return view

    async def bulk_whatsapp(
        desk: LeadDesk, command: BulkWhatsAppCommand, *, send: bool
    ) -> BulkWhatsAppView:
        desk._require_manager()
        cfg = whatsapp_config()
        rows = await inbox.numbers(desk.db, desk.tenant_id)
        row = next((r for r in rows if command.number_id in (None, r.id)), None)
        if row is None:
            raise DeskError(409, "Connect a WhatsApp number in Settings → Integrations first.")
        approved = {(t.name, t.language): t for t in await inbox.approved_templates(desk.db, row)}
        chosen = approved.get((command.template, command.language))
        if chosen is None:
            raise DeskError(422, "Pick an approved template.")
        text = cloud.template_text(chosen.components)
        needed = cloud.placeholders(text)
        if len([value for value in command.values if value.strip()]) < needed:
            raise DeskError(422, f"Fill in all {needed} parts of the template.")
        ready, skipped = await inbox.bulk_plan(desk, row, command.lead_ids)
        view = BulkWhatsAppView(
            ready=len(ready),
            skipped=[
                SkipView(reason=key, words=inbox.SKIP_WORDS[key], count=count)
                for key, count in skipped.items()
            ],
            text=cloud.fill(text, command.values[:needed]),
            limit=inbox.BULK_LIMIT,
        )
        if not send:
            return view
        if command.command_id is None:
            raise DeskError(422, "That send can't be told apart from another. Try again.")
        if len(ready) > inbox.BULK_LIMIT:
            raise DeskError(422, f"Send to {inbox.BULK_LIMIT} leads or fewer at a time.")
        if command.confirm != len(ready):
            raise DeskError(409, "Who gets it changed since you checked. Check again.")
        api = cloud.Cloud(cfg)
        sent = failed = 0
        for lead in ready:
            message = await inbox.send(
                desk,
                cfg,
                api,
                lead.id,
                command_id=uuid5(command.command_id, str(lead.id)),
                number_id=row.id,
                body=None,
                template=command.template,
                language=command.language,
                values=inbox.bulk_values(command.values[:needed], lead),
            )
            if message.status == "failed":
                failed += 1
            else:
                sent += 1
        await desk.db.flush()
        return view.model_copy(update={"sent": sent, "failed": failed})

    @router.post(
        "/leads/bulk-whatsapp/preview",
        response_model=BulkWhatsAppView,
        response_model_by_alias=True,
    )
    async def bulk_whatsapp_preview(
        command: BulkWhatsAppCommand, request: Request, response: Response
    ) -> BulkWhatsAppView:
        """Who one template would reach, and who is skipped and why. Sends nothing."""
        async with desk_for(request, response) as desk:
            return await bulk_whatsapp(desk, command, send=False)

    @router.post(
        "/leads/bulk-whatsapp", response_model=BulkWhatsAppView, response_model_by_alias=True
    )
    async def bulk_whatsapp_send(
        command: BulkWhatsAppCommand, request: Request, response: Response
    ) -> BulkWhatsAppView:
        """Send one approved template to every lead who said yes to WhatsApp."""
        async with desk_for(request, response, write=True) as desk:
            return await bulk_whatsapp(desk, command, send=True)

    @router.post(
        "/leads/{lead_id}/whatsapp/opt-in",
        response_model=ConversationView,
        response_model_by_alias=True,
    )
    async def lead_whatsapp_opt_in(
        lead_id: UUID, command: OptInCommand, request: Request, response: Response
    ) -> ConversationView:
        async with desk_for(request, response, write=True) as desk:
            await inbox.record_opt_in(
                desk, lead_id, command_id=command.command_id, agreed=command.agreed, how=command.how
            )
            return await conversation_view(desk, lead_id)

    @router.get("/whatsapp/inbox", response_model=list[ThreadView], response_model_by_alias=True)
    async def whatsapp_inbox(request: Request, response: Response) -> list[ThreadView]:
        async with desk_for(request, response) as desk:
            return [
                ThreadView(
                    lead_id=thread.lead_id,
                    lead_name=thread.lead_name,
                    last_text=thread.last_text,
                    last_at=thread.last_at,
                    waiting=thread.waiting,
                    window_open=thread.window_open,
                    account_id=thread.number_id,
                    place=thread.place,
                    last_kind=thread.last_kind,
                    last_direction=thread.last_direction,
                    last_status=thread.last_status,
                    waiting_since=thread.waiting_since,
                    window_closes_at=thread.window_closes_at,
                    owner_id=thread.owner_id,
                    owner_name=thread.owner_name,
                    not_lead=thread.not_lead,
                    wa_id=thread.wa_id if thread.team_chat else None,
                    binned=thread.binned,
                    key=(
                        f"whatsapp:{thread.number_id}:{_person_key(desk.tenant_id, thread.wa_id)}"
                        if thread.team_chat
                        else None
                    ),
                )
                for thread in await inbox.inbox(desk)
            ]

    def not_leads_view(found: not_leads.NotLeads) -> NotLeadsView:
        return NotLeadsView(
            revision=found.revision,
            entries=[
                NotLeadEntry(number=str(item["number"]), label=item.get("label"))
                for item in found.entries
            ],
            team=found.team,
            can_edit=found.can_edit,
        )

    @router.get("/whatsapp/not-leads", response_model=NotLeadsView, response_model_by_alias=True)
    async def whatsapp_not_leads(request: Request, response: Response) -> NotLeadsView:
        async with desk_for(request, response) as desk:
            return not_leads_view(await not_leads.view(desk))

    @router.put("/whatsapp/not-leads", response_model=NotLeadsView, response_model_by_alias=True)
    async def save_whatsapp_not_leads(
        command: NotLeadsCommand, request: Request, response: Response
    ) -> NotLeadsView:
        async with desk_for(request, response, write=True) as desk:
            return not_leads_view(
                await not_leads.save(
                    desk,
                    [entry.model_dump() for entry in command.entries],
                    expected_revision=command.expected_revision,
                    command_id=command.command_id,
                )
            )

    @router.get("/chats", response_model=ChatsView, response_model_by_alias=True)
    async def chats(request: Request, response: Response) -> ChatsView:
        """WhatsApp, Messenger and Instagram conversations together (the Chats screen):
        waiting ones first, then newest. A seller sees only the leads they own."""
        async with desk_for(request, response) as desk:
            _, config = await desk.settings()
            target = sla.read(config)
            unread = await chat_reads.unread(desk)

            def unread_for(channel: str, account: UUID | None, lead: UUID | None) -> int:
                return unread.get((channel, account, lead), 0) if account and lead else 0

            rows: list[ChatThreadView] = [
                ChatThreadView(
                    key=f"whatsapp:{thread.number_id}:"
                    f"{_person_key(desk.tenant_id, thread.lead_id or thread.wa_id)}",
                    channel="whatsapp",
                    lead_id=thread.lead_id,
                    lead_name=thread.lead_name,
                    last_text=thread.last_text,
                    last_at=thread.last_at,
                    waiting=thread.waiting,
                    window_open=thread.window_open,
                    account_id=thread.number_id,
                    place=thread.place,
                    last_kind=thread.last_kind,
                    last_direction=thread.last_direction,
                    last_status=thread.last_status,
                    waiting_since=thread.waiting_since,
                    window_closes_at=thread.window_closes_at,
                    owner_id=thread.owner_id,
                    owner_name=thread.owner_name,
                    not_lead=thread.not_lead,
                    wa_id=thread.wa_id if thread.team_chat else None,
                    binned=thread.binned,
                    unread=None
                    if thread.team_chat
                    else unread_for("whatsapp", thread.number_id, thread.lead_id),
                )
                for thread in await inbox.inbox(desk)
            ]
            rows += [
                ChatThreadView(
                    key=f"{thread.channel}:{thread.account_id}:"
                    f"{_person_key(desk.tenant_id, thread.user_id)}",
                    channel="instagram" if thread.channel == "instagram" else "messenger",
                    lead_id=thread.lead_id,
                    lead_name=thread.lead_name,
                    last_text=thread.last_text,
                    last_at=thread.last_at,
                    waiting=thread.waiting,
                    window_open=thread.window_open,
                    account_id=thread.account_id,
                    place=thread.place,
                    last_kind=thread.last_kind,
                    last_direction=thread.last_direction,
                    last_status=thread.last_status,
                    waiting_since=thread.waiting_since,
                    window_closes_at=thread.window_closes_at,
                    owner_id=thread.owner_id,
                    owner_name=thread.owner_name,
                    binned=thread.binned,
                    unread=unread_for(thread.channel, thread.account_id, thread.lead_id),
                )
                for thread in await social_inbox.inbox(desk)
            ]
            rows.sort(key=lambda row: (not row.waiting, -row.last_at.timestamp()))
            return ChatsView(
                generated_at=desk.now,
                sla=ChatsSla(on=bool(target.on), minutes=int(target.minutes)),
                threads=rows[:CHATS_LIMIT],
            )

    # Dev reaches these through the Leads webhook's Cloudflare Access bypass
    # (/v1/lead-desk/meta/webhook/*); staging and production use the canonical path.
    @router.get("/meta/webhook/whatsapp", response_class=PlainTextResponse)
    @router.get("/whatsapp/webhook", response_class=PlainTextResponse)
    async def whatsapp_verify(request: Request) -> PlainTextResponse:
        """Meta checks the callback address once when the webhook is set up."""
        same_host(request)
        cfg = whatsapp_config()
        params = request.query_params
        if (
            params.get("hub.mode") == "subscribe"
            and params.get("hub.verify_token") == cfg.verify_token
            and params.get("hub.challenge")
        ):
            return PlainTextResponse(params["hub.challenge"][:200], headers=NO_STORE)
        raise HTTPException(403, "Unknown verify token.", headers=NO_STORE)

    @router.post("/meta/webhook/whatsapp")
    @router.post("/whatsapp/webhook")
    async def whatsapp_webhook(request: Request) -> dict[str, int]:
        """Meta's signed notice of messages, delivery statuses and template reviews."""
        same_host(request)
        cfg = whatsapp_config()
        raw = bytearray()
        async for chunk in request.stream():
            if len(raw) + len(chunk) > _MAX_WEBHOOK:
                raise HTTPException(413, "That's too large.", headers=NO_STORE)
            raw.extend(chunk)
        if not cloud.signature_ok(
            cfg.app_secret, bytes(raw), request.headers.get("x-hub-signature-256")
        ):
            raise HTTPException(401, "Bad signature.", headers=NO_STORE)
        try:
            payload = json.loads(bytes(raw))
        except (UnicodeDecodeError, ValueError):
            raise HTTPException(422, "Send JSON.", headers=NO_STORE) from None
        if not isinstance(payload, dict):
            raise HTTPException(422, "Send one JSON object.", headers=NO_STORE)
        delivery = cloud.parse(payload)
        async with ctx.sessions() as database, database.begin():
            done = await inbox.receive(database, delivery, now=datetime.now(UTC))
        return {
            "messages": done.messages,
            "leads": done.leads_created,
            "statuses": done.statuses,
            "templates": done.templates,
            "not_leads": done.not_leads,
        }

    # ----- first-response SLA ---------------------------------------------------------

    def sla_view(value: sla.SlaSettings) -> SlaView:
        return SlaView(
            on=value.on,
            minutes=value.minutes,
            alert_managers=value.alert_managers,
            targets=list(sla.TARGETS),
        )

    @router.get("/sla", response_model=SlaView, response_model_by_alias=True)
    async def sla_settings(request: Request, response: Response) -> SlaView:
        async with desk_for(request, response) as desk:
            _, config = await desk.settings()
            return sla_view(sla.read(config))

    @router.put("/sla", response_model=SlaView, response_model_by_alias=True)
    async def save_sla(command: SlaCommand, request: Request, response: Response) -> SlaView:
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            value = sla.SlaSettings(command.on, command.minutes, command.alert_managers)
            try:
                stored = sla.as_config(value)
            except ValueError as error:
                raise DeskError(422, str(error)) from None
            row = await desk.settings_for_edit()
            # Its own part of the settings: the team settings form's revision stays.
            row.config = {**(row.config or {}), sla.KEY: stored}
            await desk.db.flush()
            return sla_view(value)

    @router.get("/reports/sla", response_model=SlaReport, response_model_by_alias=True)
    async def sla_report(
        request: Request, response: Response, start: date | None = None, end: date | None = None
    ) -> SlaReport:
        async with desk_for(request, response) as desk:
            desk._require_manager()
            last = end or desk.now.date()
            first = start or last - timedelta(days=6)
            if first > last or (last - first).days > 92:
                raise DeskError(422, "Pick up to 92 days.")
            settings_value, sellers = await sla.report(
                desk.db,
                desk.tenant_id,
                start=datetime.combine(first, time.min, tzinfo=UTC),
                end=datetime.combine(last + timedelta(days=1), time.min, tzinfo=UTC),
                now=desk.now,
            )
            late = await sla.late_now(desk.db, desk.tenant_id, now=desk.now)
            names = await desk._names(
                [seller.person_id for seller in sellers] + [item.owner_person_id for item in late]
            )
            return SlaReport(
                late=[
                    LateView(
                        lead_id=item.lead_id,
                        lead_name=item.lead_name,
                        seller=names.get(item.owner_person_id, "Not shared out yet")
                        if item.owner_person_id
                        else "Not shared out yet",
                        minutes_late=item.minutes_late,
                    )
                    for item in late
                ],
                settings=sla_view(settings_value),
                start=first,
                end=last,
                sellers=[
                    SellerSlaView(
                        person_id=seller.person_id,
                        name=names.get(seller.person_id, "Not shared out yet")
                        if seller.person_id
                        else "Not shared out yet",
                        leads=seller.leads,
                        in_time=seller.in_time,
                        breached=seller.breached,
                        waiting=seller.waiting,
                        median_minutes=seller.median_minutes,
                    )
                    for seller in sellers
                ],
            )

    # ----- WhatsApp files, broadcasts and sequences (0162) -----------------------------

    def media_view(row: Any) -> MediaView:
        return MediaView(
            id=row.id,
            label=row.label,
            kind=row.kind,
            filename=row.filename,
            content_type=row.content_type,
            size_bytes=row.size_bytes,
            created_at=row.created_at,
        )

    @router.get("/whatsapp/media", response_model=list[MediaView], response_model_by_alias=True)
    async def whatsapp_media(request: Request, response: Response) -> list[MediaView]:
        """The workspace's WhatsApp files (anyone on the team may send one in a chat)."""
        async with desk_for(request, response) as desk:
            return [media_view(row) for row in await wa_media.library(desk.db, desk.tenant_id)]

    @router.post(
        "/whatsapp/media",
        response_model=MediaView,
        response_model_by_alias=True,
        status_code=201,
    )
    async def whatsapp_media_add(
        request: Request,
        response: Response,
        label: str = Query(min_length=1, max_length=80),
        filename: str | None = Query(default=None, max_length=200),
    ) -> MediaView:
        """Add one file: the request body is the file itself (PDF, JPEG, PNG or MP4)."""
        limit = max(wa_media.LIMITS.values())
        raw = bytearray()
        async for chunk in request.stream():
            if len(raw) + len(chunk) > limit:
                raise HTTPException(413, "Keep the file under 16 MB.", headers=PRIVATE)
            raw.extend(chunk)
        async with desk_for(request, response, write=True) as desk:
            row = await wa_media.add(
                desk, media_store, data=bytes(raw), label=label, filename=filename
            )
            return media_view(row)

    @router.delete(
        "/whatsapp/media/{media_id}",
        response_model=list[MediaView],
        response_model_by_alias=True,
    )
    async def whatsapp_media_archive(
        media_id: UUID, request: Request, response: Response
    ) -> list[MediaView]:
        """Archive a file: it stays for the messages that carried it, and goes out no more."""
        async with desk_for(request, response, write=True) as desk:
            await wa_media.archive(desk, media_id)
            return [media_view(row) for row in await wa_media.library(desk.db, desk.tenant_id)]

    @router.get("/whatsapp/media/{media_id}/file", response_model=None)
    async def whatsapp_media_file(media_id: UUID, request: Request, response: Response) -> Response:
        """The file itself, to look at before it goes out."""
        async with desk_for(request, response) as desk:
            row = await wa_media.one(desk.db, desk.tenant_id, media_id, live=False)
            try:
                data = media_store.read(row.storage_key, expected_sha256=row.sha256)
            except wa_media.MediaError as error:
                raise DeskError(404, str(error)) from None
        return Response(
            data,
            media_type=row.content_type,
            headers={
                **PRIVATE,
                "Content-Disposition": f'inline; filename="{row.filename}"',
                "X-Content-Type-Options": "nosniff",
            },
        )

    async def campaign_view(desk: LeadDesk, campaign: Any) -> CampaignView:
        counted = await wa_campaigns.numbers(desk.db, campaign)
        return CampaignView(
            id=campaign.id,
            kind=campaign.kind,
            name=campaign.name,
            status=campaign.status,
            number_id=campaign.number_id,
            steps=list(campaign.steps or []),
            audience=dict(campaign.audience or {}),
            send_at=campaign.send_at,
            per_minute=campaign.per_minute,
            created_at=campaign.created_at,
            ended_at=campaign.ended_at,
            numbers=CampaignNumbers(
                people=counted["people"], reasons=counted["reasons"], **counted["messages"]
            ),
        )

    async def start_campaign(
        desk: LeadDesk, command: CampaignCommand, *, dry_run: bool
    ) -> tuple[Any, wa_campaigns.Plan]:
        if command.kind == "broadcast" and command.filters is None:
            raise DeskError(422, "Choose who gets it: stages, sources, owners or leads.")
        filters = command.filters.model_dump(mode="json") if command.filters else None
        return await wa_campaigns.create(
            desk,
            kind=command.kind,
            name=command.name,
            number_id=command.number_id,
            steps=[step.stored() for step in command.steps],
            trigger=command.trigger.model_dump() if command.trigger else None,
            filters=filters,
            send_at=command.send_at,
            per_minute=command.per_minute,
            command_id=command.command_id,
            confirm=command.confirm,
            agreed=command.agreed,
            dry_run=dry_run,
        )

    @router.get(
        "/whatsapp/campaigns", response_model=list[CampaignView], response_model_by_alias=True
    )
    async def whatsapp_campaigns(request: Request, response: Response) -> list[CampaignView]:
        async with desk_for(request, response) as desk:
            desk._require_manager()
            return [
                await campaign_view(desk, campaign)
                for campaign in await wa_campaigns.listing(desk.db, desk.tenant_id)
            ]

    @router.post(
        "/whatsapp/campaigns/preview",
        response_model=CampaignPreview,
        response_model_by_alias=True,
    )
    async def whatsapp_campaign_preview(
        command: CampaignCommand, request: Request, response: Response
    ) -> CampaignPreview:
        """Who a broadcast would reach, and who is skipped and why. Sends nothing."""
        async with desk_for(request, response) as desk:
            _, found = await start_campaign(desk, command, dry_run=True)
            return CampaignPreview(
                ready=len(found.ready),
                skipped=[
                    SkipView(reason=key, words=wa_campaigns.SKIP_WORDS.get(key, key), count=n)
                    for key, n in found.skipped.items()
                ],
                limit=wa_campaigns.BROADCAST_LIMIT,
            )

    @router.post(
        "/whatsapp/campaigns",
        response_model=CampaignView,
        response_model_by_alias=True,
        status_code=201,
    )
    async def whatsapp_campaign_start(
        command: CampaignCommand, request: Request, response: Response
    ) -> CampaignView:
        """Start a broadcast or a sequence; the WhatsApp loop sends it."""
        async with desk_for(request, response, write=True) as desk:
            campaign, _ = await start_campaign(desk, command, dry_run=False)
            if campaign is None:
                raise DeskError(409, "That campaign didn't start. Try again.")
            return await campaign_view(desk, campaign)

    @router.get(
        "/whatsapp/campaigns/{campaign_id}",
        response_model=CampaignView,
        response_model_by_alias=True,
    )
    async def whatsapp_campaign(
        campaign_id: UUID, request: Request, response: Response
    ) -> CampaignView:
        async with desk_for(request, response) as desk:
            desk._require_manager()
            return await campaign_view(
                desk, await wa_campaigns.one(desk.db, desk.tenant_id, campaign_id)
            )

    @router.post(
        "/whatsapp/campaigns/{campaign_id}/status",
        response_model=CampaignView,
        response_model_by_alias=True,
    )
    async def whatsapp_campaign_status(
        campaign_id: UUID, command: CampaignStatusCommand, request: Request, response: Response
    ) -> CampaignView:
        """Pause, resume or end a campaign."""
        async with desk_for(request, response, write=True) as desk:
            campaign = await wa_campaigns.set_status(desk, campaign_id, command.status)
            return await campaign_view(desk, campaign)

    @router.get("/whatsapp/analytics", response_model=AnalyticsView, response_model_by_alias=True)
    async def whatsapp_analytics(
        request: Request, response: Response, days: int = Query(default=30, ge=1, le=92)
    ) -> AnalyticsView:
        """What every automatic and campaign message did: sent, delivered, read, failed,
        replied and won, by what sent it and its template."""
        async with desk_for(request, response) as desk:
            desk._require_manager()
            since = desk.now - timedelta(days=days)
            names = {
                campaign.id: campaign.name
                for campaign in await wa_campaigns.listing(desk.db, desk.tenant_id)
            }
            return AnalyticsView(
                since=since,
                rows=[
                    AnalyticsRow(
                        sent_by=row["sentBy"],
                        campaign_id=row["campaignId"],
                        campaign=names.get(row["campaignId"]) if row["campaignId"] else None,
                        template=row["template"],
                        sent=row["sent"],
                        delivered=row["delivered"],
                        read=row["read"],
                        failed=row["failed"],
                        replied=row["replied"],
                        won=row["won"],
                    )
                    for row in await wa_campaigns.overview(desk.db, desk.tenant_id, since=since)
                ],
            )

    application.include_router(router)
    runner.attach(
        application,
        ctx.sessions,
        settings.environment,
        storage_root=settings.sales_xray_storage_root,
    )
