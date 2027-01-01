"""Fail-closed cookie authentication and OAuth callback composition."""

from __future__ import annotations

import base64
import hashlib
import hmac
import html
import json
import logging
import re
from collections.abc import AsyncIterator, Callable, Mapping
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Annotated, Literal, Protocol, cast
from urllib.parse import parse_qs, urlencode, urlsplit
from uuid import UUID

import structlog
from fastapi import (
    APIRouter,
    Depends,
    FastAPI,
    Header,
    HTTPException,
    Query,
    Request,
    Response,
    status,
)
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool, model_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from starlette.background import BackgroundTask

from ac_platform.application.settings import Settings
from ac_platform.audit.models import AuditEvent
from ac_platform.audit.service import AuditRepository
from ac_platform.http.auth_company import admit_company, issue_phone
from ac_platform.http.auth_transactions import (
    APPLE_FORM_POST_TTL_SECONDS,
    AUTH_TRANSACTION_MAX_AGE_SECONDS,
    CROSS_APP_HANDOFF_ERROR,
    CROSS_APP_HANDOFF_MAX_LENGTH,
    SALES_XRAY_COMPLETION_RECEIPT_TTL_SECONDS,
    AppleFormPostCodec,
    AuthTransaction,
    AuthTransactionCodec,
    CrossAppHandoffCodec,
    InvalidAuthTransaction,
    SalesXrayAppHandoffCodec,
    SalesXrayCompletionReceiptCodec,
    cross_app_return_path,
    normalize_return_path,
    sales_xray_app_verifier_matches,
    sales_xray_completion_flow_id,
)
from ac_platform.http.identity_provider import (
    DisabledIdentityProvider,
    IdentityProviderEmailMissing,
    IdentityProviderRejected,
    IdentityProviderUnavailable,
    OAuthIdentityProvider,
)
from ac_platform.http.identity_provider_apple import apple_user_name
from ac_platform.http.problem import problem_response
from ac_platform.http.rate_limits import CodeTries, WrongTries, client_identity
from ac_platform.http.sales_xray_home import sales_xray_home
from ac_platform.identity.application import (
    AccountDeletionPrivacyHook,
    AsyncIdentityApplication,
    ProviderEmailInUseError,
    ResolvedActorContext,
)
from ac_platform.identity.company import authenticate_login, company_platform, provider_address
from ac_platform.identity.email_login import (
    EMAIL_LOGIN_ATTEMPT_LIMIT,
    EMAIL_LOGIN_CODE_TTL,
    EMAIL_LOGIN_REQUEST_EVENT,
    EMAIL_LOGIN_RESEND_AFTER,
    EMAIL_LOGIN_SEND_WINDOW,
    EmailLoginCodeService,
)
from ac_platform.identity.google_profile import (
    GoogleProfileClaims,
    clear_google_profile_photo,
    google_profile_photo_needs_fetch,
    normalize_google_claims,
    record_google_profile_claims,
    save_google_profile_photo,
)
from ac_platform.identity.google_profile_photo import fetch_google_profile_photo
from ac_platform.identity.learner_consent import learner_consent_acknowledgement
from ac_platform.identity.models import (
    CompanyLogin,
    IdentityCommandIdempotency,
    Person,
    PersonStatus,
)
from ac_platform.identity.onboarding import (
    LearnerOnboardingService,
    OnboardingConcurrencyError,
    OnboardingNotFound,
    OnboardingSnapshot,
    OnboardingValidationError,
)
from ac_platform.identity.password_auth import (
    PASSWORD_EMAIL_RESET_EVENT,
    PASSWORD_EMAIL_RESET_EVENT_V2,
    PASSWORD_EMAIL_RESET_EVENT_V3,
    PASSWORD_EMAIL_VERIFICATION_EVENT,
    PASSWORD_EMAIL_VERIFICATION_EVENT_V2,
    PASSWORD_EMAIL_VERIFICATION_EVENT_V3,
    EmailVerificationRequired,
    InvalidEmailChallenge,
    InvalidPasswordCredentials,
    PasswordAuthError,
    PasswordIdentityService,
    PasswordPolicyError,
)
from ac_platform.identity.provider_link_email import (
    PROVIDER_CONNECTED_ACTION,
    PROVIDER_LINKED_ACTION,
    SIGN_IN_REFUSED_ACTION,
    enqueue_provider_linked_email,
    enqueue_provider_notice,
)
from ac_platform.identity.sales_xray_profile import (
    get_sales_xray_profile,
    normalize_profile_name,
    update_sales_xray_profile,
)
from ac_platform.identity.services import (
    AccountClosedError,
    CompanyScope,
    ConflictingProviderIdentityError,
    IdentityConcurrencyError,
    IdentityResolutionError,
    IdentityServiceError,
    InvalidSessionTokenError,
    ProviderAuthorizationType,
    ProviderConsentVersionConflictError,
    ProviderIdentityNotLinkedError,
    SessionMetadata,
    SessionNotFoundError,
    TenantScopeDeniedError,
    VerifiedProviderAssertion,
    validate_verified_provider_assertion,
)
from ac_platform.identity.services import AuthorizationDenied as IdentityAuthorizationDenied
from ac_platform.identity.sign_in_methods import (
    MAX_PROVIDER_ACCOUNTS,
    MULTI_ACCOUNT_PROVIDERS,
    may_add_account,
    provider_account_count,
    session_is_fresh,
)
from ac_platform.kernel.authz import ActorContext
from ac_platform.kernel.errors import DomainError, ResourceNotFound
from ac_platform.kernel.events import EventCategory, EventEnvelope
from ac_platform.organisations.sign_in import join_at_sign_in_best_effort
from ac_platform.outbox.repository import OutboxRepository
from ac_platform.pulse.profile import fetch_pulse_photo
from ac_platform.pulse.profile import record_profile as record_pulse_profile
from ac_platform.pulse.profile import save_photo as save_pulse_photo
from ac_platform.tenancy.learner_provisioning import (
    AsyncLearnerProvisioningApplication,
    LearnerConsentMissingError,
    LearnerConsentUpdateRequiredError,
    LearnerProvisioningError,
)
from ac_platform.tenancy.models import (
    Membership,
    MembershipRole,
    MembershipStatus,
    Organisation,
)
from ac_platform.tenancy.roles import can, read_only_refusal

_LOGGER = logging.getLogger(__name__)
_NATIVE_SIGN_IN_LOG = structlog.get_logger(__name__)

SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60
REGISTRATION_COOKIE_SECONDS = 30 * 24 * 60 * 60
SESSION_COOKIE_VALUE_PATTERN = re.compile(r"[A-Za-z0-9_-]{43,512}\Z")
OAUTH_TRANSACTION_COOKIE_VALUE_PATTERN = re.compile(r"[A-Za-z0-9_-]{1,4000}\.[A-Za-z0-9_-]{43}\Z")
OAUTH_TRANSACTION_COOKIE_SUFFIX_PATTERN = re.compile(r"[A-Za-z0-9_-]{22}\Z")
OAUTH_TRANSACTION_MAX_PENDING = 4
SALES_XRAY_COMPLETION_COOKIE_NAME = "__Host-ac_sales_xray_completion"
ONBOARDING_IDEMPOTENCY_MARKER = "identity.onboarding_save_idempotency"
ONBOARDING_IDEMPOTENCY_KEY_MAX_LENGTH = 200

ROLE_PERMISSIONS: dict[str, frozenset[str]] = {
    "owner": frozenset(
        {
            "admin_surface",
            "catalog_read",
            "catalog_write",
            "catalog_publish",
            "learner_diagnose",
            "learning_correct",
            "learning_review",
            "enrollment_grant",
            "job_retry",
            "recovery_reconcile",
            "global_job_retry",
            "global_recovery_reconcile",
            "certificate_correct",
            "certificate_revoke",
        }
    ),
    "admin": frozenset(
        {
            "admin_surface",
            "catalog_read",
            "catalog_write",
            "catalog_publish",
            "learner_diagnose",
            "learning_correct",
            "learning_review",
            "enrollment_grant",
            "job_retry",
            "recovery_reconcile",
            "certificate_correct",
            "certificate_revoke",
        }
    ),
    "support": frozenset(
        {
            "admin_surface",
            "learner_diagnose",
            "learning_correct",
            "learning_review",
            "enrollment_grant",
            "job_retry",
        }
    ),
    "learner": frozenset(),
    "member": frozenset(),
}


class _AccountLimitReached(IdentityServiceError):
    """A connect that would pass MAX_PROVIDER_ACCOUNTS; raised in the link's transaction,
    so the link rolls back. Other callers see an IdentityServiceError ("failed")."""


async def _enforce_account_limit(database: AsyncSession, person_id: UUID, provider: str) -> None:
    """After a new link: two connect trips started together can't pass the limit, as the
    link locks the person row, so the later one counts both."""

    if provider not in MULTI_ACCOUNT_PROVIDERS:
        return
    count = await provider_account_count(database, person_id, provider)
    if count > MAX_PROVIDER_ACCOUNTS:
        raise _AccountLimitReached("provider account limit reached")


class AuthenticationRequired(DomainError):
    code = "authentication_required"
    title = "Authentication is required"
    status = 401


class RequestOriginDenied(DomainError):
    code = "request_origin_denied"
    title = "The request origin is not allowed"
    status = 403


# What a Viewer or Finance member hears when they ask for a change their role does not
# make (Roles B; tenancy/roles.py read_only_refusal).
READ_ONLY_DETAIL = "Your role can view only. Ask an owner or admin to change this."


class AdminSurfaceRequired(DomainError):
    code = "admin_surface_required"
    title = "The admin surface is required"
    status = 403


class LearnerConsentRenewalUnavailable(DomainError):
    code = "learner_consent_renewal_unavailable"
    title = "Learner consent renewal is unavailable"
    status = 503


class LearnerConsentRenewalDenied(DomainError):
    code = "learner_consent_renewal_denied"
    title = "Learner consent renewal is not available"
    status = 403


class LearnerConsentVersionConflict(DomainError):
    code = "learner_consent_version_conflict"
    title = "The learner consent document changed"
    status = 409


@dataclass(slots=True)
class AuthenticatedTransaction:
    database: AsyncSession
    identity: AsyncIdentityApplication
    resolved: ResolvedActorContext
    token: str


RequireActor = Callable[[Request], AsyncIterator[AuthenticatedTransaction]]

# Staff keys (Admin CLI and MCP, 19 Oct 2026): "Authorization: Bearer ac_<env>_<token>".
STAFF_KEY_PATTERN = re.compile(r"ac_[a-z]{2,8}_[A-Za-z0-9_-]{43,512}\Z")


class StaffKeyHook(Protocol):
    """Resolves a staff key to its person; installed on app.state.staff_keys by its package.

    ``resolve`` checks the key and returns the actor of the session behind it (and that
    session's token); ``admit`` then decides whether this request may use the key.
    """

    async def resolve(
        self,
        request: Request,
        database: AsyncSession,
        identity: AsyncIdentityApplication,
        key: str,
    ) -> tuple[ResolvedActorContext, str]: ...

    async def admit(
        self, request: Request, database: AsyncSession, resolved: ResolvedActorContext
    ) -> None: ...


def staff_key(request: Request, settings: Settings) -> str | None:
    """The staff key this request presents, from the Authorization header only.

    A key never rides along with a browser session: a request carrying both is refused.
    Other bearer credentials (developer API keys) are not this guard's and pass through.
    """

    scheme, _, value = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not value.startswith("ac_"):
        return None
    if request.cookies.get(settings.session_cookie_name) is not None:
        raise AuthenticationRequired("Use a staff key or a session, not both.")
    if STAFF_KEY_PATTERN.fullmatch(value) is None:
        raise AuthenticationRequired("A valid staff key is required.")
    return value


class MeResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    person_id: UUID
    email: str
    display_name: str | None
    email_verified_at: datetime | None
    selected_tenant_id: UUID | None
    membership_role: str | None
    permissions: list[str]


class LearnerConsentDocumentResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: str
    acknowledgement: str
    terms_path: str = "/terms"
    privacy_path: str = "/privacy"


class LearnerConsentResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["current", "renewal_required", "consent_required"]
    current_version: str
    recorded_version: str | None
    consented_at: datetime | None
    document: LearnerConsentDocumentResponse
    replayed: bool = False


class LearnerConsentRenewalRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    accepted: Literal[True]
    expected_version: str = Field(min_length=1, max_length=64)

    @model_validator(mode="before")
    @classmethod
    def require_json_true(cls, value: object) -> object:
        # Pydantic's Literal[True] accepts the integer 1.  The wire contract
        # is an explicit JSON boolean so numeric/string coercion cannot turn
        # an unintended payload into a consent decision.
        if not isinstance(value, Mapping) or value.get("accepted") is not True:
            raise ValueError("accepted must be the JSON boolean true")
        return value


class GoogleLinkResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    linked: bool


class WorkspaceChoiceResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tenant_id: UUID
    name: str = Field(min_length=1, max_length=200)


class WorkspacesResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    person_id: UUID
    session_id: UUID
    selected_tenant_id: UUID | None
    workspaces: list[WorkspaceChoiceResponse]


class ContextResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    person_id: UUID
    session_id: UUID
    tenant_id: UUID | None
    membership_role: str | None
    permissions: list[str]


class SelectContextRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tenant_id: UUID


class RevokeSessionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str | None = Field(default=None, max_length=200)


class SessionResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    person_id: UUID
    created_at: datetime
    expires_at: datetime
    last_seen_at: datetime | None
    revoked_at: datetime | None
    revocation_reason: str | None
    selected_tenant_id: UUID | None
    revision: int


class PasswordRegistrationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    first_name: str = Field(min_length=1, max_length=120)
    email: str = Field(min_length=3, max_length=320)
    whatsapp_number: str = Field(min_length=7, max_length=32)
    password: str = Field(min_length=12, max_length=256)
    consent: Literal[True]
    consent_version: str | None = Field(default=None, min_length=1, max_length=64)
    course: Literal["authority-closers-free-course"] | None = None
    activity: UUID | None = None
    next: Literal["/sales-xray"] | None = None

    @model_validator(mode="after")
    def validate_navigation_context(self) -> PasswordRegistrationRequest:
        if self.course is None and self.activity is not None:
            raise ValueError("activity requires an allowlisted course")
        return self


class PasswordLoginRequest(BaseModel):
    new_password: str | None = Field(default=None, min_length=1, max_length=256)
    model_config = ConfigDict(extra="forbid")

    email: str = Field(min_length=3, max_length=320)
    password: str = Field(min_length=1, max_length=256)


class PasswordRecoveryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: str = Field(min_length=3, max_length=320)
    course: Literal["authority-closers-free-course"] | None = None
    activity: UUID | None = None
    next: Literal["/sales-xray"] | None = None

    @model_validator(mode="after")
    def validate_navigation_context(self) -> PasswordRecoveryRequest:
        if self.course is None and self.activity is not None:
            raise ValueError("activity requires an allowlisted course")
        return self


class PasswordResetRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    token: str = Field(min_length=40, max_length=512)
    new_password: str = Field(min_length=12, max_length=256)


class PasswordVerifyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    token: str = Field(min_length=40, max_length=512)


class EmailLoginCodeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: str = Field(min_length=1, max_length=320)
    consent: StrictBool = False
    age_attested: StrictBool = False
    consent_version: str | None = Field(default=None, min_length=1, max_length=64)
    surface: Literal["learner", "sales_xray"] = "sales_xray"
    return_path: str = Field(default="/", min_length=1, max_length=512)


class EmailLoginCodeVerifyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: str = Field(min_length=1, max_length=320)
    code: str = Field(min_length=1, max_length=32)
    surface: Literal["learner", "sales_xray"] = "sales_xray"
    return_path: str = Field(default="/", min_length=1, max_length=512)


class PasswordRegistrationResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["verification_required"]


class PasswordSessionResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    authenticated: Literal[True]
    person_id: UUID
    email: str
    display_name: str | None


class PasswordVerifiedResponse(PasswordSessionResponse):
    # Set when the link was opened in another browser than the one that registered: the
    # value for the reset page, to choose this account's password now.
    choose_password: str | None = None


class EmailLoginCodeConfigResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool
    consent_version: str | None
    google_enabled: bool
    # Sales Xray only: each shows once its provider's settings exist.
    apple_enabled: bool = False
    facebook_enabled: bool = False
    pulse_enabled: bool = False
    expires_in_seconds: int
    resend_after_seconds: int


class EmailLoginCodeRequestResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    accepted: Literal[True]
    expires_in_seconds: int
    resend_after_seconds: int


class EmailLoginCodeVerifyResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    authenticated: Literal[True]
    person_id: UUID
    email: str
    display_name: str | None
    account_created: bool
    profile_complete: bool
    return_path: str


class SignInMethodConnectRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    return_to: str = Field(min_length=1, max_length=200)


class NativeSignInStartRequest(BaseModel):
    """The page's GET start parameters, sent by fetch for the app's own sign-in."""

    model_config = ConfigDict(extra="forbid")

    action: ProviderAuthorizationType
    return_path: str = Field(min_length=1, max_length=512)
    consent: bool = False
    age_attested: bool = False
    consent_version: str | None = Field(default=None, min_length=1, max_length=64)


class NativeSignInDiagnosticRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    provider: Literal["google", "facebook"]
    stage: Literal["start", "sheet", "finish"]
    code: Literal["cancelled", "no_account", "unavailable", "no_phone_app", "failed", "timeout"]
    app_version: str = Field(
        max_length=23, pattern=r"^(?:[0-9]{1,5}(?:\.[0-9]{1,5}){1,3}|unknown)$"
    )


class CrossAppHandoffStartRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    target: Literal["learner"]
    challenge: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$", min_length=43, max_length=43)
    return_path: str = Field(default="/home", min_length=1, max_length=512)

    @model_validator(mode="after")
    def safe_return(self) -> CrossAppHandoffStartRequest:
        try:
            cross_app_return_path(self.return_path)
        except (InvalidAuthTransaction, ValueError) as error:
            raise ValueError("The return path must stay within Reflex.") from error
        return self


class GoogleCompletionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    flow_id: UUID


class GoogleCompletionResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    matched: StrictBool


class PasswordRecoveryResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    accepted: Literal[True]


class PasswordResetResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reset: Literal[True]


class OnboardingSaveRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    experience_context: str | None = Field(default=None, max_length=64)
    learning_goal: str | None = Field(default=None, max_length=240)
    practice_situation: str | None = Field(default=None, max_length=500)
    weekly_minutes: int | None = Field(default=None, ge=15, le=1200)
    status: Literal["in_progress", "completed", "skipped"]
    current_step: int = Field(ge=1, le=3)


class OnboardingResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    person_id: UUID
    experience_context: str | None
    learning_goal: str | None
    practice_situation: str | None
    weekly_minutes: int | None
    status: str
    current_step: int
    revision: int
    updated_at: datetime
    next_action_href: str
    next_action_reason: str


class PasswordRequestInvalid(DomainError):
    code = "password_request_invalid"
    title = "The password request is invalid"
    status = 422


def _password_email_event(
    *,
    challenge_id: UUID,
    person_id: UUID,
    kind: str,
    course: str | None = None,
    activity: UUID | None = None,
    next: str | None = None,
) -> EventEnvelope:
    event_names = {
        "email_verification": (
            PASSWORD_EMAIL_VERIFICATION_EVENT,
            PASSWORD_EMAIL_VERIFICATION_EVENT_V2,
            PASSWORD_EMAIL_VERIFICATION_EVENT_V3,
        ),
        "password_reset": (
            PASSWORD_EMAIL_RESET_EVENT,
            PASSWORD_EMAIL_RESET_EVENT_V2,
            PASSWORD_EMAIL_RESET_EVENT_V3,
        ),
    }.get(kind)
    if event_names is None:
        raise PasswordRequestInvalid("unsupported email challenge kind")
    if course is None and activity is not None:
        raise PasswordRequestInvalid("activity requires an allowlisted course")
    if course is not None and course != "authority-closers-free-course":
        raise PasswordRequestInvalid("course is not allowlisted")
    if next is not None and next != "/sales-xray":
        raise PasswordRequestInvalid("next is not allowlisted")
    payload: dict[str, str] = {"challenge_id": str(challenge_id), "kind": kind}
    event_name = event_names[0]
    if course is not None:
        event_name = event_names[1]
        payload["course"] = course
        if activity is not None:
            payload["activity"] = str(activity).lower()
    elif next is not None:
        event_name = event_names[2]
        payload["next"] = next
    return EventEnvelope(
        name=event_name,
        category=EventCategory.OPERATIONAL,
        aggregate_type="person",
        aggregate_id=person_id,
        tenant_id=None,
        payload=payload,
    )


class PasswordRegistrationUnavailable(DomainError):
    code = "password_registration_unavailable"
    title = "Password registration is not available"
    status = 503


class EmailLoginCodeRejectedResponse(DomainError):
    code = "email_login_code_rejected"
    title = "The email code is no longer valid"
    status = 400


class EmailCodesUsedUp(DomainError):
    """The hour's emails for one address are sent; the newest code still works. The answer
    is the same whether or not the address has an account."""

    code = "email_codes_used_up"
    title = "Too many codes for this email"
    status = 429


class EmailCodeTriesUsedUp(DomainError):
    """The tries at one address's codes, or this sender's own, are used up for this hour."""

    code = "email_code_tries_used_up"
    title = "Too many wrong codes"
    status = 429

    def __init__(self) -> None:
        super().__init__(
            "Too many wrong codes. Choose another way to sign in, or try again in an hour."
        )


class LearnerConsentRequired(DomainError):
    code = "learner_consent_required"
    title = "Learner consent is required"
    status = 400


def _require_current_learner_consent(
    settings: Settings,
    *,
    submitted_version: str | None,
    configured_version: str,
) -> None:
    if (submitted_version is not None and submitted_version != configured_version) or (
        submitted_version is None and settings.environment == "production"
    ):
        raise LearnerConsentRequired(
            "Reload registration and review the current Terms and Privacy Policy before agreeing."
        )


class AdminRegistrationUnavailable(DomainError):
    code = "admin_registration_unavailable"
    title = "Admin self-registration is not available"
    status = 403


class PasswordCredentialsRejected(DomainError):
    code = "password_credentials_rejected"
    title = "The email or password is not valid"
    status = 401


# Wrong passwords for one account, whatever address they come from (http/rate_limits.py has
# the limit per address): this many in this many seconds, per server process.
PASSWORD_TRIES = 10
PASSWORD_TRIES_SECONDS = 15 * 60


class PasswordTriesLimited(DomainError):
    code = "rate_limited"
    title = "Too many requests"
    status = 429


class PasswordEmailVerificationRequired(DomainError):
    code = "email_verification_required"
    title = "Email verification is required"
    status = 403


class PasswordChallengeRejected(DomainError):
    code = "email_challenge_rejected"
    title = "The email link is no longer valid"
    status = 400


class OnboardingRequestInvalid(DomainError):
    code = "onboarding_request_invalid"
    title = "The onboarding profile is invalid"
    status = 422


class OnboardingChanged(DomainError):
    code = "onboarding_changed"
    title = "The onboarding profile changed"
    status = 409


class OnboardingProfileUnavailable(DomainError):
    code = "onboarding_profile_unavailable"
    title = "The onboarding profile is unavailable"
    status = 404


class OnboardingTenantRequired(DomainError):
    code = "tenant_context_required"
    title = "A tenant context is required"
    status = 403


class OnboardingIdempotencyKeyRequired(DomainError):
    code = "idempotency_key_required"
    title = "An idempotency key is required"
    status = 428


class OnboardingIdempotencyConflict(DomainError):
    code = "onboarding_idempotency_conflict"
    title = "The onboarding idempotency key conflicts with an earlier request"
    status = 409


_ONBOARDING_ETAG_PATTERN = re.compile(r'^"onboarding-revision-(?P<revision>0|[1-9][0-9]*)"$')


def _onboarding_revision(if_match: str | None) -> int:
    if if_match is None:
        raise OnboardingRequestInvalid("Onboarding updates require If-Match.")
    match = _ONBOARDING_ETAG_PATTERN.fullmatch(if_match.strip())
    if match is None:
        raise OnboardingRequestInvalid(
            'If-Match must use the canonical "onboarding-revision-N" format.'
        )
    return int(match.group("revision"))


def _onboarding_response(snapshot: OnboardingSnapshot) -> OnboardingResponse:
    return OnboardingResponse(
        person_id=snapshot.person_id,
        experience_context=snapshot.experience_context,
        learning_goal=snapshot.learning_goal,
        practice_situation=snapshot.practice_situation,
        weekly_minutes=snapshot.weekly_minutes,
        status=snapshot.status,
        current_step=snapshot.current_step,
        revision=snapshot.revision,
        updated_at=snapshot.updated_at,
        next_action_href=snapshot.next_action_href,
        next_action_reason=snapshot.next_action_reason,
    )


def _onboarding_idempotency_key(value: str | None) -> str:
    if value is None or not value.strip():
        raise OnboardingIdempotencyKeyRequired(
            "Onboarding updates require an Idempotency-Key header."
        )
    normalized = value.strip()
    if len(normalized) > ONBOARDING_IDEMPOTENCY_KEY_MAX_LENGTH:
        raise OnboardingRequestInvalid("The Idempotency-Key header is too long.")
    try:
        parsed = UUID(normalized)
    except ValueError as error:
        raise OnboardingRequestInvalid(
            "The Idempotency-Key header must be a canonical UUIDv4 value."
        ) from error
    canonical = str(parsed)
    if parsed.version != 4 or normalized.lower() != canonical:
        raise OnboardingRequestInvalid(
            "The Idempotency-Key header must be a canonical UUIDv4 value."
        )
    return canonical


def _onboarding_key_digest(idempotency_key: str) -> str:
    return hashlib.sha256(idempotency_key.encode("ascii")).hexdigest()


def _onboarding_request_digest(
    body: OnboardingSaveRequest,
    *,
    expected_revision: int,
) -> str:
    canonical = json.dumps(
        {
            "operation": "onboarding_save",
            "expected_revision": expected_revision,
            "body": body.model_dump(mode="json"),
        },
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        allow_nan=False,
    ).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()


def _onboarding_request_id(request: Request) -> str | None:
    value = getattr(request.state, "request_id", None)
    return value if isinstance(value, str) else None


async def _find_onboarding_command(
    session: AsyncSession,
    *,
    tenant_id: UUID,
    actor_person_id: UUID,
    key_digest: str,
) -> IdentityCommandIdempotency | None:
    return cast(
        IdentityCommandIdempotency | None,
        await session.scalar(
            select(IdentityCommandIdempotency)
            .where(
                IdentityCommandIdempotency.tenant_id == tenant_id,
                IdentityCommandIdempotency.actor_person_id == actor_person_id,
                IdentityCommandIdempotency.operation == "onboarding_save",
                IdentityCommandIdempotency.key_digest == key_digest,
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        ),
    )


async def _claim_onboarding_command(
    session: AsyncSession,
    *,
    tenant_id: UUID,
    actor_person_id: UUID,
    key_digest: str,
    request_digest: str,
) -> tuple[IdentityCommandIdempotency, bool]:
    existing = await _find_onboarding_command(
        session,
        tenant_id=tenant_id,
        actor_person_id=actor_person_id,
        key_digest=key_digest,
    )
    if existing is not None:
        return existing, False
    command = IdentityCommandIdempotency(
        tenant_id=tenant_id,
        actor_person_id=actor_person_id,
        operation="onboarding_save",
        key_digest=key_digest,
        request_digest=request_digest,
        status="pending",
    )
    try:
        async with session.begin_nested():
            session.add(command)
            await session.flush()
    except IntegrityError:
        raced = await _find_onboarding_command(
            session,
            tenant_id=tenant_id,
            actor_person_id=actor_person_id,
            key_digest=key_digest,
        )
        if raced is None:
            raise
        return raced, False
    return command, True


def _onboarding_command_result(
    command: IdentityCommandIdempotency,
    *,
    request_digest: str,
) -> tuple[int, datetime]:
    if command.request_digest != request_digest:
        raise OnboardingIdempotencyConflict(
            "The Idempotency-Key was already used for a different onboarding request."
        )
    if (
        command.status != "completed"
        or command.result_revision is None
        or command.result_updated_at is None
    ):
        raise OnboardingIdempotencyConflict(
            "The onboarding command is still being committed; retry with the same key."
        )
    return command.result_revision, command.result_updated_at


def _require_onboarding_replay_snapshot(
    snapshot: OnboardingSnapshot,
    *,
    result_revision: int,
    result_updated_at: datetime,
) -> None:
    if snapshot.revision != result_revision or snapshot.updated_at != result_updated_at:
        raise OnboardingChanged(
            "The committed onboarding result has since been superseded; refresh before continuing."
        )


async def _complete_onboarding_command(
    session: AsyncSession,
    command: IdentityCommandIdempotency,
    snapshot: OnboardingSnapshot,
) -> None:
    command.status = "completed"
    command.result_revision = snapshot.revision
    command.result_updated_at = snapshot.updated_at
    command.completed_at = snapshot.updated_at
    await session.flush()


async def _append_onboarding_marker(
    auth: AuthenticatedTransaction,
    request: Request,
    *,
    key_digest: str,
    request_digest: str,
    snapshot: OnboardingSnapshot,
) -> None:
    payload: Mapping[str, object] = {
        "operation": "onboarding_save",
        "idempotency_key_digest": key_digest,
        "request_digest": request_digest,
        "result_person_id": str(snapshot.person_id),
        "result_revision": snapshot.revision,
        "result_updated_at": snapshot.updated_at.isoformat(),
    }
    await AuditRepository(auth.database).append_for_actor(
        auth.resolved.actor,
        action=ONBOARDING_IDEMPOTENCY_MARKER,
        resource_type="learner_onboarding_profile",
        resource_id=snapshot.person_id,
        payload=payload,
        request_id=_onboarding_request_id(request),
    )


def _set_onboarding_response_headers(response: Response, snapshot: OnboardingSnapshot) -> None:
    response.headers["etag"] = f'"onboarding-revision-{snapshot.revision}"'
    response.headers["cache-control"] = "private, no-store"


def _with_role_permissions(
    resolved: ResolvedActorContext,
    *,
    is_organisation: bool = False,
) -> ResolvedActorContext:
    if is_organisation:
        permissions = (
            frozenset({"organisation_manage"})
            if can(resolved.membership_role, "org.manage")
            else frozenset()
        )
    else:
        permissions = ROLE_PERMISSIONS.get(resolved.membership_role or "", frozenset())
    return replace(
        resolved,
        actor=ActorContext(
            person_id=resolved.actor.person_id,
            session_id=resolved.actor.session_id,
            tenant_id=resolved.actor.tenant_id,
            permissions=permissions,
        ),
    )


async def _resolved_with_role_permissions(
    database: AsyncSession,
    resolved: ResolvedActorContext,
) -> ResolvedActorContext:
    """Apply the distinct organisation role map after resolving tenant identity."""

    tenant_id = resolved.actor.tenant_id
    is_organisation = False
    if tenant_id is not None:
        is_organisation = (
            await database.scalar(
                select(Organisation.tenant_id).where(Organisation.tenant_id == tenant_id)
            )
            is not None
        )
    return _with_role_permissions(resolved, is_organisation=is_organisation)


def _note_workspace_left(request: Request, resolved: ResolvedActorContext) -> None:
    """Pass a workspace the session names after the person left it to the answer's headers."""

    if resolved.left_workspace is not None:
        request.state.workspace_left = resolved.left_workspace


def _context_response(resolved: ResolvedActorContext) -> ContextResponse:
    return ContextResponse(
        person_id=resolved.actor.person_id,
        session_id=resolved.actor.session_id,
        tenant_id=resolved.actor.tenant_id,
        membership_role=resolved.membership_role,
        permissions=sorted(resolved.actor.permissions),
    )


def _session_response(session: SessionMetadata) -> SessionResponse:
    return SessionResponse(
        id=session.id,
        person_id=session.person_id,
        created_at=session.created_at,
        expires_at=session.expires_at,
        last_seen_at=session.last_seen_at,
        revoked_at=session.revoked_at,
        revocation_reason=session.revocation_reason,
        selected_tenant_id=session.selected_tenant_id,
        revision=session.revision,
    )


def require_admin_surface(request: Request, settings: Settings) -> None:
    """Keep privileged routes behind the configured admin-host ingress boundary."""

    if request.url.hostname != settings.admin_app_url.host:
        raise AdminSurfaceRequired(
            "Admin operations are available only through the configured admin host."
        )


def require_safe_origin(
    request: Request,
    settings: Settings,
    *,
    allow_missing_sales_xray_origin: bool = False,
) -> None:
    """Require an allowed same-surface Origin for cookie-authenticated writes.

    Some browsers omit ``Origin`` for same-origin requests. That exception is
    deliberately opt-in and is used only by the standalone Sales XRay guest
    acquisition boundary, where the request is already constrained to the
    exact Sales XRay host by its route guard. All other mutation surfaces stay
    fail-closed when the header is absent.

    A request signed with a staff key and no session cookie needs no Origin: the key sits
    in the Authorization header, which no other site can make a browser send.
    """

    if (
        getattr(request.state, "staff_key", False) is True
        and request.cookies.get(settings.session_cookie_name) is None
    ):
        return
    origin = request.headers.get("origin")
    normalized_origin = None if origin is None else origin.rstrip("/")
    on_sales_xray = settings.is_sales_xray_host(request.url.hostname)
    if allow_missing_sales_xray_origin and normalized_origin is None and on_sales_xray:
        return
    studio_origin = settings.sales_xray_studio_origin
    if studio_origin is not None and normalized_origin == studio_origin and on_sales_xray:
        # The owner's UI studio reaches this Sales Xray host through its own proxy (staging only).
        return
    if normalized_origin not in settings.allowed_origins:
        raise RequestOriginDenied("Cookie-authenticated state changes require an allowed Origin.")
    coach_origin = str(settings.coach_app_url).rstrip("/")
    if (
        settings.environment not in {"staging", "production"}
        and request.url.hostname != settings.coach_app_url.host
        and normalized_origin != coach_origin
        and not on_sales_xray
        and normalized_origin not in settings.sales_xray_app_origins.values()
    ):
        return

    expected_origin = None
    if request.url.hostname == settings.public_app_url.host:
        expected_origin = str(settings.public_app_url).rstrip("/")
    elif request.url.hostname == settings.admin_app_url.host:
        expected_origin = str(settings.admin_app_url).rstrip("/")
    elif request.url.hostname == settings.coach_app_url.host:
        expected_origin = coach_origin
    elif on_sales_xray:
        # Each Sales Xray address is its own surface (salesxray.in, 2 Nov 2026).
        expected_origin = settings.sales_xray_origin_for(request.url.hostname)
    if normalized_origin != expected_origin:
        raise RequestOriginDenied(
            "Cookie-authenticated state changes require a same-surface Origin."
        )


class _InvalidRawCookie(ValueError):
    """A security-sensitive cookie is missing, duplicated, or malformed."""


def _single_raw_cookie(
    request: Request,
    *,
    name: str,
    pattern: re.Pattern[str],
    required: bool,
) -> str | None:
    values: list[str] = []
    for raw_name, raw_value in request.scope.get("headers", []):
        if raw_name.lower() != b"cookie":
            continue
        for segment in raw_value.decode("latin-1").split(";"):
            pair = segment.strip()
            separator = pair.find("=")
            if separator < 1:
                if pair == name:
                    raise _InvalidRawCookie
                continue
            raw_cookie_name = pair[:separator]
            if raw_cookie_name.strip() != name:
                continue
            if raw_cookie_name != name:
                raise _InvalidRawCookie
            values.append(pair[separator + 1 :])

    if not values and not required:
        return None
    if len(values) != 1 or pattern.fullmatch(values[0]) is None:
        raise _InvalidRawCookie
    return values[0]


def _session_cookie(request: Request, settings: Settings, *, required: bool = True) -> str | None:
    try:
        token = _single_raw_cookie(
            request,
            name=settings.session_cookie_name,
            pattern=SESSION_COOKIE_VALUE_PATTERN,
            required=required,
        )
    except _InvalidRawCookie:
        raise AuthenticationRequired("A valid Authority Closers session is required.") from None
    return token


def _read_oauth_transaction_cookie(
    request: Request,
    settings: Settings,
    *,
    name: str,
    required: bool,
) -> str | None:
    try:
        encoded = _single_raw_cookie(
            request,
            name=name,
            pattern=OAUTH_TRANSACTION_COOKIE_VALUE_PATTERN,
            required=required,
        )
    except _InvalidRawCookie:
        raise InvalidAuthTransaction("The sign-in transaction cookie is invalid.") from None
    if encoded is None and required:
        raise InvalidAuthTransaction("The sign-in transaction cookie is invalid.")
    return encoded


def _oauth_transaction_cookie(request: Request, settings: Settings) -> str:
    encoded = _read_oauth_transaction_cookie(
        request,
        settings,
        name=settings.oauth_transaction_cookie_name,
        required=True,
    )
    if encoded is None:  # pragma: no cover - required=True narrows this value
        raise InvalidAuthTransaction("The sign-in transaction cookie is invalid.")
    return encoded


def _oauth_transaction_cookie_name(settings: Settings, state: str) -> str:
    digest = hashlib.sha256(state.encode("utf-8")).digest()[:16]
    suffix = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return f"{settings.oauth_transaction_cookie_name}.{suffix}"


def _callback_oauth_transaction_cookie(
    request: Request,
    settings: Settings,
    *,
    state: str,
) -> tuple[str, str]:
    state_cookie_name = _oauth_transaction_cookie_name(settings, state)
    encoded = _read_oauth_transaction_cookie(
        request,
        settings,
        name=state_cookie_name,
        required=False,
    )
    if encoded is not None:
        return state_cookie_name, encoded
    return settings.oauth_transaction_cookie_name, _oauth_transaction_cookie(request, settings)


def _pending_oauth_transaction_cookies(
    request: Request,
    settings: Settings,
) -> dict[str, list[str]]:
    prefix = f"{settings.oauth_transaction_cookie_name}."
    values: dict[str, list[str]] = {}
    for raw_name, raw_value in request.scope.get("headers", []):
        if raw_name.lower() != b"cookie":
            continue
        for segment in raw_value.decode("latin-1").split(";"):
            pair = segment.strip()
            separator = pair.find("=")
            if separator < 1:
                continue
            cookie_name = pair[:separator]
            if cookie_name != cookie_name.strip() or not cookie_name.startswith(prefix):
                continue
            suffix = cookie_name.removeprefix(prefix)
            if OAUTH_TRANSACTION_COOKIE_SUFFIX_PATTERN.fullmatch(suffix) is None:
                continue
            values.setdefault(cookie_name, []).append(pair[separator + 1 :])
    return values


def _set_session_cookie(response: Response, token: str, settings: Settings) -> None:
    if SESSION_COOKIE_VALUE_PATTERN.fullmatch(token) is None:
        raise RuntimeError("Refusing to set a malformed session cookie.")
    response.set_cookie(
        settings.session_cookie_name,
        token,
        max_age=SESSION_MAX_AGE_SECONDS,
        httponly=True,
        secure=settings.secure_cookies,
        samesite="lax",
        path="/",
    )


def _registration_cookie(settings: Settings) -> str:
    return f"{settings.session_cookie_name}_registered"


def _set_registration_cookie(response: Response, mark: str, settings: Settings) -> None:
    """The browser that registers keeps this for its confirm link."""
    response.set_cookie(
        _registration_cookie(settings),
        mark,
        max_age=REGISTRATION_COOKIE_SECONDS,
        httponly=True,
        secure=settings.secure_cookies,
        samesite="lax",
        path="/",
    )


def _delete_session_cookie(response: Response, settings: Settings) -> None:
    response.delete_cookie(
        settings.session_cookie_name,
        httponly=True,
        secure=settings.secure_cookies,
        samesite="lax",
        path="/",
    )


def _set_sales_xray_completion_cookie(response: Response, value: str) -> None:
    if OAUTH_TRANSACTION_COOKIE_VALUE_PATTERN.fullmatch(value) is None:
        raise RuntimeError("Refusing to set a malformed Sales XRay completion receipt.")
    response.set_cookie(
        SALES_XRAY_COMPLETION_COOKIE_NAME,
        value,
        max_age=SALES_XRAY_COMPLETION_RECEIPT_TTL_SECONDS,
        httponly=True,
        secure=True,
        samesite="lax",
        path="/",
    )


def _delete_sales_xray_completion_cookie(response: Response) -> None:
    response.delete_cookie(
        SALES_XRAY_COMPLETION_COOKIE_NAME,
        httponly=True,
        secure=True,
        samesite="lax",
        path="/",
    )


def _sales_xray_completion_cookie(request: Request) -> str | None:
    try:
        return _single_raw_cookie(
            request,
            name=SALES_XRAY_COMPLETION_COOKIE_NAME,
            pattern=OAUTH_TRANSACTION_COOKIE_VALUE_PATTERN,
            required=False,
        )
    except _InvalidRawCookie:
        return None


def _set_oauth_transaction_cookie(
    response: Response,
    encoded_transaction: str,
    settings: Settings,
    *,
    state: str,
) -> None:
    if OAUTH_TRANSACTION_COOKIE_VALUE_PATTERN.fullmatch(encoded_transaction) is None:
        raise RuntimeError("Refusing to set a malformed OAuth transaction cookie.")
    for name in (
        settings.oauth_transaction_cookie_name,
        _oauth_transaction_cookie_name(settings, state),
    ):
        response.set_cookie(
            name,
            encoded_transaction,
            max_age=AUTH_TRANSACTION_MAX_AGE_SECONDS,
            httponly=True,
            secure=settings.secure_cookies,
            samesite="lax",
            path="/",
        )


def _delete_oauth_transaction_cookie(
    response: Response,
    settings: Settings,
    *,
    name: str | None = None,
) -> None:
    response.delete_cookie(
        name or settings.oauth_transaction_cookie_name,
        httponly=True,
        secure=settings.secure_cookies,
        samesite="lax",
        path="/",
    )


def _prune_oauth_transaction_cookies(
    request: Request,
    response: Response,
    settings: Settings,
    codec: AuthTransactionCodec,
) -> None:
    valid: list[tuple[int, str]] = []
    for name, values in _pending_oauth_transaction_cookies(request, settings).items():
        if len(values) != 1 or OAUTH_TRANSACTION_COOKIE_VALUE_PATTERN.fullmatch(values[0]) is None:
            _delete_oauth_transaction_cookie(response, settings, name=name)
            continue
        try:
            transaction = codec.decode(values[0])
        except InvalidAuthTransaction:
            _delete_oauth_transaction_cookie(response, settings, name=name)
            continue
        expected_name = _oauth_transaction_cookie_name(settings, transaction.state)
        if not hmac.compare_digest(name, expected_name):
            _delete_oauth_transaction_cookie(response, settings, name=name)
            continue
        valid.append((transaction.issued_at, name))

    valid.sort(reverse=True)
    for _, name in valid[OAUTH_TRANSACTION_MAX_PENDING - 1 :]:
        _delete_oauth_transaction_cookie(response, settings, name=name)


def _oauth_transaction_cookie_names_to_clear(
    request: Request,
    settings: Settings,
    *,
    selected_name: str,
    selected_value: str,
) -> tuple[str, ...]:
    if selected_name == settings.oauth_transaction_cookie_name:
        return (selected_name,)
    compatibility_value = _read_oauth_transaction_cookie(
        request,
        settings,
        name=settings.oauth_transaction_cookie_name,
        required=False,
    )
    if compatibility_value is not None and hmac.compare_digest(
        compatibility_value,
        selected_value,
    ):
        return (settings.oauth_transaction_cookie_name, selected_name)
    return (selected_name,)


def _delete_oauth_transaction_cookies(
    response: Response,
    settings: Settings,
    names: tuple[str, ...],
) -> None:
    for name in names:
        _delete_oauth_transaction_cookie(response, settings, name=name)


def _oauth_callback_failure_cookie_names(
    request: Request,
    settings: Settings,
    *,
    state: str,
) -> tuple[str, ...]:
    """Select only the failed callback transaction cookies for deletion.

    A state-keyed cookie is authoritative when present.  The compatibility
    cookie is deleted with it only when both carry the same signed value, so a
    failed callback cannot consume a different transaction opened in another
    tab.
    """

    state_cookie_name = _oauth_transaction_cookie_name(settings, state)
    try:
        state_cookie_value = _read_oauth_transaction_cookie(
            request,
            settings,
            name=state_cookie_name,
            required=False,
        )
    except InvalidAuthTransaction:
        return (state_cookie_name,)
    if state_cookie_value is not None:
        try:
            return _oauth_transaction_cookie_names_to_clear(
                request,
                settings,
                selected_name=state_cookie_name,
                selected_value=state_cookie_value,
            )
        except InvalidAuthTransaction:
            return (state_cookie_name,)

    try:
        compatibility_value = _read_oauth_transaction_cookie(
            request,
            settings,
            name=settings.oauth_transaction_cookie_name,
            required=False,
        )
    except InvalidAuthTransaction:
        return (settings.oauth_transaction_cookie_name,)
    if compatibility_value is not None:
        return (settings.oauth_transaction_cookie_name,)
    return (state_cookie_name,)


def _invalid_oauth_callback_response(
    request: Request,
    settings: Settings,
    error: InvalidAuthTransaction,
    *,
    transaction_cookie_names: tuple[str, ...],
) -> JSONResponse:
    response = problem_response(
        request=request,
        status_code=error.status,
        code=error.code,
        title=error.title,
        detail=error.detail,
    )
    _delete_oauth_transaction_cookies(response, settings, transaction_cookie_names)
    response.headers["cache-control"] = "no-store"
    response.headers["pragma"] = "no-cache"
    return response


def _oauth_terminal_problem_response(
    request: Request,
    settings: Settings,
    error: DomainError,
    *,
    transaction_cookie_names: tuple[str, ...],
) -> JSONResponse:
    response = problem_response(
        request=request,
        status_code=error.status,
        code=error.code,
        title=error.title,
        detail=error.detail,
    )
    _delete_oauth_transaction_cookies(response, settings, transaction_cookie_names)
    response.headers["cache-control"] = "no-store"
    response.headers["pragma"] = "no-cache"
    return response


def _oauth_callback_unavailable_response(
    request: Request,
    settings: Settings,
    *,
    transaction_cookie_names: tuple[str, ...],
) -> JSONResponse:
    response = problem_response(
        request=request,
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        code="oauth_callback_unavailable",
        title="Sign-in could not be completed",
        detail="The sign-in transaction could not be completed. Start a new sign-in attempt.",
    )
    _delete_oauth_transaction_cookies(response, settings, transaction_cookie_names)
    response.headers["cache-control"] = "no-store"
    response.headers["pragma"] = "no-cache"
    return response


# Private-use URI scheme of the Sales Xray Android app (RFC 8252 section 7.1).
SALES_XRAY_APP_RETURN_URI = "com.authorityclosers.salesxray:/auth/return"
# Every request from the Sales Xray app carries this user-agent token.
SALES_XRAY_APP_USER_AGENT = re.compile(r"\bSalesXrayApp/\d")
_SALES_XRAY_APP_EXCHANGE_MAX_BYTES = 4096


def _sales_xray_app_return_page(
    fragment: Mapping[str, str],
    settings: Settings,
    *,
    transaction_cookie_names: tuple[str, ...],
) -> HTMLResponse:
    """Hand a Custom Tab Google sign-in back to the Sales XRay app.

    The result travels in the page body, never in a Location header, so the
    one-time code stays out of edge access logs. The /v1 policy allows no script
    or style: a meta refresh opens the app and the link is the manual fallback.
    """

    target = html.escape(f"{SALES_XRAY_APP_RETURN_URI}#{urlencode(fragment)}", quote=True)
    response = HTMLResponse(
        '<!doctype html><html lang="en"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        f'<meta http-equiv="refresh" content="0;url={target}">'
        "<title>Back to Sales XRay</title></head><body>"
        f'<p><a href="{target}">Back to the Sales XRay app</a></p>'
        "</body></html>"
    )
    _delete_oauth_transaction_cookies(response, settings, transaction_cookie_names)
    _delete_sales_xray_completion_cookie(response)
    response.headers["cache-control"] = "no-store"
    response.headers["pragma"] = "no-cache"
    response.headers["referrer-policy"] = "no-referrer"
    return response


def _sales_xray_auth_result_response(
    settings: Settings,
    *,
    result: Literal[
        "success",
        "failed",
        "review_terms",
        "unavailable",
        "account_exists",
        "no_email",
        "linked",
        "already_linked",
        "fresh_sign_in",
        "account_closed",
    ],
    transaction_cookie_names: tuple[str, ...],
    host: str | None,
    flow_id: UUID | None = None,
    app_handoff: bool = False,
) -> Response:
    """Return only a bounded outcome on the Sales XRay address ``host`` (or the canonical one)."""

    if app_handoff and result != "success":
        # The sign-in ran in the app's Custom Tab: tell the app, not the browser.
        fragment: dict[str, str] = {"result": result}
        if flow_id is not None:
            fragment["flow"] = str(flow_id)
        return _sales_xray_app_return_page(
            fragment,
            settings,
            transaction_cookie_names=transaction_cookie_names,
        )
    parameters: dict[str, str] = {"auth_result": result}
    if flow_id is not None:
        parameters = {"flow": str(flow_id), **parameters}
    origin = _surface_origin(settings, "sales_xray", host)
    location = f"{origin}/auth/complete?{urlencode(parameters)}"
    response = RedirectResponse(location, status_code=status.HTTP_303_SEE_OTHER)
    _delete_oauth_transaction_cookies(response, settings, transaction_cookie_names)
    if result != "success":
        _delete_sales_xray_completion_cookie(response)
    response.headers["cache-control"] = "no-store"
    response.headers["pragma"] = "no-cache"
    return response


async def _oauth_identity_problem_response(
    request: Request,
    settings: Settings,
    error: IdentityServiceError,
    *,
    transaction_cookie_names: tuple[str, ...],
) -> JSONResponse:
    response = await identity_error_handler(request, error)
    _delete_oauth_transaction_cookies(response, settings, transaction_cookie_names)
    response.headers["cache-control"] = "no-store"
    response.headers["pragma"] = "no-cache"
    return response


def _surface_origin(settings: Settings, surface: str, host: str | None = None) -> str:
    values = {
        "learner": settings.public_app_url,
        "admin": settings.admin_app_url,
        "coach": settings.coach_app_url,
    }
    if settings.sales_xray_app_url is not None:
        values["sales_xray"] = settings.sales_xray_app_url
    if surface not in values:
        raise InvalidAuthTransaction("The requested application surface is not allowed.")
    if surface == "sales_xray":
        # Sales Xray answers on more than one address (salesxray.in, 2 Nov 2026). A sign-in
        # stays on the address ``host`` it started on, where its host-only cookies are.
        return settings.sales_xray_origin_for(host) or str(values[surface]).rstrip("/")
    value = values[surface]
    return str(value).rstrip("/")


def _email_login_return_path(surface: str, candidate: str) -> str:
    """Keep the JSON sign-in flow on a fixed, same-origin destination."""

    normalized = normalize_return_path(candidate)
    allowed = {"/"} if surface == "sales_xray" else {"/", "/sales-xray"}
    if normalized != candidate or normalized not in allowed:
        raise InvalidAuthTransaction("The requested return path is not allowed.")
    return normalized


def _surface_callback_uri(
    settings: Settings, surface: str, provider: str = "google", *, host: str | None
) -> str:
    return f"{_surface_origin(settings, surface, host)}/v1/auth/{provider}/callback"


# Providers offered next to Google, on Sales Xray only.
SALES_XRAY_EXTRA_PROVIDERS = frozenset({"facebook", "apple", "pulse"})
_OAUTH_STATE_PATTERN = re.compile(r"[A-Za-z0-9_-]{32,160}")
# "/" because deployments name it with the __Host- prefix, which requires Path=/.
_APPLE_RETURN_COOKIE_PATH = "/"
_APPLE_RETURN_COOKIE_VALUE_PATTERN = re.compile(r"[A-Za-z0-9_-]{40,6000}\Z")
_APPLE_FORM_POST_MAX_BYTES = 16 * 1024


# Where Settings -> Connect may come back to: a plain same-site page path (never the
# API or the sign-in pages) and, for the Settings dialog, a #settings[/<section>] hash.
_SETTINGS_RETURN_PAGE = (
    r"(?P<path>/(?:(?!(?:v1|auth)(?:[/#?]|$))"
    r"[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+){0,5})?)"
)
SETTINGS_RETURN_PATTERN = re.compile(
    _SETTINGS_RETURN_PAGE + r"(?P<hash>#settings(?:/(?P<section>[a-z-]{1,40}))?)?"
)
# The same place as the transaction keeps it: return paths carry no fragment, so the
# hash rides as ?settings=<section>.
_SETTINGS_RETURN_STORED = re.compile(
    _SETTINGS_RETURN_PAGE + r"(?P<hash>\?settings=(?P<section>[a-z-]{0,40}))?"
)


def _settings_return_stored(return_to: str) -> str | None:
    match = SETTINGS_RETURN_PATTERN.fullmatch(return_to)
    if match is None:
        return None
    if match["hash"] is None:
        return match["path"]
    return f"{match['path']}?settings={match['section'] or ''}"


def _settings_connect_response(
    settings: Settings,
    stored_return: str,
    *,
    transaction_cookie_names: tuple[str, ...],
    host: str | None,
    connected: str | None = None,
    error: Literal["in_use", "cancelled", "failed", "limit"] | None = None,
) -> Response:
    """Back to the Settings page with one bounded outcome in the query."""

    match = _SETTINGS_RETURN_STORED.fullmatch(stored_return)
    if match is None:  # pragma: no cover - only matching paths reach here
        raise InvalidAuthTransaction("The settings return path is invalid.")
    fragment = ""
    if match["hash"] is not None:
        fragment = "#settings" + (f"/{match['section']}" if match["section"] else "")
    query = urlencode({"connected": connected} if connected else {"connect_error": error})
    response = RedirectResponse(
        f"{_surface_origin(settings, 'sales_xray', host)}{match['path']}?{query}{fragment}",
        status_code=status.HTTP_303_SEE_OTHER,
    )
    _delete_oauth_transaction_cookies(response, settings, transaction_cookie_names)
    response.headers["cache-control"] = "no-store"
    response.headers["pragma"] = "no-cache"
    return response


def _link_existing_email(surface: str, provider: str) -> bool | None:
    """Whether a first sign-in with this provider may join the account its email names.

    Sales XRay links only when the provider asserts the email is verified (Google,
    Apple); Facebook asserts no verification, so it never links. The identity
    application also refuses platform staff and unverified or inactive accounts.
    Other surfaces keep their behaviour (no lookup).
    """

    if surface != "sales_xray":
        return None
    return provider in {"google", "apple", "pulse"}


async def _prepare_provider(provider: object) -> None:
    """A provider that reads its settings over the network (Pulse's discovery) does it here,
    before an authorize address is made; the others have nothing to prepare."""

    prepare = getattr(provider, "prepare", None)
    if prepare is not None:
        await prepare()


def _apple_return_cookie_name(settings: Settings, state: str) -> str:
    digest = hashlib.sha256(state.encode("utf-8")).digest()[:16]
    suffix = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return f"{settings.oauth_transaction_cookie_name}_apple.{suffix}"


def _provider_label(provider: str) -> str:
    return {
        "google": "Google",
        "facebook": "Facebook",
        "apple": "Apple",
        "pulse": "Pulse",
    }.get(provider, provider)


# Navigation context only; these destinations do not grant enrollment or access.
_LEARNER_COURSE_INTENT = "authority-closers-free-course"
_LEARNER_COURSE_RETURN_PATHS = frozenset(
    f"{path}?course={_LEARNER_COURSE_INTENT}" for path in ("/home", "/onboarding")
)
_LEARNER_SALES_RETURN_PATH = "/onboarding?next=/sales-xray"
_LEARNER_ACTIVITY_RETURN_PATH = re.compile(
    r"/onboarding\?(?:course=(?P<course>authority-closers-free-course)&)?"
    r"activity=(?P<activity>[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"
)


def _learner_oauth_recovery_response(
    settings: Settings,
    *,
    result: Literal[
        "consent_required",
        "consent_update_required",
        "provider_rejected",
        "provider_unavailable",
        "registration_required",
    ],
    transaction_cookie_names: tuple[str, ...],
    transaction_return_path: str | None = None,
) -> Response:
    parameters: dict[str, str] = {"result": result}
    if transaction_return_path == _LEARNER_SALES_RETURN_PATH:
        parameters["next"] = "/sales-xray"
    if transaction_return_path in _LEARNER_COURSE_RETURN_PATHS:
        parameters["course"] = _LEARNER_COURSE_INTENT
    activity_return = _LEARNER_ACTIVITY_RETURN_PATH.fullmatch(transaction_return_path or "")
    if activity_return:
        parameters["activity"] = activity_return["activity"]
        if activity_return["course"]:
            parameters["course"] = _LEARNER_COURSE_INTENT
    location = f"{_surface_origin(settings, 'learner')}/auth/callback?{urlencode(parameters)}"
    response = RedirectResponse(location, status_code=status.HTTP_303_SEE_OTHER)
    _delete_oauth_transaction_cookies(response, settings, transaction_cookie_names)
    response.headers["cache-control"] = "no-store"
    response.headers["pragma"] = "no-cache"
    return response


def _sales_xray_host(request: Request, settings: Settings) -> bool:
    """A request made on Sales XRay's own address (its password sign-in has no surface)."""
    return settings.is_sales_xray_host(request.url.hostname)


def _require_surface_host(request: Request, settings: Settings, surface: str) -> None:
    if (
        settings.environment not in {"staging", "production"}
        and surface not in {"coach", "sales_xray"}
        and request.url.hostname != settings.coach_app_url.host
        and request.url.hostname not in settings.sales_xray_app_origins
    ):
        return
    expected_host = urlsplit(_surface_origin(settings, surface, request.url.hostname)).hostname
    if request.url.hostname != expected_host:
        raise InvalidAuthTransaction("The sign-in surface does not match the request host.")


async def identity_error_handler(
    request: Request,
    error: IdentityServiceError,
) -> JSONResponse:
    if isinstance(error, AccountClosedError):
        error_status = status.HTTP_403_FORBIDDEN
        code = "account_closed"
        title = "This account is closed"
        detail = (
            "This account was closed when its deletion was requested. If that was a "
            "mistake, write to admin@authorityclosers.com before it is deleted."
        )
    elif isinstance(error, TenantScopeDeniedError):
        error_status = status.HTTP_403_FORBIDDEN
        code = "tenant_context_denied"
        title = "Tenant context is not allowed"
        detail = "The selected tenant context is unavailable."
    elif isinstance(error, IdentityAuthorizationDenied | IdentityResolutionError):
        error_status = status.HTTP_401_UNAUTHORIZED
        code = "authentication_rejected"
        title = "Authentication was rejected"
        detail = "The identity or session could not be authenticated."
    elif isinstance(error, SessionNotFoundError):
        error_status = status.HTTP_404_NOT_FOUND
        code = "session_not_found"
        title = "Session not found"
        detail = "The requested session does not exist."
    elif isinstance(error, IdentityConcurrencyError):
        error_status = status.HTTP_409_CONFLICT
        code = "identity_changed"
        title = "The identity changed"
        detail = "Refresh the current identity state and retry."
    else:
        error_status = status.HTTP_422_UNPROCESSABLE_CONTENT
        code = "identity_rejected"
        title = "The identity operation was rejected"
        detail = "The requested identity operation violates a policy."
    response = problem_response(
        request=request,
        status_code=error_status,
        code=code,
        title=title,
        detail=detail,
    )
    if error_status == 401 and company_platform(request.headers.get("user-agent")):
        response.headers["x-sx-session-ended"] = "1"
    return response


def install_identity_http(
    application: FastAPI,
    *,
    settings: Settings,
    sessions: async_sessionmaker[AsyncSession],
    provider: OAuthIdentityProvider | None = None,
    account_deletion_hook: AccountDeletionPrivacyHook | None = None,
    extra_providers: Mapping[str, OAuthIdentityProvider] | None = None,
) -> RequireActor:
    """Install identity routes around one caller-owned database transaction.

    ``provider`` is Google. ``extra_providers`` may add ``facebook`` and ``apple``,
    which Sales XRay offers next to Google once their settings exist.
    """

    identity_provider = provider or DisabledIdentityProvider()
    unknown_providers = set(extra_providers or {}) - SALES_XRAY_EXTRA_PROVIDERS
    if unknown_providers:
        raise ValueError(f"unsupported sign-in providers: {sorted(unknown_providers)}")
    sign_in_providers: dict[str, OAuthIdentityProvider] = {
        "google": identity_provider,
        **(extra_providers or {}),
    }
    apple_return_codec = AppleFormPostCodec(settings.oauth_transaction_secret.get_secret_value())
    # What Settings may offer to connect: providers that are really configured here.
    application.state.sign_in_provider_names = frozenset(
        name
        for name, configured in sign_in_providers.items()
        if not isinstance(configured, DisabledIdentityProvider)
    )
    codec = AuthTransactionCodec(settings.oauth_transaction_secret.get_secret_value())
    completion_receipt_codec = SalesXrayCompletionReceiptCodec(
        settings.oauth_transaction_secret.get_secret_value()
    )
    app_handoff_codec = SalesXrayAppHandoffCodec(
        settings.oauth_transaction_secret.get_secret_value()
    )
    cross_app_handoff_codec = CrossAppHandoffCodec(
        settings.oauth_transaction_secret.get_secret_value()
    )
    token_pepper = settings.session_token_pepper.get_secret_value()
    challenge_secret = settings.email_challenge_secret.get_secret_value()
    password_tries = WrongTries(most=PASSWORD_TRIES, seconds=PASSWORD_TRIES_SECONDS)
    code_tries = CodeTries(
        most=EMAIL_LOGIN_ATTEMPT_LIMIT, seconds=EMAIL_LOGIN_SEND_WINDOW.total_seconds()
    )
    router = APIRouter(prefix="/v1", tags=["identity"])
    application.add_exception_handler(IdentityServiceError, identity_error_handler)  # type: ignore[arg-type]

    def _identity(database: AsyncSession) -> AsyncIdentityApplication:
        """Construct identity without widening legacy test/provider adapters."""

        if account_deletion_hook is None:
            return AsyncIdentityApplication(database, token_pepper=token_pepper)
        return AsyncIdentityApplication(
            database,
            token_pepper=token_pepper,
            account_deletion_hook=account_deletion_hook,
        )

    def _refuse_read_only_change(  # Roles B, 25 Oct 2026
        request: Request, resolved: ResolvedActorContext
    ) -> None:
        # One place for every route: a change the member's role cannot make is refused
        # before the route runs, so a route nobody listed stays closed. A plain 403, not a
        # DomainError: routes that wrap require_actor turn DomainError into "Sign in".
        if read_only_refusal(resolved.membership_role, request.method, request.url.path):
            raise HTTPException(status.HTTP_403_FORBIDDEN, READ_ONLY_DETAIL)

    async def account_context(
        request: Request,
        identity: AsyncIdentityApplication,
        database: AsyncSession,
        resolved: ResolvedActorContext,
    ) -> ResolvedActorContext:
        platform = company_platform(request.headers.get("user-agent"))
        if (
            (settings.sales_xray_companies_only or platform)
            and resolved.company is None
            and _sales_xray_host(request, settings)
        ):
            if (
                platform
                and getattr(settings.company_app_login_policy, platform, "company_only") == "member"
            ):
                # Keep an existing account session, projecting only its verified
                # identity and active memberships into this phone request.
                person = await identity.repository.get_person(resolved.actor.person_id)
                if person and person.email_verified_at and person.email:
                    resolved = replace(
                        resolved, company=CompanyScope(platform, email=person.email.strip().lower())
                    )
            resolved = await identity.company_context(
                resolved,
                excluded={settings.public_learner_tenant_id, settings.operations_tenant_id},
            )
        resolved = await _resolved_with_role_permissions(database, resolved)
        return await admit_company(request, database, resolved, settings)

    async def require_actor(request: Request) -> AsyncIterator[AuthenticatedTransaction]:
        key = staff_key(request, settings)
        if key is not None:
            hook: StaffKeyHook | None = getattr(request.app.state, "staff_keys", None)
            if hook is None:
                raise AuthenticationRequired("Staff keys are not accepted here.")
            async with sessions() as database, database.begin():
                identity = _identity(database)
                found, session_token = await hook.resolve(request, database, identity, key)
                resolved = await _resolved_with_role_permissions(database, found)
                _refuse_read_only_change(request, resolved)
                await hook.admit(request, database, resolved)
                request.state.staff_key = True
                yield AuthenticatedTransaction(
                    database=database,
                    identity=identity,
                    resolved=resolved,
                    token=session_token,
                )
            return
        token = _session_cookie(request, settings)
        if token is None:  # pragma: no cover - required session cookie narrows this value
            raise AuthenticationRequired("A valid Authority Closers session is required.")
        async with sessions() as database, database.begin():
            identity = _identity(database)
            resolved = await account_context(
                request, identity, database, await identity.resolve_actor(token)
            )
            _note_workspace_left(request, resolved)
            _refuse_read_only_change(request, resolved)
            yield AuthenticatedTransaction(
                database=database,
                identity=identity,
                resolved=resolved,
                token=token,
            )

    async def require_actor_read_only(request: Request) -> AsyncIterator[AuthenticatedTransaction]:
        """Resolve a read actor without a session activity write.

        Read-only Sales XRay navigation may overlap a retained source stream.
        The resolver takes shared identity locks before returning the actor,
        while the caller rechecks ownership under shared row fences without
        changing ``last_seen_at``.
        """

        token = _session_cookie(request, settings)
        if token is None:  # pragma: no cover - required session cookie narrows this value
            raise AuthenticationRequired("A valid Authority Closers session is required.")
        async with sessions() as database, database.begin():
            identity = _identity(database)
            resolved = await account_context(
                request, identity, database, await identity.resolve_actor_read_only(token)
            )
            _note_workspace_left(request, resolved)
            yield AuthenticatedTransaction(
                database=database,
                identity=identity,
                resolved=resolved,
                token=token,
            )

    # Keep the established callable return contract while allowing the
    # bounded Sales Xray composition to opt into read-only authentication.
    require_actor.read_only = require_actor_read_only  # type: ignore[attr-defined]

    actor_dependency = Depends(require_actor)
    read_actor_dependency = Depends(require_actor_read_only)

    async def enqueue_password_email(
        database: AsyncSession,
        *,
        challenge_id: UUID,
        person_id: UUID,
        kind: str,
        course: str | None = None,
        activity: UUID | None = None,
        next: str | None = None,
    ) -> None:
        await OutboxRepository(database).enqueue(
            _password_email_event(
                challenge_id=challenge_id,
                person_id=person_id,
                kind=kind,
                course=course,
                activity=activity,
                next=next,
            ),
            dedupe_key=f"identity-email:{kind}:{challenge_id}",
        )

    async def ensure_public_learner(database: AsyncSession, person_id: UUID) -> UUID:
        tenant_id = settings.public_learner_tenant_id
        consent_version = (settings.learner_consent_version or "").strip()
        if tenant_id is None or not consent_version:
            raise PasswordRegistrationUnavailable(
                "Reviewed learner consent and the public learner context must be configured."
            )
        try:
            await AsyncLearnerProvisioningApplication(database).ensure(
                person_id=person_id,
                tenant_id=tenant_id,
                required_consent_version=consent_version,
            )
        except LearnerProvisioningError as error:
            raise PasswordRegistrationUnavailable(str(error)) from error
        return tenant_id

    async def restore_personal(database: AsyncSession, person_id: UUID) -> None:
        # Only recreate a missing membership after the usual consent and
        # account checks. Never reactivate a suspended or ended membership.
        public = settings.public_learner_tenant_id
        if (
            settings.sales_xray_companies_only
            or public is None
            or public == settings.operations_tenant_id
            or not settings.learner_consent_version
        ):
            return
        if (
            await database.scalar(
                select(Membership).where(
                    Membership.tenant_id == public, Membership.person_id == person_id
                )
            )
            is not None
        ):
            return
        try:
            await ensure_public_learner(database, person_id)
        except PasswordRegistrationUnavailable:
            # Existing company access does not require new learner consent.
            return

    def require_handoff_surface(request: Request, surface: str) -> str:
        origin = _surface_origin(settings, surface, request.url.hostname)
        _require_surface_host(request, settings, surface)
        require_safe_origin(request, settings)
        # This credential bridge stays strict in dev too; no local/studio exception.
        if (
            request.url.hostname != urlsplit(origin).hostname
            or request.headers.get("origin") != origin
        ):
            raise InvalidAuthTransaction(CROSS_APP_HANDOFF_ERROR)
        return origin

    @router.post("/auth/handoff/start")
    async def cross_app_handoff_start(
        request: Request, body: CrossAppHandoffStartRequest
    ) -> Response:
        try:
            require_handoff_surface(request, "sales_xray")
        except (InvalidAuthTransaction, RequestOriginDenied) as error:
            raise InvalidAuthTransaction(CROSS_APP_HANDOFF_ERROR) from error
        # The canonical resolver defaults to audience=account, rejects inactive
        # people and takes person/session locks. Staff keys cannot substitute.
        token = _session_cookie(request, settings)
        if token is None:  # pragma: no cover - required session cookie narrows this value
            raise AuthenticationRequired("A valid Authority Closers session is required.")
        if settings.public_learner_tenant_id is None or not settings.learner_consent_version:
            raise InvalidAuthTransaction(CROSS_APP_HANDOFF_ERROR)
        async with sessions() as database, database.begin():
            identity = _identity(database)
            resolved = await identity.resolve_actor(token)
            if resolved.company:
                raise InvalidAuthTransaction(CROSS_APP_HANDOFF_ERROR)
            issued = await identity.issue_authenticated_session(
                resolved.actor.person_id,
                user_agent=request.headers.get("user-agent"),
                ip_address=request.client.host if request.client else None,
                auto_select_tenant=False,
            )
            target_origin = _surface_origin(settings, "learner")
            code = cross_app_handoff_codec.encode(
                session_token=issued.token,
                session_id=issued.metadata.id,
                challenge=body.challenge,
                source_surface="sales_xray",
                target_surface=body.target,
                target_origin=target_origin,
                return_path=body.return_path,
            )
            await AuditRepository(database).append(
                tenant_id=settings.public_learner_tenant_id,
                actor_person_id=resolved.actor.person_id,
                session_id=issued.metadata.id,
                action="identity.cross_app_handoff_started.v1",
                resource_type="session",
                resource_id=issued.metadata.id,
                payload={"source_surface": "sales_xray", "target_surface": "learner"},
            )
        return JSONResponse(
            {"url": f"{target_origin}/auth/handoff#code={code}"},
            headers={"cache-control": "no-store", "pragma": "no-cache"},
        )

    @router.post("/auth/handoff/redeem")
    async def cross_app_handoff_redeem(request: Request) -> Response:
        try:
            origin = require_handoff_surface(request, "learner")
            learner_tenant_id = settings.public_learner_tenant_id
            if learner_tenant_id is None:
                raise InvalidAuthTransaction(CROSS_APP_HANDOFF_ERROR)
            raw = await request.body()
            if len(raw) > CROSS_APP_HANDOFF_MAX_LENGTH + 512:
                raise InvalidAuthTransaction(CROSS_APP_HANDOFF_ERROR)
            body = json.loads(raw)
            if (
                not isinstance(body, dict)
                or set(body) != {"code", "verifier"}
                or not isinstance(body["code"], str)
                or not isinstance(body["verifier"], str)
            ):
                raise InvalidAuthTransaction(CROSS_APP_HANDOFF_ERROR)
            handoff = cross_app_handoff_codec.decode(body["code"])
            if handoff.target_origin != origin or not sales_xray_app_verifier_matches(
                handoff.challenge, body["verifier"]
            ):
                raise InvalidAuthTransaction(CROSS_APP_HANDOFF_ERROR)
            async with sessions() as database, database.begin():
                identity = _identity(database)
                # resolve_actor locks and checks account audience, person lifecycle,
                # revocation and expiry. Concurrent redemptions serialize here.
                resolved = await identity.resolve_actor(handoff.session_token)
                if resolved.actor.session_id != handoff.session_id:
                    raise InvalidAuthTransaction(CROSS_APP_HANDOFF_ERROR)
                result = "success"
                try:
                    tenant_id = await ensure_public_learner(database, resolved.actor.person_id)
                except PasswordRegistrationUnavailable as error:
                    if isinstance(error.__cause__, LearnerConsentMissingError):
                        result = "consent_required"
                    elif isinstance(error.__cause__, LearnerConsentUpdateRequiredError):
                        result = "consent_update_required"
                    else:
                        raise
                await identity.revoke_self(
                    handoff.session_token, handoff.session_id, reason="Handed to Reflex"
                )
                issued = await identity.issue_authenticated_session(
                    resolved.actor.person_id,
                    user_agent=request.headers.get("user-agent"),
                    ip_address=request.client.host if request.client else None,
                    auto_select_tenant=False,
                )
                if result == "success":
                    await identity.select_tenant(issued.token, tenant_id)
                await AuditRepository(database).append(
                    tenant_id=learner_tenant_id,
                    actor_person_id=resolved.actor.person_id,
                    session_id=issued.metadata.id,
                    action="identity.cross_app_handoff_redeemed.v1",
                    resource_type="session",
                    resource_id=issued.metadata.id,
                    payload={
                        "source_surface": handoff.source_surface,
                        "target_surface": handoff.target_surface,
                        "handoff_session_id": str(handoff.session_id),
                        "result": result,
                    },
                )
        except (
            InvalidAuthTransaction,
            RequestOriginDenied,
            IdentityServiceError,
            PasswordRegistrationUnavailable,
            SQLAlchemyError,
            OSError,
            TimeoutError,
            ValueError,
            TypeError,
        ) as error:
            raise InvalidAuthTransaction(CROSS_APP_HANDOFF_ERROR) from error
        response = JSONResponse(
            {"result": result, "return_path": handoff.return_path},
            headers={"cache-control": "no-store", "pragma": "no-cache"},
        )
        _set_session_cookie(response, issued.token, settings)
        return response

    @router.get("/auth/email-code/config", response_model=EmailLoginCodeConfigResponse)
    async def email_login_code_config(
        request: Request,
        response: Response,
        surface: Literal["learner", "sales_xray"] = Query(default="sales_xray"),
    ) -> EmailLoginCodeConfigResponse:
        _require_surface_host(request, settings, surface)
        consent_version = (settings.learner_consent_version or "").strip() or None
        enabled = settings.public_learner_tenant_id is not None and consent_version is not None
        response.headers["cache-control"] = "no-store"
        response.headers["pragma"] = "no-cache"
        return EmailLoginCodeConfigResponse(
            enabled=enabled,
            consent_version=consent_version,
            google_enabled=(
                settings.google_oauth_configured
                and not isinstance(identity_provider, DisabledIdentityProvider)
            ),
            apple_enabled=surface == "sales_xray" and "apple" in sign_in_providers,
            facebook_enabled=surface == "sales_xray" and "facebook" in sign_in_providers,
            pulse_enabled=surface == "sales_xray" and "pulse" in sign_in_providers,
            expires_in_seconds=int(EMAIL_LOGIN_CODE_TTL.total_seconds()),
            resend_after_seconds=int(EMAIL_LOGIN_RESEND_AFTER.total_seconds()),
        )

    @router.post(
        "/auth/email-code/request",
        response_model=EmailLoginCodeRequestResponse,
        status_code=status.HTTP_202_ACCEPTED,
    )
    async def request_email_login_code(
        request: Request,
        response: Response,
        body: EmailLoginCodeRequest,
    ) -> EmailLoginCodeRequestResponse:
        require_safe_origin(request, settings)
        _require_surface_host(request, settings, body.surface)
        _email_login_return_path(body.surface, body.return_path)
        consent_version = (settings.learner_consent_version or "").strip() or None
        codes: EmailLoginCodeService | None = None
        if settings.public_learner_tenant_id is not None and consent_version is not None:
            try:
                async with sessions() as database, database.begin():
                    codes = EmailLoginCodeService(
                        database,
                        challenge_secret=challenge_secret,
                        audit_tenant_id=settings.operations_tenant_id,
                    )
                    issue = await codes.begin(
                        email=body.email,
                        consent_accepted=body.consent,
                        age_attested=body.age_attested,
                        submitted_consent_version=body.consent_version,
                        required_consent_version=consent_version,
                    )
                    if issue is not None:
                        await OutboxRepository(database).enqueue(
                            EventEnvelope(
                                name=EMAIL_LOGIN_REQUEST_EVENT,
                                category=EventCategory.OPERATIONAL,
                                aggregate_type="email_login_code",
                                aggregate_id=issue.challenge_id,
                                tenant_id=None,
                                payload={
                                    "challenge_id": str(issue.challenge_id),
                                    "generation_id": str(issue.generation_id),
                                },
                            ),
                            dedupe_key=(
                                f"identity-email-login:{issue.challenge_id}:{issue.generation_id}"
                            ),
                        )
            except ValueError:
                # Malformed addresses and ineligible accounts receive the same
                # public acknowledgement as a queued sign-in email.
                pass
        if codes is not None and codes.used_up == "tries":
            raise EmailCodeTriesUsedUp
        if codes is not None and codes.used_up == "sent":
            raise EmailCodesUsedUp(
                "Too many codes for this email. Use the newest one. If it no longer works, "
                "choose another way to sign in or try again in an hour."
            )
        response.headers["cache-control"] = "no-store"
        response.headers["pragma"] = "no-cache"
        return EmailLoginCodeRequestResponse(
            accepted=True,
            expires_in_seconds=int(EMAIL_LOGIN_CODE_TTL.total_seconds()),
            resend_after_seconds=int(EMAIL_LOGIN_RESEND_AFTER.total_seconds()),
        )

    @router.post(
        "/auth/email-code/verify",
        response_model=EmailLoginCodeVerifyResponse,
    )
    async def verify_email_login_code(
        request: Request,
        response: Response,
        body: EmailLoginCodeVerifyRequest,
    ) -> EmailLoginCodeVerifyResponse:
        require_safe_origin(request, settings)
        _require_surface_host(request, settings, body.surface)
        return_path = _email_login_return_path(body.surface, body.return_path)
        consent_version = (settings.learner_consent_version or "").strip() or None
        if settings.public_learner_tenant_id is None or consent_version is None:
            raise EmailLoginCodeRejectedResponse("The email code is no longer valid.")
        sender = hashlib.sha256(
            f"{body.email.strip().lower()}\n{_client_address(request)}".encode()
        ).hexdigest()
        if code_tries.begin(sender):
            raise EmailCodeTriesUsedUp
        verified = None
        issued = None
        profile_complete = False
        try:
            async with sessions() as database, database.begin():
                verified = await EmailLoginCodeService(
                    database,
                    challenge_secret=challenge_secret,
                    audit_tenant_id=settings.operations_tenant_id,
                    first_wrong=lambda window: code_tries.first(sender, window),
                ).verify(
                    email=body.email,
                    code=body.code,
                    required_consent_version=consent_version,
                )
                person = verified.person
                if person is not None:
                    identity = _identity(database)
                    tenant_id = None
                    platform = (
                        company_platform(request.headers.get("user-agent"))
                        if _sales_xray_host(request, settings)
                        else None
                    )
                    companies_only = (
                        platform is not None
                        or settings.sales_xray_companies_only
                        and (body.surface == "sales_xray" or _sales_xray_host(request, settings))
                    )
                    if companies_only:
                        # This remains the audit anchor for consent, never a workspace.
                        tenant_id = settings.public_learner_tenant_id
                    elif verified.learner_provisioning_required:
                        tenant_id = await ensure_public_learner(database, person.id)
                    elif body.surface != "sales_xray":
                        candidate_tenant = settings.public_learner_tenant_id
                        membership = await database.scalar(
                            select(Membership).where(
                                Membership.tenant_id == candidate_tenant,
                                Membership.person_id == person.id,
                                Membership.role == MembershipRole.LEARNER.value,
                                Membership.status == MembershipStatus.ACTIVE.value,
                            )
                        )
                        if membership is not None:
                            tenant_id = candidate_tenant
                    if platform:
                        issued = await issue_phone(
                            database,
                            identity,
                            request,
                            settings,
                            person.id,
                            CompanyScope(platform, email=body.email.strip().lower()),
                        )
                    else:
                        issued = await identity.issue_authenticated_session(
                            person.id,
                            auto_select_tenant=not companies_only,
                            user_agent=request.headers.get("user-agent"),
                            ip_address=request.client.host if request.client else None,
                        )
                        await join_at_sign_in_best_effort(
                            database,
                            person.id,
                            settings=settings,
                            proved=body.email,
                            internal_tester_policy=getattr(
                                application.state, "internal_tester_policy", None
                            ),
                        )
                    if (
                        (companies_only or body.surface == "sales_xray")
                        and not verified.learner_provisioning_required
                        and not platform
                    ):
                        # The workspace last used, or the one with this person's
                        # Sales X-Ray data, never an empty Personal (24 Oct 2026).
                        # After the join, so a work address's organisation counts.
                        await restore_personal(database, person.id)
                        tenant_id = await sales_xray_home(
                            database,
                            person.id,
                            settings=settings,
                            exclude_session_id=issued.metadata.id,
                        )
                    if (
                        not platform
                        and tenant_id is not None
                        and not (companies_only and verified.learner_provisioning_required)
                    ):
                        await identity.select_tenant(issued.token, tenant_id)
                    if verified.consent_audit_required:
                        if (
                            not verified.learner_provisioning_required
                            or tenant_id is None
                            or person.consent_version != consent_version
                            or person.email_verified_at is None
                        ):
                            raise LearnerConsentRenewalUnavailable(
                                "The accepted learner consent could not be recorded."
                            )
                        await _record_learner_consent_acceptance(
                            database,
                            person_id=person.id,
                            consent_version=person.consent_version,
                            consented_at=person.consented_at,
                            session_id=issued.metadata.id,
                            tenant_id=tenant_id,
                            previous_consent_version=verified.previous_consent_version,
                            previous_consented_at=verified.previous_consented_at,
                            accepted_via="email_otp",
                        )
                    profile_complete = (
                        await get_sales_xray_profile(database, person_id=person.id)
                    ).profile_complete
        except ValueError:
            verified = None
        if verified is None or verified.person is None or issued is None:
            raise EmailLoginCodeRejectedResponse("The email code is no longer valid.")
        code_tries.right(sender)
        _set_session_cookie(response, issued.token, settings)
        response.headers["cache-control"] = "no-store"
        response.headers["pragma"] = "no-cache"
        return EmailLoginCodeVerifyResponse(
            authenticated=True,
            person_id=verified.person.id,
            email=verified.person.email or "",
            display_name=verified.person.display_name or verified.person.first_name,
            account_created=verified.account_created,
            profile_complete=profile_complete,
            return_path=return_path,
        )

    @router.post(
        "/auth/password/register",
        response_model=PasswordRegistrationResponse,
        status_code=status.HTTP_202_ACCEPTED,
    )
    async def register_password(
        request: Request,
        response: Response,
        body: PasswordRegistrationRequest,
    ) -> PasswordRegistrationResponse:
        require_safe_origin(request, settings)
        consent_version = (settings.learner_consent_version or "").strip()
        if not consent_version or settings.public_learner_tenant_id is None:
            raise PasswordRegistrationUnavailable(
                "Reviewed learner consent and the public learner context must be configured."
            )
        _require_current_learner_consent(
            settings,
            submitted_version=body.consent_version,
            configured_version=consent_version,
        )
        try:
            async with sessions() as database, database.begin():
                registration = await PasswordIdentityService(
                    database, token_secret=challenge_secret
                ).register(
                    email=body.email,
                    first_name=body.first_name,
                    whatsapp_number=body.whatsapp_number,
                    password=body.password,
                    consent_version=consent_version,
                    mark=request.cookies.get(_registration_cookie(settings)),
                )
                if registration.created and registration.challenge is not None:
                    await enqueue_password_email(
                        database,
                        challenge_id=registration.challenge.challenge_id,
                        person_id=registration.challenge.person_id,
                        kind=registration.challenge.kind.value,
                        course=body.course,
                        activity=body.activity,
                        next=body.next,
                    )
        except (PasswordAuthError, ValueError) as error:
            raise PasswordRequestInvalid(str(error)) from error
        # Deliberately identical for new and existing addresses.
        _set_registration_cookie(response, registration.mark, settings)
        response.headers["cache-control"] = "no-store"
        return PasswordRegistrationResponse(status="verification_required")

    @router.post("/auth/password/login", response_model=PasswordSessionResponse)
    async def login_password(
        request: Request,
        response: Response,
        body: PasswordLoginRequest,
    ) -> PasswordSessionResponse:
        require_safe_origin(request, settings)
        platform = company_platform(request.headers.get("user-agent"))
        if platform:
            _require_surface_host(request, settings, "sales_xray")
        account = hashlib.sha256(body.email.strip().lower().encode("utf-8")).hexdigest()
        wait = password_tries.begin(account)
        if wait:
            if platform:
                raise PasswordTriesLimited("Too many attempts. Try again later.")
            # The same answer whether or not the address has an account.
            raise PasswordTriesLimited(
                "Too many wrong passwords for this email. Sign in with an email code, or try "
                f"again in {-(-wait // 60)} minutes."
            )
        try:
            async with sessions() as database, database.begin():
                if platform and "@" not in body.email:
                    login = await authenticate_login(
                        database, body.email, body.password, body.new_password
                    )
                    if login.start_expires_at is not None:
                        password_tries.right(account)
                        raise HTTPException(409, "Choose your own password.")
                    issued = await issue_phone(
                        database,
                        _identity(database),
                        request,
                        settings,
                        login.person_id,
                        CompanyScope(platform, login_id=login.id),
                    )
                    await AuditRepository(database).append(
                        tenant_id=login.tenant_id,
                        actor_person_id=login.person_id,
                        session_id=issued.metadata.id,
                        action="identity.company_signed_in.v1",
                        resource_type="company_login",
                        resource_id=login.id,
                        payload={"platform": platform, "first_use": body.new_password is not None},
                    )
                    password_tries.right(account)
                    _set_session_cookie(response, issued.token, settings)
                    response.headers["cache-control"] = "no-store"
                    return PasswordSessionResponse(
                        authenticated=True,
                        person_id=login.person_id,
                        email="",
                        display_name=None,
                    )
                if body.new_password is not None:
                    raise InvalidPasswordCredentials("Unexpected password change.")
                person = await PasswordIdentityService(
                    database, token_secret=challenge_secret
                ).authenticate(email=body.email, password=body.password)
                identity = _identity(database)
                if not platform and _sales_xray_host(request, settings):
                    await join_at_sign_in_best_effort(
                        database,
                        person.id,
                        settings=settings,
                        internal_tester_policy=getattr(
                            application.state, "internal_tester_policy", None
                        ),
                    )
                if platform:
                    issued = await issue_phone(
                        database,
                        identity,
                        request,
                        settings,
                        person.id,
                        CompanyScope(platform, email=body.email.strip().lower()),
                    )
                    password_tries.right(account)
                    _set_session_cookie(response, issued.token, settings)
                    response.headers["cache-control"] = "no-store"
                    return PasswordSessionResponse(
                        authenticated=True,
                        person_id=person.id,
                        email=person.email or "",
                        display_name=person.display_name,
                    )
                else:
                    issued = await identity.issue_authenticated_session(
                        person.id,
                        auto_select_tenant=not (
                            settings.sales_xray_companies_only
                            and _sales_xray_host(request, settings)
                        ),
                        user_agent=request.headers.get("user-agent"),
                        ip_address=request.client.host if request.client else None,
                    )
                tenant_id = settings.public_learner_tenant_id
                if _sales_xray_host(request, settings):
                    await restore_personal(database, person.id)
                    home = await sales_xray_home(
                        database,
                        person.id,
                        settings=settings,
                        exclude_session_id=issued.metadata.id,
                    )
                    if home is not None:
                        await identity.select_tenant(issued.token, home)
                elif tenant_id is not None:
                    membership = await database.scalar(
                        select(Membership).where(
                            Membership.tenant_id == tenant_id,
                            Membership.person_id == person.id,
                            Membership.role == MembershipRole.LEARNER.value,
                            Membership.status == MembershipStatus.ACTIVE.value,
                        )
                    )
                    if membership is not None:
                        await identity.select_tenant(issued.token, tenant_id)
                signed_in = PasswordSessionResponse(
                    authenticated=True,
                    person_id=person.id,
                    email=person.email or "",
                    display_name=person.display_name,
                )
        except PasswordPolicyError as error:
            raise PasswordRequestInvalid(str(error)) from error
        except EmailVerificationRequired as error:
            password_tries.right(account)
            raise PasswordEmailVerificationRequired(str(error)) from error
        except (InvalidPasswordCredentials, ValueError) as error:
            raise PasswordCredentialsRejected("email or password is not valid") from error
        password_tries.right(account)
        _set_session_cookie(response, issued.token, settings)
        response.headers["cache-control"] = "no-store"
        return signed_in

    @router.post("/auth/password/recovery", response_model=PasswordRecoveryResponse)
    async def recover_password(
        request: Request,
        response: Response,
        body: PasswordRecoveryRequest,
    ) -> PasswordRecoveryResponse:
        require_safe_origin(request, settings)
        try:
            async with sessions() as database, database.begin():
                passwords = PasswordIdentityService(database, token_secret=challenge_secret)
                challenge = await passwords.begin_reset(email=body.email)
                if challenge is None:
                    # Recovery must also help a password account whose first
                    # verification email was missed. This remains a mailbox
                    # challenge, never a verification flag or a reset bypass.
                    # Ineligible/unknown addresses keep the same public reply.
                    challenge = await passwords.begin_verification(email=body.email)
                if challenge is not None:
                    await enqueue_password_email(
                        database,
                        challenge_id=challenge.challenge_id,
                        person_id=challenge.person_id,
                        kind=challenge.kind.value,
                        course=body.course,
                        activity=body.activity,
                        next=body.next,
                    )
        except (PasswordAuthError, ValueError):
            pass
        response.headers["cache-control"] = "no-store"
        return PasswordRecoveryResponse(accepted=True)

    @router.post(
        "/auth/password/resend-verification",
        response_model=PasswordRecoveryResponse,
    )
    async def resend_password_verification(
        request: Request,
        response: Response,
        body: PasswordRecoveryRequest,
    ) -> PasswordRecoveryResponse:
        require_safe_origin(request, settings)
        try:
            async with sessions() as database, database.begin():
                challenge = await PasswordIdentityService(
                    database, token_secret=challenge_secret
                ).begin_verification(email=body.email)
                if challenge is not None:
                    await enqueue_password_email(
                        database,
                        challenge_id=challenge.challenge_id,
                        person_id=challenge.person_id,
                        kind=challenge.kind.value,
                        course=body.course,
                        activity=body.activity,
                        next=body.next,
                    )
        except (PasswordAuthError, ValueError):
            pass
        response.headers["cache-control"] = "no-store"
        return PasswordRecoveryResponse(accepted=True)

    @router.post("/auth/password/verify", response_model=PasswordVerifiedResponse)
    async def verify_password_email(
        request: Request,
        response: Response,
        body: PasswordVerifyRequest,
    ) -> PasswordVerifiedResponse:
        require_safe_origin(request, settings)
        try:
            async with sessions() as database, database.begin():
                passwords = PasswordIdentityService(database, token_secret=challenge_secret)
                person = await passwords.consume_verification(body.token)
                companies_only = _sales_xray_host(request, settings) and (
                    settings.sales_xray_companies_only
                    or company_platform(request.headers.get("user-agent")) is not None
                )
                tenant_id = (
                    settings.public_learner_tenant_id
                    if companies_only
                    else await ensure_public_learner(database, person.id)
                )
                if tenant_id is None:
                    raise PasswordRegistrationUnavailable("Account setup is unavailable.")
                choose_password = await passwords.settle_registered_password(
                    person,
                    request.cookies.get(_registration_cookie(settings)),
                    audit_tenant_id=settings.operations_tenant_id or tenant_id,
                )
                identity = _identity(database)
                issued = await identity.issue_authenticated_session(
                    person.id,
                    auto_select_tenant=not companies_only,
                    user_agent=request.headers.get("user-agent"),
                    ip_address=request.client.host if request.client else None,
                )
                if not companies_only:
                    await identity.select_tenant(issued.token, tenant_id)
        except (InvalidEmailChallenge, ValueError) as error:
            raise PasswordChallengeRejected(str(error)) from error
        _set_session_cookie(response, issued.token, settings)
        response.headers["cache-control"] = "no-store"
        return PasswordVerifiedResponse(
            authenticated=True,
            person_id=person.id,
            email=person.email or "",
            display_name=person.display_name,
            choose_password=choose_password,
        )

    @router.post("/auth/password/reset", response_model=PasswordResetResponse)
    async def reset_password(
        request: Request,
        response: Response,
        body: PasswordResetRequest,
    ) -> PasswordResetResponse:
        require_safe_origin(request, settings)
        try:
            async with sessions() as database, database.begin():
                await PasswordIdentityService(
                    database, token_secret=challenge_secret
                ).consume_reset(body.token, body.new_password)
        except PasswordPolicyError as error:
            raise PasswordRequestInvalid(str(error)) from error
        except (InvalidEmailChallenge, ValueError) as error:
            raise PasswordChallengeRejected(str(error)) from error
        response.headers["cache-control"] = "no-store"
        return PasswordResetResponse(reset=True)

    @router.get("/onboarding", response_model=OnboardingResponse)
    async def get_onboarding(
        response: Response,
        auth: AuthenticatedTransaction = actor_dependency,
    ) -> OnboardingResponse:
        try:
            snapshot = await LearnerOnboardingService(auth.database).get(
                auth.resolved.actor.person_id
            )
        except OnboardingNotFound as error:
            raise OnboardingProfileUnavailable(str(error)) from error
        _set_onboarding_response_headers(response, snapshot)
        return _onboarding_response(snapshot)

    @router.put("/onboarding", response_model=OnboardingResponse)
    async def save_onboarding(
        request: Request,
        response: Response,
        body: OnboardingSaveRequest,
        if_match: Annotated[str | None, Header(alias="If-Match", max_length=96)] = None,
        idempotency_key: Annotated[
            str | None,
            Header(
                alias="Idempotency-Key",
                max_length=ONBOARDING_IDEMPOTENCY_KEY_MAX_LENGTH,
            ),
        ] = None,
        auth: AuthenticatedTransaction = actor_dependency,
    ) -> OnboardingResponse:
        require_safe_origin(request, settings)
        expected_revision = _onboarding_revision(if_match)
        command_key = _onboarding_idempotency_key(idempotency_key)
        command_key_digest = _onboarding_key_digest(command_key)
        request_digest = _onboarding_request_digest(
            body,
            expected_revision=expected_revision,
        )
        actor = auth.resolved.actor
        tenant_id = actor.tenant_id
        if tenant_id is None:
            raise OnboardingTenantRequired(
                "Select an active learner tenant before saving onboarding."
            )
        command, claimed = await _claim_onboarding_command(
            auth.database,
            tenant_id=tenant_id,
            actor_person_id=actor.person_id,
            key_digest=command_key_digest,
            request_digest=request_digest,
        )
        if not claimed:
            result_revision, result_updated_at = _onboarding_command_result(
                command,
                request_digest=request_digest,
            )
            try:
                snapshot = await LearnerOnboardingService(auth.database).get(
                    actor.person_id,
                    lock=True,
                )
            except OnboardingNotFound as error:
                raise OnboardingProfileUnavailable(str(error)) from error
            _require_onboarding_replay_snapshot(
                snapshot,
                result_revision=result_revision,
                result_updated_at=result_updated_at,
            )
            _set_onboarding_response_headers(response, snapshot)
            return _onboarding_response(snapshot)
        try:
            snapshot = await LearnerOnboardingService(auth.database).save(
                actor.person_id,
                expected_revision=expected_revision,
                experience_context=body.experience_context,
                learning_goal=body.learning_goal,
                practice_situation=body.practice_situation,
                weekly_minutes=body.weekly_minutes,
                status=body.status,
                current_step=body.current_step,
            )
        except OnboardingConcurrencyError as error:
            raise OnboardingChanged(str(error)) from error
        except OnboardingValidationError as error:
            raise OnboardingRequestInvalid(str(error)) from error
        except OnboardingNotFound as error:
            raise OnboardingProfileUnavailable(str(error)) from error
        await _complete_onboarding_command(auth.database, command, snapshot)
        await _append_onboarding_marker(
            auth,
            request,
            key_digest=command_key_digest,
            request_digest=request_digest,
            snapshot=snapshot,
        )
        _set_onboarding_response_headers(response, snapshot)
        return _onboarding_response(snapshot)

    def _learner_consent_document(version: str) -> LearnerConsentDocumentResponse:
        return LearnerConsentDocumentResponse(
            version=version,
            acknowledgement=learner_consent_acknowledgement(version),
        )

    async def _record_learner_consent_acceptance(
        database: AsyncSession,
        *,
        person_id: UUID,
        consent_version: str | None,
        consented_at: datetime | None,
        session_id: UUID,
        tenant_id: UUID,
        previous_consent_version: str | None,
        previous_consented_at: datetime | None,
        accepted_via: Literal["google", "facebook", "apple", "pulse", "email_otp"],
    ) -> None:
        """Append the canonical learner-consent audit for a signed full acceptance."""

        if not isinstance(consent_version, str) or not isinstance(consented_at, datetime):
            raise LearnerConsentRenewalUnavailable(
                "The accepted learner consent could not be recorded."
            )
        action = "identity.learner_consent_accepted.v1"
        existing = await database.scalar(
            select(AuditEvent).where(
                AuditEvent.tenant_id == tenant_id,
                AuditEvent.actor_person_id == person_id,
                AuditEvent.action == action,
                AuditEvent.resource_type == "person_consent",
                AuditEvent.resource_id == str(person_id),
                AuditEvent.occurred_at == consented_at,
            )
        )
        if existing is not None:
            return
        await AuditRepository(database).append(
            tenant_id=tenant_id,
            actor_person_id=person_id,
            session_id=session_id,
            action=action,
            resource_type="person_consent",
            resource_id=person_id,
            payload={
                "consent_version": consent_version,
                "previous_consent_version": previous_consent_version,
                "previous_consented_at": (
                    previous_consented_at.isoformat() if previous_consented_at else None
                ),
                "explicit_acceptance": True,
                "age_attestation": "18_plus_learner_declaration",
                "accepted_via": accepted_via,
                "terms_path": "/terms",
                "privacy_path": "/privacy",
            },
            reason=(
                "Learner accepted the current published Terms and Privacy notice via "
                + (
                    "email sign-in code."
                    if accepted_via == "email_otp"
                    else f"{_provider_label(accepted_via)} sign-in."
                )
            ),
            now=consented_at,
        )

    def _client_address(request: Request) -> str:
        return client_identity(
            request.scope,
            trusted_proxy_addresses=settings.rate_limit_trusted_proxy_addresses,
        )

    async def _record_connected_provider(
        database: AsyncSession,
        request: Request,
        *,
        person_id: UUID,
        provider: str,
    ) -> None:
        """Audit a Settings -> Connect link and email the account, in its transaction."""

        tenant_id = settings.public_learner_tenant_id
        if tenant_id is None:
            raise PasswordRegistrationUnavailable("The public learner context is not configured.")
        event = await AuditRepository(database).append(
            tenant_id=tenant_id,
            actor_person_id=person_id,
            action=PROVIDER_CONNECTED_ACTION,
            resource_type="person",
            resource_id=person_id,
            payload={"provider": provider, "ip_address": _client_address(request)},
            reason=f"The person connected {_provider_label(provider)} sign-in in Settings.",
        )
        await enqueue_provider_notice(database, event)

    async def _record_sign_in_refusal(
        request: Request,
        *,
        provider: str,
        error: ProviderEmailInUseError,
    ) -> None:
        """Record, apart from the rolled-back sign-in, that a provider was refused for an
        account's email. Best effort: the person still gets the refusal if this fails."""

        tenant_id = settings.public_learner_tenant_id
        if tenant_id is None or error.person_id is None:
            return
        try:
            async with sessions() as database, database.begin():
                await AuditRepository(database).append(
                    tenant_id=tenant_id,
                    actor_person_id=None,
                    actor_type="system",
                    action=SIGN_IN_REFUSED_ACTION,
                    resource_type="person",
                    resource_id=error.person_id,
                    payload={
                        "provider": provider,
                        "reason": error.reason,
                        "ip_address": _client_address(request),
                    },
                    reason=(
                        f"{_provider_label(provider)} sign-in was refused: its email "
                        "belongs to this account, which it may not join."
                    ),
                )
        except Exception:
            _LOGGER.warning("sign_in_refusal_not_recorded")

    async def _record_google_profile_claims_best_effort(
        database: AsyncSession,
        *,
        person_id: UUID,
        assertion: VerifiedProviderAssertion,
    ) -> GoogleProfileClaims:
        claims = normalize_google_claims(assertion)
        try:
            async with database.begin_nested():
                await record_google_profile_claims(
                    database,
                    person_id,
                    claims,
                    datetime.now(UTC),
                )
        except Exception:
            _LOGGER.warning("google_profile_claims_not_saved")
        return claims

    async def _prepare_google_profile_photo_best_effort(
        database: AsyncSession,
        *,
        person_id: UUID,
        assertion: VerifiedProviderAssertion,
        claims: GoogleProfileClaims,
    ) -> tuple[UUID, str, str] | None:
        if assertion.picture_url is None:
            try:
                async with database.begin_nested():
                    await clear_google_profile_photo(database, person_id)
            except Exception:
                _LOGGER.warning("google_profile_photo_clear_failed")
            return None
        picture_url = claims.picture_url
        if picture_url is None:
            return None
        source_sha256 = hashlib.sha256(picture_url.encode("utf-8")).hexdigest()
        try:
            async with database.begin_nested():
                should_fetch = await google_profile_photo_needs_fetch(
                    database,
                    person_id,
                    source_sha256,
                )
            if should_fetch:
                return person_id, picture_url, source_sha256
        except Exception:
            _LOGGER.warning("google_profile_photo_check_failed")
        return None

    async def _refresh_google_profile_photo(
        person_id: UUID,
        picture_url: str,
        source_sha256: str,
    ) -> None:
        try:
            jpeg = await fetch_google_profile_photo(picture_url)
        except Exception:
            _LOGGER.warning("google_profile_photo_fetch_failed")
            return
        if jpeg is None:
            return
        try:
            async with sessions() as database, database.begin():
                await save_google_profile_photo(
                    database,
                    person_id,
                    source_sha256=source_sha256,
                    jpeg=jpeg,
                    now=datetime.now(UTC),
                )
        except Exception:
            _LOGGER.warning("google_profile_photo_save_failed")

    async def _record_pulse_profile_best_effort(
        database: AsyncSession,
        *,
        person_id: UUID,
        state: str,
    ) -> tuple[UUID, str] | None:
        """Pulse's name, title, team and photo address for this person (display only)."""

        provider = sign_in_providers.get("pulse")
        claims_for = getattr(provider, "claims_for", None)
        claims = claims_for(state) if claims_for is not None else None
        if claims is None:
            return None
        try:
            async with database.begin_nested():
                picture = await record_pulse_profile(
                    database,
                    person_id=person_id,
                    claims=claims,
                    source="sign_in",
                    now=datetime.now(UTC),
                )
        except Exception:
            _LOGGER.warning("pulse_profile_not_saved")
            return None
        return None if picture is None else (person_id, picture)

    async def _refresh_pulse_profile_photo(person_id: UUID, picture_url: str) -> None:
        provider = sign_in_providers.get("pulse")
        issuer = getattr(provider, "issuer", None)
        if not isinstance(issuer, str):
            return
        jpeg = await fetch_pulse_photo(picture_url, issuer=issuer)
        if jpeg is None:
            return
        try:
            async with sessions() as database, database.begin():
                await save_pulse_photo(
                    database,
                    person_id=person_id,
                    picture_url=picture_url,
                    jpeg=jpeg,
                    now=datetime.now(UTC),
                )
        except Exception:
            _LOGGER.warning("pulse_profile_photo_save_failed")

    def _profile_photo_task(
        google: tuple[UUID, str, str] | None,
        pulse: tuple[UUID, str] | None,
    ) -> BackgroundTask | None:
        """The photo copies to make after the answer is sent (Google's, Pulse's or both)."""

        if google is None and pulse is None:
            return None

        async def run() -> None:
            if google is not None:
                await _refresh_google_profile_photo(*google)
            if pulse is not None:
                await _refresh_pulse_profile_photo(*pulse)

        return BackgroundTask(run)

    async def _prefill_sales_xray_profile_name(
        database: AsyncSession,
        *,
        person_id: UUID,
        session_id: UUID,
        tenant_id: UUID | None,
        assertion: VerifiedProviderAssertion,
    ) -> None:
        """Use a verified Google name only when the canonical learner name is absent."""

        if tenant_id is None:
            return
        validated = validate_verified_provider_assertion(assertion)
        if validated.display_name is None:
            return
        try:
            full_name = normalize_profile_name(validated.display_name)
        except ValueError:
            return
        snapshot = await get_sales_xray_profile(database, person_id=person_id)
        if snapshot.name is not None:
            return
        await update_sales_xray_profile(
            database,
            person_id=person_id,
            session_id=session_id,
            tenant_id=tenant_id,
            full_name=full_name,
            phone_number_e164=snapshot.phone_number_e164,
            expected_revision=snapshot.revision,
        )

    async def _learner_consent_response(
        auth: AuthenticatedTransaction,
        *,
        response: Response,
        replayed: bool = False,
    ) -> LearnerConsentResponse:
        version = (settings.learner_consent_version or "").strip()
        if not version:
            raise LearnerConsentRenewalUnavailable(
                "The current learner consent document is not configured."
            )
        person = await auth.database.scalar(
            select(Person).where(Person.id == auth.resolved.actor.person_id)
        )
        if person is None:
            raise LearnerConsentRenewalDenied("The authenticated learner account is unavailable.")
        recorded = person.consent_version
        current = recorded == version and person.consented_at is not None
        response.headers["cache-control"] = "no-store"
        return LearnerConsentResponse(
            status=(
                "current" if current else ("renewal_required" if recorded else "consent_required")
            ),
            current_version=version,
            recorded_version=recorded,
            consented_at=person.consented_at,
            document=_learner_consent_document(version),
            replayed=replayed,
        )

    @router.get("/me/consent", response_model=LearnerConsentResponse)
    async def get_learner_consent(
        response: Response,
        auth: AuthenticatedTransaction = actor_dependency,
    ) -> LearnerConsentResponse:
        return await _learner_consent_response(auth, response=response)

    @router.post("/me/consent/renew", response_model=LearnerConsentResponse)
    async def renew_learner_consent(
        request: Request,
        response: Response,
        body: LearnerConsentRenewalRequest,
        auth: AuthenticatedTransaction = actor_dependency,
    ) -> LearnerConsentResponse:
        require_safe_origin(request, settings)
        version = (settings.learner_consent_version or "").strip()
        if not version:
            raise LearnerConsentRenewalUnavailable(
                "The current learner consent document is not configured."
            )
        if body.expected_version != version:
            raise LearnerConsentVersionConflict(
                "The learner consent document changed. Reload it before accepting."
            )
        actor = auth.resolved.actor
        person = await auth.database.scalar(
            select(Person).where(Person.id == actor.person_id).with_for_update()
        )
        if (
            person is None
            or person.status != PersonStatus.ACTIVE.value
            or person.email_verified_at is None
        ):
            raise LearnerConsentRenewalDenied(
                "Only an active, email-verified learner can renew consent."
            )

        # The audit chain is the append-only consent history.  A person row is
        # only the current projection; earlier versions remain attributable and
        # verifiable in the chain and are never overwritten.
        on_learner = request.url.hostname == settings.public_app_url.host
        # The learner host always records and replays consent in its configured
        # tenant, even when an older session still has an organisation selected.
        tenant_id = (
            settings.public_learner_tenant_id
            if on_learner
            else actor.tenant_id or settings.public_learner_tenant_id
        )
        if tenant_id is None:
            raise LearnerConsentRenewalUnavailable(
                "A learner tenant is required to record consent safely."
            )
        action = "identity.learner_consent_accepted.v1"
        prior_events = list(
            (
                await auth.database.scalars(
                    select(AuditEvent)
                    .where(
                        AuditEvent.tenant_id == tenant_id,
                        AuditEvent.actor_person_id == actor.person_id,
                        AuditEvent.action == action,
                        AuditEvent.resource_type == "person_consent",
                        AuditEvent.resource_id == str(actor.person_id),
                    )
                    .order_by(AuditEvent.occurred_at.desc())
                )
            ).all()
        )
        existing = next(
            (
                event
                for event in prior_events
                if isinstance(event.payload, dict)
                and event.payload.get("consent_version") == version
            ),
            None,
        )
        if (
            existing is not None
            and person.consent_version == version
            and person.consented_at is not None
            and existing.occurred_at == person.consented_at
        ):
            # A retried acceptance is a read of the original durable decision.
            # Do not append a second history entry or refresh its timestamp.
            if on_learner and actor.tenant_id != settings.public_learner_tenant_id:
                learner_tenant = await ensure_public_learner(auth.database, actor.person_id)
                await auth.identity.select_tenant(auth.token, learner_tenant)
            return await _learner_consent_response(
                auth,
                response=response,
                replayed=True,
            )

        now = datetime.now(UTC)
        previous_version = person.consent_version
        previous_consented_at = person.consented_at
        person.consent_version = version
        person.consented_at = now
        person.revision += 1
        await AuditRepository(auth.database).append(
            tenant_id=tenant_id,
            actor_person_id=actor.person_id,
            session_id=actor.session_id,
            action=action,
            resource_type="person_consent",
            resource_id=actor.person_id,
            payload={
                "consent_version": version,
                "previous_consent_version": previous_version,
                "previous_consented_at": (
                    previous_consented_at.isoformat() if previous_consented_at else None
                ),
                "explicit_acceptance": True,
                "age_attestation": "18_plus_learner_declaration",
                "terms_path": "/terms",
                "privacy_path": "/privacy",
            },
            reason="Learner accepted the current published Terms and Privacy notice.",
            now=now,
        )
        if on_learner and actor.tenant_id != settings.public_learner_tenant_id:
            learner_tenant = await ensure_public_learner(auth.database, actor.person_id)
            await auth.identity.select_tenant(auth.token, learner_tenant)
        return await _learner_consent_response(auth, response=response)

    @router.get("/auth/google/start", name="google_auth_start")
    async def google_auth_start(
        request: Request,
        authorization_type: Annotated[ProviderAuthorizationType, Query(alias="action")],
        surface: Literal["learner", "admin", "coach", "sales_xray"] = "learner",
        return_path: str = "/home",
        consent: bool = False,
        age_attested: bool = False,
        client_consent_version: Annotated[
            str | None, Query(alias="consent_version", min_length=1, max_length=64)
        ] = None,
        app_challenge: Annotated[
            str | None, Query(min_length=43, max_length=43, pattern=r"^[A-Za-z0-9_-]{43}$")
        ] = None,
    ) -> Response:
        return await _start_provider_sign_in(
            "google",
            request,
            authorization_type=authorization_type,
            surface=surface,
            return_path=return_path,
            consent=consent,
            age_attested=age_attested,
            client_consent_version=client_consent_version,
            app_challenge=app_challenge,
        )

    @router.get("/auth/{provider_name}/start", name="sales_xray_provider_auth_start")
    async def sales_xray_provider_auth_start(
        request: Request,
        provider_name: Literal["facebook", "apple", "pulse"],
        authorization_type: Annotated[ProviderAuthorizationType, Query(alias="action")],
        surface: Literal["sales_xray"] = "sales_xray",
        return_path: str = "/home",
        consent: bool = False,
        age_attested: bool = False,
        client_consent_version: Annotated[
            str | None, Query(alias="consent_version", min_length=1, max_length=64)
        ] = None,
        app_challenge: Annotated[
            str | None, Query(min_length=43, max_length=43, pattern=r"^[A-Za-z0-9_-]{43}$")
        ] = None,
    ) -> Response:
        return await _start_provider_sign_in(
            provider_name,
            request,
            authorization_type=authorization_type,
            surface=surface,
            return_path=return_path,
            consent=consent,
            age_attested=age_attested,
            client_consent_version=client_consent_version,
            app_challenge=app_challenge,
        )

    @router.post("/auth/native/diagnostic", status_code=status.HTTP_204_NO_CONTENT)
    async def sales_xray_native_sign_in_diagnostic(
        request: Request, body: NativeSignInDiagnosticRequest
    ) -> Response:
        _require_surface_host(request, settings, "sales_xray")
        require_safe_origin(request, settings)
        _NATIVE_SIGN_IN_LOG.info(
            "native_sign_in_diagnostic",
            provider=body.provider,
            stage=body.stage,
            code=body.code,
            app_version=body.app_version,
        )
        return Response(
            status_code=status.HTTP_204_NO_CONTENT, headers={"cache-control": "no-store"}
        )

    @router.post("/auth/{provider_name}/native/start", name="sales_xray_native_sign_in_start")
    async def sales_xray_native_sign_in_start(
        request: Request,
        provider_name: Literal["google", "facebook"],
        body: NativeSignInStartRequest,
    ) -> Response:
        """The app's own sign-in (owner, 23 Oct 2026): Android's Google account sheet
        or the Facebook app, never the phone's browser.

        Same checks and transaction as the GET start; the answer is what the phone
        needs instead of a redirect. The page then posts the phone's token to
        ``/v1/auth/{provider}/native/finish``.
        """

        _require_surface_host(request, settings, "sales_xray")
        require_safe_origin(request, settings)
        return await _start_provider_sign_in(
            provider_name,
            request,
            authorization_type=body.action,
            surface="sales_xray",
            return_path=body.return_path,
            consent=body.consent,
            age_attested=body.age_attested,
            client_consent_version=body.consent_version,
            app_challenge=None,
            native=True,
        )

    @router.post("/auth/{provider_name}/native/finish", name="sales_xray_native_sign_in_finish")
    async def sales_xray_native_sign_in_finish(
        request: Request,
        provider_name: Literal["google", "facebook"],
    ) -> Response:
        """The page's form post with the phone's token; then exactly the callback."""

        _require_surface_host(request, settings, "sales_xray")
        require_safe_origin(request, settings)
        raw = await request.body()
        try:
            if len(raw) > 32_768:
                raise ValueError("form too large")
            fields = parse_qs(raw.decode("utf-8"), strict_parsing=True, max_num_fields=4)
        except (UnicodeDecodeError, ValueError):
            fields = {}
        if not fields or not set(fields) <= {"state", "token"}:
            # Malformed: the same failed answer as a malformed callback.
            fields = {"state": [], "token": []}
        response = await _finish_provider_sign_in(
            provider_name,
            request,
            state_values=fields.get("state", []),
            code_values=fields.get("token", []),
            error_values=[],
            native=True,
        )
        if request.headers.get("accept") == "application/json" and isinstance(
            response, RedirectResponse
        ):
            # Fetch callers read the same bounded result as form callers. Keep all
            # cookie changes and the callback's background task on the response.
            result = JSONResponse(
                {"completion_url": response.headers["location"]}, background=response.background
            )
            result.raw_headers.extend(
                (key, value)
                for key, value in response.raw_headers
                if key not in {b"location", b"content-length", b"content-type"}
            )
            return result
        return response

    async def _start_provider_sign_in(
        provider_name: str,
        request: Request,
        *,
        authorization_type: ProviderAuthorizationType,
        surface: str,
        return_path: str,
        consent: bool,
        age_attested: bool,
        client_consent_version: str | None,
        app_challenge: str | None,
        native: bool = False,
    ) -> Response:
        _require_surface_host(request, settings, surface)
        if provider_name != "google" and surface != "sales_xray":
            raise InvalidAuthTransaction("This sign-in provider is only offered by Sales XRay.")
        selected_provider = sign_in_providers.get(provider_name)
        if selected_provider is None:
            raise IdentityProviderUnavailable("This sign-in provider is not configured.")
        native_answer: dict[str, str] = {}
        if native:
            # Sign-in and sign-up only: Settings -> Connect stays a browser page.
            facebook_token = settings.facebook_login_client_token
            if (
                surface != "sales_xray"
                or authorization_type is ProviderAuthorizationType.LINK
                or isinstance(selected_provider, DisabledIdentityProvider)
                or getattr(selected_provider, "verify_native_token", None) is None
            ):
                raise IdentityProviderUnavailable("Sign-in on this phone is not offered here.")
            if provider_name == "google":
                native_answer = {"client_id": selected_provider.audience}
            elif facebook_token is not None and facebook_token.get_secret_value().strip():
                # Meta's client token is made to sit inside apps; the app needs it
                # with the app ID to start the Facebook SDK for this environment.
                native_answer = {
                    "app_id": selected_provider.audience,
                    "client_token": facebook_token.get_secret_value().strip(),
                }
            else:
                raise IdentityProviderUnavailable("Facebook on this phone is not set up here.")
        safe_return_path = normalize_return_path(return_path)
        if app_challenge is not None and surface != "sales_xray":
            raise InvalidAuthTransaction("Only the Sales XRay app can take a sign-in back.")
        if age_attested and (surface != "sales_xray" or not consent):
            raise LearnerConsentRequired(
                "The current learner acknowledgement must be accepted before continuing."
            )
        connect_flow: UUID | None = None
        if surface == "sales_xray" and authorization_type is ProviderAuthorizationType.LINK:
            # Settings -> Connect (owner, 20 Oct 2026): a signed-in person adds a
            # provider by page redirect, right after a sign-in. Not from the phone
            # app's browser tab, which holds no Sales Xray session.
            connect_flow = sales_xray_completion_flow_id(safe_return_path)
            if connect_flow is None:
                raise InvalidAuthTransaction(
                    "Use the current Sales XRay completion flow to continue."
                )
            if app_challenge is not None:
                return _sales_xray_auth_result_response(
                    settings,
                    host=request.url.hostname,
                    result="failed",
                    transaction_cookie_names=(),
                    flow_id=connect_flow,
                )
        if (
            surface == "sales_xray"
            and authorization_type is ProviderAuthorizationType.AUTHENTICATE
            and consent
            and age_attested
        ):
            # One consent-aware Google button serves new and existing people.
            # REGISTER already resolves a linked provider key to the same person;
            # it never links another person's account by an email match.
            authorization_type = ProviderAuthorizationType.REGISTER
        if (
            surface in {"admin", "coach"}
            and authorization_type is ProviderAuthorizationType.REGISTER
        ):
            raise AdminRegistrationUnavailable(
                "Studio and admin identities must be provisioned through the reviewed identity "
                "and membership bootstrap path before they can sign in with Google."
            )
        if (
            surface in {"learner", "sales_xray"}
            and authorization_type is ProviderAuthorizationType.REGISTER
        ):
            if not consent:
                raise LearnerConsentRequired(
                    "Explicit learner consent is required before Google registration."
                )
            if surface == "sales_xray" and client_consent_version is None:
                raise LearnerConsentRequired(
                    "Review the current Academy Terms and Privacy Policy before continuing."
                )
            if surface == "sales_xray" and not age_attested:
                raise LearnerConsentRequired(
                    "Accept the full learner acknowledgement before creating or updating "
                    "an account."
                )
            consent_version = (settings.learner_consent_version or "").strip()
            if settings.public_learner_tenant_id is None or not consent_version:
                raise PasswordRegistrationUnavailable(
                    "Reviewed learner consent and the public learner context must be configured."
                )
            _require_current_learner_consent(
                settings,
                submitted_version=client_consent_version,
                configured_version=consent_version,
            )
        else:
            consent_version = None
        if surface == "sales_xray" and sales_xray_completion_flow_id(safe_return_path) is None:
            raise InvalidAuthTransaction(
                "Use the current Sales XRay completion flow to continue sign-in."
            )
        audience = selected_provider.audience
        person_id: UUID | None = None
        async with sessions() as database, database.begin():
            identity = _identity(database)
            if authorization_type is ProviderAuthorizationType.LINK:
                try:
                    token = _session_cookie(request, settings)
                    if token is None:  # pragma: no cover - required cookie narrows this value
                        raise AuthenticationRequired(
                            "A valid Authority Closers session is required."
                        )
                    resolved = await identity.resolve_actor(token)
                except (AuthenticationRequired, IdentityServiceError):
                    if connect_flow is None:
                        raise
                    return _sales_xray_auth_result_response(
                        settings,
                        host=request.url.hostname,
                        result="failed",
                        transaction_cookie_names=(),
                        flow_id=connect_flow,
                    )
                person_id = resolved.actor.person_id
                if connect_flow is not None and not await session_is_fresh(
                    database, resolved.actor.session_id, datetime.now(UTC)
                ):
                    return _sales_xray_auth_result_response(
                        settings,
                        host=request.url.hostname,
                        result="fresh_sign_in",
                        transaction_cookie_names=(),
                        flow_id=connect_flow,
                    )
            issued = await identity.begin_provider_authorization(
                authorization_type,
                audience,
                person_id=person_id,
            )
        transaction = AuthTransaction.from_issued(
            issued,
            surface=surface,
            return_path=safe_return_path,
            consent_version=consent_version,
            age_attested=(surface == "sales_xray" and age_attested),
            app_challenge=app_challenge,
            provider=provider_name,
        )
        if surface == "sales_xray":
            # An external provider can return in the system browser. Keep the
            # originating client's restrictions with the signed transaction.
            phone_platform = company_platform(request.headers.get("user-agent"))
            if app_challenge and not phone_platform:
                hint = request.query_params.get("company_app")
                if hint in {"ios", "android"}:
                    phone_platform = hint
            if phone_platform:
                transaction = replace(transaction, company_platform=phone_platform)
        response: Response
        if native:
            response = JSONResponse(
                {"state": transaction.state, "nonce": transaction.nonce, **native_answer}
            )
        else:
            redirect_uri = _surface_callback_uri(
                settings, surface, provider_name, host=request.url.hostname
            )
            await _prepare_provider(selected_provider)
            authorization_url = selected_provider.authorization_url(
                transaction,
                redirect_uri=redirect_uri,
            )
            response = RedirectResponse(authorization_url, status_code=status.HTTP_303_SEE_OTHER)
        _prune_oauth_transaction_cookies(request, response, settings, codec)
        if surface == "sales_xray":
            _delete_sales_xray_completion_cookie(response)
        _set_oauth_transaction_cookie(
            response,
            codec.encode(transaction),
            settings,
            state=transaction.state,
        )
        response.headers["cache-control"] = "no-store"
        response.headers["pragma"] = "no-cache"
        return response

    @router.get("/auth/google/callback", name="google_auth_callback")
    async def google_auth_callback(
        request: Request,
        state_value: Annotated[str | None, Query(alias="state")] = None,
        code: str | None = None,
        provider_error: Annotated[str | None, Query(alias="error")] = None,
    ) -> Response:
        del state_value, code, provider_error  # read below with their repeats
        return await _finish_provider_sign_in(
            "google",
            request,
            state_values=request.query_params.getlist("state"),
            code_values=request.query_params.getlist("code"),
            error_values=request.query_params.getlist("error"),
        )

    @router.post("/auth/apple/callback", name="apple_auth_form_post")
    async def apple_auth_form_post(request: Request) -> Response:
        """Apple's form_post: sealed into a two-minute cookie, then a same-site GET.

        Apple posts cross-site, so the SameSite=Lax transaction cookie is missing
        here. Nothing is decided in this step; the GET callback runs every check.
        """

        def failed() -> Response:
            return _sales_xray_auth_result_response(
                settings,
                host=request.url.hostname,
                result="failed",
                transaction_cookie_names=(),
            )

        _require_surface_host(request, settings, "sales_xray")
        raw = await request.body()
        if len(raw) > _APPLE_FORM_POST_MAX_BYTES:
            return failed()
        try:
            fields = parse_qs(raw.decode("utf-8"), strict_parsing=True, max_num_fields=8)
        except (UnicodeDecodeError, ValueError):
            return failed()
        if not set(fields) <= {"state", "code", "id_token", "user", "error"} or any(
            len(values) != 1 for values in fields.values()
        ):
            return failed()
        state = fields.get("state", [""])[0]
        code = fields.get("code", [None])[0]
        error = fields.get("error", [None])[0]
        if (
            _OAUTH_STATE_PATTERN.fullmatch(state) is None
            or (code is None) == (error is None)
            or code is not None
            and (len(code) > 4096 or not code.isascii())
            or error is not None
            and len(error) > 200
        ):
            return failed()
        first_name, last_name = apple_user_name(fields.get("user", [None])[0])
        try:
            sealed = apple_return_codec.encode(
                state=state,
                code=code,
                error=error,
                first_name=first_name,
                last_name=last_name,
            )
        except InvalidAuthTransaction:
            return failed()
        response = RedirectResponse(
            f"{_surface_origin(settings, 'sales_xray', request.url.hostname)}"
            "/v1/auth/apple/callback?" + urlencode({"state": state}),
            status_code=status.HTTP_303_SEE_OTHER,
        )
        response.set_cookie(
            _apple_return_cookie_name(settings, state),
            sealed,
            max_age=APPLE_FORM_POST_TTL_SECONDS,
            httponly=True,
            secure=settings.secure_cookies,
            samesite="lax",
            path=_APPLE_RETURN_COOKIE_PATH,
        )
        response.headers["cache-control"] = "no-store"
        response.headers["pragma"] = "no-cache"
        response.headers["referrer-policy"] = "no-referrer"
        return response

    @router.post("/me/sign-in-methods/{provider_name}/connect", name="sign_in_method_connect")
    async def connect_sign_in_method(
        request: Request,
        provider_name: Literal["google", "apple", "facebook", "pulse"],
        body: SignInMethodConnectRequest,
    ) -> Response:
        """Settings -> Connect: the provider address for a signed-in, fresh session.

        The answer sets the sign-in transaction cookie; the page then goes to
        ``redirect_url`` (a full-page redirect, never a pop-up).
        """

        def refuse(status_code: int, code: str, detail: str) -> JSONResponse:
            return JSONResponse(
                {"detail": detail, "code": code},
                status_code=status_code,
                headers={"cache-control": "no-store", "pragma": "no-cache"},
            )

        _require_surface_host(request, settings, "sales_xray")
        try:
            require_safe_origin(request, settings)
        except DomainError:
            return refuse(403, "origin", "Use this Sales XRay page to continue.")
        try:
            presented_staff_key = staff_key(request, settings)
        except AuthenticationRequired:
            presented_staff_key = "refused"
        if presented_staff_key is not None:
            return refuse(403, "staff_key", "Sign in to connect a sign-in method.")
        if SALES_XRAY_APP_USER_AGENT.search(request.headers.get("user-agent") or ""):
            # The app opens provider pages in the phone's browser, which has no
            # Sales Xray session to connect to.
            return refuse(
                409,
                "app_not_supported",
                "Connect sign-in methods from a computer or your phone's browser.",
            )
        stored_return = _settings_return_stored(body.return_to)
        if stored_return is None:
            return refuse(422, "return_to", "Come back to a Sales XRay page.")
        selected_provider = sign_in_providers.get(provider_name)
        if selected_provider is None or isinstance(selected_provider, DisabledIdentityProvider):
            return refuse(404, "not_configured", "This sign-in method isn't offered here.")
        try:
            token = _session_cookie(request, settings)
        except AuthenticationRequired:
            return refuse(401, "sign_in", "Sign in to connect a sign-in method.")
        if token is None:  # pragma: no cover - required session cookie narrows this value
            return refuse(401, "sign_in", "Sign in to connect a sign-in method.")
        async with sessions() as database, database.begin():
            identity = _identity(database)
            try:
                resolved = await identity.resolve_actor(token)
            except IdentityServiceError:
                return refuse(401, "sign_in", "Sign in to connect a sign-in method.")
            person_id = resolved.actor.person_id
            if not await session_is_fresh(database, resolved.actor.session_id, datetime.now(UTC)):
                return refuse(
                    403,
                    "fresh_sign_in",
                    "For your safety, sign in again, then connect within 10 minutes.",
                )
            already = await provider_account_count(database, person_id, provider_name)
            if not may_add_account(provider_name, already):
                if provider_name in MULTI_ACCOUNT_PROVIDERS:
                    return refuse(
                        409,
                        "account_limit",
                        f"You can connect up to {MAX_PROVIDER_ACCOUNTS}"
                        f" {_provider_label(provider_name)} accounts. Remove one first.",
                    )
                return refuse(
                    409,
                    "already_connected",
                    f"{_provider_label(provider_name)} is already connected.",
                )
            issued = await identity.begin_provider_authorization(
                ProviderAuthorizationType.LINK,
                selected_provider.audience,
                person_id=person_id,
            )
        transaction = AuthTransaction.from_issued(
            issued,
            surface="sales_xray",
            return_path=stored_return,
            provider=provider_name,
        )
        try:
            await _prepare_provider(selected_provider)
        except IdentityProviderUnavailable:
            return refuse(503, "unavailable", "This sign-in method isn't reachable right now.")
        response = JSONResponse(
            {
                "redirect_url": selected_provider.authorization_url(
                    transaction,
                    redirect_uri=_surface_callback_uri(
                        settings, "sales_xray", provider_name, host=request.url.hostname
                    ),
                )
            },
            headers={"cache-control": "no-store", "pragma": "no-cache"},
        )
        _prune_oauth_transaction_cookies(request, response, settings, codec)
        _set_oauth_transaction_cookie(
            response,
            codec.encode(transaction),
            settings,
            state=transaction.state,
        )
        return response

    async def _finish_settings_connect(
        provider_name: str,
        request: Request,
        transaction: AuthTransaction,
        *,
        settings_return: str,
        state_value: str,
        code: str | None,
        provider_error: str | None,
        transaction_cookie_names: tuple[str, ...],
    ) -> Response:
        """Link the provider to the signed-in person; never a new or another account."""

        def back(
            *,
            connected: str | None = None,
            error: Literal["in_use", "cancelled", "failed", "limit"] | None = None,
        ) -> Response:
            return _settings_connect_response(
                settings,
                settings_return,
                host=request.url.hostname,
                transaction_cookie_names=transaction_cookie_names,
                connected=connected,
                error=error,
            )

        if provider_error is not None:
            return back(error="cancelled")
        if code is None:
            return back(error="failed")
        try:
            session_token = _session_cookie(request, settings, required=False)
        except AuthenticationRequired:
            session_token = None
        if session_token is None:
            return back(error="failed")
        try:
            assertion = await sign_in_providers.get(
                provider_name, DisabledIdentityProvider()
            ).exchange_code(
                code,
                transaction,
                callback_state=state_value,
                redirect_uri=_surface_callback_uri(
                    settings, "sales_xray", provider_name, host=request.url.hostname
                ),
            )
        except (IdentityProviderRejected, IdentityProviderUnavailable):
            return back(error="failed")
        try:
            async with sessions() as database, database.begin():
                identity = _identity(database)
                linked, newly_linked = await identity.connect_provider_for_session(
                    session_token,
                    transaction.transaction_id,
                    assertion,
                    pkce_verifier=transaction.pkce_verifier,
                )
                if newly_linked:
                    await _enforce_account_limit(database, linked.person_id, provider_name)
                    await _record_connected_provider(
                        database,
                        request,
                        person_id=linked.person_id,
                        provider=provider_name,
                    )
        except _AccountLimitReached:
            return back(error="limit")
        except ConflictingProviderIdentityError:
            return back(error="in_use")
        except (
            IdentityServiceError,
            PasswordRegistrationUnavailable,
            SQLAlchemyError,
            OSError,
            TimeoutError,
        ):
            return back(error="failed")
        return back(connected=provider_name)

    @router.get("/auth/{provider_name}/callback", name="sales_xray_provider_auth_callback")
    async def sales_xray_provider_auth_callback(
        request: Request,
        provider_name: Literal["facebook", "apple", "pulse"],
    ) -> Response:
        state_values = request.query_params.getlist("state")
        if provider_name in {"facebook", "pulse"}:
            return await _finish_provider_sign_in(
                provider_name,
                request,
                state_values=state_values,
                code_values=request.query_params.getlist("code"),
                error_values=request.query_params.getlist("error"),
            )
        # Apple: only what its own form_post sealed counts, never the query.
        code_values: list[str] = []
        error_values: list[str] = []
        apple_name: tuple[str | None, str | None] = (None, None)
        cookie_name: str | None = None
        if len(state_values) == 1 and _OAUTH_STATE_PATTERN.fullmatch(state_values[0]):
            cookie_name = _apple_return_cookie_name(settings, state_values[0])
            try:
                sealed = _single_raw_cookie(
                    request,
                    name=cookie_name,
                    pattern=_APPLE_RETURN_COOKIE_VALUE_PATTERN,
                    required=False,
                )
                posted = apple_return_codec.decode(sealed) if sealed is not None else None
            except (_InvalidRawCookie, InvalidAuthTransaction):
                posted = None
            if posted is not None and hmac.compare_digest(posted.state, state_values[0]):
                code_values = [posted.code] if posted.code is not None else []
                error_values = [posted.error] if posted.error is not None else []
                apple_name = (posted.first_name, posted.last_name)
        response = await _finish_provider_sign_in(
            "apple",
            request,
            state_values=state_values,
            code_values=code_values,
            error_values=error_values,
            apple_name=apple_name,
        )
        if cookie_name is not None:
            response.delete_cookie(
                cookie_name,
                httponly=True,
                secure=settings.secure_cookies,
                samesite="lax",
                path=_APPLE_RETURN_COOKIE_PATH,
            )
        return response

    async def _finish_provider_sign_in(
        provider_name: str,
        request: Request,
        *,
        state_values: list[str],
        code_values: list[str],
        error_values: list[str],
        apple_name: tuple[str | None, str | None] = (None, None),
        native: bool = False,
    ) -> Response:
        # A Google ID token from the phone is longer than an authorization code.
        code_limit = 16_384 if native else 4096
        malformed_callback = (
            len(state_values) != 1
            or re.fullmatch(r"[A-Za-z0-9_-]{32,160}", state_values[0] if state_values else "")
            is None
            or len(code_values) > 1
            or len(error_values) > 1
            or bool(code_values)
            and bool(error_values)
            or bool(code_values)
            and (
                not code_values[0]
                or len(code_values[0]) > code_limit
                or not code_values[0].isascii()
            )
            or bool(error_values)
            and (not error_values[0] or len(error_values[0]) > 200)
        )
        if malformed_callback:
            error = InvalidAuthTransaction("The callback parameters are invalid.")
            if settings.is_sales_xray_host(request.url.hostname):
                return _sales_xray_auth_result_response(
                    settings,
                    host=request.url.hostname,
                    result="failed",
                    transaction_cookie_names=(),
                )
            return _invalid_oauth_callback_response(
                request,
                settings,
                error,
                transaction_cookie_names=(),
            )
        state_value = state_values[0]
        code = code_values[0] if code_values else None
        provider_error = error_values[0] if error_values else None
        transaction_cookie_names: tuple[str, ...] = ()
        completion_flow_id: UUID | None = None
        settings_return: str | None = None
        try:
            transaction_cookie_name, encoded_transaction = _callback_oauth_transaction_cookie(
                request,
                settings,
                state=state_value,
            )
            transaction_cookie_names = _oauth_transaction_cookie_names_to_clear(
                request,
                settings,
                selected_name=transaction_cookie_name,
                selected_value=encoded_transaction,
            )
            transaction = codec.decode(encoded_transaction)
            _require_surface_host(request, settings, transaction.surface)
            if transaction.surface == "sales_xray":
                completion_flow_id = sales_xray_completion_flow_id(transaction.return_path)
                if (
                    completion_flow_id is None
                    and transaction.authorization_type is ProviderAuthorizationType.LINK
                    and _SETTINGS_RETURN_STORED.fullmatch(transaction.return_path) is not None
                ):
                    # Settings -> Connect started by POST .../connect.
                    settings_return = transaction.return_path
                elif completion_flow_id is None:
                    raise InvalidAuthTransaction("The Sales XRay completion flow is invalid.")
            if (
                transaction.surface == "sales_xray"
                and transaction.authorization_type is ProviderAuthorizationType.REGISTER
                and not transaction.age_attested
            ):
                raise InvalidAuthTransaction(
                    "The full learner acknowledgement is not bound to this transaction."
                )
            if transaction.age_attested and transaction.surface != "sales_xray":
                raise InvalidAuthTransaction(
                    "The learner acknowledgement is not valid for this application surface."
                )
            if not hmac.compare_digest(transaction.state, state_value):
                raise InvalidAuthTransaction("The callback state does not match the transaction.")
            if transaction.provider != provider_name:
                raise InvalidAuthTransaction("The sign-in transaction belongs to another provider.")
            if native and (settings_return is not None or transaction.app_challenge is not None):
                raise InvalidAuthTransaction("This sign-in was not started on this phone.")
        except InvalidAuthTransaction as error:
            if not transaction_cookie_names:
                transaction_cookie_names = _oauth_callback_failure_cookie_names(
                    request,
                    settings,
                    state=state_value,
                )
            if settings_return is not None:
                return _settings_connect_response(
                    settings,
                    settings_return,
                    host=request.url.hostname,
                    transaction_cookie_names=transaction_cookie_names,
                    error="failed",
                )
            if settings.is_sales_xray_host(request.url.hostname):
                return _sales_xray_auth_result_response(
                    settings,
                    host=request.url.hostname,
                    result="failed",
                    transaction_cookie_names=transaction_cookie_names,
                    flow_id=completion_flow_id,
                )
            return _invalid_oauth_callback_response(
                request,
                settings,
                error,
                transaction_cookie_names=transaction_cookie_names,
            )
        if settings_return is not None:
            return await _finish_settings_connect(
                provider_name,
                request,
                transaction,
                settings_return=settings_return,
                state_value=state_value,
                code=code,
                provider_error=provider_error,
                transaction_cookie_names=transaction_cookie_names,
            )
        app_handoff = transaction.app_challenge is not None
        if provider_error is not None:
            if transaction.surface == "learner":
                return _learner_oauth_recovery_response(
                    settings,
                    result="provider_rejected",
                    transaction_cookie_names=transaction_cookie_names,
                    transaction_return_path=transaction.return_path,
                )
            if transaction.surface == "sales_xray":
                return _sales_xray_auth_result_response(
                    settings,
                    host=request.url.hostname,
                    result="failed",
                    transaction_cookie_names=transaction_cookie_names,
                    flow_id=completion_flow_id,
                    app_handoff=app_handoff,
                )
            return _oauth_terminal_problem_response(
                request,
                settings,
                IdentityProviderRejected("The identity provider stopped the sign-in attempt."),
                transaction_cookie_names=transaction_cookie_names,
            )
        if code is None:
            if transaction.surface == "sales_xray":
                return _sales_xray_auth_result_response(
                    settings,
                    host=request.url.hostname,
                    result="failed",
                    transaction_cookie_names=transaction_cookie_names,
                    flow_id=completion_flow_id,
                    app_handoff=app_handoff,
                )
            return _invalid_oauth_callback_response(
                request,
                settings,
                InvalidAuthTransaction("The callback authorization code is missing."),
                transaction_cookie_names=transaction_cookie_names,
            )
        try:
            presented_session_token = _session_cookie(request, settings, required=False)
        except AuthenticationRequired as error:
            if transaction.surface == "sales_xray":
                return _sales_xray_auth_result_response(
                    settings,
                    host=request.url.hostname,
                    result="failed",
                    transaction_cookie_names=transaction_cookie_names,
                    flow_id=completion_flow_id,
                    app_handoff=app_handoff,
                )
            return _oauth_terminal_problem_response(
                request,
                settings,
                error,
                transaction_cookie_names=transaction_cookie_names,
            )
        if (
            transaction.surface in {"learner", "sales_xray"}
            and transaction.authorization_type is ProviderAuthorizationType.REGISTER
        ):
            required_consent_version = (settings.learner_consent_version or "").strip()
            if (
                not transaction.consent_version
                or not required_consent_version
                or not hmac.compare_digest(
                    transaction.consent_version,
                    required_consent_version,
                )
            ):
                if transaction.surface == "sales_xray":
                    return _sales_xray_auth_result_response(
                        settings,
                        host=request.url.hostname,
                        result="review_terms",
                        transaction_cookie_names=transaction_cookie_names,
                        flow_id=completion_flow_id,
                        app_handoff=app_handoff,
                    )
                return _oauth_terminal_problem_response(
                    request,
                    settings,
                    PasswordRegistrationUnavailable(
                        "The learner consent version is no longer available for this registration."
                    ),
                    transaction_cookie_names=transaction_cookie_names,
                )
        link_session_token = presented_session_token
        if (
            transaction.authorization_type is ProviderAuthorizationType.LINK
            and link_session_token is None
        ):
            if transaction.surface == "sales_xray":
                return _sales_xray_auth_result_response(
                    settings,
                    host=request.url.hostname,
                    result="failed",
                    transaction_cookie_names=transaction_cookie_names,
                    flow_id=completion_flow_id,
                    app_handoff=app_handoff,
                )
            return _oauth_terminal_problem_response(
                request,
                settings,
                AuthenticationRequired("A valid Authority Closers session is required."),
                transaction_cookie_names=transaction_cookie_names,
            )
        redirect_uri = _surface_callback_uri(
            settings, transaction.surface, provider_name, host=request.url.hostname
        )
        selected_provider = sign_in_providers.get(provider_name, DisabledIdentityProvider())
        try:
            if native:
                # The phone's own sign-in: a Google ID token or a Facebook user token.
                verify_native_token = getattr(selected_provider, "verify_native_token", None)
                if verify_native_token is None:
                    raise IdentityProviderUnavailable("Sign-in on this phone is not offered here.")
                assertion = await verify_native_token(code, transaction, callback_state=state_value)
            else:
                assertion = await selected_provider.exchange_code(
                    code,
                    transaction,
                    callback_state=state_value,
                    redirect_uri=redirect_uri,
                )
        except IdentityProviderRejected as rejection:
            if transaction.surface == "learner":
                return _learner_oauth_recovery_response(
                    settings,
                    result="provider_rejected",
                    transaction_cookie_names=transaction_cookie_names,
                    transaction_return_path=transaction.return_path,
                )
            if transaction.surface == "sales_xray":
                return _sales_xray_auth_result_response(
                    settings,
                    host=request.url.hostname,
                    result=(
                        "no_email"
                        if isinstance(rejection, IdentityProviderEmailMissing)
                        else "failed"
                    ),
                    transaction_cookie_names=transaction_cookie_names,
                    flow_id=completion_flow_id,
                    app_handoff=app_handoff,
                )
            return _oauth_terminal_problem_response(
                request,
                settings,
                IdentityProviderRejected("The identity provider rejected the sign-in attempt."),
                transaction_cookie_names=transaction_cookie_names,
            )
        except IdentityProviderUnavailable:
            if transaction.surface == "learner":
                return _learner_oauth_recovery_response(
                    settings,
                    result="provider_unavailable",
                    transaction_cookie_names=transaction_cookie_names,
                    transaction_return_path=transaction.return_path,
                )
            if transaction.surface == "sales_xray":
                return _sales_xray_auth_result_response(
                    settings,
                    host=request.url.hostname,
                    result="unavailable",
                    transaction_cookie_names=transaction_cookie_names,
                    flow_id=completion_flow_id,
                    app_handoff=app_handoff,
                )
            return _oauth_terminal_problem_response(
                request,
                settings,
                IdentityProviderUnavailable("The identity provider is temporarily unavailable."),
                transaction_cookie_names=transaction_cookie_names,
            )
        if provider_name == "apple" and any(apple_name):
            # Apple sends the name once, with the first sign-in's form_post.
            assertion = replace(
                assertion,
                display_name=" ".join(part for part in apple_name if part),
                given_name=apple_name[0],
                family_name=apple_name[1],
            )
        # Facebook asserts no email verification: no organisation joins by email.
        platform = (
            (transaction.company_platform or company_platform(request.headers.get("user-agent")))
            if transaction.surface == "sales_xray"
            else None
        )
        companies_only = (
            platform is not None or settings.sales_xray_companies_only
        ) and transaction.surface == "sales_xray"
        joins_by_email = not platform and provider_name != "facebook"
        session_token: str | None = None
        issued_session_id: UUID | None = None
        photo_refresh: tuple[UUID, str, str] | None = None
        pulse_photo: tuple[UUID, str] | None = None
        try:
            async with sessions() as database, database.begin():
                identity = _identity(database)
                if transaction.authorization_type is ProviderAuthorizationType.REGISTER:
                    registered = await identity.register_verified_provider(
                        transaction.transaction_id,
                        assertion,
                        pkce_verifier=transaction.pkce_verifier,
                        consent_version=transaction.consent_version or "",
                        allow_consent_supersession=(
                            transaction.surface == "sales_xray" and transaction.age_attested
                        ),
                        display_name=None,
                        user_agent=request.headers.get("user-agent"),
                        link_existing_email=_link_existing_email(
                            transaction.surface, provider_name
                        ),
                    )
                    session_token = registered.session.token
                    issued_session_id = registered.session.metadata.id
                    if joins_by_email:
                        await join_at_sign_in_best_effort(
                            database,
                            registered.person.id,
                            settings=settings,
                            assertion=assertion,
                            internal_tester_policy=getattr(
                                application.state, "internal_tester_policy", None
                            ),
                        )
                    if provider_name == "google":
                        profile_claims = await _record_google_profile_claims_best_effort(
                            database,
                            person_id=registered.person.id,
                            assertion=assertion,
                        )
                        photo_refresh = await _prepare_google_profile_photo_best_effort(
                            database,
                            person_id=registered.person.id,
                            assertion=assertion,
                            claims=profile_claims,
                        )
                    if provider_name == "pulse":
                        pulse_photo = await _record_pulse_profile_best_effort(
                            database, person_id=registered.person.id, state=state_value
                        )
                    if transaction.surface in {"learner", "sales_xray"}:
                        if companies_only:
                            tenant_id = settings.public_learner_tenant_id
                            if tenant_id is None:
                                raise PasswordRegistrationUnavailable(
                                    "Account setup is unavailable."
                                )
                            home = (
                                None
                                if platform
                                else await sales_xray_home(
                                    database,
                                    registered.person.id,
                                    settings=settings,
                                    exclude_session_id=registered.session.metadata.id,
                                )
                            )
                            if home is not None:
                                await identity.select_tenant(session_token, home)
                        else:
                            tenant_id = await ensure_public_learner(database, registered.person.id)
                            await identity.select_tenant(session_token, tenant_id)
                        if transaction.surface == "sales_xray":
                            if registered.consent_changed:
                                await _record_learner_consent_acceptance(
                                    database,
                                    person_id=registered.person.id,
                                    consent_version=registered.person.consent_version,
                                    consented_at=registered.person.consented_at,
                                    session_id=registered.session.metadata.id,
                                    tenant_id=tenant_id,
                                    previous_consent_version=(registered.previous_consent_version),
                                    previous_consented_at=registered.previous_consented_at,
                                    accepted_via=cast(
                                        Literal["google", "facebook", "apple", "pulse"],
                                        provider_name,
                                    ),
                                )
                            if registered.linked_by_email:
                                # Provider, account and time, plus the client address
                                # (Cloudflare's only through a trusted proxy; IPv6 as /64).
                                link_event = await AuditRepository(database).append(
                                    tenant_id=tenant_id,
                                    actor_person_id=registered.person.id,
                                    session_id=registered.session.metadata.id,
                                    action=PROVIDER_LINKED_ACTION,
                                    resource_type="person",
                                    resource_id=registered.person.id,
                                    payload={
                                        "provider": provider_name,
                                        "ip_address": client_identity(
                                            request.scope,
                                            trusted_proxy_addresses=(
                                                settings.rate_limit_trusted_proxy_addresses
                                            ),
                                        ),
                                    },
                                    reason=(
                                        f"{_provider_label(provider_name)} sign-in was linked "
                                        "to this account because its verified email matched."
                                    ),
                                )
                                # The account hears of it by email (orchestrator, 19 Oct).
                                await enqueue_provider_linked_email(database, link_event)
                            await _prefill_sales_xray_profile_name(
                                database,
                                person_id=registered.person.id,
                                session_id=registered.session.metadata.id,
                                tenant_id=tenant_id,
                                assertion=assertion,
                            )
                elif transaction.authorization_type is ProviderAuthorizationType.AUTHENTICATE:
                    issued = await identity.authenticate_provider(
                        transaction.transaction_id,
                        assertion,
                        pkce_verifier=transaction.pkce_verifier,
                        user_agent=request.headers.get("user-agent"),
                    )
                    session_token = issued.token
                    issued_session_id = issued.metadata.id
                    if joins_by_email:
                        await join_at_sign_in_best_effort(
                            database,
                            issued.metadata.person_id,
                            settings=settings,
                            assertion=assertion,
                            internal_tester_policy=getattr(
                                application.state, "internal_tester_policy", None
                            ),
                        )
                    if provider_name == "google":
                        profile_claims = await _record_google_profile_claims_best_effort(
                            database,
                            person_id=issued.metadata.person_id,
                            assertion=assertion,
                        )
                        photo_refresh = await _prepare_google_profile_photo_best_effort(
                            database,
                            person_id=issued.metadata.person_id,
                            assertion=assertion,
                            claims=profile_claims,
                        )
                    if provider_name == "pulse":
                        pulse_photo = await _record_pulse_profile_best_effort(
                            database, person_id=issued.metadata.person_id, state=state_value
                        )
                    # Existing members may also own an operations tenant. In
                    # that case the generic identity service issues an
                    # unscoped session; the learner surface must select its
                    # existing learner context just as password login does.
                    existing_learner_tenant_id = settings.public_learner_tenant_id
                    selected_learner_tenant_id: UUID | None = None
                    if transaction.surface == "sales_xray" and not platform:
                        # Sales X-Ray opens the workspace last used, or the one
                        # with this person's data, never an empty Personal: a
                        # tester's reinstall showed her none of her 383 leads
                        # (24 Oct 2026).
                        await restore_personal(database, issued.metadata.person_id)
                        home = await sales_xray_home(
                            database,
                            issued.metadata.person_id,
                            settings=settings,
                            exclude_session_id=issued.metadata.id,
                        )
                        if home is not None:
                            await identity.select_tenant(session_token, home)
                            if home == existing_learner_tenant_id:
                                selected_learner_tenant_id = home
                    elif (
                        transaction.surface == "learner" and existing_learner_tenant_id is not None
                    ):
                        membership = await database.scalar(
                            select(Membership).where(
                                Membership.tenant_id == existing_learner_tenant_id,
                                Membership.person_id == issued.metadata.person_id,
                                Membership.role == MembershipRole.LEARNER.value,
                                Membership.status == MembershipStatus.ACTIVE.value,
                            )
                        )
                        if membership is not None:
                            await identity.select_tenant(session_token, existing_learner_tenant_id)
                            selected_learner_tenant_id = existing_learner_tenant_id
                    if transaction.surface == "sales_xray":
                        await _prefill_sales_xray_profile_name(
                            database,
                            person_id=issued.metadata.person_id,
                            session_id=issued.metadata.id,
                            tenant_id=selected_learner_tenant_id,
                            assertion=assertion,
                        )
                else:
                    if link_session_token is None:  # pragma: no cover - narrowed above
                        raise AuthenticationRequired(
                            "A valid Authority Closers session is required."
                        )
                    if transaction.surface == "sales_xray":
                        # Settings -> Connect: the provider's email may differ.
                        linked, newly_linked = await identity.connect_provider_for_session(
                            link_session_token,
                            transaction.transaction_id,
                            assertion,
                            pkce_verifier=transaction.pkce_verifier,
                        )
                        if newly_linked:
                            await _enforce_account_limit(database, linked.person_id, provider_name)
                            await _record_connected_provider(
                                database,
                                request,
                                person_id=linked.person_id,
                                provider=provider_name,
                            )
                    else:
                        linked = await identity.link_provider_for_session(
                            link_session_token,
                            transaction.transaction_id,
                            assertion,
                            pkce_verifier=transaction.pkce_verifier,
                        )
                    if provider_name == "google":
                        profile_claims = await _record_google_profile_claims_best_effort(
                            database,
                            person_id=linked.person_id,
                            assertion=assertion,
                        )
                        # Adding Google to an account (Settings -> Connect) brings its
                        # photo too (owner, 10 Dec 2026: Google photos were never
                        # picked up). It never replaces the person's own upload,
                        # which wins wherever a face is shown (person_photos).
                        photo_refresh = await _prepare_google_profile_photo_best_effort(
                            database,
                            person_id=linked.person_id,
                            assertion=assertion,
                            claims=profile_claims,
                        )
                    if provider_name == "pulse":
                        pulse_photo = await _record_pulse_profile_best_effort(
                            database, person_id=linked.person_id, state=state_value
                        )
                if (
                    platform
                    and transaction.surface == "sales_xray"
                    and session_token
                    and issued_session_id
                    and not transaction.app_challenge
                ):
                    if provider_name not in (
                        {"google", "apple"} if platform == "ios" else {"google"}
                    ):
                        raise InvalidSessionTokenError("Choose a company sign-in method.")
                    old = await identity.resolve_actor(session_token)
                    await identity.revoke_self(
                        session_token, issued_session_id, reason="Phone sign-in"
                    )
                    phone = await issue_phone(
                        database,
                        identity,
                        request,
                        settings,
                        old.actor.person_id,
                        CompanyScope(platform, email=provider_address(assertion)),
                    )
                    session_token, issued_session_id = phone.token, phone.metadata.id
        except PasswordRegistrationUnavailable as error:
            if transaction.surface == "sales_xray":
                if isinstance(
                    error.__cause__,
                    (LearnerConsentMissingError, LearnerConsentUpdateRequiredError),
                ):
                    result: Literal["success", "failed", "review_terms", "unavailable"] = (
                        "review_terms"
                    )
                else:
                    result = "unavailable"
                return _sales_xray_auth_result_response(
                    settings,
                    host=request.url.hostname,
                    result=result,
                    transaction_cookie_names=transaction_cookie_names,
                    flow_id=completion_flow_id,
                    app_handoff=app_handoff,
                )
            if transaction.surface != "learner":
                return _oauth_terminal_problem_response(
                    request,
                    settings,
                    error,
                    transaction_cookie_names=transaction_cookie_names,
                )
            if isinstance(error.__cause__, LearnerConsentMissingError):
                return _learner_oauth_recovery_response(
                    settings,
                    result="consent_required",
                    transaction_cookie_names=transaction_cookie_names,
                    transaction_return_path=transaction.return_path,
                )
            if isinstance(error.__cause__, LearnerConsentUpdateRequiredError):
                return _learner_oauth_recovery_response(
                    settings,
                    result="consent_update_required",
                    transaction_cookie_names=transaction_cookie_names,
                    transaction_return_path=transaction.return_path,
                )
            return _oauth_terminal_problem_response(
                request,
                settings,
                error,
                transaction_cookie_names=transaction_cookie_names,
            )
        except ProviderConsentVersionConflictError as error:
            if transaction.surface == "sales_xray":
                return _sales_xray_auth_result_response(
                    settings,
                    host=request.url.hostname,
                    result="failed",
                    transaction_cookie_names=transaction_cookie_names,
                    flow_id=completion_flow_id,
                    app_handoff=app_handoff,
                )
            if (
                transaction.surface == "learner"
                and transaction.authorization_type is ProviderAuthorizationType.REGISTER
            ):
                return _learner_oauth_recovery_response(
                    settings,
                    result="consent_update_required",
                    transaction_cookie_names=transaction_cookie_names,
                    transaction_return_path=transaction.return_path,
                )
            return await _oauth_identity_problem_response(
                request,
                settings,
                error,
                transaction_cookie_names=transaction_cookie_names,
            )
        except ConflictingProviderIdentityError as error:
            # Connect: that provider account already signs in to another account.
            if transaction.surface == "sales_xray":
                return _sales_xray_auth_result_response(
                    settings,
                    host=request.url.hostname,
                    result=(
                        "already_linked"
                        if transaction.authorization_type is ProviderAuthorizationType.LINK
                        else "failed"
                    ),
                    transaction_cookie_names=transaction_cookie_names,
                    flow_id=completion_flow_id,
                    app_handoff=app_handoff,
                )
            return await _oauth_identity_problem_response(
                request,
                settings,
                error,
                transaction_cookie_names=transaction_cookie_names,
            )
        except ProviderEmailInUseError as error:
            await _record_sign_in_refusal(request, provider=provider_name, error=error)
            if transaction.surface == "sales_xray":
                return _sales_xray_auth_result_response(
                    settings,
                    host=request.url.hostname,
                    result="account_exists",
                    transaction_cookie_names=transaction_cookie_names,
                    flow_id=completion_flow_id,
                    app_handoff=app_handoff,
                )
            return await _oauth_identity_problem_response(
                request,
                settings,
                error,
                transaction_cookie_names=transaction_cookie_names,
            )
        except ProviderIdentityNotLinkedError as error:
            if (
                transaction.surface == "learner"
                and transaction.authorization_type is ProviderAuthorizationType.AUTHENTICATE
            ):
                return _learner_oauth_recovery_response(
                    settings,
                    result="registration_required",
                    transaction_cookie_names=transaction_cookie_names,
                    transaction_return_path=transaction.return_path,
                )
            if transaction.surface == "sales_xray":
                return _sales_xray_auth_result_response(
                    settings,
                    host=request.url.hostname,
                    result="failed",
                    transaction_cookie_names=transaction_cookie_names,
                    flow_id=completion_flow_id,
                    app_handoff=app_handoff,
                )
            return await _oauth_identity_problem_response(
                request,
                settings,
                error,
                transaction_cookie_names=transaction_cookie_names,
            )
        except IdentityServiceError as error:
            if transaction.surface == "sales_xray":
                return _sales_xray_auth_result_response(
                    settings,
                    host=request.url.hostname,
                    # Its deletion request closed the account: say so, not "failed".
                    result=(
                        "account_closed" if isinstance(error, AccountClosedError) else "failed"
                    ),
                    transaction_cookie_names=transaction_cookie_names,
                    flow_id=completion_flow_id,
                    app_handoff=app_handoff,
                )
            return await _oauth_identity_problem_response(
                request,
                settings,
                error,
                transaction_cookie_names=transaction_cookie_names,
            )
        except (SQLAlchemyError, OSError, TimeoutError):
            if transaction.surface == "sales_xray":
                return _sales_xray_auth_result_response(
                    settings,
                    host=request.url.hostname,
                    result="unavailable",
                    transaction_cookie_names=transaction_cookie_names,
                    flow_id=completion_flow_id,
                    app_handoff=app_handoff,
                )
            return _oauth_callback_unavailable_response(
                request,
                settings,
                transaction_cookie_names=transaction_cookie_names,
            )
        sales_xray_success = transaction.surface == "sales_xray" and (
            completion_flow_id is not None
            and issued_session_id is not None
            and session_token is not None
        )
        if sales_xray_success and transaction.app_challenge is not None:
            assert completion_flow_id is not None
            assert issued_session_id is not None
            assert session_token is not None
            # No browser ever holds this session: the app redeems it once.
            handoff_page = _sales_xray_app_return_page(
                {
                    "code": app_handoff_codec.encode(
                        session_token=session_token,
                        session_id=issued_session_id,
                        flow_id=completion_flow_id,
                        app_challenge=transaction.app_challenge,
                        company_platform=platform,
                        verified_email=provider_address(assertion)
                        if provider_name in {"google", "apple"}
                        else None,
                        provider=provider_name,
                    )
                },
                settings,
                transaction_cookie_names=transaction_cookie_names,
            )
            handoff_page.background = _profile_photo_task(photo_refresh, pulse_photo)
            return handoff_page
        if (
            transaction.surface == "sales_xray"
            and transaction.authorization_type is ProviderAuthorizationType.LINK
        ):
            # Connected; the session stays the one that started it.
            linked_page = _sales_xray_auth_result_response(
                settings,
                host=request.url.hostname,
                result="linked",
                transaction_cookie_names=transaction_cookie_names,
                flow_id=completion_flow_id,
            )
            linked_page.background = _profile_photo_task(photo_refresh, pulse_photo)
            return linked_page
        if transaction.surface == "sales_xray" and not sales_xray_success:
            # A successful identity operation without a session/flow binding
            # must never be accepted by the browser as completed sign-in.
            response = _sales_xray_auth_result_response(
                settings,
                host=request.url.hostname,
                result="unavailable",
                transaction_cookie_names=transaction_cookie_names,
                flow_id=completion_flow_id,
                app_handoff=app_handoff,
            )
        elif transaction.surface == "sales_xray":
            response = _sales_xray_auth_result_response(
                settings,
                host=request.url.hostname,
                result="success",
                transaction_cookie_names=transaction_cookie_names,
                flow_id=completion_flow_id,
                app_handoff=app_handoff,
            )
        else:
            base_url = _surface_origin(settings, transaction.surface, request.url.hostname)
            response = RedirectResponse(
                f"{str(base_url).rstrip('/')}{transaction.return_path}",
                status_code=status.HTTP_303_SEE_OTHER,
            )
            _delete_oauth_transaction_cookies(response, settings, transaction_cookie_names)
        if session_token is not None and (
            transaction.surface != "sales_xray" or sales_xray_success
        ):
            _set_session_cookie(response, session_token, settings)
        if sales_xray_success:
            assert completion_flow_id is not None
            assert issued_session_id is not None
            _set_sales_xray_completion_cookie(
                response,
                completion_receipt_codec.encode(
                    flow_id=completion_flow_id,
                    session_id=issued_session_id,
                ),
            )
        if (
            (photo_refresh is not None or pulse_photo is not None)
            and session_token is not None
            and issued_session_id is not None
            and (transaction.surface != "sales_xray" or sales_xray_success)
        ):
            response.background = _profile_photo_task(photo_refresh, pulse_photo)
        response.headers["cache-control"] = "no-store"
        response.headers["pragma"] = "no-cache"
        return response

    @router.post("/auth/google/app-exchange", name="google_auth_app_exchange")
    async def google_auth_app_exchange(request: Request) -> Response:
        """Redeem a Custom Tab Google sign-in inside the Sales XRay app's web view.

        The app posts its one-time code and verifier as a top-level navigation.
        The session sealed in the code is revoked and a fresh one is set on the web
        view, with the normal completion receipt, so a code works only once.
        """

        _require_surface_host(request, settings, "sales_xray")
        flow_id: UUID | None = None

        def outcome(result: Literal["failed", "unavailable"]) -> Response:
            return _sales_xray_auth_result_response(
                settings,
                host=request.url.hostname,
                result=result,
                transaction_cookie_names=(),
                flow_id=flow_id,
            )

        user_agent = request.headers.get("user-agent") or ""
        # Only the app's own navigation: never a cross-site form in a browser.
        if (
            request.headers.get("sec-fetch-site") not in {None, "none", "same-origin"}
            or SALES_XRAY_APP_USER_AGENT.search(user_agent) is None
        ):
            return outcome("failed")
        raw = await request.body()
        if len(raw) > _SALES_XRAY_APP_EXCHANGE_MAX_BYTES:
            return outcome("failed")
        try:
            fields = parse_qs(raw.decode("ascii"), strict_parsing=True, max_num_fields=2)
        except (UnicodeDecodeError, ValueError):
            return outcome("failed")
        if set(fields) != {"code", "verifier"} or any(len(value) != 1 for value in fields.values()):
            return outcome("failed")
        try:
            handoff = app_handoff_codec.decode(fields["code"][0])
        except InvalidAuthTransaction:
            return outcome("failed")
        flow_id = handoff.flow_id
        if not sales_xray_app_verifier_matches(handoff.app_challenge, fields["verifier"][0]):
            return outcome("failed")
        try:
            async with sessions() as database, database.begin():
                identity = _identity(database)
                resolved = await identity.resolve_actor(handoff.session_token)
                if resolved.actor.session_id != handoff.session_id:
                    return outcome("failed")
                await identity.revoke_self(
                    handoff.session_token,
                    handoff.session_id,
                    reason="Handed to the Sales XRay app",
                )
                platform = company_platform(user_agent)
                if handoff.company_platform and handoff.company_platform != platform:
                    return outcome("failed")
                if platform:
                    if handoff.provider not in (
                        {"google", "apple"} if platform == "ios" else {"google"}
                    ):
                        return outcome("failed")
                    issued = await issue_phone(
                        database,
                        identity,
                        request,
                        settings,
                        resolved.actor.person_id,
                        CompanyScope(platform, email=handoff.verified_email),
                    )
                else:
                    issued = await identity.issue_authenticated_session(
                        resolved.actor.person_id,
                        auto_select_tenant=not settings.sales_xray_companies_only,
                        user_agent=user_agent,
                        ip_address=request.client.host if request.client else None,
                    )
                    if settings.sales_xray_companies_only:
                        resolved = await identity.company_context(
                            resolved,
                            excluded={
                                settings.public_learner_tenant_id,
                                settings.operations_tenant_id,
                            },
                        )
                    if resolved.actor.tenant_id is not None:
                        await identity.select_tenant(issued.token, resolved.actor.tenant_id)
        except IdentityServiceError:
            return outcome("failed")
        except (SQLAlchemyError, OSError, TimeoutError):
            return outcome("unavailable")
        response = _sales_xray_auth_result_response(
            settings,
            host=request.url.hostname,
            result="success",
            transaction_cookie_names=(),
            flow_id=flow_id,
        )
        _set_session_cookie(response, issued.token, settings)
        _set_sales_xray_completion_cookie(
            response,
            completion_receipt_codec.encode(flow_id=flow_id, session_id=issued.metadata.id),
        )
        return response

    @router.post(
        "/auth/google/completion",
        response_model=GoogleCompletionResponse,
    )
    async def google_auth_completion(
        request: Request,
        response: Response,
        body: GoogleCompletionRequest,
        auth: AuthenticatedTransaction = actor_dependency,
    ) -> GoogleCompletionResponse:
        require_safe_origin(request, settings)
        _require_surface_host(request, settings, "sales_xray")
        matched = False
        encoded_receipt = _sales_xray_completion_cookie(request)
        if encoded_receipt is not None:
            try:
                receipt = completion_receipt_codec.decode(encoded_receipt)
            except InvalidAuthTransaction:
                pass
            else:
                matched = (
                    receipt.surface == "sales_xray"
                    and receipt.flow_id == body.flow_id
                    and receipt.session_id == auth.resolved.actor.session_id
                )
        response.headers["cache-control"] = "private, no-store"
        response.headers["pragma"] = "no-cache"
        return GoogleCompletionResponse(matched=matched)

    @router.get("/me/company-access")
    async def company_access(
        response: Response, auth: AuthenticatedTransaction = read_actor_dependency
    ) -> dict[str, str | bool]:
        scope = auth.resolved.company
        if not scope:
            raise InvalidSessionTokenError("Sign in with your company account.")
        response.headers["cache-control"] = "private, no-store"
        login = scope.email
        if scope.login_id:
            login = await auth.database.scalar(
                select(CompanyLogin.login).where(
                    CompanyLogin.id == scope.login_id,
                    CompanyLogin.person_id == auth.resolved.actor.person_id,
                    CompanyLogin.tenant_id == auth.resolved.actor.tenant_id,
                )
            )
        result: dict[str, str | bool] = {"login": login or "", "issued": scope.login_id is not None}
        if settings.company_app_areas == "expanded":
            result["expanded_areas"] = True
        if (
            not scope.login_id
            and not auth.resolved.companies
            and getattr(settings.company_app_login_policy, scope.platform, "company_only")
            == "company_only"
        ):
            result["needs_company_login"] = True
        return result

    @router.get("/me", response_model=MeResponse)
    async def me(
        auth: AuthenticatedTransaction = actor_dependency,
    ) -> MeResponse:
        person = await auth.identity.repository.get_person(auth.resolved.actor.person_id)
        issued = auth.resolved.company and auth.resolved.company.login_id
        if person is None or (
            not issued and (person.email is None or person.email_verified_at is None)
        ):
            raise ResourceNotFound("The authenticated person no longer exists.")
        return MeResponse(
            person_id=person.id,
            email=person.email or "",
            display_name=person.display_name,
            email_verified_at=person.email_verified_at,
            selected_tenant_id=auth.resolved.actor.tenant_id,
            membership_role=auth.resolved.membership_role,
            permissions=sorted(auth.resolved.actor.permissions),
        )

    @router.get("/me/google-link", response_model=GoogleLinkResponse)
    async def google_link(
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = actor_dependency,
    ) -> GoogleLinkResponse:
        if request.query_params:
            raise DomainError("Google-link status is resolved only for the authenticated person.")
        linked = await auth.identity.repository.has_provider_identity_for_issuers(
            auth.resolved.actor.person_id,
            ("accounts.google.com", "https://accounts.google.com"),
        )
        response.headers["cache-control"] = "private, no-store"
        response.headers["pragma"] = "no-cache"
        return GoogleLinkResponse(linked=linked)

    @router.get("/me/workspaces", response_model=WorkspacesResponse)
    async def workspaces(
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = read_actor_dependency,
    ) -> WorkspacesResponse:
        if request.query_params:
            raise DomainError("Workspaces are resolved only for the authenticated person.")
        actor = auth.resolved.actor
        choices = await auth.identity.repository.list_active_workspaces(actor.person_id)
        allowed = auth.resolved.companies
        response.headers["cache-control"] = "no-store"
        response.headers["pragma"] = "no-cache"
        return WorkspacesResponse(
            person_id=actor.person_id,
            session_id=actor.session_id,
            selected_tenant_id=actor.tenant_id,
            workspaces=[
                WorkspaceChoiceResponse(tenant_id=tenant_id, name=name)
                for tenant_id, name in choices
                if allowed is None or tenant_id in allowed
            ],
        )

    @router.get("/context", response_model=ContextResponse)
    async def context(
        auth: AuthenticatedTransaction = actor_dependency,
    ) -> ContextResponse:
        return _context_response(auth.resolved)

    @router.post("/context", response_model=ContextResponse)
    async def select_context(
        request: Request,
        body: SelectContextRequest,
        auth: AuthenticatedTransaction = actor_dependency,
    ) -> ContextResponse:
        require_safe_origin(request, settings)
        if auth.resolved.companies is not None and body.tenant_id not in auth.resolved.companies:
            # Older apps POST the former choice on resume. Return the same
            # effective context as GET, including an unselected chooser.
            if (
                auth.resolved.company is None
                and body.tenant_id == settings.public_learner_tenant_id
                and "SalesXrayApp/" in request.headers.get("user-agent", "")
            ):
                return _context_response(auth.resolved)
            raise TenantScopeDeniedError("Choose a current company.")
        selected = await _resolved_with_role_permissions(
            auth.database,
            await auth.identity.select_tenant(auth.token, body.tenant_id),
        )
        return _context_response(selected)

    @router.post("/sessions/{session_id}/revoke", response_model=SessionResponse)
    async def revoke_session(
        session_id: UUID,
        request: Request,
        response: Response,
        body: RevokeSessionRequest,
        auth: AuthenticatedTransaction = actor_dependency,
    ) -> SessionResponse:
        require_safe_origin(request, settings)
        revoked = await auth.identity.revoke_self(
            auth.token,
            session_id,
            reason=body.reason,
        )
        if session_id == auth.resolved.actor.session_id:
            _delete_session_cookie(response, settings)
        return _session_response(revoked)

    @router.post("/auth/logout", status_code=status.HTTP_204_NO_CONTENT)
    async def logout(
        request: Request,
    ) -> Response:
        require_safe_origin(request, settings)
        response = Response(status_code=status.HTTP_204_NO_CONTENT)
        _delete_session_cookie(response, settings)
        try:
            token = _session_cookie(request, settings, required=False)
        except AuthenticationRequired:
            return response
        if token is None:
            return response
        try:
            async with sessions() as database, database.begin():
                identity = _identity(database)
                resolved = await identity.resolve_actor(token)
                await identity.revoke_self(
                    token,
                    resolved.actor.session_id,
                    reason="user_logout",
                )
        except IdentityServiceError:
            # Logout is idempotent: an absent, expired, or already-revoked
            # server session still results in clearing the browser cookie.
            pass
        except (SQLAlchemyError, OSError, TimeoutError):
            failure = problem_response(
                request=request,
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                code="logout_revocation_unavailable",
                title="Sign-out could not be fully confirmed",
                detail=(
                    "The browser session was cleared, but server-side revocation could not be "
                    "confirmed. This browser is signed out; contact support to revoke outstanding "
                    "sessions if this was a shared device."
                ),
            )
            _delete_session_cookie(failure, settings)
            failure.headers["cache-control"] = "no-store"
            return failure
        return response

    application.include_router(router)
    return require_actor


__all__ = [
    "AdminRegistrationUnavailable",
    "AdminSurfaceRequired",
    "AuthenticatedTransaction",
    "AuthenticationRequired",
    "ContextResponse",
    "GoogleLinkResponse",
    "LearnerConsentRequired",
    "LearnerConsentVersionConflict",
    "MeResponse",
    "PasswordChallengeRejected",
    "PasswordCredentialsRejected",
    "PasswordEmailVerificationRequired",
    "PasswordRecoveryResponse",
    "PasswordRegistrationResponse",
    "PasswordRequestInvalid",
    "PasswordResetResponse",
    "PasswordSessionResponse",
    "RequestOriginDenied",
    "RequireActor",
    "StaffKeyHook",
    "install_identity_http",
    "require_admin_surface",
    "require_safe_origin",
]
