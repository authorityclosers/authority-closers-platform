"""Explicitly installed private guest upload, plan consent and report routes.

Guest credentials stay in HttpOnly cookies. A URL submission identifier selects
a resource, never an owner, provider, price, duration or processing identity.
"""

from __future__ import annotations

import asyncio
import re
import tempfile
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal, cast
from uuid import UUID

import anyio
from fastapi import APIRouter, Depends, FastAPI, Header, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, ValidationError
from sqlalchemy import select
from sqlalchemy.exc import DBAPIError, SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from starlette.requests import ClientDisconnect
from starlette.responses import StreamingResponse

from ac_platform.application.settings import Settings
from ac_platform.audit.service import AuditRepository
from ac_platform.call_ai import auto_consent
from ac_platform.call_ai import policy as call_ai_policy
from ac_platform.call_ai import store as call_ai_store
from ac_platform.conversation_intelligence.acquisition_activity import (
    account_activity,
    organisation_acquisition_activity,
)
from ac_platform.conversation_intelligence.acquisition_c5_benchmark import (
    benchmark_for_submission,
    build_benchmark_request,
    record_owner_benchmark_receipt,
    validate_benchmark_scope,
)
from ac_platform.conversation_intelligence.acquisition_library import (
    MAX_PAGE_SIZE as LIBRARY_MAX_PAGE_SIZE,
)
from ac_platform.conversation_intelligence.acquisition_library import (
    account_library,
    account_library_summary,
    call_leads,
    earlier_report_submission_id,
    heard_already,
)
from ac_platform.conversation_intelligence.acquisition_models import ConversationAcquisitionUsage
from ac_platform.conversation_intelligence.acquisition_processing import (
    AcquisitionProcessing,
    upload_policy,
)
from ac_platform.conversation_intelligence.acquisition_reports import AcquisitionReports
from ac_platform.conversation_intelligence.acquisition_sessions import AcquisitionSessions
from ac_platform.conversation_intelligence.acquisition_source import (
    NativePreflightTimeout,
    NativeUploadPreflight,
)
from ac_platform.conversation_intelligence.application import (
    ConversationApplication,
    ConversationError,
    ConversationNotFound,
)
from ac_platform.conversation_intelligence.async_io import join_thread
from ac_platform.conversation_intelligence.bulk_import_ownership import ImportOwnership
from ac_platform.conversation_intelligence.capture_source import capture_source_header
from ac_platform.conversation_intelligence.contracts import QuoteAcceptance
from ac_platform.conversation_intelligence.guest_ownership import (
    UPLOAD_CAPTURE_SOURCE,
    ConversationEditDenied,
    GuestOwnership,
)
from ac_platform.conversation_intelligence.inference import ConversationInference
from ac_platform.conversation_intelligence.limits import MAX_AUDIO_BYTES
from ac_platform.conversation_intelligence.models import ConversationProcessingPlan
from ac_platform.conversation_intelligence.native_runtime import SocketNativeRuntime
from ac_platform.conversation_intelligence.processing_plan import (
    ConversationProcessingPlans,
    PlanAcceptance,
    parse_report_language_preference,
)
from ac_platform.conversation_intelligence.provider_lanes import QueueProgress
from ac_platform.conversation_intelligence.qualitative_pack import ReportLanguage
from ac_platform.conversation_intelligence.report_export import report_docx_bytes
from ac_platform.conversation_intelligence.report_saves import set_report_saved
from ac_platform.conversation_intelligence.report_structure_service import enrich_report_structure
from ac_platform.conversation_intelligence.reporting_pipeline import ReportingPipeline
from ac_platform.conversation_intelligence.sales_xray_tenants import (
    WORKSPACE_UNAVAILABLE_MESSAGE,
    sales_xray_workspace_served,
)
from ac_platform.conversation_intelligence.source_objects import resolve_source_key
from ac_platform.conversation_intelligence.speaker_map_service import (
    confirm_speaker_map,
    read_speaker_map,
)
from ac_platform.conversation_intelligence.storage import (
    CHUNK_BYTES,
    StorageError,
)
from ac_platform.conversation_intelligence.submission_labels import (
    SubmissionLabel,
    format_revision_etag,
    parse_revision_etag,
    read_submission_label,
    update_submission_label,
)
from ac_platform.conversation_intelligence.worker import _FencedExecutor
from ac_platform.http.auth import (
    AuthenticatedTransaction,
    RequireActor,
    _InvalidRawCookie,
    _session_cookie,
    _single_raw_cookie,
    require_safe_origin,
)
from ac_platform.http.bounded_session import signed_in
from ac_platform.http.conversation_imports import bind_import_request, install_import_http
from ac_platform.http.conversation_intake import ConversationIntakeRuntime
from ac_platform.http.conversation_playback import _PrivateAudioResponse, byte_range
from ac_platform.http.sales_xray_profile import require_sales_xray_write_profile
from ac_platform.kernel.authz import ActorContext
from ac_platform.kernel.errors import DomainError


class _SubmissionProgressResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    queue: QueueProgress | None


_PRIVATE = {"Cache-Control": "private, no-store", "Vary": "Cookie"}
_TOKEN = re.compile(r"[A-Za-z0-9_-]{43}\Z")
_SHA = re.compile(r"[0-9a-f]{64}\Z")
_MIN_NATIVE_TIMEOUT_SECONDS = 1.0
# Files one server process receives side by side: receiving holds no lock, only up to 100 MB
# of private scratch each. Checking and keeping them is still one at a time (the storage fence).
UPLOADS_AT_ONCE = 4
# Seconds the saved-calls list and summary may hold a sign-in (bounded_session).
LIBRARY_BUDGET = 8.0
# One service per request, bound to the caller's selected workspace: Personal
# (the public tenant, where guests also live) or an approved organisation.
Factory = Callable[[AsyncSession, UUID], AcquisitionSessions]


@dataclass(frozen=True)
class _Owner:
    ownership: GuestOwnership
    token: str | None = field(repr=False)
    actor: ActorContext | None
    shared_identity_locks: bool = False

    @property
    def arguments(self) -> dict[str, Any]:
        value: dict[str, Any] = {"token": self.token, "actor": self.actor}
        if self.shared_identity_locks:
            value["shared_identity_locks"] = True
        return value


class AcquisitionC5BenchmarkAcceptance(QuoteAcceptance):
    """Owner accepts one server-issued, exact-source benchmark quote."""

    quote_id: UUID


class ReportSavedUpdate(BaseModel):
    """Strict request body for saving or unsaving a call's report (Reports V4)."""

    model_config = ConfigDict(extra="forbid", strict=True)

    saved: bool


class SubmissionLabelUpdate(BaseModel):
    """Strict request body for an owner-authored private call label."""

    model_config = ConfigDict(extra="forbid", strict=True)

    display_name: str | None


class SpeakerMapUpdate(BaseModel):
    """Only owner choices; the store validates each speaker against current C2."""

    model_config = ConfigDict(extra="forbid", strict=True)

    transcript_revision: str
    speakers: list[dict[str, Any]]


def _is_postgres_deadlock(error: DBAPIError) -> bool:
    """Recognize only PostgreSQL's serialization code for a deadlock."""

    return getattr(error.orig, "sqlstate", None) == "40P01"


def out_of_minutes(allowance: dict[str, Any], *, organisation: bool) -> str:
    """Why an upload can't start for want of minutes: what's true, never a price.

    A workspace that was never given minutes hasn't used any (simulation lab,
    1 Nov 2026: every sandbox seller at 0 s was told the allowance "has been used").

    Every answer names the allowance: the phone app's automatic upload reads a 409
    that says "allowance" as waiting for minutes, holds the call and sends it by
    itself once minutes exist (sales-xray-apps CaptureRules.refusal). Without the
    word an organisation's seller saw "Upload paused · review this call" and a fix
    that opened phone setup (Redmi QA on production, 10 Nov 2026).
    """

    if not allowance.get("allowance_seconds"):
        return (
            "Call analysis isn't on for this organisation yet: it has no analysis "
            "allowance. Ask your owner."
            if organisation
            else "Call analysis isn't on for your account yet: it has no analysis allowance."
        )
    return (
        "This organisation's analysis allowance is used up. Ask your owner for more call minutes."
        if organisation
        else "Your current free call allowance has been used."
    )


def _actor_binding(actor: ActorContext | None) -> tuple[UUID, UUID, UUID | None] | None:
    if actor is None:
        return None
    return actor.person_id, actor.session_id, actor.tenant_id


def _preflight_with_deadline(
    preflight: NativeUploadPreflight,
    *,
    deadline: float,
    now: Callable[[], float],
) -> NativeUploadPreflight:
    """Bind hosted native admission to the request window without changing worker limits."""

    remaining = deadline - now()
    if remaining < _MIN_NATIVE_TIMEOUT_SECONDS:
        raise NativePreflightTimeout(
            "The recording took too long to verify before the upload window expired."
        )
    runtime = preflight.runtime
    if type(runtime) is not SocketNativeRuntime:
        # Local/test adapters do not own a socket timeout; the request deadline is
        # still checked before this call, while production always uses the helper.
        return preflight
    return NativeUploadPreflight(
        SocketNativeRuntime(
            runtime.socket_path,
            workspace_root=runtime.workspace_root,
            expected_image_ref=runtime.expected_image_ref,
            timeout_seconds=min(runtime.timeout_seconds, remaining),
            exchange=runtime._exchange,
        )
    )


async def refuse_no_conversation(database: Any, scope: Any) -> None:
    """409 before any provider work when the AI held the call as no conversation."""
    from ac_platform.conversation_intelligence.acquisition_retry import (
        NO_CONVERSATION,
        heard_no_conversation,
    )

    if await heard_no_conversation(database, scope):
        raise HTTPException(409, NO_CONVERSATION, headers=_PRIVATE)


def install_submission_http(
    application: FastAPI,
    *,
    settings: Settings,
    sessions: async_sessionmaker[AsyncSession],
    require_actor: RequireActor,
    factory: Factory,
    runtime: ConversationIntakeRuntime,
    preflight: NativeUploadPreflight,
) -> None:
    if settings.sales_xray_app_url is None or settings.public_learner_tenant_id is None:
        raise ValueError("An exact Sales XRay host and public Academy are required.")
    if settings.public_learner_tenant_id not in runtime.policy.tenant_ids:
        raise ValueError("The private upload policy must include the public Academy.")
    if (
        settings.environment in {"development", "staging", "production"}
        and type(preflight.runtime) is not SocketNativeRuntime
    ):
        raise ValueError("Hosted source preflight requires the bounded native socket helper.")
    router = APIRouter(prefix="/v1/conversation/acquisition", tags=["conversation-acquisition"])
    # The upload terms in force, for the automatic-analysis consent's "ask again".
    setattr(
        application.state,
        auto_consent.UPLOAD_TERMS_STATE,
        lambda: upload_policy(runtime.policy)["policy_sha256"],
    )
    cookie_name = "__Host-ac_xray_guest" if settings.secure_cookies else "ac_xray_guest"
    capacity = anyio.CapacityLimiter(UPLOADS_AT_ONCE)
    public = settings.public_learner_tenant_id

    def fail(status: int, message: str) -> HTTPException:
        return HTTPException(status, message, headers=_PRIVATE)

    def guard(
        request: Request,
        response: Response,
        *,
        write: bool = False,
        library: bool = False,
        allowed: frozenset[str] = frozenset(),
    ) -> str:
        response.headers.update(_PRIVATE)
        if settings.is_sales_xray_host(request.url.hostname):
            host = "sales"
        elif request.url.hostname == settings.public_app_url.host:
            host = "learner"
        else:
            raise fail(404, "Upload entry not found.")
        queries = request.query_params.multi_items()
        keys = (
            {
                "before",
                "include_owners",
                "order",
                "include_summary",
                "include_leads",
                "include_kind",
                "include_saved",
                "include_outcome",
                "include_report",
                "limit",
            }
            if library
            else allowed
        )
        if queries and not (
            keys
            and len({key for key, _ in queries}) == len(queries)
            and all(key in keys for key, _ in queries)
        ):
            raise fail(422, "Upload access comes from your current session.")
        if write:
            try:
                require_safe_origin(
                    request,
                    settings,
                    allow_missing_sales_xray_origin=True,
                )
            except DomainError:
                raise fail(403, "Use this Sales XRay page to continue.") from None
        return host

    def ownership(database: AsyncSession, tenant_id: UUID = public) -> GuestOwnership:
        """Guest paths stay on Personal; account paths use the selected workspace."""
        service = factory(database, tenant_id)
        if service.tenant_id != tenant_id:
            raise RuntimeError("Acquisition must use the selected Sales XRay workspace.")
        return GuestOwnership(service)

    async def workspace(database: AsyncSession, actor: ActorContext) -> UUID:
        """The selected tenant, when Sales XRay serves it; operations never qualifies."""
        if not await sales_xray_workspace_served(database, settings, actor.tenant_id):
            raise fail(403, WORKSPACE_UNAVAILABLE_MESSAGE)
        assert actor.tenant_id is not None
        return actor.tenant_id

    def guest_token(actor: ActorContext, current: str | None) -> str | None:
        """Guest cookies belong to Personal; an organisation session never reads one."""
        return current if actor.tenant_id == public else None

    def surface(request: Request) -> str | None:
        if settings.is_sales_xray_host(request.url.hostname):
            return "sales"
        if request.url.hostname == settings.public_app_url.host:
            return "learner"
        return None

    @asynccontextmanager
    async def learner_account(request: Request) -> AsyncIterator[AuthenticatedTransaction]:
        try:
            async with asynccontextmanager(require_actor)(request) as auth:
                await workspace(auth.database, auth.resolved.actor)
                yield auth
        except DomainError:
            raise fail(
                401,
                "Sign in to the public Academy to use this upload workspace.",
            ) from None

    async def account_or_guest_owner(request: Request) -> AsyncIterator[_Owner]:
        host = guard(request, Response(), write=request.method not in {"GET", "HEAD"})
        if host == "learner":
            try:
                async with learner_account(request) as auth:
                    actor = auth.resolved.actor
                    yield _Owner(
                        ownership(auth.database, await workspace(auth.database, actor)), None, actor
                    )
            except ConversationError as error:
                # Unwind the owner transaction before translating an endpoint's
                # domain denial, just as the standalone account/guest paths do.
                raise fail(error.status, str(error)) from None
            return
        try:
            current = _single_raw_cookie(request, name=cookie_name, pattern=_TOKEN, required=False)
            account = _session_cookie(request, settings, required=False)
            if account is not None:
                async with asynccontextmanager(require_actor)(request) as auth:
                    actor = auth.resolved.actor
                    yield _Owner(
                        ownership(auth.database, await workspace(auth.database, actor)),
                        guest_token(actor, current),
                        actor,
                    )
            else:
                if current is None:
                    raise fail(401, "Start an upload session to continue.")
                async with sessions() as database, database.begin():
                    yield _Owner(ownership(database), current, None)
        except _InvalidRawCookie:
            raise fail(401, "This upload session is unavailable.") from None
        except ConversationError as error:
            raise fail(error.status, str(error)) from None
        except DomainError:
            raise fail(401, "Your account session is unavailable. Sign in again.") from None

    async def current_owner(request: Request) -> AsyncIterator[_Owner]:
        async with asynccontextmanager(account_or_guest_owner)(request) as owner:
            yield await bind_import_request(
                owner, request, policy_sha256=upload_policy(runtime.policy)["policy_sha256"]
            )

    def _capture_binding(owner: _Owner, request: Request) -> None:
        # Native background jobs bind their expected workspace/person before streaming audio.
        bindings = request.headers.getlist("x-auto-capture-identity")
        if not bindings:
            return
        actor = owner.actor
        if (
            len(bindings) != 1
            or actor is None
            or bindings[0] != f"{actor.tenant_id}:{actor.person_id}"
        ):
            raise fail(409, "This call belongs to another workspace or seller.")

    async def _standing_consent_found(owner: _Owner, policy_sha256: str) -> UUID | None:
        """The seller's own standing consent, in their organisation, for these upload terms,
        with their AI level not Off; None when there is none."""
        actor = owner.actor
        return (
            None
            if actor is None
            or actor.tenant_id is None
            or isinstance(owner.ownership, ImportOwnership)
            else await auto_consent.may_start(
                owner.ownership.database, actor.tenant_id, actor.person_id, policy_sha256
            )
        )

    async def _standing_consent(owner: _Owner, policy_sha256: str) -> UUID:
        """The standing consent an upload marked "standing" relies on."""
        found = await _standing_consent_found(owner, policy_sha256)
        if found is None:
            raise fail(409, "Automatic analysis isn't on for you here. Tap Analyse this call.")
        return found

    dependency = Depends(current_owner, scope="function")
    read_require_actor = getattr(require_actor, "read_only", require_actor)

    async def acquisition_benchmark_context(
        submission_id: UUID,
        key: str,
        owner: _Owner,
    ) -> tuple[ConversationApplication, Any, Any, Any, Any, Any]:
        if owner.actor is None:
            raise fail(401, "Sign in to the public Academy account to continue.")
        if owner.actor.tenant_id != owner.ownership.tenant_id:
            raise fail(403, WORKSPACE_UNAVAILABLE_MESSAGE)
        await require_sales_xray_write_profile(owner.ownership.database, owner.actor)
        scope = await owner.ownership.require_submission_owner(submission_id, **owner.arguments)
        if not scope.claimed_account:
            raise fail(403, "Claim this saved call with the same AC account before processing it.")
        if runtime.authority is None:
            raise fail(409, "The approved benchmark provider route is unavailable.")

        # Expired processing authority is recovered only through the existing
        # owner-authenticated continuation contract. The lease itself is never
        # rewritten and the benchmark bundle does not manufacture continuation.
        await owner.ownership.ensure_processing_continuation(
            submission_id, key=key, **owner.arguments
        )
        processor = await owner.ownership.resolve_processing_actor(submission_id, **owner.arguments)
        if (
            processor.tenant_id != scope.tenant_id
            or processor.person_id != scope.processing_person_id
            or processor.processing_lease_id != scope.processing_lease_id
        ):
            raise fail(409, "The current processing lease differs from this saved call.")
        app = ConversationApplication(owner.ownership.database)
        now = app.clock()
        bundle = await runtime.authority.admit(app, processor)
        benchmark = benchmark_for_submission(
            bundle,
            tenant_id=scope.tenant_id,
            owner_person_id=owner.actor.person_id,
            submission_id=scope.submission_id,
            recording_id=scope.recording_id,
            processing_person_id=scope.processing_person_id,
            processing_lease_id=scope.processing_lease_id,
            usage_id=scope.usage_id,
            source_sha256=scope.source_sha256,
        )
        recording = await app._recording(processor, scope.recording_id)
        await validate_benchmark_scope(app, processor, recording, bundle, benchmark, now)
        stage_request = await build_benchmark_request(app, processor, bundle, benchmark, recording)
        return app, processor, recording, bundle, benchmark, stage_request

    async def require_empty_benchmark_quote_body(request: Request) -> None:
        total = 0
        try:
            async with asyncio.timeout(5):
                async for block in request.stream():
                    total += len(block)
                    if total:
                        raise fail(422, "The benchmark quote uses its server-approved source only.")
        except (TimeoutError, ClientDisconnect):
            raise fail(408, "The benchmark quote request was interrupted.") from None

    @asynccontextmanager
    async def learner_read_account(request: Request) -> AsyncIterator[AuthenticatedTransaction]:
        try:
            async with asynccontextmanager(read_require_actor)(request) as auth:
                await workspace(auth.database, auth.resolved.actor)
                yield auth
        except DomainError:
            raise fail(
                401,
                "Sign in to the public Academy to use this upload workspace.",
            ) from None

    async def read_account_or_guest_owner(request: Request) -> AsyncIterator[_Owner]:
        # Every read route also runs its own guard: that one decides which of these
        # keys it takes (only one call's own read takes include_lead, slice 7, and
        # only its transcript takes early).
        host = guard(request, Response(), write=False, allowed=frozenset({"include_lead", "early"}))
        if host == "learner":
            try:
                async with learner_read_account(request) as auth:
                    actor = auth.resolved.actor
                    yield _Owner(
                        ownership(auth.database, await workspace(auth.database, actor)),
                        None,
                        actor,
                        shared_identity_locks=True,
                    )
            except ConversationError as error:
                # Translate read denials after the account transaction unwinds,
                # including source requests rejected before streaming starts.
                raise fail(error.status, str(error)) from None
            return
        try:
            current = _single_raw_cookie(request, name=cookie_name, pattern=_TOKEN, required=False)
            account = _session_cookie(request, settings, required=False)
            if account is not None:
                async with asynccontextmanager(read_require_actor)(request) as auth:
                    actor = auth.resolved.actor
                    yield _Owner(
                        ownership(auth.database, await workspace(auth.database, actor)),
                        guest_token(actor, current),
                        actor,
                        shared_identity_locks=True,
                    )
            else:
                if current is None:
                    raise fail(401, "Start an upload session to continue.")
                async with sessions() as database, database.begin():
                    yield _Owner(
                        ownership(database),
                        current,
                        None,
                        shared_identity_locks=True,
                    )
        except _InvalidRawCookie:
            raise fail(401, "This upload session is unavailable.") from None
        except ConversationError as error:
            raise fail(error.status, str(error)) from None
        except DomainError:
            raise fail(401, "Your account session is unavailable. Sign in again.") from None

    async def read_only_owner(request: Request) -> AsyncIterator[_Owner]:
        async with asynccontextmanager(read_account_or_guest_owner)(request) as owner:
            yield await bind_import_request(
                owner, request, policy_sha256=upload_policy(runtime.policy)["policy_sha256"]
            )

    read_dependency = Depends(read_only_owner, scope="function")
    streaming_dependency = Depends(read_only_owner, scope="request")

    async def progress_with_deadlock_retry(
        submission_id: UUID, owner: _Owner
    ) -> tuple[dict[str, Any], SubmissionLabel]:
        """Retry progress and its private label together after a PostgreSQL deadlock."""

        async def read(current: _Owner) -> tuple[dict[str, Any], SubmissionLabel]:
            progress = await AcquisitionReports(current.ownership).progress(
                submission_id, **current.arguments, allow_organisation_read=True, include_queue=True
            )
            label = await read_submission_label(
                current.ownership, submission_id, **current.arguments, allow_organisation_read=True
            )
            return progress, label

        try:
            return await read(owner)
        except DBAPIError as error:
            if not _is_postgres_deadlock(error):
                raise
            # The dependency owns the current transaction. Roll it back before
            # opening the one bounded retry so no failed transaction is reused.
            await owner.ownership.database.rollback()
            async with sessions() as database, database.begin():
                retry_owner = _Owner(
                    ownership(database, owner.ownership.tenant_id),
                    owner.token,
                    owner.actor,
                    owner.shared_identity_locks,
                )
                return await read(retry_owner)

    async def quote_language_preference(request: Request) -> ReportLanguage | None:
        raw = bytearray()
        try:
            async with asyncio.timeout(10):
                async for block in request.stream():
                    if len(raw) + len(block) > 1024:
                        raise fail(413, "The report preference is too large.")
                    raw.extend(block)
        except (TimeoutError, ClientDisconnect):
            raise fail(408, "The report preference was interrupted. Try again.") from None
        if not raw:
            return None
        content_types = request.headers.getlist("content-type")
        if (
            len(content_types) != 1
            or content_types[0].split(";", 1)[0].strip().lower() != "application/json"
        ):
            raise fail(415, "Choose a report language using JSON.")
        try:
            return parse_report_language_preference(bytes(raw))
        except ValueError:
            raise fail(422, "Choose one supported report language.") from None

    @router.get("/submissions")
    async def saved_calls(
        request: Request,
        response: Response,
        before: UUID | None = None,
        include_owners: bool = False,
        order: Literal["newest", "reports_first"] = "newest",
        include_summary: bool = False,
        include_leads: bool = False,
        include_kind: bool = False,
        include_saved: bool = False,
        include_outcome: bool = False,
        include_report: bool = False,
        limit: int | None = Query(default=None, ge=1, le=LIBRARY_MAX_PAGE_SIZE),
    ) -> dict[str, Any]:
        host = guard(request, response, library=True)
        try:
            # Polled by Home and Calls: sign in within a budget, so the shared
            # identity locks never outlast a slow moment (Messenger sends, 20 Oct).
            context = (
                learner_read_account(request)
                if host == "learner"
                else signed_in(read_require_actor, request, LIBRARY_BUDGET)
            )
            async with context as auth:
                return await account_library(
                    ownership(auth.database, await workspace(auth.database, auth.resolved.actor)),
                    auth.resolved.actor,
                    before=before,
                    shared_identity_locks=True,
                    include_owners=include_owners,
                    order=order,
                    include_summary=include_summary,
                    include_leads=include_leads,
                    include_kind=include_kind,
                    include_saved=include_saved,
                    include_outcome=include_outcome,
                    include_report=include_report,
                    limit=limit,
                )
        except ConversationError as error:
            raise fail(error.status, str(error)) from None
        except DomainError:
            raise fail(401, "Sign in to see your saved calls.") from None

    @router.get("/submissions/summary")
    async def saved_calls_summary(request: Request, response: Response) -> dict[str, int]:
        host = guard(request, response, library=True)
        try:
            context = (
                learner_read_account(request)
                if host == "learner"
                else signed_in(read_require_actor, request, LIBRARY_BUDGET)
            )
            async with context as auth:
                return await account_library_summary(
                    ownership(auth.database, await workspace(auth.database, auth.resolved.actor)),
                    auth.resolved.actor,
                    shared_identity_locks=True,
                )
        except ConversationError as error:
            raise fail(error.status, str(error)) from None
        except DomainError:
            raise fail(401, "Sign in to see your saved calls.") from None

    @router.get("/activity")
    async def saved_calls_activity(request: Request, response: Response) -> dict[str, Any]:
        host = guard(request, response)
        try:
            context = (
                learner_read_account(request)
                if host == "learner"
                else asynccontextmanager(read_require_actor)(request)
            )
            async with context as auth:
                return await account_activity(
                    ownership(auth.database, await workspace(auth.database, auth.resolved.actor)),
                    auth.resolved.actor,
                    shared_identity_locks=True,
                )
        except ConversationError as error:
            raise fail(error.status, str(error)) from None
        except DomainError:
            raise fail(401, "Sign in to see your saved calls.") from None

    @router.get("/organisation/activity")
    async def organisation_receipt_activity(request: Request, response: Response) -> dict[str, Any]:
        host = guard(request, response)
        try:
            context = (
                learner_read_account(request)
                if host == "learner"
                else asynccontextmanager(read_require_actor)(request)
            )
            async with context as auth:
                return await organisation_acquisition_activity(
                    ownership(auth.database, await workspace(auth.database, auth.resolved.actor)),
                    auth.resolved.actor,
                    shared_identity_locks=True,
                )
        except ConversationError as error:
            raise fail(error.status, str(error)) from None
        except DomainError:
            raise fail(401, "Sign in to see your saved calls.") from None

    @router.get("/upload-policy")
    async def policy(request: Request, response: Response) -> dict[str, Any]:
        host = guard(request, response)
        if host == "learner":
            async with learner_read_account(request):
                pass
        return upload_policy(runtime.policy)

    @router.put("/submissions/{submission_id}/source", status_code=202)
    async def upload(submission_id: UUID, request: Request, response: Response) -> dict[str, Any]:
        guard(request, response, write=True)
        request_deadline = (
            asyncio.get_running_loop().time() + settings.sales_xray_upload_response_budget_seconds
        )
        lengths = request.headers.getlist("content-length")
        hashes = request.headers.getlist("x-source-sha256")
        policies = request.headers.getlist("x-upload-policy")
        # "accepted": this call's own tick. "standing": the seller's standing consent to have
        # their calls analysed as they arrive (call_ai.auto_consent), checked below.
        consents = request.headers.getlist("x-upload-consent")
        # "on-arrival", with a ticked call: the seller tapped Analyse on a lead's call, so
        # when their own standing consent is on now it covers the call too, and the server
        # starts it after its audio check like a "standing" upload (auto_start). Before,
        # only the page that sent it accepted the plan: a seller who left the page during a
        # long upload had a call that was never analysed (Wise Life, 19 Nov 2026: a
        # 13-minute call uploaded, its plan never accepted, with "Analyse my calls
        # automatically" on). Consent off: the call keeps its tap, as before. Only a
        # consent the seller gave and still holds is used, never one assumed for them.
        on_arrival = consents == ["accepted"] and request.headers.getlist("x-upload-start") == [
            "on-arrival"
        ]
        if (
            len(lengths) != 1
            or re.fullmatch(r"[1-9][0-9]{0,8}", lengths[0]) is None
            or int(lengths[0]) > min(runtime.storage.max_bytes, MAX_AUDIO_BYTES)
            or request.headers.getlist("content-type") != ["application/octet-stream"]
            or request.headers.getlist("content-encoding") not in ([], ["identity"])
            or request.headers.getlist("transfer-encoding")
            or len(hashes) != 1
            or _SHA.fullmatch(hashes[0]) is None
            or len(policies) != 1
            or policies[0] != upload_policy(runtime.policy)["policy_sha256"]
            or consents not in (["accepted"], ["standing"])
        ):
            raise fail(
                422,
                "Choose an audio or video file up to 100 MB and accept the current upload terms.",
            )
        try:
            # How the phone captured it (ADR 0056 F2): stored when the call row is created.
            # Each request runs in its own context, so it never reaches another upload.
            UPLOAD_CAPTURE_SOURCE.set(
                capture_source_header(request.headers.getlist("x-capture-source"))
            )
        except ConversationError as error:
            raise fail(error.status, str(error)) from None
        # Authenticate before accepting bytes. No database transaction remains
        # open during network streaming or isolated native decoding.
        actor_binding: tuple[UUID, UUID, UUID | None] | None = None
        standing_consent: UUID | None = None
        async with asynccontextmanager(current_owner)(request) as owner:
            workspace = owner.ownership.tenant_id
            await require_sales_xray_write_profile(owner.ownership.database, owner.actor)
            _capture_binding(owner, request)
            actor_binding = _actor_binding(owner.actor)
            if consents == ["standing"]:
                standing_consent = await _standing_consent(owner, policies[0])
            elif on_arrival:
                standing_consent = await _standing_consent_found(owner, policies[0])
            if isinstance(owner.ownership, ImportOwnership):
                reused = await owner.ownership.existing_source(
                    submission_id,
                    source_sha256=hashes[0],
                    source_bytes=int(lengths[0]),
                    policy_sha256=policies[0],
                )
                if reused is not None:
                    return reused
            allowance = await owner.ownership.sessions.allowance(**owner.arguments)
            available_seconds = allowance["available_seconds"]
            if (
                not allowance.get("unlimited")
                and isinstance(available_seconds, int)
                and available_seconds <= 0
            ):
                refusal = out_of_minutes(
                    allowance,
                    organisation=owner.actor is not None
                    and owner.actor.tenant_id not in (None, public),
                )
                try:
                    existing = await owner.ownership.require_submission_owner(
                        submission_id, **owner.arguments
                    )
                except ConversationNotFound:
                    raise fail(409, refusal) from None
                if existing.source_sha256 != hashes[0]:
                    raise fail(409, refusal)
        try:
            capacity.acquire_nowait()
        except anyio.WouldBlock:
            raise fail(429, "Another recording is uploading. Retry shortly.") from None
        try:
            # The whole file is received into private scratch first (22 Dec 2026): a slow phone
            # holds nobody up. The storage fence is taken only to check and keep the file, and
            # shared, as AI steps hold it: only a deletion has the storage to itself, and a call
            # sent again, which waits here for its own AI step, before it takes any row. The
            # audio helper takes one check at a time, so uploads take turns for it.
            with tempfile.TemporaryDirectory(prefix="work-", dir=runtime.scratch.root) as folder:
                path = Path(folder) / "source.media"
                received = 0
                stream = request.stream()
                with path.open("xb") as target:
                    try:
                        while True:
                            remaining = request_deadline - asyncio.get_running_loop().time()
                            if remaining <= 0:
                                raise fail(
                                    408,
                                    "The upload took too long. Retry from a faster connection "
                                    "or choose a smaller file.",
                                )
                            async with asyncio.timeout(min(30, remaining)):
                                chunk = await anext(stream, None)
                            if chunk in (None, b""):
                                break
                            if type(chunk) is not bytes or len(chunk) > CHUNK_BYTES:
                                raise fail(413, "The upload frame exceeds the byte limit.")
                            received += len(chunk)
                            if received > int(lengths[0]):
                                raise fail(413, "The file exceeds its selected size.")
                            await join_thread(target.write, chunk)
                    except TimeoutError:
                        if request_deadline - asyncio.get_running_loop().time() <= 0:
                            raise fail(
                                408,
                                "The upload took too long. Retry from a faster connection "
                                "or choose a smaller file.",
                            ) from None
                        raise fail(
                            408, "The upload was interrupted. Try this file again."
                        ) from None
                    except ClientDisconnect:
                        raise fail(
                            408, "The upload was interrupted. Try this file again."
                        ) from None
                    finally:
                        await stream.aclose()
                if received != int(lengths[0]):
                    raise fail(422, "The complete recording was not received.")
                # The audio check comes first, under its own lock: whoever waits for the storage
                # never waits for another call's check.
                async with _FencedExecutor(runtime.scratch.root) as turn:
                    bounded_preflight = _preflight_with_deadline(
                        preflight,
                        deadline=request_deadline,
                        now=asyncio.get_running_loop().time,
                    )
                    measured = await turn.run(
                        bounded_preflight.measure, path, submission_id, hashes[0]
                    )

                async def is_kept() -> bool:
                    async with sessions() as database:
                        found = await database.scalar(
                            select(ConversationAcquisitionUsage.id).where(
                                ConversationAcquisitionUsage.tenant_id == workspace,
                                ConversationAcquisitionUsage.submission_id == submission_id,
                            )
                        )
                    return found is not None

                async def keep() -> tuple[dict[str, Any], _Owner | None]:
                    """The whole call in one transaction. Without an owner: an imported call
                    that is here already, answered as it is."""
                    nonlocal standing_consent
                    async with asynccontextmanager(current_owner)(request) as owner:
                        await require_sales_xray_write_profile(
                            owner.ownership.database, owner.actor
                        )
                        if _actor_binding(owner.actor) != actor_binding:
                            raise fail(409, "Your account or tenant changed during upload.")
                        if isinstance(owner.ownership, ImportOwnership):
                            reused = await owner.ownership.existing_source(
                                submission_id,
                                source_sha256=measured.source.source_sha256,
                                source_bytes=received,
                                policy_sha256=policies[0],
                            )
                            if reused is not None:
                                return reused, None
                        if consents == ["standing"]:
                            # Turned off while the bytes streamed: this call waits for a tap.
                            standing_consent = await _standing_consent(owner, policies[0])
                        elif on_arrival:
                            # Read again too: off now, the ticked call keeps its tap.
                            standing_consent = await _standing_consent_found(owner, policies[0])
                        service = AcquisitionProcessing(owner.ownership, runtime)
                        actor, quote = await service.prepare(
                            measured,
                            policy_sha256=policies[0],
                            standing_consent_id=standing_consent,
                            **owner.arguments,
                        )
                        with path.open("rb") as source:
                            await service.application.store_source(
                                actor,
                                UUID(quote["recording_id"]),
                                chunks=iter(lambda: source.read(CHUNK_BYTES), b""),
                                storage=runtime.storage,
                            )
                        accepted = await service.enqueue(actor, quote)
                        return {
                            "submission_id": str(submission_id),
                            "source_sha256": measured.source.source_sha256,
                            "duration_ms": measured.source.duration_ms,
                            "allowance": await owner.ownership.sessions.allowance(
                                **owner.arguments
                            ),
                            **accepted,
                        }, owner

                alone = await is_kept()
                while True:
                    async with _FencedExecutor(runtime.storage.root, exclusive=alone):
                        if not alone and await is_kept():
                            # The same call, sent twice, was kept a moment ago: from here on
                            # this is a call sent again, which waits for its own AI step.
                            alone = True
                            continue
                        try:
                            upload_result, keeper = await keep()
                        except DBAPIError as error:
                            if not _is_postgres_deadlock(error):
                                raise
                            # Nothing of it was kept; the received file is still here.
                            upload_result, keeper = await keep()
                    break
                if keeper is None:
                    return upload_result
            earlier_report_id: str | None = None
            try:
                # Commit the upload before taking the library's read fences. A
                # guest claim acquires those fences before the upload lock.
                async with sessions() as database, database.begin():
                    earlier_report_id = await earlier_report_submission_id(
                        ownership(database, workspace),
                        submission_id=submission_id,
                        source_sha256=measured.source.source_sha256,
                        token=keeper.token,
                        actor=keeper.actor,
                        shared_identity_locks=True,
                    )
            except (ConversationError, SQLAlchemyError):
                # Upload completion remains successful if the optional history
                # hint cannot be read; the owner can still open the saved call.
                earlier_report_id = None
            upload_result["earlier_report_submission_id"] = earlier_report_id
            return upload_result
        except StorageError:
            raise fail(422, "The recording could not be verified in private storage.") from None
        except ConversationError as error:
            raise fail(error.status, str(error)) from None
        finally:
            capacity.release()
        raise fail(500, "The upload did not finish. Try again.")

    @router.get(
        "/submissions/{submission_id}", responses={200: {"model": _SubmissionProgressResponse}}
    )
    async def progress(
        submission_id: UUID,
        request: Request,
        response: Response,
        owner: _Owner = read_dependency,
        include_lead: bool = False,
    ) -> dict[str, Any]:
        guard(request, response, allowed=frozenset({"include_lead"}))
        result, label = await progress_with_deadlock_retry(submission_id, owner)
        body = {
            **result,
            "display_name": label.display_name,
            "display_name_revision": label.revision,
        }
        # The lead this call belongs to, as the Calls list names it (slice 7): the
        # Report links to it. Asked for, so readers that check the shape are unchanged.
        if include_lead and owner.actor is not None:
            lead = (
                await call_leads(owner.ownership.database, owner.actor.tenant_id, [submission_id])
            ).get(submission_id)
            if lead is not None:
                body["lead"] = lead
        return body

    @router.get("/submissions/{submission_id}/report")
    async def report(
        submission_id: UUID, request: Request, response: Response, owner: _Owner = read_dependency
    ) -> dict[str, Any]:
        guard(request, response)
        result = await AcquisitionReports(owner.ownership).report(
            submission_id, **owner.arguments, allow_organisation_read=True
        )
        result = await enrich_report_structure(
            result,
            owner.ownership,
            submission_id,
            actor=owner.actor,
            shared_identity_locks=owner.shared_identity_locks,
        )
        label = await read_submission_label(
            owner.ownership, submission_id, **owner.arguments, allow_organisation_read=True
        )
        return {
            **result,
            "display_name": label.display_name,
            "display_name_revision": label.revision,
        }

    @router.patch("/submissions/{submission_id}/label")
    async def rename_submission(
        submission_id: UUID,
        request: Request,
        response: Response,
        if_match: str | None = Header(default=None, alias="If-Match"),
        owner: _Owner = dependency,
    ) -> dict[str, Any]:
        guard(request, response, write=True)
        try:
            expected_revision = parse_revision_etag(if_match)
        except ConversationError as error:
            raise fail(error.status, str(error)) from None
        content_types = request.headers.getlist("content-type")
        if (
            len(content_types) != 1
            or content_types[0].split(";", 1)[0].strip().lower() != "application/json"
        ):
            raise fail(415, "Choose a call name using JSON.")
        raw = bytearray()
        try:
            async with asyncio.timeout(5):
                async for block in request.stream():
                    if len(raw) + len(block) > 2048:
                        raise fail(413, "The call name is too large.")
                    raw.extend(block)
            payload = SubmissionLabelUpdate.model_validate_json(bytes(raw))
        except (ValidationError, ValueError):
            raise fail(422, "Choose a valid call name.") from None
        except (TimeoutError, ClientDisconnect):
            raise fail(408, "The call name update was interrupted. Try again.") from None
        request_id = getattr(request.state, "request_id", None)
        try:
            label = await update_submission_label(
                owner.ownership,
                submission_id,
                actor=owner.actor,
                expected_revision=expected_revision,
                display_name=payload.display_name,
                request_id=request_id if isinstance(request_id, str) else None,
                shared_identity_locks=owner.shared_identity_locks,
            )
        except ConversationError as error:
            raise fail(error.status, str(error)) from None
        response.headers["ETag"] = format_revision_etag(label.revision)
        return {"display_name": label.display_name, "display_name_revision": label.revision}

    @router.put("/submissions/{submission_id}/saved")
    async def save_report(
        submission_id: UUID,
        request: Request,
        response: Response,
        owner: _Owner = dependency,
    ) -> dict[str, bool]:
        """Save or unsave the call's report for the signed-in person (Reports V4)."""
        guard(request, response, write=True)
        content_types = request.headers.getlist("content-type")
        if (
            len(content_types) != 1
            or content_types[0].split(";", 1)[0].strip().lower() != "application/json"
        ):
            raise fail(415, "Save a report using JSON.")
        raw = bytearray()
        try:
            async with asyncio.timeout(5):
                async for block in request.stream():
                    if len(raw) + len(block) > 64:
                        raise fail(413, "That request is too large.")
                    raw.extend(block)
            payload = ReportSavedUpdate.model_validate_json(bytes(raw))
        except (ValidationError, ValueError):
            raise fail(422, "Say whether the report is saved.") from None
        except (TimeoutError, ClientDisconnect):
            raise fail(408, "Saving the report was interrupted. Try again.") from None
        if owner.actor is None:
            raise fail(401, "Sign in to save reports.")
        try:
            saved = await set_report_saved(
                owner.ownership,
                submission_id,
                actor=owner.actor,
                saved=payload.saved,
                shared_identity_locks=owner.shared_identity_locks,
            )
        except ConversationError as error:
            if error.status in (403, 404):
                raise fail(404, "This saved call is unavailable.") from None
            raise fail(error.status, str(error)) from None
        return {"saved": saved}

    def speaker_map_failure(error: ConversationError) -> HTTPException:
        if isinstance(error, ConversationEditDenied):
            # A teammate's call this member may read about but not change (G9).
            return fail(403, str(error))
        if error.status in (403, 404):
            return fail(404, "This saved call is unavailable.")
        message = str(error).replace("A call name", "A speaker name")
        message = message.replace("The call-name revision", "The speaker revision")
        return fail(error.status, message.replace("120 characters", "80 characters"))

    async def speaker_map_owner(request: Request) -> AsyncIterator[_Owner]:
        resolve_owner = read_only_owner if request.method in {"GET", "HEAD"} else current_owner
        try:
            async with asynccontextmanager(resolve_owner)(request) as owner:
                yield owner
        except HTTPException as error:
            # The shared owner dependency rejects an unserved workspace before
            # entering the route. Keep that denial private for this resource too.
            if error.status_code == 403 and error.detail == WORKSPACE_UNAVAILABLE_MESSAGE:
                raise fail(404, "This saved call is unavailable.") from None
            raise

    speaker_dependency = Depends(speaker_map_owner, scope="function")

    @router.get("/submissions/{submission_id}/speaker-map")
    async def speaker_map(
        submission_id: UUID,
        request: Request,
        response: Response,
        owner: _Owner = speaker_dependency,
    ) -> dict[str, Any]:
        guard(request, response)
        try:
            result = await read_speaker_map(
                owner.ownership,
                submission_id,
                actor=owner.actor,
                shared_identity_locks=owner.shared_identity_locks,
                allow_organisation_read=True,
            )
        except ConversationError as error:
            raise speaker_map_failure(error) from None
        response.headers["ETag"] = format_revision_etag(result["user_revision"])
        return result

    @router.put("/submissions/{submission_id}/speaker-map")
    async def save_speaker_map(
        submission_id: UUID,
        request: Request,
        response: Response,
        if_match: str | None = Header(default=None, alias="If-Match"),
        owner: _Owner = speaker_dependency,
    ) -> dict[str, Any]:
        guard(request, response, write=True)
        try:
            expected_revision = parse_revision_etag(if_match)
        except ConversationError as error:
            raise speaker_map_failure(error) from None
        content_types = request.headers.getlist("content-type")
        if (
            len(content_types) != 1
            or content_types[0].split(";", 1)[0].strip().lower() != "application/json"
        ):
            raise fail(415, "Choose speakers using JSON.")
        raw = bytearray()
        try:
            async with asyncio.timeout(5):
                async for block in request.stream():
                    if len(raw) + len(block) > 8192:
                        raise fail(413, "The speaker choices are too large.")
                    raw.extend(block)
            payload = SpeakerMapUpdate.model_validate_json(bytes(raw))
        except (ValidationError, ValueError):
            raise fail(422, "Choose valid speaker roles and names.") from None
        except (TimeoutError, ClientDisconnect):
            raise fail(408, "The speaker update was interrupted. Try again.") from None
        try:
            request_id = getattr(request.state, "request_id", None)
            result = await confirm_speaker_map(
                owner.ownership,
                submission_id,
                actor=owner.actor,
                expected_revision=expected_revision,
                transcript_revision=payload.transcript_revision,
                speakers=payload.speakers,
                request_id=request_id if isinstance(request_id, str) else None,
                shared_identity_locks=owner.shared_identity_locks,
            )
        except ConversationError as error:
            raise speaker_map_failure(error) from None
        response.headers["ETag"] = format_revision_etag(result["user_revision"])
        return result

    @router.get("/submissions/{submission_id}/report.docx")
    async def download_report(
        submission_id: UUID, request: Request, response: Response, owner: _Owner = read_dependency
    ) -> Response:
        guard(request, response)
        try:
            envelope = await AcquisitionReports(owner.ownership).report(
                submission_id, **owner.arguments, allow_organisation_read=True
            )
            document = report_docx_bytes(envelope)
        except ConversationError as error:
            raise fail(error.status, str(error)) from None
        except (KeyError, TypeError, ValueError):
            raise fail(409, "The saved sales report could not be exported.") from None
        return Response(
            content=document,
            media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            headers={
                **_PRIVATE,
                "Content-Disposition": 'attachment; filename="sales-call-report.docx"',
                "X-Content-Type-Options": "nosniff",
            },
        )

    @router.get("/submissions/{submission_id}/transcript")
    async def transcript(
        submission_id: UUID,
        request: Request,
        response: Response,
        owner: _Owner = read_dependency,
        early: bool = False,
    ) -> dict[str, Any]:
        """`early`: also while the report is being made, as soon as the listening step is
        saved, for the person who added the call (the waiting screen shows a few of its
        lines). The same shape; lines with a number or an address wait for the report."""
        guard(request, response, allowed=frozenset({"early"}))
        return await AcquisitionReports(owner.ownership).transcript(
            submission_id, **owner.arguments, allow_organisation_read=True, early=early
        )

    @router.get("/submissions/{submission_id}/waveform")
    async def waveform(
        submission_id: UUID, request: Request, response: Response, owner: _Owner = read_dependency
    ) -> dict[str, Any]:
        guard(request, response)
        return await AcquisitionReports(owner.ownership).waveform(
            submission_id, **owner.arguments, allow_organisation_read=True
        )

    @router.delete("/submissions/{submission_id}", status_code=202)
    async def delete_submission(
        submission_id: UUID,
        request: Request,
        response: Response,
        key: str = Header(alias="Idempotency-Key", min_length=1, max_length=128),
        owner: _Owner = dependency,
    ) -> dict[str, Any]:
        guard(request, response, write=True)
        return await owner.ownership.request_deletion(submission_id, key=key, **owner.arguments)

    @router.post("/submissions/{submission_id}/retry", status_code=201)
    async def prepare_retry(
        submission_id: UUID,
        request: Request,
        response: Response,
        key: str = Header(alias="Idempotency-Key", min_length=1, max_length=128),
        owner: _Owner = dependency,
    ) -> dict[str, Any]:
        guard(request, response, write=True)
        await require_sales_xray_write_profile(owner.ownership.database, owner.actor)
        from ac_platform.conversation_intelligence.acquisition_retry import prepare_analysis_retry

        return await prepare_analysis_retry(
            owner.ownership,
            runtime,
            submission_id,
            key=key,
            token=owner.token,
            actor=owner.actor,
        )

    @router.post("/submissions/{submission_id}/full-report", status_code=201)
    async def prepare_full_report(
        submission_id: UUID,
        request: Request,
        response: Response,
        key: str = Header(alias="Idempotency-Key", min_length=1, max_length=128),
        owner: _Owner = dependency,
    ) -> dict[str, Any]:
        """Get full report (owner, 21 Oct 2026): one call its seller's AI level stopped
        (Off, Data only) gets the full analysis. Organisation owners and admins only.
        The upgrade is recorded and audited, then a fresh plan is prepared exactly as a
        retry is, for the person to accept; it reuses the call's saved transcript."""
        guard(request, response, write=True)
        await require_sales_xray_write_profile(owner.ownership.database, owner.actor)
        database = owner.ownership.database
        if owner.actor is None or not await owner.ownership.organisation_call_reader(owner.actor):
            raise fail(403, "Only the organisation's owners and admins can get a full report.")
        if runtime.authority is None:
            raise fail(409, "Provider analysis is not enabled for this upload yet.")
        scope = await owner.ownership.require_submission_owner(
            submission_id, **owner.arguments, allow_organisation_start=True
        )
        # Before anything is recorded: no upgrade, no audit, no plan (11 Dec 2026).
        await refuse_no_conversation(database, scope)
        latest = await database.scalar(
            select(ConversationProcessingPlan)
            .where(
                ConversationProcessingPlan.recording_id == scope.recording_id,
                ConversationProcessingPlan.tenant_id == scope.tenant_id,
                ConversationProcessingPlan.processing_lease_id == scope.processing_lease_id,
                ConversationProcessingPlan.erased_at.is_(None),
            )
            .order_by(
                ConversationProcessingPlan.created_at.desc(), ConversationProcessingPlan.id.desc()
            )
            .limit(1)
        )
        call = await call_ai_store.level_for_call(database, scope.tenant_id, scope.recording_id)
        stopped = (
            latest is not None
            and latest.state == "held"
            and latest.progress.get("failure_code") in call_ai_policy.FAILURE_CODES
        )
        now = datetime.now(UTC)
        stopped_before = None if latest is None else latest.progress.get("current_stage")
        upgraded = stopped and call.source != "upgrade"
        if upgraded:
            await call_ai_store.record_upgrade(
                database,
                tenant_id=scope.tenant_id,
                recording_id=scope.recording_id,
                call=call,
                actor_person_id=owner.actor.person_id,
                now=now,
            )
        elif not stopped and not (
            # The same request again after the plan was prepared: the retry's own
            # receipt answers it, and refuses anything else.
            call.source == "upgrade" and latest is not None and latest.state == "quoted"
        ):
            raise fail(409, "This call isn't waiting for a full report.")
        from ac_platform.conversation_intelligence.acquisition_retry import prepare_analysis_retry

        prepared = await prepare_analysis_retry(
            owner.ownership,
            runtime,
            submission_id,
            key=key,
            token=owner.token,
            actor=owner.actor,
            allow_organisation_start=True,
        )
        if upgraded:
            # Last: the new plan takes the budget and the minutes, which come before the log.
            await AuditRepository(database).append(
                tenant_id=scope.tenant_id,
                actor_person_id=owner.actor.person_id,
                session_id=owner.actor.session_id,
                action="sales_xray.call_ai.full_report",
                resource_type="conversation_submission",
                resource_id=submission_id,
                payload={
                    "recording_id": str(scope.recording_id),
                    "call_owner_person_id": None if call.person_id is None else str(call.person_id),
                    "level": call.level,
                    "stopped_before": stopped_before,
                },
                now=now,
            )
        return prepared

    @router.post("/submissions/{submission_id}/plan/quote", status_code=201)
    async def quote_plan(
        submission_id: UUID,
        request: Request,
        response: Response,
        key: str = Header(alias="Idempotency-Key", min_length=1, max_length=128),
        owner: _Owner = dependency,
    ) -> dict[str, Any]:
        guard(request, response, write=True)
        await require_sales_xray_write_profile(owner.ownership.database, owner.actor)
        report_language = await quote_language_preference(request)
        if runtime.authority is None:
            raise fail(409, "Your recording is private. Provider analysis is not enabled yet.")
        # Organisation owners/admins may start a member's call (owner, 16 Oct).
        scope = await owner.ownership.require_submission_owner(
            submission_id, **owner.arguments, allow_organisation_start=True
        )
        if not scope.claimed_account:
            raise fail(403, "Claim this saved call with the same AC account before processing it.")
        await refuse_no_conversation(owner.ownership.database, scope)
        continuation_grant_id = await owner.ownership.ensure_processing_continuation(
            submission_id, key=key, **owner.arguments, allow_organisation_start=True
        )
        actor = await owner.ownership.resolve_processing_actor(
            submission_id, **owner.arguments, allow_organisation_start=True
        )
        return await ConversationProcessingPlans(
            ConversationApplication(owner.ownership.database), runtime.authority, runtime.storage
        ).quote(
            actor,
            scope.recording_id,
            key=key,
            continuation_grant_id=continuation_grant_id,
            report_language=report_language,
        )

    @router.get("/submissions/{submission_id}/plan")
    async def read_plan(
        submission_id: UUID, request: Request, response: Response, owner: _Owner = read_dependency
    ) -> dict[str, Any]:
        guard(request, response)
        scope = await owner.ownership.require_submission_owner(
            submission_id, **owner.arguments, allow_organisation_read=True
        )
        try:
            return await ConversationProcessingPlans.latest_submission_view(
                owner.ownership.database,
                tenant_id=scope.tenant_id,
                person_id=scope.processing_person_id,
                recording_id=scope.recording_id,
                processing_lease_id=scope.processing_lease_id,
            )
        except ConversationError as error:
            raise fail(error.status, str(error)) from None

    @router.post("/submissions/{submission_id}/plan", status_code=202)
    async def accept_plan(
        submission_id: UUID,
        request: Request,
        response: Response,
        key: str = Header(alias="Idempotency-Key", min_length=1, max_length=128),
        owner: _Owner = dependency,
    ) -> dict[str, Any]:
        guard(request, response, write=True)
        await require_sales_xray_write_profile(owner.ownership.database, owner.actor)
        if request.headers.get("content-type", "").split(";", 1)[0] != "application/json":
            raise fail(415, "Approve the displayed analysis plan.")
        raw = bytearray()
        try:
            async with asyncio.timeout(10):
                async for block in request.stream():
                    if len(raw) + len(block) > 16384:
                        raise fail(413, "The analysis approval is too large.")
                    raw.extend(block)
            payload = PlanAcceptance.model_validate_json(raw)
        except (ValidationError, ValueError):
            raise fail(422, "Approve the exact displayed plan and privacy terms.") from None
        except (TimeoutError, ClientDisconnect):
            raise fail(408, "The analysis approval was interrupted. Try again.") from None
        if runtime.authority is None:
            raise fail(409, "Provider analysis is not enabled for this upload yet.")
        # "standing": no tap; the seller's standing consent to have their own calls
        # analysed as they arrive (call_ai.auto_consent) accepts the plan instead.
        _capture_binding(owner, request)
        consents = request.headers.getlist("x-upload-consent")
        if consents not in ([], ["standing"]):
            raise fail(422, "Approve the exact displayed plan and privacy terms.")
        scope = await owner.ownership.require_submission_owner(
            submission_id, **owner.arguments, allow_organisation_start=True
        )
        if not scope.claimed_account:
            raise fail(403, "Claim this saved call with the same AC account before processing it.")
        await refuse_no_conversation(owner.ownership.database, scope)
        call_owner = await owner.ownership.call_owner_person_id(submission_id)
        standing_consent: UUID | None = None
        if consents == ["standing"]:
            if owner.actor is None or call_owner != owner.actor.person_id:
                raise fail(409, "Automatic analysis covers your own calls only.")
            standing_consent = await _standing_consent(
                owner, upload_policy(runtime.policy)["policy_sha256"]
            )
            if await heard_already(owner.ownership, scope, actor=owner.actor):
                # As the server's own start (auto_start): once by itself, again by a tap.
                raise fail(
                    409,
                    "This recording is already on another of your calls. Tap Analyse the call "
                    "to analyse it again.",
                )
        plans = ConversationProcessingPlans(
            ConversationApplication(owner.ownership.database), runtime.authority, runtime.storage
        )
        await owner.ownership.ensure_processing_continuation(
            submission_id,
            key=key,
            **owner.arguments,
            allow_organisation_start=True,
            accounts_first=plans.accounts_first,
        )
        actor = await owner.ownership.resolve_processing_actor(
            submission_id, **owner.arguments, allow_organisation_start=True
        )
        # A plan accepted before (by the server's automatic start, auto_start, or an
        # earlier click) is only shown again: this request started nothing, so it records
        # no start of its own.
        accepted_before = (
            await owner.ownership.database.scalar(
                select(ConversationProcessingPlan.acceptance_command_id).where(
                    ConversationProcessingPlan.id == payload.plan_id,
                    ConversationProcessingPlan.recording_id == scope.recording_id,
                )
            )
            is not None
        )
        accepted = await plans.accept(actor, scope.recording_id, payload, key=key)
        if accepted_before:
            return accepted
        if standing_consent is not None and owner.actor is not None:
            # The plan's receipt stays the plan's own; this names the consent it relied on.
            await AuditRepository(owner.ownership.database).append(
                tenant_id=owner.ownership.tenant_id,
                actor_person_id=owner.actor.person_id,
                session_id=owner.actor.session_id,
                action="conversation.auto_analysis_started",
                resource_type="conversation_submission",
                resource_id=submission_id,
                payload={
                    "standing_consent_event_id": str(standing_consent),
                    "plan_id": str(accepted.get("id")),
                },
            )
        if owner.actor is not None and call_owner != owner.actor.person_id:
            # Every start on someone else's call names who started it, for whose call.
            await AuditRepository(owner.ownership.database).append(
                tenant_id=owner.ownership.tenant_id,
                actor_person_id=owner.actor.person_id,
                session_id=owner.actor.session_id,
                action="conversation.organisation_analysis_started",
                resource_type="conversation_submission",
                resource_id=submission_id,
                payload={
                    "call_owner_person_id": None if call_owner is None else str(call_owner),
                    "plan_id": str(accepted.get("id")),
                },
            )
        return accepted

    @router.post("/submissions/{submission_id}/c5-benchmark/quote", status_code=201)
    async def quote_acquisition_c5_benchmark(
        submission_id: UUID,
        request: Request,
        response: Response,
        key: str = Header(alias="Idempotency-Key", min_length=1, max_length=128),
        owner: _Owner = dependency,
    ) -> dict[str, Any]:
        guard(request, response, write=True)
        await require_empty_benchmark_quote_body(request)
        (
            app,
            processor,
            recording,
            _bundle,
            benchmark,
            stage_request,
        ) = await acquisition_benchmark_context(submission_id, key, owner)
        assert runtime.authority is not None and owner.actor is not None
        quote = await runtime.authority.issue(
            app,
            processor,
            recording.id,
            key=key,
            request=stage_request,
        )
        now = app.clock()
        await record_owner_benchmark_receipt(
            app,
            owner.actor,
            processor,
            recording,
            benchmark,
            UUID(quote["id"]),
            quote["quote_fingerprint"],
            now,
            accepted=False,
        )
        return {
            **quote,
            "purpose": "acquisition_c5_benchmark",
            "benchmark_approval_id": str(benchmark.id),
        }

    @router.post("/submissions/{submission_id}/c5-benchmark", status_code=202)
    async def accept_acquisition_c5_benchmark(
        submission_id: UUID,
        request: Request,
        response: Response,
        key: str = Header(alias="Idempotency-Key", min_length=1, max_length=128),
        owner: _Owner = dependency,
    ) -> dict[str, Any]:
        guard(request, response, write=True)
        if request.headers.get("content-type", "").split(";", 1)[0] != "application/json":
            raise fail(415, "Approve the exact displayed benchmark quote.")
        raw = bytearray()
        try:
            async with asyncio.timeout(5):
                async for block in request.stream():
                    if len(raw) + len(block) > 8192:
                        raise fail(413, "The benchmark acceptance is too large.")
                    raw.extend(block)
            payload = AcquisitionC5BenchmarkAcceptance.model_validate_json(raw)
        except (ValidationError, ValueError):
            raise fail(422, "Approve the exact displayed benchmark quote.") from None
        except (TimeoutError, ClientDisconnect):
            raise fail(408, "The benchmark acceptance was interrupted.") from None

        (
            app,
            processor,
            recording,
            bundle,
            benchmark,
            stage_request,
        ) = await acquisition_benchmark_context(submission_id, key, owner)
        assert runtime.authority is not None and owner.actor is not None
        inference = ConversationInference(app, authority=runtime.authority)
        plan = await ReportingPipeline(inference).plan(recording, stage_request)
        row, quote, _permission = await inference._quote(
            processor,
            recording,
            payload.quote_id,
            plan,
            app.clock(),
            require_acceptance=False,
        )
        if (
            payload.accepted is not True
            or payload.quote_fingerprint != quote.fingerprint
            or payload.privacy_revision != quote.privacy_revision
        ):
            raise fail(409, "Approve the exact displayed benchmark quote and privacy terms.")
        await validate_benchmark_scope(
            app,
            processor,
            recording,
            bundle,
            benchmark,
            app.clock(),
            quote=row,
            require_owner_quote=True,
        )
        await record_owner_benchmark_receipt(
            app,
            owner.actor,
            processor,
            recording,
            benchmark,
            payload.quote_id,
            quote.fingerprint,
            app.clock(),
            accepted=True,
        )
        acceptance = QuoteAcceptance(
            quote_fingerprint=payload.quote_fingerprint,
            privacy_revision=payload.privacy_revision,
            accepted=True,
        )
        await inference.accept(
            processor,
            recording.id,
            payload.quote_id,
            acceptance,
            request=stage_request,
        )
        started = await inference.request_stage(
            processor,
            recording.id,
            payload.quote_id,
            key=key,
            request=stage_request,
        )
        return {
            **started,
            "purpose": "acquisition_c5_benchmark",
            "benchmark_approval_id": str(benchmark.id),
        }

    @router.get("/submissions/{submission_id}/source")
    async def playback(
        submission_id: UUID,
        request: Request,
        response: Response,
        owner: _Owner = streaming_dependency,
    ) -> StreamingResponse:
        guard(request, response)
        _scope, recording = await AcquisitionReports(owner.ownership).recording(
            submission_id, **owner.arguments, allow_organisation_read=True
        )
        ranges = request.headers.getlist("range")
        try:
            if len(ranges) > 1:
                raise ValueError("duplicate_range")
            start, end = byte_range(ranges[0] if ranges else None, recording.source_bytes)
        except ValueError:
            raise HTTPException(
                416,
                "Use a single valid audio byte range.",
                headers={**_PRIVATE, "Content-Range": f"bytes */{recording.source_bytes}"},
            ) from None
        iterator = None
        try:
            key = await resolve_source_key(owner.ownership.database, recording)
            iterator = runtime.storage.iter_bytes(key, expected_sha256=recording.source_sha256)
            first = await join_thread(lambda: next(iterator, None))
            if first is None:
                raise StorageError("empty_private_source")
        except BaseException as error:
            close = getattr(iterator, "close", None)
            if close is not None:
                await join_thread(close)
            if isinstance(error, StorageError | OSError):
                raise fail(409, "The retained recording is unavailable.") from None
            raise
        headers = {
            **_PRIVATE,
            "Accept-Ranges": "bytes",
            "Content-Length": str(end - start + 1),
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": 'inline; filename="sales-call"',
        }
        if ranges:
            headers["Content-Range"] = f"bytes {start}-{end}/{recording.source_bytes}"
        return _PrivateAudioResponse(
            iterator,
            first,
            start,
            end,
            status_code=206 if ranges else 200,
            media_type=recording.content_type,
            headers=headers,
        )

    if settings.environment != "production":
        from ac_platform.http.conversation_synthetic_imports import install_synthetic_import_http

        install_synthetic_import_http(
            router,
            current_owner=current_owner,
            read_only_owner=read_only_owner,
            guard=guard,
            fail=fail,
            runtime=runtime,
            preflight=preflight,
        )

    install_import_http(
        router,
        current_owner=current_owner,
        read_only_owner=read_only_owner,
        guard=guard,
        fail=fail,
        policy_sha256=lambda: upload_policy(runtime.policy)["policy_sha256"],
    )
    application.include_router(router)

    from ac_platform.http.conversation_prospects import install_prospect_http

    # The separately owned prospect installer takes a synchronous served scope.
    # Adapt that port after live registry admission without changing its routes
    # or keeping a process-wide cache of organisation ids.
    prospect_tenant: ContextVar[UUID | None] = ContextVar("prospect_served_tenant", default=None)

    class ProspectWorkspaceScope:
        def __contains__(self, tenant_id: object) -> bool:
            return tenant_id is not None and tenant_id == prospect_tenant.get()

    def prospect_actor_dependency(dependency: RequireActor) -> RequireActor:
        async def admitted(request: Request) -> AsyncIterator[AuthenticatedTransaction]:
            async with asynccontextmanager(dependency)(request) as auth:
                tenant_id = await workspace(auth.database, auth.resolved.actor)
                token = prospect_tenant.set(tenant_id)
                try:
                    yield auth
                finally:
                    prospect_tenant.reset(token)

        return admitted

    prospect_actor = prospect_actor_dependency(require_actor)
    prospect_actor.read_only = prospect_actor_dependency(read_require_actor)  # type: ignore[attr-defined]
    install_prospect_http(
        application,
        settings=settings,
        require_actor=prospect_actor,
        factory=factory,
        served=cast(frozenset[UUID], ProspectWorkspaceScope()),
    )
