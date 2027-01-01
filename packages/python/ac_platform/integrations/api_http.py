"""The Sales XRay API for other apps: ``Authorization: Bearer sxk_...`` or ``sxa_...``.

Base address: ``https://<sales x-ray host>/v1/api``.

- GET  /me                  who is calling: organisation or workspace, scopes (any scope)
- GET  /calls               calls, newest first (calls:read)
- GET  /calls/{id}          one call, with its facts when reports:read is held (calls:read)
- GET  /calls/{id}/facts    the facts found in one call (reports:read)
- GET  /leads               leads, newest change first, with the organisation's own
                            stages; ``stage`` is one of their keys, or open (leads:read)
- GET  /leads/{id}          one lead (leads:read)
- GET  /lists, POST /lists/move, POST /leads/{id}/signals: the company's lists of people who
  are not sales leads, moving people between them, and signs from them (lists_api.py).
  Without ``pipeline`` every lead request here means Sales
- GET  /duplicates          leads that may be one person, the likeliest first, with counts
                            (leads:read; an organisation's owners and admins)
- GET  /duplicates/{id}     one pair side by side: why, the lead a merge would keep and who
                            would have it (leads:read; owners and admins). Merging stays in
                            Sales XRay, with a person.
- POST /leads               add a lead; the same ``external_id`` again changes nothing
                            (an id another person already has is a lead of its own)
                            (leads:write). An app's lead shows the app's name as its source.
- POST /leads/imports       up to 10,000 leads at once, filed in the background through the
                            app's own file import; ``Idempotency-Key`` (leads:write;
                            integrations/lead_imports.py)
- GET  /webhook             the organisation's webhook, and the events and facts it can send;
                            PUT saves it (the secret shows once), POST /webhook/test sends a
                            signed test, /webhook/rotate and /rotate/finish change the secret,
                            /webhook/disable stops it, GET /webhook/deliveries the last 50 and
                            POST /webhook/deliveries/{id}/retry sends one again
                            (webhooks:manage; an organisation's key held by an owner or admin,
                            within the plan's webhooks; integrations/webhooks.py)
- POST /leads/imports/uploads  a one-time address (15 minutes) to PUT a CSV of up to 10,000
                            leads to, without the key: it queues as one import, the same file
                            twice once (leads:write; integrations/import_uploads.py)
- PUT  /leads/imports/upload/{token}  the CSV itself
- GET  /leads/imports       recent imports; /leads/imports/{id} where one stands;
                            /leads/imports/{id}/rows each row's outcome (leads:write)
- PATCH /leads/{id}         change a lead's name, company, city, interest or language, as
                            an AI write with Undo (leads:update; the owner's switch decides)
- POST /leads/{id}/stage    move a lead to another stage with the reason, as an AI write
                            with Undo; Won, Lost and Junk wait for a person (leads:stage;
                            the owner's switch decides), except from an owner's or admin's
                            organisation key, which closes with the reason (and Won's amount)
- POST /leads/{id}/worth    what an open lead may bring, in rupees, or how many pieces it
                            wants; an estimate, never revenue (leads:update)
- POST /leads/{id}/refund   money given back on a Won lead: a part lowers what it brought, all
                            of it puts the lead back in an open stage; one request_id counts
                            once, and one of an amount Razorpay told of already is asked
                            about first (leads:stage; who may close a lead from here)
- POST /leads/{id}/assign   give a lead to a teammate, or to whom the lead rules pick, with
                            Undo (leads:assign; an owner's or admin's organisation key only)
- POST /leads/bulk          one stage move or assign for up to 1,000 leads (ids, or a stage
                            filter), each lead its own change with Undo; above 5 leads,
                            preview first and send its preview_sha (an owner's or admin's
                            organisation key only; ai-writes.md, "Amended 15 Nov")
- POST /changes/undo-request  undo every change one bulk request made
- POST /calls               a recording for the connected person to add to their calls;
                            it waits for them, nothing is analysed (calls:write; see
                            integrations/app_uploads.py)
- GET  /calls/uploads/{id}  what became of one (calls:write)
- GET  /tasks               open tasks, as the app's Tasks list shows them: overdue, today
                            or upcoming, and how many of each; ``person`` for an owner or
                            admin (leads:read)
- POST /tasks/{id}/done     mark a task on a lead done, as an AI write with Undo (reopens it)
- POST /tasks/{id}/snooze   snooze a task on a lead (15m, 1h, evening, tomorrow, week), as
                            an AI write with Undo (puts its due back) (leads:tasks; the
                            owner's switch for tasks decides both)
- GET  /team                the team as the app shows it: names and roles (never emails),
                            who takes new leads, lead limits and today's work, and the
                            unassigned leads (team:read; an organisation's key, or a
                            person whose role sees the team)
- GET  /analysis-time       the workspace's analysis time: given, used and left, and the
                            longest call (calls:read; time only, never a price;
                            integrations/analysis_time.py)
- GET  /analysis-time/team  the same, and what each member used of it (calls:read; an
                            organisation's key, or its owners and admins)
- GET  /workspace, /team/invites; POST /team/invites, /team/invites/{id}/resend and /revoke,
  /team/{person_id}/role and /remove, /leads/shelf, /leads/reassign: the admin primitives
  (team:read, team:manage, leads:archive, leads:assign; integrations/admin_api.py)

Who sees what:
- An API key, or a token from an app an organisation connected, works with the role that
  the person who made or connected it holds right now, read on every request. While they
  run the organisation (owner or admin) it sees what they see: every call the library shows
  (retention, deletion and test calls apply), every lead. With any other role it acts as
  that person, as a platform app does; once they leave, it stops.
- A token from a platform app a person connected for themself (for example Pulse)
  acts as that person and sees what they see in Sales XRay: their own calls and
  leads, or their team's when they are an owner or admin. The membership is checked
  on every request, so a person who leaves an organisation stops seeing it at once.
  A Personal workspace has calls but no leads.

Sensitive (withheld) segments are never quoted. Errors are JSON
``{"error": {"code", "message"}}``; 120 requests a minute per key or connection, then
429 with ``Retry-After``. The MCP server (``/v1/mcp``) reads through the same class.
"""

from __future__ import annotations

import re
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping
from contextlib import asynccontextmanager
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Any, Final, Literal
from uuid import UUID

from fastapi import APIRouter, FastAPI, Query, Request
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import select, tuple_
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.audit.service import AuditRepository
from ac_platform.call_data import facts as call_facts
from ac_platform.call_data.models import CallObject
from ac_platform.http.rate_limits import InMemoryTokenBucketLimiter, RateLimitRule
from ac_platform.http.routes import RouteContext
from ac_platform.integrations import (
    analysis_time,
    app_uploads,
    import_uploads,
    keys,
    lead_imports,
    oauth,
    sealed,
    tiers,
    webhooks,
    write_policy,
)
from ac_platform.integrations.ai_writes import AiWriteError, AiWrites, Door
from ac_platform.integrations.errors import IntegrationError
from ac_platform.integrations.models import IntegrationOAuthClient
from ac_platform.integrations.scopes import CONSENT_GIVES, MANAGER_SCOPES
from ac_platform.kernel.authz import ActorContext
from ac_platform.lead_desk import duplicate_queue, purposes, purposes_write, tags
from ac_platform.lead_desk.capture import CaptureError, extract
from ac_platform.lead_desk.contracts import (
    DEAL_AMOUNT_MAX,
    PIECES_MAX,
    LeadPage,
    LeadRow,
    RefundId,
    SaleRest,
    TaskBucket,
    TaskKind,
    TaskSnoozeChoice,
)
from ac_platform.lead_desk.intake import caller_ref, ids_in_turn
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.lead_desk.journey import pipelines
from ac_platform.lead_desk.models import Lead
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer
from ac_platform.lead_desk.tasks import TaskBook
from ac_platform.tenancy.models import Membership, Organisation, Tenant
from ac_platform.tenancy.roles import ORG_ROLES, READ_ONLY_ROLES, can

PRIVATE = {"Cache-Control": "no-store"}
PAGE = 50
RULE = RateLimitRule(
    name="integrations-api-key",
    method="GET",
    path=re.compile(r"^/v1/api/"),
    capacity=120,
    refill_seconds=60.0,
)
_NIL = UUID(int=0)
# The desk's own kinds of stage, which callers from before the organisations' own stages
# still filter by; a stage key of the organisation's comes first.
KINDS = ("new", "not_connected", "follow_up", "interested", "won", "lost")
# The most leads a filter may match; each change takes the first write_policy.BULK_MAX.
FREEZE_MAX: Final = 10_000


class ApiError(Exception):
    more: Mapping[str, Any] | None = None  # what the app needs to answer it

    def __init__(self, status: int, code: str, message: str, retry_after: int | None = None):
        super().__init__(code)
        self.status, self.code, self.message, self.retry_after = status, code, message, retry_after


class NoteBody(BaseModel):
    """A note an app adds to a lead (docs/product/ai-writes.md). Only these fields."""

    model_config = ConfigDict(extra="forbid")
    note: str = Field(min_length=1, max_length=1000)
    request_id: str = Field(min_length=8, max_length=80)
    preview: bool = False


class TaskBody(BaseModel):
    """A task or reminder an app adds to a lead. Only these fields; its owner is the lead's."""

    model_config = ConfigDict(extra="forbid")
    kind: TaskKind
    due: AwareDatetime
    title: str | None = Field(default=None, max_length=200)
    note: str | None = Field(default=None, max_length=1000)
    ends_at: AwareDatetime | None = None
    remind_before_minutes: int | None = Field(default=None, ge=0, le=1440)
    request_id: str = Field(min_length=8, max_length=80)
    preview: bool = False


class LeadUpdateBody(BaseModel):
    """An app's change to a lead's details (docs/product/ai-writes.md, "update")."""

    model_config = ConfigDict(extra="forbid")
    fields: dict[str, str | None] = Field(min_length=1, max_length=8)
    expected_revision: int | None = Field(default=None, ge=1)
    request_id: str = Field(min_length=8, max_length=80)
    preview: bool = False


class StageBody(BaseModel):
    """An app moves a lead to another stage, with the reason (ai-writes.md, "stage")."""

    model_config = ConfigDict(extra="forbid")
    step: str = Field(min_length=1, max_length=40)
    reason: str = Field(min_length=1, max_length=500)
    # What the stage list asks for on some stages (for example why a talk is incomplete).
    reason_code: str | None = Field(default=None, min_length=1, max_length=40)
    next_action_at: AwareDatetime | None = None
    expected_revision: int | None = Field(default=None, ge=1)
    request_id: str = Field(min_length=8, max_length=80)
    preview: bool = False
    # Whole rupees, for a move to Won (an owner's or admin's organisation key).
    amount: int | None = Field(default=None, ge=1)


class WorthBody(BaseModel):
    """What an open lead may bring, in whole rupees, or how many pieces it wants, where the
    company's price goes by the number. Neither: take off what was said."""

    model_config = ConfigDict(extra="forbid")
    may_bring: int | None = Field(default=None, ge=1, le=DEAL_AMOUNT_MAX)
    pieces: int | None = Field(default=None, ge=1, le=PIECES_MAX)
    request_id: str = Field(min_length=8, max_length=80)
    preview: bool = False


class RefundBody(BaseModel):
    """Money given back on a Won lead, in whole rupees; no amount: all of it, and the lead goes
    back to an open stage (``step``, else where it was). ``request_id``: the refund's own id, so
    the same refund sent twice counts once. ``another_than``: refunds Razorpay told of already
    (the ids a 409 ``already_came_back`` names), when this is none of them. ``rest``: needed only
    after a 409 ``rest_open``, where all that came in goes back and a part is still to pay:
    ``off`` (the sale is off) or ``still_due`` (they still pay the rest)."""

    model_config = ConfigDict(extra="forbid")
    amount: int | None = Field(default=None, ge=1, le=DEAL_AMOUNT_MAX)
    reason: str | None = Field(default=None, max_length=500)
    step: str | None = Field(default=None, min_length=1, max_length=40)
    another_than: tuple[RefundId, ...] = Field(default=(), max_length=20)
    rest: SaleRest | None = None
    request_id: str = Field(min_length=8, max_length=80)
    preview: bool = False


class AssignBody(BaseModel):
    """An owner's or admin's organisation key gives a lead to a teammate (person_id from
    GET /team), or, with none, to whom the lead rules pick."""

    model_config = ConfigDict(extra="forbid")
    person_id: UUID | None = None
    expected_revision: int | None = Field(default=None, ge=1)
    request_id: str = Field(min_length=8, max_length=80)
    preview: bool = False


class BulkStage(BaseModel):
    model_config = ConfigDict(extra="forbid")
    step: str = Field(min_length=1, max_length=40)
    reason: str = Field(min_length=1, max_length=500)
    reason_code: str | None = Field(default=None, min_length=1, max_length=40)
    next_action_at: AwareDatetime | None = None
    amount: int | None = Field(default=None, ge=1)


class BulkAssign(BaseModel):
    model_config = ConfigDict(extra="forbid")
    person_id: UUID | None = None


class BulkChange(BaseModel):
    """Exactly one: a stage move or an assign."""

    model_config = ConfigDict(extra="forbid")
    stage: BulkStage | None = None
    assign: BulkAssign | None = None


class BulkFilter(BaseModel):
    """The leads a bulk change takes: by stage (a key from GET /leads's stages, or open), by
    the list they came in on, their side, their tag, who has them, or that nobody does.
    ``pipeline`` (or ``list``): one of the company's lists, by key or name; none is Sales."""

    model_config = ConfigDict(extra="forbid")
    pipeline: str | None = Field(default=None, min_length=1, max_length=80)
    stage: str | None = Field(default=None, min_length=1, max_length=40)
    search: str | None = Field(default=None, max_length=120)
    unassigned: bool = False
    side: Literal["inbound", "cold"] | None = None
    source: str | None = Field(default=None, min_length=1, max_length=120)
    tag: str | None = Field(default=None, min_length=1, max_length=32)
    owner_id: UUID | None = None
    import_id: UUID | None = None
    after: UUID | None = Field(
        default=None,
        description="To go on past the first 1,000: the next_after of the last answer.",
    )

    @model_validator(mode="before")
    @classmethod
    def _list_names_it(cls, value: Any) -> Any:
        return lead_imports.with_list(value)

    @model_validator(mode="after")
    def _says_which(self) -> BulkFilter:
        if not self.model_dump(
            exclude_none=True, exclude={"search", "after"}, exclude_defaults=True
        ):
            raise ValueError("Say which leads: a stage, unassigned, a side, a source or a tag.")
        if self.unassigned and self.owner_id is not None:
            raise ValueError("Choose leads nobody has, or one person's, not both.")
        return self


class BulkBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    lead_ids: list[UUID] | None = Field(default=None, min_length=1, max_length=1000)
    filter: BulkFilter | None = None
    change: BulkChange
    request_id: str = Field(min_length=8, max_length=80)
    preview: bool = False
    preview_sha: str | None = Field(default=None, min_length=64, max_length=64)


class WebhookBody(BaseModel):
    """The organisation's webhook: its address, events and the call facts it carries."""

    model_config = ConfigDict(extra="forbid")
    url: str = Field(min_length=8, max_length=2048)
    events: list[str] = Field(min_length=1, max_length=8)
    facts_profile: str | None = Field(default=None, max_length=64)


class UploadBody(BaseModel):
    """The choices for an import whose rows come as a CSV to a one-time address."""

    model_config = ConfigDict(extra="forbid")
    name: str = Field(default="CSV upload", min_length=1, max_length=200)
    side: Literal["inbound", "cold"] = "inbound"
    assign: Literal["rules", "none"] = "rules"
    duplicates: Literal["skip", "fill", "replace"] = "skip"
    pipeline: str | None = Field(default=None, max_length=40)
    stage: str | None = Field(default=None, max_length=40)

    @model_validator(mode="before")
    @classmethod
    def _list_names_it(cls, value: Any) -> Any:
        return lead_imports.with_list(value)


class UndoRequestBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_id: str = Field(min_length=8, max_length=80)


class TaskDoneBody(BaseModel):
    """An app marks a task on a lead done (ai-writes.md: leads:tasks)."""

    model_config = ConfigDict(extra="forbid")
    expected_revision: int | None = Field(default=None, ge=1)
    request_id: str = Field(min_length=8, max_length=80)
    preview: bool = False


class TaskSnoozeBody(TaskDoneBody):
    """An app snoozes a task on a lead, by one of the app's own choices."""

    choice: TaskSnoozeChoice


class UndoBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_id: str | None = Field(default=None, min_length=8, max_length=80)


class NewLeadBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, max_length=200)
    phone: str | None = Field(default=None, max_length=40)
    email: str | None = Field(default=None, max_length=320)
    company: str | None = Field(default=None, max_length=200)
    city: str | None = Field(default=None, max_length=120)
    interest: str | None = Field(default=None, max_length=200)
    note: str | None = Field(default=None, max_length=2000)
    external_id: str | None = Field(default=None, min_length=1, max_length=120)
    # The list a new one goes to, by key or name; none: the one that takes these leads.
    pipeline: str | None = Field(default=None, min_length=1, max_length=80)
    # What the lead may bring, in whole rupees, and how many pieces it wants (worth.py).
    may_bring: int | None = Field(default=None, ge=1, le=DEAL_AMOUNT_MAX)
    pieces: int | None = Field(default=None, ge=1, le=PIECES_MAX)
    # Anything else known about them, such as Budget: kept on the lead under its own name.
    other: lead_imports.OtherColumns | None = None

    @model_validator(mode="before")
    @classmethod
    def _list_names_it(cls, value: Any) -> Any:
        return lead_imports.with_list(value)


@dataclass(frozen=True, slots=True)
class Caller:
    """A checked key or token, with how far it reaches."""

    key: keys.KeyContext
    reach: Literal["organisation", "person"]
    role: str | None  # the role its person holds right now; None in a Personal workspace
    personal_workspace: bool = False

    @property
    def sees_team(self) -> bool:
        return self.reach == "organisation" or can(self.role, "team.view")

    @property
    def desk_role(self) -> str:
        """The Lead Desk role this caller works with: its person's role right now."""
        return self.role or ("owner" if self.reach == "organisation" else "member")


def _authenticate(
    connection: Any, presented: str, environment: str, now: datetime
) -> tuple[keys.KeyContext, bool] | None:
    """An API key (``sxk_``) or a Connect access token (``sxa_``), and whether it acts as
    one person (a platform app's connection)."""
    if presented.startswith("sxa_"):
        token = oauth.authenticate(connection, presented, now=now)
        if token is None or token.person_id is None:
            return None
        context = keys.KeyContext(
            key_id=token.grant_id,
            tenant_id=token.tenant_id,
            scopes=token.scopes,
            prefix=f"app {token.client_id}",
            acting_person_id=token.person_id,
        )
        return context, token.personal
    found = keys.authenticate(connection, presented, environment=environment, now=now)
    return None if found is None else (found, False)


def _error(error: ApiError) -> JSONResponse:
    headers = dict(PRIVATE)
    if error.status == 401:
        headers["WWW-Authenticate"] = 'Bearer realm="sales-xray"'
    if error.retry_after is not None:
        headers["Retry-After"] = str(error.retry_after)
    return JSONResponse(
        {"error": {"code": error.code, "message": error.message, **(error.more or {})}},
        status_code=error.status,
        headers=headers,
    )


def _label() -> Any:
    from ac_platform.conversation_intelligence.acquisition_models import (
        ConversationAcquisitionUsage as Usage,
    )
    from ac_platform.conversation_intelligence.submission_label_models import (
        ConversationSubmissionLabelRevision as Label,
    )

    return (
        select(Label.display_name)
        .where(Label.tenant_id == Usage.tenant_id, Label.submission_id == Usage.submission_id)
        .order_by(Label.revision.desc())
        .limit(1)
        .scalar_subquery()
    )


class Reader:
    """Everything the API and the MCP server read or write, for one checked caller."""

    def __init__(
        self,
        session: AsyncSession,
        caller: Caller,
        base: str | None,
        environment: str,
        tier: tiers.Tier | None = None,
        platform: tiers.Platform | None = None,
        resource: str | None = None,
        settings: Any = None,
    ) -> None:
        self.session, self.caller, self.base = session, caller, base
        # The server's settings, for reads composed as the app composes them.
        self.settings = settings
        # The origin the caller reached (app, API or MCP host): its own resource metadata.
        self.resource = resource or base
        self.environment = environment
        # What the workspace's plan lets apps do (integrations/tiers.py).
        self.platform = platform or tiers.DEFAULT_PLATFORM
        self.tier = tier or self.platform.tier("unbilled")

    @property
    def key(self) -> keys.KeyContext:
        return self.caller.key

    def require(self, scope: str) -> None:
        if scope not in self.effective_scopes():
            raise ApiError(403, "scope_missing", f"This key does not have {scope}.")
        # A plan that no longer includes it (a downgrade) stops it; the key is kept.
        if self.tier.enforce_existing and not self.tier.allows(scope):
            raise ApiError(403, "plan_scope", tiers.not_included(self.platform, scope))
        if not scope.endswith(":read"):
            self._refuse_read_only()

    def _refuse_read_only(self) -> None:
        # Roles B (25 Oct 2026): what a person's role cannot change, their keys and
        # connections cannot either, whatever scopes they were given.
        if self.caller.reach == "person" and self.caller.role in READ_ONLY_ROLES:
            raise ApiError(403, "role_read_only", "Your role can view only. Ask an owner or admin.")

    def _desk(self) -> LeadDesk:
        if self.caller.personal_workspace:
            raise ApiError(
                403, "organisation_only", "Leads are kept in organisations, not Personal."
            )
        viewer = Viewer(
            person_id=self.key.acting_person_id,
            tenant_id=self.key.tenant_id,
            role=self.caller.desk_role,
            name=self.key.prefix,
        )
        return LeadDesk(self.session, viewer)

    def _library(self, now: datetime) -> Any:
        from ac_platform.conversation_intelligence.acquisition_library import (
            _account_library_query,
            _report_columns,
        )

        # The organisation's calls for an owner's view (the actor ids are not used), or
        # this person's own calls.
        person = _NIL if self.caller.reach == "organisation" else self.key.acting_person_id
        reader = ActorContext(person_id=person, session_id=_NIL, tenant_id=self.key.tenant_id)
        has_report, _ = _report_columns()
        return _account_library_query(reader, now, every_owner=self.caller.sees_team), has_report

    def _item(self, usage: Any, reported: Any, title: str | None) -> dict[str, Any]:
        call_id = str(usage.submission_id)
        return {
            "id": call_id,
            "title": title,
            "created_at": usage.created_at.isoformat(),
            "duration_seconds": usage.reserved_seconds,
            "has_report": bool(reported),
            "open_url": f"{self.base}/analysis/calls/{call_id}" if self.base else None,
        }

    async def me(self) -> dict[str, Any]:
        name = await self.session.scalar(select(Tenant.name).where(Tenant.id == self.key.tenant_id))
        answer: dict[str, Any] = {
            "organisation": {"id": str(self.key.tenant_id), "name": name},
            "key": {"prefix": self.key.prefix, "scopes": sorted(self.key.scopes)},
            "environment": self.environment,
            "reach": self.caller.reach,
        }
        if self.caller.reach == "person":
            from ac_platform.identity.models import Person

            person = await self.session.scalar(
                select(Person.display_name).where(Person.id == self.key.acting_person_id)
            )
            answer["person"] = {"id": str(self.key.acting_person_id), "name": person}
            answer["workspace"] = {
                "id": str(self.key.tenant_id),
                "kind": "personal" if self.caller.personal_workspace else "organisation",
                "name": "Personal" if self.caller.personal_workspace else name,
                "role": self.caller.role,
            }
            if self.caller.personal_workspace:
                answer["organisation"] = None
        return answer

    async def calls(self, before: UUID | None = None) -> dict[str, Any]:
        from ac_platform.conversation_intelligence.acquisition_models import (
            ConversationAcquisitionUsage as Usage,
        )

        self.require("calls:read")
        now = datetime.now(UTC)
        library, has_report = self._library(now)
        query = library.add_columns(has_report, _label())
        if before is not None:
            cursor = (
                await self.session.execute(library.where(Usage.submission_id == before))
            ).scalar()
            if cursor is None:
                raise ApiError(404, "cursor_missing", "That call is not in this list.")
            query = query.where(
                tuple_(Usage.created_at, Usage.submission_id)
                < (cursor.created_at, cursor.submission_id)
            )
        rows = (
            await self.session.execute(
                query.order_by(Usage.created_at.desc(), Usage.submission_id.desc()).limit(PAGE + 1)
            )
        ).all()
        items = [self._item(usage, reported, title) for usage, reported, title in rows[:PAGE]]
        return {"calls": items, "next_before": items[-1]["id"] if len(rows) > PAGE else None}

    async def _visible(self, call_id: UUID) -> tuple[Any, Any, str | None]:
        from ac_platform.conversation_intelligence.acquisition_models import (
            ConversationAcquisitionUsage as Usage,
        )

        library, has_report = self._library(datetime.now(UTC))
        row = (
            await self.session.execute(
                library.add_columns(has_report, _label()).where(Usage.submission_id == call_id)
            )
        ).first()
        if row is None:
            raise ApiError(404, "call_missing", "That call is not here, or not yours to read.")
        return row[0], row[1], row[2]

    async def _facts(self, call_id: UUID) -> dict[str, Any]:
        where = (CallObject.tenant_id == self.key.tenant_id) & (CallObject.submission_id == call_id)
        result: dict[str, Any] = await self.session.run_sync(
            lambda sync: call_facts.prospect_facts(
                sync.connection(), where, {"kind": "call", "id": str(call_id)}
            )
        )
        return result

    async def call(self, call_id: UUID) -> dict[str, Any]:
        self.require("calls:read")
        usage, reported, title = await self._visible(call_id)
        answer = self._item(usage, reported, title)
        answer["facts"] = (
            (await self._facts(call_id))["facts"] if "reports:read" in self.key.scopes else None
        )
        return answer

    async def facts(self, call_id: UUID) -> dict[str, Any]:
        self.require("reports:read")
        if self.caller.reach == "person":
            await self._visible(call_id)
        return await self._facts(call_id)

    async def duplicates(self) -> dict[str, Any]:
        """Leads that may be one person (docs/product/lead-desk/duplicates.md, D4b): read
        only, for an organisation's owners and admins."""
        self.require("leads:read")
        try:
            queue = await duplicate_queue.queue(self._desk())
        except DeskError as error:
            raise ApiError(error.status, "lead_desk", str(error)) from None
        result: dict[str, Any] = queue.model_dump(mode="json", by_alias=True)
        return result

    async def duplicate(self, pair_id: UUID) -> dict[str, Any]:
        self.require("leads:read")
        try:
            pair = await duplicate_queue.compare(self._desk(), pair_id)
        except DeskError as error:
            raise ApiError(error.status, "lead_desk", str(error)) from None
        result: dict[str, Any] = pair.model_dump(mode="json", by_alias=True)
        return result

    async def lists_open(
        self,
    ) -> tuple[tuple[pipelines.Pipeline, ...], dict[str, purposes.ListRule]]:
        """The company's lists this caller may open, and what those that are not sales are
        for (lead_desk/purposes.py), by key."""
        desk = self._desk()
        found = await purposes_write.opened(desk, await desk._pipeline_list())
        rules = purposes.read((await desk.settings())[1])
        return found, {item.key: rules[item.key] for item in found if item.key in rules}

    async def one_list(self, text: str) -> str:
        """The key of the list this names, by key or name."""
        found, _ = await self.lists_open()
        item = purposes_write.named(found, text)
        if item is None:
            raise ApiError(
                422, "list_unknown", f"pipeline is one of {', '.join(i.key for i in found)}."
            )
        return item.key

    async def _named(self, pipeline: str | None) -> str | None:
        """The list a request means; None (or "sales"): every sales list together."""
        if pipeline is None:
            return None
        found, _ = await self.lists_open()
        if purposes_write.named(found, pipeline) is None and pipeline.casefold() == "sales":
            return None
        return await self.one_list(pipeline)

    async def _of(self, key: str | None) -> list[str]:
        """The keys of the lists meant: the one named, else every sales list."""
        if key is not None:
            return [key]
        found, rules = await self.lists_open()
        return [item.key for item in found if item.key not in rules]

    async def _tell_lists(self, answer: dict[str, Any], rows: list[dict[str, Any]]) -> None:
        """At a company with lists that are not sales: ``lists`` once, and on each person in
        one of those which it is. Every other company's answer is as it was."""
        found, rules = await self.lists_open()
        if not rules:
            return
        names = {item.key: item.name for item in found}

        def one(key: str) -> dict[str, str]:
            rule = rules.get(key)
            return {
                "key": key,
                "name": names[key],
                "purpose": rule.purpose if rule else purposes.SALES,
                "word": rule.word if rule else purposes.WORDS[purposes.SALES],
            }

        answer["lists"] = [one(item.key) for item in found]
        for row in rows:
            if row.get("pipeline") in rules:
                row["list"] = one(str(row["pipeline"]))

    async def leads(
        self,
        stage: str | None = None,
        offset: int = 0,
        limit: int = 50,
        search: str | None = None,
        pipeline: str | None = None,
    ) -> dict[str, Any]:
        """A page of leads, with the organisation's own stages (key and label) that
        ``stage`` filters by: one of their keys, or ``open`` for every open lead (the sales
        team's eight stages, orchestrator, 26 Oct 2026). ``pipeline``: one of its lists, by
        key or name; none is Sales."""
        self.require("leads:read")
        desk = self._desk()
        key = await self._named(pipeline)
        stages = await self.stages(key)
        keys = [item["key"] for item in stages]
        offset, limit = max(0, offset), max(1, min(50, limit))
        try:
            if stage is not None and stage in keys:
                page = await self._stage_page(desk, stage, offset, limit, search, key)
            elif stage is None or stage == "open" or stage in KINDS:
                page = await desk.leads(
                    scope="team" if self.caller.sees_team else "mine",
                    stage=stage,
                    search=search,
                    offset=offset,
                    limit=limit,
                    pipeline=key,
                )
            else:
                raise ApiError(422, "stage_unknown", f"stage is one of open, {', '.join(keys)}.")
        except DeskError as error:
            raise ApiError(error.status, "lead_desk", str(error)) from None
        result: dict[str, Any] = page.model_dump(mode="json", by_alias=True)
        result["stages"] = stages
        await self._tell_lists(result, result["leads"])
        return result

    async def stages(self, pipeline: str | None = None) -> list[dict[str, str]]:
        """The organisation's own stages, each pipeline's in its board's order, each key
        once (the first pipeline's label): one list's, or every sales list's."""
        found: dict[str, dict[str, str]] = {}
        for key in await self._of(pipeline):
            journey = await journeys.read(self.session, self.key.tenant_id, key)
            for stage in journey.board():
                found.setdefault(stage.key, {"key": stage.key, "label": stage.label})
        return list(found.values())

    async def _stage_page(
        self,
        desk: LeadDesk,
        step: str,
        offset: int,
        limit: int,
        search: str | None,
        named: str | None = None,
    ) -> LeadPage:
        """One of the organisation's own stages: its column on each pipeline's board, the
        pipelines in their order (each lead is in exactly one column)."""
        rows: list[LeadRow] = []
        total, skip = 0, offset
        for key in await self._of(named):
            board = await desk.board(
                pipeline=key,
                step=step,
                search=search,
                cursor=skip,
                limit=max(1, limit - len(rows)),
            )
            for group in board.groups:
                for column in group.columns:
                    total += column.count
                    rows.extend(column.cards[: limit - len(rows)])
                    skip = max(0, skip - column.count)
        end = offset + len(rows)
        return LeadPage(leads=tuple(rows), total=total, next_offset=end if end < total else None)

    async def lead(self, lead_id: UUID) -> dict[str, Any]:
        self.require("leads:read")
        try:
            detail = await self._desk().detail(lead_id)
        except DeskError as error:
            raise ApiError(error.status, "lead_desk", str(error)) from None
        result: dict[str, Any] = detail.model_dump(mode="json", by_alias=True)
        lead_list: dict[str, Any] = {}
        await self._tell_lists(lead_list, [result["lead"]])
        return result

    async def app_name(self) -> str | None:
        """The connected app's own name (for example "Pulse"); None for an API key."""
        if not self.key.prefix.startswith("app "):
            return None
        name = await self.session.scalar(
            select(IntegrationOAuthClient.name).where(
                IntegrationOAuthClient.client_id == self.key.prefix[4:]
            )
        )
        return (name or "An AI app")[:80]

    async def _manager_key(self) -> bool:
        """An organisation's API key (not a connected app) whose person is, right now, one
        of the organisation's owners or admins (ai-writes.md, "Amended 15 Nov")."""
        if self.caller.reach != "organisation" or self.key.prefix.startswith("app "):
            return False
        role = await self.session.scalar(
            select(Membership.role).where(
                Membership.tenant_id == self.key.tenant_id,
                Membership.person_id == self.key.acting_person_id,
                Membership.status == "active",
                Membership.ended_at.is_(None),
            )
        )
        return role in {"owner", "admin"}

    def consented(self) -> frozenset[str]:
        """What an owner or admin let their own connected app do across the team's leads (its
        Allow screen; scopes.MANAGER_SCOPES): none once they are no longer one, or the plan
        no longer includes it (ai-writes.md, "Amended 19 Dec")."""
        if (
            self.caller.reach != "person"
            or self.caller.personal_workspace
            or not self.key.prefix.startswith("app ")
            or not can(self.caller.role, "org.manage")
        ):
            return frozenset()
        return frozenset(
            scope
            for scope in MANAGER_SCOPES
            if scope in self.key.scopes
            and (self.tier.allows(scope) or not self.tier.enforce_existing)
        )

    def effective_scopes(self) -> frozenset[str]:
        """The connection's scopes with what those allow, for the tools it is shown; a
        person who is no longer an owner or admin has none of them."""
        given = self.consented()
        return (self.key.scopes - frozenset(MANAGER_SCOPES)) | {
            *given,
            *(scope for item in given for scope in CONSENT_GIVES[item]),
        }

    async def _writes(self) -> AiWrites:
        """Changes from this caller, behind the AI-write guardrails (ai-writes.md)."""
        self._refuse_read_only()
        desk = self._desk()
        name = await self.app_name()
        if name is not None:
            # The history names the app, never its client id.
            desk.viewer = replace(desk.viewer, name=name)
            allowed = self.effective_scopes()
            door = Door(
                via="connection",
                door_id=self.key.key_id,
                label=name,
                scopes=allowed,
                consented=frozenset(
                    action
                    for item in self.consented()
                    for action, scope in write_policy.SCOPES.items()
                    if scope in CONSENT_GIVES[item]
                ),
            )
        else:
            door = Door(
                via="key",
                door_id=self.key.key_id,
                label=f"API key {self.key.prefix}",
                scopes=self.key.scopes,
                manager_key=await self._manager_key(),
            )
        return AiWrites(desk, door)

    async def _write(self, change: Any) -> tuple[dict[str, Any], int]:
        try:
            answer: dict[str, Any] = await change
        except AiWriteError as error:
            refused = ApiError(error.status, error.code, str(error))
            refused.more = error.more
            raise refused from None
        except DeskError as error:
            raise ApiError(error.status, "lead_desk", str(error)) from None
        fresh = not (answer.get("preview") or answer.get("replayed"))
        return answer, 201 if fresh else 200

    async def add_note(self, lead_id: UUID, body: NoteBody) -> tuple[dict[str, Any], int]:
        writes = await self._writes()
        return await self._write(
            writes.note(lead_id, body.note, request_id=body.request_id, preview=body.preview)
        )

    async def add_task(self, lead_id: UUID, body: TaskBody) -> tuple[dict[str, Any], int]:
        writes = await self._writes()
        return await self._write(
            writes.task(
                lead_id,
                kind=body.kind,
                starts_at=body.due,
                ends_at=body.ends_at,
                title=body.title,
                note=body.note,
                remind_before_minutes=body.remind_before_minutes,
                request_id=body.request_id,
                preview=body.preview,
            )
        )

    async def update_lead(self, lead_id: UUID, body: LeadUpdateBody) -> tuple[dict[str, Any], int]:
        writes = await self._writes()
        return await self._write(
            writes.update(
                lead_id,
                dict(body.fields),
                request_id=body.request_id,
                expected_revision=body.expected_revision,
                preview=body.preview,
            )
        )

    async def tasks(self, view: str = "today", person: UUID | None = None) -> dict[str, Any]:
        """Open tasks as the app's Tasks list shows them (call-backs live in To Call):
        overdue, today or upcoming, with how many of each. ``person``: an owner's or
        admin's look at a seller's list (the desk's own check)."""
        self.require("leads:read")
        if view not in ("overdue", "today", "upcoming"):
            raise ApiError(422, "view", "view is overdue, today or upcoming.")
        bucket: TaskBucket = view  # type: ignore[assignment]
        try:
            listing = await TaskBook(self._desk()).listing(bucket, person)
        except DeskError as error:
            raise ApiError(error.status, "lead_desk", str(error)) from None
        result: dict[str, Any] = listing.model_dump(mode="json", by_alias=True)
        return result

    async def task_done(self, task_id: UUID, body: TaskDoneBody) -> tuple[dict[str, Any], int]:
        writes = await self._writes()
        return await self._write(
            writes.task_done(
                task_id,
                request_id=body.request_id,
                expected_revision=body.expected_revision,
                preview=body.preview,
            )
        )

    async def task_snooze(self, task_id: UUID, body: TaskSnoozeBody) -> tuple[dict[str, Any], int]:
        writes = await self._writes()
        return await self._write(
            writes.task_snooze(
                task_id,
                body.choice,
                request_id=body.request_id,
                expected_revision=body.expected_revision,
                preview=body.preview,
            )
        )

    async def move_stage(self, lead_id: UUID, body: StageBody) -> tuple[dict[str, Any], int]:
        writes = await self._writes()
        return await self._write(
            writes.stage(
                lead_id,
                body.step,
                reason=body.reason,
                reason_code=body.reason_code,
                next_action_at=body.next_action_at,
                expected_revision=body.expected_revision,
                request_id=body.request_id,
                preview=body.preview,
                amount=body.amount,
            )
        )

    async def lead_worth(self, lead_id: UUID, body: WorthBody) -> tuple[dict[str, Any], int]:
        writes = await self._writes()
        return await self._write(
            writes.worth(
                lead_id,
                amount=body.may_bring,
                pieces=body.pieces,
                request_id=body.request_id,
                preview=body.preview,
            )
        )

    async def refund(self, lead_id: UUID, body: RefundBody) -> tuple[dict[str, Any], int]:
        writes = await self._writes()
        return await self._write(
            writes.refund(
                lead_id,
                amount=body.amount,
                reason=body.reason,
                step=body.step,
                request_id=body.request_id,
                another_than=body.another_than,
                rest=body.rest,
                preview=body.preview,
            )
        )

    async def assign_lead(self, lead_id: UUID, body: AssignBody) -> tuple[dict[str, Any], int]:
        writes = await self._writes()
        return await self._write(
            writes.assign(
                lead_id,
                body.person_id,
                request_id=body.request_id,
                expected_revision=body.expected_revision,
                preview=body.preview,
            )
        )

    async def chosen(self, where: BulkFilter) -> tuple[list[UUID], int]:
        """The leads a filter takes now, up to the bulk limit, in the order of their ids (so
        ``after`` goes on from the last one), and how many match from there on."""
        desk = self._desk()
        tag = None
        if where.tag is not None:
            listed = await tags.listed(desk)
            name = " ".join(where.tag.split()).casefold()
            tag = next((t.tag_id for t in listed.tags if t.name.casefold() == name), None)
            if tag is None:
                raise ApiError(404, "tag_unknown", "No tag with that name here.")
        stage, step = where.stage, None
        key = await self._named(where.pipeline)
        if stage is not None and stage != "open":
            keys = [item["key"] for item in await self.stages(key)]
            if stage in keys:
                stage, step = None, stage
            elif stage not in KINDS:
                raise ApiError(422, "stage_unknown", f"stage is one of open, {', '.join(keys)}.")
        try:
            page = await desk.leads(
                scope="unassigned" if where.unassigned else "team",
                stage=stage,
                step=step,
                search=where.search,
                side=where.side,
                source=where.source,
                tag=tag,
                owner=where.owner_id,
                import_batch=where.import_id,
                pipeline=key,
                offset=0,
                freeze=FREEZE_MAX,
            )
        except DeskError as error:
            raise ApiError(error.status, "lead_desk", str(error)) from None
        if page.total > FREEZE_MAX:
            raise ApiError(
                422, "too_many", f"{page.total:,} leads match. Choose fewer: a source or a stage."
            )
        ids = sorted(desk.frozen_ids)
        if key is None:
            ids = await self._in_sales(desk, ids)
        if where.after is not None:
            ids = [item for item in ids if item > where.after]
        return ids[: write_policy.BULK_MAX], len(ids)

    async def _in_sales(self, desk: LeadDesk, ids: list[UUID]) -> list[UUID]:
        """The sales leads among these, in the same order: a search looks in every list, but
        a change that names no list is for Sales."""
        if not ids or not purposes.read((await desk.settings())[1]):
            return ids
        found = set(
            await self.session.scalars(
                select(Lead.id).where(
                    Lead.tenant_id == desk.tenant_id,
                    Lead.id.in_(ids),
                    purposes.sales(desk.tenant_id),
                )
            )
        )
        return [item for item in ids if item in found]

    async def _filtered(self, chosen: BulkFilter) -> list[UUID]:
        """The leads a filter takes, up to the bulk limit: a stage's newest change first."""
        self.require("leads:read")
        if chosen.stage is None or chosen.model_dump(
            exclude_none=True, exclude_defaults=True, exclude={"stage", "search", "pipeline"}
        ):
            return (await self.chosen(chosen))[0]
        found: list[UUID] = []
        offset: int | None = 0
        while offset is not None and len(found) < 1000:
            page = await self.leads(
                stage=chosen.stage,
                offset=offset,
                search=chosen.search,
                pipeline=chosen.pipeline,
            )
            found.extend(UUID(str(row["lead_id"])) for row in page["leads"])
            offset = page.get("next_offset")
        if await self._named(chosen.pipeline) is None:
            found = await self._in_sales(self._desk(), found)
        return found[:1000]

    async def bulk(self, body: BulkBody) -> tuple[dict[str, Any], int]:
        """One change to many leads (ai-writes.md, "Amended 15 Nov")."""
        if (body.lead_ids is None) == (body.filter is None):
            raise ApiError(422, "leads", "Send lead_ids or a filter, one of them.")
        change = body.change
        if (change.stage is None) == (change.assign is None):
            raise ApiError(422, "change", "The change is one stage move or one assign.")
        writes = await self._writes()
        ids = list(body.lead_ids) if body.lead_ids is not None else []
        more: dict[str, Any] = {}
        if body.filter is not None:
            if writes.door.consented:
                self.require("leads:read")
                ids, matching = await self.chosen(body.filter)
            else:
                ids = await self._filtered(body.filter)
                matching = len(ids)
            if matching > len(ids):
                more = {
                    "matching": matching,
                    "remaining": matching - len(ids),
                    "next_after": str(ids[-1]),
                }
        giving = (
            change.assign is not None
            and change.assign.person_id is not None
            and "assign" in writes.door.consented
        )
        if body.filter is not None and not ids and not giving:
            raise ApiError(404, "no_leads", "No leads match that filter.")
        if giving and change.assign is not None and change.assign.person_id is not None:
            # A connection gives them all in one pass (an AI app waits only so long).
            answer, status = await self._write(
                writes.share_out(
                    ids,
                    rule="one_person",
                    people=[change.assign.person_id],
                    groups={},
                    spread_all=False,
                    request_id=body.request_id,
                    asked=(
                        body.filter.model_dump(mode="json", exclude_none=True)
                        if body.filter is not None
                        else None
                    ),
                    preview=body.preview,
                    preview_sha=body.preview_sha,
                )
            )
            return (answer if answer.get("replayed") else {**answer, **more}), status
        # As JSON (ids and times as text): the preview answers it and hashes it.
        spec = (
            {"stage": change.stage.model_dump(mode="json", exclude_none=True)}
            if change.stage is not None
            else {"assign": change.assign.model_dump(mode="json") if change.assign else {}}
        )
        answer, status = await self._write(
            writes.bulk(
                ids,
                spec,
                request_id=body.request_id,
                preview=body.preview,
                preview_sha=body.preview_sha,
            )
        )
        return {**answer, **more}, status

    async def undo_request(self, body: UndoRequestBody) -> dict[str, Any]:
        writes = await self._writes()
        answer, _ = await self._write(writes.undo_request(body.request_id))
        return answer

    async def changes(self, lead_id: UUID | None = None) -> dict[str, Any]:
        writes = await self._writes()
        answer, _ = await self._write(writes.changes(lead_id=lead_id))
        return answer

    async def undo_change(self, change_id: UUID, body: UndoBody) -> dict[str, Any]:
        writes = await self._writes()
        answer, _ = await self._write(writes.undo(change_id, request_id=body.request_id))
        return answer

    async def team(self) -> dict[str, Any]:
        """The team as Lead Desk's Team page shows it, for apps (API gap 7, 15 Nov 2026):
        each person's name and role (never an email or phone), whether they take new leads,
        their lead limit and open leads, and today's work; and the leads waiting for an
        owner. Who may see it is the desk's own check (an organisation's key always)."""
        self.require("team:read")
        try:
            team = await self._desk().team()
        except DeskError as error:
            raise ApiError(error.status, "lead_desk", str(error)) from None
        return {
            "people": [
                {
                    "person_id": str(rep.person_id),
                    "name": rep.name,
                    "role": rep.role,
                    "takes_new_leads": rep.available,
                    "max_open_leads": rep.max_open,
                    "open_leads": rep.open_leads,
                    "over_limit": rep.over_capacity,
                    "due_now": rep.due_now,
                    "calls_today": rep.calls_today,
                    "connected_today": rep.connected_today,
                    "languages": list(rep.languages),
                    "areas": list(rep.areas),
                    "interests": list(rep.interests),
                }
                for rep in team.reps
            ],
            "unassigned_leads": team.unassigned,
            "waiting_first_call": team.waiting_first_call,
        }

    async def analysis_time(self, *, team: bool = False) -> dict[str, Any]:
        """The workspace's analysis time (and, for ``team``, each member's share), read as
        the app reads it. Time only, never a price; names, never emails."""
        self.require("calls:read")
        settings = self.settings
        tenant_id = self.key.tenant_id
        if settings is None or tenant_id == settings.operations_tenant_id:
            raise ApiError(404, "not_available", "Analysis time is kept for Sales XRay workspaces.")
        if team:
            if self.caller.personal_workspace:
                raise ApiError(403, "organisation_only", "A team's time is kept in organisations.")
            if self.caller.reach == "person" and self.caller.role not in {"owner", "admin"}:
                raise ApiError(
                    403,
                    "not_manager",
                    "Your organisation's owner or admin sees its team's analysis time.",
                )
            read = analysis_time.team
        else:
            read = analysis_time.left
        return await read(
            self.session,
            settings,
            tenant_id=tenant_id,
            person_id=self.key.acting_person_id,
            now=datetime.now(UTC),
        )

    # ----- the organisation's webhook (API gap 6, 15 Nov 2026) --------------------------

    async def _webhook_door(self) -> sealed.SealKey:
        """webhooks:manage, from an organisation's key held by an owner or admin (as Settings
        -> Integrations is theirs), within the plan's webhooks; the platform's seal key."""
        self.require("webhooks:manage")
        if not await self._manager_key():
            raise ApiError(
                403,
                "managers_only",
                "The webhook is managed with an organisation's API key held by an owner or admin.",
            )
        if self.tier.webhooks < 1:
            raise ApiError(403, "plan_scope", "Webhooks come with the Organisation plan.")
        seal = sealed.load_key()
        if seal is None:
            raise ApiError(503, "not_ready", "Webhooks aren't set up on this server yet.")
        return seal

    async def _hook_audit(self, action: str, payload: dict[str, Any] | None = None) -> None:
        await AuditRepository(self.session).append(
            tenant_id=self.key.tenant_id,
            actor_person_id=self.key.acting_person_id,
            actor_type="api_key",
            action=action,
            resource_type="partner_webhook_endpoint",
            payload={"via": f"API key {self.key.prefix}", **(payload or {})},
            now=datetime.now(UTC),
        )

    async def webhook(self) -> dict[str, Any]:
        await self._webhook_door()
        current = await webhooks.active(self.session, self.key.tenant_id)
        return {"webhook": await webhooks.view(self.session, current), "menu": webhooks.menu()}

    async def webhook_change(
        self,
        action: Literal["save", "rotate", "finish", "disable"],
        body: WebhookBody | None = None,
    ) -> dict[str, Any]:
        """Save, rotate, finish rotating or disable the webhook, audited as from this key."""
        seal = await self._webhook_door()
        tenant, person, now = self.key.tenant_id, self.key.acting_person_id, datetime.now(UTC)
        secret: str | None = None
        try:
            if action == "save":
                assert body is not None
                secret = await webhooks.save(
                    self.session,
                    seal,
                    tenant_id=tenant,
                    person_id=person,
                    url=body.url,
                    events=list(body.events),
                    facts_profile=body.facts_profile,
                    environment=self.environment,
                    now=now,
                )
                await self._hook_audit(
                    "integration.webhook_saved",
                    {"events": list(body.events), "new_secret": secret is not None},
                )
            elif action == "rotate":
                secret = await webhooks.rotate(
                    self.session,
                    seal,
                    tenant_id=tenant,
                    person_id=person,
                    environment=self.environment,
                    now=now,
                )
                await self._hook_audit("integration.webhook_secret_rotation_started")
            elif action == "finish":
                await webhooks.finish_rotation(
                    self.session,
                    tenant_id=tenant,
                    person_id=person,
                    environment=self.environment,
                    now=now,
                )
                await self._hook_audit("integration.webhook_secret_rotation_finished")
            else:
                await webhooks.disable(self.session, tenant_id=tenant, person_id=person, now=now)
                await self._hook_audit("integration.webhook_disabled")
                return {"webhook": None}
        except IntegrationError as error:
            raise ApiError(error.status, error.code, _hook_words(error.code)) from None
        current = await webhooks.active(self.session, tenant)
        view = await webhooks.view(self.session, current)
        return {"webhook": view, "secret": secret} if action != "finish" else {"webhook": view}

    async def webhook_test(self, client: Any) -> dict[str, Any]:
        seal = await self._webhook_door()
        try:
            result: dict[str, Any] = await webhooks.test(
                self.session,
                seal,
                tenant_id=self.key.tenant_id,
                environment=self.environment,
                now=datetime.now(UTC),
                client=client,
            )
        except IntegrationError as error:
            raise ApiError(error.status, error.code, _hook_words(error.code)) from None
        return result

    async def webhook_deliveries(self, retry: UUID | None = None) -> dict[str, Any]:
        await self._webhook_door()
        tenant = self.key.tenant_id
        if retry is not None:
            try:
                await webhooks.retry(
                    self.session,
                    tenant_id=tenant,
                    event_id=retry,
                    person_id=self.key.acting_person_id,
                    now=datetime.now(UTC),
                )
            except IntegrationError as error:
                raise ApiError(error.status, error.code, _hook_words(error.code)) from None
        return {"deliveries": await webhooks.deliveries(self.session, tenant)}

    async def lead_import_upload(self, body: UploadBody) -> dict[str, Any]:
        """A one-time address to send a CSV of leads to (import_uploads.py)."""
        door = await self.import_door()
        seal = sealed.load_key()
        if seal is None:
            raise ApiError(503, "not_ready", "Uploads aren't set up on this server yet.")
        now = datetime.now(UTC)
        token = import_uploads.make(seal.key, door, body.model_dump(exclude_none=True), now)
        return {
            "upload_url": f"{self.base or ''}/v1/api/leads/imports/upload/{token}",
            "method": "PUT",
            "content_type": "text/csv",
            "expires_at": (now + import_uploads.LIFETIME).isoformat(),
            "max_bytes": import_uploads.MAX_BYTES,
            "max_rows": lead_imports.MAX_ROWS,
            "columns": sorted(set(import_uploads.COLUMNS.values())),
            "then": "The PUT answers the import's id; read it with get_lead_import.",
        }

    async def import_door(self) -> lead_imports.Door:
        """Who an import is from: this key or app connection, acting as its person, with the
        Lead Desk role that person holds now."""
        self.require("leads:write")
        self._desk()  # leads are kept in organisations, not Personal
        name = await self.app_name()
        return lead_imports.Door(
            via="connection" if name is not None else "key",
            door_id=self.key.key_id,
            tenant_id=self.key.tenant_id,
            acting_person_id=self.key.acting_person_id,
            role=self.caller.desk_role,
            label=name or f"API key {self.key.prefix}",
        )

    async def add_lead(self, body: NewLeadBody) -> tuple[dict[str, Any], int]:
        self.require("leads:write")
        record = {
            name: value
            for name, value in body.model_dump(exclude={"external_id", "other", "pipeline"}).items()
            if value
        }
        record.update(lead_imports.other_fields(body.other))
        goes = await self.one_list(body.pipeline) if body.pipeline is not None else None
        try:
            app = await self.app_name()
            desk = self._desk()
            ref = None
            if body.external_id:
                _, config = await desk.settings()
                person = extract(record, None, default_country=config["default_country"])
                own_id = f"api:{body.external_id}"
                await ids_in_turn(desk, own_id)
                ref = await caller_ref(desk, "webhook", own_id, person)
            found, outcome = await desk.ingest(
                record,
                source="webhook",
                # An app's lead says where it came from: "Pulse", not its client id.
                source_label=app or f"API key {self.key.prefix}",
                source_ref=ref,
                pipeline=goes,
            )
        except CaptureError as error:
            raise ApiError(422, "lead_size", str(error)) from None
        except DeskError as error:
            raise ApiError(error.status, "lead_desk", str(error)) from None
        if found is None:
            raise ApiError(422, "lead_empty", "Send at least a name, phone or email.")
        return {"id": str(found.id), "outcome": outcome}, 201 if outcome == "created" else 200


_HOOK_WORDS = {
    "url": "Use an https address on the public internet.",
    "events": "Choose events from the menu GET /webhook gives.",
    "facts_profile": "Choose a facts profile from the menu GET /webhook gives.",
}


def _hook_words(code: str) -> str:
    return _HOOK_WORDS.get(code, f"Sales XRay couldn't do that with the webhook ({code}).")


async def caller_for(
    session: AsyncSession, key: keys.KeyContext, *, personal: bool, settings: Any
) -> Caller:
    """How far this key or token reaches, from the role its person holds right now.

    A key or connection keeps no role of its own (22 Dec 2026). An organisation's API key, or
    the organisation's own app, works for the whole organisation while the person who made or
    connected it is an owner or admin. With any other role it acts as that person, as a
    platform app does (``personal``), and a new role counts from the next request. Without an
    active membership it stops.
    """
    if personal and key.tenant_id == settings.public_learner_tenant_id:
        return Caller(key=key, reach="person", role=None, personal_workspace=True)
    role = await session.scalar(
        select(Membership.role).where(
            Membership.tenant_id == key.tenant_id,
            Membership.person_id == key.acting_person_id,
            Membership.status == "active",
            Membership.ended_at.is_(None),
        )
    )
    if role is None or (personal and key.tenant_id == settings.operations_tenant_id):
        if personal:
            words = "This person no longer has access to that workspace."
        elif key.prefix.startswith("app "):
            words = (
                "The person who connected this app is no longer in this workspace. "
                "Ask an owner or admin to connect it again."
            )
        else:
            words = (
                "The person who made this API key is no longer in this workspace. "
                "Ask an owner or admin for a new key."
            )
        raise ApiError(403, "access_ended", words)
    if not personal and can(role, "org.manage"):
        return Caller(key=key, reach="organisation", role=role)
    return Caller(key=key, reach="person", role=role if role in ORG_ROLES else "member")


def make_opener(ctx: RouteContext) -> Any:
    """``open(request)``: check the bearer key or token and yield a ``Reader``."""
    settings = ctx.settings
    limiter = InMemoryTokenBucketLimiter()

    @asynccontextmanager
    async def open_reader(request: Request) -> AsyncIterator[Reader]:
        if not settings.is_sales_xray_host(request.url.hostname):
            raise ApiError(404, "not_here", "The Sales XRay API is not served here.")
        header = request.headers.get("authorization", "")
        scheme, _, presented = header.partition(" ")
        if scheme.lower() != "bearer" or not presented:
            raise ApiError(
                401, "key_missing", "Send your API key as: Authorization: Bearer sxk_..."
            )
        now = datetime.now(UTC)
        async with ctx.sessions() as session, session.begin():
            presented = presented.strip()
            found = await session.run_sync(
                lambda sync: _authenticate(sync.connection(), presented, settings.environment, now)
            )
            if found is None:
                raise ApiError(401, "key_invalid", "This API key is wrong, expired or revoked.")
            key, personal = found
            caller = await caller_for(session, key, personal=personal, settings=settings)
            if (
                not caller.personal_workspace
                and await session.scalar(
                    select(Organisation.tenant_id).where(Organisation.tenant_id == key.tenant_id)
                )
                is None
            ):
                raise ApiError(403, "organisation_missing", "This organisation is not active.")
            # The plan's limits: per key or connection, and per workspace (a person's own
            # in Personal, which many people share).
            platform = await tiers.read_platform(session)
            tier = await tiers.workspace_tier(
                session,
                platform,
                billing_enabled=settings.billing_enabled,
                tenant_id=key.tenant_id,
                person_id=key.acting_person_id,
                personal=caller.personal_workspace,
                now=now,
            )
            workspace = (
                f"{key.tenant_id}:{key.acting_person_id}"
                if caller.personal_workspace
                else str(key.tenant_id)
            )
            for bucket, rule in (
                (str(key.key_id), tiers.per_key_rule(tier)),
                (workspace, tiers.per_workspace_rule(tier)),
            ):
                allowed, retry, _ = await limiter.consume(bucket, rule)
                if not allowed:
                    raise ApiError(
                        429, "rate_limited", "Too many requests.", retry_after=max(1, retry)
                    )
            # Links go to the app of the family the caller reached (salesxray.in or the old one).
            yield Reader(
                session,
                caller,
                settings.sales_xray_origin_for(request.url.hostname),
                settings.environment,
                tier=tier,
                platform=platform,
                resource=settings.sales_xray_host_origin(request.url.hostname),
                settings=settings,
            )

    return open_reader


async def once_more[T](change: Callable[[], Awaitable[T]]) -> T:
    """A change to many leads, in a transaction of its own. When PostgreSQL ends it because
    another change needs the same rows (40P01), nothing of it was kept: it is made again,
    once, and its request_id keeps it one change."""
    try:
        return await change()
    except DBAPIError as error:
        if getattr(error.orig, "sqlstate", None) != "40P01":
            raise
    return await change()


async def _any_lead(_: Any, __: UUID) -> bool:
    return True  # checked above, inside the caller's own reader


def install_integrations_api(application: FastAPI, ctx: RouteContext) -> None:
    router = APIRouter(prefix="/v1/api", tags=["sales-xray-api"])
    open_reader = make_opener(ctx)

    @application.exception_handler(ApiError)
    async def api_error(_: Request, error: ApiError) -> JSONResponse:
        return _error(error)

    def done(body: dict[str, Any], status: int = 200) -> JSONResponse:
        return JSONResponse(body, status_code=status, headers=PRIVATE)

    @router.get("/me")
    async def me(request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            return done(await reader.me())

    @router.get("/calls")
    async def calls(request: Request, before: UUID | None = None) -> JSONResponse:
        async with open_reader(request) as reader:
            return done(await reader.calls(before))

    @router.get("/calls/{call_id}")
    async def call(call_id: UUID, request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            return done(await reader.call(call_id))

    @router.get("/calls/{call_id}/facts")
    async def call_facts_read(call_id: UUID, request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            return done(await reader.facts(call_id))

    @router.get("/leads")
    async def leads(
        request: Request,
        stage: str | None = Query(default=None, max_length=40),
        offset: int = 0,
        limit: int = 50,
        pipeline: str | None = Query(default=None, max_length=80),
    ) -> JSONResponse:
        """A page of leads: ``limit`` 1-50 (default 50), ``offset`` for the next; ``stage``
        is one of the answer's ``stages`` keys, or open; ``pipeline`` is one of GET /lists's
        keys (none: Sales)."""
        async with open_reader(request) as reader:
            return done(await reader.leads(stage, offset, limit, pipeline=pipeline))

    # Many leads at once (integrations/lead_imports.py). Before /leads/{lead_id}, which
    # would take "imports" for an id.
    def refused(refusal: lead_imports.ImportRefused) -> ApiError:
        return ApiError(refusal.status, refusal.code, refusal.message)

    @router.get("/webhook")
    async def webhook(request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            return done(await reader.webhook())

    @router.put("/webhook")
    async def save_webhook(body: WebhookBody, request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            return done(await reader.webhook_change("save", body))

    @router.post("/webhook/rotate")
    async def rotate_webhook(request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            return done(await reader.webhook_change("rotate"))

    @router.post("/webhook/rotate/finish")
    async def finish_webhook_rotation(request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            return done(await reader.webhook_change("finish"))

    @router.post("/webhook/disable")
    async def disable_webhook(request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            return done(await reader.webhook_change("disable"))

    @router.post("/webhook/test")
    async def test_webhook(request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            client = getattr(application.state, "integrations_http_client", None)
            return done(await reader.webhook_test(client))

    @router.get("/webhook/deliveries")
    async def webhook_deliveries(request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            return done(await reader.webhook_deliveries())

    @router.post("/webhook/deliveries/{event_id}/retry")
    async def retry_webhook_delivery(event_id: UUID, request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            return done(await reader.webhook_deliveries(retry=event_id))

    @router.post("/leads/imports/uploads")
    async def lead_import_upload(body: UploadBody, request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            return done(await reader.lead_import_upload(body), 201)

    @router.put("/leads/imports/upload/{token}")
    async def lead_import_upload_file(token: str, request: Request) -> JSONResponse:
        """The CSV, sent to its one-time address: the token is the permission, read again in
        full (the key or app still in force, its person still able to add leads)."""
        seal = sealed.load_key()
        if seal is None:
            raise ApiError(503, "not_ready", "Uploads aren't set up on this server yet.")
        now = datetime.now(UTC)
        raw = await request.body()
        try:
            upload = import_uploads.read(seal.key, token, now)
            body = lead_imports.ImportBody(leads=import_uploads.rows(raw), **upload.choices)
            door = upload.door
            async with ctx.sessions() as session, session.begin():
                if not await lead_imports.door_open(session, door.via, door.door_id, now):
                    raise ApiError(
                        403,
                        "key_revoked",
                        "The key or app that asked for this address was revoked.",
                    )
                role = await lead_imports.person_role(
                    session, door.tenant_id, door.acting_person_id, door.role
                )
                if role is None:
                    raise ApiError(
                        403,
                        "person_removed",
                        "The person who asked for this address can no longer add leads.",
                    )
                answer, status = await lead_imports.create(
                    session,
                    replace(door, role=role),
                    body,
                    idempotency_key=f"upload-{upload.nonce}",
                )
        except lead_imports.ImportRefused as refusal:
            raise refused(refusal) from None
        return done(answer, status)

    @router.post("/leads/imports")
    async def import_leads(body: lead_imports.ImportBody, request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            door = await reader.import_door()
            try:
                answer, status = await lead_imports.create(
                    reader.session,
                    door,
                    body,
                    idempotency_key=request.headers.get("idempotency-key"),
                )
            except lead_imports.ImportRefused as refusal:
                raise refused(refusal) from None
            return done(answer, status)

    @router.get("/leads/imports")
    async def lead_import_list(request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            door = await reader.import_door()
            return done(
                await lead_imports.recent(reader.session, door, every_door=reader.caller.sees_team)
            )

    async def one_import(reader: Reader, import_id: UUID) -> Any:
        door = await reader.import_door()
        job = await lead_imports.find(
            reader.session, door, import_id, every_door=reader.caller.sees_team
        )
        if job is None:
            raise ApiError(404, "import_missing", "No such import here.")
        return job

    @router.get("/leads/imports/{import_id}")
    async def lead_import(import_id: UUID, request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            job = await one_import(reader, import_id)
            return done(await lead_imports.view(reader.session, job))

    @router.get("/leads/imports/{import_id}/rows")
    async def lead_import_rows(
        import_id: UUID,
        request: Request,
        outcome: str | None = Query(default=None, max_length=16),
        after: int = Query(default=-1, ge=-1, le=lead_imports.MAX_ROWS),
        limit: int = Query(default=lead_imports.ROWS_PAGE, ge=1, le=lead_imports.ROWS_PAGE),
    ) -> JSONResponse:
        """Each row's outcome, ``limit`` at a time; ``after`` is the last row seen."""
        async with open_reader(request) as reader:
            job = await one_import(reader, import_id)
            try:
                return done(
                    await lead_imports.rows(
                        reader.session, job, outcome=outcome, after=after, limit=limit
                    )
                )
            except lead_imports.ImportRefused as refusal:
                raise refused(refusal) from None

    @router.get("/leads/{lead_id}")
    async def lead(lead_id: UUID, request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            return done(await reader.lead(lead_id))

    @router.get("/duplicates")
    async def duplicates(request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            return done(await reader.duplicates())

    @router.get("/duplicates/{pair_id}")
    async def duplicate(pair_id: UUID, request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            return done(await reader.duplicate(pair_id))

    @router.post("/leads")
    async def add_lead(body: NewLeadBody, request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            answer, status = await reader.add_lead(body)
            return done(answer, status)

    # AI writes (docs/product/ai-writes.md): notes and tasks, what was changed, and undo.
    @router.post("/leads/{lead_id}/notes")
    async def add_note(lead_id: UUID, body: NoteBody, request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            answer, status = await reader.add_note(lead_id, body)
            return done(answer, status)

    @router.post("/leads/{lead_id}/tasks")
    async def add_task(lead_id: UUID, body: TaskBody, request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            answer, status = await reader.add_task(lead_id, body)
            return done(answer, status)

    @router.patch("/leads/{lead_id}")
    async def update_lead(lead_id: UUID, body: LeadUpdateBody, request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            answer, status = await reader.update_lead(lead_id, body)
            return done(answer, 200 if status == 201 else status)

    @router.get("/tasks")
    async def tasks(
        request: Request, view: str = "today", person: UUID | None = None
    ) -> JSONResponse:
        async with open_reader(request) as reader:
            return done(await reader.tasks(view, person))

    @router.post("/tasks/{task_id}/done")
    async def task_done(task_id: UUID, body: TaskDoneBody, request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            answer, status = await reader.task_done(task_id, body)
            return done(answer, 200 if status == 201 else status)

    @router.post("/tasks/{task_id}/snooze")
    async def task_snooze(task_id: UUID, body: TaskSnoozeBody, request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            answer, status = await reader.task_snooze(task_id, body)
            return done(answer, 200 if status == 201 else status)

    @router.post("/leads/{lead_id}/stage")
    async def move_stage(lead_id: UUID, body: StageBody, request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            answer, status = await reader.move_stage(lead_id, body)
            return done(answer, 200 if status == 201 else status)

    @router.post("/leads/{lead_id}/worth")
    async def lead_worth(lead_id: UUID, body: WorthBody, request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            answer, status = await reader.lead_worth(lead_id, body)
            return done(answer, 200 if status == 201 else status)

    @router.post("/leads/{lead_id}/refund")
    async def refund_lead(lead_id: UUID, body: RefundBody, request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            answer, status = await reader.refund(lead_id, body)
            return done(answer, 200 if status == 201 else status)

    @router.post("/leads/{lead_id}/assign")
    async def assign_lead(lead_id: UUID, body: AssignBody, request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            answer, status = await reader.assign_lead(lead_id, body)
            return done(answer, 200 if status == 201 else status)

    @router.post("/leads/bulk")
    async def bulk_leads(body: BulkBody, request: Request) -> JSONResponse:
        async def change() -> dict[str, Any]:
            async with open_reader(request) as reader:
                answer: dict[str, Any]
                answer, _ = await reader.bulk(body)
                return answer

        return done(await once_more(change))

    @router.post("/changes/undo-request")
    async def undo_request(body: UndoRequestBody, request: Request) -> JSONResponse:
        async def change() -> dict[str, Any]:
            async with open_reader(request) as reader:
                answer: dict[str, Any] = await reader.undo_request(body)
                return answer

        return done(await once_more(change))

    # Recordings an app sends for its person (integrations/app_uploads.py).
    upload_root = app_uploads.inbox_root(ctx.settings.sales_xray_storage_root)
    upload_base = (
        str(ctx.settings.sales_xray_app_url).rstrip("/")
        if ctx.settings.sales_xray_app_url
        else None
    )

    def pulse_on() -> None:
        """App call uploads are off with the rest of Pulse until it is set up here."""
        if not ctx.settings.pulse_configured:
            raise ApiError(404, "pulse_off", app_uploads.PULSE_OFF)

    @router.post("/calls")
    async def upload_call(request: Request) -> JSONResponse:
        pulse_on()
        async with open_reader(request) as reader:
            reader.require("calls:write")
            app = await reader.app_name()
            if app is None or reader.caller.reach != "person":
                raise ApiError(
                    403,
                    "person_only",
                    "Recordings come from an app a person connected, for that person.",
                )
            lead_header = request.headers.get("x-lead-id")
            if lead_header:
                try:
                    await reader._desk().detail(UUID(lead_header))
                except ValueError:
                    raise ApiError(422, "lead_id", "X-Lead-Id must be a lead id.") from None
                except DeskError:
                    raise ApiError(
                        404, "lead_missing", "This person can't see that lead."
                    ) from None
            key = reader.key
        try:
            answer, status = await app_uploads.receive(
                request,
                ctx.sessions,
                root=upload_root,
                tenant_id=key.tenant_id,
                person_id=key.acting_person_id,
                grant_id=key.key_id,
                app_label=app,
                lead_ok=_any_lead,
                base=upload_base,
            )
        except app_uploads.UploadRefused as refusal:
            raise ApiError(refusal.status, refusal.code, refusal.message) from None
        return done(answer, status)

    @router.get("/calls/uploads/{upload_id}")
    async def upload_state(upload_id: UUID, request: Request) -> JSONResponse:
        pulse_on()
        async with open_reader(request) as reader:
            reader.require("calls:write")
            found = await app_uploads.status(
                reader.session,
                upload_id,
                tenant_id=reader.key.tenant_id,
                person_id=reader.key.acting_person_id,
                grant_id=reader.key.key_id,
            )
            if found is None:
                raise ApiError(404, "upload_missing", "No such recording from this connection.")
            return done(app_uploads.upload_view(found, upload_base))

    @router.get("/team")
    async def team(request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            return done(await reader.team())

    @router.get("/analysis-time")
    async def analysis_left(request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            return done(await reader.analysis_time())

    @router.get("/analysis-time/team")
    async def analysis_team(request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            return done(await reader.analysis_time(team=True))

    @router.get("/changes")
    async def changes(request: Request, lead_id: UUID | None = None) -> JSONResponse:
        async with open_reader(request) as reader:
            return done(await reader.changes(lead_id))

    @router.post("/changes/{change_id}/undo")
    async def undo_change(
        change_id: UUID, request: Request, body: UndoBody | None = None
    ) -> JSONResponse:
        async with open_reader(request) as reader:
            return done(await reader.undo_change(change_id, body or UndoBody()))

    application.include_router(router)
    # The admin primitives on the same address (owner, 17 Nov 2026; integrations/admin_api.py).
    from ac_platform.integrations.admin_api import install_admin_api

    install_admin_api(application, ctx)
    # The company's lists, moving people between them, and signs from them (lists_api.py).
    from ac_platform.integrations.lists_api import install_lists_api

    install_lists_api(application, ctx)
    # The outreach log for outside senders (v1.95, owner 22 Nov 2026; outreach_api.py).
    from ac_platform.integrations.outreach_api import install_outreach_api

    install_outreach_api(application, ctx)
    # The importer files waiting chunks in the background (servers only).
    lead_imports.attach(
        application,
        ctx.sessions,
        ctx.settings.environment,
        app_url=str(ctx.settings.sales_xray_app_url or "").rstrip("/"),
    )
