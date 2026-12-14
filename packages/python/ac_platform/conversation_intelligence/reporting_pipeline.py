"""Canonical C3–C6 composition; no provider dispatch or quote issuance here.

Callers hold the current owner/session and recording locks. Every text effect has
its own immutable input, accepted quote, reservation and durable provider task.
"""

from __future__ import annotations

import hashlib
import json
import logging
from dataclasses import dataclass, field, replace
from functools import partial
from typing import TYPE_CHECKING, Any, Literal
from uuid import UUID, uuid4

from anyio.to_thread import run_sync
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import select, text

from ac_platform.conversation_intelligence import reports
from ac_platform.conversation_intelligence.application import ConversationConflict, utc
from ac_platform.conversation_intelligence.brain4_queue import schedule as schedule_brain4
from ac_platform.conversation_intelligence.call_metrics import stored_summary
from ac_platform.conversation_intelligence.call_metrics_models import ConversationCallMetrics
from ac_platform.conversation_intelligence.checkpoints import (
    Checkpoint,
    assert_same_artifact,
    build_checkpoint,
    canonical,
    content_hash,
    require_sha256,
)
from ac_platform.conversation_intelligence.completion_limits import completion_ceiling
from ac_platform.conversation_intelligence.contracts import C5RepairIntent
from ac_platform.conversation_intelligence.entitlements import Quote
from ac_platform.conversation_intelligence.inference_tasks import (
    InferenceTaskError,
    PreparedTaskInput,
    prepare_coaching_input,
    prepare_fact_inputs,
)
from ac_platform.conversation_intelligence.models import (
    ConversationCheckpoint,
    ConversationInferenceTask,
    ConversationQuote,
    ConversationRecording,
    ConversationReportDraft,
    ConversationRun,
)
from ac_platform.conversation_intelligence.processing_actor import actor_from_row
from ac_platform.conversation_intelligence.providers import ProviderResult
from ac_platform.conversation_intelligence.qualitative_pack import (
    ReportLanguage,
    load_qualitative_pack_for_revision,
    supports_coaching_v6_route,
)
from ac_platform.conversation_intelligence.reports import (
    COACHING_PROMPT_LEGACY,
    COACHING_PROMPT_V4,
    COACHING_PROMPT_V5,
    COACHING_PROMPT_V6,
    COACHING_PROMPT_V7,
    COACHING_PROMPT_V8,
    FACT_PROMPT_LEGACY,
    GROQ_MODEL,
    FactPacket,
    load_report_profile,
    merge_fact_packets,
)
from ac_platform.conversation_intelligence.speaker_roles import validate_speaker_roles
from ac_platform.one_pass.markers import PROMPT_REVISIONS as ONE_PASS_PROMPT_REVISIONS
from ac_platform.one_pass.markers import RECIPE as ONE_PASS_RECIPE
from ac_platform.one_pass.markers import RECIPE_BY_PROMPT_REVISION as ONE_PASS_RECIPE_BY_PROMPT
from ac_platform.one_pass.markers import RECIPES as ONE_PASS_RECIPES
from ac_platform.one_pass.markers import call_moment
from ac_platform.outbox.models import Job

if TYPE_CHECKING:
    from datetime import datetime

    from ac_platform.conversation_intelligence.inference import ConversationInference

ALIGNMENT_RECIPE = "source-clock-support-v1"
FACT_RECIPE = "source-fact-chunk-v1"
# C4 as one request over the whole call (one_pass.stage), chosen by its route's recipe.
# v2 (one_pass.brain4_part) is the same request plus the Brain 4.0 part.
ONE_PASS_FACT_RECIPE = ONE_PASS_RECIPE
FACT_RECIPES = frozenset({FACT_RECIPE, *ONE_PASS_RECIPES})
COACHING_RECIPE = "qualitative-coaching-v1"
_LOGGER = logging.getLogger(__name__)
# When a recording's call was made: the Lead Desk call it was attached to, which the phone
# dates at the call's start (recording-call). The attach event is written at upload and
# points at that call (for_call). Same workspace and lead only.
_CALL_STARTED = text(
    """
    SELECT coalesce(c.created_at, e.created_at)
    FROM conversation_guest_submissions s
    JOIN lead_desk_events e
      ON e.tenant_id = s.tenant_id AND e.kind = 'call'
     AND e.data ->> 'submission_id' = s.submission_id::text
    LEFT JOIN lead_desk_events c
      ON c.tenant_id = e.tenant_id AND c.lead_id = e.lead_id AND c.kind = 'call'
     AND c.id::text = e.data ->> 'for_call'
    WHERE s.recording_id = :recording AND s.tenant_id = :tenant
    ORDER BY s.created_at DESC, e.created_at DESC
    LIMIT 1
    """
)


async def call_date_for(database: Any, recording: ConversationRecording) -> str:
    """The date the one-pass request resolves relative days ("tomorrow at six") to: when the
    call was made, not when a phone that was offline uploaded it; the upload, said as such,
    for a recording on no Lead Desk call (a web upload)."""
    started: datetime | None = await database.scalar(
        _CALL_STARTED, {"recording": recording.id, "tenant": recording.tenant_id}
    )
    return call_moment(started, recording.created_at)


def _raw_response_binding(
    receipt: dict[str, Any], task: ConversationInferenceTask, recording: ConversationRecording
) -> bool:
    """Accept either the task-local raw blob or an explicit retained C2 source blob."""

    marker = receipt.get("retained_reuse")
    if marker is None:
        return receipt.get("raw_blob_id") == str(task.run_id)
    return (
        isinstance(marker, dict)
        and set(marker)
        == {
            "schema",
            "provider_calls",
            "source_recording_id",
            "source_run_id",
            "source_response_sha256",
        }
        and marker.get("schema") == "ac.sales-xray.retained-c2-reuse/1"
        and type(marker.get("provider_calls")) is int
        and marker.get("provider_calls") == 0
        and marker.get("source_recording_id") != str(recording.id)
        and marker.get("source_run_id") == receipt.get("raw_blob_id")
        and marker.get("source_run_id") != str(task.run_id)
        and marker.get("source_response_sha256") == receipt.get("response_sha256")
        and isinstance(marker.get("source_run_id"), str)
        and isinstance(marker.get("source_recording_id"), str)
        and isinstance(marker.get("source_response_sha256"), str)
        and len(marker["source_response_sha256"]) == 64
        and all(character in "0123456789abcdef" for character in marker["source_response_sha256"])
    )


class StageRequest(BaseModel):
    """Internal exact checkpoint selection, never a client-supplied transcript."""

    model_config = ConfigDict(extra="forbid", frozen=True)
    stage: Literal["C4", "C5"]
    transcript_checkpoint_id: UUID
    fact_checkpoint_ids: tuple[UUID, ...] = Field(default=(), max_length=64)
    chunk_index: int = Field(default=1, strict=True, ge=1, le=64)
    provider: Literal["groq", "gemini", "openai"] = Field(
        default="groq", exclude_if=lambda value: value == "groq"
    )
    model: str = Field(default=GROQ_MODEL, min_length=1, max_length=128)
    max_input_chars: int = Field(default=16_000, strict=True, ge=512, le=32_000)
    max_completion_tokens: int = Field(default=1_400, strict=True, ge=256, le=20_000)
    fact_prompt_revision: Literal[
        "facts-v1", "facts-v2", "one-pass-v1", "one-pass-v2", "one-pass-v1-depth"
    ] = Field(
        default=FACT_PROMPT_LEGACY,
        exclude_if=lambda value: value == FACT_PROMPT_LEGACY,
    )
    coaching_prompt_revision: Literal[
        "coaching-v1",
        "coaching-v2",
        "coaching-v3",
        "coaching-v4",
        "coaching-v5",
        "coaching-v6",
        "coaching-v7",
        "coaching-v8",
        "coaching-v10",
    ] = Field(
        default=COACHING_PROMPT_LEGACY, exclude_if=lambda value: value == COACHING_PROMPT_LEGACY
    )
    report_language: ReportLanguage | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    qualitative_pack_sha256: str | None = Field(
        default=None,
        pattern=r"^[a-f0-9]{64}$",
        exclude_if=lambda value: value is None,
    )
    output_profile: Literal["standard", "detailed"] = Field(
        default="detailed", exclude_if=lambda value: value == "detailed"
    )
    profile: dict[str, Any] | None = Field(default=None, repr=False)
    retry_of: UUID | None = Field(default=None, exclude_if=lambda value: value is None)
    repair: C5RepairIntent | None = Field(default=None, exclude_if=lambda value: value is None)
    acquisition_c5_benchmark_approval_id: UUID | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    speaker_roles: dict[str, Any] | None = Field(
        default=None, repr=False, exclude_if=lambda value: value is None
    )

    @model_validator(mode="after")
    def stage_shape(self) -> StageRequest:
        if self.speaker_roles is not None and (
            self.stage != "C5"
            or self.coaching_prompt_revision not in reports.SPEAKER_ROLE_PROMPT_REVISIONS
        ):
            raise ValueError("speaker_roles_revision_undeclared")
        if (
            self.provider == "openai"
            and self.stage != "C5"
            and self.fact_prompt_revision not in ONE_PASS_PROMPT_REVISIONS
        ):
            # Coaching, and the one-pass C4 request (GPT-6 Luna).
            raise ValueError("OpenAI is approved for coaching only.")
        if self.provider == "openai" and self.repair is not None:
            raise ValueError("OpenAI coaching repair is not authorized.")
        if self.acquisition_c5_benchmark_approval_id is not None and (
            self.stage != "C5" or self.provider != "openai"
        ):
            raise ValueError("Acquisition benchmark authority is C5-only.")
        if self.max_completion_tokens > completion_ceiling(
            self.provider,
            self.model,
            self.stage,
            recipe=ONE_PASS_RECIPE_BY_PROMPT.get(self.fact_prompt_revision),
        ):
            raise ValueError("Stage output exceeds the provider route limit.")
        if self.stage == "C4" and (self.fact_checkpoint_ids or self.profile is not None):
            raise ValueError("Facts cannot take coaching configuration.")
        if self.stage == "C4" and self.output_profile != "detailed":
            raise ValueError("Facts cannot select a coaching output profile.")
        if self.stage == "C4" and self.repair is not None:
            raise ValueError("Facts cannot use coaching repair.")
        if self.stage == "C5" and self.fact_prompt_revision != FACT_PROMPT_LEGACY:
            raise ValueError("Coaching cannot select a fact prompt revision.")
        if self.stage == "C4" and self.coaching_prompt_revision != COACHING_PROMPT_LEGACY:
            raise ValueError("Facts cannot select a coaching prompt revision.")
        if (
            self.stage == "C5"
            and self.coaching_prompt_revision
            in {COACHING_PROMPT_V6, COACHING_PROMPT_V7, COACHING_PROMPT_V8}
            and not supports_coaching_v6_route(self.provider, self.model)
        ):
            raise ValueError("coaching-v6-route-unsupported")
        if self.stage == "C4" and (
            self.report_language is not None or self.qualitative_pack_sha256 is not None
        ):
            raise ValueError("Facts cannot select coaching configuration.")
        if self.stage == "C5" and (not self.fact_checkpoint_ids or self.chunk_index != 1):
            raise ValueError("Coaching requires complete fact checkpoints.")
        if self.stage == "C5" and self.coaching_prompt_revision in {
            COACHING_PROMPT_V4,
            COACHING_PROMPT_V5,
            COACHING_PROMPT_V6,
            COACHING_PROMPT_V7,
            COACHING_PROMPT_V8,
        }:
            if (
                self.report_language is None
                or self.qualitative_pack_sha256
                != load_qualitative_pack_for_revision(self.coaching_prompt_revision).sha256
            ):
                raise ValueError("Coaching requires the current qualitative pack and language.")
        elif self.stage == "C5" and (
            self.report_language not in {None, "en"} or self.qualitative_pack_sha256 is not None
        ):
            raise ValueError("This coaching prompt revision cannot select language or a pack.")
        if len(set(self.fact_checkpoint_ids)) != len(self.fact_checkpoint_ids):
            raise ValueError("Duplicate fact checkpoint.")
        if self.profile is not None and len(canonical(self.profile)) > 128 * 1024:
            raise ValueError("Profile exceeds its limit.")
        return self


def repair_coaching_input(prepared: PreparedTaskInput, repair: C5RepairIntent) -> PreparedTaskInput:
    """Add one bounded format repair instruction without changing source inputs."""

    if prepared.task != "coaching":
        raise ConversationConflict("Only a coaching response can be repaired.")
    if prepared.provider == "openai":
        raise ConversationConflict("OpenAI coaching repair is not authorized.")
    body = prepared.as_provider_body()
    prospect_ids: tuple[str, ...] = ()
    if repair.failure_code == "conversation_report_dimension_prospect_evidence_required":
        try:
            user = (
                body["messages"][1]["content"]
                if prepared.provider == "groq"
                else body["contents"][0]["parts"][0]["text"]
            )
            roles = json.loads(user.split("\n", 1)[1])["source_context"]["speaker_roles"]
            prospect_ids = tuple(
                row["speaker_id"] for row in roles["speakers"] if row["role"] == "prospect"
            )
            if roles["origin"] not in {"user_confirmed_roles", "channel_mapped_roles"}:
                raise ValueError
        except (KeyError, IndexError, TypeError, ValueError):
            raise ConversationConflict(
                "The frozen prospect repair context is unavailable."
            ) from None
        if not repair.dimension_ids or not prospect_ids:
            raise ConversationConflict("The prospect repair context is incomplete.")
    if prepared.provider == "groq":
        messages = body.get("messages")
        if (
            not isinstance(messages, list)
            or len(messages) != 2
            or not isinstance(messages[0], dict)
            or not isinstance(messages[0].get("content"), str)
        ):
            raise ConversationConflict("The coaching repair envelope is unavailable.")
        system = messages[0]["content"]
        messages[0]["content"] = _repair_system_content(system, repair, prospect_ids)
    else:
        instruction = body.get("systemInstruction")
        parts = instruction.get("parts") if isinstance(instruction, dict) else None
        if (
            not isinstance(parts, list)
            or len(parts) != 1
            or not isinstance(parts[0], dict)
            or not isinstance(parts[0].get("text"), str)
        ):
            raise ConversationConflict("The coaching repair envelope is unavailable.")
        parts[0]["text"] = _repair_system_content(parts[0]["text"], repair, prospect_ids)
    payload = canonical(body)
    # Preserve the compiled static C5 template receipt. The run-specific repair
    # context is bound separately by the exact payload digest, as call input is.
    return replace(
        prepared,
        payload=payload,
        input_sha256=hashlib.sha256(payload).hexdigest(),
    )


def _repair_system_content(
    system: str, repair: C5RepairIntent, prospect_ids: tuple[str, ...] = ()
) -> str:
    marker = "Profile:\n"
    head, separator, profile = system.rpartition(marker)
    if not separator or not profile:
        raise ConversationConflict("The coaching repair profile is unavailable.")
    instruction = (
        "SERVER_REPAIR: The previous provider-returned C5 object failed the server's "
        f"canonical validation ({repair.failure_code}). Return one complete JSON object "
        "matching the existing schema and exact source references. Use only the supplied "
        "transcript, facts and frozen profile. Preserve uncertainty; do not add unsupported "
        "claims, scores, approvals, identities or new provenance. This is a format repair."
    )
    if repair.failure_code == "conversation_report_evidence_invalid":
        instruction += (
            " Evidence correction: prefer {segment_id} alone for a whole source segment "
            "of at most 2000 characters. Only use {segment_id,quote_start,quote_end} for "
            "a shorter excerpt. These offsets are zero-based Python Unicode code-point "
            "indices into that segment's text, with an exclusive end. They are never "
            "audio timestamps. Require 0 <= quote_start < quote_end <= len(segment.text), "
            "and an excerpt of at most 2000 characters. Do not copy start_ms/end_ms "
            "into quote_start/quote_end. The server supplies native timestamps."
        )
    if repair.failure_code == "conversation_report_dimension_prospect_evidence_required":
        instruction += (
            " Prospect evidence correction: failing confirmed dimension IDs "
            + json.dumps(repair.dimension_ids)
            + "; frozen prospect speaker IDs "
            + json.dumps(prospect_ids)
            + ". For each failing dimension, cite a valid segment from one of these "
            "prospect speakers, or choose insufficient_evidence, not_applicable or unknown "
            "yourself. Do not infer or replace roles. The complete response will be "
            "validated again against the same frozen input."
        )
    return f"{head}\n{instruction}\n{marker}{profile}"


@dataclass(frozen=True)
class StagePlan:
    prepared: PreparedTaskInput
    checkpoint: Checkpoint
    duration_ms: int
    request: StageRequest
    transcript: dict[str, Any] = field(repr=False)
    native_transcript: dict[str, Any] = field(repr=False)
    profile: dict[str, Any] | None = field(repr=False)

    @property
    def recipe_revision(self) -> str:
        return self.checkpoint.revision

    def intent(self) -> dict[str, Any]:
        # Persist the preparation receipt before dispatch, including failed runs.
        # The receipt comes from preparation; completion never refreshes it.
        return {
            "schema": "ac.sales-xray.text-intent/1",
            "request": self.request.model_dump(mode="json"),
            "input": self.prepared.as_dict(),
            "checkpoint": self.checkpoint.as_dict(),
        }


class ReportingPipeline:
    def __init__(self, service: ConversationInference) -> None:
        self.service = service
        self.database = service.database

    async def checkpoint(
        self, recording: ConversationRecording, identifier: UUID, stage: str
    ) -> tuple[ConversationCheckpoint, Checkpoint]:
        from ac_platform.conversation_intelligence.inference import binding_for, verified_checkpoint

        row = await self.database.scalar(
            select(ConversationCheckpoint).where(
                ConversationCheckpoint.id == identifier,
                ConversationCheckpoint.tenant_id == recording.tenant_id,
                ConversationCheckpoint.person_id == recording.person_id,
                ConversationCheckpoint.recording_id == recording.id,
                ConversationCheckpoint.stage == stage,
                ConversationCheckpoint.erased_at.is_(None),
            )
        )
        if row is None:
            raise ConversationConflict("The required saved analysis is unavailable.")
        return row, verified_checkpoint(row, binding_for(recording))

    async def provider_task(
        self, recording: ConversationRecording, row: ConversationCheckpoint
    ) -> tuple[ConversationInferenceTask, dict[str, Any]]:
        task = await self.database.scalar(
            select(ConversationInferenceTask).where(
                ConversationInferenceTask.checkpoint_id == row.id,
                ConversationInferenceTask.recording_id == recording.id,
                ConversationInferenceTask.tenant_id == recording.tenant_id,
                ConversationInferenceTask.person_id == recording.person_id,
                ConversationInferenceTask.generation == recording.generation,
                ConversationInferenceTask.state == "completed",
                ConversationInferenceTask.erased_at.is_(None),
            )
        )
        job = None if task is None else await self.database.get(Job, task.job_id)
        receipt = None if job is None else job.provider_receipt
        quoted = None if task is None else await self.database.get(ConversationQuote, task.quote_id)
        run = None if task is None else await self.database.get(ConversationRun, task.run_id)
        retained_binding = (
            task is not None
            and isinstance(receipt, dict)
            and receipt.get("retained_reuse") is not None
            and _raw_response_binding(receipt, task, recording)
        )
        if (
            task is None
            or job is None
            or quoted is None
            or run is None
            or not isinstance(receipt, dict)
            or job.kind != "conversation.infer_provider.v1"
            or job.tenant_id != recording.tenant_id
            or (not job.external_side_effect and not retained_binding)
            or job.status not in {"succeeded", "leased", "queued"}
            or (job.dispatch_started_at is None and not retained_binding)
            or run.state != "completed"
            or run.generation != recording.generation
            or run.job_id != task.job_id
            or run.recording_id != recording.id
            or run.person_id != recording.person_id
            or run.tenant_id != recording.tenant_id
            or quoted.recording_id != recording.id
            or quoted.person_id != recording.person_id
            or quoted.tenant_id != recording.tenant_id
            or task.stage != row.stage
            or task.intent is None
            or content_hash(task.intent) != task.intent_sha256
            or task.cache_key != row.cache_key
            or receipt.get("schema") != "ac.sales-xray.provider-receipt/1"
            or receipt.get("idempotency_key") != job.dedupe_key
            or (
                not retained_binding
                and receipt.get("idempotency_key") != job.provider_idempotency_key
            )
            or receipt.get("checkpoint_id") != str(row.id)
            or receipt.get("checkpoint_manifest_sha256") != row.manifest_sha256
            or receipt.get("input_sha256") != task.input_sha256
            or not _raw_response_binding(receipt, task, recording)
            or receipt.get("human_approved") is not False
            or receipt.get("validation")
            != {
                "C2": "transcript_schema_and_source_binding",
                "C4": "facts_schema_and_source_binding",
                "C5": "coaching_schema_and_source_binding",
            }.get(task.stage)
        ):
            raise ConversationConflict("A canonical provider receipt is required.")
        from ac_platform.conversation_intelligence.inference import binding_for

        try:
            quote = Quote.from_dict(quoted.quote)
            require_sha256(receipt.get("response_sha256"), "provider response")
            if (
                quote.source != binding_for(recording)
                or quote.account_id != str(recording.person_id)
                or quote.quote_id != str(task.quote_id)
                or quote.provider_id != receipt.get("provider")
                or quote.provider_model != receipt.get("model")
                or quote.input_sha256 != task.input_sha256
                or quote.recipe_revision != run.recipe_revision
            ):
                raise ValueError
        except (ValueError, TypeError, KeyError):
            raise ConversationConflict("The canonical provider route or source differs.") from None
        return task, receipt

    async def parent(
        self, recording: ConversationRecording, checkpoint: Checkpoint, stage: str
    ) -> tuple[ConversationCheckpoint, Checkpoint]:
        digest = dict(checkpoint.parents).get(stage)
        identifier = await self.database.scalar(
            select(ConversationCheckpoint.id).where(
                ConversationCheckpoint.recording_id == recording.id,
                ConversationCheckpoint.tenant_id == recording.tenant_id,
                ConversationCheckpoint.person_id == recording.person_id,
                ConversationCheckpoint.stage == stage,
                ConversationCheckpoint.manifest_sha256 == digest,
                ConversationCheckpoint.erased_at.is_(None),
            )
        )
        if digest is None or identifier is None:
            raise ConversationConflict("A required parent checkpoint is unavailable.")
        return await self.checkpoint(recording, identifier, stage)

    async def save(
        self, recording: ConversationRecording, checkpoint: Checkpoint, payload: dict[str, Any]
    ) -> ConversationCheckpoint:
        from ac_platform.conversation_intelligence.inference import binding_for, verified_checkpoint

        existing = await self.database.scalar(
            select(ConversationCheckpoint).where(
                ConversationCheckpoint.recording_id == recording.id,
                ConversationCheckpoint.cache_key == checkpoint.cache_key,
            )
        )
        if existing is not None:
            assert_same_artifact(verified_checkpoint(existing, binding_for(recording)), checkpoint)
            return existing
        row = ConversationCheckpoint(
            id=uuid4(),
            tenant_id=recording.tenant_id,
            person_id=recording.person_id,
            recording_id=recording.id,
            cache_key=checkpoint.cache_key,
            manifest_sha256=checkpoint.manifest_sha256,
            payload_sha256=checkpoint.payload_sha256,
            stage=checkpoint.stage,
            feature_blob_id=None,
            manifest=checkpoint.as_dict(),
            payload=payload,
            created_at=utc(self.service.application.clock()),
        )
        self.database.add(row)
        await self.database.flush()
        return row

    async def plan(self, recording: ConversationRecording, request: StageRequest) -> StagePlan:
        from ac_platform.conversation_intelligence.alignment import (
            build_alignment,
            project_transcript_for_playback,
        )
        from ac_platform.conversation_intelligence.inference import binding_for

        # Revalidate a detached snapshot even for internal model_copy callers.
        request = StageRequest.model_validate(request.model_dump(mode="json"))
        source = await self.service.plan_transcription(recording)
        if source.signal_id is None:
            raise ConversationConflict("The source measurement checkpoint is required.")
        signal_row, signal = await self.checkpoint(recording, source.signal_id, "C1")
        transcript_row, transcript_checkpoint = await self.checkpoint(
            recording, request.transcript_checkpoint_id, "C2"
        )
        from ac_platform.conversation_intelligence.safe_stage_retry import predecessor_id

        transcript_retry = predecessor_id(transcript_checkpoint.as_dict())
        if transcript_retry is not None:
            source = await self.service.plan_transcription(recording, retry_of=transcript_retry)
        if transcript_checkpoint.cache_key != source.checkpoint.cache_key:
            raise ConversationConflict("The saved transcript uses a different source recipe.")
        _, transcript_receipt = await self.provider_task(recording, transcript_row)
        native_transcript = transcript_row.payload
        assert native_transcript is not None and signal_row.payload is not None
        if native_transcript.get("revision") != transcript_receipt.get("response_sha256"):
            raise ConversationConflict("The transcript differs from its native receipt.")
        transcript = await run_sync(
            partial(
                project_transcript_for_playback, native_transcript, duration_ms=source.duration_ms
            )
        )
        aligned = await run_sync(build_alignment, signal_row.payload, transcript)
        binding = binding_for(recording)
        alignment = build_checkpoint(
            binding,
            "C3",
            ALIGNMENT_RECIPE,
            {},
            (signal, transcript_checkpoint),
            content_hash(aligned),
        )
        await self.save(recording, alignment, aligned)
        parents: tuple[Checkpoint, ...] = (transcript_checkpoint, alignment)
        if request.stage == "C4":
            one_pass = request.fact_prompt_revision in ONE_PASS_PROMPT_REVISIONS
            call_date = await call_date_for(self.database, recording) if one_pass else None
            inputs = await run_sync(
                partial(
                    prepare_fact_inputs,
                    transcript,
                    provider=request.provider,
                    model=request.model,
                    max_input_chars=request.max_input_chars,
                    max_completion_tokens=request.max_completion_tokens,
                    prompt_revision=request.fact_prompt_revision,
                    # The one-pass request resolves relative days ("next Friday") to it.
                    call_date=call_date,
                )
            )
            if len(inputs) > 64 or request.chunk_index > len(inputs):
                raise ConversationConflict("The selected fact chunk is unavailable.")
            prepared = inputs[request.chunk_index - 1]
            template = build_checkpoint(
                binding,
                "C4",
                (
                    ONE_PASS_RECIPE_BY_PROMPT[request.fact_prompt_revision]
                    if one_pass
                    else FACT_RECIPE
                ),
                {
                    "input_sha256": prepared.input_sha256,
                    "chunk_index": prepared.chunk_index,
                    "chunk_count": prepared.chunk_count,
                    "provider": prepared.provider,
                    "model": prepared.model,
                },
                parents,
                "0" * 64,
            )
            if request.retry_of is not None:
                from ac_platform.conversation_intelligence.safe_stage_retry import successor_plan

                candidate = StagePlan(
                    prepared,
                    template,
                    source.duration_ms,
                    request,
                    transcript,
                    native_transcript,
                    None,
                )
                candidate = await successor_plan(
                    self.database,
                    recording,
                    candidate,
                    request.retry_of,
                    now=self.service.application.clock(),
                )
                template = candidate.checkpoint
            return StagePlan(
                prepared,
                template,
                source.duration_ms,
                request,
                transcript,
                native_transcript,
                None,
            )

        packets: list[tuple[FactPacket, Checkpoint, UUID]] = []
        for identifier in request.fact_checkpoint_ids:
            row, checkpoint = await self.checkpoint(recording, identifier, "C4")
            if checkpoint.revision not in FACT_RECIPES or checkpoint.parents != (
                ("C2", transcript_checkpoint.manifest_sha256),
                ("C3", alignment.manifest_sha256),
            ):
                raise ConversationConflict("Facts belong to a different transcript or alignment.")
            await self.provider_task(recording, row)
            packet = FactPacket.model_validate(row.payload)
            packets.append((packet, checkpoint, row.id))
        packets.sort(key=lambda item: item[0].chunk_index)
        merged = await run_sync(
            merge_fact_packets, [packet for packet, _, _ in packets], transcript
        )
        aggregate_payload = {
            "schema": "ac.sales-xray.complete-facts/1",
            "facts": merged.model_dump(mode="json"),
            "chunks": [
                {"id": str(identifier), "manifest_sha256": checkpoint.manifest_sha256}
                for _, checkpoint, identifier in packets
            ],
        }
        aggregate = build_checkpoint(
            binding,
            "C4",
            "source-facts-complete-v1",
            {"chunk_manifests": [checkpoint.manifest_sha256 for _, checkpoint, _ in packets]},
            parents,
            content_hash(aggregate_payload),
        )
        await self.save(recording, aggregate, aggregate_payload)
        profile = (
            await run_sync(load_report_profile) if request.profile is None else request.profile
        )
        roles = request.speaker_roles
        if roles is not None:
            try:
                roles = await run_sync(validate_speaker_roles, roles, transcript)
            except ValueError:
                # Attribution cannot hold a report. Keep fallback deterministic
                # when the exact task intent is rebuilt on poll and dispatch.
                roles = None
                _LOGGER.warning("speaker_roles_snapshot_invalid")
        request = request.model_copy(
            update={
                "profile": profile,
                "fact_checkpoint_ids": tuple(identifier for _, _, identifier in packets),
                "speaker_roles": roles,
            }
        )

        def prepare(role_snapshot: dict[str, Any] | None) -> PreparedTaskInput:
            return prepare_coaching_input(
                transcript,
                [packet for packet, _, _ in packets],
                provider=request.provider,
                profile=profile,
                model=request.model,
                max_completion_tokens=request.max_completion_tokens,
                output_profile=request.output_profile,
                coaching_prompt_revision=request.coaching_prompt_revision,
                report_language=request.report_language or "en",
                qualitative_pack_sha256=request.qualitative_pack_sha256,
                speaker_roles=role_snapshot,
            )

        try:
            prepared = await run_sync(prepare, roles)
        except InferenceTaskError as error:
            if roles is None or str(error) != "report_prompt_budget_exceeded":
                raise
            # Optional attribution must not exceed the existing provider cap.
            # Store the exact fallback request; no provider or repair retry.
            request = request.model_copy(update={"speaker_roles": None})
            _LOGGER.warning("speaker_roles_prompt_budget_exceeded")
            prepared = await run_sync(prepare, None)
        if request.repair is not None:
            prepared = await run_sync(repair_coaching_input, prepared, request.repair)
        c5_config: dict[str, Any] = {
            "input_sha256": prepared.input_sha256,
            "provider": prepared.provider,
            "model": prepared.model,
            "profile_sha256": content_hash(profile),
        }
        if request.coaching_prompt_revision != COACHING_PROMPT_LEGACY:
            c5_config["coaching_prompt_revision"] = request.coaching_prompt_revision
        if request.coaching_prompt_revision in {
            COACHING_PROMPT_V4,
            COACHING_PROMPT_V5,
            COACHING_PROMPT_V6,
            COACHING_PROMPT_V7,
            COACHING_PROMPT_V8,
        }:
            c5_config["report_language"] = request.report_language
            c5_config["qualitative_pack_sha256"] = request.qualitative_pack_sha256
        if request.repair is not None:
            c5_config["repair"] = request.repair.model_dump(mode="json")
        if request.acquisition_c5_benchmark_approval_id is not None:
            # Keep the one-off benchmark distinct in the checkpoint lineage;
            # this identifier is execution metadata and is never added to the
            # prepared provider prompt.
            c5_config["acquisition_c5_benchmark_approval_id"] = str(
                request.acquisition_c5_benchmark_approval_id
            )
        template = build_checkpoint(
            binding,
            "C5",
            COACHING_RECIPE,
            c5_config,
            (aggregate,),
            "0" * 64,
        )
        if request.retry_of is not None:
            from ac_platform.conversation_intelligence.safe_stage_retry import successor_plan

            candidate = StagePlan(
                prepared,
                template,
                source.duration_ms,
                request,
                transcript,
                native_transcript,
                profile,
            )
            candidate = await successor_plan(
                self.database,
                recording,
                candidate,
                request.retry_of,
                now=self.service.application.clock(),
            )
            template = candidate.checkpoint
        return StagePlan(
            prepared,
            template,
            source.duration_ms,
            request,
            transcript,
            native_transcript,
            profile,
        )

    async def finish(
        self,
        recording: ConversationRecording,
        task: ConversationInferenceTask,
        run: ConversationRun,
        plan: StagePlan,
        row: ConversationCheckpoint,
        normalized: dict[str, Any],
        result: ProviderResult,
    ) -> None:
        """Publish an owner-only draft view, atomically with its C5 receipt.

        C6 means a validated presentation artifact, never human adjudication,
        numerical scoring, model promotion or public recording publication.
        """
        from ac_platform.conversation_intelligence.inference import binding_for, verified_checkpoint

        transcript_row, _ = await self.checkpoint(
            recording, plan.request.transcript_checkpoint_id, "C2"
        )
        transcription_task, transcription_receipt = await self.provider_task(
            recording, transcript_row
        )
        from ac_platform.conversation_intelligence.sensitive_segments_store import (
            SensitiveSegmentsStore,
        )

        assert transcript_row.payload is not None
        await SensitiveSegmentsStore(self.database).mark_generation(
            recording_id=recording.id,
            transcript_revision=transcript_row.payload["revision"],
            model_segments=tuple(
                (mark["segment_id"], mark["category"])
                for mark in normalized.get("sensitive_segments", [])
            )
            if plan.request.coaching_prompt_revision in {"coaching-v7", "coaching-v8"}
            else (),
            **(
                {"model_revision": "coaching-v8"}
                if plan.request.coaching_prompt_revision == "coaching-v8"
                else {}
            ),
        )
        if plan.profile is None:
            raise ConversationConflict("A frozen coaching profile is required.")
        c5 = verified_checkpoint(row, binding_for(recording))
        existing = await self.database.scalar(
            select(ConversationReportDraft.id).where(
                ConversationReportDraft.run_id == run.id,
                ConversationReportDraft.report_sha256 == content_hash(normalized),
                ConversationReportDraft.erased_at.is_(None),
            )
        )
        if existing is not None:
            return
        transcript_bundle = {
            "normalized": plan.transcript,
            "profile": plan.profile,
            "native_response_ref": {
                "task_id": str(transcription_task.run_id),
                "response_sha256": transcription_receipt["response_sha256"],
            },
        }
        if plan.transcript != plan.native_transcript:
            transcript_bundle["native"] = plan.native_transcript
        presented = {
            "schema": "ac.sales-xray.draft-presentation/1",
            "report": normalized,
            "transcript_checkpoint_id": str(transcript_row.id),
            "profile_sha256": content_hash(plan.profile),
            "human_approved": False,
            "numeric_publication": False,
        }
        c6 = build_checkpoint(
            binding_for(recording),
            "C6",
            "owner-draft-presentation-v1",
            {},
            (c5,),
            content_hash(presented),
        )
        c6_row = await self.save(recording, c6, presented)
        evidence = {
            "schema_id": "ac.sales-xray.durable-draft-proof/1",
            "transcript_checkpoint_id": str(transcript_row.id),
            "transcription_task_id": str(transcription_task.run_id),
            "transcription_response_sha256": transcription_receipt["response_sha256"],
            "coaching_checkpoint_id": str(row.id),
            "presentation_checkpoint_id": str(c6_row.id),
            "coaching_response_sha256": result.response_sha256,
            "accepted_quote_id": str(task.quote_id),
            "profile_sha256": content_hash(plan.profile),
            "human_approved": False,
            "numeric_publication": False,
        }
        draft = ConversationReportDraft(
            id=uuid4(),
            tenant_id=recording.tenant_id,
            person_id=recording.person_id,
            recording_id=recording.id,
            run_id=run.id,
            source_revision=recording.source_revision,
            source_sha256=recording.source_sha256,
            report_sha256=content_hash(normalized),
            transcript_sha256=content_hash(transcript_bundle),
            profile_sha256=content_hash(plan.profile),
            evidence_receipt_sha256=content_hash(evidence),
            payload=normalized,
            transcript=transcript_bundle,
            evidence_receipt=evidence,
            created_at=utc(self.service.application.clock()),
        )
        self.database.add(draft)
        await self.database.flush()
        await schedule_brain4(self.database, draft)
        await self.service.application._receipt(
            actor_from_row(task),
            f"provider-draft:{run.id}",
            "provider_draft_persisted",
            {
                "run_id": str(run.id),
                "report_sha256": draft.report_sha256,
                "presentation_manifest_sha256": c6.manifest_sha256,
            },
            draft.id,
            utc(self.service.application.clock()),
            resource_type="conversation_report_draft",
        )
        from ac_platform.conversation_intelligence.acquisition_models import (
            ConversationAcquisitionSettlement,
        )
        from ac_platform.conversation_intelligence.acquisition_sessions import AcquisitionSessions
        from ac_platform.conversation_intelligence.guest_ownership import admit_processing_actor
        from ac_platform.conversation_intelligence.processing_actor import ProcessingActor

        actor = actor_from_row(task)
        if isinstance(actor, ProcessingActor):
            now = utc(self.service.application.clock())
            usage = await admit_processing_actor(self.database, actor, now)
            from ac_platform.conversation_intelligence.models import (
                ConversationPlanStageAuthorization,
            )
            from ac_platform.conversation_intelligence.report_minutes import ReportMinutes

            authorization = await self.database.get(
                ConversationPlanStageAuthorization, task.quote_id
            )
            await ReportMinutes(self.database).deliver(
                usage.id, draft, plan_id=authorization.plan_id if authorization else None
            )
            previous = await self.database.get(ConversationAcquisitionSettlement, usage.id)
            if previous is None:
                await AcquisitionSessions(
                    self.database,
                    tenant_id=actor.tenant_id,
                    policy_revision=usage.policy_revision,
                    clock=lambda: now,
                ).settle(
                    usage.id,
                    charged_seconds=usage.reserved_seconds,
                    receipt_sha256=c6.manifest_sha256,
                )
                try:
                    async with self.database.begin_nested():
                        summary = stored_summary(plan.transcript["segments"], plan.duration_ms)
                        outcome = (normalized.get("overview") or {}).get("outcome")
                        self.database.add(
                            ConversationCallMetrics(
                                usage_id=usage.id,
                                tenant_id=recording.tenant_id,
                                submission_id=usage.submission_id,
                                recording_id=recording.id,
                                report_draft_id=draft.id,
                                rules=summary["rules"],
                                summary=summary,
                                summary_sha256=content_hash(summary),
                                outcome_kind=outcome["kind"] if outcome is not None else None,
                                created_at=now,
                            )
                        )
                        await self.database.flush()
                except Exception as error:
                    _LOGGER.warning("call_metrics_skipped %s", type(error).__name__)
            elif previous.kind != "completed" or previous.charged_seconds != usage.reserved_seconds:
                raise ConversationConflict("The source usage receipt differs.")
            # A later authorized model/profile report retains the original
            # completed source charge and its first receipt; it never rewrites it.
