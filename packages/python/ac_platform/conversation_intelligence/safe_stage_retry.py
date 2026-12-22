"""Bounded successor checkpoints; never clear or replay an old provider send."""

from __future__ import annotations

from collections.abc import Sequence, Set
from dataclasses import replace
from datetime import datetime
from typing import TYPE_CHECKING, Any, Final, Literal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.audit.models import AuditEvent
from ac_platform.conversation_intelligence import gemini_audio
from ac_platform.conversation_intelligence.application import (
    ConversationConflict,
    ConversationDenied,
    utc,
)
from ac_platform.conversation_intelligence.checkpoints import content_hash
from ac_platform.conversation_intelligence.entitlements import (
    BudgetAccount,
    ExecutionPermission,
    Reservation,
)
from ac_platform.conversation_intelligence.failure_detail import PROVIDER_RESULT_VALIDATION_FAILED
from ac_platform.conversation_intelligence.models import (
    ConversationBudgetAccount,
    ConversationInferenceTask,
    ConversationPlanStageAuthorization,
    ConversationProcessingPlan,
    ConversationQuote,
    ConversationRecording,
)
from ac_platform.conversation_intelligence.provider_failure_observation import (
    ProviderFailureObservation,
)
from ac_platform.outbox.models import Job

if TYPE_CHECKING:
    from ac_platform.conversation_intelligence.inference import ServicePlan

MAX_SOURCE_STAGE_ATTEMPTS = 3
_INFERENCE_JOB: Final = "conversation.infer_provider.v1"
_FAILURE_OBSERVED: Final = "conversation.provider_failure_observed"
_RETRY_ASSESSED: Final = "conversation.provider_retry_assessed"
_VALIDATION_RETRY: Final = "conversation.gemini_audio_validation_retry"
# The answer came back and our storage failed: it is recovered, not asked for again.
_STORAGE_FAILED: Final = "conversation_provider_storage_failed"
# Our own ffmpeg steps in the Gemini audio provider (gemini_audio.speech_mp3 and cut).
# It transcodes the whole call and cuts every part of its first wave before its first
# request, and a later recovery wave turns its own cut failure into a fallback, so an
# attempt that ends on one of these codes sent nothing to Gemini. Only the broker's
# stable code reaches the job (inference_worker.provider_failure_code).
LOCAL_FAILURES_BEFORE_SEND: Final = frozenset(
    {
        "conversation_gemini_audio_transcode_failed",
        "conversation_gemini_audio_transcoder_unavailable",
    }
)


class RetryTooSoon(ConversationConflict):
    """The provider refused the last request and asked for a short wait first."""


def provider_result_was_rejected(job: Job) -> bool:
    """A returned Gemini transcription that exceeded the output token limit."""
    receipt = job.provider_receipt
    return (
        isinstance(receipt, dict)
        and receipt.get("schema") == "ac.sales-xray.provider-receipt/1"
        and receipt.get("validation_state") == "provider_returned"
        and receipt.get("provider") == "gemini"
        and job.dispatch_started_at is not None
        and job.provider_idempotency_key is not None
        and receipt.get("idempotency_key") == job.provider_idempotency_key
        and isinstance(job.failure_detail, dict)
        and job.failure_detail.get("stage") == "C2"
        and job.failure_detail.get("failure_code") == PROVIDER_RESULT_VALIDATION_FAILED
        and job.failure_detail.get("code") == gemini_audio.ANSWER_TOO_LONG
    )


def provider_answered(job: Job) -> bool:
    """The provider's answer to this request came back and was receipted, but no result was
    kept from it: our check refused it or our own step after it failed. The request is over."""
    receipt = job.provider_receipt
    return (
        isinstance(receipt, dict)
        and receipt.get("schema") == "ac.sales-xray.provider-receipt/1"
        and receipt.get("validation_state") == "provider_returned"
        and job.dispatch_started_at is not None
        and job.provider_idempotency_key is not None
        and receipt.get("idempotency_key") == job.provider_idempotency_key
        and isinstance(job.failure_detail, dict)
        and job.failure_detail.get("failure_code") != _STORAGE_FAILED
    )


def failed_before_provider_send(job: Job) -> bool:
    """A terminal C2 attempt that ended on our own audio transcode, before any request."""
    detail = job.failure_detail
    return (
        job.kind == _INFERENCE_JOB
        and job.status == "dead_letter"
        and job.provider_receipt is None
        and job.provider_receipt_digest is None
        and isinstance(detail, dict)
        and detail.get("stage") == "C2"
        and detail.get("failure_code") in LOCAL_FAILURES_BEFORE_SEND
    )


def _rejected_answer_archive(payload: Any) -> bool:
    """An archived in-job Gemini retry whose earlier answer we refused as too long."""
    if not isinstance(payload, dict):
        return False
    detail, receipt = payload.get("failure_detail"), payload.get("prior_receipt")
    return (
        isinstance(detail, dict)
        and detail.get("stage") == "C2"
        and detail.get("failure_code") == PROVIDER_RESULT_VALIDATION_FAILED
        and detail.get("code") == gemini_audio.ANSWER_TOO_LONG
        and isinstance(receipt, dict)
        and receipt.get("schema") == "ac.sales-xray.provider-receipt/1"
        and receipt.get("validation_state") == "provider_returned"
        and receipt.get("provider") == "gemini"
    )


async def _earlier_sends(database: AsyncSession, job: Job) -> list[Any] | None:
    """Archived earlier sends under this job, or None once a provider failure was seen."""
    observed = await database.scalar(
        select(AuditEvent.id)
        .where(
            AuditEvent.tenant_id == job.tenant_id,
            AuditEvent.action == _FAILURE_OBSERVED,
            AuditEvent.resource_type == "job",
            AuditEvent.resource_id == str(job.id),
        )
        .limit(1)
    )
    if observed is not None:
        return None
    events = await database.scalars(
        select(AuditEvent).where(
            AuditEvent.tenant_id == job.tenant_id,
            AuditEvent.action == _VALIDATION_RETRY,
            AuditEvent.resource_type == "job",
            AuditEvent.resource_id == str(job.id),
        )
    )
    return [event.payload for event in events.all()]


async def sent_nothing(database: AsyncSession, job: Job, *, stage: str, failure_code: str) -> bool:
    """A failing C2 job never sent a request: its one attempt ended on our transcode."""
    return (
        stage == "C2"
        and failure_code in LOCAL_FAILURES_BEFORE_SEND
        and job.provider_receipt is None
        and await _earlier_sends(database, job) == []
    )


async def c2_send_outcome(database: AsyncSession, job: Job) -> Literal["none", "rejected"] | None:
    """What a terminal C2 job's provider sends are proven to have been.

    ``"none"``: no request left for the provider. ``"rejected"``: every answer the
    provider returned was refused by our validator as too long. ``None`` for anything
    else (a validated answer, a transport or unknown outcome), which keeps counting.
    """
    if job.status != "dead_letter" or job.lease_token is not None or job.tenant_id is None:
        return None
    local = failed_before_provider_send(job)
    if not (local or provider_result_was_rejected(job)):
        return None
    earlier = await _earlier_sends(database, job)
    if earlier is None or not all(_rejected_answer_archive(payload) for payload in earlier):
        return None
    return "none" if local and not earlier else "rejected"


async def retried_attempts(
    database: AsyncSession, recording: ConversationRecording, checkpoint: dict[str, Any]
) -> frozenset[str]:
    """The attempts a person's "Try again" replaces, as reservation (run) ids.

    ``require_retry_predecessor`` has already proved each of them over, and that there are
    at most two. Their holds stay counted as spent in the budget; they only stop using up
    the one request a call's step is allowed, or "Try again" could never be sent.
    """
    lineage: set[str] = set()
    current = predecessor_id(checkpoint)
    while current is not None and str(current) not in lineage:
        task = await database.get(ConversationInferenceTask, current)
        if (
            task is None
            or task.intent is None
            or (task.tenant_id, task.recording_id) != (recording.tenant_id, recording.id)
            or len(lineage) >= MAX_SOURCE_STAGE_ATTEMPTS - 1
        ):
            raise ConversationConflict("The previous stage is not safely retryable.")
        lineage.add(str(current))
        current = predecessor_id(task.intent["checkpoint"])
    return frozenset(lineage)


async def excused_c2_attempts(
    database: AsyncSession,
    recording: ConversationRecording,
    reservations: Sequence[Reservation],
    *,
    retried: Set[str] = frozenset(),
) -> int:
    """How many of a recording's C2 reservations do not use its provider allowance.

    A released reservation never reached the provider (or was reconciled as no
    charge). A dispatched one is excused by its own terminal task and job: our
    transcode failed before any request, or Gemini's answer was refused as too long
    (owner, 17 Dec 2026); or because a person's "Try again" replaces it (``retried``). Any
    other uncertain provider outcome counts.
    """
    excused = 0
    for reservation in reservations:
        if reservation.state == "released" or reservation.reservation_id in retried:
            excused += 1
            continue
        try:
            run_id = UUID(reservation.reservation_id)
        except ValueError:
            continue
        task = await database.get(ConversationInferenceTask, run_id)
        if (
            task is None
            or task.stage != "C2"
            or (task.tenant_id, task.recording_id) != (recording.tenant_id, recording.id)
            or task.state not in {"failed", "uncertain"}
            or task.checkpoint_id is not None
            or str(task.quote_id) != reservation.quote.quote_id
        ):
            continue
        job = await database.get(Job, task.job_id)
        if (
            job is None
            or job.tenant_id != recording.tenant_id
            or job.kind != _INFERENCE_JOB
            or job.payload.get("run_id") != str(task.run_id)
            or reservation.attempt_id is None
            or job.provider_idempotency_key != reservation.attempt_id
        ):
            continue
        if await c2_send_outcome(database, job) is not None:
            excused += 1
    return excused


def counted_attempts(issued: int, excused: int, *, adding: bool) -> int:
    """Provider requests that use a recording's stage allowance.

    Excused attempts are free only while every attempt ever issued for the source,
    including the one being added, stays within MAX_SOURCE_STAGE_ATTEMPTS; past
    that ceiling each one counts again.
    """
    if excused and issued + int(adding) <= MAX_SOURCE_STAGE_ATTEMPTS:
        return issued - excused
    return issued


def stage_reservations(
    reservations: Sequence[Reservation], recording: ConversationRecording, approval_id: object
) -> list[Reservation]:
    """This recording's provider reservations under one hosted stage approval."""
    prefix = f"hosted-stage-v1:{approval_id}:"
    return [
        entry
        for entry in reservations
        if entry.permission.authorization_ref.startswith(prefix)
        and entry.quote.source.tenant_id == str(recording.tenant_id)
        and entry.quote.source.recording_id == str(recording.id)
    ]


async def retry_open(
    database: AsyncSession, recording: ConversationRecording, *, now: datetime
) -> bool:
    """Whether to offer "Try again" on the latest failed step.

    The same proof of the earlier attempt, reservations, excused attempts and ceiling as
    the retry itself (``require_retry_predecessor``, ``ConversationAuthority.validate_quote``).
    Anything else this read cannot establish answers True: the server's own check stays
    the gate.
    """
    task = await database.scalar(
        select(ConversationInferenceTask)
        .where(
            ConversationInferenceTask.recording_id == recording.id,
            ConversationInferenceTask.generation == recording.generation,
            ConversationInferenceTask.erased_at.is_(None),
            ConversationInferenceTask.state.in_(("failed", "uncertain")),
        )
        .order_by(ConversationInferenceTask.created_at.desc())
        .limit(1)
    )
    if task is None:
        return True
    try:
        await require_retry_predecessor(database, recording, task.run_id, now=now)
    except RetryTooSoon:
        pass  # a matter of seconds: the button is there, and a tap says to wait
    except ConversationConflict:
        return False
    if task.stage != "C2" or task.quote_id is None:
        return True
    assert task.intent is not None  # require_retry_predecessor
    quoted = await database.get(ConversationQuote, task.quote_id)
    link = await database.get(ConversationPlanStageAuthorization, task.quote_id)
    plan = None if link is None else await database.get(ConversationProcessingPlan, link.plan_id)
    budget = (
        None
        if quoted is None
        else await database.get(ConversationBudgetAccount, quoted.budget_scope_id)
    )
    if quoted is None or plan is None or budget is None:
        return True
    from ac_platform.conversation_intelligence.processing_plan import manifest_for

    try:
        reference = ExecutionPermission.from_dict(quoted.execution_permission).authorization_ref
        prefix, _, remainder = reference.partition(":")
        approval_id = remainder.partition(":")[0]
        approvals = [
            stage
            for stage in manifest_for(plan).stages
            if prefix == "hosted-stage-v1" and stage.stage == "C2" and str(stage.id) == approval_id
        ]
        reservations = BudgetAccount.from_dict(budget.snapshot).reservations
    except (ConversationDenied, TypeError, ValueError, KeyError):
        return True
    if len(approvals) != 1:
        return True
    used = stage_reservations(reservations, recording, approvals[0].id)
    earlier = await retried_attempts(database, recording, task.intent["checkpoint"])
    excused = await excused_c2_attempts(
        database, recording, used, retried=earlier | {str(task.run_id)}
    )
    return counted_attempts(len(used), excused, adding=True) < approvals[0].max_requests


def predecessor_id(checkpoint: dict[str, Any]) -> UUID | None:
    replicate = checkpoint.get("replicate", "")
    if not replicate:
        return None
    if not isinstance(replicate, str) or not replicate.startswith("retry:"):
        raise ConversationConflict("This checkpoint is not an authorized analysis retry.")
    try:
        return UUID(replicate.removeprefix("retry:"))
    except ValueError:
        raise ConversationConflict("The retry predecessor is invalid.") from None


def base_cache_key(checkpoint: dict[str, Any]) -> str:
    """Select the matching failed chunk without its old attempt replicate."""
    try:
        return content_hash(
            {
                "schema": "ac.sales_xray.checkpoint/1",
                "binding": checkpoint["binding"],
                "stage": checkpoint["stage"],
                "revision": checkpoint["revision"],
                "config": checkpoint["config"],
                "parents": checkpoint["parents"],
                "replicate": "",
            }
        )
    except KeyError:
        raise ConversationConflict("The immutable stage input is unavailable.") from None


async def finished_retry(
    database: AsyncSession, task: ConversationInferenceTask | None
) -> ConversationInferenceTask | None:
    """The completed later request for a stopped one's input, when "Try again" already did
    this step: a later plan goes on from it instead of stopping at the first attempt."""
    if task is None or task.state not in {"failed", "uncertain", "cancelled"} or not task.intent:
        return task
    base = base_cache_key(task.intent["checkpoint"])
    later = await database.scalars(
        select(ConversationInferenceTask)
        .where(
            ConversationInferenceTask.recording_id == task.recording_id,
            ConversationInferenceTask.generation == task.generation,
            ConversationInferenceTask.stage == task.stage,
            ConversationInferenceTask.state == "completed",
            ConversationInferenceTask.checkpoint_id.is_not(None),
            ConversationInferenceTask.erased_at.is_(None),
        )
        .order_by(ConversationInferenceTask.created_at.desc())
    )
    return next(
        (row for row in later if row.intent and base_cache_key(row.intent["checkpoint"]) == base),
        task,
    )


async def _require_refusal_wait_over(
    database: AsyncSession,
    recording: ConversationRecording,
    task: ConversationInferenceTask,
    job: Job,
    *,
    now: datetime,
) -> None:
    """Keep the wait a refusal asked for, and refuse evidence that is not this request's."""
    assert job.dispatch_started_at is not None

    async def saved(action: str) -> AuditEvent | None:
        event: AuditEvent | None = await database.scalar(
            select(AuditEvent).where(
                AuditEvent.tenant_id == recording.tenant_id,
                AuditEvent.action == action,
                AuditEvent.resource_type == "job",
                AuditEvent.resource_id == str(job.id),
            )
        )
        return event

    observed = await saved(_FAILURE_OBSERVED)
    if observed is None:
        return
    evidence = observed.payload
    if (
        evidence.get("schema") != "ac.sales_xray.provider_failure_evidence/1"
        or evidence.get("job_id") != str(job.id)
        or evidence.get("attempt_count") != job.attempt_count
        or evidence.get("recovery_generation") != job.recovery_generation
        or evidence.get("dispatch_started_at") != job.dispatch_started_at.isoformat()
    ):
        raise ConversationConflict("The original provider failure evidence was fenced.")
    try:
        observation = ProviderFailureObservation.from_dict(evidence.get("failure_observation"))
    except ValueError:
        raise ConversationConflict("The original provider failure evidence is invalid.") from None
    if (
        observation.reservation_id != str(task.run_id)
        or observation.attempt_id != job.provider_idempotency_key
    ):
        raise ConversationConflict("The original provider dispatch binding changed.")
    assessed = await saved(_RETRY_ASSESSED)
    if assessed is None:
        return
    payload = assessed.payload
    assessment = payload.get("assessment")
    if (
        payload.get("schema") != "ac.sales_xray.provider_retry_assessment/1"
        or payload.get("job_id") != str(job.id)
        or payload.get("failure_event_id") != str(observed.id)
        or payload.get("failure_event_hash") != observed.event_hash
        or payload.get("claim_count") != job.attempt_count
        or payload.get("claim_limit") != job.max_attempts
        or payload.get("recovery_generation") != job.recovery_generation
        or not isinstance(assessment, dict)
        or assessment.get("dispatch_authorized") is not False
    ):
        raise ConversationConflict("The provider outcome needs checking before retry.")
    if assessment.get("not_before") is None:
        return
    try:
        not_before = datetime.fromisoformat(assessment["not_before"])
        if not_before.tzinfo is None or utc(now) < utc(not_before):
            raise ValueError
    except (TypeError, ValueError):
        raise RetryTooSoon("This analysis is waiting before it can retry.") from None


async def require_retry_predecessor(
    database: AsyncSession,
    recording: ConversationRecording,
    run_id: UUID,
    *,
    now: datetime,
) -> ConversationInferenceTask:
    """Prove terminal ownership, that each earlier request is over, and a finite lineage."""
    first: ConversationInferenceTask | None = None
    seen: set[UUID] = set()
    current: UUID | None = run_id
    while current is not None:
        if current in seen or len(seen) >= MAX_SOURCE_STAGE_ATTEMPTS - 1:
            raise ConversationConflict("This call has reached its analysis retry limit.")
        seen.add(current)
        task = await database.get(ConversationInferenceTask, current)
        if (
            task is None
            or task.erased_at is not None
            or task.intent is None
            or content_hash(task.intent) != task.intent_sha256
            or (task.tenant_id, task.person_id, task.recording_id, task.generation)
            != (recording.tenant_id, recording.person_id, recording.id, recording.generation)
            or task.state not in {"failed", "uncertain"}
            or task.checkpoint_id is not None
        ):
            raise ConversationConflict("The previous stage is not safely retryable.")
        job = await database.get(Job, task.job_id)
        if (
            job is None
            or job.tenant_id != recording.tenant_id
            or job.status != "dead_letter"
            or job.lease_token is not None
            or job.leased_until is not None
            or not job.external_side_effect
            or job.kind != "conversation.infer_provider.v1"
            or job.payload.get("run_id") != str(task.run_id)
        ):
            raise ConversationConflict("The previous analysis still needs reconciliation.")
        answered = provider_answered(job)
        if job.provider_receipt is not None and not answered:
            raise ConversationConflict("The previous analysis still needs reconciliation.")
        if job.dispatch_started_at is not None and not answered:
            # The worker gave this request up without an answer: the connection was lost,
            # the provider refused it, or our own step before it failed. No answer can
            # still arrive for it, so a person may ask again; that is a new request with
            # its own approval and hold, and this one stays counted as spent. Only a plain
            # refusal says when to come back.
            await _require_refusal_wait_over(database, recording, task, job, now=now)
        checkpoint = task.intent.get("checkpoint")
        if not isinstance(checkpoint, dict):
            raise ConversationConflict("The immutable stage input is unavailable.")
        if first is not None and (
            task.stage != first.stage
            or first.intent is None
            or base_cache_key(checkpoint) != base_cache_key(first.intent["checkpoint"])
        ):
            raise ConversationConflict("The retry lineage changed its original stage input.")
        first = task if first is None else first
        current = predecessor_id(checkpoint)
    assert first is not None
    return first


async def successor_plan[ServicePlanT: ServicePlan](
    database: AsyncSession,
    recording: ConversationRecording,
    plan: ServicePlanT,
    run_id: UUID,
    *,
    now: datetime,
) -> ServicePlanT:
    """Reuse exact source/input/route, with a distinct immutable checkpoint key."""
    task = await require_retry_predecessor(database, recording, run_id, now=now)
    assert task.intent is not None
    checkpoint = task.intent["checkpoint"]
    expected = replace(plan.checkpoint, replicate=checkpoint.get("replicate", "")).as_dict()
    # Input identity excludes the future provider output; all other checkpoint
    # metadata must match. No new route, prompt, source or profile is inferred.
    if task.stage != plan.checkpoint.stage or content_hash(checkpoint) != content_hash(expected):
        raise ConversationConflict("The retry input differs from its original stage.")
    result = replace(plan, checkpoint=replace(plan.checkpoint, replicate=f"retry:{run_id}"))
    return result
