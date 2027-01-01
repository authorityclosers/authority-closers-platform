"""Transactional, idempotent organisation-management commands."""

from __future__ import annotations

import re
import secrets
import unicodedata
from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import cast
from uuid import UUID, uuid4, uuid5

from sqlalchemy import func, or_, select
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.audit.models import AuditEvent
from ac_platform.audit.service import append_audit_event
from ac_platform.billing.ledger import BillingLedger
from ac_platform.billing.models import OrganisationTrialClaim
from ac_platform.identity.company import end_company_sessions, login_name
from ac_platform.identity.models import CompanyLogin, Person, PersonStatus
from ac_platform.identity.password_auth import _hash_password
from ac_platform.identity.person_emails import (
    canonical,
    owner_of,
    unchecked_main,
    verified_emails,
)
from ac_platform.identity.services import normalize_email
from ac_platform.kernel.errors import (
    AuthorizationDenied,
    DomainError,
    ResourceConflict,
    ResourceNotFound,
)
from ac_platform.organisations.invitations import (
    INVITATION_LIFETIME,
    INVITATION_POLICY_SCHEMA,
    OPERATOR_INVITATION_POLICY_SCHEMA,
    invitation_policies,
)
from ac_platform.organisations.invite_email import enqueue_invitation_email
from ac_platform.organisations.login_email import enqueue_login_email
from ac_platform.organisations.member_exit import release_member_work
from ac_platform.organisations.owners import (
    ONLY_OWNER,
    OWNER_ADDED_ACTION,
    OWNER_STEPPED_DOWN_ACTION,
    AlreadyOwner,
    LastOwner,
    account_closing,
    active_owners,
    usable_owners,
)
from ac_platform.organisations.owners_email import enqueue_owners_emails
from ac_platform.organisations.ownership_email import enqueue_ownership_emails
from ac_platform.organisations.usage import invite_row, member_rows, organisation_seats
from ac_platform.tenancy.models import (
    Membership,
    MembershipRole,
    MembershipStatus,
    Organisation,
    OrganisationDomainSetting,
    OrganisationInvite,
    Tenant,
    TenantStatus,
)
from ac_platform.tenancy.roles import ASSIGNABLE_ROLES, ORG_ROLES, can, may_manage

_FREE_EMAIL_DOMAINS = frozenset(
    {
        "gmail.com",
        "googlemail.com",
        "outlook.com",
        "hotmail.com",
        "live.com",
        "yahoo.com",
        "icloud.com",
        "me.com",
        "aol.com",
        "proton.me",
        "protonmail.com",
        "gmx.com",
        "zoho.com",
        "yandex.com",
        "mail.com",
    }
)
_DOMAIN_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\Z")
_HANDLE = re.compile(r"[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])\Z")
# Keep the reviewed reserved-word list together for comparison with the card.
_RESERVED_HANDLES = frozenset(
    "admin api app www support help billing settings login signin signup "  # noqa: SIM905
    "static assets internal ops platform system root staff personal public me "
    "new organisation".split()
)


class OrganisationCommandError(DomainError, ValueError):
    """An organisation command fails closed on invalid or protected state."""


class OrganisationCommandConflict(OrganisationCommandError):
    """A command ID was reused with a different intent."""

    status = 409


class OrganisationAdditionLimit(OrganisationCommandError):
    """The organisation's daily addition budget is exhausted."""

    status = 429


class OrganisationDomainConflict(OrganisationCommandError):
    """A domain is unavailable for organisation verification."""

    status = 409


class OrganisationSeatsFull(OrganisationCommandError):
    """An addition would exceed the paid period's seats plus live complimentary seats."""

    code = "seats_full"
    status = 409
    title = "Organisation seats are full"


@dataclass(frozen=True, slots=True)
class OrganisationResult:
    tenant_id: UUID
    organisation_id: UUID
    name: str
    slug: str
    owner_person_id: UUID
    owner_role: str
    replayed: bool = False


@dataclass(frozen=True, slots=True)
class MemberResult:
    tenant_id: UUID
    person_id: UUID
    email: str | None
    role: str
    status: str
    replayed: bool = False


@dataclass(frozen=True, slots=True)
class DomainSettingResult:
    tenant_id: UUID
    version: int
    verified_domains: tuple[str, ...]
    auto_join: bool
    proof: dict[str, dict[str, str]]
    replayed: bool = False


class OrganisationService:
    """Commands share the caller's transaction and append audit evidence there."""

    def __init__(
        self,
        session: AsyncSession,
        *,
        operations_tenant_id: UUID,
        public_learner_tenant_id: UUID,
        seat_exempt: Callable[[UUID], bool] | None = None,
    ) -> None:
        if operations_tenant_id is None or public_learner_tenant_id is None:
            raise OrganisationCommandError(
                "operations and public tenant IDs are required to protect those tenants"
            )
        self.session = session
        self._seat_exempt = seat_exempt
        self._protected_tenant_ids = frozenset((operations_tenant_id, public_learner_tenant_id))

    async def create(
        self,
        name: str,
        owner_person_id: UUID,
        command_id: UUID,
        operator_reference: str,
        *,
        reason: str | None = None,
        actor_person_id: UUID | None = None,
    ) -> OrganisationResult:
        name = name.strip()
        if not 2 <= len(name) <= 80:
            raise OrganisationCommandError("organisation name must contain 2 to 80 characters")
        operator_reference = _required_text(operator_reference, "operator reference", 160)
        if actor_person_id is not None and actor_person_id != owner_person_id:
            raise AuthorizationDenied("A person can create an organisation only for themselves.")
        owner_person = await self.session.scalar(
            select(Person)
            .where(Person.id == owner_person_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if actor_person_id is not None and (
            owner_person is None
            or owner_person.status != PersonStatus.ACTIVE.value
            or owner_person.email is None
            or owner_person.email_verified_at is None
        ):
            raise AuthorizationDenied("Verify your email before creating an organisation.")
        intent = {
            "name": name,
            "owner_person_id": str(owner_person_id),
            "operator_reference": operator_reference,
        }
        if actor_person_id is not None:
            intent["actor_person_id"] = str(actor_person_id)
        prior = await self.session.scalar(
            select(Organisation).where(Organisation.creation_command_id == command_id)
        )
        if prior is not None:
            tenant = await self.session.get(Tenant, prior.tenant_id)
            owner = await self._creation_owner(prior.tenant_id, command_id)
            audit = await self._command_audit(prior.tenant_id, command_id, "organisation.created")
            if tenant is None or audit is None or audit.payload.get("intent") != intent:
                raise OrganisationCommandConflict(
                    "command ID already records a different create intent"
                )
            if owner is None or owner.person_id != owner_person_id:
                raise OrganisationCommandConflict(
                    "created owner no longer matches the command intent"
                )
            if actor_person_id is not None and (
                tenant.status != TenantStatus.ACTIVE.value
                or owner.status != MembershipStatus.ACTIVE.value
                or owner.ended_at is not None
                or owner.role not in ORG_ROLES
            ):
                raise ResourceConflict(
                    "Creation is recorded, but your organisation membership is no longer active."
                )
            return OrganisationResult(
                prior.tenant_id,
                prior.tenant_id,
                tenant.name,
                tenant.slug,
                owner_person_id,
                owner.role,
                replayed=True,
            )

        await self._ensure_command_id_available(command_id, "organisation.created")

        if owner_person is None or owner_person.status != PersonStatus.ACTIVE.value:
            raise OrganisationCommandError("owner must be an active person")
        tenant_id = uuid4()
        slug = _tenant_slug(name, tenant_id)
        tenant = Tenant(id=tenant_id, slug=slug, name=name, status=TenantStatus.ACTIVE.value)
        organisation = Organisation(
            tenant_id=tenant_id,
            created_by_person_id=owner_person_id,
            creation_command_id=command_id,
            domain_verification_token=secrets.token_urlsafe(32),
        )
        membership = Membership(
            tenant_id=tenant_id,
            person_id=owner_person_id,
            role=MembershipRole.OWNER.value,
            status=MembershipStatus.ACTIVE.value,
        )
        self.session.add(tenant)
        await self.session.flush()
        self.session.add_all([organisation, membership])
        try:
            await self.session.flush()
        except IntegrityError as error:
            raise OrganisationCommandConflict(
                "The create command is already in use; retry with the same request."
            ) from error
        trial_eligible = False
        if actor_person_id is not None:
            prior_trial = await self.session.get(OrganisationTrialClaim, owner_person_id)
            trial_eligible = prior_trial is None and not await BillingLedger(
                self.session, trial_enabled=False
            ).consumed_organisation_trial(person_id=owner_person_id, now=datetime.now(UTC))
            if trial_eligible:
                self.session.add(
                    OrganisationTrialClaim(
                        creator_person_id=owner_person_id,
                        tenant_id=tenant_id,
                        creation_command_id=command_id,
                        policy="organisation-v1",
                        created_at=datetime.now(UTC),
                    )
                )
                await self.session.flush()
        await self._audit(
            tenant_id,
            command_id,
            "organisation.created",
            "organisation",
            tenant_id,
            {
                "command_id": str(command_id),
                "intent": intent,
                "before": None,
                "after": {"role": "owner", "status": "active"},
                "organisation_trial": "organisation-v1" if trial_eligible else None,
            },
            reason,
            actor_person_id=actor_person_id,
        )
        return OrganisationResult(tenant_id, tenant_id, name, slug, owner_person_id, "owner")

    async def change_handle(
        self, tenant_id: UUID, handle: str, command_id: UUID, *, actor_person_id: UUID
    ) -> dict[str, object]:
        if tenant_id in self._protected_tenant_ids:
            raise ResourceNotFound("No organisation selected")
        if (await self._actor(tenant_id, actor_person_id)).role != "owner":
            raise AuthorizationDenied("Only an owner can change the organisation handle.")
        if not _HANDLE.fullmatch(handle) or "--" in handle or handle in _RESERVED_HANDLES:
            raise OrganisationCommandError("Invalid organisation handle.")
        intent = {
            "action": "change_handle",
            "handle": handle,
            "actor_person_id": str(actor_person_id),
        }
        prior = await self._replay(tenant_id, command_id, intent)
        if prior is not None:
            return cast(dict[str, object], prior.payload["result"])
        try:
            # Authentication holds shared tenant fences; never wait into an upgrade cycle.
            tenant = await self.session.scalar(
                select(Tenant)
                .where(Tenant.id == tenant_id)
                .with_for_update(nowait=True)
                .execution_options(populate_existing=True)
            )
        except DBAPIError as error:
            if getattr(error.orig, "sqlstate", None) == "55P03":
                raise ResourceConflict(
                    "Organisation is busy; retry with the same Idempotency-Key."
                ) from error
            raise
        if tenant is None:
            raise ResourceNotFound("No organisation selected")
        if (
            await self.session.scalar(
                select(Tenant.id).where(func.lower(Tenant.slug) == handle, Tenant.id != tenant_id)
            )
            is not None
        ):
            raise ResourceConflict("Handle taken")
        before = tenant.slug
        tenant.slug = handle
        tenant.revision += 1
        try:
            await self.session.flush()
        except IntegrityError as error:
            # Lowercase input and the existing unique slug constraint fence competing claims.
            if getattr(error.orig, "sqlstate", None) == "23505":
                raise ResourceConflict("Handle taken") from error
            raise
        result: dict[str, object] = {
            "tenant_id": str(tenant_id),
            "handle": handle,
            "name": tenant.name,
            "your_role": "owner",
        }
        await self._audit(
            tenant_id,
            command_id,
            "organisation.handle_changed",
            "organisation",
            tenant_id,
            {
                "http_intent": intent,
                "result": result,
                "before": {"handle": before},
                "after": {"handle": handle},
            },
            None,
            actor_person_id=actor_person_id,
        )
        return result

    async def add_member(
        self,
        tenant_id: UUID,
        person_id: UUID,
        role: str,
        command_id: UUID,
        *,
        actor_person_id: UUID | None = None,
        operator_reference: str | None = None,
        reason: str | None = None,
        http_intent: dict[str, str] | None = None,
    ) -> MemberResult:
        role = _member_role(role)
        if operator_reference is not None:
            operator_reference = _required_text(operator_reference, "operator reference", 160)
        organisation = await self._organisation(tenant_id, lock=True)
        del organisation
        prior = await self.session.scalar(
            select(OrganisationInvite).where(OrganisationInvite.command_id == command_id)
        )
        if prior is not None:
            if (
                prior.tenant_id != tenant_id
                or prior.accepted_person_id != person_id
                or prior.role != role
                or prior.status != "accepted"
            ):
                raise OrganisationCommandConflict(
                    "command ID already records a different member intent"
                )
            audit = await self._command_audit(tenant_id, command_id, "organisation.member_added")
            if audit is None or audit.payload.get("intent") != {
                "person_id": str(person_id),
                "role": role,
                "operator_reference": operator_reference,
            }:
                raise OrganisationCommandConflict(
                    "command ID already records a different member intent"
                )
            person = await self.session.get(Person, person_id)
            membership = await self.session.get(Membership, (tenant_id, person_id))
            if person is None or membership is None:
                raise OrganisationCommandError("the recorded member is unavailable")
            return MemberResult(
                tenant_id, person_id, person.email, membership.role, membership.status, True
            )

        await self._ensure_command_id_available(command_id, "organisation.member_added")

        # The registry lock serializes owner changes; avoid upgrading the
        # shared owner fence held by another authenticated request here.
        if not await active_owners(self.session, tenant_id):
            raise OrganisationCommandError(_NO_OWNER)

        person = await self.session.get(Person, person_id)
        if (
            person is None
            or person.status != PersonStatus.ACTIVE.value
            or person.email is None
            or person.email_verified_at is None
        ):
            raise OrganisationCommandError("member must be active and have a verified email")
        email = normalize_email(person.email)
        try:
            membership = await self.session.scalar(
                select(Membership)
                .where(Membership.tenant_id == tenant_id, Membership.person_id == person_id)
                .with_for_update(nowait=http_intent is not None)
            )
        except DBAPIError as error:
            # Another authenticated actor may hold a shared membership fence
            # while waiting for this organisation. Refuse the lock upgrade.
            if getattr(error.orig, "sqlstate", None) == "55P03":
                raise ResourceConflict(
                    "Member is busy; retry with the same Idempotency-Key."
                ) from error
            raise
        if membership is not None and membership.role == MembershipRole.OWNER.value:
            raise OrganisationCommandError("the active owner cannot be changed by add-member")
        before = (
            None if membership is None else {"role": membership.role, "status": membership.status}
        )
        pending = await self.session.scalar(
            select(OrganisationInvite)
            .where(
                OrganisationInvite.tenant_id == tenant_id,
                OrganisationInvite.email_normalized == email,
                OrganisationInvite.status == "pending",
            )
            .with_for_update()
        )
        # Audited operator provisioning does not require a paid subscription.
        if operator_reference is None and (
            membership is None or membership.status != "active" or membership.ended_at is not None
        ):
            await self._ensure_seat_available(tenant_id, extra=0 if pending is not None else 1)
        now = datetime.now(UTC)
        if membership is None:
            membership = Membership(
                tenant_id=tenant_id,
                person_id=person_id,
                role=role,
                status=MembershipStatus.ACTIVE.value,
            )
            self.session.add(membership)
        else:
            membership.role = role
            membership.status = MembershipStatus.ACTIVE.value
            membership.ended_at = None
            membership.revision += 1
        if pending is not None:
            pending.status = "accepted"
            pending.closed_at = now
            pending.accepted_person_id = person_id
        invite = OrganisationInvite(
            tenant_id=tenant_id,
            email_normalized=email,
            role=role,
            status="accepted",
            invited_by_person_id=actor_person_id,
            command_id=command_id,
            created_at=now,
            closed_at=now,
            accepted_person_id=person_id,
        )
        self.session.add(invite)
        await self.session.flush()
        http_result = None
        if http_intent is not None:
            http_result = (await member_rows(self.session, tenant_id, person_id))[0]
            if before is not None and before["status"] == "inactive":
                http_result["joined_at"] = now.isoformat()
        await self._audit(
            tenant_id,
            command_id,
            "organisation.member_added",
            "organisation_membership",
            person_id,
            {
                "command_id": str(command_id),
                "intent": {
                    "person_id": str(person_id),
                    "role": role,
                    "operator_reference": operator_reference,
                },
                "before": before,
                "after": {"role": role, "status": "active"},
                **(
                    {"http_intent": http_intent, "result": http_result}
                    if http_intent is not None
                    else {}
                ),
            },
            reason,
            actor_person_id=actor_person_id,
        )
        return MemberResult(tenant_id, person_id, person.email, role, "active")

    async def _ensure_seat_available(self, tenant_id: UUID, *, extra: int = 1) -> None:
        if self._seat_exempt is not None and self._seat_exempt(tenant_id):
            return
        # Every addition holds the registry lock, so competing commands cannot
        # both consume the last seat. Accepting an invite replaces its seat.
        # Seats are paid ones plus the owner's live complimentary grants.
        seats = await organisation_seats(self.session, tenant_id)
        if seats["active_members"] + seats["pending_invites"] + extra > seats["total_seats"]:
            raise OrganisationSeatsFull(
                "Every seat is taken by a member or a pending invite. Remove someone or "
                "revoke an invite to free a seat, or add seats."
            )

    async def _actor(
        self, tenant_id: UUID, actor_person_id: UUID, *, lock: bool = True
    ) -> Membership:
        await self._organisation(tenant_id, lock=lock)
        actor = await self.session.scalar(
            select(Membership)
            .where(Membership.tenant_id == tenant_id, Membership.person_id == actor_person_id)
            .execution_options(populate_existing=True)
        )
        if actor is None or actor.status != "active" or actor.ended_at is not None:
            raise ResourceNotFound("No organisation selected.")
        return actor

    async def _acting(
        self,
        tenant_id: UUID,
        actor_person_id: UUID,
        operator_reference: str | None,
        intent: dict[str, str],
    ) -> str:
        """Return the member's role, or ``operator`` for a platform operator.

        The HTTP boundary has already proved the operator's platform capability;
        an operator needs no membership and acts on any role. The reference is
        part of the intent, so a member can never replay an operator's command.
        """
        if operator_reference is None:
            return (await self._actor(tenant_id, actor_person_id)).role
        intent["operator_reference"] = _required_text(operator_reference, "reason", 200)
        await self._organisation(tenant_id, lock=True)
        return "operator"

    async def _replay(
        self, tenant_id: UUID, command_id: UUID, intent: dict[str, str]
    ) -> AuditEvent | None:
        prior = cast(
            AuditEvent | None,
            await self.session.scalar(
                select(AuditEvent).where(AuditEvent.request_id == str(command_id)).limit(1)
            ),
        )
        if prior is not None and (
            prior.tenant_id != tenant_id or prior.payload.get("http_intent") != intent
        ):
            raise OrganisationCommandConflict(
                "Idempotency-Key already records a different request."
            )
        return prior

    async def _lock_members(self, tenant_id: UUID, *person_ids: UUID) -> dict[UUID, Membership]:
        # The registry lock is already held. A waiting authenticated request may
        # hold a shared fence on these rows, so refuse the lock upgrade instead
        # of waiting into a cycle; one statement locks them in one order.
        try:
            rows = await self.session.scalars(
                select(Membership)
                .where(
                    Membership.tenant_id == tenant_id,
                    Membership.person_id.in_(person_ids),
                    Membership.role != "processing",
                )
                .order_by(Membership.person_id)
                .with_for_update(nowait=True)
                .execution_options(populate_existing=True)
            )
        except DBAPIError as error:
            if getattr(error.orig, "sqlstate", None) == "55P03":
                raise ResourceConflict(
                    "Member is busy; retry with the same Idempotency-Key."
                ) from error
            raise
        return {
            row.person_id: row
            for row in rows
            if row.status == "active" and row.ended_at is None and row.role in ORG_ROLES
        }

    async def change_member_role(
        self,
        tenant_id: UUID,
        person_id: UUID,
        role: str,
        command_id: UUID,
        *,
        actor_person_id: UUID,
        operator_reference: str | None = None,
    ) -> dict[str, object]:
        role = _member_role(role)
        intent = {
            "action": "change_role",
            "person_id": str(person_id),
            "role": role,
            "actor_person_id": str(actor_person_id),
        }
        acting = await self._acting(tenant_id, actor_person_id, operator_reference, intent)
        prior = await self._replay(tenant_id, command_id, intent)
        if prior is not None:
            return cast(dict[str, object], prior.payload["result"])
        if acting != "operator" and not can(acting, "members.manage"):
            raise AuthorizationDenied("Only an owner or an admin can change a role.")
        if acting == "owner" and person_id == actor_person_id:
            raise ResourceConflict("Step down as owner first.")
        if acting != "operator" and person_id == actor_person_id:
            raise AuthorizationDenied("Ask an owner to change your own role.")
        target = (await self._lock_members(tenant_id, person_id)).get(person_id)
        if target is None:
            raise ResourceNotFound("Member not found.")
        if target.role == "owner":
            raise ResourceConflict("An owner's role changes only when they step down.")
        # One rule (tenancy/roles.py roles_managed_by): an admin moves people between the
        # roles below their own; Admin and Finance stay an owner's to give or take.
        if acting != "operator" and not (
            may_manage(acting, target.role) and may_manage(acting, role)
        ):
            raise AuthorizationDenied(_owner_only(target.role, role))
        before = {"role": target.role, "status": "active"}
        target.role = role
        target.revision += 1
        await self.session.flush()
        result = (await member_rows(self.session, tenant_id, person_id))[0]
        await self._audit(
            tenant_id,
            command_id,
            "organisation.member_role_changed",
            "organisation_membership",
            person_id,
            {
                "http_intent": intent,
                "result": result,
                "before": before,
                "after": {"role": role, "status": "active"},
            },
            operator_reference,
            actor_person_id=actor_person_id,
        )
        return result

    async def manage_login(
        self,
        tenant_id: UUID,
        actor_id: UUID,
        key: UUID,
        action: str,
        *,
        person_id: UUID | None,
        display_name: str | None,
        login: str | None,
    ) -> tuple[CompanyLogin, str | None]:
        actor = await self._actor(tenant_id, actor_id)
        if not can(actor.role, "members.manage"):
            raise AuthorizationDenied("Ask your administrator.")
        if await self._replay(tenant_id, key, {"action": action, "actor": str(actor_id)}):
            raise ResourceConflict("Already completed. Reset the login for a new start password.")
        if action not in {"create", "reset", "block"} or (action != "create" and login):
            raise OrganisationCommandError("Choose a login action.")
        if person_id is None:
            if action != "create" or not display_name or not display_name.strip():
                raise OrganisationCommandError("Choose a member or enter their name.")
            await self._ensure_seat_available(tenant_id)
            person_id = uuid4()
            self.session.add(Person(id=person_id, display_name=display_name.strip()))
            await self.session.flush()
            self.session.add(Membership(tenant_id=tenant_id, person_id=person_id, role="member"))
            await self.session.flush()
        else:
            member = (await self._lock_members(tenant_id, person_id)).get(person_id)
            own_login = actor_id == person_id and actor.role == "owner"
            if (
                not member
                or not (own_login or may_manage(actor.role, member.role))
                or display_name is not None
            ):
                raise AuthorizationDenied("Choose a member you manage.")
        row = await self.session.scalar(
            select(CompanyLogin)
            .where(CompanyLogin.tenant_id == tenant_id, CompanyLogin.person_id == person_id)
            .with_for_update()
        )
        if action == "create":
            if row:
                raise ResourceConflict("This member already has a company login.")
            try:
                name = login_name(login if login is not None else "sx-" + secrets.token_hex(6))
            except ValueError as error:
                raise OrganisationCommandError(str(error)) from error
            row = CompanyLogin(tenant_id=tenant_id, person_id=person_id, login=name)
            self.session.add(row)
        elif not row:
            raise ResourceNotFound("Company login not found.")
        else:
            await end_company_sessions(self.session, tenant_id, person_id, issued_only=True)
        start = None
        if action == "block":
            row.blocked_at = datetime.now(UTC)
        else:
            start = secrets.token_urlsafe(15)
            row.password_hash = await _hash_password(start)
            row.start_expires_at = datetime.now(UTC) + timedelta(hours=24)
            row.blocked_at = None
        try:
            await self.session.flush()
        except IntegrityError as error:
            raise ResourceConflict("Choose another company login.") from error
        changed = await self._audit(
            tenant_id,
            key,
            "organisation.company_login_" + action,
            "company_login",
            row.id,
            {
                "http_intent": {"action": action, "actor": str(actor_id)},
                "person_id": str(person_id),
            },
            None,
            actor_person_id=actor_id,
        )
        if action in {"create", "reset"}:
            await enqueue_login_email(self.session, changed, person_id)
        return row, start

    async def remove_member(
        self,
        tenant_id: UUID,
        person_id: UUID,
        command_id: UUID,
        *,
        actor_person_id: UUID,
        operator_reference: str | None = None,
    ) -> None:
        intent = {
            "action": "remove",
            "person_id": str(person_id),
            "actor_person_id": str(actor_person_id),
        }
        acting = await self._acting(tenant_id, actor_person_id, operator_reference, intent)
        if await self._replay(tenant_id, command_id, intent) is not None:
            return
        if acting == "operator":
            pass
        elif person_id == actor_person_id:
            if acting == "owner":
                raise ResourceConflict("Step down as owner first.")
        elif not can(acting, "members.manage"):
            raise AuthorizationDenied("Organisation administration is required.")
        target = (await self._lock_members(tenant_id, person_id)).get(person_id)
        if target is None:
            raise ResourceNotFound("Member not found.")
        if target.role == "owner":
            raise ResourceConflict("An owner is never removed. They step down as owner first.")
        if (
            acting != "operator"
            and person_id != actor_person_id
            and not may_manage(acting, target.role)
        ):
            raise AuthorizationDenied(_owner_only(target.role))
        before = {"role": target.role, "status": "active"}
        # The membership row and its history stay; only its state ends.
        now = datetime.now(UTC)
        target.status = MembershipStatus.INACTIVE.value
        target.ended_at = now
        target.revision += 1
        await self.session.flush()
        await end_company_sessions(self.session, tenant_id, person_id)
        # Their API keys stop and apps acting as them disconnect, in this same transaction
        # (team audit B15, B15b). Their leads stay in their name (owner, 11 Dec 2026).
        released = await release_member_work(
            self.session,
            tenant_id,
            person_id,
            actor_person_id=actor_person_id,
            actor_role=acting,
            now=now,
        )
        await self._audit(
            tenant_id,
            command_id,
            "organisation.member_removed",
            "organisation_membership",
            person_id,
            {
                "http_intent": intent,
                "result": None,
                "before": before,
                "after": {"role": target.role, "status": "inactive"},
                "released": released.audit(),
            },
            operator_reference,
            actor_person_id=actor_person_id,
        )

    async def transfer_ownership(
        self,
        tenant_id: UUID,
        person_id: UUID,
        command_id: UUID,
        *,
        actor_person_id: UUID,
        operator_reference: str | None = None,
        confirm_name: str | None = None,
        from_person_id: UUID | None = None,
    ) -> dict[str, object]:
        """Make another member an owner; the owner who gives it becomes an admin.

        Further owners stay as they are. An operator names who gives it
        (``from_person_id``) when there are several.

        An owner in the app types the organisation's name (``confirm_name``), checked
        here after the owner check, so no client can do it in one click (owner, 25 Oct
        2026). An operator gives a reason instead. Both people are emailed.
        """
        intent = {
            "action": "transfer_ownership",
            "person_id": str(person_id),
            "actor_person_id": str(actor_person_id),
        }
        if operator_reference is not None and from_person_id is not None:
            intent["from_person_id"] = str(from_person_id)
        acting = await self._acting(tenant_id, actor_person_id, operator_reference, intent)
        prior = await self._replay(tenant_id, command_id, intent)
        if prior is not None:
            return cast(dict[str, object], prior.payload["result"])
        owner_id = actor_person_id
        if acting == "operator":
            # The operator is not the owner: whose ownership moves must be clear.
            owners = await active_owners(self.session, tenant_id)
            if not owners:
                raise OrganisationCommandError(_NO_OWNER)
            if from_person_id is not None:
                if from_person_id not in owners:
                    raise ResourceNotFound("That person is not an owner here.")
                owner_id = from_person_id
            elif len(owners) == 1:
                owner_id = owners[0]
            else:
                raise ResourceConflict(
                    "This organisation has several owners. Name the one who gives it up."
                )
        elif acting != "owner":
            raise AuthorizationDenied("Only an owner can transfer ownership.")
        if confirm_name is not None:
            await self._confirm_name(tenant_id, confirm_name)
        if person_id == owner_id:
            raise AlreadyOwner("This person is already an owner.")
        locked = await self._lock_members(tenant_id, owner_id, person_id)
        owner = locked.get(owner_id)
        if owner is None or owner.role != "owner":
            raise OrganisationCommandError(_NO_OWNER)
        target, person = await self._future_owner(locked.get(person_id), person_id)
        if target.role == MembershipRole.OWNER.value:
            raise AlreadyOwner(f"{_display(person)} is already an owner.")
        others = set(await usable_owners(self.session, tenant_id)) - {owner_id, person_id}
        before = {"owner_person_id": str(owner_id), "target_role": target.role}
        owner.role = MembershipRole.ADMIN.value
        target.role = MembershipRole.OWNER.value
        owner.revision += 1
        target.revision += 1
        await self.session.flush()
        result: dict[str, object] = {
            "owner": (await member_rows(self.session, tenant_id, person_id))[0],
            "former_owner": (await member_rows(self.session, tenant_id, owner_id))[0],
        }
        transferred = await self._audit(
            tenant_id,
            command_id,
            "organisation.ownership_transferred",
            "organisation_membership",
            person_id,
            {
                "http_intent": intent,
                "result": result,
                "before": before,
                "after": {
                    "owner_person_id": str(person_id),
                    "former_owner_person_id": str(owner_id),
                    "former_owner_role": "admin",
                },
                **_told(tenant_id, others),
            },
            operator_reference,
            actor_person_id=actor_person_id,
        )
        # Both people are told by email (owner, 25 Oct 2026: not one quiet click), and so
        # is every further owner.
        await enqueue_ownership_emails(self.session, transferred)
        await enqueue_owners_emails(self.session, transferred, tenant_id, others)
        return result

    async def add_owner(
        self,
        tenant_id: UUID,
        person_id: UUID,
        command_id: UUID,
        *,
        actor_person_id: UUID,
        operator_reference: str | None = None,
        confirm_name: str | None = None,
    ) -> dict[str, object]:
        """Make another member an owner too; nobody loses anything (owner, 25 Dec 2026).

        Only an owner (who types the organisation's name) or an operator (who gives a
        reason) may. The person is already an active member with a checked address. Every
        owner is told by email.
        """
        intent = {
            "action": "add_owner",
            "person_id": str(person_id),
            "actor_person_id": str(actor_person_id),
        }
        acting = await self._acting(tenant_id, actor_person_id, operator_reference, intent)
        prior = await self._replay(tenant_id, command_id, intent)
        if prior is not None:
            return cast(dict[str, object], prior.payload["result"])
        if acting not in {"owner", "operator"}:
            raise AuthorizationDenied("Only an owner can make another owner.")
        if acting == "owner" or confirm_name is not None:
            await self._confirm_name(tenant_id, confirm_name or "")
        locked = await self._lock_members(tenant_id, person_id)
        target, person = await self._future_owner(locked.get(person_id), person_id)
        if target.role == MembershipRole.OWNER.value:
            raise AlreadyOwner(f"{_display(person)} is already an owner.")
        before = await active_owners(self.session, tenant_id)
        former_role = target.role
        target.role = MembershipRole.OWNER.value
        target.revision += 1
        await self.session.flush()
        told = await usable_owners(self.session, tenant_id)
        result: dict[str, object] = {
            "person_id": str(person_id),
            "name": person.display_name,
            "owner_count": len(told),
        }
        added = await self._audit(
            tenant_id,
            command_id,
            OWNER_ADDED_ACTION,
            "organisation_membership",
            person_id,
            {
                "http_intent": intent,
                "result": result,
                "before": {"owners": _ids(before), "target_role": former_role},
                "after": {"owners": _ids(await active_owners(self.session, tenant_id))},
                **_told(tenant_id, told),
            },
            operator_reference,
            actor_person_id=actor_person_id,
        )
        await enqueue_owners_emails(self.session, added, tenant_id, told)
        return result

    async def step_down(
        self,
        tenant_id: UUID,
        command_id: UUID,
        *,
        actor_person_id: UUID,
        person_id: UUID | None = None,
        operator_reference: str | None = None,
        confirm_name: str | None = None,
    ) -> dict[str, object]:
        """An owner becomes an admin; another usable owner must remain.

        An owner steps down only himself: one owner never lowers another. An operator may
        name the owner (``person_id``), with a written reason.
        """
        leaving = person_id if operator_reference is not None and person_id else actor_person_id
        intent = {
            "action": "step_down",
            "person_id": str(leaving),
            "actor_person_id": str(actor_person_id),
        }
        acting = await self._acting(tenant_id, actor_person_id, operator_reference, intent)
        prior = await self._replay(tenant_id, command_id, intent)
        if prior is not None:
            return cast(dict[str, object], prior.payload["result"])
        if acting not in {"owner", "operator"}:
            raise AuthorizationDenied("Only an owner can step down.")
        if acting == "owner" or confirm_name is not None:
            await self._confirm_name(tenant_id, confirm_name or "")
        target = (await self._lock_members(tenant_id, leaving)).get(leaving)
        if target is None or target.role != MembershipRole.OWNER.value:
            raise ResourceNotFound("That person is not an owner here.")
        before = await active_owners(self.session, tenant_id)
        remaining = [
            owner for owner in await usable_owners(self.session, tenant_id) if owner != leaving
        ]
        if not remaining:
            raise LastOwner(
                ONLY_OWNER
                if acting == "owner"
                else "This is the only owner. Make someone else an owner first."
            )
        target.role = MembershipRole.ADMIN.value
        target.revision += 1
        await self.session.flush()
        result: dict[str, object] = {
            "person_id": str(leaving),
            "role": MembershipRole.ADMIN.value,
            "owner_count": len(remaining),
        }
        told = {leaving, *remaining}
        stepped_down = await self._audit(
            tenant_id,
            command_id,
            OWNER_STEPPED_DOWN_ACTION,
            "organisation_membership",
            leaving,
            {
                "http_intent": intent,
                "result": result,
                "before": {"owners": _ids(before)},
                "after": {
                    "owners": _ids(await active_owners(self.session, tenant_id)),
                    "role": MembershipRole.ADMIN.value,
                },
                **_told(tenant_id, told),
            },
            operator_reference,
            actor_person_id=actor_person_id,
        )
        await enqueue_owners_emails(self.session, stepped_down, tenant_id, told)
        return result

    async def _confirm_name(self, tenant_id: UUID, typed: str) -> None:
        tenant = await self.session.get(Tenant, tenant_id)
        if tenant is None or not _same_name(typed, tenant.name):
            raise DomainError("Type the organisation's name to confirm.")

    async def _future_owner(
        self, target: Membership | None, person_id: UUID
    ) -> tuple[Membership, Person]:
        """The member who may become an owner. One answer for everyone who may not, so it
        says nothing about a person of another organisation."""
        person = await self.session.scalar(
            select(Person).where(Person.id == person_id).execution_options(populate_existing=True)
        )
        if (
            target is None
            or person is None
            or person.status != PersonStatus.ACTIVE.value
            or person.email_verified_at is None
            or await self.session.scalar(select(account_closing(person_id)))
        ):
            raise ResourceNotFound("Member not found.")
        return target, person

    async def request_member(
        self,
        tenant_id: UUID,
        email: str,
        role: str,
        command_id: UUID,
        *,
        actor_person_id: UUID,
        operator_reference: str | None = None,
        require_acceptance: bool = False,
        operator_auto_join: bool = False,
    ) -> dict[str, object]:
        role = _member_role(role)
        intent = {"email": "", "role": role, "actor_person_id": str(actor_person_id)}
        if require_acceptance:
            intent["invitation_policy"] = INVITATION_POLICY_SCHEMA
        acting = await self._acting(tenant_id, actor_person_id, operator_reference, intent)
        if operator_auto_join:
            if acting != "operator" or require_acceptance:
                raise AuthorizationDenied("Audited operator provisioning is required.")
            intent["invitation_policy"] = OPERATOR_INVITATION_POLICY_SCHEMA
        if acting != "operator" and not can(acting, "members.manage"):
            raise AuthorizationDenied("Organisation administration is required.")
        if acting != "operator" and not may_manage(acting, role):
            raise AuthorizationDenied(_owner_only(role))
        try:
            email = normalize_email(email)
            if require_acceptance or operator_auto_join:
                email = email.lower()
        except ValueError as error:
            raise OrganisationCommandError("A valid email is required.") from error
        intent["email"] = email
        prior = await self._replay(tenant_id, command_id, intent)
        if prior is not None:
            return cast(dict[str, object], prior.payload["result"])
        now = datetime.now(UTC)
        additions = await self.session.scalar(
            select(func.count())
            .select_from(OrganisationInvite)
            .where(
                OrganisationInvite.tenant_id == tenant_id,
                OrganisationInvite.created_at
                >= now.replace(hour=0, minute=0, second=0, microsecond=0),
            )
        )
        if (additions or 0) >= 50:
            raise OrganisationAdditionLimit(
                "Limit of 50 member additions per organisation per day reached."
            )
        # Any of a person's addresses finds them: their main one or an extra one they
        # linked (owner, 12 Dec 2026: no second person for the same human).
        owner = await owner_of(self.session, email)
        person = owner.person
        address_verified = (
            owner.row.signs_in
            if owner.row is not None
            else person is not None and person.email_verified_at is not None
        )
        if operator_auto_join and person is not None and person.status != "active":
            raise OrganisationCommandError("member must be active")
        if (
            person is not None
            and not require_acceptance
            and (not operator_auto_join or person.status == "active" and address_verified)
        ):
            target = await self.session.get(Membership, (tenant_id, person.id))
            if (
                acting not in {"owner", "operator"}
                and target is not None
                and not may_manage(acting, target.role)
            ):
                raise AuthorizationDenied(_owner_only(target.role))
            if acting not in {"owner", "operator"}:
                # Adding them answers the invitation they already have, so its role counts too.
                for waiting in await self.session.scalars(
                    select(OrganisationInvite.role).where(
                        OrganisationInvite.tenant_id == tenant_id,
                        func.lower(OrganisationInvite.email_normalized).in_(
                            {email.lower(), (person.email or email).lower()}
                        ),
                        OrganisationInvite.status == "pending",
                    )
                ):
                    if not may_manage(acting, waiting):
                        raise AuthorizationDenied(_owner_only(waiting))
            await self.add_member(
                tenant_id,
                person.id,
                role,
                command_id,
                actor_person_id=actor_person_id,
                operator_reference=operator_reference,
                reason=operator_reference,
                http_intent=intent,
            )
            audit = await self._command_audit(tenant_id, command_id, "organisation.member_added")
            assert audit is not None
            return cast(dict[str, object], audit.payload["result"])
        if person is not None:
            target = await self.session.get(Membership, (tenant_id, person.id))
            if target is not None:
                if acting not in {"owner", "operator"} and not may_manage(acting, target.role):
                    raise AuthorizationDenied(_owner_only(target.role))
                if target.role == "owner" or (
                    target.status == "active" and target.ended_at is None
                ):
                    raise ResourceConflict("This person is already an organisation member.")
        pending = list(
            await self.session.scalars(
                select(OrganisationInvite)
                .where(
                    OrganisationInvite.tenant_id == tenant_id,
                    (
                        func.lower(OrganisationInvite.email_normalized) == email
                        if require_acceptance or operator_auto_join
                        else OrganisationInvite.email_normalized == email
                    ),
                    OrganisationInvite.status == "pending",
                )
                .order_by(OrganisationInvite.id)
            )
        )
        policies = await invitation_policies(self.session, pending)
        if any(not policies[item.id].expired(now) for item in pending):
            raise ResourceConflict("A pending invite already exists for this email.")
        for item in pending:
            item.status, item.closed_at = "revoked", now
            await self._audit(
                tenant_id,
                uuid5(item.id, "expiry"),
                "organisation.invite_expired",
                "organisation_invite",
                item.id,
                {"before": {"status": "pending"}, "after": {"status": "expired"}},
                "invitation_expired",
                actor_person_id=actor_person_id,
            )
        if pending:
            await self.session.flush()
        if acting != "operator":
            await self._ensure_seat_available(tenant_id)
        invite = OrganisationInvite(
            tenant_id=tenant_id,
            email_normalized=email,
            role=role,
            command_id=command_id,
            invited_by_person_id=actor_person_id,
            created_at=now,
        )
        self.session.add(invite)
        await self.session.flush()
        result = invite_row(invite)
        await self._audit(
            tenant_id,
            command_id,
            "organisation.member_invited",
            "organisation_invite",
            invite.id,
            {
                "http_intent": intent,
                "result": result,
                "before": None,
                "after": {"status": "pending"},
                **(
                    {
                        "invitation_policy": {
                            "schema": (
                                OPERATOR_INVITATION_POLICY_SCHEMA
                                if operator_auto_join
                                else INVITATION_POLICY_SCHEMA
                            ),
                            "explicit_acceptance": not operator_auto_join,
                            "expires_at": (now + INVITATION_LIFETIME).isoformat(),
                        }
                    }
                    if require_acceptance or operator_auto_join
                    else {}
                ),
            },
            operator_reference,
            actor_person_id=actor_person_id,
        )
        if require_acceptance or operator_auto_join:
            await enqueue_invitation_email(self.session, invite)
        return result

    async def accept_invite(
        self, invite_id: UUID, command_id: UUID, *, actor_person_id: UUID, once: bool = False
    ) -> dict[str, object]:
        person = await self.session.get(Person, actor_person_id)
        emails = [] if person is None else await verified_emails(self.session, person)
        if person is None or person.status != "active" or not emails:
            raise AuthorizationDenied("Verify your email before accepting an invitation.")
        # Discover only an invite bound to one of the person's verified addresses (main or
        # linked), never arbitrary IDs.
        invite = await self.session.scalar(
            select(OrganisationInvite).where(
                OrganisationInvite.id == invite_id,
                func.lower(OrganisationInvite.email_normalized).in_(emails),
            )
        )
        if invite is None:
            raise ResourceNotFound("Invitation not found.")
        if invite.status == "pending" and canonical(
            invite.email_normalized
        ) == await unchecked_main(self.session, person):
            raise AuthorizationDenied(
                "Confirm your email first: sign out, then sign in with an email code."
            )
        tenant_id = invite.tenant_id
        await self._organisation(tenant_id, lock=True)
        tenant = await self.session.scalar(
            select(Tenant).where(Tenant.id == tenant_id).with_for_update(read=True)
        )
        if tenant is None or tenant.status != "active":
            raise ResourceNotFound("Invitation not found.")
        intent = {
            "action": "accept_invite",
            "invite_id": str(invite_id),
            "actor_person_id": str(actor_person_id),
        }
        prior = await self._replay(tenant_id, command_id, intent)
        if prior is not None and once:
            raise ResourceConflict("Invitation already used.")
        if prior is not None:
            member = (await self._lock_members(tenant_id, actor_person_id)).get(actor_person_id)
            if member is None:
                raise ResourceConflict("This invitation has already been used.")
            # The acceptance audit stays historical; replay reports the live role
            # without restoring ended membership or rewriting the original result.
            return self._accepted_result(invite, member)
        invite = await self.session.scalar(
            select(OrganisationInvite)
            .where(OrganisationInvite.id == invite_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        assert invite is not None
        if once and invite.status != "pending":
            raise ResourceNotFound("Pending invitation not found.")
        if invite.status == "accepted" and invite.accepted_person_id == actor_person_id:
            member = (await self._lock_members(tenant_id, actor_person_id)).get(actor_person_id)
            if member is not None:
                result = self._accepted_result(invite, member)
                await self._audit(
                    tenant_id,
                    command_id,
                    "organisation.invite_acceptance_confirmed",
                    "organisation_invite",
                    invite_id,
                    {
                        "http_intent": intent,
                        "result": result,
                        "before": {"status": "accepted"},
                        "after": {"status": "accepted"},
                    },
                    "invite_already_accepted",
                    actor_person_id=actor_person_id,
                )
                return result
            raise ResourceConflict("This invitation has already been used.")
        if invite.status != "pending":
            raise ResourceNotFound("Pending invitation not found.")
        policy = (await invitation_policies(self.session, [invite]))[invite.id]
        now = datetime.now(UTC)
        if policy.expired(now):
            raise ResourceConflict("This invitation has expired. Ask for a new invitation.")
        # The pending invitation already reserves one seat; acceptance replaces it.
        await self._ensure_seat_available(tenant_id, extra=0)
        try:
            member = await self.session.scalar(
                select(Membership)
                .where(Membership.tenant_id == tenant_id, Membership.person_id == actor_person_id)
                .with_for_update(nowait=True)
                .execution_options(populate_existing=True)
            )
        except DBAPIError as error:
            if getattr(error.orig, "sqlstate", None) == "55P03":
                raise ResourceConflict("Membership is busy; retry with the same key.") from error
            raise
        if member is not None and member.status == "active" and member.ended_at is None:
            raise ResourceConflict("You are already an organisation member.")
        before = None if member is None else {"role": member.role, "status": member.status}
        if member is None:
            member = Membership(tenant_id=tenant_id, person_id=actor_person_id, role=invite.role)
            self.session.add(member)
        else:
            if member.role == "owner":
                raise ResourceConflict("An invitation cannot replace an organisation owner.")
            member.role, member.status, member.ended_at = invite.role, "active", None
            member.revision += 1
        invite.status, invite.closed_at, invite.accepted_person_id = (
            "accepted",
            now,
            actor_person_id,
        )
        await self.session.flush()
        result = self._accepted_result(invite, member)
        await self._audit(
            tenant_id,
            command_id,
            "organisation.member_joined",
            "organisation_membership",
            actor_person_id,
            {
                "http_intent": intent,
                "result": result,
                "invite_id": str(invite_id),
                "before": before,
                "after": {"role": member.role, "status": "active"},
            },
            "invite_accepted",
            actor_person_id=actor_person_id,
        )
        return result

    @staticmethod
    def _accepted_result(invite: OrganisationInvite, member: Membership) -> dict[str, object]:
        return {
            "invite_id": str(invite.id),
            "tenant_id": str(invite.tenant_id),
            "person_id": str(member.person_id),
            "role": member.role,
            "status": "accepted",
        }

    async def revoke_invite(
        self,
        tenant_id: UUID,
        invite_id: UUID,
        command_id: UUID,
        *,
        actor_person_id: UUID,
        operator_reference: str | None = None,
    ) -> None:
        acting = await self._acting(tenant_id, actor_person_id, operator_reference, {})
        if acting != "operator" and not can(acting, "members.manage"):
            raise AuthorizationDenied("Organisation administration is required.")
        prior = await self._command_audit(tenant_id, command_id, "organisation.invite_revoked")
        if prior is not None:
            if (
                prior.resource_id != str(invite_id)
                or prior.actor_person_id != actor_person_id
                or prior.reason != operator_reference
            ):
                raise OrganisationCommandConflict(
                    "Idempotency-Key already records a different request."
                )
            return
        await self._ensure_command_id_available(command_id, "organisation.invite_revoked")
        invite = await self.session.get(OrganisationInvite, invite_id)
        if invite is None or invite.tenant_id != tenant_id or invite.status != "pending":
            raise ResourceNotFound("Pending invite not found.")
        # Whoever takes an invite back must be allowed to give that role, as for sending it.
        if acting not in {"owner", "operator"} and not may_manage(acting, invite.role):
            raise AuthorizationDenied(_owner_only(invite.role))
        invite.status, invite.closed_at = "revoked", datetime.now(UTC)
        await self._audit(
            tenant_id,
            command_id,
            "organisation.invite_revoked",
            "organisation_invite",
            invite_id,
            {"before": {"status": "pending"}, "after": {"status": "revoked"}},
            operator_reference,
            actor_person_id=actor_person_id,
        )

    async def resend_invite(
        self,
        tenant_id: UUID,
        invite_id: UUID,
        command_id: UUID,
        *,
        actor_person_id: UUID,
    ) -> dict[str, object]:
        """Send a waiting or expired invite again (team audit B5, B5b, 8 Dec 2026).

        As the admin API's resend: the old invite is revoked and a new one, for the same
        email and role, is sent with a fresh 7-day link and email. A retry with the same
        Idempotency-Key returns the first answer. Whoever resends must be allowed to give
        that role, and the new invite needs a seat like any invite.
        """
        acting = await self._acting(tenant_id, actor_person_id, None, {})
        if not can(acting, "members.manage"):
            raise AuthorizationDenied("Organisation administration is required.")
        renewed = uuid5(command_id, "invite")
        invite = await self.session.get(OrganisationInvite, invite_id)
        if invite is None or invite.tenant_id != tenant_id:
            raise ResourceNotFound("Pending invite not found.")
        prior = await self._command_audit(tenant_id, renewed, "organisation.member_invited")
        if prior is not None:
            # A retry: the same key already revoked this invite and sent it again.
            revoked = await self._command_audit(
                tenant_id, uuid5(command_id, "revoke"), "organisation.invite_revoked"
            )
            sent = prior.payload.get("http_intent", {})
            same = (invite.email_normalized.lower(), invite.role)
            if (
                revoked is None
                or revoked.resource_id != str(invite_id)
                or (sent.get("email"), sent.get("role")) != same
            ):
                raise OrganisationCommandConflict(
                    "Idempotency-Key already records a different request."
                )
            return cast(dict[str, object], prior.payload["result"])
        if invite.status != "pending":
            raise ResourceNotFound("Pending invite not found.")
        if not may_manage(acting, invite.role):
            raise AuthorizationDenied(_owner_only(invite.role))
        email, role = invite.email_normalized, invite.role
        await self.revoke_invite(
            tenant_id, invite_id, uuid5(command_id, "revoke"), actor_person_id=actor_person_id
        )
        await self.session.flush()
        return await self.request_member(
            tenant_id,
            email,
            role,
            renewed,
            actor_person_id=actor_person_id,
            require_acceptance=True,
        )

    async def list_members(self, tenant_id: UUID) -> tuple[MemberResult, ...]:
        await self._organisation(tenant_id)
        rows = await self.session.execute(
            select(Membership, Person)
            .join(Person, Person.id == Membership.person_id)
            .where(Membership.tenant_id == tenant_id, Membership.role != "processing")
            .order_by(Person.email, Person.id)
        )
        return tuple(
            MemberResult(
                tenant_id, membership.person_id, person.email, membership.role, membership.status
            )
            for membership, person in rows
        )

    async def set_domains_attested(
        self,
        tenant_id: UUID,
        domains: list[str] | tuple[str, ...],
        auto_join: bool,
        operator_reference: str,
        command_id: UUID,
        *,
        actor_person_id: UUID | None = None,
        reason: str | None = None,
        verify_domain: Callable[[str, str], Awaitable[None]] | None = None,
    ) -> DomainSettingResult:
        operator_reference = _required_text(operator_reference, "operator reference", 160)
        normalized = tuple(sorted({_normalize_domain(domain) for domain in domains}))
        if type(auto_join) is not bool:
            raise OrganisationCommandError("auto_join must be a boolean")
        preverified: set[str] = set()
        if verify_domain is not None:
            actor = await self._actor(tenant_id, cast(UUID, actor_person_id), lock=False)
            if actor.role != MembershipRole.OWNER.value:
                raise AuthorizationDenied("Only an owner can set domains.")
            prior = await self.session.scalar(
                select(OrganisationDomainSetting).where(
                    OrganisationDomainSetting.command_id == command_id
                )
            )
            if prior is None:
                latest = await self._latest_domain_settings(tenant_id)
                before = set() if latest is None else set(latest.verified_domains)
                for org in await self.session.scalars(select(Organisation)):
                    if org.tenant_id != tenant_id:
                        other = await self._latest_domain_settings(org.tenant_id)
                        if other is not None and set(normalized).intersection(
                            other.verified_domains
                        ):
                            raise OrganisationDomainConflict(
                                "a domain is already verified by another organisation"
                            )
                organisation = await self._organisation(tenant_id)
                # No registry locks are held across external DNS requests.
                for domain in sorted(set(normalized) - before):
                    await verify_domain(domain, organisation.domain_verification_token)
                    preverified.add(domain)
        # Lock every registry row in one order so two domain changes cannot
        # concurrently claim the same JSON-backed domain.
        organisations = tuple(
            await self.session.scalars(
                select(Organisation).order_by(Organisation.tenant_id).with_for_update()
            )
        )
        if verify_domain is not None:
            # Product proof cannot use the operator bypass, including on replay.
            actor = await self._actor(tenant_id, cast(UUID, actor_person_id))
            if actor.role != MembershipRole.OWNER.value:
                raise AuthorizationDenied("Only an owner can set domains.")
        if tenant_id in self._protected_tenant_ids or tenant_id not in {
            row.tenant_id for row in organisations
        }:
            raise OrganisationCommandError("tenant is not an organisation or is protected")
        prior = await self.session.scalar(
            select(OrganisationDomainSetting).where(
                OrganisationDomainSetting.command_id == command_id
            )
        )
        if prior is not None:
            expected = (
                tuple(prior.verified_domains) == normalized
                and prior.auto_join is auto_join
                and prior.operator_reference == operator_reference
            )
            if prior.tenant_id != tenant_id or not expected:
                raise OrganisationCommandConflict(
                    "command ID already records a different domain intent"
                )
            audit = await self._command_audit(tenant_id, command_id, "organisation.domains_set")
            if audit is None or audit.payload.get("intent") != {
                "verified_domains": list(normalized),
                "auto_join": auto_join,
                "operator_reference": operator_reference,
            }:
                raise OrganisationCommandConflict(
                    "command ID already records a different domain intent"
                )
            return _domain_result(prior, replayed=True)

        await self._ensure_command_id_available(command_id, "organisation.domains_set")

        latest = await self._latest_domain_settings(tenant_id)
        before_domains = [] if latest is None else list(latest.verified_domains)
        for org in organisations:
            if org.tenant_id == tenant_id:
                continue
            other = await self._latest_domain_settings(org.tenant_id)
            if other is not None and set(normalized).intersection(other.verified_domains):
                raise OrganisationDomainConflict(
                    "a domain is already verified by another organisation"
                )
        newly_added = set(normalized) - set(before_domains)
        if verify_domain is not None and not newly_added.issubset(preverified):
            raise OrganisationDomainConflict("domains changed, retry")
        checked_at = datetime.now(UTC).isoformat()
        proof = {
            domain: {
                "method": "operator_attested" if verify_domain is None else "dns_txt",
                "checked_at": checked_at,
            }
            for domain in sorted(newly_added)
        }
        version = 1 if latest is None else latest.version + 1
        row = OrganisationDomainSetting(
            tenant_id=tenant_id,
            version=version,
            verified_domains=list(normalized),
            auto_join=auto_join,
            proof=proof,
            actor_person_id=actor_person_id,
            operator_reference=operator_reference,
            command_id=command_id,
        )
        self.session.add(row)
        await self.session.flush()
        await self._audit(
            tenant_id,
            command_id,
            "organisation.domains_set",
            "organisation_domain_settings",
            row.id,
            {
                "command_id": str(command_id),
                "intent": {
                    "verified_domains": list(normalized),
                    "auto_join": auto_join,
                    "operator_reference": operator_reference,
                },
                "before": {
                    "domains": before_domains,
                    "auto_join": None if latest is None else latest.auto_join,
                },
                "after": {"domains": list(normalized), "auto_join": auto_join},
            },
            reason,
            actor_person_id=actor_person_id,
        )
        return _domain_result(row)

    async def _organisation(self, tenant_id: UUID, *, lock: bool = False) -> Organisation:
        if tenant_id in self._protected_tenant_ids:
            raise OrganisationCommandError(
                "operations and public tenants cannot be managed as organisations"
            )
        statement = select(Organisation).where(Organisation.tenant_id == tenant_id)
        if lock:
            statement = statement.with_for_update()
        row = await self.session.scalar(statement)
        if row is None:
            raise OrganisationCommandError("tenant is not a registered organisation")
        return row

    async def _latest_domain_settings(self, tenant_id: UUID) -> OrganisationDomainSetting | None:
        return cast(
            OrganisationDomainSetting | None,
            await self.session.scalar(
                select(OrganisationDomainSetting)
                .where(OrganisationDomainSetting.tenant_id == tenant_id)
                .order_by(OrganisationDomainSetting.version.desc())
                .limit(1)
            ),
        )

    async def _creation_owner(self, tenant_id: UUID, command_id: UUID) -> Membership | None:
        audit = await self._command_audit(tenant_id, command_id, "organisation.created")
        if audit is None:
            return None
        owner_id = audit.payload.get("intent", {}).get("owner_person_id")
        if not owner_id:
            return None
        try:
            person_id = UUID(owner_id)
        except (ValueError, TypeError):
            return None
        return await self.session.get(Membership, (tenant_id, person_id))

    async def _command_audit(
        self, tenant_id: UUID, command_id: UUID, action: str
    ) -> AuditEvent | None:
        conflicting_audit = await self.session.scalar(
            select(AuditEvent).where(
                AuditEvent.request_id == str(command_id),
                or_(AuditEvent.tenant_id != tenant_id, AuditEvent.action != action),
            )
        )
        if conflicting_audit is not None:
            return None
        return cast(
            AuditEvent | None,
            await self.session.scalar(
                select(AuditEvent).where(
                    AuditEvent.tenant_id == tenant_id,
                    AuditEvent.request_id == str(command_id),
                    AuditEvent.action == action,
                )
            ),
        )

    async def _ensure_command_id_available(self, command_id: UUID, action: str) -> None:
        prior = await self.session.scalar(
            select(AuditEvent).where(AuditEvent.request_id == str(command_id)).limit(1)
        )
        if prior is not None:
            raise OrganisationCommandConflict(
                f"command ID already records a command and cannot be used for {action}"
            )

    async def _audit(
        self,
        tenant_id: UUID,
        command_id: UUID,
        action: str,
        resource_type: str,
        resource_id: UUID,
        payload: dict[str, object],
        reason: str | None,
        *,
        actor_person_id: UUID | None = None,
    ) -> AuditEvent:
        return await append_audit_event(
            self.session,
            tenant_id=tenant_id,
            actor_person_id=actor_person_id,
            actor_type="person" if actor_person_id else "operator",
            action=action,
            resource_type=resource_type,
            resource_id=resource_id,
            payload=payload,
            reason=reason,
            request_id=str(command_id),
        )


def _ids(people: Iterable[UUID]) -> list[str]:
    return [str(person) for person in people]


def _told(tenant_id: UUID, people: Iterable[UUID]) -> dict[str, object]:
    """Who is emailed about a change of owners (owners_email.py checks each mail by it)."""
    return {"owners_told": {str(tenant_id): sorted(_ids(people))}}


def _display(person: Person) -> str:
    return (person.display_name or person.first_name or "This person").strip()


def _same_name(typed: str, name: str) -> bool:
    """Typed as shown, ignoring case and extra spaces."""
    return " ".join(typed.split()).casefold() == " ".join(name.split()).casefold()


def _domain_result(
    row: OrganisationDomainSetting, *, replayed: bool = False
) -> DomainSettingResult:
    return DomainSettingResult(
        row.tenant_id,
        row.version,
        tuple(row.verified_domains),
        row.auto_join,
        dict(row.proof),
        replayed,
    )


def _required_text(value: str, field: str, maximum: int) -> str:
    normalized = value.strip()
    if not normalized or len(normalized) > maximum or any(ord(char) < 32 for char in normalized):
        raise OrganisationCommandError(f"{field} must contain 1 to {maximum} printable characters")
    return normalized


_NO_OWNER = "organisation must have an active owner"

_ROLE_WORDS = {
    "owner": "an owner",
    "admin": "an Admin",
    "manager": "a Sales manager",
    "member": "a Seller",
    "viewer": "a Viewer",
    "finance": "Finance",
}


def _owner_only(*roles: str) -> str:
    """Why an admin was refused, naming the role only an owner gives or takes."""
    kept = next((role for role in roles if role in {"admin", "finance"}), roles[0])
    return (
        f"Only an owner can give or change {_ROLE_WORDS.get(kept, 'that role')}. "
        "Admins manage Sales managers, Sellers and Viewers."
    )


def _member_role(value: str) -> str:
    normalized = value.strip().lower()
    if normalized not in ASSIGNABLE_ROLES:
        raise OrganisationCommandError(
            "member role must be admin, manager, member, viewer or finance"
        )
    return normalized


def _normalize_domain(value: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise OrganisationCommandError("domain is required")
    try:
        domain = value.strip().rstrip(".").encode("idna").decode("ascii").lower()
    except UnicodeError as exc:
        raise OrganisationCommandError("domain is invalid") from exc
    labels = domain.split(".")
    if (
        len(domain) > 253
        or len(labels) < 2
        or any(not _DOMAIN_LABEL.fullmatch(label) for label in labels)
    ):
        raise OrganisationCommandError("domain is invalid")
    if any(domain == free or domain.endswith(f".{free}") for free in _FREE_EMAIL_DOMAINS):
        raise OrganisationDomainConflict("freemail domains cannot be verified")
    return domain


def _tenant_slug(name: str, tenant_id: UUID) -> str:
    ascii_name = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    stem = re.sub(r"[^a-z0-9]+", "-", ascii_name).strip("-")[:30].strip("-") or "organisation"
    # Fit the tenant's 63-character column and bind uniqueness to its immutable ID.
    return f"{stem}-{tenant_id.hex}"
