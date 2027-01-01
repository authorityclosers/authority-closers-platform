"""Production async identity commands with a caller-owned transaction.

Every public command requires ``async with session.begin()`` at its call site.
The application never commits or rolls back the supplied :class:`AsyncSession`.
Canonical authorization rows are locked in the stable order person -> session
-> tenant -> membership so revocation and context selection are serializable at
the identity boundary.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from typing import Protocol
from uuid import UUID, uuid4

from sqlalchemy import exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import SessionTransactionOrigin

from ac_platform.identity.models import (
    CompanyLogin,
    DeletionRequestStatus,
    PasswordCredential,
    Person,
    PersonEmail,
    PersonStatus,
    ProviderIdentity,
    SessionAudience,
)
from ac_platform.identity.person_emails import mark_used, owner_of
from ac_platform.identity.repositories import (
    AsyncSqlAlchemyIdentityRepository,
    _person_snapshot,
)
from ac_platform.identity.sales_xray_profile import erase_sales_xray_profile
from ac_platform.identity.services import (
    AccountClosedError,
    AccountUnavailableError,
    AmbiguousProviderIdentityError,
    AuthenticationReplayError,
    CompanyScope,
    ConflictingProviderIdentityError,
    DeletionRequestRaceError,
    DeletionRequestSnapshot,
    DeletionRequestStateError,
    IdentityConcurrencyError,
    IdentityResolutionError,
    IdentityServiceError,
    InvalidProviderAssertionError,
    InvalidSessionTokenError,
    IssuedProviderAuthorization,
    IssuedSession,
    PersonSnapshot,
    ProviderAuthorizationType,
    ProviderConsentVersionConflictError,
    ProviderIdentityNotLinkedError,
    ProviderIdentityRaceError,
    ProviderIdentitySnapshot,
    SessionExpiredError,
    SessionMetadata,
    SessionNotFoundError,
    SessionRevokedError,
    StoredSession,
    TenantScopeDeniedError,
    ValidatedProviderAssertion,
    VerifiedProviderAssertion,
    build_provider_authorization,
    require_verified_person,
    validate_provider_authorization_callback,
)
from ac_platform.kernel.authz import ActorContext
from ac_platform.tenancy.models import (
    Membership,
    MembershipRole,
    MembershipStatus,
    Organisation,
    Tenant,
    TenantStatus,
)
from ac_platform.tenancy.services import SUPPORTED_CONTEXT_ROLES


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _now(value: datetime | None) -> datetime:
    return _as_utc(value or datetime.now(UTC))


def _optional_text(value: str | None, field_name: str, maximum: int) -> str | None:
    if value is None:
        return None
    normalized = value.strip()
    if not normalized:
        raise ValueError(f"{field_name} must not be blank when supplied")
    if len(normalized) > maximum:
        raise ValueError(f"{field_name} must be at most {maximum} characters")
    return normalized


class ProviderEmailInUseError(IdentityServiceError):
    """A new provider identity's email belongs to an account it may not be linked to.

    ``person_id`` is that account and ``reason`` says why (for the refusal's audit
    event only; the person signing in is never told which kind of account it is).
    """

    def __init__(
        self,
        message: str,
        *,
        person_id: UUID | None = None,
        reason: str = "not_linkable",
    ) -> None:
        super().__init__(message)
        self.person_id = person_id
        self.reason = reason


async def has_platform_staff_membership(session: AsyncSession, person_id: UUID) -> bool:
    """Support, admin or owner outside customer organisations: platform staff.

    The same rule keeps email sign-in codes away from these accounts
    (identity/email_login.py); a provider's email alone never opens them either.
    """

    staff_person_id = await session.scalar(
        select(Membership.person_id)
        .where(
            Membership.person_id == person_id,
            Membership.status == MembershipStatus.ACTIVE.value,
            Membership.role.in_(
                (
                    MembershipRole.SUPPORT.value,
                    MembershipRole.ADMIN.value,
                    MembershipRole.OWNER.value,
                )
            ),
            Membership.tenant_id.not_in(select(Organisation.tenant_id)),
        )
        .limit(1)
    )
    return staff_person_id is not None


class ProductionTransactionRequiredError(IdentityServiceError):
    """A production command was called without an explicit outer transaction."""


class AccountDeletionPrivacyHook(Protocol):
    """Optional same-transaction privacy hook for disposable data planes."""

    async def apply(
        self,
        session: AsyncSession,
        *,
        deletion_request_id: UUID,
        person_id: UUID,
        tenant_id: UUID | None,
        now: datetime,
    ) -> object:
        """Apply an explicitly composed account-deletion privacy action."""


async def _drain_account_deletion_hook(
    hook: AccountDeletionPrivacyHook,
    session: AsyncSession,
    *,
    deletion_request_id: UUID,
    person_id: UUID,
    tenant_id: UUID | None,
    now: datetime,
) -> bool:
    """Drain available privacy batches, or report a durable continuation."""

    result = await hook.apply(
        session,
        deletion_request_id=deletion_request_id,
        person_id=person_id,
        tenant_id=tenant_id,
        now=now,
    )
    while bool(getattr(result, "has_more", False)):
        next_result = await hook.apply(
            session,
            deletion_request_id=deletion_request_id,
            person_id=person_id,
            tenant_id=tenant_id,
            now=now,
        )
        if not bool(getattr(next_result, "has_more", False)):
            return True
        # ``already_anonymized`` is not progress.  A zero-mutating pass with
        # more pending rows is the locked/unavailable continuation case.
        progress = int(getattr(next_result, "purged", 0)) + int(
            getattr(next_result, "anonymized", 0)
        )
        if progress == 0:
            return False
        result = next_result
    return True


@dataclass(frozen=True, slots=True)
class LeftWorkspace:
    """A workspace a session still names after the person's membership of it ended."""

    tenant_id: UUID
    name: str


@dataclass(frozen=True, slots=True)
class ResolvedActorContext:
    """Server-owned actor plus the revisions used to authorize this transaction."""

    actor: ActorContext
    membership_role: str | None
    person_revision: int
    session_revision: int
    tenant_revision: int | None = None
    membership_revision: int | None = None
    # Set when the session names a workspace the person is no longer in; the
    # request is then answered without a workspace (see _selected_scope).
    left_workspace: LeftWorkspace | None = None
    company: CompanyScope | None = None
    companies: frozenset[UUID] | None = None


@dataclass(frozen=True, slots=True)
class RegisteredIdentity:
    """Canonical person and one-time session returned after verified registration."""

    person: PersonSnapshot
    session: IssuedSession
    consent_changed: bool = False
    previous_consent_version: str | None = None
    previous_consented_at: datetime | None = None
    # True when this provider identity was just linked to an existing account
    # because its verified email matched (``link_existing_email=True``).
    linked_by_email: bool = False


class AsyncIdentityApplication:
    """Transaction-scoped production commands for identity and tenant context."""

    def __init__(
        self,
        session: AsyncSession,
        *,
        token_pepper: bytes | str,
        session_ttl: timedelta = timedelta(days=30),
        token_length_bytes: int = 32,
        account_deletion_hook: AccountDeletionPrivacyHook | None = None,
    ) -> None:
        if isinstance(token_pepper, str):
            token_pepper = token_pepper.encode("utf-8")
        if len(token_pepper) < 32:
            raise ValueError("production token_pepper must contain at least 32 bytes")
        if session_ttl <= timedelta(0):
            raise ValueError("session_ttl must be positive")
        if token_length_bytes < 32:
            raise ValueError("opaque session tokens must contain at least 32 random bytes")
        self._session = session
        self._repository = AsyncSqlAlchemyIdentityRepository(session)
        self._token_pepper = token_pepper
        self._session_ttl = session_ttl
        self._token_length_bytes = token_length_bytes
        self._account_deletion_hook = account_deletion_hook

    async def begin_provider_authorization(
        self,
        authorization_type: ProviderAuthorizationType,
        audience: str,
        *,
        person_id: UUID | None = None,
        now: datetime | None = None,
        expires_in: timedelta = timedelta(minutes=10),
    ) -> IssuedProviderAuthorization:
        """Issue and persist callback state before the HTTP adapter redirects."""

        self._require_transaction()
        transaction, issued = build_provider_authorization(
            authorization_type=authorization_type,
            audience=audience,
            issued_at=_now(now),
            expires_in=expires_in,
            person_id=person_id,
        )
        await self._repository.save_provider_authorization_transaction(transaction)
        return issued

    @property
    def repository(self) -> AsyncSqlAlchemyIdentityRepository:
        return self._repository

    def _require_transaction(self) -> None:
        transaction = self._session.get_transaction()
        sync_transaction = None if transaction is None else transaction.sync_transaction
        if (
            sync_transaction is None
            or sync_transaction.origin is not SessionTransactionOrigin.BEGIN
        ):
            raise ProductionTransactionRequiredError(
                "identity commands require an explicit caller-owned AsyncSession transaction"
            )

    def _token_hash(self, token: str) -> bytes:
        if (
            len(token) < 40
            or len(token) > 512
            or not token.isascii()
            or any(character.isspace() for character in token)
        ):
            raise InvalidSessionTokenError("session token is invalid")
        # Previous applications must never resolve a restricted token as an account.
        material = token.encode("ascii")
        if token.startswith("sxc_phone_"):
            material = b"company\x00" + material
        return hmac.new(self._token_pepper, material, hashlib.sha256).digest()

    @staticmethod
    def _metadata(session: StoredSession) -> SessionMetadata:
        return SessionMetadata(
            id=session.id,
            person_id=session.person_id,
            created_at=session.created_at,
            expires_at=session.expires_at,
            last_seen_at=session.last_seen_at,
            revoked_at=session.revoked_at,
            revocation_reason=session.revocation_reason,
            user_agent=session.user_agent,
            ip_address=session.ip_address,
            audience=session.audience,
            selected_tenant_id=session.selected_tenant_id,
            revision=session.revision,
        )

    @staticmethod
    def _validate_session_state(session: StoredSession, current_time: datetime) -> None:
        if session.revoked_at is not None:
            raise SessionRevokedError("session has been revoked")
        if session.expires_at <= current_time:
            raise SessionExpiredError("session has expired")

    async def _lock_person(
        self,
        person_id: UUID,
        *,
        require_active: bool = True,
        require_email: bool = True,
        provider_email: str | None = None,
    ) -> PersonSnapshot:
        person = await self._repository.get_person_for_update(person_id)
        if person is None:
            raise IdentityResolutionError("canonical person does not exist")
        if require_active and person.status != PersonStatus.ACTIVE.value:
            raise AccountUnavailableError("suspended or deleted accounts cannot authenticate")
        if require_email:
            require_verified_person(person, provider_email=provider_email)
        return person

    async def _lock_authenticated_session(
        self,
        token: str,
        *,
        current_time: datetime,
        expected_audience: SessionAudience = SessionAudience.ACCOUNT,
        allow_company: bool = False,
    ) -> tuple[PersonSnapshot, StoredSession]:
        token_hash = self._token_hash(token)
        candidate = await self._repository.find_session_by_token_hash(token_hash)
        if candidate is None:
            raise InvalidSessionTokenError("session token is invalid")
        # Person first is the global lock order. Re-read and lock the session
        # afterwards so revocation cannot be overwritten by a stale candidate.
        person = await self._lock_person(
            candidate.person_id,
            require_email=not (candidate.company and candidate.company.login_id),
        )
        session = await self._repository.get_session_for_update(candidate.id)
        if (
            session is None
            or session.person_id != person.id
            or not hmac.compare_digest(session.token_hash, token_hash)
            or session.audience != expected_audience.value
            or (
                expected_audience is SessionAudience.REVIEWER
                and session.selected_tenant_id is not None
            )
        ):
            raise InvalidSessionTokenError("session token is invalid")
        self._validate_session_state(session, current_time)
        if session.company and session.company.login_id and not allow_company:
            raise InvalidSessionTokenError("Sign in with your account.")
        return person, session

    async def _lock_authenticated_session_and_target(
        self,
        token: str,
        target_session_id: UUID,
        *,
        current_time: datetime,
        expected_audience: SessionAudience = SessionAudience.ACCOUNT,
    ) -> tuple[PersonSnapshot, StoredSession, StoredSession]:
        """Lock actor and target sessions in one deterministic session-id order."""

        token_hash = self._token_hash(token)
        candidate = await self._repository.find_session_by_token_hash(token_hash)
        if candidate is None:
            raise InvalidSessionTokenError("session token is invalid")
        person = await self._lock_person(
            candidate.person_id,
            require_email=not (candidate.company and candidate.company.login_id),
        )
        locked = {
            session.id: session
            for session in await self._repository.get_sessions_for_update(
                (candidate.id, target_session_id)
            )
        }
        actor_session = locked.get(candidate.id)
        if (
            actor_session is None
            or actor_session.person_id != person.id
            or not hmac.compare_digest(actor_session.token_hash, token_hash)
            or actor_session.audience != expected_audience.value
            or (
                expected_audience is SessionAudience.REVIEWER
                and actor_session.selected_tenant_id is not None
            )
        ):
            raise InvalidSessionTokenError("session token is invalid")
        self._validate_session_state(actor_session, current_time)
        if actor_session.company and actor_session.id != target_session_id:
            raise SessionNotFoundError("session does not exist")
        target = locked.get(target_session_id)
        if target is None or target.person_id != person.id:
            raise SessionNotFoundError("session does not exist")
        return person, actor_session, target

    async def _lock_active_membership(
        self,
        person_id: UUID,
        tenant_id: UUID,
    ) -> tuple[Tenant, Membership]:
        tenant = await self._session.scalar(
            select(Tenant).where(Tenant.id == tenant_id).with_for_update(read=True)
        )
        if tenant is None or tenant.status != TenantStatus.ACTIVE.value:
            raise TenantScopeDeniedError("tenant is unavailable")
        membership = await self._session.scalar(
            select(Membership)
            .where(
                Membership.tenant_id == tenant_id,
                Membership.person_id == person_id,
            )
            .with_for_update(read=True)
        )
        if (
            membership is None
            or membership.status != MembershipStatus.ACTIVE.value
            or membership.ended_at is not None
            or membership.role not in SUPPORTED_CONTEXT_ROLES
        ):
            raise TenantScopeDeniedError("person has no active supported membership")
        return tenant, membership

    async def _selected_scope(
        self,
        person_id: UUID,
        tenant_id: UUID,
    ) -> tuple[Tenant | None, Membership | None, LeftWorkspace | None]:
        """The session's workspace, or the one it names after the person left it.

        Ending a membership (a removal, or an owner-approved organisation deletion)
        leaves the person's sessions naming that workspace. Their next request is
        answered without a workspace instead of refused, and names the one left, so
        the app lands on another workspace or its picker with a calm note
        (orchestrator, 1 Nov 2026). It never answers inside a workspace the session
        did not name: choosing one stays with select_tenant, which still refuses
        the workspace left.
        """

        try:
            tenant, membership = await self._lock_active_membership(person_id, tenant_id)
        except TenantScopeDeniedError:
            name = await self._session.scalar(select(Tenant.name).where(Tenant.id == tenant_id))
            return None, None, LeftWorkspace(tenant_id=tenant_id, name=name or "")
        return tenant, membership, None

    @staticmethod
    def _resolved_actor(
        person: PersonSnapshot,
        session: StoredSession,
        *,
        tenant: Tenant | None = None,
        membership: Membership | None = None,
        left_workspace: LeftWorkspace | None = None,
    ) -> ResolvedActorContext:
        if session.company and (left_workspace or (session.company.login_id and not tenant)):
            raise InvalidSessionTokenError("Company access ended.")
        tenant_id = None if tenant is None else tenant.id
        return ResolvedActorContext(
            actor=ActorContext(
                person_id=person.id,
                session_id=session.id,
                tenant_id=tenant_id,
            ),
            membership_role=None if membership is None else membership.role,
            person_revision=person.revision,
            session_revision=session.revision,
            tenant_revision=None if tenant is None else tenant.revision,
            membership_revision=None if membership is None else membership.revision,
            left_workspace=left_workspace,
            company=session.company,
        )

    async def company_context(
        self, resolved: ResolvedActorContext, *, excluded: set[UUID | None]
    ) -> ResolvedActorContext:
        """Project an existing account session into its current organisations.

        The learner session and memberships are untouched. A sole company is
        resolved under the same lifecycle fences as a selected tenant, even
        when the phone still has a previous choice. Never guess among several.
        """
        self._require_transaction()
        actor = resolved.actor
        allowed = frozenset(
            tenant_id
            for tenant_id, _, _ in await self._repository.list_active_organisations(actor.person_id)
            if tenant_id not in excluded
        )
        if actor.tenant_id in allowed:
            return replace(resolved, companies=allowed)
        tenant, membership = None, None
        left = resolved.left_workspace
        # The page confirms a change from one company to another.
        if len(allowed) == 1 and (left is None or left.tenant_id in excluded):
            tenant, membership, _ = await self._selected_scope(actor.person_id, next(iter(allowed)))
        return replace(
            resolved,
            companies=allowed,
            actor=replace(
                actor,
                tenant_id=tenant.id if tenant else None,
                permissions=frozenset(),
                company_projection=(actor.tenant_id, tenant.id) if tenant else None,
            ),
            tenant_revision=tenant.revision if tenant else None,
            membership_role=membership.role if membership else None,
            membership_revision=membership.revision if membership else None,
            left_workspace=left if left and left.tenant_id not in excluded else None,
        )

    async def resolve_actor(
        self,
        token: str,
        *,
        require_tenant: bool = False,
        expected_audience: SessionAudience = SessionAudience.ACCOUNT,
        now: datetime | None = None,
    ) -> ResolvedActorContext:
        """Resolve and lock the complete server-owned actor for this transaction."""

        self._require_transaction()
        current_time = _now(now)
        person, session = await self._lock_authenticated_session(
            token,
            current_time=current_time,
            allow_company=True,
            expected_audience=expected_audience,
        )
        tenant: Tenant | None = None
        membership: Membership | None = None
        left: LeftWorkspace | None = None
        if session.selected_tenant_id is not None:
            tenant, membership, left = await self._selected_scope(
                person.id,
                session.selected_tenant_id,
            )
        if tenant is None and require_tenant:
            raise TenantScopeDeniedError("an explicit active tenant context is required")
        updated = replace(
            session,
            last_seen_at=current_time,
            revision=session.revision + 1,
        )
        await self._repository.save_session(updated)
        return self._resolved_actor(
            person,
            updated,
            tenant=tenant,
            membership=membership,
            left_workspace=left,
        )

    async def resolve_actor_read_only(
        self,
        token: str,
        *,
        require_tenant: bool = False,
        expected_audience: SessionAudience = SessionAudience.ACCOUNT,
        now: datetime | None = None,
    ) -> ResolvedActorContext:
        """Resolve an actor without updating session activity or taking write locks.

        Read-only surfaces use this while a long-lived source response retains
        shared identity/recording fences.  This method takes shared Person,
        Session, Tenant and Membership locks in the canonical order before
        returning the actor; it avoids the normal authentication write that
        advances ``last_seen_at``.
        """

        self._require_transaction()
        current_time = _now(now)
        token_hash = self._token_hash(token)
        candidate = await self._repository.find_session_by_token_hash(token_hash)
        if candidate is None:
            raise InvalidSessionTokenError("session token is invalid")
        # Preserve the canonical Person -> Session lock order used by all
        # identity mutations.  Plain reads here would allow revocation or
        # deletion to race with the later membership check.
        person = await self._repository.get_person_for_share(candidate.person_id)
        if person is None:
            raise IdentityResolutionError("canonical person does not exist")
        if person.status != PersonStatus.ACTIVE.value:
            raise AccountUnavailableError("suspended or deleted accounts cannot authenticate")
        if not (candidate.company and candidate.company.login_id):
            require_verified_person(person)
        session = await self._repository.get_session_for_share(candidate.id)
        if (
            session is None
            or session.person_id != person.id
            or not hmac.compare_digest(session.token_hash, token_hash)
            or session.audience != expected_audience.value
            or (
                expected_audience is SessionAudience.REVIEWER
                and session.selected_tenant_id is not None
            )
        ):
            raise InvalidSessionTokenError("session token is invalid")
        self._validate_session_state(session, current_time)
        tenant: Tenant | None = None
        membership: Membership | None = None
        left: LeftWorkspace | None = None
        if session.selected_tenant_id is not None:
            tenant, membership, left = await self._selected_scope(
                person.id, session.selected_tenant_id
            )
        if tenant is None and require_tenant:
            raise TenantScopeDeniedError("an explicit active tenant context is required")
        return self._resolved_actor(
            person,
            session,
            tenant=tenant,
            membership=membership,
            left_workspace=left,
        )

    async def select_tenant(
        self,
        token: str,
        tenant_id: UUID,
        *,
        now: datetime | None = None,
    ) -> ResolvedActorContext:
        """Select a tenant while shared locks fence lifecycle mutation."""

        self._require_transaction()
        current_time = _now(now)
        person, session = await self._lock_authenticated_session(
            token,
            current_time=current_time,
            allow_company=True,
        )
        if session.company and (
            (session.company.login_id and tenant_id != session.selected_tenant_id)
            or await self._session.get(Organisation, tenant_id) is None
        ):
            raise TenantScopeDeniedError("Choose a current company.")
        tenant, membership = await self._lock_active_membership(person.id, tenant_id)
        updated = replace(
            session,
            selected_tenant_id=tenant.id,
            last_seen_at=current_time,
            revision=session.revision + 1,
        )
        await self._repository.save_session(updated)
        return self._resolved_actor(
            person,
            updated,
            tenant=tenant,
            membership=membership,
        )

    async def revoke_self(
        self,
        token: str,
        session_id: UUID,
        *,
        expected_audience: SessionAudience = SessionAudience.ACCOUNT,
        reason: str | None = None,
        now: datetime | None = None,
    ) -> SessionMetadata:
        """Revoke one session belonging to the person authenticated by ``token``."""

        self._require_transaction()
        current_time = _now(now)
        _, _, target = await self._lock_authenticated_session_and_target(
            token,
            session_id,
            current_time=current_time,
            expected_audience=expected_audience,
        )
        if target.revoked_at is not None:
            return self._metadata(target)
        revoked = replace(
            target,
            revoked_at=current_time,
            revocation_reason=_optional_text(reason, "reason", 200),
            revision=target.revision + 1,
        )
        await self._repository.save_session(revoked)
        return self._metadata(revoked)

    async def _issue_session(
        self,
        person: PersonSnapshot,
        *,
        current_time: datetime,
        user_agent: str | None,
        ip_address: str | None,
        audience: SessionAudience = SessionAudience.ACCOUNT,
        auto_select_tenant: bool = True,
        company: CompanyScope | None = None,
        company_tenant: UUID | None = None,
    ) -> IssuedSession:
        # Every sign-in ends here. Settings -> Security -> Delete account closes the
        # account while its deletion request is open (close_account), so no way in
        # opens it again; only the deletion process can cancel the request.
        if await self._repository.find_open_deletion_request(person.id) is not None:
            raise AccountClosedError("the account was closed by its deletion request")
        token = secrets.token_urlsafe(self._token_length_bytes)
        selected_tenant_id = (
            None
            if audience is SessionAudience.REVIEWER or not auto_select_tenant
            else await self._repository.get_sole_active_tenant_id(person.id)
        )
        if company:
            token = "sxc_phone_" + token
            selected_tenant_id = company_tenant
        stored = StoredSession(
            company=company,
            id=uuid4(),
            person_id=person.id,
            token_hash=self._token_hash(token),
            created_at=current_time,
            expires_at=current_time + self._session_ttl,
            user_agent=_optional_text(user_agent, "user_agent", 512),
            ip_address=_optional_text(ip_address, "ip_address", 64),
            audience=audience.value,
            selected_tenant_id=selected_tenant_id,
        )
        await self._repository.save_session(stored)
        return IssuedSession(token=token, metadata=self._metadata(stored))

    async def issue_company_session(
        self,
        person_id: UUID,
        company: CompanyScope,
        *,
        tenant_id: UUID | None,
        user_agent: str | None,
        ip_address: str | None,
    ) -> IssuedSession:
        """Only for an authenticated login. Never create a general account session."""
        self._require_transaction()
        person = await self._lock_person(person_id, require_email=company.login_id is None)
        if company.login_id and not tenant_id:
            raise TenantScopeDeniedError("Company login requires a company.")
        if tenant_id:
            await self._lock_active_membership(person_id, tenant_id)
        return await self._issue_session(
            person,
            current_time=_now(None),
            user_agent=user_agent,
            ip_address=ip_address,
            auto_select_tenant=False,
            company=company,
            company_tenant=tenant_id,
        )

    async def issue_authenticated_session(
        self,
        person_id: UUID,
        *,
        user_agent: str | None = None,
        ip_address: str | None = None,
        now: datetime | None = None,
        auto_select_tenant: bool = True,
    ) -> IssuedSession:
        """Issue a session only after the canonical person is reloaded and verified.

        Bridges can defer tenant selection until their own admission checks pass.
        """

        self._require_transaction()
        current_time = _now(now)
        person = await self._lock_person(person_id, require_active=True, require_email=True)
        return await self._issue_session(
            person,
            current_time=current_time,
            user_agent=user_agent,
            ip_address=ip_address,
            auto_select_tenant=auto_select_tenant,
        )

    async def issue_reviewer_session(
        self,
        person_id: UUID,
        *,
        user_agent: str | None = None,
        ip_address: str | None = None,
        now: datetime | None = None,
    ) -> IssuedSession:
        """Issue an unscoped session for a separately admitted reviewer surface."""

        self._require_transaction()
        current_time = _now(now)
        person = await self._lock_person(person_id, require_active=True, require_email=True)
        return await self._issue_session(
            person,
            current_time=current_time,
            user_agent=user_agent,
            ip_address=ip_address,
            audience=SessionAudience.REVIEWER,
        )

    async def _validate_authorization_transaction(
        self,
        transaction_id: UUID,
        assertion: VerifiedProviderAssertion,
        *,
        expected_authorization_type: ProviderAuthorizationType,
        pkce_verifier: str,
        expected_person_id: UUID | None,
        current_time: datetime,
    ) -> ValidatedProviderAssertion:
        transaction = await self._repository.get_provider_authorization_transaction_for_update(
            transaction_id
        )
        if transaction is None:
            raise InvalidProviderAssertionError("provider authorization transaction does not exist")
        if expected_person_id is not None and transaction.person_id != expected_person_id:
            raise TenantScopeDeniedError(
                "provider authorization transaction is not bound to this person"
            )
        validated = validate_provider_authorization_callback(
            transaction,
            assertion,
            expected_authorization_type=expected_authorization_type,
            pkce_verifier=pkce_verifier,
            now=current_time,
        )
        return validated

    async def _consume_authorization_callback(
        self,
        transaction_id: UUID,
        validated: ValidatedProviderAssertion,
        *,
        current_time: datetime,
    ) -> None:
        if not await self._repository.consume_provider_authorization_transaction(
            transaction_id, consumed_at=current_time
        ):
            raise AuthenticationReplayError("provider authorization transaction was replayed")
        if not await self._repository.consume_replay_key(
            validated.replay_key,
            consumed_at=current_time,
            expires_at=current_time + self._session_ttl,
        ):
            raise AuthenticationReplayError("provider assertion was replayed")

    async def _lock_provider_key(
        self,
        validated: ValidatedProviderAssertion,
    ) -> tuple[ProviderIdentitySnapshot, ...]:
        matches = tuple(
            await self._repository.find_provider_identities_for_update(
                validated.issuer,
                validated.subject,
            )
        )
        if len(matches) > 1:
            raise AmbiguousProviderIdentityError("provider key resolves to multiple identities")
        return matches

    async def _link_provider_key(
        self,
        person: PersonSnapshot,
        validated: ValidatedProviderAssertion,
        *,
        current_time: datetime,
    ) -> ProviderIdentitySnapshot:
        matches = await self._lock_provider_key(validated)
        if matches:
            existing = matches[0]
            if existing.person_id != person.id:
                raise ConflictingProviderIdentityError(
                    "provider key is already linked to another person"
                )
            return existing
        identity = ProviderIdentitySnapshot(
            id=uuid4(),
            person_id=person.id,
            issuer=validated.issuer,
            subject=validated.subject,
            created_at=current_time,
            email=validated.email,
        )
        try:
            await self._repository.save_provider_identity(identity)
        except ProviderIdentityRaceError:
            canonical = await self._lock_provider_key(validated)
            if not canonical:
                raise IdentityConcurrencyError(
                    "provider link raced but its canonical row was unavailable"
                ) from None
            existing = canonical[0]
            if existing.person_id != person.id:
                raise ConflictingProviderIdentityError(
                    "provider key is already linked to another person"
                ) from None
            return existing
        return identity

    async def register_verified_provider(
        self,
        transaction_id: UUID,
        assertion: VerifiedProviderAssertion,
        *,
        pkce_verifier: str,
        consent_version: str,
        allow_consent_supersession: bool = False,
        display_name: str | None = None,
        user_agent: str | None = None,
        ip_address: str | None = None,
        now: datetime | None = None,
        link_existing_email: bool | None = None,
    ) -> RegisteredIdentity:
        """Create or consent-upgrade a provider identity and issue a session atomically.

        ``link_existing_email`` decides what happens when a provider identity seen for
        the first time carries the email of an existing account:

        - ``None`` (the default): no lookup; creating the account fails on the
          unique email, as it always did.
        - ``True``: link the provider identity to that account and sign in, but only
          when the account is active, its own email is verified and it is not
          platform staff. Otherwise :class:`ProviderEmailInUseError`.
        - ``False``: never link (a provider that does not assert email
          verification); :class:`ProviderEmailInUseError`.
        """

        self._require_transaction()
        current_time = _now(now)
        normalized_consent_version = consent_version.strip()
        if not 1 <= len(normalized_consent_version) <= 64:
            raise ValueError("consent_version must contain 1 to 64 characters")
        validated = await self._validate_authorization_transaction(
            transaction_id,
            assertion,
            expected_authorization_type=ProviderAuthorizationType.REGISTER,
            pkce_verifier=pkce_verifier,
            expected_person_id=None,
            current_time=current_time,
        )
        unlocked = tuple(
            await self._repository.find_provider_identities(
                validated.issuer,
                validated.subject,
            )
        )
        if len(unlocked) > 1:
            raise AmbiguousProviderIdentityError("provider key resolves to multiple identities")
        if unlocked:
            # The (issuer, subject) key is the identity. A key connected in Settings
            # may carry another email (a second Google account), so no email match.
            person = await self._lock_person(unlocked[0].person_id)
            matches = await self._lock_provider_key(validated)
            if not matches or matches[0].person_id != person.id:
                raise IdentityResolutionError("provider identity changed during registration")
            identity = matches[0]
            if (
                person.consent_version not in {None, normalized_consent_version}
                and not allow_consent_supersession
            ):
                raise ProviderConsentVersionConflictError(
                    "provider identity has a different recorded consent version"
                )
            await self._consume_authorization_callback(
                transaction_id, validated, current_time=current_time
            )
            previous_consent_version = person.consent_version
            previous_consented_at = person.consented_at
            consent_changed = person.consent_version != normalized_consent_version or (
                person.consented_at is None
            )
            if consent_changed:
                person = replace(
                    person,
                    consent_version=normalized_consent_version,
                    consented_at=current_time,
                    revision=person.revision + 1,
                )
                await self._repository.save_person(person)
            await self._repository.save_provider_identity(
                replace(
                    identity,
                    last_authenticated_at=current_time,
                    revision=identity.revision + 1,
                    email=validated.email,
                )
            )
            issued = await self._issue_session(
                person,
                current_time=current_time,
                user_agent=user_agent,
                ip_address=ip_address,
            )
            return RegisteredIdentity(
                person=person,
                session=issued,
                consent_changed=consent_changed,
                previous_consent_version=previous_consent_version,
                previous_consented_at=previous_consented_at,
            )
        if link_existing_email is not None:
            existing = await self._lock_person_by_email(validated.email)
            # An extra address the person linked (person_emails, 12 Dec 2026) names their
            # account too: the provider proves the address, the row proves it is theirs.
            linked_row = None
            if existing is None:
                found = await owner_of(self._session, validated.email, lock=True)
                if found.person is not None and found.row is not None:
                    # Status and staff are checked by _link_refusal below.
                    existing = await self._lock_person(
                        found.person.id, require_active=False, require_email=False
                    )
                    linked_row = found.row
            if existing is not None:
                refusal = (
                    "provider_never_links"
                    if not link_existing_email
                    else await self._link_refusal(existing, linked=linked_row is not None)
                )
                if refusal is not None:
                    raise ProviderEmailInUseError(
                        "the provider email belongs to an account it may not be linked to",
                        person_id=existing.id,
                        reason=refusal,
                    )
                if linked_row is not None:
                    await mark_used(linked_row, current_time)
                return await self._register_by_verified_email(
                    existing,
                    transaction_id,
                    validated,
                    by_linked_email=linked_row is not None,
                    consent_version=normalized_consent_version,
                    allow_consent_supersession=allow_consent_supersession,
                    current_time=current_time,
                    user_agent=user_agent,
                    ip_address=ip_address,
                )
        await self._consume_authorization_callback(
            transaction_id, validated, current_time=current_time
        )
        person = PersonSnapshot(
            id=uuid4(),
            email=validated.email,
            display_name=_optional_text(display_name, "display_name", 200),
            email_verified_at=current_time,
            consent_version=normalized_consent_version,
            consented_at=current_time,
        )
        await self._repository.save_person(person)
        linked = await self._link_provider_key(person, validated, current_time=current_time)
        if linked.person_id != person.id:  # pragma: no cover - enforced by the linker
            raise IdentityConcurrencyError(
                "provider registration did not retain its canonical person"
            )
        issued = await self._issue_session(
            person,
            current_time=current_time,
            user_agent=user_agent,
            ip_address=ip_address,
        )
        return RegisteredIdentity(
            person=person,
            session=issued,
            consent_changed=True,
            previous_consent_version=None,
            previous_consented_at=None,
        )

    async def _lock_person_by_email(self, email: str) -> PersonSnapshot | None:
        rows = (
            await self._session.scalars(
                select(Person)
                .where(func.lower(Person.email) == email.lower())
                .order_by(Person.id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).all()
        if len(rows) > 1:  # pragma: no cover - uq_persons_email_ci forbids it
            raise IdentityResolutionError("email resolves to more than one person")
        return _person_snapshot(rows[0]) if rows else None

    async def _link_refusal(self, person: PersonSnapshot, *, linked: bool = False) -> str | None:
        """Why this account may not be joined by its email, or None when it may. ``linked``:
        the email is one of the person's extra addresses, proven on its own."""

        if person.status != PersonStatus.ACTIVE.value:
            return "account_inactive"
        if not linked and (person.email is None or person.email_verified_at is None):
            return "account_email_unverified"
        if await has_platform_staff_membership(self._session, person.id):
            return "platform_staff"
        return None

    async def _may_link_by_email(self, person: PersonSnapshot) -> bool:
        return await self._link_refusal(person) is None

    async def _register_by_verified_email(
        self,
        person: PersonSnapshot,
        transaction_id: UUID,
        validated: ValidatedProviderAssertion,
        *,
        by_linked_email: bool = False,
        consent_version: str,
        allow_consent_supersession: bool,
        current_time: datetime,
        user_agent: str | None,
        ip_address: str | None,
    ) -> RegisteredIdentity:
        """Link a new provider identity to the account its verified email names (its main
        address, or ``by_linked_email`` one of its proven extra addresses)."""

        if not by_linked_email:
            require_verified_person(person, provider_email=validated.email)
        if person.consent_version not in {None, consent_version} and not allow_consent_supersession:
            raise ProviderConsentVersionConflictError(
                "the existing account has a different recorded consent version"
            )
        await self._consume_authorization_callback(
            transaction_id, validated, current_time=current_time
        )
        linked = await self._link_provider_key(person, validated, current_time=current_time)
        if linked.person_id != person.id:  # pragma: no cover - enforced by the linker
            raise ConflictingProviderIdentityError("provider key is linked to another person")
        previous_consent_version = person.consent_version
        previous_consented_at = person.consented_at
        consent_changed = person.consent_version != consent_version or person.consented_at is None
        if consent_changed:
            person = replace(
                person,
                consent_version=consent_version,
                consented_at=current_time,
                revision=person.revision + 1,
            )
            await self._repository.save_person(person)
        issued = await self._issue_session(
            person,
            current_time=current_time,
            user_agent=user_agent,
            ip_address=ip_address,
        )
        return RegisteredIdentity(
            person=person,
            session=issued,
            consent_changed=consent_changed,
            previous_consent_version=previous_consent_version,
            previous_consented_at=previous_consented_at,
            linked_by_email=True,
        )

    async def authenticate_provider(
        self,
        transaction_id: UUID,
        assertion: VerifiedProviderAssertion,
        *,
        pkce_verifier: str,
        user_agent: str | None = None,
        ip_address: str | None = None,
        now: datetime | None = None,
    ) -> IssuedSession:
        """Resolve a verified provider key and issue an unscoped session."""

        self._require_transaction()
        current_time = _now(now)
        validated = await self._validate_authorization_transaction(
            transaction_id,
            assertion,
            expected_authorization_type=ProviderAuthorizationType.AUTHENTICATE,
            pkce_verifier=pkce_verifier,
            expected_person_id=None,
            current_time=current_time,
        )
        unlocked = tuple(
            await self._repository.find_provider_identities(
                validated.issuer,
                validated.subject,
            )
        )
        if not unlocked:
            raise ProviderIdentityNotLinkedError("provider identity is not linked to a person")
        if len(unlocked) > 1:
            raise AmbiguousProviderIdentityError("provider key resolves to multiple identities")
        # As in register: the linked key signs in whatever email it now carries.
        person = await self._lock_person(unlocked[0].person_id)
        matches = await self._lock_provider_key(validated)
        if not matches or matches[0].person_id != person.id:
            raise IdentityResolutionError("provider identity changed during authentication")
        identity = matches[0]
        await self._consume_authorization_callback(
            transaction_id, validated, current_time=current_time
        )
        await self._repository.save_provider_identity(
            replace(
                identity,
                last_authenticated_at=current_time,
                revision=identity.revision + 1,
                email=validated.email,
            )
        )
        return await self._issue_session(
            person,
            current_time=current_time,
            user_agent=user_agent,
            ip_address=ip_address,
        )

    async def connect_provider_for_session(
        self,
        token: str,
        transaction_id: UUID,
        assertion: VerifiedProviderAssertion,
        *,
        pkce_verifier: str,
        now: datetime | None = None,
    ) -> tuple[ProviderIdentitySnapshot, bool]:
        """Connect a provider to the signed-in account from Sales XRay Settings.

        The person is already signed in, so no email match is involved: the provider's
        email may differ from the account's (Facebook included). The provider identity
        must not belong to another account. Returns the link and whether it is new.
        """

        self._require_transaction()
        current_time = _now(now)
        person, _ = await self._lock_authenticated_session(
            token,
            current_time=current_time,
        )
        validated = await self._validate_authorization_transaction(
            transaction_id,
            assertion,
            expected_authorization_type=ProviderAuthorizationType.LINK,
            pkce_verifier=pkce_verifier,
            expected_person_id=person.id,
            current_time=current_time,
        )
        require_verified_person(person)
        await self._consume_authorization_callback(
            transaction_id, validated, current_time=current_time
        )
        before = await self._lock_provider_key(validated)
        linked = await self._link_provider_key(person, validated, current_time=current_time)
        return linked, not before

    async def link_provider_for_session(
        self,
        token: str,
        transaction_id: UUID,
        assertion: VerifiedProviderAssertion,
        *,
        pkce_verifier: str,
        now: datetime | None = None,
    ) -> ProviderIdentitySnapshot:
        """Link a verified provider to the person derived from ``token``."""

        self._require_transaction()
        current_time = _now(now)
        person, _ = await self._lock_authenticated_session(
            token,
            current_time=current_time,
        )
        validated = await self._validate_authorization_transaction(
            transaction_id,
            assertion,
            expected_authorization_type=ProviderAuthorizationType.LINK,
            pkce_verifier=pkce_verifier,
            expected_person_id=person.id,
            current_time=current_time,
        )
        require_verified_person(person, provider_email=validated.email)
        await self._consume_authorization_callback(
            transaction_id, validated, current_time=current_time
        )
        return await self._link_provider_key(
            person,
            validated,
            current_time=current_time,
        )

    async def dedicated_company_account(
        self, person_id: UUID, tenant_id: UUID | None, login_id: UUID
    ) -> bool:
        """A login issued by one organisation cannot close a linked account."""
        if tenant_id is None:
            return False
        query = select(Person.id).where(
            Person.id == person_id,
            Person.email.is_(None),
            exists().where(
                CompanyLogin.id == login_id,
                CompanyLogin.tenant_id == tenant_id,
                CompanyLogin.person_id == person_id,
                CompanyLogin.blocked_at.is_(None),
                CompanyLogin.start_expires_at.is_(None),
            ),
            exists().where(
                Membership.person_id == person_id,
                Membership.tenant_id == tenant_id,
                Membership.status == "active",
                Membership.ended_at.is_(None),
            ),
            ~exists().where(PersonEmail.person_id == person_id),
            ~exists().where(ProviderIdentity.person_id == person_id),
            ~exists().where(PasswordCredential.person_id == person_id),
            ~exists().where(
                Membership.person_id == person_id,
                Membership.tenant_id != tenant_id,
            ),
        )
        return await self._session.scalar(query) is not None

    async def request_deletion(
        self,
        token: str,
        *,
        reason: str | None = None,
        now: datetime | None = None,
    ) -> DeletionRequestSnapshot:
        """Create the one account-level deletion request for the authenticated person."""

        self._require_transaction()
        current_time = _now(now)
        person, session = await self._lock_authenticated_session(
            token,
            current_time=current_time,
            allow_company=True,
        )
        if (
            session.company
            and session.company.login_id
            and not await self.dedicated_company_account(
                person.id, session.selected_tenant_id, session.company.login_id
            )
        ):
            raise TenantScopeDeniedError("Use your other sign-in.")
        existing = await self._repository.find_open_deletion_request_for_update(person.id)
        if existing is not None:
            return existing
        request = DeletionRequestSnapshot(
            id=uuid4(),
            person_id=person.id,
            tenant_id=None,
            status=DeletionRequestStatus.REQUESTED.value,
            requested_at=current_time,
            reason=_optional_text(reason, "reason", 500),
        )
        try:
            await self._repository.save_deletion_request(request)
        except DeletionRequestRaceError:
            existing = await self._repository.find_open_deletion_request_for_update(person.id)
            if existing is None:
                raise IdentityConcurrencyError(
                    "deletion request raced but its canonical row was unavailable"
                ) from None
            return existing
        return request

    async def close_account(
        self,
        token: str,
        *,
        reason: str | None = None,
        now: datetime | None = None,
    ) -> tuple[DeletionRequestSnapshot, int]:
        """Settings -> Security -> Delete account: ask for deletion and close the account.

        In the caller's transaction: the person's one open deletion request, then every
        session of theirs revoked, so this device and all others are signed out, and no
        new session is issued while the request is open (``_issue_session``). Nothing is
        deleted here: the purge is the owner-approved deletion process
        (``begin_deletion_processing`` then ``complete_deletion``). Returns the request
        and how many sessions were revoked.
        """

        current_time = _now(now)
        request = await self.request_deletion(token, reason=reason, now=current_time)
        revoked = 0
        for session in await self._repository.list_sessions_for_person_for_update(
            request.person_id
        ):
            if session.revoked_at is None:
                await self._repository.save_session(
                    replace(
                        session,
                        revoked_at=current_time,
                        revocation_reason="account closed for deletion",
                        revision=session.revision + 1,
                    )
                )
                revoked += 1
        return request, revoked

    async def cancel_deletion(
        self,
        token: str,
        request_id: UUID,
        *,
        now: datetime | None = None,
    ) -> DeletionRequestSnapshot:
        """Cancel only the authenticated person's requested deletion."""

        self._require_transaction()
        current_time = _now(now)
        person, _ = await self._lock_authenticated_session(
            token,
            current_time=current_time,
        )
        request = await self._repository.get_deletion_request_for_update(request_id)
        if request is None or request.person_id != person.id:
            raise IdentityResolutionError("deletion request does not exist")
        if request.status == DeletionRequestStatus.CANCELLED.value:
            return request
        if request.status != DeletionRequestStatus.REQUESTED.value:
            raise DeletionRequestStateError("only a requested deletion can be cancelled")
        cancelled = replace(
            request,
            status=DeletionRequestStatus.CANCELLED.value,
            cancelled_at=current_time,
            completed_at=None,
            revision=request.revision + 1,
        )
        await self._repository.save_deletion_request(cancelled)
        return cancelled

    async def begin_deletion_processing(
        self,
        actor: ActorContext,
        request_id: UUID,
    ) -> DeletionRequestSnapshot:
        """Begin processing after a trusted operations authorization check."""

        self._require_transaction()
        actor.require_permission("identity_deletion_process")
        candidate = await self._repository.get_deletion_request(request_id)
        if candidate is None:
            raise IdentityResolutionError("deletion request does not exist")
        await self._lock_person(
            candidate.person_id,
            require_active=False,
            require_email=False,
        )
        request = await self._repository.get_deletion_request_for_update(request_id)
        if request is None:
            raise IdentityResolutionError("deletion request does not exist")
        if request.status == DeletionRequestStatus.PROCESSING.value:
            return request
        if request.status != DeletionRequestStatus.REQUESTED.value:
            raise DeletionRequestStateError("only a requested deletion can begin processing")
        processing = replace(
            request,
            status=DeletionRequestStatus.PROCESSING.value,
            cancelled_at=None,
            completed_at=None,
            revision=request.revision + 1,
        )
        await self._repository.save_deletion_request(processing)
        return processing

    async def complete_deletion(
        self,
        actor: ActorContext,
        request_id: UUID,
        *,
        now: datetime | None = None,
    ) -> DeletionRequestSnapshot:
        """Disable the person, revoke sessions, and finish privacy work first.

        A disposable-data hook may return a continuation signal when a
        bounded pass encounters more rows.  Available batches are drained in
        this transaction.  If a later pass makes no progress (for example,
        because another worker still holds a ``SKIP LOCKED`` row), the
        request remains ``processing`` so a durable retry can continue it.
        """

        self._require_transaction()
        actor.require_permission("identity_deletion_process")
        current_time = _now(now)
        candidate = await self._repository.get_deletion_request(request_id)
        if candidate is None:
            raise IdentityResolutionError("deletion request does not exist")
        person = await self._lock_person(
            candidate.person_id,
            require_active=False,
            require_email=False,
        )
        sessions = await self._repository.list_sessions_for_person_for_update(person.id)
        request = await self._repository.get_deletion_request_for_update(request_id)
        if request is None:
            raise IdentityResolutionError("deletion request does not exist")
        if request.status == DeletionRequestStatus.COMPLETED.value:
            return request
        if request.status != DeletionRequestStatus.PROCESSING.value:
            raise DeletionRequestStateError("only a processing deletion can be completed")
        if self._account_deletion_hook is not None:
            privacy_complete = await _drain_account_deletion_hook(
                self._account_deletion_hook,
                self._session,
                deletion_request_id=request.id,
                person_id=person.id,
                tenant_id=request.tenant_id,
                now=current_time,
            )
            if not privacy_complete:
                return request
        await erase_sales_xray_profile(self._session, person_id=person.id)
        if person.status != PersonStatus.DELETED.value:
            await self._repository.save_person(
                replace(
                    person,
                    status=PersonStatus.DELETED.value,
                    revision=person.revision + 1,
                )
            )
        await self._repository.end_memberships_for_person(person.id, ended_at=current_time)
        for session in sessions:
            if session.revoked_at is None:
                await self._repository.save_session(
                    replace(
                        session,
                        revoked_at=current_time,
                        revocation_reason="account deletion completed",
                        revision=session.revision + 1,
                    )
                )
        completed = replace(
            request,
            status=DeletionRequestStatus.COMPLETED.value,
            cancelled_at=None,
            completed_at=current_time,
            revision=request.revision + 1,
        )
        await self._repository.save_deletion_request(completed)
        return completed


__all__ = [
    "AccountDeletionPrivacyHook",
    "AsyncIdentityApplication",
    "LeftWorkspace",
    "ProductionTransactionRequiredError",
    "RegisteredIdentity",
    "ResolvedActorContext",
]
