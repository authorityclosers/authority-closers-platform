"""Durable provider-stage worker with a separate broker and recovery fencing.

No provider credentials are read here. The injected broker owns its process and
must terminate and join it before returning from a cancelled/expired execution.
No HTTP 200 is treated as a settled invoice or as human quality approval.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable, Mapping
from contextlib import nullcontext
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, cast
from uuid import UUID, uuid4

from sqlalchemy import func, null, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.audit.models import AuditEvent
from ac_platform.audit.service import AuditRepository
from ac_platform.conversation_intelligence import gemini_audio, gemini_tiers
from ac_platform.conversation_intelligence.admin_pricing import estimate_provider_usage
from ac_platform.conversation_intelligence.application import (
    ConversationApplication,
    ConversationConflict,
    ConversationDenied,
)
from ac_platform.conversation_intelligence.broker_router import InferenceBroker, audio_options
from ac_platform.conversation_intelligence.call_map import CALL_MAP_FAILURE_CODES
from ac_platform.conversation_intelligence.checkpoints import content_hash
from ac_platform.conversation_intelligence.entitlements import (
    BudgetAccount,
    LedgerTransition,
    MinuteAccount,
    Reservation,
    mark_dispatched,
    mark_uncertain,
    release,
)
from ac_platform.conversation_intelligence.execution_control import (
    ConversationExecutionPaused,
    already_started_effect,
    execution_state,
    lock_execution_control,
    require_execution_enabled,
)
from ac_platform.conversation_intelligence.failure_detail import (
    PROVIDER_RESULT_VALIDATION_FAILED,
    build_failure_detail,
)
from ac_platform.conversation_intelligence.inference import (
    INFERENCE_JOB,
    ConversationInference,
    ServicePlan,
)
from ac_platform.conversation_intelligence.inference_broker import InferenceBrokerError
from ac_platform.conversation_intelligence.inference_tasks import (
    InferenceTaskError,
    input_metadata_for_saved_intent,
    validate_coaching_result,
    validate_fact_result,
    validate_scribe_result,
)
from ac_platform.conversation_intelligence.models import (
    ConversationBudgetAccount,
    ConversationCheckpoint,
    ConversationInferenceTask,
    ConversationMinuteAccount,
    ConversationQuote,
    ConversationRecording,
    ConversationRun,
)
from ac_platform.conversation_intelligence.processing_actor import ProcessingActor, actor_from_row
from ac_platform.conversation_intelligence.provider_call import provider_call
from ac_platform.conversation_intelligence.provider_failure_observation import (
    ProviderFailureObservation,
)
from ac_platform.conversation_intelligence.provider_hold_settlement import settle_on_receipt
from ac_platform.conversation_intelligence.provider_lanes import (
    lock_provider_lanes,
    provider_tenant_has_capacity,
    provider_turns,
    release_paused_provider_lease,
    retire_idle_provider_leases,
)
from ac_platform.conversation_intelligence.provider_retry import assess_provider_retry
from ac_platform.conversation_intelligence.providers import MAX_AUDIO_BYTES, ProviderResult
from ac_platform.conversation_intelligence.reporting_pipeline import StagePlan
from ac_platform.conversation_intelligence.reports import PROSPECT_DIMENSION_IDS
from ac_platform.conversation_intelligence.safe_stage_retry import (
    predecessor_id,
    provider_result_was_rejected,
    sent_nothing,
)
from ac_platform.conversation_intelligence.source_objects import resolve_source_key
from ac_platform.conversation_intelligence.storage import (
    CHUNK_BYTES,
    ObjectKey,
    ObjectKind,
    PrivateLocalRecordingStorage,
    StorageError,
    StorageKey,
    provider_retry_blob_id,
)
from ac_platform.conversation_intelligence.waiting_person import person_waits
from ac_platform.conversation_intelligence.worker import Work, _drain, _FencedExecutor
from ac_platform.conversation_intelligence.worker_account_gate import (
    AccountProfileRequired,
    hold_current_job_for_account_profile,
    lock_recording_owner,
    require_person_profile,
    require_recording_owner_profile,
)
from ac_platform.outbox.errors import LeaseLostError
from ac_platform.outbox.models import Job
from ac_platform.outbox.repository import JobRepository, RecoveryStateRepository
from ac_platform.outbox.tenant_turns import TenantTurns

if TYPE_CHECKING:
    from ac_platform.conversation_intelligence.authority import ConversationAuthority

_LOGGER = logging.getLogger(__name__)

_LEASE = timedelta(minutes=15)
# The broker's own limit (a Flex call with its standard fallback) plus a margin.
_EFFECT_SECONDS = 860
_VALIDATION_LABELS = {
    "C2": "transcript_schema_and_source_binding",
    "C4": "facts_schema_and_source_binding",
    "C5": "coaching_schema_and_source_binding",
}

_RECEIPT_USAGE_KEYS = frozenset(
    {
        "promptTokenCount",
        "candidatesTokenCount",
        "thoughtsTokenCount",
        "cachedContentTokenCount",
        "totalTokenCount",
        "prompt_tokens",
        "completion_tokens",
        "total_tokens",
        "input_tokens",
        "output_tokens",
        "cached_tokens",
        "cache_write_tokens",
        "reasoning_tokens",
        # Gemini Flex routes (gemini_tiers): Flex asked, and it fell back to standard.
        "serviceTierFlex",
        "flexFellBack",
        gemini_audio.REQUEST_AUDIO_MS,
        gemini_audio.STANDARD_AUDIO_MS,
        gemini_audio.UNANSWERED_AUDIO_MS,
    }
)


def _safe_receipt_identifier(value: Any) -> str | None:
    """Keep provider/model metadata bounded and content-free in a receipt."""

    if not isinstance(value, str) or not 1 <= len(value) <= 128:
        return None
    if not value[0].isalpha() or any(
        character not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.:/-"
        for character in value
    ):
        return None
    return value


def _safe_receipt_request_id(value: Any) -> str | None:
    if not isinstance(value, str) or not 1 <= len(value) <= 128:
        return None
    if not all(character.isalnum() or character in "_-:" for character in value):
        return None
    return value


def _safe_receipt_digest(value: Any) -> str | None:
    if not isinstance(value, str) or len(value) != 64:
        return None
    if not all(character in "0123456789abcdef" for character in value):
        return None
    return value


def _safe_receipt_usage(value: Any) -> dict[str, int]:
    if not isinstance(value, Mapping):
        return {}
    return {
        key: amount
        for key, amount in value.items()
        if isinstance(key, str)
        and key in _RECEIPT_USAGE_KEYS
        and type(amount) is int
        and 0 <= amount <= 1_000_000_000
    }


def _gemini_attempt_usage(value: Any, *, duration_ms: int, model: str) -> dict[str, int]:
    usage = _safe_receipt_usage(value)
    # Single requests and receipts written before wave accounting use source duration.
    if gemini_audio.REQUEST_AUDIO_MS not in usage:
        usage[gemini_audio.REQUEST_AUDIO_MS] = duration_ms
        standard = not gemini_tiers.is_flex(model) or usage.get(gemini_tiers.FALLBACK_USAGE)
        usage[gemini_audio.STANDARD_AUDIO_MS] = duration_ms if standard else 0
    return usage


def _add_usage(previous: dict[str, int], current: dict[str, int]) -> dict[str, int]:
    combined = dict(previous)
    for key, value in current.items():
        combined[key] = combined.get(key, 0) + value
    return combined


def _is_provisional_receipt(value: Any) -> bool:
    return isinstance(value, Mapping) and value.get("validation_state") == "provider_returned"


def _gemini_audio_retry_pending(job: Job, detail: dict[str, Any] | None) -> bool:
    receipt = job.provider_receipt
    return (
        isinstance(receipt, dict)
        and _is_provisional_receipt(receipt)
        and job.dispatch_started_at is not None
        and job.provider_idempotency_key == job.dedupe_key == receipt.get("idempotency_key")
        and job.delivery_ambiguous_at is None
        and receipt.get("provider") == "gemini"
        and receipt.get("model") in gemini_audio.MODELS
        and detail is not None
        and detail.get("stage") == "C2"
        and detail.get("failure_code") == PROVIDER_RESULT_VALIDATION_FAILED
        and detail.get("code") == gemini_audio.ANSWER_TOO_LONG
    )


def _response_model_receipt(result: ProviderResult) -> dict[str, Any]:
    if result.provider != "openai":
        return {}
    from ac_platform.conversation_intelligence.openai_tasks import api_model

    reported = _safe_receipt_identifier(result.data.get("model"))
    return {
        "reported_model": reported,
        # A Flex route (gpt-6-luna:flex) is answered by its model (gpt-6-luna).
        "model_verified": reported is not None and reported == api_model(result.model),
    }


def _provider_returned_receipt(
    result: ProviderResult,
    *,
    idempotency_key: str,
    raw_blob_id: UUID,
    stage: str,
) -> dict[str, Any]:
    """Build bounded evidence before strict response validation can fail."""

    return {
        "schema": "ac.sales-xray.provider-receipt/1",
        "idempotency_key": idempotency_key,
        "provider": _safe_receipt_identifier(result.provider),
        "model": _safe_receipt_identifier(result.model),
        **_response_model_receipt(result),
        "input_sha256": _safe_receipt_digest(result.input_sha256),
        "response_sha256": _safe_receipt_digest(result.response_sha256),
        "provider_request_id": _safe_receipt_request_id(result.request_id),
        "checkpoint_id": None,
        "checkpoint_manifest_sha256": None,
        "raw_blob_id": str(raw_blob_id),
        "usage": _safe_receipt_usage(result.usage),
        "cost_state": "reconciliation_required",
        "actual_cost_paise": None,
        "validation": _VALIDATION_LABELS[stage],
        "validation_state": "provider_returned",
        "human_approved": False,
    }


# Persist operationally useful categories, never arbitrary exception messages:
# provider errors can contain a response body, transcript or credential URL.
_VALIDATION_FAILURES = frozenset(
    {
        *CALL_MAP_FAILURE_CODES,
        "report_evidence_invalid",
        "report_evidence_quote_mismatch",
        "report_evidence_segment_invalid",
        "fact_evidence_outside_chunk",
        "report_json_invalid",
        "report_findings_invalid",
        "report_dimension_status_invalid",
        "report_dimension_evidence_required",
        "report_dimension_prospect_evidence_required",
        "report_overview_missing",
        "report_overview_invalid",
        "report_overview_schema_invalid",
        "report_overview_reference_invalid",
        "report_payload_invalid",
        "report_payload_missing_field",
        "fact_packet_invalid",
        "provider_result_route_mismatch",
        "provider_result_input_digest_mismatch",
        "provider_raw_json_digest_mismatch",
        "provider_parsed_data_mismatch",
        "gemini_response_blocked",
        "gemini_response_incomplete",
        "gemini_response_json_invalid",
        "openai_response_incomplete",
        "openai_response_model_mismatch",
        "openai_response_incomplete_or_stored",
        "openai_response_invalid",
        "openai_response_json_invalid",
        "openai_response_refused",
        "openai_response_tool_or_message_invalid",
        "openai_response_empty_or_oversized",
    }
)


def provider_failure_code(error: BaseException) -> str:
    """Map failures to content-free codes without changing recovery policy."""
    if isinstance(error, InferenceBrokerError):
        # Broker and provider transport failures are already validated against
        # the broker's stable, content-free error-code allowlist. Preserve that
        # code so operators can distinguish credential, transport and provider
        # failures without retaining response bodies or secrets.
        return f"conversation_{error.code}"
    if isinstance(error, InferenceTaskError):
        if len(error.args) == 1 and type(error.args[0]) is str:
            code = error.args[0]
            if code in _VALIDATION_FAILURES:
                return f"conversation_{code}"
        return PROVIDER_RESULT_VALIDATION_FAILED
    if isinstance(error, TimeoutError):
        return "conversation_provider_execution_timeout"
    if isinstance(error, StorageError):
        return "conversation_provider_storage_failed"
    return "conversation_provider_execution_unresolved"


def _note_failure(
    work: Work,
    run_id: UUID | None,
    stage: str | None,
    failure_code: str,
    error: BaseException | None,
) -> None:
    """One line per failed try: ids, stage, code and the error's class, never its text."""
    _LOGGER.warning(
        "conversation_job_failed kind=%s job_id=%s run_id=%s stage=%s code=%s error=%s ms=%d",
        work.kind,
        work.job_id,
        run_id,
        stage,
        failure_code,
        type(error).__name__,
        work.milliseconds,
    )


@dataclass
class Scope:
    task: ConversationInferenceTask
    recording: ConversationRecording
    run: ConversationRun
    quoted: ConversationQuote
    plan: ServicePlan
    source_key: StorageKey | None = None


def save_accounts(
    minutes: ConversationMinuteAccount,
    budget: ConversationBudgetAccount,
    transition: LedgerTransition,
) -> None:
    if transition.changed:
        minutes.snapshot, budget.snapshot = (
            transition.minutes.as_dict(),
            transition.budget.as_dict(),
        )
        minutes.revision += 1
        budget.revision += 1


class ConversationInferenceWorker:
    def __init__(
        self,
        sessions: async_sessionmaker[AsyncSession],
        storage: PrivateLocalRecordingStorage,
        broker: InferenceBroker,
        *,
        authority: ConversationAuthority | None = None,
        org_lane_cap: int | None = None,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self.sessions, self.storage, self.broker, self.clock = sessions, storage, broker, clock
        self.authority = authority
        self.org_lane_cap = org_lane_cap
        self.tenant_turns = TenantTurns()

    async def _require_customer_profile(
        self, db: AsyncSession, scope: Scope, *, lock: bool = True
    ) -> None:
        actor = actor_from_row(scope.task)
        if isinstance(actor, ProcessingActor):
            await require_recording_owner_profile(
                db,
                scope.recording,
                now=self.clock(),
                lock=lock,
            )
        else:
            await require_person_profile(db, person_id=actor.person_id, lock=lock)

    async def claim(self) -> Work | None:
        async with self.sessions() as db, db.begin():
            lanes = await lock_provider_lanes(db) if self.org_lane_cap is not None else None
            if (
                self.authority is not None
                and (
                    await execution_state(
                        db,
                        environment=self.authority.environment,
                        operations_tenant_id=self.authority.operations_tenant_id,
                    )
                )["paused"]
            ):
                return None
            recovery = await RecoveryStateRepository(db).require_ready(lock=True, shared_lock=True)
            turns = self.tenant_turns
            admission = None
            expiry_scope = None
            if lanes is not None and self.org_lane_cap is not None:
                turns = provider_turns(lanes)
                expiry_scope = await retire_idle_provider_leases(db, generation=recovery.generation)
                admission = provider_tenant_has_capacity(
                    self.org_lane_cap, generation=recovery.generation
                )
            jobs = await JobRepository(db).claim(
                kinds=(INFERENCE_JOB,),
                lease_for=_LEASE,
                turns=turns,
                admission=admission,
                expiry_scope=expiry_scope,
            )
            await self._recover_terminal_job(db, recovery.generation)
            if not jobs:
                return None
            job = jobs[0]
            if job.lease_token is None:
                raise ConversationConflict("The provider job has no lease.")
            if lanes is not None:
                lanes.recent_tenants = [str(tenant) for tenant in turns.ranks()]
            return Work(job.id, job.lease_token, recovery.generation, job.kind)

    async def _recover_terminal_job(self, db: AsyncSession, generation: int) -> None:
        """Reconcile one quarantined job without replaying its external effect.

        Claim already applies database-clock lease/claim-budget expiry. Lock the
        exact job, task and run together; skip competing workers and preserve
        completed/cancelled/erased results and older recovery generations.
        Customer settlement and provider-cost reconciliation remain separate.
        """
        candidate = (
            await db.execute(
                select(Job, ConversationInferenceTask, ConversationRun)
                .join(
                    ConversationInferenceTask,
                    (ConversationInferenceTask.job_id == Job.id)
                    & (ConversationInferenceTask.tenant_id == Job.tenant_id),
                )
                .join(
                    ConversationRun,
                    (ConversationRun.id == ConversationInferenceTask.run_id)
                    & (ConversationRun.job_id == Job.id)
                    & (ConversationRun.tenant_id == ConversationInferenceTask.tenant_id)
                    & (ConversationRun.person_id == ConversationInferenceTask.person_id)
                    & (ConversationRun.recording_id == ConversationInferenceTask.recording_id)
                    & (ConversationRun.generation == ConversationInferenceTask.generation),
                )
                .where(
                    Job.kind == INFERENCE_JOB,
                    Job.external_side_effect.is_(True),
                    Job.status == "dead_letter",
                    Job.recovery_generation == generation,
                    ConversationInferenceTask.state.in_(("queued", "running")),
                    ConversationInferenceTask.erased_at.is_(None),
                    ConversationInferenceTask.checkpoint_id.is_(None),
                    ConversationRun.state.in_(("queued", "running")),
                    or_(
                        Job.provider_receipt.is_(None),
                        Job.provider_receipt["validation_state"].as_string() == "provider_returned",
                    ),
                )
                .order_by(Job.updated_at, Job.id)
                .limit(1)
                .with_for_update(
                    of=(Job, ConversationInferenceTask, ConversationRun), skip_locked=True
                )
                .execution_options(populate_existing=True)
            )
        ).first()
        if candidate is None:
            return
        job, task, run = candidate
        now = self.clock()
        rejected = _gemini_audio_retry_pending(job, job.failure_detail)
        if rejected:
            await self._finish_failed_task(db, job, task, rejected_audio=True, now=now)
        else:
            task.state = "uncertain" if job.dispatch_started_at is not None else "failed"
            run.state = "failed"
            run.completed_at = now
        await AuditRepository(db).append(
            tenant_id=job.tenant_id,
            actor_person_id=None,
            actor_type="system",
            action="conversation.provider_job_recovery_required",
            resource_type="job",
            resource_id=job.id,
            payload={
                "schema": "ac.sales_xray.provider_job_recovery/1",
                "run_id": str(run.id),
                "stage": task.stage,
                "claim_count": job.attempt_count,
                "claim_limit": job.max_attempts,
                "recovery_generation": generation,
                "dispatch_started": job.dispatch_started_at is not None,
                "task_state": task.state,
                "run_state": run.state,
            },
            reason=(
                "Terminal Gemini audio retry recovered from its rejected response."
                if rejected
                else "Terminal worker job reconciled; no provider replay or minute settlement."
            ),
            now=now,
        )

    async def _locked_job(self, db: AsyncSession, work: Work) -> Job:
        await RecoveryStateRepository(db).require_ready(
            expected_generation=work.recovery_generation,
            lock=True,
            shared_lock=True,
        )
        job = await db.scalar(
            select(Job)
            .where(Job.id == work.job_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if (
            job is None
            or job.kind != INFERENCE_JOB
            or not job.external_side_effect
            or job.lease_token != work.lease_token
            or job.status != "leased"
            or job.recovery_generation != work.recovery_generation
        ):
            raise ConversationConflict("The provider job was fenced.")
        # Check the clock after taking the row lock. A competing claim may
        # already have used this slot if the previously visible lease expired.
        if self.org_lane_cap is not None and not await db.scalar(
            select(Job.leased_until > func.clock_timestamp()).where(Job.id == job.id)
        ):
            raise LeaseLostError("worker lease has expired")
        await JobRepository(db).renew(job, work.lease_token, lease_for=_LEASE)
        return job

    async def _scope(
        self,
        db: AsyncSession,
        job: Job,
        *,
        allow_started_effect: bool = False,
        during_effect: bool = False,
    ) -> Scope:
        if (
            set(job.payload) != {"schema", "run_id"}
            or type(job.payload["schema"]) is not int
            or job.payload["schema"] != 1
        ):
            raise ConversationDenied("The provider job intent is invalid.")
        identifier = UUID(job.payload["run_id"])
        task = await db.scalar(
            select(ConversationInferenceTask)
            .where(
                ConversationInferenceTask.run_id == identifier,
                ConversationInferenceTask.job_id == job.id,
                ConversationInferenceTask.tenant_id == job.tenant_id,
            )
            .execution_options(populate_existing=True)
        )
        if task is None or task.erased_at is not None or task.state not in {"queued", "running"}:
            raise ConversationDenied("The provider task is no longer active.")
        application = ConversationApplication(db, clock=self.clock)
        actor = actor_from_row(task)
        # During the provider call (during_effect): no lock on the caller's person or session,
        # and the recording FOR SHARE, so that person's requests and the call's own page go on.
        now = await application.admit(actor, identity_locks=not during_effect)
        await application.get(
            actor,
            task.recording_id,
            identity_locks=not during_effect,
            shared_recording=during_effect,
        )
        recording = await application._recording(actor, task.recording_id, shared=during_effect)
        # Match command lock order: owner/session -> recording -> task.
        # Locking the task before its owner could deadlock a duplicate upload click.
        task = await db.scalar(
            select(ConversationInferenceTask)
            .where(ConversationInferenceTask.run_id == identifier)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if task is None or task.erased_at is not None or task.state not in {"queued", "running"}:
            raise ConversationDenied("The provider task is no longer active.")
        run = await db.scalar(
            select(ConversationRun)
            .where(
                ConversationRun.id == task.run_id,
                ConversationRun.job_id == job.id,
                ConversationRun.tenant_id == task.tenant_id,
                ConversationRun.person_id == task.person_id,
                ConversationRun.recording_id == recording.id,
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if (
            recording.state != "ready"
            or recording.generation != task.generation
            or task.stage not in {"C2", "C4", "C5"}
            or run is None
            or run.state not in {"queued", "running"}
            or run.generation != task.generation
        ):
            raise ConversationConflict("The recording or provider run changed.")
        request_intent = task.intent.get("request") if isinstance(task.intent, dict) else None
        if isinstance(request_intent, dict):
            from ac_platform.conversation_intelligence.coaching_validation_gate import (
                coaching_revision_runtime_block,
            )

            revision = request_intent.get("coaching_prompt_revision")
            if isinstance(revision, str) and (block := coaching_revision_runtime_block(revision)):
                raise ConversationDenied(block)
        service = ConversationInference(application, authority=self.authority)
        plan = await service.plan_task(recording, task)
        from ac_platform.conversation_intelligence.coaching_validation_gate import (
            coaching_revision_runtime_block,
        )

        if isinstance(plan, StagePlan) and (
            block := coaching_revision_runtime_block(plan.request.coaching_prompt_revision)
        ):
            raise ConversationDenied(block)
        rebuilt_intent = plan.intent()
        saved_input = task.intent.get("input") if isinstance(task.intent, dict) else None
        if isinstance(saved_input, Mapping) and "input" in rebuilt_intent:
            rebuilt_intent["input"] = input_metadata_for_saved_intent(plan.prepared, saved_input)
        if (
            task.intent is None
            or content_hash(task.intent) != task.intent_sha256
            or task.intent_sha256 != content_hash(rebuilt_intent)
            or task.cache_key != plan.checkpoint.cache_key
            or task.input_sha256 != plan.prepared.input_sha256
            or run.recipe_revision != plan.recipe_revision
            or task.stage != plan.checkpoint.stage
        ):
            raise ConversationConflict("The immutable provider input changed.")
        dispatch_started_at: datetime | None = None
        if allow_started_effect:
            candidate = job.dispatch_started_at
            if (
                candidate is None
                or job.provider_idempotency_key != job.dedupe_key
                or candidate > now
                or now - candidate > timedelta(seconds=_EFFECT_SECONDS)
            ):
                raise ConversationConflict("The provider dispatch proof is no longer current.")
            dispatch_started_at = candidate
        quoted, _, _ = await service._quote(
            actor,
            recording,
            task.quote_id,
            plan,
            now,
            require_acceptance=True,
            dispatch_started_at=dispatch_started_at,
        )
        return Scope(task, recording, run, quoted, plan)

    def _payload(self, scope: Scope) -> bytes:
        """Load C2 media or use the already prepared immutable text request.

        C4 and C5 must never reread source audio or retranscribe it.  Their
        prepared request bytes are reconstructed from the source-bound plan and
        persisted task intent instead.
        """

        if scope.task.stage == "C2":
            if scope.source_key is None:
                raise StorageError("storage_object_missing")
            return self._audio(scope.recording, scope.source_key)
        if scope.task.stage in {"C4", "C5"}:
            payload = scope.plan.prepared.payload
            if type(payload) is not bytes or not payload:
                raise StorageError("provider_text_payload_invalid")
            return payload
        raise ConversationConflict("The provider task stage is invalid.")

    @staticmethod
    def _validate(
        scope: Scope,
        result: ProviderResult,
    ) -> Any:
        """Validate a provider response against this exact stage plan."""

        if scope.task.stage == "C2":
            return validate_scribe_result(
                result,
                scope.plan.prepared,
                duration_ms=scope.plan.duration_ms,
            )
        stage_plan = cast(StagePlan, scope.plan)
        if scope.task.stage == "C4":
            return validate_fact_result(
                result,
                stage_plan.prepared,
                stage_plan.transcript,
            )
        if scope.task.stage == "C5":
            return validate_coaching_result(
                result,
                stage_plan.prepared,
                stage_plan.transcript,
                profile=stage_plan.profile,
                coaching_prompt_revision=stage_plan.request.coaching_prompt_revision,
                speaker_roles=stage_plan.request.speaker_roles,
            )
        raise ConversationConflict("The provider task stage is invalid.")

    def _audio(self, recording: ConversationRecording, source_key: StorageKey) -> bytes:
        if recording.source_bytes > MAX_AUDIO_BYTES:
            raise StorageError("provider_audio_too_large")
        audio = b"".join(
            self.storage.iter_bytes(
                source_key,
                expected_sha256=recording.source_sha256,
            )
        )
        if len(audio) != recording.source_bytes:
            raise StorageError("provider_audio_size_mismatch")
        return audio

    def _save_raw(
        self, scope: Scope, result: ProviderResult, *, blob_id: UUID | None = None
    ) -> None:
        self.storage.put(
            ObjectKey(
                scope.task.tenant_id,
                scope.recording.id,
                blob_id or scope.task.run_id,
                ObjectKind.PROVIDER_RESPONSE,
            ),
            (
                result.raw_json[offset : offset + CHUNK_BYTES]
                for offset in range(0, len(result.raw_json), CHUNK_BYTES)
            ),
            expected_sha256=result.response_sha256,
            expected_bytes=len(result.raw_json),
        )

    async def _record_provider_returned_receipt(
        self,
        work: Work,
        *,
        result: ProviderResult,
        idempotency_key: str,
        raw_blob_id: UUID,
        stage: str,
        retry_usage: dict[str, Any],
        token_limit_error: InferenceTaskError | None,
    ) -> None:
        """Commit provider metadata before response validation can roll back."""

        receipt = _provider_returned_receipt(
            result,
            idempotency_key=idempotency_key,
            raw_blob_id=raw_blob_id,
            stage=stage,
        )
        receipt.update(retry_usage)
        async with self.sessions() as db, db.begin():
            job = await JobRepository(db).lock_for_dispatch(
                work.job_id,
                work.lease_token,
                recovery_generation=work.recovery_generation,
                provider_idempotency_key=idempotency_key,
            )
            await JobRepository(db).record_receipt(job, work.lease_token, receipt)
            if token_limit_error is not None:
                job.failure_detail = build_failure_detail(
                    token_limit_error,
                    stage=stage,
                    failure_code=PROVIDER_RESULT_VALIDATION_FAILED,
                )

    async def _record_provider_failure_observation(
        self,
        work: Work,
        *,
        error: InferenceBrokerError,
        reservation: Reservation,
    ) -> None:
        """Retain original transport evidence before failure cleanup can roll back.

        This is an append-only observation, not a success or no-charge receipt.
        It neither clears the dispatch fence nor authorizes another send.
        """

        observed = error.failure_observation
        if observed is None:
            return
        # Revalidate at the durable boundary, including injected broker implementations.
        # Do not copy arbitrary broker attributes into an audit record.
        try:
            if type(observed) is not ProviderFailureObservation:
                raise ValueError("invalid observation type")
            observed = ProviderFailureObservation.from_dict(observed.as_dict())
        except (TypeError, ValueError):
            raise InferenceBrokerError("broker_response_invalid") from None
        quote = reservation.quote
        if (
            error.code != f"provider_http_{observed.http_status}"
            or observed.reservation_id != reservation.reservation_id
            or observed.attempt_id != reservation.attempt_id
            or observed.quote_fingerprint != quote.fingerprint
            or observed.provider != quote.provider_id
            or observed.model != quote.provider_model
            or observed.operation != quote.operation
            or observed.input_sha256 != quote.input_sha256
        ):
            raise InferenceBrokerError("broker_response_invalid")
        async with self.sessions() as db, db.begin():
            job = await self._locked_job(db, work)
            if (
                job.tenant_id is None
                or job.dispatch_started_at is None
                or job.provider_idempotency_key != observed.attempt_id
                or job.provider_receipt is not None
                or str(job.tenant_id) != quote.source.tenant_id
                or job.payload.get("run_id") != observed.reservation_id
            ):
                raise ConversationConflict("The failure observation was fenced.")
            payload = {
                "schema": "ac.sales_xray.provider_failure_evidence/1",
                "job_id": str(job.id),
                "attempt_count": job.attempt_count,
                "recovery_generation": work.recovery_generation,
                "dispatch_started_at": job.dispatch_started_at.isoformat(),
                "failure_observation": observed.as_dict(),
            }
            prior = await db.scalar(
                select(AuditEvent)
                .where(
                    AuditEvent.tenant_id == job.tenant_id,
                    AuditEvent.action == "conversation.provider_failure_observed",
                    AuditEvent.resource_type == "job",
                    AuditEvent.resource_id == str(job.id),
                )
                .limit(1)
            )
            if prior is not None:
                if prior.payload != payload:
                    raise ConversationConflict("The failure observation conflicts with history.")
                return
            await AuditRepository(db).append(
                tenant_id=job.tenant_id,
                actor_person_id=None,
                actor_type="system",
                action="conversation.provider_failure_observed",
                resource_type="job",
                resource_id=job.id,
                payload=payload,
                now=self.clock(),
            )

    async def _record_provider_retry_assessment(
        self, work: Work, *, reservation: Reservation
    ) -> None:
        """Bind a bounded assessment to committed original failure evidence.

        This separate transaction cannot roll back the original observation.
        The current ledger permits one send per reservation, so this record
        deliberately grants no dispatch or financial authority.
        """

        async with self.sessions() as db, db.begin():
            job = await self._locked_job(db, work)
            if (
                job.tenant_id is None
                or job.dispatch_started_at is None
                or job.provider_receipt is not None
                or job.provider_idempotency_key != reservation.attempt_id
                or job.payload.get("run_id") != reservation.reservation_id
                or str(job.tenant_id) != reservation.quote.source.tenant_id
            ):
                raise ConversationConflict("The retry assessment was fenced.")
            event = await db.scalar(
                select(AuditEvent)
                .where(
                    AuditEvent.tenant_id == job.tenant_id,
                    AuditEvent.action == "conversation.provider_failure_observed",
                    AuditEvent.resource_type == "job",
                    AuditEvent.resource_id == str(job.id),
                )
                .limit(1)
            )
            if event is None:
                raise ConversationConflict("Original provider failure evidence is required.")
            evidence = event.payload
            if (
                evidence.get("schema") != "ac.sales_xray.provider_failure_evidence/1"
                or evidence.get("job_id") != str(job.id)
                or type(evidence.get("attempt_count")) is not int
                or evidence["attempt_count"] != job.attempt_count
                or type(evidence.get("recovery_generation")) is not int
                or evidence["recovery_generation"] != work.recovery_generation
                or evidence.get("dispatch_started_at") != job.dispatch_started_at.isoformat()
            ):
                raise ConversationConflict("Original provider failure evidence was fenced.")
            observed = ProviderFailureObservation.from_dict(evidence.get("failure_observation"))
            assessment = assess_provider_retry(
                observed,
                reservation,
                observed_at=event.occurred_at,
                claim_count=job.attempt_count,
                claim_limit=job.max_attempts,
            )
            payload = {
                "schema": "ac.sales_xray.provider_retry_assessment/1",
                "job_id": str(job.id),
                "failure_event_id": str(event.id),
                "failure_event_hash": event.event_hash,
                "claim_count": job.attempt_count,
                "claim_limit": job.max_attempts,
                "recovery_generation": work.recovery_generation,
                "assessment": assessment.as_dict(),
            }
            prior = await db.scalar(
                select(AuditEvent)
                .where(
                    AuditEvent.tenant_id == job.tenant_id,
                    AuditEvent.action == "conversation.provider_retry_assessed",
                    AuditEvent.resource_type == "job",
                    AuditEvent.resource_id == str(job.id),
                )
                .limit(1)
            )
            if prior is not None:
                if prior.payload != payload:
                    raise ConversationConflict("The retry assessment conflicts with history.")
                return
            await AuditRepository(db).append(
                tenant_id=job.tenant_id,
                actor_person_id=None,
                actor_type="system",
                action="conversation.provider_retry_assessed",
                resource_type="job",
                resource_id=job.id,
                payload=payload,
                now=self.clock(),
            )

    async def _mark_provider_slot_active(self, db: AsyncSession, job: Job) -> None:
        # The caller holds the job lock. Start the idle window at the handoff,
        # which can be minutes after the enclosing transaction began.
        if self.org_lane_cap is not None:
            await db.execute(
                update(Job).where(Job.id == job.id).values(updated_at=func.clock_timestamp())
            )

    async def _gemini_retry_usage(
        self, db: AsyncSession, job: Job, *, duration_ms: int, model: str
    ) -> dict[str, int]:
        receipt = job.provider_receipt
        assert isinstance(receipt, dict)
        if "attempt_usage" in receipt:
            return _safe_receipt_usage(receipt["usage"])
        usage = _gemini_attempt_usage(receipt.get("usage"), duration_ms=duration_ms, model=model)
        # Older workers wrote per-attempt usage only. Read their archived receipts once.
        history = await db.scalars(
            select(AuditEvent).where(
                AuditEvent.tenant_id == job.tenant_id,
                AuditEvent.action == "conversation.gemini_audio_validation_retry",
                AuditEvent.resource_type == "job",
                AuditEvent.resource_id == str(job.id),
            )
        )
        for event in history:
            prior = event.payload["prior_receipt"]
            usage = _add_usage(
                usage,
                _gemini_attempt_usage(prior.get("usage"), duration_ms=duration_ms, model=model),
            )
        return usage

    async def _split_from_predecessor(self, db: AsyncSession, scope: Scope) -> bool:
        if scope.task.stage != "C2" or scope.plan.prepared.provider != "gemini":
            return False
        previous = predecessor_id(scope.plan.checkpoint.as_dict())
        if previous is None:
            return False
        job = await db.scalar(
            select(Job)
            .join(ConversationInferenceTask, ConversationInferenceTask.job_id == Job.id)
            .where(
                ConversationInferenceTask.run_id == previous,
                ConversationInferenceTask.tenant_id == scope.task.tenant_id,
            )
        )
        return job is not None and provider_result_was_rejected(job)

    def _precheck_gemini_token_limit(
        self, scope: Scope, result: ProviderResult
    ) -> InferenceTaskError | None:
        if scope.task.stage == "C2" and gemini_audio.result_hit_token_limit(result):
            try:
                self._validate(scope, result)
            except InferenceTaskError as error:
                if error.args == (gemini_audio.ANSWER_TOO_LONG,):
                    return error
            except Exception as error:
                # Defer to normal validation once the provider response is durable.
                _LOGGER.warning("gemini_audio_token_limit_precheck_failed %s", type(error).__name__)
        return None

    async def _execute_broker(
        self,
        work: Work,
        reservation: Reservation,
        payload: bytes,
        *,
        split_audio: bool,
        person_waits: bool = False,
    ) -> ProviderResult:
        try:
            async with asyncio.timeout(_EFFECT_SECONDS):
                return await self.broker.execute(
                    reservation,
                    payload,
                    **audio_options(split_audio=split_audio, person_waits=person_waits),
                )
        except InferenceBrokerError as error:
            _LOGGER.warning(
                "conversation_inference_broker_failed code=%s job_id=%s",
                error.code,
                work.job_id,
            )
            raise

    async def _lock_owner(self, db: AsyncSession, job: Job) -> None:
        """The call's owner before the call and its accounts, the order of the owner's own
        requests: ``_scope`` checks the quote and so takes the accounts."""
        task = await db.scalar(
            select(ConversationInferenceTask).where(ConversationInferenceTask.job_id == job.id)
        )
        if task is not None and isinstance(actor_from_row(task), ProcessingActor):
            recording = await db.get(ConversationRecording, task.recording_id)
            if recording is not None:
                await lock_recording_owner(db, recording, now=self.clock())

    async def _dispatch(self, work: Work) -> tuple[UUID, str] | None:
        """Run the job's provider stage; its run and stage, None for an acknowledgement."""
        # Both media erasure and inference hold this fence BEFORE locking DB rows.
        async with _FencedExecutor(self.storage.root, exclusive=False) as fenced:
            async with self.sessions() as db, db.begin():
                job = await self._locked_job(db, work)
                retry = _gemini_audio_retry_pending(job, job.failure_detail)
                if job.provider_receipt is not None and not retry:
                    if _is_provisional_receipt(job.provider_receipt):
                        raise ConversationConflict("provider receipt validation is pending")
                    # A validated receipt means the checkpoint and run were
                    # committed together; only acknowledgement may be left.
                    await JobRepository(db).complete(job, work.lease_token)
                    return None
                if job.dispatch_started_at is not None and not retry:
                    raise ConversationConflict("A previous provider dispatch needs reconciliation.")
                await self._lock_owner(db, job)
                scope = await self._scope(db, job)
                if scope.task.stage == "C2":
                    scope.source_key = await resolve_source_key(db, scope.recording)
                payload = await fenced.run(self._payload, scope)
                service = ConversationInference(ConversationApplication(db, clock=self.clock))
                minutes, budget = await service.accounts(scope.recording, scope.quoted)
                before = MinuteAccount.from_dict(minutes.snapshot)
                budget_before = BudgetAccount.from_dict(budget.snapshot)
                reservation = next(
                    (r for r in before.reservations if r.reservation_id == str(scope.task.run_id)),
                    None,
                )
                key = job.dedupe_key
                if reservation is None or (
                    (not retry and reservation.state != "reserved")
                    or (retry and (reservation.state, reservation.attempt_id) != ("in_flight", key))
                ):
                    raise ConversationConflict("The provider budget is already dispatched or held.")
                prior_usage: dict[str, int] = {}
                duration_ms = (scope.task.intent or {}).get("duration_ms")
                split_audio = retry or await self._split_from_predecessor(db, scope)
                # Asked only on a half-price listening route: any other never waits in a queue.
                waits = (
                    scope.task.stage == "C2"
                    and gemini_tiers.is_flex(reservation.quote.provider_model)
                    and await person_waits(
                        db,
                        scope.recording,
                        quote_id=scope.task.quote_id,
                        checkpoint=scope.plan.checkpoint.as_dict(),
                    )
                )
                if retry:
                    if before.has_overrun or budget_before.has_overrun:
                        raise ConversationConflict("Unresolved overrun holds further execution.")
                    assert type(duration_ms) is int
                    quote = reservation.quote
                    prior_usage = await self._gemini_retry_usage(
                        db, job, duration_ms=duration_ms, model=quote.provider_model
                    )
                    next_ms = sum(
                        length
                        for _, length in gemini_audio.retry_parts(
                            gemini_audio.plan_parts(duration_ms)
                        )
                    )
                    # Budget the next wave at standard rates, including a possible Flex fallback.
                    projected_usage = _add_usage(
                        prior_usage,
                        {
                            gemini_audio.REQUEST_AUDIO_MS: next_ms,
                            gemini_audio.STANDARD_AUDIO_MS: next_ms,
                        },
                    )
                    estimate = estimate_provider_usage(
                        quote.provider_id, quote.provider_model, projected_usage, planning=True
                    )
                    paise = estimate["paise"]
                    if type(paise) is not int or paise > quote.max_cost_paise:
                        raise ConversationConflict(
                            "The provider retry has no remaining quote budget."
                        )
                if self.authority is not None:
                    # This short fence serializes the last pause check with the
                    # durable dispatch marker. A marker committed before pause
                    # is already-started work and may finish after pause returns.
                    await lock_execution_control(
                        db,
                        environment=self.authority.environment,
                        operations_tenant_id=self.authority.operations_tenant_id,
                        shared=True,
                    )
                    await require_execution_enabled(
                        db,
                        environment=self.authority.environment,
                        operations_tenant_id=self.authority.operations_tenant_id,
                    )
                await self._require_customer_profile(db, scope)
                dispatch_now = self.clock()
                transition = mark_dispatched(
                    before,
                    budget_before,
                    str(scope.task.run_id),
                    key,
                    int(dispatch_now.timestamp()),
                )
                save_accounts(minutes, budget, transition)
                if retry:
                    assert job.dispatch_started_at is not None
                    # This lease already holds the row and recovery fences. Archive the
                    # rejected answer before opening a new effect under the same reservation.
                    await AuditRepository(db).append(
                        tenant_id=scope.task.tenant_id,
                        actor_person_id=None,
                        actor_type="system",
                        action="conversation.gemini_audio_validation_retry",
                        resource_type="job",
                        resource_id=job.id,
                        payload={
                            "claim_count": job.attempt_count,
                            "recovery_generation": job.recovery_generation,
                            "prior_dispatch_started_at": job.dispatch_started_at.isoformat(),
                            "prior_receipt": job.provider_receipt,
                            "prior_receipt_digest": job.provider_receipt_digest,
                            "failure_detail": job.failure_detail,
                        },
                        now=dispatch_now,
                    )
                    job.dispatch_started_at = dispatch_now
                    job.provider_receipt = cast(Any, null())
                    job.provider_receipt_digest = None
                    job.receipt_recorded_at = None
                    job.failure_detail = cast(Any, null())
                else:
                    await JobRepository(db).record_dispatch_started(
                        job,
                        work.lease_token,
                        provider_idempotency_key=key,
                        recovery_generation=work.recovery_generation,
                        now=dispatch_now,
                    )
                scope.task.state = scope.run.state = "running"
                reservation = transition.reservation
                attempts_remaining = job.attempt_count < job.max_attempts
                attempt_count = job.attempt_count
                await self._mark_provider_slot_active(db, job)

            # Keep the durable effect fence across the provider call, receipt
            # commit and raw response write. Close the dispatch transaction
            # before the receipt commit so its separate transaction cannot
            # wait on the dispatch row lock. Validation must never be able to
            # roll that evidence back.
            capped = self.org_lane_cap is not None
            broker_error: InferenceBrokerError | None = None
            token_limit_error = None
            try:
                async with self.sessions() as db, db.begin():
                    job = await JobRepository(db).lock_for_dispatch(
                        work.job_id,
                        work.lease_token,
                        recovery_generation=work.recovery_generation,
                        provider_idempotency_key=key,
                    )
                    # Rebuilding a reporting plan can write checkpoints. Roll
                    # that work back on failure while keeping the outer job lock
                    # for the capped worker's slot timestamp.
                    phase = db.begin_nested() if capped else nullcontext()
                    try:
                        async with phase:
                            authority = self.authority
                            effect = (
                                nullcontext()
                                if authority is None
                                else already_started_effect(
                                    environment=authority.environment,
                                    operations_tenant_id=authority.operations_tenant_id,
                                )
                            )
                            with provider_call():
                                # The committed dispatch waives the pause check.
                                with effect:
                                    scope = await self._scope(
                                        db, job, allow_started_effect=True, during_effect=True
                                    )
                                await self._require_customer_profile(db, scope, lock=False)
                            # The storage fence and recording, permission, processing lease,
                            # task and run locks remain held throughout the provider call.
                            # Person and session reads are unlocked. The next transaction
                            # re-admits with the canonical locks to catch sign-out or suspension.
                            result = await self._execute_broker(
                                work,
                                reservation,
                                payload,
                                split_audio=split_audio,
                                person_waits=waits,
                            )
                            if capped:
                                token_limit_error = self._precheck_gemini_token_limit(scope, result)
                    except InferenceBrokerError as error:
                        if not capped:
                            raise
                        broker_error = error
                    await self._mark_provider_slot_active(db, job)
                if broker_error is not None:
                    raise broker_error
            except InferenceBrokerError as error:
                # Exit the dispatch transaction before committing independent evidence.
                # Keep the storage fence until the append finishes, just as for success.
                await self._record_provider_failure_observation(
                    work, error=error, reservation=reservation
                )
                if error.failure_observation is not None:
                    await self._record_provider_retry_assessment(work, reservation=reservation)
                raise

            # Persist bounded provider-effect evidence before writing the raw
            # response object.  If local storage fails after the provider has
            # returned, the receipt still fences any redispatch and preserves
            # the request/response hashes and provider request id for typed
            # reconciliation.
            if not capped:
                token_limit_error = self._precheck_gemini_token_limit(scope, result)
            raw_blob_id = scope.task.run_id
            if attempts_remaining and token_limit_error is not None:
                raw_blob_id = provider_retry_blob_id(scope.task.run_id, attempt_count)
            retry_usage: dict[str, Any] = {}
            if prior_usage:
                assert type(duration_ms) is int
                attempt_usage = _gemini_attempt_usage(
                    result.usage, duration_ms=duration_ms, model=result.model
                )
                retry_usage = {
                    "attempt_usage": attempt_usage,
                    "usage": _add_usage(prior_usage, attempt_usage),
                }
            await self._record_provider_returned_receipt(
                work,
                result=result,
                idempotency_key=key,
                raw_blob_id=raw_blob_id,
                stage=scope.task.stage,
                retry_usage=retry_usage,
                token_limit_error=token_limit_error,
            )
            raw_blob_kwargs = {} if raw_blob_id == scope.task.run_id else {"blob_id": raw_blob_id}
            if not capped:
                await fenced.run(self._save_raw, scope, result, **raw_blob_kwargs)

            async with self.sessions() as db, db.begin():
                job = await JobRepository(db).lock_for_dispatch(
                    work.job_id,
                    work.lease_token,
                    recovery_generation=work.recovery_generation,
                    provider_idempotency_key=key,
                )
                if capped:
                    await fenced.run(self._save_raw, scope, result, **raw_blob_kwargs)
                if self.authority is None:
                    scope = await self._scope(db, job, allow_started_effect=True)
                else:
                    with already_started_effect(
                        environment=self.authority.environment,
                        operations_tenant_id=self.authority.operations_tenant_id,
                    ):
                        scope = await self._scope(db, job, allow_started_effect=True)
                if token_limit_error is not None:
                    raise token_limit_error
                output = self._validate(scope, result)
                normalized = output.data()
                checkpoint = replace(scope.plan.checkpoint, payload_sha256=content_hash(normalized))
                row = ConversationCheckpoint(
                    id=uuid4(),
                    tenant_id=scope.task.tenant_id,
                    person_id=scope.task.person_id,
                    recording_id=scope.recording.id,
                    cache_key=checkpoint.cache_key,
                    manifest_sha256=checkpoint.manifest_sha256,
                    payload_sha256=checkpoint.payload_sha256,
                    stage=scope.task.stage,
                    feature_blob_id=None,
                    manifest=checkpoint.as_dict(),
                    payload=normalized,
                    created_at=self.clock(),
                )
                db.add(row)
                await db.flush()
                scope.task.checkpoint_id = row.id
                scope.task.state = scope.run.state = "completed"
                scope.run.completed_at = self.clock()
                service = ConversationInference(ConversationApplication(db, clock=self.clock))
                await service.finish_stage(
                    scope.recording,
                    scope.task,
                    scope.run,
                    scope.plan,
                    row,
                    normalized,
                    result,
                )
                receipt: dict[str, Any] = {
                    "schema": "ac.sales-xray.provider-receipt/1",
                    "idempotency_key": key,
                    "provider": result.provider,
                    "model": result.model,
                    **_response_model_receipt(result),
                    "input_sha256": result.input_sha256,
                    "response_sha256": result.response_sha256,
                    "provider_request_id": output.request_id,
                    "checkpoint_id": str(row.id),
                    "checkpoint_manifest_sha256": checkpoint.manifest_sha256,
                    "raw_blob_id": str(scope.task.run_id),
                    "usage": dict(output.usage),
                    **retry_usage,
                    "cost_state": "reconciliation_required",
                    "actual_cost_paise": None,
                    "validation": _VALIDATION_LABELS[scope.task.stage],
                    "validation_state": "validated",
                    "human_approved": False,
                }
                await JobRepository(db).record_receipt(
                    job,
                    work.lease_token,
                    receipt,
                    allow_provisional_upgrade=True,
                )
                minutes, budget = await service.accounts(scope.recording, scope.quoted)
                transition = mark_uncertain(
                    MinuteAccount.from_dict(minutes.snapshot),
                    BudgetAccount.from_dict(budget.snapshot),
                    str(scope.task.run_id),
                    f"provider-cost-reconciliation:{scope.task.run_id}",
                )
                save_accounts(minutes, budget, transition)
                # Owner, 19 Oct 2026: the hold settles at list price as its validated
                # receipt lands, in this same transaction (audited, once).
                await settle_on_receipt(
                    db,
                    minutes_row=minutes,
                    budget_row=budget,
                    task=scope.task,
                    job_id=job.id,
                    receipt=receipt,
                    now=self.clock(),
                )

                from ac_platform.conversation_intelligence.stage_handoff import make_plans_due

                await make_plans_due(db, scope.recording)
                await self._mark_provider_slot_active(db, job)

            # A crash here only loses acknowledgement, never the saved provider result.
            async with self.sessions() as db, db.begin():
                await JobRepository(db).complete(work.job_id, work.lease_token)
        return scope.task.run_id, scope.task.stage

    async def _finish_failed_task(
        self,
        db: AsyncSession,
        job: Job,
        task: ConversationInferenceTask,
        *,
        rejected_audio: bool,
        now: datetime,
        nothing_sent: bool = False,
    ) -> None:
        ambiguous = job.dispatch_started_at is not None
        run = await db.get(ConversationRun, task.run_id)
        recording = await db.get(ConversationRecording, task.recording_id)
        quoted = await db.get(ConversationQuote, task.quote_id)
        if task.state != "cancelled":
            # Our own transcode failing before any request leaves no provider outcome
            # to doubt. Its dispatched budget hold below is still kept for reconciliation.
            task.state = "uncertain" if ambiguous and not nothing_sent else "failed"
        if run is not None and run.state not in {"cancelled", "completed"}:
            run.state = "failed"
            if run.completed_at is None:
                run.completed_at = now
        if recording is not None and quoted is not None:
            minutes, budget = await ConversationInference(
                ConversationApplication(db, clock=self.clock)
            ).accounts(recording, quoted)
            snapshot = MinuteAccount.from_dict(minutes.snapshot)
            existing = next(
                (r for r in snapshot.reservations if r.reservation_id == str(task.run_id)),
                None,
            )
            if existing is not None and existing.state in {"reserved", "in_flight"}:
                if ambiguous and existing.state == "in_flight":
                    transition = mark_uncertain(
                        snapshot,
                        BudgetAccount.from_dict(budget.snapshot),
                        str(task.run_id),
                        (
                            f"provider-cost-reconciliation:{task.run_id}"
                            if rejected_audio
                            else f"provider-outcome-reconciliation:{task.run_id}"
                        ),
                    )
                    save_accounts(minutes, budget, transition)
                    if rejected_audio:
                        await settle_on_receipt(
                            db,
                            minutes_row=minutes,
                            budget_row=budget,
                            task=task,
                            job_id=job.id,
                            receipt=job.provider_receipt,
                            now=now,
                            rejected_audio=True,
                        )
                elif not ambiguous and existing.state == "reserved":
                    transition = release(
                        snapshot,
                        BudgetAccount.from_dict(budget.snapshot),
                        str(task.run_id),
                        f"provider-not-dispatched:{task.run_id}",
                    )
                    save_accounts(minutes, budget, transition)
        if recording is not None:
            from ac_platform.conversation_intelligence.stage_handoff import make_plans_due

            await make_plans_due(db, recording)

    async def _fail(
        self,
        work: Work,
        *,
        failure_code: str = "conversation_provider_execution_unresolved",
        error: BaseException | None = None,
    ) -> None:
        async with self.sessions() as db, db.begin():
            job = await self._locked_job(db, work)
            if job.provider_receipt is not None and not _is_provisional_receipt(
                job.provider_receipt
            ):
                # A validated receipt means the checkpoint and run were
                # committed; an acknowledgement retry is safe and idempotent.
                await JobRepository(db).complete(job, work.lease_token)
                return
            ambiguous = job.dispatch_started_at is not None
            task = await db.scalar(
                select(ConversationInferenceTask)
                .where(
                    ConversationInferenceTask.job_id == job.id,
                )
                .with_for_update()
                .execution_options(populate_existing=True)
            )
            run_id, stage = (None, None) if task is None else (task.run_id, task.stage)
            detail = build_failure_detail(error, stage=stage, failure_code=failure_code)
            prior_detail = job.failure_detail
            if prior_detail is not None and _gemini_audio_retry_pending(job, prior_detail):
                # The receipt already proves MAX_TOKENS, including when the failure
                # happened during local storage or admission before the next send.
                detail = prior_detail
                failure_code = PROVIDER_RESULT_VALIDATION_FAILED
                if (
                    job.attempt_count < job.max_attempts
                    and task is not None
                    and task.state == "running"
                    and not isinstance(
                        error, (ConversationConflict, ConversationDenied, AccountProfileRequired)
                    )
                ):
                    await JobRepository(db).fail(
                        job, work.lease_token, failure_code, preserve_dispatch=True
                    )
                    _note_failure(work, run_id, stage, failure_code, error)
                    return
            rejected = _gemini_audio_retry_pending(job, detail)
            if task is not None:
                await self._finish_failed_task(
                    db,
                    job,
                    task,
                    rejected_audio=rejected,
                    now=self.clock(),
                    nothing_sent=ambiguous
                    and await sent_nothing(db, job, stage=task.stage, failure_code=failure_code),
                )
            failed = await JobRepository(db).fail(
                job,
                work.lease_token,
                failure_code,
                permanent=True,
                ambiguous=ambiguous and not rejected,
            )
            # Same transaction as the failure record: stage, inner code, rule
            # site and field paths, never the call content (AUT-484).
            failed.failure_detail = detail
            if (
                failure_code == "conversation_report_dimension_prospect_evidence_required"
                and isinstance(error, InferenceTaskError)
                and isinstance(job.provider_receipt, dict)
            ):
                job.provider_receipt = {
                    **job.provider_receipt,
                    "prospect_dimension_ids": [
                        dimension
                        for dimension in error.dimension_ids
                        if dimension in PROSPECT_DIMENSION_IDS
                    ],
                }
        _note_failure(work, run_id, stage, failure_code, error)

    async def _record_failure(self, work: Work, *, failure_code: str, error: BaseException) -> None:
        """Finish the failed job even while this worker is being stopped."""
        cleanup = asyncio.create_task(self._fail(work, failure_code=failure_code, error=error))
        await _drain(cleanup)
        lost = None if cleanup.cancelled() else cleanup.exception()
        if lost is not None:
            # A failed cleanup may itself be fenced by restore/lease loss. The
            # dispatch marker still quarantines the job on the next claim.
            _LOGGER.warning(
                "conversation_job_failure_not_recorded kind=%s job_id=%s code=%s error=%s lost=%s",
                work.kind,
                work.job_id,
                failure_code,
                type(error).__name__,
                type(lost).__name__,
            )

    async def run_once(self) -> bool:
        work = await self.claim()
        if work is None:
            return False
        try:
            finished = await self._dispatch(work)
        except ConversationExecutionPaused:
            if self.org_lane_cap is not None:
                async with self.sessions() as db, db.begin():
                    await release_paused_provider_lease(
                        db,
                        job_id=work.job_id,
                        lease_token=work.lease_token,
                        generation=work.recovery_generation,
                    )
            return True
        except AccountProfileRequired as error:
            held = False
            async with self.sessions() as db, db.begin():
                held = await hold_current_job_for_account_profile(
                    db,
                    job_id=work.job_id,
                    lease_token=work.lease_token,
                    recovery_generation=work.recovery_generation,
                    expected_kind=work.kind,
                    hold_reason=error.hold_reason,
                    now=self.clock(),
                )
            if not held:
                # A profile change after the committed dispatch marker cannot
                # be represented as a no-effect hold. Preserve the existing
                # uncertain-effect and reserved-balance reconciliation path.
                async with self.sessions() as db, db.begin():
                    job = await db.scalar(
                        select(Job)
                        .where(Job.id == work.job_id)
                        .with_for_update()
                        .execution_options(populate_existing=True)
                    )
                    started = bool(
                        job is not None
                        and job.status == "leased"
                        and job.lease_token == work.lease_token
                        and job.dispatch_started_at is not None
                    )
                if started:
                    await self._record_failure(
                        work,
                        failure_code="conversation_account_profile_changed_after_dispatch",
                        error=error,
                    )
            else:
                _LOGGER.info(
                    "conversation_job_held kind=%s job_id=%s ms=%d",
                    work.kind,
                    work.job_id,
                    work.milliseconds,
                )
            return True
        except BaseException as error:
            await self._record_failure(work, failure_code=provider_failure_code(error), error=error)
            if isinstance(error, (asyncio.CancelledError, KeyboardInterrupt, SystemExit)):
                raise
        else:
            run_id, stage = finished or (None, None)
            _LOGGER.info(
                "conversation_job_finished kind=%s job_id=%s run_id=%s stage=%s ms=%d",
                work.kind,
                work.job_id,
                run_id,
                stage,
                work.milliseconds,
            )
        return True
