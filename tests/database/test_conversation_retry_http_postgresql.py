"""Real owner HTTP retry, journal, workers and races on disposable PostgreSQL."""

import hashlib
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import literal, select

from ac_platform.audit.models import AuditEvent
from ac_platform.conversation_intelligence import gemini_audio
from ac_platform.conversation_intelligence.acquisition_models import (
    ConversationAcquisitionUsage,
    ConversationReportMinuteEvent,
)
from ac_platform.conversation_intelligence.acquisition_usage import acquisition_seconds
from ac_platform.conversation_intelligence.checkpoints import (
    build_checkpoint,
    canonical,
    content_hash,
)
from ac_platform.conversation_intelligence.inference import binding_for, verified_checkpoint
from ac_platform.conversation_intelligence.inference_broker import InferenceBrokerError
from ac_platform.conversation_intelligence.inference_worker import ConversationInferenceWorker
from ac_platform.conversation_intelligence.models import (
    ConversationAnalysisSettings,
    ConversationCheckpoint,
    ConversationInferenceTask,
    ConversationProcessingPlan,
    ConversationRecording,
    ConversationRun,
)
from ac_platform.conversation_intelligence.processing_plan import ProcessingPlanScheduler
from ac_platform.conversation_intelligence.providers import ProviderResult
from ac_platform.outbox.models import Job
from ac_platform.outbox.repository import RetryPolicy
from tests.database.test_conversation_failure_observation_postgresql import (
    RefusalBroker,
    seed_measured_fixture,
)
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_reporting_pipeline_postgresql import ReportingBroker
from tests.database.test_conversation_submission_http_postgresql import (
    ORIGIN,
    _make_due,
    _setup,
    _sign_in,
    _upload_for_read_test,
)
from tests.database.test_conversation_worker_postgresql import (
    _postgres_harness,
    _reconcile,
    _wav_one_second_48k,
)
from tests.unit.conversation_intelligence.test_acquisition_source import ValidationFixtureRuntime
from tests.unit.conversation_intelligence.test_alignment import _signal


@pytest.fixture
def postgres_harness() -> Any:
    yield from _postgres_harness.__wrapped__()


@pytest.mark.parametrize(
    ("cap", "failure"),
    [
        (1, "refusal"),
        (2, "refusal"),
        (2, "before_dispatch"),
        (2, "after_receipt"),
        # An answer we refused as too long, and our own transcode failing before any
        # request, leave the recording's one approved C2 request free (17 Dec 2026).
        (1, "before_dispatch"),
        (1, "after_receipt"),
        (1, "transcode"),
    ],
)
def test_owner_retry_preserves_source_cap_and_captures_one_delivered_report(
    postgres_harness: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    cap: int,
    failure: str,
) -> None:
    import asyncio

    invalid_answer = failure in {"before_dispatch", "after_receipt"}
    transcode = failure == "transcode"
    expected_failed_calls = 3 if failure == "after_receipt" else 1
    # Only an uncertain provider outcome uses the allowance; "Try again" says so.
    retry_passes = cap > 1 or failure != "refusal"
    monkeypatch.setattr(RetryPolicy, "delay_for_attempt", lambda *a, **k: timedelta(microseconds=1))

    class TokenLimitBroker(ReportingBroker):
        async def execute(self, reservation, payload, *, split_audio=False):
            assert split_audio is (self.calls > 0)
            self.calls += 1
            data = {"candidates": [{"finishReason": "MAX_TOKENS"}]}
            raw = canonical(data)
            return ProviderResult(
                "gemini",
                reservation.quote.provider_model,
                "synthetic-request",
                hashlib.sha256(raw).hexdigest(),
                raw,
                data,
                {"promptTokenCount": 30},
                hashlib.sha256(payload).hexdigest(),
            )

    class TranscodeFailedBroker(ReportingBroker):
        async def execute(self, reservation, payload, *, split_audio=False):
            self.calls += 1
            raise InferenceBrokerError("gemini_audio_transcode_failed")

    async def exercise() -> None:
        setup = await _setup(
            postgres_harness,
            tmp_path,
            gemini=True,
            c2_max_requests=cap,
            asr_provider="gemini" if failure != "refusal" else "elevenlabs",
            funded=failure != "refusal",
            asr_cost_paise=10,
        )
        # Keep the real byte/hash/receipt validation boundary; native decoding
        # returns an explicitly fictional one-second receipt in this fixture.
        setup.native.validate_source = ValidationFixtureRuntime().validate_source
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                _sign_in(setup, client)
                path, submission = await _upload_for_read_test(setup, client)
                await _reconcile(setup.sessions, setup.state)
                from types import SimpleNamespace

                progress = await client.get(path)
                assert progress.status_code == 200, progress.text
                recording_id = UUID(progress.json()["recording_id"])
                # Native decoding is a separate worker proof. This route test
                # seeds a fictional, complete signal to isolate retry semantics.
                await seed_measured_fixture(
                    setup.sessions,
                    SimpleNamespace(recording_id=recording_id),
                    signal_payload=_signal(
                        source_sha256=hashlib.sha256(_wav_one_second_48k()).hexdigest()
                    ),
                )
                first_response = await client.post(
                    path + "/plan/quote", headers={"Origin": ORIGIN, "Idempotency-Key": "original"}
                )
                assert first_response.status_code == 201, first_response.text
                first = first_response.json()

                async def accept(plan, key):
                    return await client.post(
                        path + "/plan",
                        json={
                            "plan_id": plan["id"],
                            "plan_fingerprint": plan["plan_fingerprint"],
                            "privacy_revision": plan["privacy_revision"],
                            "accepted": True,
                        },
                        headers={"Origin": ORIGIN, "Idempotency-Key": key},
                    )

                assert (await accept(first, "original:accept")).status_code == 202
                queued = await client.get(path)
                assert queued.status_code == 200
                queued_body = queued.json()
                assert queued_body["current_stage"] == "C2"
                assert queued_body["plan_state"] == "active"
                assert queued_body["terminal_state"] is None
                assert [row["stage"] for row in queued_body["stage_progress"]] == [
                    f"C{index}" for index in range(7)
                ]
                queued_c2 = queued_body["stage_progress"][2]
                assert queued_c2 == {
                    "stage": "C2",
                    "state": "queued",
                    "started_at": None,
                    "finished_at": None,
                }
                # Existing clients keep the original bounded task rows.
                assert queued_body["stages"] == [{"stage": "C2", "state": "queued"}]
                failed_broker = (
                    TokenLimitBroker(_wav_one_second_48k())
                    if invalid_answer
                    else TranscodeFailedBroker(_wav_one_second_48k())
                    if transcode
                    else RefusalBroker(retry_after=0)
                )
                worker = ConversationInferenceWorker(
                    setup.sessions, setup.runtime.storage, failed_broker, authority=setup.authority
                )
                assert await worker.run_once()
                if invalid_answer:

                    async def expire(claim, expected_attempt):
                        async with setup.sessions() as db, db.begin():
                            leased = await db.get(Job, claim.job_id)
                            assert leased.attempt_count == expected_attempt
                            leased.leased_until = datetime.now(UTC) - timedelta(seconds=1)

                    if failure == "before_dispatch":
                        for expected_attempt in (2, 3):
                            claim = await worker.claim()
                            assert claim is not None
                            await expire(claim, expected_attempt)
                    else:
                        assert await worker.run_once()
                        claim = await worker.claim()
                        assert claim is not None

                        def crash_after_receipt(*args, **kwargs):
                            raise RuntimeError("synthetic provider worker crash")

                        with monkeypatch.context() as patch:
                            patch.setattr(worker, "_save_raw", crash_after_receipt)
                            with pytest.raises(
                                RuntimeError, match="synthetic provider worker crash"
                            ):
                                await worker._dispatch(claim)
                        await expire(claim, 3)
                    assert not await worker.run_once()
                    assert failed_broker.calls == expected_failed_calls
                scheduler = ProcessingPlanScheduler(setup.sessions, setup.authority)
                await _make_due(setup, UUID(first["id"]))
                assert await scheduler.step()
                async with setup.sessions() as db:
                    usage = await db.scalar(
                        select(ConversationAcquisitionUsage).where(
                            ConversationAcquisitionUsage.submission_id == submission
                        )
                    )
                    original = await db.scalar(
                        select(ConversationInferenceTask).where(
                            ConversationInferenceTask.recording_id == UUID(first["recording_id"])
                        )
                    )
                    original_job = await db.get(Job, original.job_id)
                    original_intent = original.intent
                    dispatch = original_job.dispatch_started_at
                    if invalid_answer:
                        assert (
                            original_job.provider_receipt["validation_state"] == "provider_returned"
                        )
                        assert original_job.failure_detail["failure_code"] == (
                            "conversation_provider_result_validation_failed"
                        )
                        assert original_job.failure_detail["code"] == gemini_audio.ANSWER_TOO_LONG
                        assert original_job.status == "dead_letter"
                        assert original_job.delivery_ambiguous_at is None
                        recovery = await db.scalar(
                            select(AuditEvent).where(
                                AuditEvent.action == "conversation.provider_job_recovery_required",
                                AuditEvent.resource_id == str(original_job.id),
                            )
                        )
                        original_run = await db.get(ConversationRun, original.run_id)
                        assert recovery.occurred_at == original_run.completed_at
                        # In-job resends archive each refused answer; those still
                        # leave the allowance free (cap 1 below).
                        archived = list(
                            await db.scalars(
                                select(AuditEvent).where(
                                    AuditEvent.action
                                    == "conversation.gemini_audio_validation_retry",
                                    AuditEvent.resource_id == str(original_job.id),
                                )
                            )
                        )
                        assert bool(archived) is (failure == "after_receipt")
                    else:
                        assert original_job.provider_receipt is None
                    if transcode:
                        assert original_job.failure_detail["failure_code"] == (
                            "conversation_gemini_audio_transcode_failed"
                        )
                        assert original_job.status == "dead_letter"
                        assert original.state == "failed"
                    assert (
                        await acquisition_seconds(
                            db, tenant_id=usage.tenant_id, person_id=usage.person_id
                        )
                    ) == 0
                failed = await client.get(path)
                assert failed.status_code == 200
                assert (failed.json()["run_state"], failed.json()["minute_state"]) == (
                    "failed",
                    "released",
                )
                assert failed.json()["retry_available"] is retry_passes
                assert failed.json()["terminal_state"] == "failed"
                assert failed.json()["current_stage"] == "C2"
                assert failed.json()["plan_state"] == "held"
                failed_c2 = failed.json()["stage_progress"][2]
                assert failed_c2["state"] == ("failed" if transcode else "uncertain")
                assert failed_c2["started_at"] == dispatch.isoformat()
                assert failed_c2["finished_at"] is not None
                client.cookies.clear()
                client.cookies.set("ac_xray_guest", setup.stranger.token)
                assert (await client.get(path)).status_code == 404
                _sign_in(setup, client)
                setup.clock[0] = datetime.now(UTC)

                async def prepare(key):
                    return await client.post(
                        path + "/retry", headers={"Origin": ORIGIN, "Idempotency-Key": key}
                    )

                if not retry_passes:
                    denied = await prepare("retry:limited")
                    assert denied.status_code == 403
                    assert denied.json()["detail"] == (
                        "This recording's approved provider allowance is used."
                    )
                    assert denied.headers["cache-control"] == "private, no-store"
                    async with setup.sessions() as db:
                        events = list(
                            await db.scalars(
                                select(ConversationReportMinuteEvent).where(
                                    ConversationReportMinuteEvent.usage_id == usage.id
                                )
                            )
                        )
                        assert [e.kind for e in events] == ["released"]
                        plans = list(
                            await db.scalars(
                                select(ConversationProcessingPlan).where(
                                    ConversationProcessingPlan.recording_id == original.recording_id
                                )
                            )
                        )
                        assert len(plans) == 1
                    assert failed_broker.calls == 1
                    return
                # Two tabs retry the same key. Both recover the same durable
                # plan; no extra source reservation, task or provider send.
                prepared, replay = await asyncio.gather(
                    prepare("retry:owner"), prepare("retry:owner")
                )
                assert prepared.status_code == replay.status_code == 201
                assert prepared.json()["id"] == replay.json()["id"]
                fresh = prepared.json()
                assert fresh["state"] == "quoted" and not fresh["accepted"]
                assert (await prepare("retry:other-tab")).status_code == 409
                accepted = await accept(fresh, "retry:owner:accept")
                assert accepted.status_code == 202
                assert (await accept(fresh, "retry:owner:accept")).status_code == 202
                retrying = (await client.get(path)).json()
                assert retrying["current_stage"] == "C2"
                assert retrying["terminal_state"] is None
                assert retrying["stage_progress"][2] == {
                    "stage": "C2",
                    "state": "queued",
                    "started_at": None,
                    "finished_at": None,
                }
                broker = ReportingBroker(_wav_one_second_48k())
                worker.broker = broker
                observed_stages = set()
                for _ in range(8):
                    await worker.run_once()
                    await _make_due(setup, UUID(fresh["id"]))
                    await scheduler.step()
                    live = (await client.get(path)).json()
                    observed_stages.add(live["current_stage"])
                    assert live["has_report"] == (live["terminal_state"] == "done")
                assert broker.split_audio_calls == int(invalid_answer)
                assert {"C4", "C5", "C6"} <= observed_stages
                progress = (await client.get(path)).json()
                assert (progress["run_state"], progress["minute_state"]) == ("done", "delivered")
                assert progress["current_stage"] == "C6"
                assert progress["terminal_state"] == "done"
                assert progress["plan_state"] == "completed"
                assert all(row["state"] == "completed" for row in progress["stage_progress"])
                assert all(row["finished_at"] is not None for row in progress["stage_progress"])
                assert all(
                    row["started_at"] is not None
                    for row in progress["stage_progress"]
                    if row["stage"] in {"C2", "C4", "C5"}
                )
                assert all(
                    row["started_at"] is None
                    for row in progress["stage_progress"]
                    if row["stage"] in {"C0", "C3", "C6"}
                )
                assert (await client.get(path + "/report")).status_code == 200
                async with setup.sessions() as db:
                    events = list(
                        await db.scalars(
                            select(ConversationReportMinuteEvent)
                            .where(ConversationReportMinuteEvent.usage_id == usage.id)
                            .order_by(ConversationReportMinuteEvent.revision)
                        )
                    )
                    assert [e.kind for e in events] == [
                        "released",
                        "reserved",
                        "reserved",
                        "delivered",
                    ]
                    assert (
                        await acquisition_seconds(
                            db, tenant_id=usage.tenant_id, person_id=usage.person_id
                        )
                    ) == 1
                    retained = await db.get(ConversationInferenceTask, original.run_id)
                    job = await db.get(Job, original.job_id)
                    assert retained.intent == original_intent
                    assert retained.state == ("failed" if transcode else "uncertain")
                    assert job.dispatch_started_at == dispatch
                    assert job.attempt_count == (3 if invalid_answer else 1)
                    assert job.provider_receipt == original_job.provider_receipt
                assert broker.calls == 3 and failed_broker.calls == expected_failed_calls

                # Fictional, never-dispatched history rows push the real
                # selected runs/checkpoints outside both recent windows. The
                # exact current timeline must still return the saved evidence.
                async with setup.sessions() as db, db.begin():
                    recording = await db.get(ConversationRecording, UUID(first["recording_id"]))
                    current_plan = await db.get(ConversationProcessingPlan, UUID(fresh["id"]))
                    template = await db.scalar(
                        select(ConversationInferenceTask).where(
                            ConversationInferenceTask.run_id.in_(
                                UUID(value) for value in current_plan.progress["stage_run_ids"]
                            ),
                            ConversationInferenceTask.stage == "C4",
                        )
                    )
                    c2_row = await db.scalar(
                        select(ConversationCheckpoint).where(
                            ConversationCheckpoint.recording_id == recording.id,
                            ConversationCheckpoint.stage == "C2",
                        )
                    )
                    c3_row = await db.scalar(
                        select(ConversationCheckpoint).where(
                            ConversationCheckpoint.recording_id == recording.id,
                            ConversationCheckpoint.stage == "C3",
                        )
                    )
                    parents = tuple(
                        verified_checkpoint(row, binding_for(recording)) for row in (c2_row, c3_row)
                    )
                    history_at = datetime.now(UTC)
                    for index in range(260):
                        payload = {"fixture_index": index}
                        checkpoint = build_checkpoint(
                            binding_for(recording),
                            "C4",
                            "fictional-history-v1",
                            payload,
                            parents,
                            content_hash(payload),
                        )
                        db.add(
                            ConversationCheckpoint(
                                id=uuid4(),
                                tenant_id=recording.tenant_id,
                                person_id=recording.person_id,
                                recording_id=recording.id,
                                cache_key=checkpoint.cache_key,
                                manifest_sha256=checkpoint.manifest_sha256,
                                payload_sha256=checkpoint.payload_sha256,
                                stage="C4",
                                manifest=checkpoint.as_dict(),
                                payload=payload,
                                created_at=history_at,
                            )
                        )
                    run_ids, jobs = [uuid4() for _ in range(128)], []
                    for identifier in run_ids:
                        job = Job(
                            id=uuid4(),
                            tenant_id=recording.tenant_id,
                            kind="fixture.progress-history",
                            dedupe_key=str(identifier),
                            payload={"schema": 1, "run_id": str(identifier)},
                        )
                        jobs.append(job)
                        db.add(job)
                    await db.flush()
                    for identifier, job in zip(run_ids, jobs, strict=True):
                        db.add(
                            ConversationRun(
                                id=identifier,
                                tenant_id=recording.tenant_id,
                                person_id=recording.person_id,
                                recording_id=recording.id,
                                request_key=str(identifier),
                                intent_sha256=template.intent_sha256,
                                recipe_revision="fictional-history-v1",
                                generation=recording.generation,
                                state="queued",
                                job_id=job.id,
                                created_at=history_at,
                            )
                        )
                    await db.flush()
                    for identifier, job in zip(run_ids, jobs, strict=True):
                        db.add(
                            ConversationInferenceTask(
                                run_id=identifier,
                                tenant_id=recording.tenant_id,
                                person_id=recording.person_id,
                                recording_id=recording.id,
                                session_id=template.session_id,
                                processing_lease_id=template.processing_lease_id,
                                job_id=job.id,
                                quote_id=template.quote_id,
                                generation=recording.generation,
                                stage="C4",
                                cache_key=content_hash({"history_run": str(identifier)}),
                                input_sha256=template.input_sha256,
                                intent_sha256=template.intent_sha256,
                                intent=template.intent,
                                state="queued",
                                created_at=history_at,
                            )
                        )
                archived = await client.get(path)
                assert archived.status_code == 200, archived.text
                assert len(archived.json()["stages"]) == 128
                assert archived.json()["stage_progress"] == progress["stage_progress"]
                assert archived.json()["terminal_state"] == "done"
                assert broker.calls == 3 and failed_broker.calls == expected_failed_calls
        finally:
            await setup.engine.dispose()

    run(exercise())


@pytest.mark.parametrize("language", ["hi-Deva+en", "mr-Deva+en"])
def test_expired_quote_retry_retains_its_language_without_provider_dispatch(
    postgres_harness: Any, tmp_path: Path, language: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    import hashlib
    from types import SimpleNamespace

    from ac_platform.conversation_intelligence import processing_plan

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path, gemini=True)
        setup.native.validate_source = ValidationFixtureRuntime().validate_source
        try:
            async with setup.sessions() as db, db.begin():
                db.add(
                    ConversationAnalysisSettings(
                        id=uuid4(),
                        tenant_id=setup.authority.operations_tenant_id,
                        person_id=setup.state.person_id,
                        session_id=setup.state.session_id,
                        revision=1,
                        c4_max_requests=1,
                        c4_max_completion_tokens=1_400,
                        c5_max_completion_tokens=3_200,
                        c5_output_profile="detailed",
                        c5_coaching_prompt_revision="coaching-v4",
                        report_language_default="en",
                        created_at=setup.state.now,
                    )
                )
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                _sign_in(setup, client)
                path, submission = await _upload_for_read_test(setup, client)
                await _reconcile(setup.sessions, setup.state)
                recording_id = UUID((await client.get(path)).json()["recording_id"])
                await seed_measured_fixture(
                    setup.sessions,
                    SimpleNamespace(recording_id=recording_id),
                    signal_payload=_signal(
                        source_sha256=hashlib.sha256(_wav_one_second_48k()).hexdigest()
                    ),
                )
                quoted = await client.post(
                    path + "/plan/quote",
                    json={"report_language": language},
                    headers={"Origin": ORIGIN, "Idempotency-Key": "language-original"},
                )
                assert quoted.status_code == 201, quoted.text
                first = quoted.json()
                assert first["report_language"] == language
                async with setup.sessions() as db:
                    row = await db.get(ConversationProcessingPlan, UUID(first["id"]))
                    original_manifest = dict(row.manifest)
                after_budget = datetime.fromtimestamp(first["expires_at_epoch"], UTC) + timedelta(
                    seconds=1
                )
                # Advance this coordinator's SQL clock, preserving the actual
                # immutable deadline, manifest, consent and database guards.
                with monkeypatch.context() as patch:
                    patch.setattr(
                        processing_plan,
                        "func",
                        SimpleNamespace(clock_timestamp=lambda: literal(after_budget)),
                    )
                    assert await ProcessingPlanScheduler(setup.sessions, setup.authority).step()
                setup.clock[0] = after_budget
                failed = (await client.get(path)).json()
                assert (failed["run_state"], failed["minute_state"], failed["retry_available"]) == (
                    "failed",
                    "released",
                    True,
                )
                refused = await client.post(
                    path + "/retry",
                    headers={"Origin": ORIGIN, "Idempotency-Key": "language-retry"},
                )
                assert refused.status_code == 403
                assert (await client.get(path)).json()["minute_state"] == "released"
                # The original synthetic stage authority also expired. Supply
                # a new validated fixture policy with identical route/caps;
                # production never renews provider approval through retry.
                bundle = setup.bundle_box["bundle"]
                policy = bundle.acquisition_policy
                renewed = policy.model_copy(
                    update={
                        "id": uuid4(),
                        "stages": tuple(
                            item.model_copy(update={"expires_at_epoch": bundle.expires_at_epoch})
                            for item in policy.stages
                        ),
                    }
                )
                setup.bundle_box["bundle"] = type(bundle).model_validate_json(
                    bundle.model_copy(update={"acquisition_policy": renewed}).model_dump_json()
                )
                prepared = await client.post(
                    path + "/retry",
                    headers={"Origin": ORIGIN, "Idempotency-Key": "language-retry"},
                )
                assert prepared.status_code == 201, prepared.text
                fresh = prepared.json()
                assert fresh["id"] != first["id"]
                assert fresh["state"] == "quoted" and not fresh["accepted"]
                assert fresh["report_language"] == language
                async with setup.sessions() as db:
                    old = await db.get(ConversationProcessingPlan, UUID(first["id"]))
                    assert old.manifest == original_manifest and old.state == "held"
                    assert (
                        await db.scalar(
                            select(ConversationInferenceTask.run_id).where(
                                ConversationInferenceTask.recording_id == recording_id
                            )
                        )
                        is None
                    )
                    usage = await db.scalar(
                        select(ConversationAcquisitionUsage).where(
                            ConversationAcquisitionUsage.submission_id == submission
                        )
                    )
                    events = list(
                        await db.scalars(
                            select(ConversationReportMinuteEvent)
                            .where(ConversationReportMinuteEvent.usage_id == usage.id)
                            .order_by(ConversationReportMinuteEvent.revision)
                        )
                    )
                    assert [event.kind for event in events] == ["released", "reserved", "reserved"]
                    assert events[-1].plan_id == UUID(fresh["id"])
        finally:
            await setup.engine.dispose()

    run(exercise())
