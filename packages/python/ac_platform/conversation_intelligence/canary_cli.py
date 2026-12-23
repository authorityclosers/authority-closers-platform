"""Run one fictional guest canary through durable intake and provider processing."""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import tempfile
import time
from importlib import resources
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import select, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from ac_platform.application.asyncio_runtime import run_async
from ac_platform.application.release_identity import require_baked_release_id
from ac_platform.application.settings import Settings
from ac_platform.call_ai.policy import TRANSCRIPT_ONLY_CANARIES
from ac_platform.conversation_intelligence.acquisition_processing import (
    AcquisitionProcessing,
    upload_policy,
)
from ac_platform.conversation_intelligence.acquisition_reports import AcquisitionReports
from ac_platform.conversation_intelligence.acquisition_sessions import AcquisitionSessions
from ac_platform.conversation_intelligence.acquisition_source import (
    MeasuredUpload,
    NativeUploadPreflight,
)
from ac_platform.conversation_intelligence.application import ConversationError
from ac_platform.conversation_intelligence.canary import mark_canary_submission
from ac_platform.conversation_intelligence.canary_contracts import (
    UNAVAILABLE,
    check_stage_contracts,
)
from ac_platform.conversation_intelligence.guest_ownership import GuestOwnership
from ac_platform.conversation_intelligence.hosted_runtime import (
    compose_hosted_intake,
    load_pinned_approval,
)
from ac_platform.conversation_intelligence.intake import (
    KEEP_FOR_TRAINING_RETENTION_PREFIX,
    UNTIL_DELETED_RETENTION_PREFIX,
)
from ac_platform.conversation_intelligence.models import ConversationCheckpoint
from ac_platform.conversation_intelligence.native_runtime import SocketNativeRuntime
from ac_platform.conversation_intelligence.processing_cli import (
    CommandError,
    _Parser,
    validate_environment,
)
from ac_platform.conversation_intelligence.processing_plan import (
    ConversationProcessingPlans,
    PlanAcceptance,
)
from ac_platform.conversation_intelligence.report_overview import DetailedOverview
from ac_platform.conversation_intelligence.worker import _FencedExecutor
from ac_platform.http.conversation_intake import ConversationIntakeRuntime

FIXTURE_SHA256 = "78cb1194e987db6b8d06d0aa2a4d2e66d21bbdf0c3de6960e4e26da36ed207af"
# Worst-case plan reservation the canary may accept (CEO decision, AUT-605).
MAX_QUOTE_PAISE = 45_000
# The route a plan uses when no provider configuration is active.
DEFAULT_TRANSCRIPTION_ROUTE = "elevenlabs/scribe_v2"
# How long the canary waits for one pass to read and publish its own call (one_pass mode).
ONE_PASS_WAIT_SECONDS = 300


def check_report_coaching(content: dict[str, Any]) -> bool:
    """Check the per-call focus/practice contract, including an honest absence.

    This guest canary does not certify the signed-in Coaching page. It checks
    that an improvement has the paired next-call action used by that page.
    """
    overview = DetailedOverview.model_validate(content.get("overview"))
    improvements = content.get("improvements")
    if not isinstance(improvements, list):
        raise ValueError("canary_improvements_unavailable")
    mission = overview.next_call_focus is not None and overview.practice is not None
    if bool(overview.next_call_focus) != bool(overview.practice):
        raise ValueError("canary_coaching_pair_incomplete")
    if bool(improvements) != mission:
        raise ValueError("canary_coaching_mission_unavailable")
    return mission


async def transcription_route(db: AsyncSession, recording_id: UUID) -> str | None:
    """Which provider and model transcribed this call (the C2 job's provider receipt)."""
    row = (
        await db.execute(
            text(
                """
                SELECT j.provider_receipt ->> 'provider' AS provider,
                       j.provider_receipt ->> 'model' AS model
                FROM conversation_inference_tasks t JOIN jobs j ON j.id = t.job_id
                WHERE t.recording_id = :recording AND t.stage = 'C2' AND t.state = 'completed'
                ORDER BY t.created_at DESC LIMIT 1
                """
            ),
            {"recording": recording_id},
        )
    ).first()
    if row is None or not row.provider or not row.model:
        return None
    return f"{row.provider}/{row.model}"


async def check_one_pass(
    sessions: async_sessionmaker[AsyncSession],
    environment: str,
    recording_id: UUID,
    result: dict[str, Any],
) -> None:
    """In ``one_pass`` mode (development, staging): one pass reads the canary's own call and
    publishes its pointer review; any contract or publishing miss fails the canary."""
    from ac_platform.one_pass import settings as pipeline
    from ac_platform.one_pass.publish import AUTOMATIC

    async with sessions() as db:
        config, _ = await db.run_sync(lambda sync: pipeline.read(sync.connection(), environment))
    result["analysis_pipeline"] = config["mode"]
    if config["mode"] != "one_pass":
        return
    waited = 0.0
    while True:
        async with sessions() as db:
            run = (
                await db.execute(
                    text(
                        """
                        SELECT state, reason_code, checks FROM one_pass_runs
                        WHERE recording_id = :recording AND source = 'call'
                          AND state <> 'running'
                        ORDER BY created_at DESC LIMIT 1
                        """
                    ),
                    {"recording": recording_id},
                )
            ).first()
            published = await db.scalar(
                text(
                    "SELECT count(*) FROM conversation_pointer_reviews"
                    " WHERE recording_id = :recording AND created_by = :by"
                ),
                {"recording": recording_id, "by": AUTOMATIC},
            )
        if run is not None:
            checks = run.checks if isinstance(run.checks, dict) else {}
            result["one_pass"] = {
                "state": run.state,
                "contracts_ok": sum(1 for value in checks.values() if value == "ok"),
                "review_published": bool(published),
            }
            if run.state != "succeeded":
                result["failure_code"] = f"one_pass_{run.state}"
                return
            for key in ("call_objects", "pointer_review"):
                if checks.get(key) != "ok":
                    result["failure_code"] = f"one_pass_{key}_invalid"
                    return
            if published:
                return
        if waited >= ONE_PASS_WAIT_SECONDS:
            result["failure_code"] = (
                "one_pass_not_read" if run is None else "one_pass_review_unpublished"
            )
            return
        await asyncio.sleep(5)
        waited += 5


def ownership(db: AsyncSession, settings: Settings) -> GuestOwnership:
    if settings.public_learner_tenant_id is None:
        raise CommandError("The public learner workspace is required.")
    return GuestOwnership(
        AcquisitionSessions(
            db,
            tenant_id=settings.public_learner_tenant_id,
            policy_revision=settings.sales_xray_acquisition_policy_revision or "canary-v1",
            operations_tenant_id=settings.operations_tenant_id,
        )
    )


async def submit(
    owner: GuestOwnership,
    runtime: ConversationIntakeRuntime,
    upload: MeasuredUpload,
    path: Path,
    environment: str,
) -> str:
    """Caller owns the transaction containing visitor, reservation, marker and job."""
    guest = await owner.sessions.issue()
    service = AcquisitionProcessing(owner, runtime)
    actor, quote = await service.prepare(
        upload,
        policy_sha256=upload_policy(runtime.policy)["policy_sha256"],
        token=guest.token,
    )
    await mark_canary_submission(
        owner.database,
        tenant_id=actor.tenant_id,
        submission_id=upload.source.submission_id,
        environment=environment,
        fixture_sha256=upload.source.source_sha256,
        created_at=owner.clock(),
    )
    with path.open("rb") as source:
        await service.application.store_source(
            actor,
            UUID(quote["recording_id"]),
            chunks=iter(lambda: source.read(65536), b""),
            storage=runtime.storage,
        )
    await service.enqueue(actor, quote)
    return guest.token


async def poll(
    sessions: async_sessionmaker[AsyncSession],
    settings: Settings,
    runtime: ConversationIntakeRuntime,
    submission_id: UUID,
    token: str,
    result: dict[str, Any],
) -> None:
    accepted = False
    revision: str | None = None
    last = time.monotonic()
    observed_stage = "C1"
    while True:
        async with sessions() as db, db.begin():
            owner = ownership(db, settings)
            reports = AcquisitionReports(owner)
            progress = await reports.progress(submission_id, token=token)
            checkpoints = (
                await db.scalars(
                    select(ConversationCheckpoint).where(
                        ConversationCheckpoint.tenant_id == owner.sessions.tenant_id,
                        ConversationCheckpoint.recording_id == UUID(progress["recording_id"]),
                        ConversationCheckpoint.erased_at.is_(None),
                    )
                )
            ).all()
            stages = [row.stage for row in checkpoints] + [s["stage"] for s in progress["stages"]]
            result["stage_reached"] = max(["C1", *stages])
            now = time.monotonic()
            stage = result["stage_reached"]
            durations = result["seconds_per_stage"]
            durations[observed_stage] = durations.get(observed_stage, 0.0) + now - last
            observed_stage = stage
            last = now
            if progress["has_report"]:
                result["report_present"] = True
                report = await reports.report(submission_id, token=token)
                try:
                    content = report["report"]["content"]
                    DetailedOverview.model_validate(content.get("overview"))
                except (ValueError, KeyError, TypeError, AttributeError):
                    result["failure_code"] = "report_contract_invalid"
                    return
                try:
                    result["coaching_mission_present"] = check_report_coaching(content)
                except ValueError:
                    result["failure_code"] = "coaching_contract_invalid"
                    return
                result["coaching_contract_valid"] = True
                # The call was transcribed by the route active when it was quoted (Scribe,
                # or Gemini 3.1 Flash-Lite once the owner switched it).
                used = await transcription_route(db, UUID(progress["recording_id"]))
                result["transcription_route"] = used
                expected = result.get("active_transcription_route")
                if expected is not None and used != expected:
                    result["failure_code"] = "c2_route_mismatch"
                    return
                result.update(ok=True, stage_reached="C6")
                return
            skip = progress.get("ai_skip") or {}
            if (
                result["depth"] == "transcript"
                and progress["state"] == "held"
                and skip.get("level") == "data_only"
                and skip.get("stopped_before") == "C4"
            ):
                # Staging stops after the transcript (TRANSCRIPT_ONLY_CANARIES): the
                # real C2 is proven here, C4 and C5 offline against their contracts.
                used = await transcription_route(db, UUID(progress["recording_id"]))
                result["transcription_route"] = used
                expected = result.get("active_transcription_route")
                if used is None:
                    result["failure_code"] = "c2_not_completed"
                    return
                if expected is not None and used != expected:
                    result["failure_code"] = "c2_route_mismatch"
                    return
                try:
                    result["stage_contracts"] = check_stage_contracts(revision)
                except (ValueError, TypeError, KeyError) as error:
                    result["failure_code"] = (
                        UNAVAILABLE if str(error) == UNAVAILABLE else "stage_contract_invalid"
                    )
                    return
                result.update(ok=True, stage_reached="C2")
                return
            if (
                progress["local_state"] in {"failed", "cancelled"}
                or progress["state"] in {"failed", "held", "cancelled"}
                or progress["execution_hold"]
                or any(s["state"] in {"failed", "uncertain"} for s in progress["stages"])
            ):
                result["failure_code"] = progress["failure_code"] or "stage_failed"
                return
            if progress["local_state"] == "completed" and not accepted:
                actor = await owner.resolve_processing_actor(submission_id, token=token)
                if runtime.authority is None:
                    raise CommandError("The approved processing authority is required.")
                plans = ConversationProcessingPlans(
                    reports.application, runtime.authority, runtime.storage
                )
                recording_id = UUID(progress["recording_id"])
                active = await runtime.authority.selected_asr_route(reports.application)
                result["active_transcription_route"] = (
                    DEFAULT_TRANSCRIPTION_ROUTE if active is None else "/".join(active)
                )
                await plans.accounts_first(actor)
                quote = await plans.quote(actor, recording_id, key=f"canary-quote:{submission_id}")
                revision = quote.get("coaching_prompt_revision")
                result["cost_paise"] = quote["max_cost_paise"]
                if result["cost_paise"] > MAX_QUOTE_PAISE:
                    result["failure_code"] = "canary_quote_over_cap"
                    return
                await plans.accept(
                    actor,
                    recording_id,
                    PlanAcceptance(
                        plan_id=UUID(quote["id"]),
                        plan_fingerprint=quote["plan_fingerprint"],
                        privacy_revision=quote["privacy_revision"],
                        accepted=True,
                    ),
                    key=f"canary-accept:{submission_id}",
                )
                accepted = True
        await asyncio.sleep(1)


async def _recording_of(
    sessions: async_sessionmaker[AsyncSession],
    settings: Settings,
    submission_id: UUID,
    token: str,
) -> UUID:
    async with sessions() as db, db.begin():
        progress = await AcquisitionReports(ownership(db, settings)).progress(
            submission_id, token=token
        )
    return UUID(progress["recording_id"])


def retention_allowed(environment: str, retention_days: int, retention_ref: str) -> bool:
    """Production keeps for a week or until deleted; only staging and development may keep
    for training. Canary recordings are fictional and never reach the retention step."""
    if retention_ref.startswith(KEEP_FOR_TRAINING_RETENTION_PREFIX):
        return environment in {"staging", "development"}
    if retention_ref.startswith(UNTIL_DELETED_RETENTION_PREFIX):
        return True
    return retention_days <= 7


async def canary(args: argparse.Namespace) -> dict[str, Any]:
    started = time.monotonic()
    environment = validate_environment(args)
    if os.getenv("AC_ENVIRONMENT", "").strip().lower() != environment:
        raise CommandError("An explicit matching AC_ENVIRONMENT is required.")
    if not 1 <= args.timeout_seconds <= 1800:
        raise CommandError("Timeout must be between 1 and 1800 seconds.")
    settings = Settings(environment=environment)
    if environment in {"staging", "production"}:
        require_baked_release_id(settings.release_id)
    result: dict[str, Any] = dict(
        ok=False,
        environment=environment,
        stage_reached="disabled",
        failure_code=None,
        seconds_per_stage={},
        total_seconds=0.0,
        cost_paise=0,
        report_present=False,
        coaching_contract_valid=False,
        coaching_mission_present=False,
        retention_ref=None,
        active_transcription_route=None,
        transcription_route=None,
        analysis_pipeline=None,
        one_pass=None,
        # Staging's canary ends at the transcript; production's runs every stage.
        depth="transcript" if environment in TRANSCRIPT_ONLY_CANARIES else "full",
        stage_contracts=None,
    )
    try:
        bundle = load_pinned_approval(settings)
    except ValueError:
        bundle = None
    if (
        bundle is None
        or settings.public_learner_tenant_id is None
        or bundle.acquisition_policy_for(settings.public_learner_tenant_id) is None
        or not settings.sales_xray_enabled
        or not settings.sales_xray_acquisition_enabled
    ):
        result.update(
            failure_code="analysis_disabled_by_owner", total_seconds=time.monotonic() - started
        )
        return result
    runtime = compose_hosted_intake(settings)
    if runtime is None:
        raise CommandError("Canary requires the approved hosted intake runtime.")
    result["retention_ref"] = runtime.policy.retention_ref
    if not retention_allowed(environment, runtime.policy.retention_days, result["retention_ref"]):
        result.update(
            stage_reached="refused",
            failure_code="canary_refused_retention",
            total_seconds=time.monotonic() - started,
        )
        return result
    native = SocketNativeRuntime(
        Path(settings.sales_xray_native_socket_path or ""),
        workspace_root=runtime.scratch.root,
        expected_image_ref=settings.sales_xray_native_image_ref or "",
        timeout_seconds=min(args.timeout_seconds, 180),
    )
    engine = create_async_engine(settings.database_url, pool_pre_ping=True)
    try:
        try:
            async with asyncio.timeout(args.timeout_seconds):
                sessions = async_sessionmaker(engine, expire_on_commit=False)
                submission_id = uuid4()
                result["stage_reached"] = "C1"
                async with _FencedExecutor(runtime.storage.root) as fenced:
                    with tempfile.TemporaryDirectory(
                        prefix="work-", dir=runtime.scratch.root
                    ) as work:
                        path = Path(work) / "source.wav"
                        fixture = resources.files("ac_platform.conversation_intelligence").joinpath(
                            "canary_fixture/sales_call_v1.wav"
                        )
                        path.write_bytes(fixture.read_bytes())
                        upload = await fenced.run(
                            NativeUploadPreflight(native).measure,
                            path,
                            submission_id,
                            FIXTURE_SHA256,
                        )
                        async with sessions() as db, db.begin():
                            token = await submit(
                                ownership(db, settings), runtime, upload, path, environment
                            )
                await poll(sessions, settings, runtime, submission_id, token, result)
                if result["ok"] and result["depth"] == "full":
                    recording = await _recording_of(sessions, settings, submission_id, token)
                    await check_one_pass(sessions, environment, recording, result)
                    if result["failure_code"] is not None:
                        result["ok"] = False
        finally:
            await engine.dispose()
    except TimeoutError:
        result.update(ok=False, failure_code="timeout")
    except ConversationError:
        result.update(ok=False, failure_code="canary_failed")
    except (ValueError, OSError, SQLAlchemyError):
        raise
    except Exception:
        result.update(ok=False, failure_code="canary_failed")
    result["total_seconds"] = time.monotonic() - started
    return result


def main(argv: list[str] | None = None) -> int:
    parser = _Parser(description=__doc__, allow_abbrev=False)
    parser.add_argument(
        "--environment", required=True, choices=("development", "staging", "production")
    )
    parser.add_argument("--allow-production", action="store_true")
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--timeout-seconds", type=int, default=900)
    try:
        result = run_async(canary(parser.parse_args(argv)))
    except (ValueError, OSError, SQLAlchemyError):
        print("Canary refused; check arguments, configuration and database state.", file=sys.stderr)
        return 2
    print(json.dumps(result, sort_keys=True))
    return 0 if result["ok"] or result["stage_reached"] == "disabled" else 1


if __name__ == "__main__":
    raise SystemExit(main())
