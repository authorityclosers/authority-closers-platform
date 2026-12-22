"""Failed provider jobs keep a content-free failure detail on disposable PostgreSQL."""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, func, select, text, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from ac_platform.audit.models import AuditEvent
from ac_platform.conversation_intelligence import failure_detail as failure_detail_module
from ac_platform.conversation_intelligence import gemini_audio, speaker_auto
from ac_platform.conversation_intelligence.application import ConversationApplication
from ac_platform.conversation_intelligence.checkpoints import canonical
from ac_platform.conversation_intelligence.entitlements import (
    BudgetAccount,
    MinuteAccount,
    MinuteGrant,
    Reservation,
    grant_minutes,
)
from ac_platform.conversation_intelligence.failure_detail import (
    FAILURE_DETAIL_MAX_BYTES,
    FAILURE_DETAIL_SCHEMA,
    canonical_failure_detail,
)
from ac_platform.conversation_intelligence.inference import (
    INFERENCE_JOB,
    ConversationInference,
    binding_for,
    verified_checkpoint,
)
from ac_platform.conversation_intelligence.inference_tasks import InferenceTaskError
from ac_platform.conversation_intelligence.inference_worker import (
    ConversationInferenceWorker,
    Scope,
)
from ac_platform.conversation_intelligence.models import (
    ConversationBudgetAccount,
    ConversationCheckpoint,
    ConversationInferenceTask,
    ConversationMinuteAccount,
    ConversationRecording,
)
from ac_platform.conversation_intelligence.providers import ProviderResult
from ac_platform.conversation_intelligence.reporting_pipeline import StageRequest
from ac_platform.conversation_intelligence.reports import REPORT_VALIDATOR_REVISION
from ac_platform.conversation_intelligence.safe_stage_retry import require_retry_predecessor
from ac_platform.conversation_intelligence.storage import (
    ObjectKey,
    ObjectKind,
    provider_retry_blob_id,
)
from ac_platform.outbox.models import Job
from ac_platform.outbox.repository import JobRepository, RetryPolicy
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_failure_observation_postgresql import seed_measured_fixture
from tests.database.test_conversation_inference_postgresql import _provider_quote
from tests.database.test_conversation_postgresql import ROOT, run
from tests.database.test_conversation_reporting_guards_postgresql import _queued_c5
from tests.database.test_conversation_reporting_pipeline_postgresql import (
    ReportingBroker,
    completed_checkpoint,
    enqueue,
    text_quote,
)
from tests.database.test_conversation_worker_postgresql import _prepare as prepare_local
from tests.unit.conversation_intelligence.test_alignment import _signal

SENTINEL = "sentinel_9f3c_private_words"
SITE = re.compile(r"^[A-Za-z0-9_.]+\.py:\d+:[A-Za-z0-9_<>]+$")
CODE = re.compile(r"^[a-z0-9_]{1,60}$")
CATCH_ALL = "conversation_provider_result_validation_failed"


@pytest.fixture
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


class TamperingBroker(ReportingBroker):
    """Return the synthetic Groq response after one content-level edit."""

    def __init__(
        self,
        data: bytes,
        *,
        facts: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
        coaching: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
        elevenlabs_malformed: bool = False,
    ) -> None:
        super().__init__(data, elevenlabs_malformed=elevenlabs_malformed)
        self.facts = facts
        self.coaching = coaching

    async def execute(
        self, reservation: Reservation, payload: bytes, *, split_audio: bool = False
    ) -> ProviderResult:
        result = await super().execute(reservation, payload, split_audio=split_audio)
        if reservation.quote.provider_id != "groq":
            return result
        user = json.loads(payload)["messages"][1]["content"]
        tamper = self.facts if user.startswith("{") else self.coaching
        if tamper is None:
            return result
        content = json.loads(result.data["choices"][0]["message"]["content"])
        envelope = {"choices": [{"message": {"content": json.dumps(tamper(content))}}]}
        raw = canonical(envelope)
        return ProviderResult(
            provider=result.provider,
            model=result.model,
            request_id=result.request_id,
            response_sha256=hashlib.sha256(raw).hexdigest(),
            raw_json=raw,
            data=envelope,
            usage=result.usage,
            input_sha256=result.input_sha256,
        )


async def _job_for(sessions: Any, view: dict[str, Any]) -> Job:
    async with sessions() as db:
        task = await db.get(ConversationInferenceTask, UUID(view["id"]))
        assert task is not None
        job = await db.get(Job, task.job_id)
        assert isinstance(job, Job)
        return job


def _assert_detail(job: Job, *, stage: str, sentinel: str | None = None) -> dict[str, Any]:
    assert job.status == "dead_letter"
    assert job.last_error is not None
    detail = job.failure_detail
    assert detail is not None
    assert detail["schema"] == FAILURE_DETAIL_SCHEMA
    assert detail["stage"] == stage
    assert detail["failure_code"] == job.last_error
    assert isinstance(detail["code"], str) and CODE.match(detail["code"])
    assert isinstance(detail["site"], str) and SITE.match(detail["site"])
    assert detail["validator_revision"] == (
        REPORT_VALIDATOR_REVISION if stage in {"C4", "C5"} else None
    )
    text = canonical_failure_detail(detail)
    assert len(text) <= FAILURE_DETAIL_MAX_BYTES
    if sentinel is not None:
        assert sentinel not in text
    return detail


async def _through_c2(
    postgres_harness: Any, tmp_path: Path, broker: ReportingBroker
) -> tuple[Any, Any, Any, ConversationInferenceWorker, dict[str, Any]]:
    """Queue and run the C2 stage with ``broker``; return the C2 task view."""

    prepared = await prepare_local(postgres_harness, tmp_path)
    assert await prepared.worker.run_once()
    engine = create_async_engine(postgres_harness.url)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    worker = ConversationInferenceWorker(sessions, prepared.storage, broker)
    quote_id, quote = await _provider_quote(
        sessions,
        prepared.state,
        prepared.recording_id,
        prepared.scope_id,
        hashlib.sha256(prepared.data).hexdigest(),
    )
    asr = await enqueue(sessions, prepared, quote_id, quote, None, "detail-asr")
    assert await worker.run_once()
    return prepared, engine, sessions, worker, asr


def test_c5_strict_model_failure_stores_stage_code_site_and_errors_without_content(
    postgres_harness: Any, tmp_path: Path
) -> None:
    def break_summary(content: dict[str, Any]) -> dict[str, Any]:
        return {**content, "summary": [SENTINEL]}

    async def exercise() -> None:
        tampering = TamperingBroker(b"synthetic", coaching=break_summary)
        prepared, engine, sessions, broker, worker, view = await _queued_c5(
            postgres_harness, tmp_path, tampering
        )
        try:
            assert await worker.run_once()
            job = await _job_for(sessions, view)
            detail = _assert_detail(job, stage="C5", sentinel=SENTINEL)
            assert job.last_error == "conversation_report_payload_invalid"
            assert detail["code"] == "report_payload_invalid"
            assert detail["site"].endswith(":parse_report_draft")
            assert {"loc": "summary", "type": "string_type"} in detail["errors"]
        finally:
            await engine.dispose()

    run(exercise())


def test_catch_all_code_keeps_inner_code_and_drops_exception_message(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        prepared, engine, sessions, broker, worker, view = await _queued_c5(
            postgres_harness, tmp_path
        )
        try:

            async def dispatch(_work: Any) -> None:
                try:
                    raise RuntimeError(f"private detail {SENTINEL}")
                except RuntimeError as cause:
                    raise InferenceTaskError("task_payload_source_context_mismatch") from cause

            monkeypatch.setattr(worker, "_dispatch", dispatch)
            assert await worker.run_once()
            job = await _job_for(sessions, view)
            assert job.last_error == CATCH_ALL
            detail = job.failure_detail
            assert detail is not None
            assert detail["failure_code"] == CATCH_ALL
            assert detail["code"] == "task_payload_source_context_mismatch"
            assert detail["stage"] == "C5"
            assert SENTINEL not in canonical_failure_detail(detail)
            assert "private detail" not in canonical_failure_detail(detail)
        finally:
            await engine.dispose()

    run(exercise())


def test_c2_failure_stores_its_stage_without_a_validator_revision(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        broker = TamperingBroker(b"synthetic", elevenlabs_malformed=True)
        prepared, engine, sessions, worker, asr = await _through_c2(
            postgres_harness, tmp_path, broker
        )
        try:
            job = await _job_for(sessions, asr)
            _assert_detail(job, stage="C2")
        finally:
            await engine.dispose()

    run(exercise())


@pytest.mark.parametrize("org_lane_cap", [None, 1])
def test_gemini_c2_precheck_exception_keeps_returned_answer_and_allows_retry(
    postgres_harness: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    org_lane_cap: int | None,
) -> None:
    plan_transcription = ConversationInference.plan_transcription

    async def plan_gemini(self: Any, recording: Any, **kwargs: Any) -> Any:
        kwargs.setdefault("route", ("gemini", gemini_audio.MODEL))
        return await plan_transcription(self, recording, **kwargs)

    monkeypatch.setattr(ConversationInference, "plan_transcription", plan_gemini)
    data = {"candidates": [{"finishReason": "MAX_TOKENS"}]}
    raw = canonical(data)
    response_sha256 = hashlib.sha256(raw).hexdigest()

    class TokenLimitBroker:
        async def execute(
            self, reservation: Reservation, payload: bytes, *, split_audio: bool = False
        ) -> ProviderResult:
            assert not split_audio
            return ProviderResult(
                "gemini",
                reservation.quote.provider_model,
                "synthetic-request",
                response_sha256,
                raw,
                data,
                {"promptTokenCount": 30},
                hashlib.sha256(payload).hexdigest(),
            )

    async def exercise() -> None:
        prepared = await prepare_local(postgres_harness, tmp_path)
        engine = create_async_engine(postgres_harness.url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        worker = ConversationInferenceWorker(
            sessions, prepared.storage, TokenLimitBroker(), org_lane_cap=org_lane_cap
        )
        validate = worker._validate
        validation_calls = 0

        def fail_precheck_once(scope: Scope, result: ProviderResult) -> Any:
            nonlocal validation_calls
            validation_calls += 1
            if validation_calls == 1:
                raise RuntimeError(SENTINEL)
            return validate(scope, result)

        monkeypatch.setattr(worker, "_validate", fail_precheck_once)
        try:
            source = hashlib.sha256(prepared.data).hexdigest()
            await seed_measured_fixture(
                sessions, prepared, signal_payload=_signal(source_sha256=source)
            )
            quote_id, quote = await _provider_quote(
                sessions,
                prepared.state,
                prepared.recording_id,
                prepared.scope_id,
                source,
                provider_id="gemini",
                provider_model=gemini_audio.MODEL,
                recipe_revision=gemini_audio.RECIPE,
                operation=gemini_audio.OPERATION,
                max_cost_paise=10,
            )
            view = await enqueue(
                sessions, prepared, quote_id, quote, None, "detail-gemini-precheck"
            )
            assert await worker.run_once()
            job = await _job_for(sessions, view)
            receipt = job.provider_receipt
            assert receipt is not None
            assert receipt["validation_state"] == "provider_returned"
            assert receipt["response_sha256"] == response_sha256

            run_id = UUID(view["id"])
            assert receipt["raw_blob_id"] == str(run_id)
            key = ObjectKey(
                prepared.state.tenant_id,
                prepared.recording_id,
                run_id,
                ObjectKind.PROVIDER_RESPONSE,
            )
            assert (
                b"".join(prepared.storage.iter_bytes(key, expected_sha256=response_sha256)) == raw
            )
            assert validation_calls == 2
            assert job.last_error == CATCH_ALL
            assert _assert_detail(job, stage="C2")["code"] == gemini_audio.ANSWER_TOO_LONG
            assert job.delivery_ambiguous_at is None

            async with sessions() as db:
                recording = await db.get(ConversationRecording, prepared.recording_id)
                assert recording is not None
                predecessor = await require_retry_predecessor(
                    db, recording, run_id, now=worker.clock()
                )
                assert predecessor.run_id == run_id
        finally:
            await engine.dispose()

    run(exercise())
    assert "gemini_audio_token_limit_precheck_failed RuntimeError" in caplog.messages
    assert SENTINEL not in caplog.text


@pytest.mark.parametrize("mode", ["success", "exhaust", "transient", "cap", "orphan", "lane_cap"])
def test_gemini_c2_retry_keeps_one_reservation_and_accounts_for_each_send(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, mode: str
) -> None:
    plan_transcription = ConversationInference.plan_transcription

    async def plan_gemini(self: Any, recording: Any, **kwargs: Any) -> Any:
        kwargs.setdefault("route", ("gemini", gemini_audio.MODEL))
        return await plan_transcription(self, recording, **kwargs)

    monkeypatch.setattr(ConversationInference, "plan_transcription", plan_gemini)
    monkeypatch.setattr(RetryPolicy, "delay_for_attempt", lambda *a, **k: timedelta(0))
    quote_limited = mode in {"cap", "orphan"}
    lane_capped = mode == "lane_cap"
    succeeds = mode in {"success", "transient", "lane_cap"}
    expected_sends = 1 if quote_limited else 2 if mode in {"transient", "lane_cap"} else 3
    duration_ms = 12 * 60_000
    charged_audio_ms = duration_ms + gemini_audio.OVERLAP_MS
    # What Gemini counts for 12.5 minutes of audio, and a transcript of that length.
    tokens_in, tokens_out = 24_000, 6_000
    sent: list[tuple[Reservation, bool]] = []
    budget_revisions: list[int] = []
    answer = {"segments": [{"speaker": "A", "start": "00:00", "end": "00:01", "text": "Hello"}]}

    async def exercise() -> None:
        prepared = await prepare_local(postgres_harness, tmp_path)
        engine = create_async_engine(postgres_harness.url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)

        class GeminiBroker:
            async def execute(
                self, reservation: Reservation, payload: bytes, *, split_audio: bool = False
            ) -> ProviderResult:
                sent.append((reservation, split_audio))
                async with sessions() as db:
                    budget = await db.get(ConversationBudgetAccount, prepared.scope_id)
                    assert budget is not None
                    snapshot = BudgetAccount.from_dict(budget.snapshot)
                    held = [r for r in snapshot.reservations if r.quote.provider_id == "gemini"]
                    assert held == [reservation]
                    assert held[0].state == "in_flight"
                    assert held[0].committed_paise == reservation.quote.max_cost_paise
                    budget_revisions.append(budget.revision)
                finish = "STOP" if succeeds and len(sent) == expected_sends else "MAX_TOKENS"
                response = {
                    "candidates": [
                        {
                            "finishReason": finish,
                            "content": {"parts": [{"text": json.dumps(answer)}]},
                        }
                    ],
                }
                data = {
                    "schema": gemini_audio.PARTS_SCHEMA,
                    "parts": [
                        {"offset_ms": 0, "response": response},
                        {"offset_ms": 600_000, "response": response},
                    ],
                }
                raw = canonical(data)
                return ProviderResult(
                    "gemini",
                    gemini_audio.MODEL,
                    "synthetic-request",
                    hashlib.sha256(raw).hexdigest(),
                    raw,
                    data,
                    {
                        "promptTokenCount": tokens_in,
                        "candidatesTokenCount": tokens_out,
                        gemini_audio.REQUEST_AUDIO_MS: charged_audio_ms,
                        gemini_audio.STANDARD_AUDIO_MS: charged_audio_ms,
                    },
                    hashlib.sha256(payload).hexdigest(),
                )

        try:
            # Use a synthetic measured 12-minute source and the real C2 checkpoint path.
            source = hashlib.sha256(prepared.data).hexdigest()
            await seed_measured_fixture(
                sessions,
                prepared,
                signal_payload=_signal(source_sha256=source, duration_ms=duration_ms),
            )
            async with sessions() as db, db.begin():
                minutes = await db.get(
                    ConversationMinuteAccount, (prepared.state.tenant_id, prepared.state.person_id)
                )
                assert minutes is not None
                minutes.snapshot = grant_minutes(
                    MinuteAccount.from_dict(minutes.snapshot),
                    MinuteGrant(
                        str(prepared.state.tenant_id),
                        str(prepared.state.person_id),
                        str(uuid4()),
                        600,
                        "synthetic-addon",
                        "fixture-admin",
                        "Synthetic retry test minutes",
                    ),
                ).as_dict()
            quote_id, quote = await _provider_quote(
                sessions,
                prepared.state,
                prepared.recording_id,
                prepared.scope_id,
                source,
                entitlement_seconds=duration_ms // 1000,
                provider_id="gemini",
                provider_model=gemini_audio.MODEL,
                recipe_revision=gemini_audio.RECIPE,
                operation=gemini_audio.OPERATION,
                max_cost_paise=600 if quote_limited else 1500,
            )
            view = await enqueue(sessions, prepared, quote_id, quote, None, "detail-gemini-asr")
            run_id = UUID(view["id"])
            broker = GeminiBroker()
            worker = ConversationInferenceWorker(
                sessions, prepared.storage, broker, org_lane_cap=1 if lane_capped else None
            )
            assert await worker.run_once()
            first = await _job_for(sessions, view)
            assert (first.status, first.attempt_count, first.max_attempts) == ("retry_wait", 1, 3)
            assert first.delivery_ambiguous_at is None
            first_receipt = first.provider_receipt
            assert first_receipt is not None
            assert first_receipt["usage"]["promptTokenCount"] == tokens_in
            rejected_blob = provider_retry_blob_id(run_id, 1)
            assert first_receipt["raw_blob_id"] == str(rejected_blob)
            assert first.failure_detail is not None
            assert first.failure_detail["code"] == gemini_audio.ANSWER_TOO_LONG

            if lane_capped:
                peer = ConversationInferenceWorker(
                    sessions, prepared.storage, broker, org_lane_cap=1
                )
                lock_for_dispatch = JobRepository.lock_for_dispatch
                competing_jobs: list[UUID] = []

                async def check_retry_handoff(
                    repository: JobRepository,
                    job: Job | UUID,
                    lease_token: UUID,
                    *,
                    recovery_generation: int,
                    provider_idempotency_key: str,
                ) -> Job:
                    if job == first.id and len(sent) == 1:
                        # The retry marker has committed and the effect has yet to lock the row.
                        async with sessions.begin() as db:
                            await db.execute(
                                update(Job)
                                .where(Job.id == first.id)
                                .values(updated_at=func.now() - timedelta(minutes=3))
                            )
                            waiting = await JobRepository(db).enqueue(
                                kind=INFERENCE_JOB,
                                dedupe_key=f"wait-behind-gemini-retry:{first.id}",
                                payload={},
                                tenant_id=prepared.state.tenant_id,
                                external_side_effect=True,
                            )
                            assert waiting.status == "queued"
                            competing_jobs.append(waiting.id)

                        assert await asyncio.wait_for(peer.claim(), timeout=5) is None
                        inflight = await _job_for(sessions, view)
                        assert inflight.status == "leased" and inflight.lease_token == lease_token
                        assert inflight.leased_until is not None
                        assert inflight.leased_until > datetime.now(UTC)
                        assert inflight.dispatch_started_at is not None
                        assert first.dispatch_started_at is not None
                        assert inflight.dispatch_started_at > first.dispatch_started_at
                        assert inflight.provider_idempotency_key == provider_idempotency_key
                        assert inflight.provider_receipt is None
                        assert inflight.provider_receipt_digest is None
                        assert inflight.receipt_recorded_at is None
                        assert inflight.failure_detail is None

                    return await lock_for_dispatch(
                        repository,
                        job,
                        lease_token,
                        recovery_generation=recovery_generation,
                        provider_idempotency_key=provider_idempotency_key,
                    )

                with monkeypatch.context() as patch:
                    patch.setattr(JobRepository, "lock_for_dispatch", check_retry_handoff)
                    assert await worker.run_once()
                next_work = await peer.claim()
                assert next_work is not None and [next_work.job_id] == competing_jobs
            elif mode == "transient":
                original_payload = worker._payload
                with monkeypatch.context() as patch:

                    def admission_failure(_scope: Scope) -> bytes:
                        raise OSError("synthetic transient read error")

                    patch.setattr(worker, "_payload", admission_failure)
                    assert await worker.run_once()
                assert worker._payload == original_payload
                assert len(sent) == 1
            else:
                assert await worker.run_once()
            if not quote_limited and not lane_capped:
                second = await _job_for(sessions, view)
                assert (second.status, second.attempt_count) == ("retry_wait", 2)
                assert await worker.run_once()
            assert not await worker.run_once()
            final = await _job_for(sessions, view)
            assert final.id == first.id
            assert (final.status, final.attempt_count) == (
                "succeeded" if succeeds else "dead_letter",
                2 if quote_limited or lane_capped else 3,
            )
            assert final.provider_receipt is not None
            assert final.provider_receipt["raw_blob_id"] == str(
                rejected_blob if quote_limited else run_id
            )
            assert final.provider_receipt["usage"]["promptTokenCount"] == (
                tokens_in * expected_sends
            )
            assert final.provider_receipt["usage"]["candidatesTokenCount"] == (
                tokens_out * expected_sends
            )
            assert final.provider_receipt["usage"][gemini_audio.REQUEST_AUDIO_MS] == (
                charged_audio_ms * expected_sends
            )
            assert len({revision for revision in budget_revisions}) == 1
            assert [split for _, split in sent] == [False, *([True] * (expected_sends - 1))]
            assert all(reservation == sent[0][0] for reservation, _ in sent)

            async with sessions() as db:
                task = await db.get(ConversationInferenceTask, run_id)
                recording = await db.get(ConversationRecording, prepared.recording_id)
                assert task is not None and recording is not None
                assert task.state == ("completed" if succeeds else "uncertain")
                if succeeds:
                    assert task.checkpoint_id is not None
                    checkpoint = await db.get(ConversationCheckpoint, task.checkpoint_id)
                    assert checkpoint is not None
                    verified_checkpoint(checkpoint, binding_for(recording))
                    transcript = checkpoint.payload
                    assert isinstance(transcript, dict)
                    assert transcript["duration_ms"] == duration_ms
                    assert transcript["provider_part_count"] == 2
                    assert speaker_auto.joined_from_parts(transcript)
                    predicted = {
                        "speakers": [
                            {"speaker_id": "speaker_0", "role": "salesperson"},
                            {"speaker_id": "speaker_1", "role": "prospect"},
                        ]
                    }
                    model_roles = {"speaker_0": "salesperson", "speaker_1": "prospect"}
                    assert speaker_auto.auto_decisions(predicted, model_roles, own_call=True)
                    assert (
                        speaker_auto.auto_decisions(
                            predicted,
                            model_roles,
                            own_call=True,
                            joined_parts=speaker_auto.joined_from_parts(transcript),
                        )
                        is None
                    )
                else:
                    assert task.checkpoint_id is None
                    assert (
                        await require_retry_predecessor(db, recording, run_id, now=worker.clock())
                        is task
                    )

                minutes = await db.get(
                    ConversationMinuteAccount, (prepared.state.tenant_id, prepared.state.person_id)
                )
                budget = await db.get(ConversationBudgetAccount, prepared.scope_id)
                assert minutes is not None and budget is not None
                budget_snapshot = BudgetAccount.from_dict(budget.snapshot)
                saved = [r for r in budget_snapshot.reservations if r.quote.provider_id == "gemini"]
                minute_reservations = [
                    r
                    for r in MinuteAccount.from_dict(minutes.snapshot).reservations
                    if r.reservation_id == str(run_id)
                ]
                assert saved == minute_reservations and len(saved) == 1
                assert saved[0].state == "settled"
                assert saved[0].committed_seconds == (quote.entitlement_seconds if succeeds else 0)
                # Each send costs its own tokens: 24,000 at $0.50 and 6,000 at $1.50 a million,
                # at Rs 100 a dollar, is 210 paise.
                settlement = saved[0].settlement
                assert settlement is not None
                assert settlement.actual_paise == 210 * expected_sends
                assert saved[0].committed_paise == settlement.actual_paise

                events = (
                    await db.scalars(
                        select(AuditEvent).where(
                            AuditEvent.action == "conversation.gemini_audio_validation_retry",
                            AuditEvent.resource_id == str(first.id),
                        )
                    )
                ).all()
                assert len(events) == expected_sends - 1
                assert all(
                    event.payload["prior_receipt"].get(
                        "attempt_usage", event.payload["prior_receipt"]["usage"]
                    )["promptTokenCount"]
                    == tokens_in
                    for event in events
                )
                if events:
                    assert any(event.payload["prior_receipt"] == first_receipt for event in events)

            key = ObjectKey(
                prepared.state.tenant_id,
                prepared.recording_id,
                rejected_blob,
                ObjectKind.PROVIDER_RESPONSE,
            )
            assert b"".join(
                prepared.storage.iter_bytes(key, expected_sha256=first_receipt["response_sha256"])
            )
            if quote_limited:
                # Simulate a retained blob from a claim whose count was restored backward.
                orphan_blob = ObjectKey(
                    key.tenant_id,
                    key.recording_id,
                    provider_retry_blob_id(run_id, 3),
                    ObjectKind.PROVIDER_RESPONSE,
                )
                prepared.storage.put(
                    orphan_blob,
                    (b"synthetic",),
                    expected_bytes=9,
                    expected_sha256=hashlib.sha256(b"synthetic").hexdigest(),
                )
            async with sessions() as db, db.begin():
                if mode == "orphan":
                    # Model a restored orphan on this disposable database only.
                    await db.execute(
                        text(
                            "ALTER TABLE conversation_inference_tasks "
                            "DROP CONSTRAINT fk_conversation_inference_tasks_job_id_jobs, "
                            "DISABLE TRIGGER conversation_inference_tasks_immutable"
                        )
                    )
                    task = await db.get(ConversationInferenceTask, run_id)
                    assert task is not None
                    task.job_id = uuid4()
                    await db.flush()
                    await db.execute(
                        text(
                            "ALTER TABLE conversation_inference_tasks "
                            "ENABLE TRIGGER conversation_inference_tasks_immutable"
                        )
                    )
                await ConversationApplication(db).request_deletion(
                    prepared.state.actor, prepared.recording_id, key="erase-gemini-retry-raw"
                )
            assert await prepared.worker.run_once()
            assert not prepared.storage.list_recording(
                prepared.state.tenant_id, prepared.recording_id
            )
        finally:
            await engine.dispose()

    run(exercise())


def test_c4_strict_model_failure_stores_its_stage_and_field_path(
    postgres_harness: Any, tmp_path: Path
) -> None:
    def add_unknown_key(content: dict[str, Any]) -> dict[str, Any]:
        # The sentinel is the provider's key itself (CTO repro), not only its value.
        return {**content, SENTINEL: "fictional value"}

    async def exercise() -> None:
        broker = TamperingBroker(b"synthetic", facts=add_unknown_key)
        prepared, engine, sessions, worker, asr = await _through_c2(
            postgres_harness, tmp_path, broker
        )
        try:
            c2 = await completed_checkpoint(sessions, asr)
            facts = StageRequest(stage="C4", transcript_checkpoint_id=c2)
            quote_id, quote = await text_quote(sessions, prepared, facts)
            view = await enqueue(sessions, prepared, quote_id, quote, facts, "detail-facts")
            assert await worker.run_once()
            job = await _job_for(sessions, view)
            detail = _assert_detail(job, stage="C4", sentinel=SENTINEL)
            assert job.last_error == "conversation_fact_packet_invalid"
            assert detail["code"] == "fact_packet_invalid"
            assert detail["errors"] == [{"loc": "<key>", "type": "extra_forbidden"}]
        finally:
            await engine.dispose()

    run(exercise())


def test_builder_failure_still_dead_letters_with_the_minimal_detail(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        prepared, engine, sessions, broker, worker, view = await _queued_c5(
            postgres_harness, tmp_path
        )
        try:

            def explode(*_args: Any, **_kwargs: Any) -> dict[str, Any]:
                raise RuntimeError("synthetic builder failure")

            monkeypatch.setattr(failure_detail_module, "_describe", explode)

            async def dispatch(_work: Any) -> None:
                raise InferenceTaskError("report_evidence_invalid")

            monkeypatch.setattr(worker, "_dispatch", dispatch)
            assert await worker.run_once()
            job = await _job_for(sessions, view)
            assert job.status == "dead_letter"
            assert job.last_error == "conversation_report_evidence_invalid"
            assert job.failure_detail == {
                "schema": FAILURE_DETAIL_SCHEMA,
                "failure_code": "conversation_report_evidence_invalid",
            }
        finally:
            await engine.dispose()

    run(exercise())
