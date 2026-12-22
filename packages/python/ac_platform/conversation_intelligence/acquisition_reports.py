"""Private submission reads use customer ownership, never an execution lease.

The root-owned GuestOwnership port resolves the visitor or claimed account.
Every query below additionally selects the immutable recording/person/source
binding. Reading retained evidence cannot renew processing or dispatch a provider.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Sequence
from contextlib import suppress
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import select

from ac_platform.call_ai import policy as call_ai_policy
from ac_platform.conversation_intelligence.alignment import (
    AlignmentError,
    project_transcript_for_playback,
)
from ac_platform.conversation_intelligence.application import (
    LOCAL_JOB,
    ConversationApplication,
    ConversationConflict,
    ConversationNotFound,
)
from ac_platform.conversation_intelligence.call_map import CALL_MAP_FAILURE_CODES
from ac_platform.conversation_intelligence.early_transcript import withheld_early
from ac_platform.conversation_intelligence.guest_ownership import GuestOwnership, SubmissionScope
from ac_platform.conversation_intelligence.inference import (
    ConversationInference,
    binding_for,
    verified_checkpoint,
)
from ac_platform.conversation_intelligence.inference_broker import InferenceBrokerError
from ac_platform.conversation_intelligence.measurement_view import ConversationMeasurements
from ac_platform.conversation_intelligence.models import (
    ConversationCheckpoint,
    ConversationInferenceTask,
    ConversationProcessingPlan,
    ConversationRecording,
    ConversationReportDraft,
    ConversationRun,
)
from ac_platform.conversation_intelligence.processing_actor import ProcessingActor
from ac_platform.conversation_intelligence.provider_lanes import read_provider_queue
from ac_platform.conversation_intelligence.report_access import (
    ReportAccess,
    ReportSourceBinding,
    project_bound_report,
)
from ac_platform.conversation_intelligence.report_minutes import ReportMinutes
from ac_platform.conversation_intelligence.report_store import ConversationReports
from ac_platform.conversation_intelligence.reports import ReportDraft
from ac_platform.conversation_intelligence.retained_c5_recovery import RetainedC5RecoveryService
from ac_platform.conversation_intelligence.safe_stage_retry import retry_open
from ac_platform.conversation_intelligence.sensitive_segments import withhold
from ac_platform.conversation_intelligence.sensitive_segments_store import withheld_plan_for
from ac_platform.conversation_intelligence.submission_progress import (
    StageExecution,
    project_stage_progress,
    read_selected_executions,
    read_stage_checkpoints,
    selected_stage_executions,
)
from ac_platform.conversation_intelligence.worker_account_gate import is_account_profile_hold
from ac_platform.kernel.authz import ActorContext
from ac_platform.outbox.models import Job

_LOGGER = logging.getLogger(__name__)

# ``Job.last_error`` is deliberately a bounded storage field, not a public
# diagnostic channel.  Progress may expose only the stable, content-free codes
# emitted by the inference worker.  Keep the local validation vocabulary here
# so an arbitrary provider/DB message can never cross the HTTP boundary.
_VALIDATION_FAILURE_CODES = frozenset(
    {
        *CALL_MAP_FAILURE_CODES,
        "report_evidence_quote_mismatch",
        "report_evidence_segment_invalid",
        "fact_evidence_outside_chunk",
        "report_json_invalid",
        "report_findings_invalid",
        "report_dimension_status_invalid",
        "report_dimension_evidence_required",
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
    }
)
_BASE_FAILURE_CODES = frozenset(
    {
        "conversation_provider_execution_unresolved",
        "conversation_provider_execution_timeout",
        "conversation_provider_storage_failed",
    }
)
_PLAN_FAILURE_CODES = frozenset(
    {
        "stage_failed",
        "stage_uncertain",
        "stage_cancelled",
        "processing_authorization_or_input_unavailable",
        "processing_budget_expired",
        "budget_cap_reached",
        "needs_new_acceptance",
        "processing_coordinator_timeout",
        "processing_coordinator_failed",
        # AI on calls: the seller's level stopped the call (Off, Data only).
        *call_ai_policy.FAILURE_CODES,
    }
)
_FAILURE_CODE_PATTERN = re.compile(r"^conversation_[a-z][a-z0-9_]{0,127}$")

_TRANSCRIPT_WITH_REPORT = "The transcript will appear with your sales report."


def _run_state(
    *,
    has_report: bool,
    minute_kind: str | None,
    plan: ConversationProcessingPlan | None,
    local_state: str | None,
    jobs: list[Job],
) -> str:
    if has_report:
        return "done"
    if (
        minute_kind == "released"
        or (plan is not None and plan.state in {"held", "cancelled"})
        or local_state in {"failed", "cancelled"}
    ):
        return "failed"
    if (
        plan is not None
        and plan.state == "active"
        and (
            (plan.manifest is not None and plan.manifest.get("retry_of") is not None)
            or any(job.status == "retry_wait" for job in jobs)
        )
    ):
        return "retrying"
    if local_state == "running" or any(job.status == "leased" for job in jobs):
        return "working"
    return "queued"


def _safe_progress_failure_code(value: object) -> str | None:
    """Return an allowlisted inference failure code suitable for public progress."""

    if not isinstance(value, str):
        return None
    if value in _PLAN_FAILURE_CODES:
        return value
    if _FAILURE_CODE_PATTERN.fullmatch(value) is None:
        return None
    if value in _BASE_FAILURE_CODES or value.removeprefix("conversation_") in (
        _VALIDATION_FAILURE_CODES
    ):
        return value
    # Broker codes are validated by the same constructor that accepts provider
    # HTTP status codes.  Its fallback is detectable by comparing ``code``.
    candidate = value.removeprefix("conversation_")
    broker_error = InferenceBrokerError(candidate)
    return value if broker_error.code == candidate else None


def _progress_failure_code(
    plan: ConversationProcessingPlan | None,
    task_rows: list[tuple[ConversationInferenceTask, str | None]],
    *,
    generation: int,
    has_report: bool,
) -> str | None:
    """Project one current-generation failure without reviving superseded work."""

    if has_report:
        return None
    if plan is not None and plan.state == "active":
        # Waiting for AI budget is the one state an active call reports (19 Oct 2026).
        waiting = isinstance(plan.progress, dict) and (
            plan.progress.get("failure_code") == "budget_cap_reached"
        )
        return "budget_cap_reached" if waiting and plan.generation == generation else None
    failure_code = _safe_progress_failure_code(
        plan.progress.get("failure_code")
        if plan is not None and plan.generation == generation and isinstance(plan.progress, dict)
        else None
    )
    task_failure_code = next(
        (
            code
            for task, last_error in reversed(task_rows)
            if task.generation == generation
            and task.state in {"failed", "uncertain"}
            and (code := _safe_progress_failure_code(last_error)) is not None
        ),
        None,
    )
    return task_failure_code if task_failure_code is not None else failure_code


class AcquisitionReports:
    def __init__(self, ownership: GuestOwnership) -> None:
        self.ownership, self.database = ownership, ownership.database
        self.application = ConversationApplication(self.database, clock=ownership.clock)
        self.reports = ConversationReports(self.application)

    async def recording(
        self,
        submission_id: UUID,
        *,
        token: str | None = None,
        actor: ActorContext | None = None,
        shared_identity_locks: bool = False,
        allow_organisation_read: bool = False,
    ) -> tuple[SubmissionScope, ConversationRecording]:
        # Root-owned per-visitor read fencing spans this caller transaction.
        # Streaming one call must not take the global acquisition lock or
        # block an unrelated visitor from starting their upload.
        scope = await self.ownership.require_submission_owner(
            submission_id,
            token=token,
            actor=actor,
            shared_identity_locks=shared_identity_locks,
            allow_organisation_read=allow_organisation_read,
        )
        recording = await self.database.scalar(
            select(ConversationRecording)
            .where(
                ConversationRecording.id == scope.recording_id,
                ConversationRecording.tenant_id == scope.tenant_id,
                ConversationRecording.person_id == scope.processing_person_id,
                ConversationRecording.source_sha256 == scope.source_sha256,
                ConversationRecording.state.in_(("awaiting_upload", "ready")),
            )
            .with_for_update(read=True)
            .execution_options(populate_existing=True)
        )
        if recording is None:
            raise ConversationNotFound("This upload is unavailable.")
        # The recording lock also serializes erasure/permission revocation.
        await self.ownership.require_submission_owner(
            submission_id,
            token=token,
            actor=actor,
            shared_identity_locks=shared_identity_locks,
            allow_organisation_read=allow_organisation_read,
        )
        return scope, recording

    async def readable_recordings(
        self,
        submission_ids: Sequence[UUID],
        *,
        actor: ActorContext,
        shared_identity_locks: bool = False,
        allow_organisation_read: bool = False,
    ) -> dict[UUID, tuple[SubmissionScope, ConversationRecording]]:
        """Many reports' recordings for one reader in a fixed number of queries (Coaching,
        orchestrator's go, 3 Nov 2026), each report's access decided as ``recording()``
        decides it for one, never waved through for the list.

        The reader is admitted once, then one query keeps only the reports this reader
        may read: their own; with ``allow_organisation_read``, for a current owner or
        admin, their own organisation's account calls; never another organisation's. The
        library's scope decides it (link, recording, permission, retention, revocation,
        canaries). Their recordings are then locked, which serializes erasure and
        permission revocation, and the same admission and query run again under the
        lock: a report erased or a permission revoked meanwhile is left out.
        """
        from ac_platform.conversation_intelligence.acquisition_library import (
            _account_library_query,
        )
        from ac_platform.conversation_intelligence.acquisition_models import (
            ConversationAcquisitionUsage as Usage,
        )
        from ac_platform.conversation_intelligence.guest_models import (
            ConversationGuestSubmission as Link,
        )

        wanted = sorted(set(submission_ids))
        if not wanted or actor.tenant_id != self.ownership.tenant_id:
            return {}

        async def allowed() -> list[Any]:
            await self.application.admit(actor, shared_identity_locks=shared_identity_locks)
            now = await self.ownership.sessions._admit(mutation=False)
            await self.ownership.sessions._owner(
                None, actor, now, shared_identity_locks=shared_identity_locks
            )
            organisation = (
                allow_organisation_read and await self.ownership.organisation_call_reader(actor)
            )
            query = (
                _account_library_query(actor, now, every_owner=organisation)
                .add_columns(Link, ConversationRecording)
                .where(
                    Usage.tenant_id == self.ownership.tenant_id,
                    Usage.submission_id.in_(wanted),
                )
                .execution_options(populate_existing=True)
            )
            return list((await self.database.execute(query)).all())

        first = await allowed()
        for visitor_id in sorted(
            {row[0].visitor_id for row in first if row[0].visitor_id is not None}
        ):
            await self.ownership.sessions.fence_visitor(visitor_id, shared=True)
        locked = sorted({row[2].id for row in first})
        if not locked:
            return {}
        await self.database.execute(
            select(ConversationRecording.id)
            .where(ConversationRecording.id.in_(locked))
            .order_by(ConversationRecording.id)
            .with_for_update(read=True)
        )
        found: dict[UUID, tuple[SubmissionScope, ConversationRecording]] = {}
        for usage, link, recording in await allowed():
            if recording.id not in locked:
                continue
            found[usage.submission_id] = (
                SubmissionScope(
                    link.tenant_id,
                    link.submission_id,
                    link.recording_id,
                    link.person_id,
                    link.processing_lease_id,
                    usage.id,
                    link.source_sha256,
                    True,
                ),
                recording,
            )
        return found

    async def _draft(self, recording: ConversationRecording) -> ConversationReportDraft | None:
        result: ConversationReportDraft | None = await self.database.scalar(
            select(ConversationReportDraft)
            .where(
                ConversationReportDraft.recording_id == recording.id,
                ConversationReportDraft.tenant_id == recording.tenant_id,
                ConversationReportDraft.person_id == recording.person_id,
                ConversationReportDraft.erased_at.is_(None),
            )
            .order_by(ConversationReportDraft.created_at.desc(), ConversationReportDraft.id.desc())
            .limit(1)
        )
        return result

    async def report(
        self,
        submission_id: UUID,
        *,
        token: str | None = None,
        actor: ActorContext | None = None,
        shared_identity_locks: bool = False,
        allow_organisation_read: bool = False,
        previous_context: bool = True,
    ) -> dict[str, Any]:
        """`previous_context`: False leaves out the previous call's context, which
        Coaching never shows (it reads every report a seller has)."""
        scope, recording = await self.recording(
            submission_id,
            token=token,
            actor=actor,
            shared_identity_locks=shared_identity_locks,
            allow_organisation_read=allow_organisation_read,
        )
        return await self.render_report(
            recording,
            submission_id=submission_id,
            access=ReportAccess.ACCOUNT if scope.claimed_account else ReportAccess.GUEST,
            actor=actor if scope.claimed_account else None,
            previous_context=previous_context,
        )

    async def render_report(
        self,
        recording: ConversationRecording,
        *,
        submission_id: UUID,
        access: ReportAccess,
        actor: ActorContext | None = None,
        previous_context: bool = True,
    ) -> dict[str, Any]:
        """The post-authorization report projection, withheld per the recording's marks."""

        recovered = await RetainedC5RecoveryService(self.application).latest_for_recording(
            recording
        )
        if recovered is not None and recovered.payload is not None:
            report = ReportDraft.model_validate(recovered.payload)
            run = await self.database.scalar(
                select(ConversationRun).where(
                    ConversationRun.id == recovered.run_id,
                    ConversationRun.recording_id == recording.id,
                    ConversationRun.tenant_id == recording.tenant_id,
                    ConversationRun.person_id == recording.person_id,
                )
            )
            if run is None:
                raise ConversationConflict("The recovered report's run is unavailable.")
            envelope = project_bound_report(
                report,
                access=access,
                source=ReportSourceBinding(
                    recording.id, run.id, recording.source_sha256, report.transcript_revision
                ),
            )
            return await self._withheld(
                recording,
                report.transcript_revision,
                {
                    "submission_id": str(submission_id),
                    **envelope,
                    "recovery": {
                        "version": recovered.version,
                        "validation_state": recovered.validation_state,
                        "provider_calls": 0,
                        "human_approved": False,
                        "official_score": False,
                    },
                },
                actor=actor if access is ReportAccess.ACCOUNT and previous_context else None,
                submission_id=submission_id,
                report_created_at=recovered.created_at,
            )
        draft = await self._draft(recording)
        if draft is None:
            raise ConversationNotFound("Your sales report is not ready yet.")
        run = await self.database.scalar(
            select(ConversationRun).where(
                ConversationRun.id == draft.run_id,
                ConversationRun.recording_id == recording.id,
                ConversationRun.tenant_id == recording.tenant_id,
                ConversationRun.person_id == recording.person_id,
                ConversationRun.generation == recording.generation,
                ConversationRun.state == "completed",
            )
        )
        if run is None:
            raise ConversationConflict("The stored report needs review.")
        report, _ = await self.reports.validated(draft, recording)
        await self.reports._canonical_draft(draft, recording)
        envelope = project_bound_report(
            report,
            access=access,
            source=ReportSourceBinding(
                recording.id, run.id, recording.source_sha256, report.transcript_revision
            ),
        )
        return await self._withheld(
            recording,
            report.transcript_revision,
            {"submission_id": str(submission_id), **envelope},
            actor=actor if access is ReportAccess.ACCOUNT and previous_context else None,
            submission_id=submission_id,
            report_created_at=draft.created_at,
        )

    async def _withheld(
        self,
        recording: ConversationRecording,
        transcript_revision: str,
        payload: dict[str, Any],
        *,
        actor: ActorContext | None = None,
        submission_id: UUID | None = None,
        report_created_at: datetime | None = None,
    ) -> dict[str, Any]:
        plan = await withheld_plan_for(
            self.database, recording_id=recording.id, served_revisions=(transcript_revision,)
        )
        projected = withhold(payload, plan)
        if actor is not None and submission_id is not None and report_created_at is not None:
            from ac_platform.conversation_intelligence.prospect_report_context import (
                previous_call_context,
            )

            projected["previous_call_context"] = await previous_call_context(
                self.ownership, actor, submission_id, report_created_at=report_created_at
            )
        return projected

    async def transcript(
        self,
        submission_id: UUID,
        *,
        token: str | None = None,
        actor: ActorContext | None = None,
        shared_identity_locks: bool = False,
        allow_organisation_read: bool = False,
        early: bool = False,
    ) -> dict[str, Any]:
        """`early`: also while the report is being made, once the listening step is saved,
        for the person who added the call. A report's own transcript always comes first."""
        _, recording = await self.recording(
            submission_id,
            token=token,
            actor=actor,
            shared_identity_locks=shared_identity_locks,
            allow_organisation_read=allow_organisation_read,
        )
        own: SubmissionScope | None = None
        if early:
            # Reading a colleague's call through the organisation starts with its report:
            # the ownership port is asked here without that optional read grant.
            with suppress(ConversationNotFound):
                own = await self.ownership.require_submission_owner(
                    submission_id,
                    token=token,
                    actor=actor,
                    shared_identity_locks=shared_identity_locks,
                )
        return await self.render_transcript(recording, early=own)

    async def render_transcript(
        self, recording: ConversationRecording, *, early: SubmissionScope | None = None
    ) -> dict[str, Any]:
        """The post-authorization transcript projection, withheld per the recording's marks.

        `early`: the scope of the person's own call, whose report may still be on its way."""

        heard = False
        recovered = await RetainedC5RecoveryService(self.application).latest_for_recording(
            recording
        )
        if recovered is not None:
            checkpoint = await self.database.scalar(
                select(ConversationCheckpoint).where(
                    ConversationCheckpoint.id == recovered.c2_checkpoint_id,
                    ConversationCheckpoint.recording_id == recording.id,
                    ConversationCheckpoint.tenant_id == recording.tenant_id,
                    ConversationCheckpoint.person_id == recording.person_id,
                    ConversationCheckpoint.stage == "C2",
                    ConversationCheckpoint.manifest_sha256 == recovered.c2_manifest_sha256,
                    ConversationCheckpoint.erased_at.is_(None),
                )
            )
            transcript = await self._checked_transcript(recording, checkpoint, name="recovered")
        else:
            draft = await self._draft(recording)
            if draft is not None:
                _, transcript = await self.reports.validated(draft, recording)
                await self.reports._canonical_draft(draft, recording)
            elif early is not None:
                transcript = await self._heard_transcript(early, recording)
                heard = True
            else:
                raise ConversationNotFound(_TRANSCRIPT_WITH_REPORT)
        shown = {
            name: transcript[name]
            for name in ("source_sha256", "revision", "timebase_id", "duration_ms", "segments")
        }
        return await self._withheld(
            recording, transcript["revision"], withheld_early(shown) if heard else shown
        )

    async def _checked_transcript(
        self,
        recording: ConversationRecording,
        checkpoint: ConversationCheckpoint | None,
        *,
        name: str,
    ) -> dict[str, Any]:
        """A saved listening result as a transcript: its binding, source and bounds checked."""
        if checkpoint is None or checkpoint.payload is None:
            raise ConversationConflict(f"The {name} transcript is unavailable.")
        try:
            verified_checkpoint(checkpoint, binding_for(recording))
        except (KeyError, TypeError, ValueError):
            raise ConversationConflict(f"The {name} transcript binding is unavailable.") from None
        transcript = checkpoint.payload
        if not isinstance(transcript, dict):
            raise ConversationConflict(f"The {name} transcript is unavailable.")
        source = await ConversationInference(self.application).plan_transcription(recording)
        if (
            transcript.get("source_sha256") != recording.source_sha256
            or transcript.get("duration_ms") != source.duration_ms
        ):
            raise ConversationConflict(f"The {name} transcript's source measurement differs.")
        try:
            return project_transcript_for_playback(transcript, duration_ms=source.duration_ms)
        except AlignmentError:
            raise ConversationConflict(
                f"The {name} transcript's playback bounds are unavailable."
            ) from None

    async def _heard_transcript(
        self, scope: SubmissionScope, recording: ConversationRecording
    ) -> dict[str, Any]:
        """The words the report being made is written from, once their step is finished.

        Only while that analysis is running: a call that is waiting, stopped or
        cancelled has no transcript to show, as before."""
        plan = await self._current_plan(scope, recording)
        if plan is None or plan.state != "active":
            raise ConversationNotFound(_TRANSCRIPT_WITH_REPORT)
        checkpoint_id = next(
            (
                item.task.checkpoint_id
                for item in await read_selected_executions(
                    self.database, recording, scope.processing_lease_id, plan, []
                )
                if item.task.stage == "C2"
                and item.task.state == "completed"
                and item.task.checkpoint_id is not None
            ),
            None,
        )
        if checkpoint_id is None:
            raise ConversationNotFound(_TRANSCRIPT_WITH_REPORT)
        checkpoint = await self.database.scalar(
            select(ConversationCheckpoint).where(
                ConversationCheckpoint.id == checkpoint_id,
                ConversationCheckpoint.recording_id == recording.id,
                ConversationCheckpoint.tenant_id == recording.tenant_id,
                ConversationCheckpoint.person_id == recording.person_id,
                ConversationCheckpoint.stage == "C2",
                ConversationCheckpoint.erased_at.is_(None),
            )
        )
        return await self._checked_transcript(recording, checkpoint, name="early")

    async def _current_plan(
        self, scope: SubmissionScope, recording: ConversationRecording
    ) -> ConversationProcessingPlan | None:
        """The analysis this call is on now: its newest plan on this lease and recording."""
        result: ConversationProcessingPlan | None = await self.database.scalar(
            select(ConversationProcessingPlan)
            .where(
                ConversationProcessingPlan.recording_id == recording.id,
                ConversationProcessingPlan.tenant_id == recording.tenant_id,
                ConversationProcessingPlan.person_id == recording.person_id,
                ConversationProcessingPlan.processing_lease_id == scope.processing_lease_id,
                ConversationProcessingPlan.generation == recording.generation,
                ConversationProcessingPlan.erased_at.is_(None),
            )
            .order_by(
                ConversationProcessingPlan.created_at.desc(),
                ConversationProcessingPlan.id.desc(),
            )
            .limit(1)
        )
        return result

    async def waveform(
        self,
        submission_id: UUID,
        *,
        token: str | None = None,
        actor: ActorContext | None = None,
        shared_identity_locks: bool = False,
        allow_organisation_read: bool = False,
    ) -> dict[str, Any]:
        _, recording = await self.recording(
            submission_id,
            token=token,
            actor=actor,
            shared_identity_locks=shared_identity_locks,
            allow_organisation_read=allow_organisation_read,
        )
        return await ConversationMeasurements(self.application).waveform_from_recording(recording)

    async def _provider_request_count_tester(self, actor: ActorContext | None) -> bool:
        """A named tester's provider request count is exempt (authority's same scope)."""
        policy = self.ownership.sessions.tester_policy
        if policy is None or actor is None:
            return False
        approval = await policy.for_actor(self.database, actor, "provider_stage_request_count")
        return approval is not None

    async def progress(
        self,
        submission_id: UUID,
        *,
        token: str | None = None,
        actor: ActorContext | None = None,
        shared_identity_locks: bool = False,
        allow_organisation_read: bool = False,
        include_queue: bool = False,
    ) -> dict[str, Any]:
        scope, recording = await self.recording(
            submission_id,
            token=token,
            actor=actor,
            shared_identity_locks=shared_identity_locks,
            allow_organisation_read=allow_organisation_read,
        )
        local_run = await self.database.scalar(
            select(ConversationRun)
            .join(Job, Job.id == ConversationRun.job_id)
            .where(
                ConversationRun.recording_id == recording.id,
                ConversationRun.tenant_id == scope.tenant_id,
                ConversationRun.person_id == scope.processing_person_id,
                ConversationRun.generation == recording.generation,
                Job.kind == LOCAL_JOB,
            )
            .order_by(
                ConversationRun.created_at.desc(), Job.created_at.desc(), ConversationRun.id.desc()
            )
            .limit(1)
        )
        plan = await self._current_plan(scope, recording)
        executions = [
            StageExecution(row[0], row[1], row[2])
            for row in (
                await self.database.execute(
                    select(ConversationInferenceTask, Job, ConversationRun)
                    .join(Job, Job.id == ConversationInferenceTask.job_id)
                    .join(
                        ConversationRun,
                        (ConversationRun.id == ConversationInferenceTask.run_id)
                        & (ConversationRun.job_id == Job.id),
                    )
                    .where(
                        ConversationInferenceTask.recording_id == recording.id,
                        ConversationInferenceTask.tenant_id == recording.tenant_id,
                        ConversationInferenceTask.person_id == recording.person_id,
                        ConversationInferenceTask.processing_lease_id == scope.processing_lease_id,
                        ConversationInferenceTask.generation == recording.generation,
                        ConversationInferenceTask.erased_at.is_(None),
                    )
                    .order_by(
                        ConversationInferenceTask.created_at.desc(),
                        ConversationInferenceTask.run_id.desc(),
                    )
                    .limit(128)
                )
            ).all()
        ]
        executions = list(reversed(executions))
        task_rows = [(item.task, item.job.last_error) for item in executions]
        tasks = [row[0] for row in task_rows]
        has_report = False
        report_finished_at = None
        recovered = await RetainedC5RecoveryService(self.application).latest_for_recording(
            recording
        )
        if recovered is not None:
            has_report = True
            report_finished_at = recovered.created_at
        draft = await self._draft(recording)
        if draft is not None:
            try:
                await self.reports.validated(draft, recording)
                await self.reports._canonical_draft(draft, recording)
                has_report = True
                if recovered is None:
                    report_finished_at = draft.created_at
            except ConversationConflict:
                if recovered is None:
                    has_report = False
        linked_job_ids = {task.job_id for task in tasks}
        if local_run is not None:
            linked_job_ids.add(local_run.job_id)
        held_jobs = (
            []
            if not linked_job_ids
            else list(
                (await self.database.scalars(select(Job).where(Job.id.in_(linked_job_ids)))).all()
            )
        )
        execution_hold = (
            "account_profile_required"
            if not has_report and any(is_account_profile_hold(job) for job in held_jobs)
            else None
        )
        failure_code = _progress_failure_code(
            plan,
            task_rows,
            generation=recording.generation,
            has_report=has_report,
        )
        minute_event = await ReportMinutes(self.database).latest(scope.usage_id)
        local_retry = (
            minute_event is not None
            and minute_event.kind == "reserved"
            and minute_event.plan_id is None
            and minute_event.key.startswith("retry:")
            and local_run is not None
            and local_run.request_key
            == self.application.command_key(
                ProcessingActor(
                    scope.processing_person_id, scope.tenant_id, scope.processing_lease_id
                ),
                "local-" + minute_event.key,
            )
        )
        run_state = _run_state(
            has_report=has_report,
            minute_kind=None if minute_event is None else minute_event.kind,
            plan=None if local_retry else plan,
            local_state=None if local_run is None else local_run.state,
            jobs=held_jobs,
        )
        # AI on calls: a call its seller's level stopped (Off, Data only) says so, and
        # offers "Get full report" to the organisation's owners and admins instead of
        # a retry (a retry would stop at the same level again).
        ai_skip: dict[str, Any] | None = None
        if (
            not has_report
            and plan is not None
            and plan.state == "held"
            and plan.generation == recording.generation
            and plan.progress.get("failure_code") in call_ai_policy.FAILURE_CODES
        ):
            level = plan.progress.get("ai_level")
            reason = plan.progress.get("ai_skip_reason")
            ai_skip = {
                "level": level if level in call_ai_policy.LEVELS else None,
                # Why: the seller's level, or the short-call rule (owner, 21 Oct 2026).
                "reason": reason if reason in call_ai_policy.REASONS else "level",
                "stopped_before": plan.progress.get("current_stage"),
                "can_upgrade": actor is not None
                and await self.ownership.organisation_call_reader(actor),
            }
        retry_available = False
        if run_state == "failed" and scope.claimed_account and ai_skip is None:
            try:
                # Organisation read permission never grants owner retry. Use
                # the existing ownership port, without its optional read grant.
                await self.ownership.require_submission_owner(
                    submission_id,
                    token=token,
                    actor=actor,
                    shared_identity_locks=shared_identity_locks,
                )
                # Offer "Try again" only when it can be accepted: the earlier attempt is
                # over and the retry's quote can pass the recording's provider allowance
                # (the same count the authority uses).
                retry_available = (local_run is not None and local_run.state != "completed") or (
                    await self._provider_request_count_tester(actor)
                    or await retry_open(self.database, recording, now=self.ownership.clock())
                )
            except ConversationNotFound:
                pass
        timeline_executions = executions + await read_selected_executions(
            self.database,
            recording,
            scope.processing_lease_id,
            None if local_retry else plan,
            executions,
        )
        stage_progress = project_stage_progress(
            plan=None if local_retry else plan,
            local_run=local_run,
            local_job=next(
                (job for job in held_jobs if local_run is not None and job.id == local_run.job_id),
                None,
            ),
            executions=timeline_executions,
            checkpoints=await read_stage_checkpoints(
                self.database,
                recording,
                executions=timeline_executions,
                plan=None if local_retry else plan,
            ),
            has_report=has_report,
            run_state=run_state,
            report_finished_at=report_finished_at,
            local_retry=local_retry,
        )
        from ac_platform.conversation_intelligence.partial_results import read_partial_results

        partial = await read_partial_results(
            self.database, recording, None if local_retry else plan, timeline_executions
        )
        if partial["transcript"] is not None:
            partial = await self._withheld(recording, partial["transcript"]["revision"], partial)
        if include_queue:
            stage_progress["queue"] = None
            if stage_progress["terminal_state"] is None:
                selected = selected_stage_executions(
                    plan, timeline_executions, local_retry=local_retry
                )
                current = [
                    item for item in selected if item.task.stage == stage_progress["current_stage"]
                ]
                queued = next((item for item in current if item.task.state == "queued"), None)
                if queued is not None and all(item.task.state != "running" for item in current):
                    try:
                        # A failed statement must leave the submission transaction usable.
                        async with self.database.begin_nested():
                            stage_progress["queue"] = await read_provider_queue(
                                self.database, job_id=queued.job.id, tenant_id=scope.tenant_id
                            )
                    except Exception as error:
                        stage_progress["queue"] = None
                        _LOGGER.warning("Provider queue unavailable (%s)", type(error).__name__)
        from ac_platform.conversation_intelligence.acquisition_library import (
            latest_plan_state,
            report_state,
        )
        from ac_platform.conversation_intelligence.acquisition_models import (
            ConversationAcquisitionUsage,
        )

        usage = await self.database.get(ConversationAcquisitionUsage, scope.usage_id)
        return {
            **stage_progress,
            # As the call's row in the list says it, with the seconds left.
            "report": report_state(
                submission_id,
                has_report=has_report,
                plan_state=latest_plan_state(plan),
                seconds=None if usage is None else usage.reserved_seconds,
                since=None if usage is None else usage.created_at,
                now=self.ownership.clock(),
            ),
            "partial_results": partial,
            "submission_id": str(submission_id),
            "recording_id": str(recording.id),
            "source_sha256": recording.source_sha256,
            "local_state": local_run.state if local_run else None,
            "state": "report_ready" if has_report else plan.state if plan else recording.state,
            "has_report": has_report,
            "automatic_progression": plan is not None and plan.state == "active",
            "execution_hold": execution_hold,
            "failure_code": failure_code,
            "stages": [{"stage": task.stage, "state": task.state} for task in tasks],
            "run_state": run_state,
            "minute_state": None if minute_event is None else minute_event.kind,
            "retry_available": retry_available,
            "ai_skip": ai_skip,
        }
