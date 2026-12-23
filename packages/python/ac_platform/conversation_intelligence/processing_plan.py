"""One explicit bounded consent, followed by durable checkpoint progression.

No provider transport, credentials or paid fallback. A scan can be repeated after
process loss: actual effects are still existing deduplicated, reserved AC jobs.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from typing import Any, Literal, cast
from uuid import UUID, uuid4

from anyio.to_thread import run_sync
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import Select, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.call_ai import policy as call_ai_policy
from ac_platform.call_ai import store as call_ai_store
from ac_platform.conversation_intelligence.activation_contract import StageApproval
from ac_platform.conversation_intelligence.analysis_settings import (
    NON_ENGLISH_DENIED,
    latest_analysis_settings,
)
from ac_platform.conversation_intelligence.application import (
    BudgetCapReached,
    ConversationApplication,
    ConversationConflict,
    ConversationDenied,
    ConversationError,
    ConversationNotFound,
    utc,
)
from ac_platform.conversation_intelligence.authority import ConversationAuthority
from ac_platform.conversation_intelligence.budget_settings import budget_limits
from ac_platform.conversation_intelligence.checkpoints import canonical, content_hash
from ac_platform.conversation_intelligence.contracts import (
    C5_REPAIR_FAILURE_CODES,
    C5RepairIntent,
)
from ac_platform.conversation_intelligence.entitlements import (
    BudgetAccount,
    MinuteAccount,
    Quote,
)
from ac_platform.conversation_intelligence.guest_models import ConversationGuestSubmission
from ac_platform.conversation_intelligence.inference import (
    INFERENCE_JOB,
    TRANSCRIPT_RECIPE_BY_ROUTE,
    TRANSCRIPT_RECIPES,
    ConversationInference,
    ServicePlan,
    TranscriptionPlan,
)
from ac_platform.conversation_intelligence.inference_tasks import InferenceTaskError
from ac_platform.conversation_intelligence.models import (
    ConversationBudgetAccount,
    ConversationCommand,
    ConversationInferenceTask,
    ConversationMinuteAccount,
    ConversationPlanStageAuthorization,
    ConversationProcessingPlan,
    ConversationQuote,
    ConversationRecording,
    ConversationReportDraft,
)
from ac_platform.conversation_intelligence.processing_actor import (
    ConversationActor,
    ProcessingActor,
    actor_binding,
    actor_columns,
    actor_from_row,
    same_actor,
)
from ac_platform.conversation_intelligence.qualitative_pack import (
    ReportLanguage,
    load_qualitative_pack_for_revision,
    supports_coaching_v6_route,
)
from ac_platform.conversation_intelligence.report_minutes import ReportMinutes
from ac_platform.conversation_intelligence.reporting_pipeline import (
    COACHING_RECIPE,
    FACT_RECIPE,
    ReportingPipeline,
    StagePlan,
    StageRequest,
)
from ac_platform.conversation_intelligence.reports import (
    COACHING_PROMPT_LEGACY,
    COACHING_PROMPT_V3,
    COACHING_PROMPT_V4,
    COACHING_PROMPT_V5,
    COACHING_PROMPT_V6,
    COACHING_PROMPT_V7,
    COACHING_PROMPT_V8,
    COACHING_PROMPT_V10,
    COACHING_V10_MEDIUM_MS,
    FACT_PROMPT_COMPACT,
    FACT_PROMPT_LEGACY,
    load_report_profile,
)
from ac_platform.conversation_intelligence.sensitive_segments import withhold
from ac_platform.conversation_intelligence.sensitive_segments_store import (
    marks_in_force,
    withheld_plan_for,
)
from ac_platform.conversation_intelligence.speaker_map import (
    SpeakerMapRevision,
    predict_speaker_map,
    project_speaker_roles,
    resolve_speaker_map,
)
from ac_platform.conversation_intelligence.speaker_map_models import ConversationSpeakerMapRevision
from ac_platform.conversation_intelligence.speaker_roles import validate_speaker_roles
from ac_platform.conversation_intelligence.storage import PrivateLocalRecordingStorage
from ac_platform.conversation_intelligence.worker_account_gate import (
    _customer_person_id,
    is_account_profile_hold,
)
from ac_platform.identity.models import Person
from ac_platform.identity.sales_xray_profile import _resolved_name
from ac_platform.kernel.errors import DomainError
from ac_platform.one_pass.markers import (
    DEPTH_PROMPT_REVISION_BY_RECIPE as ONE_PASS_DEPTH_PROMPT_BY_RECIPE,
)
from ac_platform.one_pass.markers import PROMPT_REVISION_BY_RECIPE as ONE_PASS_PROMPT_BY_RECIPE
from ac_platform.one_pass.markers import PROMPT_REVISIONS as ONE_PASS_PROMPT_REVISIONS
from ac_platform.one_pass.markers import RECIPES as ONE_PASS_RECIPES
from ac_platform.one_pass.markers import ROUTES as ONE_PASS_ROUTES
from ac_platform.outbox.models import Job
from ac_platform.outbox.repository import RecoveryStateRepository
from ac_platform.outbox.tenant_turns import TenantTurns, turn_order

PLAN_PRIVACY_REVISION: Literal["sales-xray-processing-plan-v1"] = "sales-xray-processing-plan-v1"
C5_AUTO_REPAIR_ATTEMPTS = 1
NEW_PLAN_COACHING_PROMPT_REVISION: Literal["coaching-v3"] = COACHING_PROMPT_V3
_PROCESSING_DIAGNOSTIC_PHASES = frozenset(
    {"approval_evaluation", "quote_usage_reservation", "request_stage"}
)
_LOGGER = logging.getLogger(__name__)


# A call out of AI budget waits with this code and is rechecked this often.
BUDGET_WAIT_CODE = "budget_cap_reached"
BUDGET_RECHECK = timedelta(seconds=60)
# A slow database or another passing local error is checked again by itself after these
# waits; only then is the plan held for a person. No AI request is involved: the check's
# own work was rolled back, and a stage that was asked for keeps its one request.
COORDINATOR_WAITS = (timedelta(seconds=5), timedelta(seconds=30), timedelta(minutes=2))
COORDINATOR_TRIES = "coordinator_tries"
# A person's acceptance covers 24 hours (orchestrator, 19 Oct 2026), never past the
# release approval or a retry's continuation grant, so a call waiting for AI budget
# resumes without asking again. Every stage is still quoted fresh inside the plan.
PLAN_VALIDITY = timedelta(hours=24)
# The plan was accepted under another release approval: the person taps to continue.
NEEDS_ACCEPTANCE_CODE = "needs_new_acceptance"


class PlanNeedsAcceptance(ConversationDenied):
    """The accepted plan is intact, but the current release approval differs.

    Its prices and providers may have changed, so it never continues without the
    person's new acceptance. The app shows only "Tap to continue your analysis".
    """


def plan_expires_at_epoch(now_epoch: int, *limits: int) -> int:
    """When a new plan stops being valid: 24 h, or the earliest approval limit."""

    return min(now_epoch + int(PLAN_VALIDITY.total_seconds()), *limits)


def _retained_progress(row: ConversationProcessingPlan) -> dict[str, Any]:
    """Keep selected execution evidence when the coordinator terminalizes a plan."""

    result: dict[str, Any] = (
        {"speaker_roles_frozen": True} if row.progress.get("speaker_roles_frozen") is True else {}
    )
    current = row.progress.get("current_stage")
    if isinstance(current, str) and current in {"C0", "C1", "C2", "C3", "C4", "C5", "C6"}:
        result["current_stage"] = current
    runs = row.progress.get("stage_run_ids")
    if isinstance(runs, list) and len(runs) <= 128 and all(isinstance(run, str) for run in runs):
        result["stage_run_ids"] = runs
    return result


def _processing_failure_diagnostic(phase: str, error: BaseException) -> str | None:
    """Map known local exception types to bounded, content-free diagnostics."""

    if phase not in _PROCESSING_DIAGNOSTIC_PHASES:
        return None
    if isinstance(error, ConversationDenied):
        category = "authorization_denied"
    elif isinstance(error, ConversationConflict):
        category = "state_conflict"
    elif isinstance(error, ConversationNotFound):
        category = "resource_unavailable"
    elif isinstance(error, InferenceTaskError):
        category = "local_input_invalid"
    elif isinstance(error, ConversationError):
        category = "conversation_error"
    else:
        return None
    return f"processing_{phase}_{category}"


def _implemented_text_provider(stage: str, provider: str) -> bool:
    """Return the fixed text-provider/stage combinations implemented here."""

    if stage == "C4":
        return provider in {"groq", "gemini"}
    if stage == "C5":
        return provider in {"groq", "gemini", "openai"}
    return False


def planned_c5_requests(stage: StageApproval) -> int:
    """Reserve one C5 attempt, except routes explicitly approved for one repair."""

    # OpenAI is intentionally a one-shot C5 route during this canary. A later
    # repair would be another paid effect, so it is not included in its plan.
    if stage.provider_id == "openai":
        return 1
    return 1 + min(C5_AUTO_REPAIR_ATTEMPTS, max(0, stage.max_requests - 1))


def automatic_c5_repair_cost(stage: StageApproval) -> int:
    return stage.max_cost_paise if planned_c5_requests(stage) > 1 else 0


def maximum_plan_cost(stages: tuple[StageApproval, StageApproval, StageApproval]) -> int:
    """Base upper bound: one ASR, each fact chunk and one C5 judge request."""
    c2, c4, c5 = stages
    return c2.max_cost_paise + c4.max_cost_paise * c4.max_requests + c5.max_cost_paise


def maximum_plan_cost_with_repair(
    stages: tuple[StageApproval, StageApproval, StageApproval],
) -> int:
    return maximum_plan_cost(stages) + automatic_c5_repair_cost(stages[2])


def c5_repair_intent(task: ConversationInferenceTask, job: Job) -> C5RepairIntent | None:
    """Return a repair intent only for a persisted, returned C5 validation failure."""

    if task.stage != "C5" or task.state != "uncertain":
        return None
    request = task.intent.get("request") if isinstance(task.intent, dict) else None
    if (
        not isinstance(request, dict)
        or request.get("repair") is not None
        or request.get("provider") == "openai"
    ):
        return None
    receipt = job.provider_receipt
    if (
        job.kind != "conversation.infer_provider.v1"
        or job.dispatch_started_at is None
        or job.provider_idempotency_key != job.dedupe_key
        or not isinstance(receipt, dict)
        or receipt.get("schema") != "ac.sales-xray.provider-receipt/1"
        or receipt.get("validation_state") != "provider_returned"
        or receipt.get("idempotency_key") != job.provider_idempotency_key
        or receipt.get("raw_blob_id") != str(task.run_id)
        or not isinstance(job.last_error, str)
        or job.last_error not in C5_REPAIR_FAILURE_CODES
    ):
        return None
    try:
        return C5RepairIntent(
            failure_code=job.last_error,
            original_run_id=task.run_id,
            original_response_sha256=receipt.get("response_sha256"),
            dimension_ids=(
                tuple(receipt.get("prospect_dimension_ids", ()))
                if job.last_error == "conversation_report_dimension_prospect_evidence_required"
                else ()
            ),
        )
    except (TypeError, ValueError):
        return None


def plan_cost_label(maximum: int) -> str:
    if maximum == 0:
        return "₹0 · approved allowance"
    return f"Up to ₹{maximum // 100}.{maximum % 100:02d} · approved budget"


class PlanManifest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    schema_id: Literal["ac.sales-xray.processing-plan/1"]
    recording_id: UUID
    tenant_id: UUID
    person_id: UUID
    session_id: UUID | None
    processing_lease_id: UUID | None = None
    continuation_grant_id: UUID | None = None
    generation: int = Field(strict=True, ge=1)
    source_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    source_revision: int = Field(strict=True, ge=1)
    authority_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    transcription_cache_key: str = Field(pattern=r"^[a-f0-9]{64}$")
    duration_ms: int = Field(strict=True, gt=0)
    stages: tuple[StageApproval, StageApproval, StageApproval]
    profile: dict[str, Any] = Field(repr=False)
    max_input_chars: Literal[16000] = 16000
    fact_prompt_revision: Literal[
        "facts-v1", "facts-v2", "one-pass-v1", "one-pass-v2", "one-pass-v1-depth"
    ] = FACT_PROMPT_LEGACY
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
    ] = COACHING_PROMPT_LEGACY
    report_language: ReportLanguage | None = None
    qualitative_pack_sha256: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    privacy_revision: Literal["sales-xray-processing-plan-v1"] = PLAN_PRIVACY_REVISION
    created_at_epoch: int = Field(strict=True, gt=0)
    expires_at_epoch: int = Field(strict=True, gt=0)
    max_cost_paise: int = Field(default=0, strict=True, ge=0, le=2_147_483_647)
    automatic_c5_repair_cost_paise: int | None = Field(
        default=None, strict=True, ge=0, le=2_147_483_647
    )
    max_entitlement_seconds: int = Field(strict=True, ge=0, le=86400)
    analysis_settings_revision: int | None = Field(default=None, strict=True, ge=1)
    output_profile: Literal["standard", "detailed"] = "detailed"
    retry_of: UUID | None = None

    @model_validator(mode="after")
    def bounded(self) -> PlanManifest:
        if (self.session_id is None) == (self.processing_lease_id is None):
            raise ValueError("processing_plan_actor_invalid")
        if tuple(item.stage for item in self.stages) != ("C2", "C4", "C5"):
            raise ValueError("processing_plan_stages_invalid")
        if self.expires_at_epoch <= self.created_at_epoch:
            raise ValueError("processing_plan_window_invalid")
        if any(
            (item.tenant_id, item.person_id, item.source_sha256)
            != (self.tenant_id, self.person_id, self.source_sha256)
            or item.expires_at_epoch < self.expires_at_epoch
            for item in self.stages
        ):
            raise ValueError("processing_plan_scope_invalid")
        c2, c4, c5 = self.stages
        if self.coaching_prompt_revision in {
            COACHING_PROMPT_V6,
            COACHING_PROMPT_V7,
            COACHING_PROMPT_V8,
        } and not supports_coaching_v6_route(c5.provider_id, c5.model_id):
            raise ValueError("processing_plan_coaching_v6_route_unsupported")
        repair_cost = self.automatic_c5_repair_cost_paise or 0
        if (
            (c2.provider_id, c2.model_id) not in TRANSCRIPT_RECIPE_BY_ROUTE
            or c2.recipe_revision != TRANSCRIPT_RECIPE_BY_ROUTE[(c2.provider_id, c2.model_id)]
            or c2.recipe_revision not in TRANSCRIPT_RECIPES
            # C4 is today's fact chunks, or one request over the whole call (its route's
            # recipe, sealed by Root; v2 adds the Brain 4.0 part): each with its own prompt
            # revision.
            or not (
                (
                    c4.recipe_revision == FACT_RECIPE
                    and self.fact_prompt_revision not in ONE_PASS_PROMPT_REVISIONS
                )
                or ONE_PASS_PROMPT_BY_RECIPE.get(c4.recipe_revision) == self.fact_prompt_revision
                # Long-call depth: the same recipe's depth prompt, with coaching-v10 only.
                or (
                    ONE_PASS_DEPTH_PROMPT_BY_RECIPE.get(c4.recipe_revision)
                    == self.fact_prompt_revision
                    and self.coaching_prompt_revision == COACHING_PROMPT_V10
                )
            )
            or (c4.recipe_revision in ONE_PASS_RECIPES and c4.max_requests != 1)
            or c5.recipe_revision != COACHING_RECIPE
            or c4.max_completion_tokens < 256
            or c5.max_completion_tokens < 256
            or content_hash(self.profile) != c5.profile_sha256
            # The user's minute allowance is for unique call audio. C2/C4/C5
            # provider requests have separate request/token/budget approvals and
            # must not add the same audio duration or text work to that ledger.
            or self.max_entitlement_seconds != 0
            or (
                self.automatic_c5_repair_cost_paise is not None
                and (planned_c5_requests(c5) <= 1 or repair_cost != automatic_c5_repair_cost(c5))
            )
            or self.max_cost_paise != maximum_plan_cost(self.stages) + repair_cost
        ):
            raise ValueError("processing_plan_bounds_invalid")
        if self.coaching_prompt_revision in {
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
                raise ValueError("processing_plan_coaching_options_invalid")
        elif self.report_language not in {None, "en"} or self.qualitative_pack_sha256 is not None:
            raise ValueError("processing_plan_coaching_options_invalid")
        return self

    def as_dict(self) -> dict[str, Any]:
        value = self.model_dump(mode="json")
        if self.retry_of is None:
            value.pop("retry_of", None)
        if self.processing_lease_id is None:
            value.pop("processing_lease_id", None)
        if self.continuation_grant_id is None:
            value.pop("continuation_grant_id", None)
        if self.analysis_settings_revision is None:
            value.pop("analysis_settings_revision", None)
        if self.automatic_c5_repair_cost_paise is None:
            value.pop("automatic_c5_repair_cost_paise", None)
        if self.output_profile == "detailed":
            value.pop("output_profile", None)
        if self.fact_prompt_revision == FACT_PROMPT_LEGACY:
            value.pop("fact_prompt_revision", None)
        if self.coaching_prompt_revision == COACHING_PROMPT_LEGACY:
            value.pop("coaching_prompt_revision", None)
        if self.report_language is None:
            value.pop("report_language", None)
        if self.qualitative_pack_sha256 is None:
            value.pop("qualitative_pack_sha256", None)
        return value


class PlanAcceptance(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    plan_id: UUID
    plan_fingerprint: str = Field(pattern=r"^[a-f0-9]{64}$")
    privacy_revision: Literal["sales-xray-processing-plan-v1"]
    accepted: Literal[True]

    @field_validator("accepted", mode="before")
    @classmethod
    def explicit_acceptance(cls, value: Any) -> bool:
        if value is not True:
            raise ValueError("Explicit acceptance is required.")
        return True


class PlanLanguagePreference(BaseModel):
    """One optional caller preference; it cannot select an engine or pack."""

    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)
    report_language: ReportLanguage


def parse_report_language_preference(raw: bytes) -> ReportLanguage | None:
    """Parse the bounded, exact optional language body used by quote routes."""

    if not raw:
        return None
    try:
        return PlanLanguagePreference.model_validate_json(raw).report_language
    except ValueError:
        raise ValueError("The report language preference is invalid.") from None


def manifest_for(row: ConversationProcessingPlan) -> PlanManifest:
    try:
        if row.erased_at is not None or row.manifest is None:
            raise ValueError
        value = PlanManifest.model_validate_json(canonical(row.manifest))
        if (
            content_hash(value.as_dict()) != row.plan_sha256
            or (
                value.recording_id,
                value.tenant_id,
                value.person_id,
                value.session_id,
                value.processing_lease_id,
                value.generation,
            )
            != (
                row.recording_id,
                row.tenant_id,
                row.person_id,
                row.session_id,
                row.processing_lease_id,
                row.generation,
            )
            or value.expires_at_epoch != int(utc(row.expires_at).timestamp())
        ):
            raise ValueError
        return value
    except (ValueError, TypeError, KeyError):
        raise ConversationDenied("The saved processing plan is unavailable.") from None


def _require_runtime_coaching_revision(row: ConversationProcessingPlan) -> PlanManifest:
    """Refuse to show a saved plan whose pinned coaching revision is runtime-blocked."""

    value = manifest_for(row)
    from ac_platform.conversation_intelligence.coaching_validation_gate import (
        coaching_revision_runtime_block,
    )

    if block := coaching_revision_runtime_block(value.coaching_prompt_revision):
        raise ConversationDenied(block)
    return value


def acceptance_intent(row: ConversationProcessingPlan) -> dict[str, Any]:
    return {
        "plan_id": str(row.id),
        "plan_fingerprint": row.plan_sha256,
        "privacy_revision": PLAN_PRIVACY_REVISION,
        **actor_binding(actor_from_row(row)),
        "accepted": True,
    }


async def require_plan_consent(
    app: ConversationApplication,
    actor: ConversationActor,
    row: ConversationProcessingPlan,
    authority: ConversationAuthority,
) -> PlanManifest:
    now = await app.admit(actor)
    await app.get(actor, row.recording_id)
    recording = await app._recording(actor, row.recording_id)
    value = manifest_for(row)
    bundle = await authority.admit(app, actor)
    command = (
        await app.database.get(ConversationCommand, row.acceptance_command_id)
        if row.acceptance_command_id is not None
        else None
    )
    if (
        row.state not in {"active", "completed"}
        or not same_actor(row, actor)
        or row.generation != recording.generation
        or value.source_sha256 != recording.source_sha256
        or value.source_revision != recording.source_revision
        or not value.created_at_epoch <= int(now.timestamp()) < value.expires_at_epoch
        or command is None
        or command.action != "processing_plan_accepted"
        or (command.tenant_id, command.person_id, command.result_id)
        != (row.tenant_id, row.person_id, row.id)
        or command.intent_sha256 != content_hash(acceptance_intent(row))
    ):
        raise ConversationDenied("This processing plan needs current owner approval.")
    if bundle.digest != value.authority_sha256:
        # A fresh quote under another release could charge more: never continue
        # without the person's OK (orchestrator, 19 Oct 2026).
        raise PlanNeedsAcceptance("This analysis needs your OK to continue.")
    await validate_continuation_grant(app, actor, recording, value, now)
    return value


async def validate_continuation_grant(
    app: ConversationApplication,
    actor: ConversationActor,
    recording: ConversationRecording,
    value: PlanManifest,
    now: datetime,
) -> None:
    """Verify a fresh-plan manifest remains bound to its owner grant."""
    if value.continuation_grant_id is None:
        return
    if not isinstance(actor, ProcessingActor) or actor.processing_lease_id is None:
        raise ConversationDenied("This continuation plan requires its processing lease.")
    from ac_platform.conversation_intelligence.acquisition_models import (
        ConversationAcquisitionUsage,
        ConversationVisitorClaim,
    )
    from ac_platform.conversation_intelligence.guest_models import (
        ConversationGuestSubmission,
        ConversationProcessingContinuation,
    )

    grant = await app.database.get(ConversationProcessingContinuation, value.continuation_grant_id)
    usage = (
        None
        if grant is None
        else await app.database.get(ConversationAcquisitionUsage, grant.usage_id)
    )
    link = (
        None
        if grant is None
        else await app.database.get(
            ConversationGuestSubmission, (grant.tenant_id, grant.submission_id)
        )
    )
    claim = (
        None
        if usage is None or usage.visitor_id is None
        else await app.database.get(ConversationVisitorClaim, usage.visitor_id)
    )
    expected_owner_person_id = (
        usage.person_id
        if usage is not None and usage.visitor_id is None
        else claim.person_id
        if claim is not None
        else None
    )
    expected_owner_visitor_id = (
        usage.visitor_id
        if usage is not None and usage.visitor_id is not None and claim is None
        else None
    )
    if (
        grant is None
        or utc(grant.expires_at) <= now
        or grant.tenant_id != actor.tenant_id
        or grant.person_id != actor.person_id
        or grant.processing_lease_id != actor.processing_lease_id
        or grant.recording_id != recording.id
        or usage is None
        or usage.tenant_id != actor.tenant_id
        or usage.source_sha256 != recording.source_sha256
        or link is None
        or link.tenant_id != actor.tenant_id
        or link.person_id != actor.person_id
        or link.recording_id != recording.id
        or link.processing_lease_id != actor.processing_lease_id
        or link.usage_id != usage.id
        or link.source_sha256 != recording.source_sha256
        or grant.owner_person_id != expected_owner_person_id
        or grant.owner_visitor_id != expected_owner_visitor_id
        or grant.source_sha256 != recording.source_sha256
        or grant.source_revision != recording.source_revision
        or grant.generation != recording.generation
        or value.expires_at_epoch > int(utc(grant.expires_at).timestamp())
    ):
        raise ConversationDenied("This continuation plan is no longer authorized.")


def require_derived_input(value: PlanManifest, plan: ServicePlan) -> None:
    from ac_platform.conversation_intelligence.report_overview import stage_completion_limit

    if plan.checkpoint.stage == "C2":
        if plan.checkpoint.cache_key != value.transcription_cache_key:
            raise ConversationDenied("Transcription differs from the approved processing plan.")
        return
    if not isinstance(plan, StagePlan):
        raise ConversationDenied("The derived stage is unavailable.")
    approval = next(item for item in value.stages if item.stage == plan.checkpoint.stage)
    if (
        (plan.request.retry_of is not None and plan.request.retry_of != value.retry_of)
        or plan.request.provider != approval.provider_id
        or plan.request.model != approval.model_id
        or plan.request.max_input_chars != value.max_input_chars
        or plan.request.max_completion_tokens
        != stage_completion_limit(
            plan.checkpoint.stage,
            approval.max_completion_tokens,
            provider=approval.provider_id,
            model=approval.model_id,
            recipe=approval.recipe_revision,
        )
        or (plan.checkpoint.stage == "C4" and plan.request.chunk_index > approval.max_requests)
        or (
            plan.checkpoint.stage == "C4"
            and plan.request.fact_prompt_revision != value.fact_prompt_revision
        )
        or (
            plan.checkpoint.stage == "C5"
            and content_hash(plan.profile) != content_hash(value.profile)
        )
        or (
            plan.checkpoint.stage == "C5"
            and plan.request.coaching_prompt_revision != value.coaching_prompt_revision
        )
        or (plan.checkpoint.stage == "C5" and plan.request.report_language != value.report_language)
        or (
            plan.checkpoint.stage == "C5"
            and plan.request.qualitative_pack_sha256 != value.qualitative_pack_sha256
        )
        or (plan.checkpoint.stage == "C5" and plan.request.output_profile != value.output_profile)
    ):
        raise ConversationDenied("The derived request exceeds the accepted processing plan.")


async def require_stage_authorization(
    app: ConversationApplication,
    actor: ConversationActor,
    recording: ConversationRecording,
    quoted: ConversationQuote,
    quote: Quote,
    stage: ServicePlan,
    authority: ConversationAuthority | None,
) -> None:
    if authority is None:
        raise ConversationDenied("Approve this exact recording, provider, price and privacy quote.")
    link = await app.database.get(ConversationPlanStageAuthorization, quoted.id)
    row = None if link is None else await app.database.get(ConversationProcessingPlan, link.plan_id)
    if (
        link is None
        or row is None
        or row.recording_id != recording.id
        or (link.tenant_id, link.person_id) != (actor.tenant_id, actor.person_id)
        or link.quote_fingerprint != quote.fingerprint
        or link.cache_key != stage.checkpoint.cache_key
    ):
        raise ConversationDenied("Approve this exact quote or its bounded processing plan.")
    value = await require_plan_consent(app, actor, row, authority)
    require_derived_input(value, stage)


async def refuse_marked_rerun(database: AsyncSession, recording_id: UUID) -> None:
    """AUT-519 D7: no new provider call while a sensitive-segment mark is in force."""

    if await marks_in_force(database, recording_id=recording_id):
        raise ConversationConflict("This call cannot be processed again at the moment.")


class ConversationProcessingPlans:
    def __init__(
        self,
        app: ConversationApplication,
        authority: ConversationAuthority,
        storage: PrivateLocalRecordingStorage | None = None,
    ) -> None:
        self.app, self.db, self.authority, self.storage = app, app.database, authority, storage
        self.inference = ConversationInference(app, authority=authority)
        self.failure_diagnostic_code: str | None = None

    async def accounts_first(self, actor: ConversationActor) -> None:
        """Take the budget and the call's minutes for this transaction before its next entry in
        the company's log, as an AI step does that saves its answer: a call that starts or goes
        on and an AI step of the same company then pass each other. The call's own lease comes
        before this (``admit``); a second time changes nothing."""
        from ac_platform.conversation_intelligence.admission_lock import (
            take_accounts,
            take_shared_budget_lock,
        )
        from ac_platform.conversation_intelligence.provider_admin import (
            lock_provider_configuration,
        )

        await lock_provider_configuration(self.db, self.authority.operations_tenant_id, shared=True)
        scope = self.authority.current(utc(self.app.clock())).budget_scope_id
        await take_shared_budget_lock(self.db, scope)
        await take_accounts(self.db, actor, scope)

    async def _diagnosed_processing_call(self, phase: str, operation: Any) -> Any:
        """Capture a bounded phase/category code while preserving the original error."""

        try:
            return await operation()
        except (ConversationError, InferenceTaskError) as error:
            self.failure_diagnostic_code = _processing_failure_diagnostic(phase, error)
            raise

    async def _row(
        self, actor: ConversationActor, recording_id: UUID, identifier: UUID | None = None
    ) -> ConversationProcessingPlan:
        await self.app.get(actor, recording_id)
        query = select(ConversationProcessingPlan).where(
            ConversationProcessingPlan.recording_id == recording_id,
            ConversationProcessingPlan.tenant_id == actor.tenant_id,
            ConversationProcessingPlan.person_id == actor.person_id,
            ConversationProcessingPlan.erased_at.is_(None),
        )
        if identifier is not None:
            query = query.where(ConversationProcessingPlan.id == identifier)
        row = await self.db.scalar(
            query.order_by(ConversationProcessingPlan.created_at.desc()).limit(1).with_for_update()
        )
        if row is None:
            raise ConversationNotFound("No processing plan has been prepared for this call.")
        return row

    async def _automatic_c5_repair(
        self, value: PlanManifest, task: ConversationInferenceTask
    ) -> C5RepairIntent | None:
        """Authorize one repair from the accepted plan's explicit retry budget."""

        if (
            value.automatic_c5_repair_cost_paise is None
            or value.automatic_c5_repair_cost_paise != automatic_c5_repair_cost(value.stages[2])
            or planned_c5_requests(value.stages[2]) <= 1
        ):
            return None
        job = await self.db.get(Job, task.job_id)
        return None if job is None else c5_repair_intent(task, job)

    @staticmethod
    def view(
        row: ConversationProcessingPlan,
        *,
        include_report_options: bool = False,
    ) -> dict[str, Any]:
        value = manifest_for(row)
        account_profile_hold = (
            row.state == "active"
            and row.acceptance_command_id is not None
            and row.progress.get("failure_code") == "account_profile_required"
        )
        result = {
            "id": str(row.id),
            "recording_id": str(row.recording_id),
            "plan_fingerprint": row.plan_sha256,
            "privacy_revision": PLAN_PRIVACY_REVISION,
            "accepted": row.acceptance_command_id is not None,
            "state": "held" if account_profile_hold else row.state,
            "automatic_progression": True,
            "cost_label": plan_cost_label(value.max_cost_paise),
            "max_cost_paise": value.max_cost_paise,
            "automatic_c5_repair_cost_paise": value.automatic_c5_repair_cost_paise or 0,
            "max_entitlement_seconds": value.max_entitlement_seconds,
            "expires_at_epoch": value.expires_at_epoch,
            "stages": [
                {
                    "stage": item.stage,
                    "provider": item.provider_id,
                    "model": item.model_id,
                    "max_requests": (
                        item.max_requests
                        if item.stage == "C4"
                        else planned_c5_requests(item)
                        if item.stage == "C5"
                        else 1
                    ),
                    "privacy_revision": item.privacy_revision,
                    "privacy_notice": item.privacy_notice,
                }
                for item in value.stages
            ],
            "current_stage": row.progress.get("current_stage"),
            "report_ready": row.state == "completed" and bool(row.progress.get("report_run_id")),
            "report_run_id": row.progress.get("report_run_id"),
            "failure_code": (
                "account_profile_required"
                if account_profile_hold
                else row.progress.get("failure_code")
            ),
        }
        if include_report_options:
            result["report_language"] = value.report_language or "en"
            result["coaching_prompt_revision"] = value.coaching_prompt_revision
        return result

    @staticmethod
    async def latest_submission_view(
        database: AsyncSession,
        *,
        tenant_id: UUID,
        person_id: UUID,
        recording_id: UUID,
        processing_lease_id: UUID,
    ) -> dict[str, Any]:
        """Read the latest retained plan for an owner-verified submission."""

        row = await database.scalar(
            select(ConversationProcessingPlan)
            .where(
                ConversationProcessingPlan.recording_id == recording_id,
                ConversationProcessingPlan.tenant_id == tenant_id,
                ConversationProcessingPlan.person_id == person_id,
                ConversationProcessingPlan.processing_lease_id == processing_lease_id,
                ConversationProcessingPlan.erased_at.is_(None),
            )
            .order_by(ConversationProcessingPlan.created_at.desc())
            .limit(1)
        )
        if row is None:
            raise ConversationNotFound("No processing plan has been prepared for this call.")
        return ConversationProcessingPlans.view(row, include_report_options=True)

    async def get(self, actor: ConversationActor, recording_id: UUID) -> dict[str, Any]:
        return self.view(await self._row(actor, recording_id))

    async def quote(
        self,
        actor: ConversationActor,
        recording_id: UUID,
        *,
        key: str,
        continuation_grant_id: UUID | None = None,
        report_language: ReportLanguage | None = None,
        retry_of: UUID | None = None,
    ) -> dict[str, Any]:
        now = await self.app.admit(actor)
        await self.app.get(actor, recording_id)
        recording = await self.app._recording(actor, recording_id)
        await refuse_marked_rerun(self.db, recording.id)
        continuation_expires_at: datetime | None = None
        if continuation_grant_id is not None:
            from ac_platform.conversation_intelligence.guest_models import (
                ConversationProcessingContinuation,
            )

            grant = await self.db.get(ConversationProcessingContinuation, continuation_grant_id)
            if grant is None:
                raise ConversationDenied("This continuation grant is unavailable.")
            continuation_expires_at = utc(grant.expires_at)
        retry_task = None
        if retry_of is not None:
            from ac_platform.conversation_intelligence.safe_stage_retry import (
                require_retry_predecessor,
            )

            retry_task = await require_retry_predecessor(self.db, recording, retry_of, now=now)
        source = await self.inference.plan_transcription(
            recording,
            retry_of=retry_of if retry_task is not None and retry_task.stage == "C2" else None,
        )
        if retry_task is not None and retry_task.stage != "C2":
            retained_c2 = await self.db.scalar(
                select(ConversationInferenceTask)
                .where(
                    ConversationInferenceTask.recording_id == recording.id,
                    ConversationInferenceTask.generation == recording.generation,
                    ConversationInferenceTask.stage == "C2",
                    ConversationInferenceTask.state == "completed",
                    ConversationInferenceTask.erased_at.is_(None),
                )
                .order_by(ConversationInferenceTask.created_at.desc())
                .limit(1)
            )
            if retained_c2 is not None:
                retained_source = await self.inference.plan_task(recording, retained_c2)
                if not isinstance(retained_source, TranscriptionPlan):
                    raise ConversationConflict("The saved transcript is unavailable.")
                source = retained_source
        bundle, c2 = await self.authority.approval(self.app, actor, recording, source, now)
        command = {
            "recording_id": str(recording_id),
            **actor_binding(actor),
            "authority_sha256": bundle.digest,
        }
        if retry_of is not None:
            command["retry_of"] = str(retry_of)
        if report_language is not None:
            if not isinstance(report_language, str) or report_language not in {
                "en",
                "hi-Deva+en",
                "mr-Deva+en",
            }:
                raise ConversationDenied("Choose a supported report language.")
            command["report_language"] = report_language
        include_report_options = report_language is not None
        replay = await self.app._replay(actor, key, "processing_plan_quote", command)
        if replay is not None and replay.result_id is not None:
            replayed = await self._row(actor, recording_id, replay.result_id)
            _require_runtime_coaching_revision(replayed)
            return self.view(
                replayed,
                include_report_options=include_report_options,
            )
        active = await self.db.scalar(
            select(ConversationProcessingPlan).where(
                ConversationProcessingPlan.recording_id == recording_id,
                ConversationProcessingPlan.state == "active",
            )
        )
        if active is not None:
            _require_runtime_coaching_revision(active)
            return self.view(active, include_report_options=include_report_options)
        approvals: dict[str, StageApproval]
        if isinstance(actor, ProcessingActor):
            derived_approvals = {
                stage: self.authority.stage_approval(
                    bundle,
                    actor,
                    source_sha256=recording.source_sha256,
                    stage=stage,
                    configuration_sha256=c2.configuration_sha256,
                )
                for stage in ("C2", "C4", "C5")
            }
            if any(item is None for item in derived_approvals.values()):
                raise ConversationDenied(
                    "This call needs an approved transcription, facts and coaching route."
                )
            approvals = {
                stage: item for stage, item in derived_approvals.items() if item is not None
            }
        else:
            approvals = {
                item.stage: item
                for item in bundle.stages
                if (item.tenant_id, item.person_id, item.source_sha256)
                == (actor.tenant_id, actor.person_id, recording.source_sha256)
            }
        if set(approvals) != {"C2", "C4", "C5"}:
            raise ConversationDenied(
                "This call needs an approved transcription, facts and coaching route."
            )
        profile = await run_sync(load_report_profile)
        # A one-pass configuration's facts route says so by its recipe (one_pass.stage).
        one_pass = approvals["C4"].recipe_revision in ONE_PASS_RECIPES
        fact_recipe = approvals["C4"].recipe_revision if one_pass else FACT_RECIPE
        if one_pass and (
            (approvals["C4"].provider_id, approvals["C4"].model_id) not in ONE_PASS_ROUTES
        ):
            raise ConversationDenied("The approved route is not implemented for this plan.")
        for stage, task, recipe in (
            ("C4", "facts", fact_recipe),
            ("C5", "coaching", COACHING_RECIPE),
        ):
            item = approvals[stage]
            if (
                not (
                    _implemented_text_provider(stage, item.provider_id)
                    # The one-pass C4 request, on its own routes (checked above).
                    or (stage == "C4" and one_pass)
                )
                or item.max_completion_tokens < 256
                or source.duration_ms > item.max_source_duration_ms
            ):
                raise ConversationDenied("The approved route is not implemented for this plan.")
            await self.authority.validate_route(
                self.app,
                actor,
                item,
                bundle=bundle,
                task=task,
                provider=item.provider_id,
                model=item.model_id,
                recipe=recipe,
                profile_revision=str(profile["revision"]) if stage == "C5" else None,
                configuration_sha256=c2.configuration_sha256,
            )
        settings_row, analysis_settings = await latest_analysis_settings(
            self.db, self.authority.operations_tenant_id
        )
        coaching_prompt_revision = analysis_settings.c5_coaching_prompt_revision
        from ac_platform.conversation_intelligence.coaching_validation_gate import (
            coaching_revision_runtime_block,
        )

        if block := coaching_revision_runtime_block(coaching_prompt_revision):
            raise ConversationDenied(block)
        selected_language = report_language or analysis_settings.report_language_default
        if coaching_prompt_revision in {
            COACHING_PROMPT_V6,
            COACHING_PROMPT_V7,
            COACHING_PROMPT_V8,
        } and not supports_coaching_v6_route(approvals["C5"].provider_id, approvals["C5"].model_id):
            raise ConversationDenied(
                "Coaching v6 needs the approved Gemini 3.8 Flash or OpenAI C5 route. "
                "No plan or allowance has been created; use a supported C5 route before quoting."
            )
        if (
            coaching_prompt_revision in {COACHING_PROMPT_V3, COACHING_PROMPT_V10}
            and selected_language != "en"
        ):
            raise ConversationDenied(NON_ENGLISH_DENIED)
        qualitative_pack_sha256 = (
            (await run_sync(load_qualitative_pack_for_revision, coaching_prompt_revision)).sha256
            if coaching_prompt_revision
            in {
                COACHING_PROMPT_V4,
                COACHING_PROMPT_V5,
                COACHING_PROMPT_V6,
                COACHING_PROMPT_V7,
                COACHING_PROMPT_V8,
            }
            else None
        )
        c4, c5 = approvals["C4"], approvals["C5"]
        if one_pass:
            # One request over the whole call, at its sealed output bound (the analysis
            # settings' chunk caps are for fact chunks).
            c4 = c4.model_copy(update={"max_requests": 1})
        elif settings_row is not None:
            c4 = c4.model_copy(
                update={
                    "max_requests": min(c4.max_requests, analysis_settings.c4_max_requests),
                    "max_completion_tokens": min(
                        c4.max_completion_tokens, analysis_settings.c4_max_completion_tokens
                    ),
                }
            )
        if settings_row is not None:
            c5 = c5.model_copy(
                update={
                    "max_completion_tokens": min(
                        c5.max_completion_tokens, analysis_settings.c5_max_completion_tokens
                    ),
                }
            )
        # C1 has already charged the measured source audio. The remaining
        # provider plan needs zero additional user minutes, even when the last
        # authorized call consumed the account's entire allowance.
        maximum_seconds = 0
        maximum_cost = maximum_plan_cost_with_repair((c2, c4, c5))
        repair_cost = automatic_c5_repair_cost(c5)
        if maximum_cost:
            budget_row = await self.db.get(ConversationBudgetAccount, bundle.budget_scope_id)
            if budget_row is None:
                raise ConversationConflict("The provider budget cannot cover this complete plan.")
            budget = BudgetAccount.from_dict(budget_row.snapshot)
            limits = await budget_limits(
                self.db,
                scope_id=bundle.budget_scope_id,
                sealed_ceiling_paise=bundle.budget_cap_paise,
                budget=budget,
                now=now,
            )
            effective_cap = min(limits.cap_paise, limits.ceiling_paise)
            if maximum_cost > effective_cap:
                raise ConversationDenied("The complete plan exceeds the effective provider budget.")
            if limits.available_paise(budget) < maximum_cost:
                raise ConversationConflict("The provider budget cannot cover this complete plan.")
        minutes = await self.db.get(
            ConversationMinuteAccount, (recording.tenant_id, recording.person_id)
        )
        if (
            minutes is None
            or MinuteAccount.from_dict(minutes.snapshot).available_seconds < maximum_seconds
        ):
            raise ConversationConflict(
                "The approved allowance cannot cover this bounded processing plan."
            )
        try:
            value = PlanManifest(
                schema_id="ac.sales-xray.processing-plan/1",
                recording_id=recording_id,
                tenant_id=recording.tenant_id,
                person_id=recording.person_id,
                **actor_columns(actor),
                continuation_grant_id=continuation_grant_id,
                retry_of=retry_of,
                generation=recording.generation,
                source_sha256=recording.source_sha256,
                source_revision=recording.source_revision,
                authority_sha256=bundle.digest,
                transcription_cache_key=source.checkpoint.cache_key,
                duration_ms=source.duration_ms,
                stages=(c2, c4, c5),
                profile=profile,
                fact_prompt_revision=(
                    # coaching-v10 (long-call depth) asks its recipe's depth facts for a
                    # call of 5 minutes or more; a shorter call's request stays v1's.
                    ONE_PASS_DEPTH_PROMPT_BY_RECIPE[fact_recipe]
                    if one_pass
                    and coaching_prompt_revision == COACHING_PROMPT_V10
                    and fact_recipe in ONE_PASS_DEPTH_PROMPT_BY_RECIPE
                    and source.duration_ms >= COACHING_V10_MEDIUM_MS
                    else ONE_PASS_PROMPT_BY_RECIPE[fact_recipe]
                    if one_pass
                    else FACT_PROMPT_COMPACT
                ),
                coaching_prompt_revision=coaching_prompt_revision,
                report_language=(
                    selected_language
                    if coaching_prompt_revision
                    in {
                        COACHING_PROMPT_V4,
                        COACHING_PROMPT_V5,
                        COACHING_PROMPT_V6,
                        COACHING_PROMPT_V7,
                        COACHING_PROMPT_V8,
                    }
                    or report_language is not None
                    else None
                ),
                qualitative_pack_sha256=qualitative_pack_sha256,
                created_at_epoch=int(now.timestamp()),
                expires_at_epoch=plan_expires_at_epoch(
                    int(now.timestamp()),
                    bundle.expires_at_epoch,
                    *(item.expires_at_epoch for item in approvals.values()),
                    *(
                        [int(continuation_expires_at.timestamp())]
                        if continuation_expires_at is not None
                        else []
                    ),
                ),
                max_entitlement_seconds=maximum_seconds,
                max_cost_paise=maximum_cost,
                automatic_c5_repair_cost_paise=(
                    repair_cost if planned_c5_requests(c5) > 1 else None
                ),
                analysis_settings_revision=None if settings_row is None else settings_row.revision,
                output_profile=analysis_settings.c5_output_profile,
            )
        except ValueError:
            raise ConversationDenied("The complete processing plan is not approved.") from None
        await validate_continuation_grant(self.app, actor, recording, value, now)
        row = ConversationProcessingPlan(
            id=uuid4(),
            tenant_id=recording.tenant_id,
            person_id=recording.person_id,
            recording_id=recording_id,
            **actor_columns(actor),
            generation=recording.generation,
            plan_sha256=content_hash(value.as_dict()),
            manifest=value.as_dict(),
            state="quoted",
            progress={},
            created_at=now,
            expires_at=datetime.fromtimestamp(value.expires_at_epoch, UTC),
            next_check_at=now,
        )
        self.db.add(row)
        await self.db.flush()
        await self.app._receipt(actor, key, "processing_plan_quote", command, row.id, now)
        return self.view(row, include_report_options=include_report_options)

    async def accept(
        self, actor: ConversationActor, recording_id: UUID, payload: PlanAcceptance, *, key: str
    ) -> dict[str, Any]:
        now = await self.app.admit(actor)
        await self.authority.require_execution_enabled(self.app)
        row = await self._row(actor, recording_id, payload.plan_id)
        value = manifest_for(row)
        from ac_platform.conversation_intelligence.coaching_validation_gate import (
            coaching_revision_runtime_block,
        )

        if block := coaching_revision_runtime_block(value.coaching_prompt_revision):
            raise ConversationDenied(block)
        recording = await self.app._recording(actor, recording_id)
        await refuse_marked_rerun(self.db, recording.id)
        await validate_continuation_grant(self.app, actor, recording, value, now)
        bundle = await self.authority.admit(self.app, actor)
        if (
            payload.accepted is not True
            or payload.plan_fingerprint != row.plan_sha256
            or not same_actor(row, actor)
            or bundle.digest != value.authority_sha256
            or int(now.timestamp()) >= value.expires_at_epoch
            or row.state not in {"quoted", "active", "completed"}
        ):
            raise ConversationDenied("Approve the current displayed processing plan.")
        other = await self.db.scalar(
            select(ConversationProcessingPlan.id).where(
                ConversationProcessingPlan.recording_id == recording_id,
                ConversationProcessingPlan.state == "active",
                ConversationProcessingPlan.id != row.id,
            )
        )
        if other is not None:
            raise ConversationConflict("This call already has an active processing plan.")
        intent = acceptance_intent(row)
        await self.app._replay(actor, key, "processing_plan_accepted", intent)
        if row.acceptance_command_id is None:
            # The append-only command is the actual owner click. Derived quotes
            # link to it; no per-stage ConversationQuoteAcceptance is invented.
            await self.accounts_first(actor)
            await self.app._receipt(actor, key, "processing_plan_accepted", intent, row.id, now)
            receipt = await self.app._replay(actor, key, "processing_plan_accepted", intent)
            assert receipt is not None
            row.acceptance_command_id, row.state = receipt.id, "active"
            await self.db.flush()
        # A second click reuses the one original acceptance command. Its new
        # request key cannot manufacture another consent event or reservation.
        if row.state == "active":
            await self.advance(actor, row)
            from ac_platform.conversation_intelligence.stage_handoff import notify_work

            await notify_work(self.db)
        await ReportMinutes(self.db).release_plan(row)
        return self.view(row)

    async def _enqueue(
        self,
        actor: ConversationActor,
        row: ConversationProcessingPlan,
        value: PlanManifest,
        request: StageRequest | None,
    ) -> ConversationInferenceTask:
        recording = await self.app._recording(actor, row.recording_id)
        saved_c2 = None
        if request is None:
            saved_c2 = await self.db.scalar(
                select(ConversationInferenceTask).where(
                    ConversationInferenceTask.recording_id == recording.id,
                    ConversationInferenceTask.cache_key == value.transcription_cache_key,
                )
            )
        stage = (
            await self.inference.plan_task(recording, saved_c2)
            if saved_c2 is not None
            else await self.inference.plan_transcription(recording)
            if request is None
            else await ReportingPipeline(self.inference).plan(recording, request)
        )
        retry_of = None
        if value.retry_of is not None:
            from ac_platform.conversation_intelligence.safe_stage_retry import base_cache_key

            original = await self.db.get(ConversationInferenceTask, value.retry_of)
            if original is None or original.intent is None:
                raise ConversationConflict("The retry predecessor is unavailable.")
            if base_cache_key(original.intent["checkpoint"]) == stage.checkpoint.cache_key:
                retry_of = value.retry_of
                if request is None:
                    stage = await self.inference.plan_transcription(recording, retry_of=retry_of)
                else:
                    request = request.model_copy(update={"retry_of": retry_of})
                    stage = await ReportingPipeline(self.inference).plan(recording, request)
        if request is None:
            from ac_platform.conversation_intelligence.safe_stage_retry import predecessor_id

            retry_of = predecessor_id(stage.checkpoint.as_dict())
        require_derived_input(value, stage)
        selected_configuration_sha256 = next(
            item.configuration_sha256
            for item in value.stages
            if item.stage == stage.checkpoint.stage
        )
        bundle, stage_approval = await self._diagnosed_processing_call(
            "approval_evaluation",
            lambda: self.authority.approval(
                self.app,
                actor,
                recording,
                stage,
                utc(self.app.clock()),
                configuration_sha256=selected_configuration_sha256,
            ),
        )
        existing = await self.db.scalar(
            select(ConversationInferenceTask).where(
                ConversationInferenceTask.recording_id == row.recording_id,
                ConversationInferenceTask.cache_key == stage.checkpoint.cache_key,
            )
        )
        if retry_of is None:
            from ac_platform.conversation_intelligence.safe_stage_retry import finished_retry

            existing = await finished_retry(self.db, existing)
        if existing is not None:
            if existing.erased_at is not None or existing.generation != row.generation:
                raise ConversationConflict("The saved stage is no longer reusable.")
            # The coordinator must observe terminal tasks to publish their
            # exact hold or select the separately authorized bounded C5 repair.
            # Returning the retained task here never dispatches it again;
            # fresh stage requests are fenced by inference.request_stage.
            if existing.state == "completed":
                if existing.checkpoint_id is None:
                    raise ConversationConflict("The saved stage checkpoint is unavailable.")
                pipeline = ReportingPipeline(self.inference)
                checkpoint, _ = await pipeline.checkpoint(
                    recording, existing.checkpoint_id, existing.stage
                )
                await pipeline.provider_task(recording, checkpoint)
            return existing
        if stage.checkpoint.stage == "C2" and self.storage is not None:
            if not isinstance(stage, TranscriptionPlan):
                raise ConversationConflict("The saved transcription plan is unavailable.")
            from ac_platform.conversation_intelligence.retained_c2_recovery import (
                RetainedC2ReuseService,
            )

            await self.accounts_first(actor)
            reused = await RetainedC2ReuseService(
                self.app,
                self.authority,
                self.storage,
            ).reuse(
                actor,
                row,
                value,
                recording,
                stage,
                stage_approval,
                budget_scope_id=bundle.budget_scope_id,
                authorization_ref=self.authority.authorization_ref(bundle, stage_approval),
                key=f"run:{row.id}:{stage.checkpoint.cache_key}",
                now=utc(self.app.clock()),
            )
            if reused is not None:
                return reused
        key = f"plan:{row.id}:{stage.checkpoint.cache_key}"
        quote_view = await self._diagnosed_processing_call(
            "quote_usage_reservation",
            lambda: self.authority.issue(
                self.app,
                actor,
                row.recording_id,
                key=key,
                request=request,
                retry_of=retry_of if request is None else None,
            ),
        )
        quote_id = UUID(quote_view["id"])
        link = await self.db.get(ConversationPlanStageAuthorization, quote_id)
        if link is None:
            self.db.add(
                ConversationPlanStageAuthorization(
                    quote_id=quote_id,
                    plan_id=row.id,
                    tenant_id=row.tenant_id,
                    person_id=row.person_id,
                    quote_fingerprint=quote_view["quote_fingerprint"],
                    cache_key=stage.checkpoint.cache_key,
                    created_at=utc(self.app.clock()),
                )
            )
            await self.db.flush()
        run = await self._diagnosed_processing_call(
            "request_stage",
            lambda: self.inference.request_stage(
                actor,
                row.recording_id,
                quote_id,
                key=f"run:{row.id}:{stage.checkpoint.cache_key}",
                request=request,
                retry_of=retry_of if request is None else None,
            ),
        )
        task = await self.db.get(ConversationInferenceTask, UUID(run["id"]))
        assert task is not None
        return task

    async def _account_profile_hold_stage(
        self,
        row: ConversationProcessingPlan,
        tasks: list[ConversationInferenceTask],
    ) -> str | None:
        """Identify a selected plan task held before its external effect began."""

        for task in tasks:
            if (
                task.state != "queued"
                or task.erased_at is not None
                or task.tenant_id != row.tenant_id
                or task.person_id != row.person_id
                or task.recording_id != row.recording_id
                or task.generation != row.generation
            ):
                continue
            job = await self.db.get(Job, task.job_id)
            if (
                job is not None
                and job.tenant_id == row.tenant_id
                and job.kind == INFERENCE_JOB
                and job.external_side_effect
                and job.payload == {"schema": 1, "run_id": str(task.run_id)}
                and job.dispatch_started_at is None
                and job.delivery_ambiguous_at is None
                and job.provider_receipt is None
                and is_account_profile_hold(job)
            ):
                return task.stage
        return None

    async def _speaker_roles_for_c5(
        self,
        row: ConversationProcessingPlan,
        recording: ConversationRecording,
        transcript: dict[str, Any],
        revision: str,
    ) -> dict[str, Any] | None:
        from ac_platform.conversation_intelligence import reports

        if revision not in reports.SPEAKER_ROLE_PROMPT_REVISIONS:
            return None
        if row.speaker_roles is None and row.progress.get("speaker_roles_frozen") is not True:
            # Callers hold the plan lock. Even a null fallback is frozen;
            # a confirmation committed later belongs to a new plan.
            owner = await _customer_person_id(self.db, recording, now=utc(self.app.clock()))
            person = None if owner is None else await self.db.get(Person, owner)
            choice = (
                await self.db.scalar(
                    select(ConversationSpeakerMapRevision)
                    .join(ConversationGuestSubmission)
                    .where(
                        ConversationGuestSubmission.recording_id == recording.id,
                        ConversationGuestSubmission.tenant_id == recording.tenant_id,
                        ConversationGuestSubmission.person_id == recording.person_id,
                        ConversationGuestSubmission.source_sha256 == recording.source_sha256,
                        ConversationGuestSubmission.processing_lease_id == row.processing_lease_id,
                        ConversationSpeakerMapRevision.actor_person_id == owner,
                    )
                    .order_by(ConversationSpeakerMapRevision.revision.desc())
                    .limit(1)
                )
                if owner is not None
                else None
            )
            try:
                visible_transcript = withhold(
                    transcript,
                    await withheld_plan_for(
                        self.db,
                        recording_id=recording.id,
                        served_revisions=[transcript["revision"]],
                    ),
                )
                resolved = resolve_speaker_map(
                    visible_transcript,
                    account_holder_name=_resolved_name(person) if person is not None else None,
                    user_revision=None
                    if choice is None
                    else cast(
                        SpeakerMapRevision,
                        {
                            "revision": choice.revision,
                            "transcript_revision": choice.transcript_revision,
                            "speakers": choice.speakers,
                        },
                    ),
                )
                if resolved["diagnostics"]:
                    _LOGGER.warning("speaker_roles_source_invalid")
                row.speaker_roles = validate_speaker_roles(
                    project_speaker_roles(resolved), transcript
                )
            except (KeyError, TypeError, ValueError):
                _LOGGER.warning("speaker_roles_snapshot_invalid")
            row.progress = {**row.progress, "speaker_roles_frozen": True}
        if row.speaker_roles is None:
            return None
        try:
            return validate_speaker_roles(row.speaker_roles, transcript)
        except ValueError:
            _LOGGER.warning("speaker_roles_snapshot_invalid")
            return None

    async def _one_pass_roles(
        self,
        recording: ConversationRecording,
        tasks: list[ConversationInferenceTask],
        transcript: dict[str, Any],
    ) -> dict[str, str] | None:
        """The speakers the call's one-pass read (its single C4 request) named, by speaker
        id, or None when the call's facts came another way or the read can't be checked."""
        from ac_platform.call_data import extraction
        from ac_platform.one_pass import plan_publish

        chunks = [task for task in tasks if task.stage == "C4"]
        if len(chunks) != 1 or chunks[0].checkpoint_id is None or self.storage is None:
            return None
        checkpoint_id = chunks[0].checkpoint_id
        read = await self.db.run_sync(
            lambda session: plan_publish.chunk_read(
                session.connection(), recording_id=recording.id, checkpoint_id=checkpoint_id
            )
        )
        if read is None:
            return None
        storage = self.storage
        answer = await run_sync(lambda: plan_publish.answer_from(storage, read))
        if not isinstance(answer, Mapping):
            return None
        roles = extraction.parse_roles(
            answer.get("call_data"), extraction.segments_from_transcript(transcript)
        )
        return roles or None

    async def _auto_label_speakers(
        self,
        row: ConversationProcessingPlan,
        recording: ConversationRecording,
        transcript: dict[str, Any],
        tasks: list[ConversationInferenceTask],
    ) -> None:
        """Automatic speaker labels before the report (owner, 11 Dec 2026: "Get the speaker
        right"; ``speaker_auto``): once per plan, when nobody has chosen this call's
        speakers yet and the words and the one-pass read agree, the call's first speaker
        revision is saved for its owner (``source: auto``, audited as the system), so the
        report's speakers card does not ask. Optional: any doubt or failure leaves the call
        as before, and a call transcribed in parts is never labelled (its speakers across
        parts are joined on words, not voices; 11 Dec 2026)."""
        from ac_platform.audit.service import AuditRepository
        from ac_platform.conversation_intelligence import speaker_auto

        # Once, on the step that first enqueues C5: later steps already read "C5" (the
        # plan rebuilds its progress each step, so a flag of its own would not last).
        if row.progress.get("current_stage") == "C5":
            return
        try:
            submission = await self.db.scalar(
                select(ConversationGuestSubmission)
                .where(
                    ConversationGuestSubmission.recording_id == recording.id,
                    ConversationGuestSubmission.tenant_id == recording.tenant_id,
                    ConversationGuestSubmission.person_id == recording.person_id,
                    ConversationGuestSubmission.source_sha256 == recording.source_sha256,
                    ConversationGuestSubmission.processing_lease_id == row.processing_lease_id,
                )
                .limit(1)
            )
            if submission is None:
                return
            chosen = await self.db.scalar(
                select(ConversationSpeakerMapRevision.id)
                .where(
                    ConversationSpeakerMapRevision.tenant_id == submission.tenant_id,
                    ConversationSpeakerMapRevision.submission_id == submission.submission_id,
                )
                .limit(1)
            )
            now = utc(self.app.clock())
            owner = await _customer_person_id(self.db, recording, now=now)
            if chosen is not None or owner is None:
                return
            person = await self.db.get(Person, owner)
            visible = withhold(
                transcript,
                await withheld_plan_for(
                    self.db, recording_id=recording.id, served_revisions=[transcript["revision"]]
                ),
            )
            predicted = predict_speaker_map(
                visible,
                account_holder_name=_resolved_name(person) if person is not None else None,
            )
            labelled = speaker_auto.auto_decisions(
                predicted,
                await self._one_pass_roles(recording, tasks, visible),
                own_call=submission.capture_source in speaker_auto.OWN_CALL_SOURCES,
                joined_parts=speaker_auto.joined_from_parts(transcript),
            )
            if labelled is None:
                return
            decisions, basis = labelled
            async with self.db.begin_nested():
                self.db.add(
                    ConversationSpeakerMapRevision(
                        id=uuid4(),
                        tenant_id=submission.tenant_id,
                        submission_id=submission.submission_id,
                        revision=1,
                        transcript_revision=str(visible["revision"]),
                        speakers=decisions,
                        actor_person_id=owner,
                        created_at=now,
                    )
                )
                await self.db.flush()
                await AuditRepository(self.db).append(
                    tenant_id=submission.tenant_id,
                    actor_person_id=None,
                    actor_type="system",
                    action="conversation.speaker_map_auto_labelled",
                    resource_type="conversation_submission",
                    resource_id=submission.submission_id,
                    payload={"new_revision": 1, "basis": basis},
                    now=now,
                )
        except Exception:  # optional labels never hold a report
            _LOGGER.warning("speaker_auto_label_skipped")

    async def _hold_for_call_level(
        self,
        row: ConversationProcessingPlan,
        call: call_ai_store.CallLevel,
        stage: str,
        tasks: list[ConversationInferenceTask],
        reason: str = "level",
    ) -> None:
        """Stop the call before ``stage``: held with the level's or the short-call rule's
        code, recorded once with why.

        Holding releases the call's minutes as for any stopped call (minutes follow a
        delivered report), and "Get full report" prepares a fresh plan that reuses the
        saved transcript."""
        row.state = "held"
        row.progress = {
            **_retained_progress(row),
            "stage_run_ids": [str(task.run_id) for task in tasks],
            "current_stage": stage,
            "failure_code": call_ai_policy.SKIP_CODES[call.effective]
            if reason == "level"
            else call_ai_policy.SHORT_CODES[reason],
            "ai_level": call.level,
            "ai_level_source": call.source,
            "ai_skip_reason": reason,
        }
        await call_ai_store.record_skip(
            self.db,
            tenant_id=row.tenant_id,
            recording_id=row.recording_id,
            plan_id=row.id,
            call=call,
            stage=stage,
            now=utc(self.app.clock()),
            reason=reason,
        )

    async def advance(self, actor: ConversationActor, row: ConversationProcessingPlan) -> None:
        from ac_platform.conversation_intelligence.report_overview import stage_completion_limit

        value = await require_plan_consent(self.app, actor, row, self.authority)
        if row.state != "active":
            return
        from ac_platform.conversation_intelligence.coaching_validation_gate import (
            coaching_revision_runtime_block,
        )

        if block := coaching_revision_runtime_block(value.coaching_prompt_revision):
            raise ConversationDenied(block)
        # AI on calls (owner, 21 Oct 2026): the seller's level decides how far this
        # call goes, read again before each paid stage. Off: no transcription. Data
        # only: the transcript (the call data engine reads it for the CRM), no facts
        # or coaching stages.
        call_level = await call_ai_store.level_for_call(self.db, row.tenant_id, row.recording_id)
        if call_level.skipped_from == "C2":
            await self._hold_for_call_level(row, call_level, "C2", [])
            return
        # Inspect the exact canonical task each time. A crash between polling
        # and enqueue cannot duplicate its immutable cache key or reservation.
        c2 = await self._enqueue(actor, row, value, None)
        tasks = [c2]
        current = "C2"
        repair_progress: dict[str, Any] | None = None
        if c2.state == "completed" and c2.checkpoint_id is not None:
            if call_level.skipped_from == "C4":
                await self._hold_for_call_level(row, call_level, "C4", tasks)
                return
            c4 = value.stages[1]
            first_request = StageRequest(
                stage="C4",
                transcript_checkpoint_id=c2.checkpoint_id,
                provider=c4.provider_id,
                model=c4.model_id,
                fact_prompt_revision=value.fact_prompt_revision,
                max_input_chars=value.max_input_chars,
                max_completion_tokens=stage_completion_limit(
                    "C4",
                    c4.max_completion_tokens,
                    provider=c4.provider_id,
                    model=c4.model_id,
                    recipe=c4.recipe_revision,
                ),
            )
            recording = await self.app._recording(actor, row.recording_id)
            first_plan = await ReportingPipeline(self.inference).plan(recording, first_request)
            # Short calls (owner, 21 Oct 2026): in an organisation, a call under a minute
            # or with no conversation keeps its transcript and the call data engine's lead
            # details only, unless it is a release check or someone asked for its full
            # report. Nothing is paid for until the next stage is enqueued. A short call
            # with real two-way dialogue runs in full as it arrives unless its organisation
            # chose to hold short calls (owner, 11 Dec 2026: "It must be AUTOMATED").
            if (
                call_level.source not in {"canary", "upgrade"}
                and call_ai_policy.short_rule_applies(getattr(self.authority, "environment", None))
                and (
                    short := call_ai_policy.hold_reason(
                        first_plan.transcript, call_level.short_calls
                    )
                )
                and await call_ai_store.in_organisation(self.db, row.tenant_id)
            ):
                await self._hold_for_call_level(row, call_level, "C4", tasks, reason=short)
                if short == "no_conversation":
                    # A voicemail is not a connected call (B07, 10 Dec 2026): its lead call
                    # reads not connected on Home. The phone's report stays as it is.
                    from ac_platform.lead_desk.call_evidence import held_no_conversation

                    await held_no_conversation(
                        self.db,
                        tenant_id=row.tenant_id,
                        recording_id=row.recording_id,
                        transcript=first_plan.transcript,
                        now=utc(self.app.clock()),
                    )
                return
            count = first_plan.prepared.chunk_count
            if count is None or count > c4.max_requests:
                raise ConversationDenied(
                    "The transcript exceeds the accepted fact-processing allowance."
                )
            current = "C4"
            facts = []
            for index in range(1, count + 1):
                task = await self._enqueue(
                    actor, row, value, first_request.model_copy(update={"chunk_index": index})
                )
                tasks.append(task)
                if task.state != "completed" or task.checkpoint_id is None:
                    break
                facts.append(task.checkpoint_id)
            if len(facts) == count:
                if row.progress.get("current_stage") != "C5":
                    # The labels write to the log; the report's own reservation comes after.
                    await self.accounts_first(actor)
                await self._auto_label_speakers(row, recording, first_plan.transcript, tasks)
                c5 = value.stages[2]
                current = "C5"
                c5_request = StageRequest(
                    stage="C5",
                    transcript_checkpoint_id=c2.checkpoint_id,
                    fact_checkpoint_ids=tuple(facts),
                    provider=c5.provider_id,
                    model=c5.model_id,
                    max_input_chars=value.max_input_chars,
                    max_completion_tokens=stage_completion_limit(
                        "C5",
                        c5.max_completion_tokens,
                        provider=c5.provider_id,
                        model=c5.model_id,
                    ),
                    output_profile=value.output_profile,
                    profile=value.profile,
                    coaching_prompt_revision=value.coaching_prompt_revision,
                    report_language=value.report_language,
                    qualitative_pack_sha256=value.qualitative_pack_sha256,
                    speaker_roles=await self._speaker_roles_for_c5(
                        row, recording, first_plan.transcript, value.coaching_prompt_revision
                    ),
                )
                judge = await self._enqueue(
                    actor,
                    row,
                    value,
                    c5_request,
                )
                if judge.state == "uncertain":
                    repair = await self._automatic_c5_repair(value, judge)
                    if repair is not None:
                        repair_progress = {
                            "attempt": repair.attempt,
                            "failure_code": repair.failure_code,
                            "original_run_id": str(repair.original_run_id),
                            "original_response_sha256": repair.original_response_sha256,
                        }
                        judge = await self._enqueue(
                            actor,
                            row,
                            value,
                            c5_request.model_copy(update={"repair": repair}),
                        )
                        repair_progress.update({"run_id": str(judge.run_id), "state": judge.state})
                tasks.append(judge)
                if judge.state == "completed":
                    report = await self.db.scalar(
                        select(ConversationReportDraft).where(
                            ConversationReportDraft.run_id == judge.run_id,
                            ConversationReportDraft.recording_id == row.recording_id,
                            ConversationReportDraft.erased_at.is_(None),
                        )
                    )
                    if report is None:
                        raise ConversationConflict("The completed coaching report is unavailable.")
                    row.state = "completed"
                    row.progress = {
                        **_retained_progress(row),
                        "stage_run_ids": [str(task.run_id) for task in tasks],
                        "current_stage": "C6",
                        "report_run_id": str(judge.run_id),
                    }
                    if repair_progress is not None:
                        row.progress["c5_repair"] = repair_progress
                    return
        profile_hold_stage = await self._account_profile_hold_stage(row, tasks)
        if profile_hold_stage is not None:
            row.progress = {
                **_retained_progress(row),
                "stage_run_ids": [str(task.run_id) for task in tasks],
                "current_stage": profile_hold_stage,
                "failure_code": "account_profile_required",
            }
            row.next_check_at = min(
                utc(row.expires_at), utc(self.app.clock()) + timedelta(seconds=2)
            )
            return
        bad = next(
            (item for item in tasks if item.state in {"failed", "uncertain", "cancelled"}), None
        )
        if bad is not None:
            row.state = "held"
            row.progress = {
                **_retained_progress(row),
                "stage_run_ids": [str(task.run_id) for task in tasks],
                "current_stage": bad.stage,
                "failure_code": f"stage_{bad.state}",
            }
        else:
            row.progress = {
                **_retained_progress(row),
                "stage_run_ids": [str(task.run_id) for task in tasks],
                "current_stage": current,
            }
        if repair_progress is not None:
            row.progress["c5_repair"] = repair_progress
        row.next_check_at = min(utc(row.expires_at), utc(self.app.clock()) + timedelta(seconds=2))


def due_plan_statement(
    tenant_ranks: Mapping[UUID, int] | None = None,
) -> Select[tuple[ConversationProcessingPlan]]:
    """The next plan to check: round-robin by organisation, then next_check_at.

    Every active plan is due again two seconds after its check, so ordering by
    next_check_at alone let one organisation's bulk import take nearly every
    check, and each paid stage waits for its plan's check before it is queued.
    """

    order: list[Any] = [ConversationProcessingPlan.next_check_at]
    turn = turn_order(ConversationProcessingPlan.tenant_id, tenant_ranks)
    if turn is not None:
        order.insert(0, turn)
    return (
        select(ConversationProcessingPlan)
        .where(
            ConversationProcessingPlan.state.in_(("active", "quoted")),
            or_(
                ConversationProcessingPlan.expires_at <= func.clock_timestamp(),
                (
                    (ConversationProcessingPlan.state == "active")
                    & (ConversationProcessingPlan.next_check_at <= func.clock_timestamp())
                ),
            ),
            ConversationProcessingPlan.erased_at.is_(None),
        )
        .order_by(*order)
        .limit(1)
    )


def _note_ended(row: ConversationProcessingPlan) -> None:
    """One line for a plan with no further step: its id, state and stable code."""
    _LOGGER.info(
        "conversation_plan_ended plan_id=%s state=%s code=%s",
        row.id,
        row.state,
        row.progress.get("failure_code"),
    )


class ProcessingPlanScheduler:
    """Bounded database-driven coordinator; no browser or provider credentials."""

    def __init__(
        self,
        sessions: async_sessionmaker[AsyncSession],
        authority: ConversationAuthority,
        storage: PrivateLocalRecordingStorage | None = None,
    ) -> None:
        self.sessions, self.authority, self.storage = sessions, authority, storage
        # Shared by every provider consumer: organisations take turns.
        self.tenant_turns = TenantTurns()

    async def step(self) -> bool:
        async with self.sessions() as db, db.begin():
            recovery = await RecoveryStateRepository(db).require_ready(lock=True, shared_lock=True)
            from ac_platform.conversation_intelligence.released_run_recovery import (
                stop_released_run,
            )

            if await ReportMinutes(db).settle_terminal_plan():
                return True
            if await ReportMinutes(db).release_failed_local():
                return True
            if await stop_released_run(db, generation=recovery.generation):
                return True
            if await ReportMinutes(db).release_expired_source():
                return True
            candidate = await db.scalar(due_plan_statement(self.tenant_turns.ranks()))
            if candidate is None:
                return False
            self.tenant_turns.served(candidate.tenant_id)
            identifier, recording_id = candidate.id, candidate.recording_id
            # Expiry owns the terminal transition even when execution admission
            # can no longer succeed (expired lease, permission or retention).
            now = await db.scalar(select(func.clock_timestamp()))
            assert now is not None
            if utc(candidate.expires_at) <= utc(now):
                row = await db.scalar(
                    select(ConversationProcessingPlan)
                    .where(ConversationProcessingPlan.id == identifier)
                    .with_for_update(skip_locked=True)
                    .execution_options(populate_existing=True)
                )
                if row is None or row.state not in {"active", "quoted"}:
                    return False
                row.state = "held"
                row.progress = {
                    **_retained_progress(row),
                    "failure_code": "processing_budget_expired",
                }
                await ReportMinutes(db).release_plan(row)
                if row.processing_lease_id is not None and row.state in {"held", "cancelled"}:
                    row.progress = {**row.progress, "minute_outcome_checked": True}
                _note_ended(row)
                return True
            actor = actor_from_row(candidate)
            plans: ConversationProcessingPlans | None = None
            try:
                async with db.begin_nested():
                    app = ConversationApplication(db)
                    await app.admit(actor)
                    await app.get(actor, recording_id)
                    row = await db.scalar(
                        select(ConversationProcessingPlan)
                        .where(
                            ConversationProcessingPlan.id == identifier,
                        )
                        .with_for_update(skip_locked=True)
                        .execution_options(populate_existing=True)
                    )
                    if row is None or row.state != "active":
                        return False
                    plans = ConversationProcessingPlans(app, self.authority, self.storage)
                    # An individual coordinator pass must also be bounded; a
                    # hung local planning step cannot occupy this worker forever.
                    async with asyncio.timeout(30):
                        await plans.advance(actor, row)
                    if COORDINATOR_TRIES in row.progress:
                        row.progress = {
                            name: value
                            for name, value in row.progress.items()
                            if name != COORDINATOR_TRIES
                        }
                    await ReportMinutes(db).release_plan(row)
                    if row.processing_lease_id is not None and row.state in {"held", "cancelled"}:
                        row.progress = {**row.progress, "minute_outcome_checked": True}
                    if row.state != "active":
                        _note_ended(row)
            except BudgetCapReached:
                # Out of AI budget (owner, 19 Oct 2026): the call waits instead of being
                # held, rechecked every minute until its plan expires, and continues by
                # itself once the cap is raised or open holds settle.
                row = await db.get(
                    ConversationProcessingPlan,
                    identifier,
                    with_for_update=True,
                    populate_existing=True,
                )
                if row is not None and row.state == "active":
                    row.progress = {**_retained_progress(row), "failure_code": BUDGET_WAIT_CODE}
                    row.next_check_at = min(utc(row.expires_at), utc(now) + BUDGET_RECHECK)
                return True
            except Exception as error:
                # Roll back partial enqueue/quote work, retain the accepted
                # intent and a content-free hold. Never retry an uncertain call.
                row = await db.get(
                    ConversationProcessingPlan,
                    identifier,
                    with_for_update=True,
                    populate_existing=True,
                )
                tries = row.progress.get(COORDINATOR_TRIES, 0) if row is not None else 0
                if (
                    row is not None
                    and row.state == "active"
                    and not isinstance(error, (ConversationError, DomainError, InferenceTaskError))
                    and tries < len(COORDINATOR_WAITS)
                ):
                    _LOGGER.warning(
                        "conversation_plan_check_retried plan_id=%s error=%s tries=%d",
                        identifier,
                        type(error).__name__,
                        tries + 1,
                    )
                    row.progress = {**_retained_progress(row), COORDINATOR_TRIES: tries + 1}
                    row.next_check_at = min(
                        utc(row.expires_at), utc(now) + COORDINATOR_WAITS[tries]
                    )
                    return True
                if row is not None and row.state == "active":
                    row.state = "held"
                    row.progress = {
                        **_retained_progress(row),
                        "failure_code": (
                            NEEDS_ACCEPTANCE_CODE
                            if isinstance(error, PlanNeedsAcceptance)
                            else "processing_authorization_or_input_unavailable"
                            if isinstance(error, (ConversationError, InferenceTaskError))
                            else "processing_coordinator_timeout"
                            if isinstance(error, TimeoutError)
                            else "processing_coordinator_failed"
                        ),
                    }
                    if plans is not None and plans.failure_diagnostic_code is not None:
                        row.progress["diagnostic_code"] = plans.failure_diagnostic_code
                    _LOGGER.warning(
                        "conversation_plan_held plan_id=%s code=%s error=%s",
                        identifier,
                        row.progress["failure_code"],
                        type(error).__name__,
                    )
                    await ReportMinutes(db).release_plan(row)
                    if row.processing_lease_id is not None and row.state in {"held", "cancelled"}:
                        row.progress = {**row.progress, "minute_outcome_checked": True}
            return True
