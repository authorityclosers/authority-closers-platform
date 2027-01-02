"""Owner-contract API for the authenticated session's selected organisation."""

import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime
from typing import Annotated, Literal, cast
from uuid import UUID

from fastapi import APIRouter, Depends, FastAPI, Header, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import Select, func, select

from ac_platform.application.settings import Settings
from ac_platform.http.auth import AuthenticatedTransaction, RequireActor, require_safe_origin
from ac_platform.http.organisation_settings import install_organisation_settings_routes
from ac_platform.identity.company import domain_allowed
from ac_platform.identity.models import CompanyLogin, Person
from ac_platform.identity.person_emails import verified_emails
from ac_platform.identity.person_photos import photo_urls
from ac_platform.identity.services import TenantScopeDeniedError, normalize_email
from ac_platform.kernel.errors import AuthorizationDenied, DomainError, ResourceNotFound
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.organisations.activity import organisation_activity
from ac_platform.organisations.invitations import expired_pending_invites, invitation_policies
from ac_platform.organisations.leaving import leaving_facts, people_who_left
from ac_platform.organisations.owners import owner_rows, usable_owners
from ac_platform.organisations.person_activity import person_activity
from ac_platform.organisations.seats import seat_exempt
from ac_platform.organisations.service import OrganisationService
from ac_platform.organisations.usage import member_rows, organisation_pool, organisation_seats
from ac_platform.tenancy.models import (
    Membership,
    Organisation,
    OrganisationDomainSetting,
    OrganisationInvite,
    Tenant,
)
from ac_platform.tenancy.roles import ORG_ROLES, AssignableRoleName, OrgRoleName, can


class LoginCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["create", "reset", "block"]
    person_id: UUID | None = None
    display_name: str | None = Field(default=None, max_length=120)
    login: str | None = Field(default=None, max_length=80)


class CompanyLoginInfo(BaseModel):
    person_id: UUID
    login: str
    state: Literal["active", "start", "blocked"]


class IssuedCompanyLogin(CompanyLoginInfo):
    start_password: str | None


def login_info(row: CompanyLogin) -> CompanyLoginInfo:
    return CompanyLoginInfo(
        person_id=row.person_id,
        login=row.login,
        state="blocked" if row.blocked_at else "start" if row.start_expires_at else "active",
    )


class OrganisationResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    tenant_id: UUID
    name: str
    role: OrgRoleName
    verified_domains: list[str]
    auto_join: bool
    member_count: int


class OrganisationSandboxResponse(BaseModel):
    """What the selected organisation holds when it is the fictional AC Sandbox."""

    model_config = ConfigDict(extra="forbid", strict=True)

    sandbox: bool
    businesses: int
    representatives: int
    calls: int
    reports: int
    outcomes: int
    history_summaries: int
    approved_at: datetime | None


# The synthetic loader's usage policy; its calls are the sandbox's calls.
SANDBOX_USAGE_POLICY = "synthetic-dev-authored/1"


class OrganisationProfileResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    tenant_id: UUID
    handle: str
    name: str
    your_role: OrgRoleName


class ChangeHandleRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    handle: str


class CreateOrganisationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)
    name: str = Field(min_length=2, max_length=80)


class PendingInviteResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    invite_id: UUID
    tenant_id: UUID
    organisation_name: str
    role: AssignableRoleName
    invited_at: datetime
    expires_at: datetime | None


class PendingInvitesResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    invites: list[PendingInviteResponse]


class InviteMembershipResponse(BaseModel):
    """Whether the signed-in person is already an active member of the organisation an
    invitation was for (a used, withdrawn or expired link they clicked late). Only a
    member is told the organisation; anyone else gets ``member: false`` and nothing."""

    model_config = ConfigDict(extra="forbid", strict=True)
    member: bool
    tenant_id: UUID | None = None
    organisation_name: str | None = None


class AcceptedInviteResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    invite_id: UUID
    tenant_id: UUID
    person_id: UUID
    role: OrgRoleName
    status: Literal["accepted"]


class MemberResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    person_id: UUID | None
    invite_id: UUID | None
    name: str | None
    email: str | None
    role: OrgRoleName
    status: Literal["active", "invited"]
    joined_at: datetime | None
    last_active_at: datetime | None
    minutes_used_30d: float
    calls_30d: int


class MembersResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    members: list[MemberResponse]


class OrganisationUsageResponse(MembersResponse):
    available_seconds: int
    balance_seconds: int
    used_seconds: int


class OrganisationBillingResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    paid_seats: int
    complimentary_seats: int
    # A self-created company's trial seats (organisations/usage.py TRIAL_SEATS), in the total.
    trial_seats: int = 0
    total_seats: int
    active_members: int
    pending_invites: int
    seats_available: int


class OrganisationSeatsResponse(OrganisationBillingResponse):
    """Seats for the Team tab and whether you may buy more. A complimentary grant's end date
    stays in Admin (Sales XRay shows no "valid until" times)."""

    can_buy: bool
    # The sealed owner-organisation exemption covers this organisation: invites need no seat,
    # so the counts above set no limit.
    exempt: bool


class MemberActivityResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    person_id: UUID
    calls: int
    minutes: float
    reports_ready: int
    last_call_at: datetime | None


class ActivityCallResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    id: UUID
    owner_person_id: UUID
    owner_name: str
    label: str | None
    created_at: datetime
    duration_seconds: int
    state: str
    has_report: bool


class ActivityCountsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    calls: int
    recorded_minutes: float
    reports_ready: int


class DailyActivityResponse(ActivityCountsResponse):
    date: date


class RepActivityResponse(ActivityCountsResponse):
    person_id: UUID
    name: str


class ActivityResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    members: list[MemberActivityResponse]
    calls: list[ActivityCallResponse]
    per_day: list[DailyActivityResponse]
    per_rep: list[RepActivityResponse]


class WeekActivityResponse(ActivityCountsResponse):
    start: datetime


class PersonActivityResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    person_id: UUID
    weeks: list[WeekActivityResponse]
    totals: ActivityCountsResponse
    calls: list[ActivityCallResponse]


class ExpiredInviteResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    invite_id: UUID
    email: str
    role: AssignableRoleName
    invited_at: datetime
    expired_at: datetime


class ExpiredInvitesResponse(BaseModel):
    """Invites whose link ran out unanswered (team audit B5b): shown as Expired, with
    Resend, to the people who manage members. They hold no seat."""

    model_config = ConfigDict(extra="forbid", strict=True)
    invites: list[ExpiredInviteResponse]


class AddMemberRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    email: str
    role: AssignableRoleName


class ChangeRoleRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    role: AssignableRoleName


class TransferOwnerRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    # A JSON body carries the identifier as a string.
    person_id: UUID = Field(strict=False)
    # The organisation's name, typed by the owner (owner, 25 Oct 2026: never one click).
    confirm_name: str = Field(min_length=1, max_length=200)


class OwnerTransferResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    owner: MemberResponse
    former_owner: MemberResponse


class OwnerResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    person_id: UUID
    name: str | None
    you: bool
    since: datetime
    # Their account is closing, so they no longer count; only owners are told.
    closing: bool


class OwnersResponse(BaseModel):
    """Who the owners are, for every member (no addresses), and what you may do about it."""

    model_config = ConfigDict(extra="forbid", strict=True)
    owners: list[OwnerResponse]
    can_add: bool
    can_step_down: bool
    # Why you cannot step down.
    why_not: Literal["not_owner", "only_owner"] | None


class StepDownRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    confirm_name: str = Field(min_length=1, max_length=200)


class OwnerAddedResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    person_id: UUID
    name: str | None
    owner_count: int


class SteppedDownResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    person_id: UUID
    role: Literal["admin"]
    owner_count: int


class LeavingResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    person_id: UUID
    name: str | None
    open_leads: int
    expect_call_this_week: int
    api_keys: int
    connected_apps: int


class PersonWhoLeftResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    person_id: UUID
    name: str | None
    email: str | None
    role: OrgRoleName
    left_at: datetime | None
    leads: int
    calls: int


class PeopleWhoLeftResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    people: list[PersonWhoLeftResponse]


def install_organisation_http(
    application: FastAPI, *, settings: Settings, require_actor: RequireActor
) -> None:
    router = APIRouter(prefix="/v1/organisation", tags=["organisation"])

    def no_organisation(request: Request) -> ResourceNotFound:
        suffix = (
            ""
            if request.url.path in {"/v1/organisation/profile", "/v1/organisation/handle"}
            else "."
        )
        return ResourceNotFound("No organisation selected" + suffix)

    async def organisation_actor(request: Request) -> AsyncIterator[AuthenticatedTransaction]:
        try:
            resolver = require_actor.read_only if request.method == "GET" else require_actor  # type: ignore[attr-defined]
            async with asynccontextmanager(resolver)(request) as auth:
                yield auth
        except TenantScopeDeniedError as error:
            raise no_organisation(request) from error

    actor_dependency = Depends(organisation_actor, scope="function")

    async def selected(
        request: Request, response: Response, auth: AuthenticatedTransaction = actor_dependency
    ) -> AuthenticatedTransaction:
        tenant_id = auth.resolved.actor.tenant_id
        # Canonical authentication holds the active tenant and membership fences.
        if (
            tenant_id in {None, settings.public_learner_tenant_id, settings.operations_tenant_id}
            or auth.resolved.membership_role not in ORG_ROLES
            or await auth.database.get(Organisation, tenant_id) is None
        ):
            raise no_organisation(request)
        response.headers["cache-control"] = "private, no-store"
        response.headers["vary"] = "Cookie"
        return auth

    selected_dependency = Depends(selected, scope="function")

    def command_id(value: Annotated[str, Header(alias="Idempotency-Key")]) -> UUID:
        try:
            parsed = UUID(value.strip())
        except ValueError as error:
            raise DomainError("Idempotency-Key must be a canonical UUIDv4.") from error
        if parsed.version != 4 or str(parsed) != value.strip().lower():
            raise DomainError("Idempotency-Key must be a canonical UUIDv4.")
        return parsed

    command_dependency = Depends(command_id)
    person_dependency = Depends(require_actor, scope="function")
    person_read_dependency = Depends(require_actor.read_only, scope="function")  # type: ignore[attr-defined]

    @router.get("/invites", response_model=PendingInvitesResponse)
    async def pending_invites(
        response: Response, auth: AuthenticatedTransaction = person_read_dependency
    ) -> PendingInvitesResponse:
        person = await auth.database.get(Person, auth.resolved.actor.person_id)
        assert person is not None and person.email is not None
        # Their main address and every linked one, as when an invitation is accepted.
        emails = {
            normalize_email(person.email).lower(),
            *await verified_emails(auth.database, person),
        }
        scope = auth.resolved.company
        if scope:
            emails = {address for address in emails if address == scope.email}
        rows = list(
            await auth.database.execute(
                select(OrganisationInvite, Tenant)
                .join(Tenant, Tenant.id == OrganisationInvite.tenant_id)
                .join(Organisation, Organisation.tenant_id == Tenant.id)
                .where(
                    func.lower(OrganisationInvite.email_normalized).in_(emails),
                    OrganisationInvite.status == "pending",
                    Tenant.status == "active",
                    Tenant.id.not_in(
                        [
                            value
                            for value in (
                                settings.operations_tenant_id,
                                settings.public_learner_tenant_id,
                            )
                            if value is not None
                        ]
                    ),
                )
                .order_by(OrganisationInvite.created_at, OrganisationInvite.id)
            )
        )
        policies = await invitation_policies(auth.database, [invite for invite, _ in rows])
        response.headers["cache-control"] = "private, no-store"
        response.headers["vary"] = "Cookie"
        return PendingInvitesResponse(
            invites=[
                PendingInviteResponse(
                    invite_id=invite.id,
                    tenant_id=invite.tenant_id,
                    organisation_name=tenant.name,
                    role=cast(AssignableRoleName, invite.role),
                    invited_at=invite.created_at,
                    expires_at=policies[invite.id].expires_at,
                )
                for invite, tenant in rows
                if not policies[invite.id].expired(datetime.now(UTC))
                and (
                    not scope
                    or await domain_allowed(
                        auth.database,
                        invite.tenant_id,
                        invite.email_normalized,
                        scope.platform,
                        settings,
                    )
                )
            ]
        )

    @router.get("/invites/{invite_id}/membership", response_model=InviteMembershipResponse)
    async def invite_membership(
        invite_id: UUID,
        response: Response,
        auth: AuthenticatedTransaction = person_read_dependency,
    ) -> InviteMembershipResponse:
        """Bipin's late click (9 Dec 2026): an invitation that is no longer open, for a
        person who is already in that organisation, reads "You're already in …"."""
        response.headers["cache-control"] = "private, no-store"
        response.headers["vary"] = "Cookie"
        row = (
            await auth.database.execute(
                select(Tenant.id, Tenant.name)
                .select_from(OrganisationInvite)
                .join(Tenant, Tenant.id == OrganisationInvite.tenant_id)
                .join(
                    Membership,
                    (Membership.tenant_id == Tenant.id)
                    & (Membership.person_id == auth.resolved.actor.person_id),
                )
                .where(
                    OrganisationInvite.id == invite_id,
                    Tenant.status == "active",
                    Membership.status == "active",
                    Membership.ended_at.is_(None),
                    Membership.role != "processing",
                )
                .limit(1)
            )
        ).first()
        if row is None:
            return InviteMembershipResponse(member=False)
        return InviteMembershipResponse(member=True, tenant_id=row[0], organisation_name=row[1])

    @router.post("/invites/{invite_id}/accept", response_model=AcceptedInviteResponse)
    async def accept_invite(
        invite_id: UUID,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = person_dependency,
        key: UUID = command_dependency,
    ) -> AcceptedInviteResponse:
        require_safe_origin(request, settings)
        scope = auth.resolved.company
        if scope:
            invite = await auth.database.get(OrganisationInvite, invite_id)
            if (
                not invite
                or not scope.email
                or invite.status != "pending"
                or invite.email_normalized.lower() != scope.email
                or not await domain_allowed(
                    auth.database, invite.tenant_id, scope.email, scope.platform, settings
                )
            ):
                raise ResourceNotFound("Pending invitation not found.")
        result = await service(auth).accept_invite(
            invite_id, key, actor_person_id=auth.resolved.actor.person_id, once=scope is not None
        )
        response.headers["cache-control"] = "private, no-store"
        response.headers["vary"] = "Cookie"
        return AcceptedInviteResponse.model_validate_json(json.dumps(result))

    @router.post("", response_model=OrganisationProfileResponse, status_code=201)
    async def create(
        request: Request,
        response: Response,
        body: CreateOrganisationRequest,
        auth: AuthenticatedTransaction = person_dependency,
        key: UUID = command_dependency,
    ) -> OrganisationProfileResponse:
        require_safe_origin(request, settings)
        actor = auth.resolved.actor
        result = await service(auth).create(
            body.name,
            actor.person_id,
            key,
            "self-serve-organisation:AUT-1694",
            actor_person_id=actor.person_id,
        )
        # Its leads start on the sales team's stages (owner, 25 Oct 2026); a retry keeps them.
        await journeys.start_organisation(
            auth.database, result.tenant_id, actor.person_id, datetime.now(UTC)
        )
        response.headers["cache-control"] = "private, no-store"
        response.headers["vary"] = "Cookie"
        return OrganisationProfileResponse(
            tenant_id=result.tenant_id,
            handle=result.slug,
            name=result.name,
            your_role=cast(OrgRoleName, result.owner_role),
        )

    @router.get("/profile", response_model=OrganisationProfileResponse)
    async def profile(
        auth: AuthenticatedTransaction = selected_dependency,
    ) -> OrganisationProfileResponse:
        tenant = await auth.database.get(Tenant, auth.resolved.actor.tenant_id)
        assert tenant is not None
        return OrganisationProfileResponse(
            tenant_id=tenant.id,
            handle=tenant.slug,
            name=tenant.name,
            your_role=cast(OrgRoleName, auth.resolved.membership_role),
        )

    @router.put("/handle", response_model=OrganisationProfileResponse)
    async def handle(
        body: ChangeHandleRequest,
        auth: AuthenticatedTransaction = selected_dependency,
        key: UUID = command_dependency,
    ) -> OrganisationProfileResponse:
        assert auth.resolved.actor.tenant_id is not None
        result = await service(auth).change_handle(
            auth.resolved.actor.tenant_id,
            body.handle,
            key,
            actor_person_id=auth.resolved.actor.person_id,
        )
        return OrganisationProfileResponse.model_validate_json(json.dumps(result))

    @router.get("", response_model=OrganisationResponse)
    async def organisation(
        auth: AuthenticatedTransaction = selected_dependency,
    ) -> OrganisationResponse:
        tenant_id = auth.resolved.actor.tenant_id
        tenant = await auth.database.get(Tenant, tenant_id)
        assert tenant is not None
        domains = await auth.database.scalar(
            select(OrganisationDomainSetting)
            .where(OrganisationDomainSetting.tenant_id == tenant_id)
            .order_by(OrganisationDomainSetting.version.desc())
            .limit(1)
        )
        count = await auth.database.scalar(
            select(func.count())
            .select_from(Membership)
            .where(
                Membership.tenant_id == tenant_id,
                Membership.role != "processing",
                Membership.status == "active",
                Membership.ended_at.is_(None),
            )
        )
        return OrganisationResponse(
            tenant_id=tenant.id,
            name=tenant.name,
            role=cast(OrgRoleName, auth.resolved.membership_role),
            verified_domains=[] if domains is None else domains.verified_domains,
            auto_join=False if domains is None else domains.auto_join,
            member_count=count or 0,
        )

    @router.get("/sandbox", response_model=OrganisationSandboxResponse)
    async def sandbox(
        auth: AuthenticatedTransaction = selected_dependency,
    ) -> OrganisationSandboxResponse:
        """The fictional AC Sandbox explains itself; any other organisation answers zeros."""

        from ac_platform.conversation_intelligence.acquisition_models import (
            ConversationAcquisitionUsage,
        )
        from ac_platform.conversation_intelligence.models import ConversationReportDraft
        from ac_platform.conversation_intelligence.prospect_call_outcome_models import (
            ConversationCallOutcomeRevision,
        )
        from ac_platform.conversation_intelligence.synthetic_import_models import (
            ConversationSandboxOrganisation,
            ConversationSyntheticRecord,
        )

        tenant_id = auth.resolved.actor.tenant_id
        marker = await auth.database.get(ConversationSandboxOrganisation, tenant_id)
        if marker is None:
            return OrganisationSandboxResponse(
                sandbox=False,
                businesses=0,
                representatives=0,
                calls=0,
                reports=0,
                outcomes=0,
                history_summaries=0,
                approved_at=None,
            )

        async def count(statement: Select[tuple[int]]) -> int:
            return int(await auth.database.scalar(statement) or 0)

        def records(kind: str) -> Select[tuple[int]]:
            return (
                select(func.count())
                .select_from(ConversationSyntheticRecord)
                .where(
                    ConversationSyntheticRecord.tenant_id == tenant_id,
                    ConversationSyntheticRecord.kind == kind,
                )
            )

        return OrganisationSandboxResponse(
            sandbox=True,
            businesses=await count(records("world")),
            representatives=await count(
                select(func.count())
                .select_from(Membership)
                .where(
                    Membership.tenant_id == tenant_id,
                    Membership.role == "member",
                    Membership.status == "active",
                    Membership.ended_at.is_(None),
                )
            ),
            calls=await count(
                select(func.count())
                .select_from(ConversationAcquisitionUsage)
                .where(
                    ConversationAcquisitionUsage.tenant_id == tenant_id,
                    ConversationAcquisitionUsage.policy_revision == SANDBOX_USAGE_POLICY,
                )
            ),
            reports=await count(
                select(func.count())
                .select_from(ConversationReportDraft)
                .where(
                    ConversationReportDraft.tenant_id == tenant_id,
                    ConversationReportDraft.erased_at.is_(None),
                )
            ),
            outcomes=await count(
                select(func.count())
                .select_from(ConversationCallOutcomeRevision)
                .where(
                    ConversationCallOutcomeRevision.tenant_id == tenant_id,
                    ConversationCallOutcomeRevision.revision == 1,
                )
            ),
            history_summaries=await count(records("call_summary")),
            approved_at=marker.created_at,
        )

    @router.get("/members", response_model=MembersResponse)
    async def members(auth: AuthenticatedTransaction = selected_dependency) -> MembersResponse:
        actor = auth.resolved.actor
        assert actor.tenant_id is not None
        # Only roles that see the team read everyone (team.view); a Seller or Finance reads
        # their own row (team audit B13: Finance read the whole team here).
        rows = {
            "members": await member_rows(
                auth.database,
                actor.tenant_id,
                None if can(auth.resolved.membership_role, "team.view") else actor.person_id,
            )
        }
        return MembersResponse.model_validate_json(json.dumps(rows))

    @router.get("/activity", response_model=ActivityResponse)
    async def activity(
        days: Annotated[int, Query(ge=1, le=90)] = 30,
        auth: AuthenticatedTransaction = selected_dependency,
    ) -> ActivityResponse:
        rows = await organisation_activity(
            auth.database,
            auth.resolved.actor,
            days=days,
            every_member=can(auth.resolved.membership_role, "team.view"),
        )
        return ActivityResponse.model_validate_json(json.dumps(rows))

    @router.get("/members/photos")
    async def member_photos(
        auth: AuthenticatedTransaction = selected_dependency,
    ) -> dict[str, dict[str, str]]:
        """Each active member's photo URL (versioned), where one exists (v0.93): the
        Members list and a person's page show photos instead of initials."""
        actor = auth.resolved.actor
        assert actor.tenant_id is not None
        people = (
            await auth.database.scalars(
                select(Membership.person_id).where(
                    Membership.tenant_id == actor.tenant_id,
                    Membership.status == "active",
                    Membership.ended_at.is_(None),
                )
            )
        ).all()
        urls = await photo_urls(auth.database, list(people))
        return {"photos": {str(person): url for person, url in urls.items() if url}}

    @router.get("/members/expired-invites", response_model=ExpiredInvitesResponse)
    async def expired_invites(
        auth: AuthenticatedTransaction = selected_dependency,
    ) -> ExpiredInvitesResponse:
        if not can(auth.resolved.membership_role, "members.manage"):
            raise AuthorizationDenied("Only owners and admins see invites.")
        tenant_id = auth.resolved.actor.tenant_id
        assert tenant_id is not None
        return ExpiredInvitesResponse(
            invites=[
                ExpiredInviteResponse(
                    invite_id=invite.id,
                    email=invite.email_normalized,
                    role=cast(AssignableRoleName, invite.role),
                    invited_at=invite.created_at.replace(tzinfo=invite.created_at.tzinfo or UTC),
                    expired_at=expired_at,
                )
                for invite, expired_at in await expired_pending_invites(
                    auth.database, tenant_id=tenant_id
                )
            ]
        )

    @router.get("/members/{person_id}/activity", response_model=PersonActivityResponse)
    async def member_activity(
        person_id: UUID,
        weeks: Annotated[int, Query(ge=1, le=13)] = 12,
        auth: AuthenticatedTransaction = selected_dependency,
    ) -> PersonActivityResponse:
        """One person's calls, week by week (the people pages)."""
        body = await person_activity(
            auth.database,
            auth.resolved.actor,
            person_id=person_id,
            weeks=weeks,
            every_member=can(auth.resolved.membership_role, "team.view"),
        )
        if body is None:
            raise ResourceNotFound("Person not found.")
        return PersonActivityResponse.model_validate_json(json.dumps(body))

    @router.get("/usage", response_model=OrganisationUsageResponse)
    async def usage(
        auth: AuthenticatedTransaction = selected_dependency,
    ) -> OrganisationUsageResponse:
        actor = auth.resolved.actor
        assert actor.tenant_id is not None
        rows = dict(
            await organisation_pool(auth.database, actor.tenant_id),
            members=await member_rows(
                auth.database,
                actor.tenant_id,
                None if can(auth.resolved.membership_role, "team.view") else actor.person_id,
            ),
        )
        return OrganisationUsageResponse.model_validate_json(json.dumps(rows))

    @router.get("/billing", response_model=OrganisationBillingResponse)
    async def billing(
        auth: AuthenticatedTransaction = selected_dependency,
    ) -> OrganisationBillingResponse:
        if auth.resolved.membership_role != "owner":
            raise AuthorizationDenied("Only an owner can view paid seats.")
        assert auth.resolved.actor.tenant_id is not None
        return OrganisationBillingResponse(
            **await organisation_seats(auth.database, auth.resolved.actor.tenant_id)
        )

    @router.get("/seats", response_model=OrganisationSeatsResponse)
    async def seats(
        auth: AuthenticatedTransaction = selected_dependency,
    ) -> OrganisationSeatsResponse:
        """Who holds the organisation's seats, for the people who invite or pay."""
        role = auth.resolved.membership_role
        if not (can(role, "members.manage") or can(role, "billing.view")):
            raise AuthorizationDenied("Only owners, admins and finance see seats.")
        tenant_id = auth.resolved.actor.tenant_id
        assert tenant_id is not None
        return OrganisationSeatsResponse(
            **await organisation_seats(auth.database, tenant_id),
            can_buy=can(role, "billing.pay"),
            # The same check invites make (OrganisationService._ensure_seat_available).
            exempt=seat_exempt(
                tenant_id,
                policy=getattr(application.state, "internal_tester_policy", None),
                environment=settings.environment,
            ),
        )

    def service(auth: AuthenticatedTransaction) -> OrganisationService:
        if settings.operations_tenant_id is None or settings.public_learner_tenant_id is None:
            raise DomainError("Organisation tenant boundaries are not configured.")
        return OrganisationService(
            auth.database,
            operations_tenant_id=settings.operations_tenant_id,
            public_learner_tenant_id=settings.public_learner_tenant_id,
            seat_exempt=lambda tenant_id: seat_exempt(
                tenant_id,
                policy=getattr(application.state, "internal_tester_policy", None),
                environment=settings.environment,
            ),
        )

    @router.get("/company-logins")
    async def company_logins(
        auth: AuthenticatedTransaction = selected_dependency,
    ) -> dict[str, list[CompanyLoginInfo]]:
        if not can(auth.resolved.membership_role, "members.manage"):
            raise AuthorizationDenied("Ask your administrator.")
        rows = await auth.database.scalars(
            select(CompanyLogin)
            .join(Membership)
            .where(
                CompanyLogin.tenant_id == auth.resolved.actor.tenant_id,
                Membership.status == "active",
                Membership.ended_at.is_(None),
            )
        )
        return {"logins": [login_info(row) for row in rows]}

    @router.post("/company-logins")
    async def company_login(
        request: Request,
        body: LoginCommand,
        auth: AuthenticatedTransaction = selected_dependency,
        key: UUID = command_dependency,
    ) -> IssuedCompanyLogin:
        require_safe_origin(request, settings)
        actor = auth.resolved.actor
        assert actor.tenant_id is not None
        if request.headers.get("x-sx-company", str(actor.tenant_id)) != str(actor.tenant_id):
            raise AuthorizationDenied("Open the member list again.")
        row, start = await service(auth).manage_login(
            actor.tenant_id,
            actor.person_id,
            key,
            body.action,
            person_id=body.person_id,
            display_name=body.display_name,
            login=body.login,
        )
        return IssuedCompanyLogin(**login_info(row).model_dump(), start_password=start)

    @router.post("/members", response_model=MemberResponse)
    async def add(
        request: Request,
        body: AddMemberRequest,
        auth: AuthenticatedTransaction = selected_dependency,
        key: UUID = command_dependency,
    ) -> MemberResponse:
        require_safe_origin(request, settings)
        assert auth.resolved.actor.tenant_id is not None
        result = await service(auth).request_member(
            auth.resolved.actor.tenant_id,
            body.email,
            body.role,
            key,
            actor_person_id=auth.resolved.actor.person_id,
            require_acceptance=True,
        )
        return MemberResponse.model_validate_json(json.dumps(result))

    @router.delete("/invites/{invite_id}", status_code=204)
    async def revoke(
        request: Request,
        invite_id: UUID,
        auth: AuthenticatedTransaction = selected_dependency,
        key: UUID = command_dependency,
    ) -> None:
        require_safe_origin(request, settings)
        assert auth.resolved.actor.tenant_id is not None
        await service(auth).revoke_invite(
            auth.resolved.actor.tenant_id,
            invite_id,
            key,
            actor_person_id=auth.resolved.actor.person_id,
        )

    @router.post("/invites/{invite_id}/resend", response_model=MemberResponse)
    async def resend(
        request: Request,
        invite_id: UUID,
        auth: AuthenticatedTransaction = selected_dependency,
        key: UUID = command_dependency,
    ) -> MemberResponse:
        """Send a waiting or expired invite again: a fresh link and email (team audit B5)."""
        require_safe_origin(request, settings)
        assert auth.resolved.actor.tenant_id is not None
        result = await service(auth).resend_invite(
            auth.resolved.actor.tenant_id,
            invite_id,
            key,
            actor_person_id=auth.resolved.actor.person_id,
        )
        return MemberResponse.model_validate_json(json.dumps(result))

    @router.patch("/members/{person_id}", response_model=MemberResponse)
    async def change_role(
        person_id: UUID,
        body: ChangeRoleRequest,
        auth: AuthenticatedTransaction = selected_dependency,
        key: UUID = command_dependency,
    ) -> MemberResponse:
        assert auth.resolved.actor.tenant_id is not None
        result = await service(auth).change_member_role(
            auth.resolved.actor.tenant_id,
            person_id,
            body.role,
            key,
            actor_person_id=auth.resolved.actor.person_id,
        )
        return MemberResponse.model_validate_json(json.dumps(result))

    @router.delete("/members/{person_id}", status_code=204)
    async def remove(
        person_id: UUID,
        auth: AuthenticatedTransaction = selected_dependency,
        key: UUID = command_dependency,
    ) -> None:
        assert auth.resolved.actor.tenant_id is not None
        await service(auth).remove_member(
            auth.resolved.actor.tenant_id,
            person_id,
            key,
            actor_person_id=auth.resolved.actor.person_id,
        )

    @router.post("/owner", response_model=OwnerTransferResponse)
    async def transfer_owner(
        body: TransferOwnerRequest,
        auth: AuthenticatedTransaction = selected_dependency,
        key: UUID = command_dependency,
    ) -> OwnerTransferResponse:
        assert auth.resolved.actor.tenant_id is not None
        result = await service(auth).transfer_ownership(
            auth.resolved.actor.tenant_id,
            body.person_id,
            key,
            actor_person_id=auth.resolved.actor.person_id,
            confirm_name=body.confirm_name,
        )
        return OwnerTransferResponse.model_validate_json(json.dumps(result))

    # Two or more owners, all equal (owner, 25 Dec 2026; organisations/owners.py).
    @router.get("/owners", response_model=OwnersResponse)
    async def owners(auth: AuthenticatedTransaction = selected_dependency) -> OwnersResponse:
        actor = auth.resolved.actor
        assert actor.tenant_id is not None
        is_owner = auth.resolved.membership_role == "owner"
        rows = await owner_rows(
            auth.database, actor.tenant_id, viewer=actor.person_id, closing=is_owner
        )
        others = set(await usable_owners(auth.database, actor.tenant_id)) - {actor.person_id}
        why_not = "not_owner" if not is_owner else None if others else "only_owner"
        return OwnersResponse.model_validate_json(
            json.dumps(
                {
                    "owners": rows,
                    "can_add": is_owner,
                    "can_step_down": why_not is None,
                    "why_not": why_not,
                }
            )
        )

    @router.post("/owners", response_model=OwnerAddedResponse)
    async def add_owner(
        request: Request,
        body: TransferOwnerRequest,
        auth: AuthenticatedTransaction = selected_dependency,
        key: UUID = command_dependency,
    ) -> OwnerAddedResponse:
        require_safe_origin(request, settings)
        assert auth.resolved.actor.tenant_id is not None
        result = await service(auth).add_owner(
            auth.resolved.actor.tenant_id,
            body.person_id,
            key,
            actor_person_id=auth.resolved.actor.person_id,
            confirm_name=body.confirm_name,
        )
        return OwnerAddedResponse.model_validate_json(json.dumps(result))

    @router.post("/owners/step-down", response_model=SteppedDownResponse)
    async def step_down(
        request: Request,
        body: StepDownRequest,
        auth: AuthenticatedTransaction = selected_dependency,
        key: UUID = command_dependency,
    ) -> SteppedDownResponse:
        require_safe_origin(request, settings)
        assert auth.resolved.actor.tenant_id is not None
        result = await service(auth).step_down(
            auth.resolved.actor.tenant_id,
            key,
            actor_person_id=auth.resolved.actor.person_id,
            confirm_name=body.confirm_name,
        )
        return SteppedDownResponse.model_validate_json(json.dumps(result))

    @router.get("/members/left", response_model=PeopleWhoLeftResponse)
    async def left(auth: AuthenticatedTransaction = selected_dependency) -> PeopleWhoLeftResponse:
        if not can(auth.resolved.membership_role, "members.manage"):
            raise AuthorizationDenied("Only owners and admins see who left.")
        assert auth.resolved.actor.tenant_id is not None
        rows = await people_who_left(auth.database, auth.resolved.actor.tenant_id)
        return PeopleWhoLeftResponse.model_validate_json(json.dumps({"people": rows}))

    @router.get("/members/{person_id}/leaving", response_model=LeavingResponse)
    async def leaving(
        person_id: UUID, auth: AuthenticatedTransaction = selected_dependency
    ) -> LeavingResponse:
        """What stays and what stops, before someone is removed."""
        if not can(auth.resolved.membership_role, "members.manage"):
            raise AuthorizationDenied("Only owners and admins see this.")
        assert auth.resolved.actor.tenant_id is not None
        facts = await leaving_facts(
            auth.database, auth.resolved.actor.tenant_id, person_id, now=datetime.now(UTC)
        )
        if facts is None:
            raise ResourceNotFound("Member not found.")
        return LeavingResponse.model_validate_json(json.dumps(facts))

    install_organisation_settings_routes(
        router,
        application,
        settings=settings,
        actor_dependency=actor_dependency,
        selected_dependency=selected_dependency,
        command_dependency=command_dependency,
    )
    application.include_router(router)
