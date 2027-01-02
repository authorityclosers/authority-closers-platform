"""Fail-closed durable worker with exact routing and bounded provider dispatch."""

from __future__ import annotations

import asyncio
import re
from collections.abc import Awaitable, Callable, Mapping
from contextlib import AbstractAsyncContextManager, suppress
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from types import MappingProxyType
from typing import Any, Protocol
from urllib.parse import urlencode
from uuid import UUID

import structlog
from cryptography.exceptions import InvalidTag
from sqlalchemy import and_, column, func, select, table
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.admin_settings.staff_key_email import (
    STAFF_KEY_CREATED_EVENT,
    STAFF_KEY_CREATED_JOB,
    STAFF_KEY_CREATED_ROUTE,
)
from ac_platform.ai_spend import credit_email
from ac_platform.application.asyncio_runtime import run_async
from ac_platform.application.logging_setup import configure_logging
from ac_platform.application.settings import Settings, get_settings
from ac_platform.billing.expiry_jobs import ExpirySignal, MinuteExpiryWorker
from ac_platform.billing.trial import TrialPolicy
from ac_platform.conversation_intelligence.models import (
    ConversationReviewInvitation,
    ConversationReviewInvitationAcceptance,
    ConversationReviewInvitationRevocation,
)
from ac_platform.conversation_intelligence.review_invitations import (
    REVIEW_INVITATION_EVENT,
    REVIEW_INVITATION_JOB,
    REVIEW_INVITATION_PATH,
    decrypt_invitation_token,
)
from ac_platform.identity.account_deletion import (
    ACCOUNT_CLOSED_EVENT,
    ACCOUNT_CLOSED_JOB,
    ACCOUNT_CLOSED_ROUTE,
    DELETION_REQUESTED_EVENT,
    DELETION_REQUESTED_JOB,
    DELETION_REQUESTED_ROUTE,
)
from ac_platform.identity.email_login import (
    EMAIL_LOGIN_REQUEST_EVENT,
    EMAIL_LOGIN_REQUEST_JOB,
    decrypt_email_login_code,
)
from ac_platform.identity.models import (
    EmailChallenge,
    EmailChallengeKind,
    EmailLoginCode,
    Person,
    PersonStatus,
)
from ac_platform.identity.password_auth import (
    PASSWORD_EMAIL_RESET_EVENT,
    PASSWORD_EMAIL_RESET_EVENT_V2,
    PASSWORD_EMAIL_RESET_EVENT_V3,
    PASSWORD_EMAIL_RESET_JOB,
    PASSWORD_EMAIL_RESET_JOB_V2,
    PASSWORD_EMAIL_RESET_JOB_V3,
    PASSWORD_EMAIL_VERIFICATION_EVENT,
    PASSWORD_EMAIL_VERIFICATION_EVENT_V2,
    PASSWORD_EMAIL_VERIFICATION_EVENT_V3,
    PASSWORD_EMAIL_VERIFICATION_JOB,
    PASSWORD_EMAIL_VERIFICATION_JOB_V2,
    PASSWORD_EMAIL_VERIFICATION_JOB_V3,
    decrypt_challenge_token,
)
from ac_platform.identity.provider_link_email import (
    PROVIDER_CONNECTED_EVENT,
    PROVIDER_CONNECTED_JOB,
    PROVIDER_CONNECTED_ROUTE,
    PROVIDER_LINKED_EVENT,
    PROVIDER_LINKED_JOB,
    PROVIDER_LINKED_ROUTE,
    PROVIDER_REMOVED_EVENT,
    PROVIDER_REMOVED_JOB,
    PROVIDER_REMOVED_ROUTE,
)
from ac_platform.identity.reviewer_auth import REVIEWER_AUTH_EVENT, REVIEWER_AUTH_JOB
from ac_platform.organisations.login_email import LOGIN_EVENT, LOGIN_JOB, LOGIN_ROUTE
from ac_platform.organisations.owners_email import OWNERS_EVENT, OWNERS_JOB, OWNERS_ROUTE
from ac_platform.organisations.ownership_email import (
    OWNERSHIP_EVENT,
    OWNERSHIP_JOB,
    OWNERSHIP_ROUTE,
)
from ac_platform.outbox.models import Job, JobStatus, RecoveryStatus
from ac_platform.outbox.policy import ReconciliationRequiredError
from ac_platform.outbox.repository import (
    JobRepository,
    JobStateError,
    LeaseLostError,
    OutboxJobRoute,
    OutboxRepository,
    RecoveryStateRepository,
)
from ac_platform.providers import (
    AmbiguousDeliveryProviderError,
    DeliveryReceipt,
    EmailMessage,
    EmailProvider,
    PermanentProviderError,
    TransientProviderError,
    create_email_provider_from_settings,
)
from ac_platform.telemetry import InMemoryTelemetrySink, TelemetryCategory, TelemetryRecorder
from ac_platform.telemetry.models import known_error_code
from ac_platform.worker.reviewer_email import resolve_reviewer_auth_message

ENROLLMENT_WELCOME_EVENT = "enrollment.welcome.requested.v1"
ENROLLMENT_WELCOME_JOB = "email.enrollment_welcome.v1"
ENROLLMENT_WELCOME_ROUTE = OutboxJobRoute(
    job_kind=ENROLLMENT_WELCOME_JOB,
    required_payload_keys=frozenset(
        {
            "enrollment_id",
            "entitlement_id",
            "provenance_id",
            "person_id",
            "program_version_id",
            "source",
        }
    ),
    uuid_payload_keys=frozenset(
        {
            "enrollment_id",
            "entitlement_id",
            "provenance_id",
            "person_id",
            "program_version_id",
        }
    ),
    allowed_payload_values={"source": frozenset({"free_self", "manual_grant"})},
)
# Bootstrap safe before the organisation producer/resolver is integrated.
ORGANISATION_INVITATION_EVENT = "organisation.invitation.requested.v1"
ORGANISATION_INVITATION_JOB = "email.organisation_invitation.v1"
ORGANISATION_INVITATION_ROUTE = OutboxJobRoute(
    job_kind=ORGANISATION_INVITATION_JOB,
    required_payload_keys=frozenset({"invite_id"}),
    uuid_payload_keys=frozenset({"invite_id"}),
)
# Sales X-Ray Play testers (owner, 13 Nov 2026): the welcome email from Admin -> Testers
# (testers/email.py resolves it; the same names as testers/store.py).
SALES_XRAY_TESTER_WELCOME_EVENT = "sales_xray.tester.welcome.requested.v1"
SALES_XRAY_TESTER_WELCOME_JOB = "email.sales_xray_tester_welcome.v1"
SALES_XRAY_TESTER_WELCOME_ROUTE = OutboxJobRoute(
    job_kind=SALES_XRAY_TESTER_WELCOME_JOB,
    required_payload_keys=frozenset({"tester_event_id"}),
    uuid_payload_keys=frozenset({"tester_event_id"}),
)
# AI credit runway (owner, 13 Nov 2026): the owner's email before the Gemini credit ends
# (ai_spend/credit_runway.py queues it, ai_spend/credit_email.py resolves it).
AI_CREDIT_RUNWAY_EVENT = credit_email.EVENT
AI_CREDIT_RUNWAY_JOB = credit_email.JOB
OUTBOX_JOB_ROUTES: Mapping[str, OutboxJobRoute] = MappingProxyType(
    {
        ENROLLMENT_WELCOME_EVENT: ENROLLMENT_WELCOME_ROUTE,
        ORGANISATION_INVITATION_EVENT: ORGANISATION_INVITATION_ROUTE,
        SALES_XRAY_TESTER_WELCOME_EVENT: SALES_XRAY_TESTER_WELCOME_ROUTE,
        AI_CREDIT_RUNWAY_EVENT: credit_email.ROUTE,
        OWNERSHIP_EVENT: OWNERSHIP_ROUTE,
        LOGIN_EVENT: LOGIN_ROUTE,
        OWNERS_EVENT: OWNERS_ROUTE,
        STAFF_KEY_CREATED_EVENT: STAFF_KEY_CREATED_ROUTE,
        PROVIDER_LINKED_EVENT: PROVIDER_LINKED_ROUTE,
        PROVIDER_REMOVED_EVENT: PROVIDER_REMOVED_ROUTE,
        PROVIDER_CONNECTED_EVENT: PROVIDER_CONNECTED_ROUTE,
        ACCOUNT_CLOSED_EVENT: ACCOUNT_CLOSED_ROUTE,
        DELETION_REQUESTED_EVENT: DELETION_REQUESTED_ROUTE,
        REVIEWER_AUTH_EVENT: OutboxJobRoute(
            job_kind=REVIEWER_AUTH_JOB,
            required_payload_keys=frozenset({"challenge_id"}),
            uuid_payload_keys=frozenset({"challenge_id"}),
        ),
        EMAIL_LOGIN_REQUEST_EVENT: OutboxJobRoute(
            job_kind=EMAIL_LOGIN_REQUEST_JOB,
            required_payload_keys=frozenset({"challenge_id", "generation_id"}),
            uuid_payload_keys=frozenset({"challenge_id", "generation_id"}),
        ),
        REVIEW_INVITATION_EVENT: OutboxJobRoute(
            job_kind=REVIEW_INVITATION_JOB,
            required_payload_keys=frozenset({"invitation_id"}),
            uuid_payload_keys=frozenset({"invitation_id"}),
        ),
        PASSWORD_EMAIL_VERIFICATION_EVENT: OutboxJobRoute(
            job_kind=PASSWORD_EMAIL_VERIFICATION_JOB,
            required_payload_keys=frozenset({"challenge_id", "kind"}),
            uuid_payload_keys=frozenset({"challenge_id"}),
            allowed_payload_values={"kind": frozenset({EmailChallengeKind.VERIFICATION.value})},
        ),
        PASSWORD_EMAIL_RESET_EVENT: OutboxJobRoute(
            job_kind=PASSWORD_EMAIL_RESET_JOB,
            required_payload_keys=frozenset({"challenge_id", "kind"}),
            uuid_payload_keys=frozenset({"challenge_id"}),
            allowed_payload_values={"kind": frozenset({EmailChallengeKind.PASSWORD_RESET.value})},
        ),
        PASSWORD_EMAIL_VERIFICATION_EVENT_V2: OutboxJobRoute(
            job_kind=PASSWORD_EMAIL_VERIFICATION_JOB_V2,
            required_payload_keys=frozenset({"challenge_id", "kind", "course"}),
            optional_payload_keys=frozenset({"activity"}),
            uuid_payload_keys=frozenset({"challenge_id", "activity"}),
            allowed_payload_values={
                "kind": frozenset({EmailChallengeKind.VERIFICATION.value}),
                "course": frozenset({"authority-closers-free-course"}),
            },
        ),
        PASSWORD_EMAIL_RESET_EVENT_V2: OutboxJobRoute(
            job_kind=PASSWORD_EMAIL_RESET_JOB_V2,
            required_payload_keys=frozenset({"challenge_id", "kind", "course"}),
            optional_payload_keys=frozenset({"activity"}),
            uuid_payload_keys=frozenset({"challenge_id", "activity"}),
            allowed_payload_values={
                "kind": frozenset({EmailChallengeKind.PASSWORD_RESET.value}),
                "course": frozenset({"authority-closers-free-course"}),
            },
        ),
        PASSWORD_EMAIL_VERIFICATION_EVENT_V3: OutboxJobRoute(
            job_kind=PASSWORD_EMAIL_VERIFICATION_JOB_V3,
            required_payload_keys=frozenset({"challenge_id", "kind", "next"}),
            uuid_payload_keys=frozenset({"challenge_id"}),
            allowed_payload_values={
                "kind": frozenset({EmailChallengeKind.VERIFICATION.value}),
                "next": frozenset({"/sales-xray"}),
            },
        ),
        PASSWORD_EMAIL_RESET_EVENT_V3: OutboxJobRoute(
            job_kind=PASSWORD_EMAIL_RESET_JOB_V3,
            required_payload_keys=frozenset({"challenge_id", "kind", "next"}),
            uuid_payload_keys=frozenset({"challenge_id"}),
            allowed_payload_values={
                "kind": frozenset({EmailChallengeKind.PASSWORD_RESET.value}),
                "next": frozenset({"/sales-xray"}),
            },
        ),
    }
)

# The v2/v3 jobs change only the durable navigation hint payload.  Keep the
# existing low-cardinality telemetry taxonomy on the logical communication
# route so delivery telemetry remains accepted without adding a shared schema.
_PASSWORD_EMAIL_TELEMETRY_JOB_KINDS = MappingProxyType(
    {
        PASSWORD_EMAIL_VERIFICATION_JOB_V2: PASSWORD_EMAIL_VERIFICATION_JOB,
        PASSWORD_EMAIL_RESET_JOB_V2: PASSWORD_EMAIL_RESET_JOB,
        PASSWORD_EMAIL_VERIFICATION_JOB_V3: PASSWORD_EMAIL_VERIFICATION_JOB,
        PASSWORD_EMAIL_RESET_JOB_V3: PASSWORD_EMAIL_RESET_JOB,
    }
)


async def resolve_password_message(
    session: AsyncSession,
    settings: Any,
    job: Job,
    *,
    provider_key: str,
) -> EmailMessage:
    """Resolve the canonical password challenge email for one durable job."""

    if job.kind not in {
        PASSWORD_EMAIL_VERIFICATION_JOB,
        PASSWORD_EMAIL_RESET_JOB,
        PASSWORD_EMAIL_VERIFICATION_JOB_V2,
        PASSWORD_EMAIL_RESET_JOB_V2,
        PASSWORD_EMAIL_VERIFICATION_JOB_V3,
        PASSWORD_EMAIL_RESET_JOB_V3,
    }:
        raise UnknownJobKindError(f"email route is not allowlisted: {job.kind}")
    route = next(
        (candidate for candidate in OUTBOX_JOB_ROUTES.values() if candidate.job_kind == job.kind),
        None,
    )

    if route is None:
        raise UnknownJobKindError(f"email route is not allowlisted: {job.kind}")
    payload = route.normalize_payload(job.payload)
    kind = EmailChallengeKind(payload["kind"])
    challenge = await session.scalar(
        select(EmailChallenge)
        .where(
            EmailChallenge.id == UUID(payload["challenge_id"]),
            EmailChallenge.expires_at > func.now(),
        )
        .with_for_update(read=True)
    )
    if challenge is None or challenge.kind != kind.value or challenge.consumed_at is not None:
        raise PermanentProviderError("email challenge is unavailable")
    person = await session.scalar(
        select(Person)
        .where(
            Person.id == challenge.person_id,
            Person.status == PersonStatus.ACTIVE.value,
            Person.email.is_not(None),
        )
        .with_for_update(read=True)
    )
    if person is None or person.email is None:
        raise PermanentProviderError("email challenge recipient is unavailable")
    try:
        token = decrypt_challenge_token(
            settings.email_challenge_secret.get_secret_value(),
            challenge.encrypted_token,
            kind=kind,
            person_id=person.id,
        )
    except (InvalidTag, ValueError, TypeError) as error:
        raise PermanentProviderError("email challenge payload is unavailable") from error
    path = "/verify-email" if kind is EmailChallengeKind.VERIFICATION else "/reset-password"
    # Keep one-time credentials out of HTTP request targets and edge access
    # logs. The browser reads the fragment and submits the token in a JSON
    # body to the same-origin API.
    context_query = ""
    if job.kind in {PASSWORD_EMAIL_VERIFICATION_JOB_V2, PASSWORD_EMAIL_RESET_JOB_V2}:
        context = {"course": payload["course"]}
        if "activity" in payload:
            context["activity"] = payload["activity"]
        context_query = "?" + urlencode(context)
    elif job.kind in {PASSWORD_EMAIL_VERIFICATION_JOB_V3, PASSWORD_EMAIL_RESET_JOB_V3}:
        context_query = "?" + urlencode({"next": payload["next"]})
    action_link = f"{str(settings.public_app_url).rstrip('/')}{path}{context_query}#token={token}"
    template = (
        "identity-email-verification"
        if kind is EmailChallengeKind.VERIFICATION
        else "identity-password-reset"
    )
    return EmailMessage(
        to=person.email,
        template=template,
        template_version=1,
        idempotency_key=provider_key,
        variables={
            "first_name": person.first_name or person.display_name or "there",
            "action_link": action_link,
            "expires_at": challenge.expires_at.isoformat(),
        },
        communication_class="verification_security",
    )


async def resolve_email_login_code_message(
    session: AsyncSession,
    settings: Any,
    job: Job,
    *,
    provider_key: str,
) -> EmailMessage:
    """Resolve only the current numeric code generation for an email."""

    if job.kind != EMAIL_LOGIN_REQUEST_JOB:
        raise UnknownJobKindError(f"email route is not allowlisted: {job.kind}")
    route = OUTBOX_JOB_ROUTES[EMAIL_LOGIN_REQUEST_EVENT]
    payload = route.normalize_payload(job.payload)
    challenge = await session.scalar(
        select(EmailLoginCode)
        .where(
            EmailLoginCode.id == UUID(payload["challenge_id"]),
            EmailLoginCode.generation_id == UUID(payload["generation_id"]),
            EmailLoginCode.expires_at > func.now(),
        )
        .with_for_update(read=True)
    )
    if challenge is None or challenge.consumed_at is not None:
        raise PermanentProviderError("email login code is unavailable")
    try:
        code = decrypt_email_login_code(
            settings.email_challenge_secret.get_secret_value(),
            challenge,
            generation_id=UUID(payload["generation_id"]),
        )
    except (InvalidTag, ValueError, TypeError) as error:
        raise PermanentProviderError("email login code payload is unavailable") from error
    return EmailMessage(
        to=challenge.normalized_email,
        template="identity-email-login-code",
        template_version=1,
        idempotency_key=provider_key,
        variables={
            "first_name": "there",
            "code": code,
            "expires_at": challenge.expires_at.isoformat(),
        },
        communication_class="verification_security",
    )


async def resolve_review_invitation_message(
    session: AsyncSession,
    settings: Any,
    job: Job,
    *,
    provider_key: str,
) -> EmailMessage:
    """Resolve one invitation email from its canonical row and encrypted token."""

    if job.kind != REVIEW_INVITATION_JOB:
        raise UnknownJobKindError(f"email route is not allowlisted: {job.kind}")
    payload = OUTBOX_JOB_ROUTES[REVIEW_INVITATION_EVENT].normalize_payload(job.payload)
    invitation_id = UUID(payload["invitation_id"])
    invitation = await session.scalar(
        select(ConversationReviewInvitation)
        .where(
            ConversationReviewInvitation.id == invitation_id,
            ConversationReviewInvitation.expires_at > func.now(),
        )
        .with_for_update(read=True)
    )
    if (
        invitation is None
        or await session.get(ConversationReviewInvitationRevocation, invitation.id) is not None
        or await session.get(ConversationReviewInvitationAcceptance, invitation.id) is not None
    ):
        raise PermanentProviderError("review invitation is unavailable")
    try:
        token = decrypt_invitation_token(
            settings.email_challenge_secret.get_secret_value(),
            invitation.encrypted_token,
            invitation.id,
        )
    except (InvalidTag, ValueError, TypeError):
        raise PermanentProviderError("review invitation payload is unavailable") from None
    action_link = f"{str(settings.admin_app_url).rstrip('/')}{REVIEW_INVITATION_PATH}#token={token}"
    return EmailMessage(
        to=invitation.invited_email,
        template="sales-xray-review-invitation",
        template_version=1,
        idempotency_key=provider_key,
        variables={
            "first_name": "there",
            "action_link": action_link,
            "expires_at": invitation.expires_at.isoformat(),
        },
        communication_class="verification_security",
    )


# Explicit v1 read shape for the server-side recipient resolver. Lightweight
# SQL tables avoid importing enrollment command services into the worker while
# still binding every signed internal identifier to canonical database rows.
_ENROLLMENTS = table(
    "enrollments",
    column("id"),
    column("tenant_id"),
    column("person_id"),
    column("program_version_id"),
    column("source"),
    column("status"),
)
_ENTITLEMENTS = table(
    "entitlements",
    column("id"),
    column("tenant_id"),
    column("person_id"),
    column("enrollment_id"),
    column("provenance_id"),
    column("program_version_id"),
    column("status"),
)
_ENROLLMENT_PROVENANCE = table(
    "enrollment_provenance",
    column("id"),
    column("tenant_id"),
    column("person_id"),
    column("enrollment_id"),
    column("program_version_id"),
    column("source"),
)


class WorkerNotReadyError(ReconciliationRequiredError):
    """The durable recovery generation or local safety hold prevents work."""


class UnknownJobKindError(PermanentProviderError):
    """A durable job did not match the worker's explicit dispatcher allowlist."""


class AmbiguousProviderReceiptError(AmbiguousDeliveryProviderError):
    """A provider responded with evidence that cannot be bound to this job."""


class SessionFactory(Protocol):
    def __call__(self) -> AbstractAsyncContextManager[AsyncSession]:
        """Create one session context for a short worker transaction."""


@dataclass(frozen=True, slots=True)
class PreparedDispatch:
    """In-memory provider command; recipient data is never persisted on the job."""

    job_id: UUID
    tenant_id: UUID | None
    kind: str
    attempt_count: int
    lease_token: UUID
    recovery_generation: int
    provider_idempotency_key: str
    message: EmailMessage


JobHandler = Callable[[PreparedDispatch], Awaitable[DeliveryReceipt]]


class AllowlistedDispatcher:
    """Dispatch only exact job kinds registered by the caller."""

    def __init__(self, handlers: Mapping[str, JobHandler]) -> None:
        if any(not kind.strip() for kind in handlers):
            raise ValueError("dispatcher job kinds must not be blank")
        self._handlers = dict(handlers)

    @property
    def allowed_kinds(self) -> frozenset[str]:
        return frozenset(self._handlers)

    async def dispatch(self, prepared: PreparedDispatch) -> DeliveryReceipt:
        handler = self._handlers.get(prepared.kind)
        if handler is None:
            raise UnknownJobKindError(f"job kind is not allowlisted: {prepared.kind}")
        return await handler(prepared)


@dataclass(frozen=True, slots=True)
class WorkerRunResult:
    """Counts from one bounded worker pass."""

    materialized: int = 0
    claimed: int = 0
    succeeded: int = 0
    retried: int = 0
    dead_lettered: int = 0
    reconciliation_required: int = 0

    def add_outcome(self, outcome: Mapping[str, int]) -> WorkerRunResult:
        return WorkerRunResult(
            materialized=self.materialized,
            claimed=self.claimed + outcome.get("claimed", 0),
            succeeded=self.succeeded + outcome.get("succeeded", 0),
            retried=self.retried + outcome.get("retried", 0),
            dead_lettered=self.dead_lettered + outcome.get("dead_lettered", 0),
            reconciliation_required=(
                self.reconciliation_required + outcome.get("reconciliation_required", 0)
            ),
        )


def _email_handler(provider: EmailProvider) -> JobHandler:
    async def send(prepared: PreparedDispatch) -> DeliveryReceipt:
        return await provider.send(prepared.message)

    return send


def build_default_dispatcher(
    settings: Any | None = None,
    *,
    provider: EmailProvider | None = None,
) -> AllowlistedDispatcher:
    """Build the exact G1 email routes with the fake/no-network default."""

    if settings is None:
        settings = get_settings()
    email_provider = provider or create_email_provider_from_settings(settings)
    handler = _email_handler(email_provider)
    return AllowlistedDispatcher(
        {
            ENROLLMENT_WELCOME_JOB: handler,
            ORGANISATION_INVITATION_JOB: handler,
            SALES_XRAY_TESTER_WELCOME_JOB: handler,
            AI_CREDIT_RUNWAY_JOB: handler,
            OWNERSHIP_JOB: handler,
            LOGIN_JOB: handler,
            OWNERS_JOB: handler,
            STAFF_KEY_CREATED_JOB: handler,
            PROVIDER_LINKED_JOB: handler,
            PROVIDER_REMOVED_JOB: handler,
            PROVIDER_CONNECTED_JOB: handler,
            ACCOUNT_CLOSED_JOB: handler,
            DELETION_REQUESTED_JOB: handler,
            REVIEWER_AUTH_JOB: handler,
            REVIEW_INVITATION_JOB: handler,
            EMAIL_LOGIN_REQUEST_JOB: handler,
            PASSWORD_EMAIL_VERIFICATION_JOB: handler,
            PASSWORD_EMAIL_RESET_JOB: handler,
            PASSWORD_EMAIL_VERIFICATION_JOB_V2: handler,
            PASSWORD_EMAIL_RESET_JOB_V2: handler,
            PASSWORD_EMAIL_VERIFICATION_JOB_V3: handler,
            PASSWORD_EMAIL_RESET_JOB_V3: handler,
        }
    )


class DurableWorker:
    """Claim, resolve, dispatch, evidence, and acknowledge one job at a time."""

    def __init__(
        self,
        session_factory: SessionFactory | None = None,
        *,
        dispatcher: AllowlistedDispatcher | None = None,
        settings: Any | None = None,
        batch_size: int = 50,
        lease_for: timedelta = timedelta(minutes=2),
        provider_timeout: timedelta = timedelta(seconds=30),
        poll_interval: float = 1.0,
        telemetry: TelemetryRecorder | None = None,
    ) -> None:
        if not 1 <= batch_size <= 500:
            raise ValueError("batch_size must be between 1 and 500")
        if not timedelta(seconds=1) <= provider_timeout <= timedelta(minutes=2):
            raise ValueError("provider_timeout must be between one second and two minutes")
        if lease_for < provider_timeout + timedelta(seconds=10):
            raise ValueError("lease_for must cover provider_timeout plus a safety margin")
        if lease_for > timedelta(minutes=15):
            raise ValueError("lease_for must not exceed 15 minutes")
        if poll_interval < 0:
            raise ValueError("poll_interval must not be negative")
        if session_factory is None:
            from ac_platform.db.session import session_factory as configured_session_factory

            session_factory = configured_session_factory
        self._session_factory = session_factory
        self._settings = settings or get_settings()
        self._dispatcher = dispatcher or build_default_dispatcher(self._settings)
        self._batch_size = batch_size
        self._lease_for = lease_for
        self._claim_lease_for = min(lease_for, timedelta(seconds=30))
        self._provider_timeout = provider_timeout
        self._poll_interval = poll_interval
        self._logger = structlog.get_logger().bind(component="durable_worker")
        self._telemetry = telemetry or TelemetryRecorder(InMemoryTelemetrySink())
        self._ready = False
        self._started = False
        self._reported_blocker: tuple[str, int] | None = None

    @property
    def ready(self) -> bool:
        return self._ready

    @property
    def allowed_job_kinds(self) -> frozenset[str]:
        return self._dispatcher.allowed_kinds

    async def prepare(self) -> bool:
        """Require both the local hold and durable database gate to be released."""

        if self._started and self._ready:
            return True
        local_hold = bool(getattr(self._settings, "external_side_effects_hold", True))
        async with self._session_factory() as session, session.begin():
            state = await RecoveryStateRepository(session).get()
        self._started = True
        if local_hold:
            blocker = ("local_hold", 0)
            if self._reported_blocker != blocker:
                self._logger.warning("worker_local_side_effect_hold_active")
                self._reported_blocker = blocker
            return False
        if state is None or state.status != RecoveryStatus.READY.value:
            generation = state.generation if state is not None else 0
            blocker = ("recovery", generation)
            if self._reported_blocker != blocker:
                self._logger.warning(
                    "worker_recovery_reconciliation_required",
                    recovery_generation=generation,
                )
                self._reported_blocker = blocker
            return False
        self._ready = True
        self._reported_blocker = None
        self._logger.info(
            "worker_ready",
            allowed_job_kinds=sorted(self.allowed_job_kinds),
            recovery_generation=state.generation,
        )
        return True

    async def start(self) -> bool:
        return await self.prepare()

    async def run_once(self) -> WorkerRunResult:
        """Materialize safely, then claim/commit/dispatch one job at a time."""

        if not self._ready:
            raise WorkerNotReadyError("worker is not ready for external side effects")
        try:
            materialized = await self._materialize()
        except ReconciliationRequiredError as error:
            self._ready = False
            raise WorkerNotReadyError(str(error)) from error
        result = WorkerRunResult(materialized=len(materialized))
        for _ in range(self._batch_size):
            try:
                job = await self._claim_one()
            except ReconciliationRequiredError:
                self._ready = False
                break
            if job is None:
                break
            result = result.add_outcome(await self._execute_one(job))
        return result

    async def run(
        self,
        *,
        stop_event: asyncio.Event | None = None,
        max_iterations: int | None = None,
    ) -> None:
        if max_iterations is not None and max_iterations < 1:
            raise ValueError("max_iterations must be positive")
        stop = stop_event or asyncio.Event()
        iterations = 0
        while not stop.is_set():
            if await self.prepare():
                await self.run_once()
            iterations += 1
            if max_iterations is not None and iterations >= max_iterations:
                return
            with suppress(TimeoutError):
                await asyncio.wait_for(stop.wait(), timeout=self._poll_interval)

    async def _materialize(self) -> list[Job]:
        async with self._session_factory() as session, session.begin():
            return await OutboxRepository(session).materialize_pending_jobs(
                routes=OUTBOX_JOB_ROUTES,
                limit=self._batch_size,
            )

    async def _claim_one(self) -> Job | None:
        async with self._session_factory() as session, session.begin():
            jobs = await JobRepository(session).claim(
                lease_for=self._claim_lease_for,
                limit=1,
                kinds=self.allowed_job_kinds,
            )
            return jobs[0] if jobs else None

    async def _prepare_dispatch(self, job_id: UUID, lease_token: UUID) -> PreparedDispatch:
        async with self._session_factory() as session, session.begin():
            job = await session.get(Job, job_id)
            if job is None:
                raise LeaseLostError("job no longer exists")
            if job.kind not in {
                ENROLLMENT_WELCOME_JOB,
                ORGANISATION_INVITATION_JOB,
                SALES_XRAY_TESTER_WELCOME_JOB,
                AI_CREDIT_RUNWAY_JOB,
                OWNERSHIP_JOB,
                LOGIN_JOB,
                OWNERS_JOB,
                STAFF_KEY_CREATED_JOB,
                PROVIDER_LINKED_JOB,
                PROVIDER_REMOVED_JOB,
                PROVIDER_CONNECTED_JOB,
                ACCOUNT_CLOSED_JOB,
                DELETION_REQUESTED_JOB,
                REVIEWER_AUTH_JOB,
                REVIEW_INVITATION_JOB,
                EMAIL_LOGIN_REQUEST_JOB,
                PASSWORD_EMAIL_VERIFICATION_JOB,
                PASSWORD_EMAIL_RESET_JOB,
                PASSWORD_EMAIL_VERIFICATION_JOB_V2,
                PASSWORD_EMAIL_RESET_JOB_V2,
                PASSWORD_EMAIL_VERIFICATION_JOB_V3,
                PASSWORD_EMAIL_RESET_JOB_V3,
            }:
                raise UnknownJobKindError(f"job kind is not allowlisted: {job.kind}")
            state = await RecoveryStateRepository(session).require_ready(
                expected_generation=job.recovery_generation,
                lock=True,
                shared_lock=True,
            )
            repository = JobRepository(session)
            await repository.renew(
                job,
                lease_token,
                lease_for=self._lease_for,
            )
            provider_key = job.dedupe_key
            message = await self._resolve_message(session, job, provider_key=provider_key)
            await repository.record_dispatch_started(
                job,
                lease_token,
                provider_idempotency_key=provider_key,
                recovery_generation=state.generation,
            )
            return PreparedDispatch(
                job_id=job.id,
                tenant_id=job.tenant_id,
                kind=job.kind,
                attempt_count=job.attempt_count,
                lease_token=lease_token,
                recovery_generation=state.generation,
                provider_idempotency_key=provider_key,
                message=message,
            )

    async def _dispatch_under_recovery_fence(
        self,
        prepared: PreparedDispatch,
    ) -> DeliveryReceipt:
        """Keep restore's exclusive generation lock behind an in-flight effect."""

        async with self._session_factory() as session, session.begin():
            job = await JobRepository(session).lock_for_dispatch(
                prepared.job_id,
                prepared.lease_token,
                recovery_generation=prepared.recovery_generation,
                provider_idempotency_key=prepared.provider_idempotency_key,
            )
            message = await self._resolve_message(
                session,
                job,
                provider_key=prepared.provider_idempotency_key,
            )
            current = replace(prepared, attempt_count=job.attempt_count, message=message)
            async with asyncio.timeout(self._provider_timeout.total_seconds()):
                receipt = await self._dispatcher.dispatch(current)
            if not isinstance(receipt, DeliveryReceipt):
                raise AmbiguousProviderReceiptError(
                    "provider returned an unsupported receipt shape"
                )
            if receipt.idempotency_key != prepared.provider_idempotency_key:
                raise AmbiguousProviderReceiptError(
                    "provider receipt idempotency key did not match the durable dispatch"
                )
            if (
                not receipt.provider_message_id.strip()
                or len(receipt.provider_message_id) > 255
                or not isinstance(receipt.deduplicated, bool)
                or not isinstance(receipt.accepted_at, datetime)
                or receipt.accepted_at.tzinfo is None
            ):
                raise AmbiguousProviderReceiptError("provider returned invalid receipt evidence")
            if receipt.accepted is not True:
                raise PermanentProviderError("provider did not accept the durable dispatch")
            return receipt

    async def _resolve_message(
        self,
        session: AsyncSession,
        job: Job,
        *,
        provider_key: str,
    ) -> EmailMessage:
        if job.kind in {PROVIDER_LINKED_JOB, PROVIDER_REMOVED_JOB, PROVIDER_CONNECTED_JOB}:
            from ac_platform.identity.provider_link_email import (
                resolve_provider_notice_message,
            )

            return await resolve_provider_notice_message(
                session, self._settings, job, provider_key=provider_key
            )
        if job.kind in {ACCOUNT_CLOSED_JOB, DELETION_REQUESTED_JOB}:
            from ac_platform.identity.account_deletion import (
                resolve_account_deletion_message,
            )

            return await resolve_account_deletion_message(
                session, self._settings, job, provider_key=provider_key
            )
        if job.kind == STAFF_KEY_CREATED_JOB:
            from ac_platform.admin_settings.staff_key_email import (
                resolve_staff_key_created_message,
            )

            return await resolve_staff_key_created_message(
                session, self._settings, job, provider_key=provider_key
            )
        if job.kind == OWNERSHIP_JOB:
            from ac_platform.organisations.ownership_email import resolve_ownership_message

            return await resolve_ownership_message(
                session, self._settings, job, provider_key=provider_key
            )
        if job.kind == LOGIN_JOB:
            from ac_platform.organisations.login_email import resolve_login_message

            return await resolve_login_message(
                session, self._settings, job, provider_key=provider_key
            )
        if job.kind == OWNERS_JOB:
            from ac_platform.organisations.owners_email import resolve_owners_message

            return await resolve_owners_message(
                session, self._settings, job, provider_key=provider_key
            )
        if job.kind == SALES_XRAY_TESTER_WELCOME_JOB:
            from ac_platform.testers.email import resolve_tester_welcome_message

            return await resolve_tester_welcome_message(
                session, self._settings, job, provider_key=provider_key
            )
        if job.kind == AI_CREDIT_RUNWAY_JOB:
            return await credit_email.resolve_runway_message(
                session, self._settings, job, provider_key=provider_key
            )
        if job.kind == ORGANISATION_INVITATION_JOB:
            from ac_platform.organisations.invite_email import (
                resolve_organisation_invitation_message,
            )

            return await resolve_organisation_invitation_message(
                session, self._settings, job, provider_key=provider_key
            )
        if job.kind == EMAIL_LOGIN_REQUEST_JOB:
            return await resolve_email_login_code_message(
                session,
                self._settings,
                job,
                provider_key=provider_key,
            )
        if job.kind in {
            PASSWORD_EMAIL_VERIFICATION_JOB,
            PASSWORD_EMAIL_RESET_JOB,
            PASSWORD_EMAIL_VERIFICATION_JOB_V2,
            PASSWORD_EMAIL_RESET_JOB_V2,
            PASSWORD_EMAIL_VERIFICATION_JOB_V3,
            PASSWORD_EMAIL_RESET_JOB_V3,
        }:
            return await self._resolve_password_message(
                session,
                job,
                provider_key=provider_key,
            )
        if job.kind == REVIEW_INVITATION_JOB:
            return await resolve_review_invitation_message(
                session,
                self._settings,
                job,
                provider_key=provider_key,
            )
        if job.kind == REVIEWER_AUTH_JOB:
            return await resolve_reviewer_auth_message(
                session,
                self._settings,
                job,
                provider_key=provider_key,
            )
        payload = ENROLLMENT_WELCOME_ROUTE.normalize_payload(job.payload)
        if job.tenant_id is None:
            raise PermanentProviderError("enrollment welcome job requires a canonical tenant")
        enrollment_id = UUID(payload["enrollment_id"])
        entitlement_id = UUID(payload["entitlement_id"])
        provenance_id = UUID(payload["provenance_id"])
        person_id = UUID(payload["person_id"])
        program_version_id = UUID(payload["program_version_id"])
        person = await session.scalar(
            select(Person)
            .join(_ENROLLMENTS, _ENROLLMENTS.c.person_id == Person.id)
            .join(
                _ENTITLEMENTS,
                and_(
                    _ENTITLEMENTS.c.enrollment_id == _ENROLLMENTS.c.id,
                    _ENTITLEMENTS.c.person_id == _ENROLLMENTS.c.person_id,
                    _ENTITLEMENTS.c.tenant_id == _ENROLLMENTS.c.tenant_id,
                ),
            )
            .join(
                _ENROLLMENT_PROVENANCE,
                and_(
                    _ENROLLMENT_PROVENANCE.c.id == _ENTITLEMENTS.c.provenance_id,
                    _ENROLLMENT_PROVENANCE.c.enrollment_id == _ENROLLMENTS.c.id,
                    _ENROLLMENT_PROVENANCE.c.person_id == _ENROLLMENTS.c.person_id,
                    _ENROLLMENT_PROVENANCE.c.tenant_id == _ENROLLMENTS.c.tenant_id,
                ),
            )
            .where(
                Person.id == person_id,
                Person.status == PersonStatus.ACTIVE.value,
                Person.email_verified_at.is_not(None),
                _ENROLLMENTS.c.id == enrollment_id,
                _ENROLLMENTS.c.tenant_id == job.tenant_id,
                _ENROLLMENTS.c.person_id == person_id,
                _ENROLLMENTS.c.program_version_id == program_version_id,
                _ENROLLMENTS.c.source == payload["source"],
                _ENROLLMENTS.c.status == "active",
                _ENTITLEMENTS.c.id == entitlement_id,
                _ENTITLEMENTS.c.tenant_id == job.tenant_id,
                _ENTITLEMENTS.c.person_id == person_id,
                _ENTITLEMENTS.c.program_version_id == program_version_id,
                _ENTITLEMENTS.c.status == "active",
                _ENROLLMENT_PROVENANCE.c.id == provenance_id,
                _ENROLLMENT_PROVENANCE.c.tenant_id == job.tenant_id,
                _ENROLLMENT_PROVENANCE.c.person_id == person_id,
                _ENROLLMENT_PROVENANCE.c.program_version_id == program_version_id,
                _ENROLLMENT_PROVENANCE.c.source == payload["source"],
            )
            .with_for_update(read=True)
        )
        if (
            person is None
            or person.status != PersonStatus.ACTIVE.value
            or person.email is None
            or person.email_verified_at is None
        ):
            raise PermanentProviderError(
                "enrollment welcome recipient is not an active verified canonical identity"
            )
        return EmailMessage(
            to=person.email,
            template="enrollment-welcome",
            template_version=1,
            idempotency_key=provider_key,
            variables={
                "first_name": person.first_name or person.display_name or "there",
                "action_link": f"{str(self._settings.public_app_url).rstrip('/')}/home",
                "enrollment_id": payload["enrollment_id"],
                "program_version_id": payload["program_version_id"],
                "source": payload["source"],
            },
            communication_class="enrollment_welcome_next_action",
        )

    async def _resolve_password_message(
        self,
        session: AsyncSession,
        job: Job,
        *,
        provider_key: str,
    ) -> EmailMessage:
        return await resolve_password_message(
            session,
            self._settings,
            job,
            provider_key=provider_key,
        )

    async def _execute_one(self, job: Job) -> dict[str, int]:
        lease_token = job.lease_token
        if lease_token is None:
            return {"claimed": 1}
        if job.provider_receipt is not None:
            try:
                await self._complete(job.id, lease_token)
            except LeaseLostError as error:
                self._logger.warning("worker_job_ack_fenced", error_code=type(error).__name__)
                return {"claimed": 1}
            self._emit("worker.job.succeeded", job, outcome="succeeded")
            return {"claimed": 1, "succeeded": 1}
        try:
            prepared = await self._prepare_dispatch(job.id, lease_token)
        except (LeaseLostError, ReconciliationRequiredError) as error:
            self._logger.warning("worker_dispatch_fenced", error_code=type(error).__name__)
            return {"claimed": 1}
        except (PermanentProviderError, ValueError) as error:
            return await self._safe_fail(job, lease_token, error, permanent=True)
        except Exception as error:
            return await self._safe_fail(job, lease_token, error, permanent=False)

        try:
            receipt = await self._dispatch_under_recovery_fence(prepared)
        except (LeaseLostError, ReconciliationRequiredError) as error:
            if isinstance(error, ReconciliationRequiredError):
                self._ready = False
            self._logger.warning("worker_dispatch_fenced", error_code=type(error).__name__)
            return {"claimed": 1}
        except TimeoutError as error:
            return await self._quarantine_ambiguous_delivery(
                job,
                lease_token,
                error,
                provider_idempotency_key=prepared.provider_idempotency_key,
            )
        except AmbiguousDeliveryProviderError as error:
            return await self._quarantine_ambiguous_delivery(
                job,
                lease_token,
                error,
                provider_idempotency_key=prepared.provider_idempotency_key,
            )
        except PermanentProviderError as error:
            return await self._safe_fail(job, lease_token, error, permanent=True)
        except TransientProviderError as error:
            return await self._safe_fail(job, lease_token, error, permanent=False)
        except Exception as error:  # adapter bugs/network uncertainty must not stop the batch
            return await self._quarantine_ambiguous_delivery(
                job,
                lease_token,
                error,
                provider_idempotency_key=prepared.provider_idempotency_key,
            )

        receipt_payload = _receipt_payload(receipt)
        try:
            await self._record_receipt(job.id, lease_token, receipt_payload)
        except LeaseLostError as error:
            with suppress(LeaseLostError, JobStateError):
                await self._record_ambiguous(
                    job.id,
                    lease_token=lease_token,
                    recovery_generation=job.recovery_generation,
                    provider_idempotency_key=prepared.provider_idempotency_key,
                    error=error,
                )
            self._logger.warning("worker_job_ack_fenced", error_code=type(error).__name__)
            return {"claimed": 1}
        except Exception as error:
            return await self._quarantine_ambiguous_delivery(
                job,
                lease_token,
                error,
                provider_idempotency_key=prepared.provider_idempotency_key,
            )
        try:
            await self._complete(job.id, lease_token)
        except LeaseLostError as error:
            self._logger.warning("worker_job_ack_fenced", error_code=type(error).__name__)
            return {"claimed": 1}
        except Exception as error:
            self._logger.warning("worker_job_ack_failed", error_code=type(error).__name__)
            return {"claimed": 1}
        self._emit("worker.job.succeeded", job, outcome="succeeded")
        return {"claimed": 1, "succeeded": 1}

    async def _quarantine_ambiguous_delivery(
        self,
        job: Job,
        lease_token: UUID,
        error: BaseException,
        *,
        provider_idempotency_key: str,
    ) -> dict[str, int]:
        """Persist an unresolved provider effect for explicit reconciliation.

        The current durable schema uses a terminal job status plus the
        ``delivery_ambiguous_at`` marker as its quarantine representation. The
        distinct outcome prevents this from being counted or operated as an
        ordinary permanent dead letter, and the only redispatch path remains
        the audited manual job-retry operation.
        """

        return await self._safe_fail(
            job,
            lease_token,
            error,
            permanent=True,
            ambiguous=True,
            provider_idempotency_key=provider_idempotency_key,
        )

    async def _safe_fail(
        self,
        job: Job,
        lease_token: UUID,
        error: BaseException,
        *,
        permanent: bool,
        ambiguous: bool = False,
        provider_idempotency_key: str | None = None,
    ) -> dict[str, int]:
        try:
            failed = await self._fail(
                job.id,
                lease_token,
                error,
                permanent=permanent,
                ambiguous=ambiguous,
            )
        except LeaseLostError:
            if ambiguous and provider_idempotency_key is not None:
                with suppress(LeaseLostError, JobStateError):
                    await self._record_ambiguous(
                        job.id,
                        lease_token=lease_token,
                        recovery_generation=job.recovery_generation,
                        provider_idempotency_key=provider_idempotency_key,
                        error=error,
                    )
            self._logger.warning("worker_job_failure_fenced", error_code=type(error).__name__)
            return {"claimed": 1}
        dead_lettered = failed.status == JobStatus.DEAD_LETTER.value
        if ambiguous:
            # The bounded telemetry schema has no reconciliation outcome yet.
            # Emit its existing generic failure vocabulary while the worker
            # result and durable ambiguity marker retain the stronger meaning.
            self._emit(
                "worker.job.failed",
                job,
                outcome="failed",
            )
            self._logger.warning(
                "worker_delivery_reconciliation_required",
                error_code=type(error).__name__,
            )
            return {"claimed": 1, "reconciliation_required": 1}
        outcome = "dead_lettered" if dead_lettered else "retry_wait"
        self._emit(f"worker.job.{outcome}", job, outcome=outcome, error=error)
        return {
            "claimed": 1,
            "dead_lettered": int(dead_lettered),
            "retried": int(not dead_lettered),
        }

    async def _record_receipt(
        self,
        job_id: UUID,
        lease_token: UUID,
        receipt: Mapping[str, Any],
    ) -> None:
        async with self._session_factory() as session, session.begin():
            await JobRepository(session).record_receipt(job_id, lease_token, receipt)

    async def _complete(self, job_id: UUID, lease_token: UUID) -> None:
        async with self._session_factory() as session, session.begin():
            await JobRepository(session).complete(job_id, lease_token)

    async def _fail(
        self,
        job_id: UUID,
        lease_token: UUID,
        error: BaseException,
        *,
        permanent: bool,
        ambiguous: bool,
    ) -> Job:
        async with self._session_factory() as session, session.begin():
            return await JobRepository(session).fail(
                job_id,
                lease_token,
                error,
                permanent=permanent,
                ambiguous=ambiguous,
            )

    async def _record_ambiguous(
        self,
        job_id: UUID,
        *,
        lease_token: UUID,
        recovery_generation: int,
        provider_idempotency_key: str,
        error: BaseException,
    ) -> None:
        async with self._session_factory() as session, session.begin():
            await JobRepository(session).record_delivery_ambiguity(
                job_id,
                lease_token=lease_token,
                recovery_generation=recovery_generation,
                provider_idempotency_key=provider_idempotency_key,
                error=error,
            )

    def _emit(
        self,
        name: str,
        job: Job,
        *,
        outcome: str,
        error: BaseException | None = None,
    ) -> None:
        attributes: dict[str, Any] = {
            "job_kind": _PASSWORD_EMAIL_TELEMETRY_JOB_KINDS.get(job.kind, job.kind),
            "attempt": job.attempt_count,
            "outcome": outcome,
        }
        if error is not None:
            attributes["error_code"] = known_error_code(_error_code(error))
        self._telemetry.emit(
            name,
            attributes,
            category=TelemetryCategory.OPERATIONAL,
        )


def _receipt_payload(receipt: DeliveryReceipt) -> dict[str, Any]:
    return {
        "idempotency_key": receipt.idempotency_key,
        "provider_message_id": receipt.provider_message_id,
        "accepted": receipt.accepted,
        "deduplicated": receipt.deduplicated,
        "accepted_at": receipt.accepted_at.isoformat(),
    }


def _error_code(error: BaseException) -> str:
    value = re.sub(r"(?<!^)(?=[A-Z])", "_", type(error).__name__).lower()
    return value[:64] or "provider_error"


async def run() -> None:
    settings = get_settings()
    durable = DurableWorker(settings=settings)
    if not settings.media_filesystem_enabled:
        await durable.run()
        return

    # The source-owned media job has its own lease/fence protocol and must
    # never be routed through the email dispatcher. Both loops share the same
    # process only to keep the reviewed application worker deployment small;
    # each retains its own bounded poll and recovery gate.
    from ac_platform.media.runtime import create_default_media_runtime
    from ac_platform.media.studio_video_runner import StudioVideoRunner

    runtime = create_default_media_runtime(settings)
    studio = runtime.studio_video_runtime
    if studio is None:
        raise RuntimeError("filesystem media worker composition is incomplete")
    stop = asyncio.Event()
    durable_task = asyncio.create_task(durable.run(stop_event=stop), name="durable-worker")
    media_task = asyncio.create_task(
        StudioVideoRunner(studio.worker).run(stop),
        name="studio-video-worker",
    )
    try:
        done, _ = await asyncio.wait(
            (durable_task, media_task), return_when=asyncio.FIRST_EXCEPTION
        )
        for task in done:
            error = task.exception()
            if error is not None:
                raise error
        await asyncio.gather(durable_task, media_task)
    finally:
        stop.set()
        await asyncio.gather(durable_task, media_task, return_exceptions=True)


def create_minute_expiry_worker(
    *,
    settings: Settings,
    session_factory: SessionFactory,
    clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    signal: ExpirySignal | None = None,
) -> MinuteExpiryWorker:
    """Explicit dormant composition; normal email/media startup never calls it."""
    if (
        settings.billing_enabled is not True
        or settings.public_learner_tenant_id is None
        or settings.operations_tenant_id is None
    ):
        raise ValueError("expiry_composition_refused")
    return MinuteExpiryWorker(
        session_factory=session_factory,
        public_learner_tenant_id=settings.public_learner_tenant_id,
        operations_tenant_id=settings.operations_tenant_id,
        trial_policy=TrialPolicy(
            settings.sales_xray_trial_policy,
            settings.sales_xray_trial_policy_switch_at,
            settings.sales_xray_trial_15_days_from,
        ),
        clock=clock,
        signal=signal,
    )


def main() -> None:
    configure_logging(get_settings().log_level)
    run_async(run())


__all__ = [
    "AI_CREDIT_RUNWAY_EVENT",
    "AI_CREDIT_RUNWAY_JOB",
    "AmbiguousProviderReceiptError",
    "AllowlistedDispatcher",
    "DurableWorker",
    "ENROLLMENT_WELCOME_EVENT",
    "ENROLLMENT_WELCOME_JOB",
    "REVIEW_INVITATION_EVENT",
    "REVIEW_INVITATION_JOB",
    "SALES_XRAY_TESTER_WELCOME_EVENT",
    "SALES_XRAY_TESTER_WELCOME_JOB",
    "SALES_XRAY_TESTER_WELCOME_ROUTE",
    "ENROLLMENT_WELCOME_ROUTE",
    "PASSWORD_EMAIL_RESET_EVENT",
    "PASSWORD_EMAIL_RESET_JOB",
    "PASSWORD_EMAIL_RESET_EVENT_V2",
    "PASSWORD_EMAIL_RESET_JOB_V2",
    "PASSWORD_EMAIL_RESET_EVENT_V3",
    "PASSWORD_EMAIL_RESET_JOB_V3",
    "PASSWORD_EMAIL_VERIFICATION_EVENT",
    "PASSWORD_EMAIL_VERIFICATION_JOB",
    "PASSWORD_EMAIL_VERIFICATION_EVENT_V2",
    "PASSWORD_EMAIL_VERIFICATION_JOB_V2",
    "PASSWORD_EMAIL_VERIFICATION_EVENT_V3",
    "PASSWORD_EMAIL_VERIFICATION_JOB_V3",
    "OUTBOX_JOB_ROUTES",
    "PreparedDispatch",
    "resolve_password_message",
    "resolve_review_invitation_message",
    "SessionFactory",
    "UnknownJobKindError",
    "WorkerNotReadyError",
    "WorkerRunResult",
    "build_default_dispatcher",
    "create_minute_expiry_worker",
    "main",
    "run",
]
