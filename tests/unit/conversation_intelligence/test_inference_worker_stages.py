"""Focused worker routing tests for C2, C4 and C5 provider stages."""

from __future__ import annotations

import hashlib
import logging
from copy import deepcopy
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

import ac_platform.conversation_intelligence.inference_worker as worker_module
from ac_platform.conversation_intelligence.application import (
    ConversationConflict,
    ConversationDenied,
)
from ac_platform.conversation_intelligence.checkpoints import canonical, content_hash
from ac_platform.conversation_intelligence.inference_broker import InferenceBrokerError
from ac_platform.conversation_intelligence.inference_tasks import (
    prepare_coaching_input,
    prepare_fact_inputs,
    validate_fact_result,
)
from ac_platform.conversation_intelligence.inference_worker import (
    ConversationInferenceWorker,
    Scope,
    Work,
    _provider_returned_receipt,
    _safe_receipt_usage,
)
from ac_platform.conversation_intelligence.providers import ProviderResult
from ac_platform.conversation_intelligence.reporting_pipeline import StageRequest
from ac_platform.conversation_intelligence.reports import FactPacket, load_report_profile
from ac_platform.conversation_intelligence.storage import (
    CHUNK_BYTES,
    ObjectKey,
    ObjectKind,
    PrivateLocalRecordingStorage,
)


@pytest.mark.parametrize("reported", ["gpt-6-luna", "gpt-6-sol", None, "unsafe model text"])
def test_openai_returned_receipt_distinguishes_requested_and_reported_model(reported) -> None:
    result = _result(
        {"model": reported},
        provider="openai",
        model="gpt-6-luna",
        input_sha256="a" * 64,
    )
    receipt = _provider_returned_receipt(
        result, idempotency_key="synthetic-key", raw_blob_id=uuid4(), stage="C5"
    )
    assert receipt["model"] == "gpt-6-luna"
    assert receipt["reported_model"] == (
        reported if reported in {"gpt-6-luna", "gpt-6-sol"} else None
    )
    assert receipt["model_verified"] is (reported == "gpt-6-luna")
    assert receipt["validation_state"] == "provider_returned"
    assert receipt["actual_cost_paise"] is None
    assert receipt["response_sha256"] == hashlib.sha256(result.raw_json).hexdigest()


@pytest.mark.parametrize("split_audio", [True, False])
@pytest.mark.parametrize("person_waits", [True, False])
async def test_the_broker_is_told_only_the_options_that_are_asked_for(
    split_audio, person_waits
) -> None:
    broker = SimpleNamespace(execute=AsyncMock(return_value="answer"))
    worker = ConversationInferenceWorker.__new__(ConversationInferenceWorker)
    worker.broker = broker
    work = Work(uuid4(), uuid4(), 1, "conversation.infer_provider.v1")
    reservation = object()
    assert (
        await worker._execute_broker(
            work, reservation, b"audio", split_audio=split_audio, person_waits=person_waits
        )
        == "answer"
    )
    broker.execute.assert_awaited_once_with(
        reservation,
        b"audio",
        **({"split_audio": True} if split_audio else {}),
        **({"person_waits": True} if person_waits else {}),
    )


@pytest.mark.parametrize(
    ("reported_code", "logged_code"),
    [
        ("provider_http_429", "provider_http_429"),
        ("synthetic-child-key transcript words", "broker_failed"),
    ],
)
async def test_worker_warns_with_only_the_stable_broker_error(
    caplog, reported_code, logged_code
) -> None:
    error = InferenceBrokerError(reported_code)
    broker = SimpleNamespace(execute=AsyncMock(side_effect=error))
    worker = ConversationInferenceWorker.__new__(ConversationInferenceWorker)
    worker.broker = broker
    work = Work(uuid4(), uuid4(), 1, "conversation.infer_provider.v1")
    reservation = object()
    payload = b"private synthetic audio"
    with (
        caplog.at_level(logging.WARNING, logger=worker_module.__name__),
        pytest.raises(InferenceBrokerError) as caught,
    ):
        await worker._execute_broker(work, reservation, payload, split_audio=True)
    assert caught.value is error
    broker.execute.assert_awaited_once_with(reservation, payload, split_audio=True)
    (record,) = caplog.records
    assert record.levelno == logging.WARNING
    assert record.getMessage() == (
        f"conversation_inference_broker_failed code={logged_code} job_id={work.job_id}"
    )
    assert record.exc_info is None


def _transcript() -> dict[str, Any]:
    return {
        "source_sha256": "a" * 64,
        "revision": "scribe-r1",
        "timebase_id": "scribe-native-seconds",
        "duration_ms": 1_000,
        "segments": [
            {
                "id": "s1",
                "speaker_id": "speaker_1",
                "start_ms": 0,
                "end_ms": 900,
                "text": "The buyer asked about price.",
            }
        ],
    }


def _result(
    data: dict[str, Any],
    *,
    provider: str,
    model: str,
    input_sha256: str,
) -> ProviderResult:
    raw = canonical(data)
    return ProviderResult(
        provider=provider,
        model=model,
        request_id="synthetic-stage-request",
        response_sha256=hashlib.sha256(raw).hexdigest(),
        raw_json=raw,
        data=data,
        usage={"total_tokens": 0},
        input_sha256=input_sha256,
    )


def _scope(
    stage: str,
    prepared: Any,
    *,
    transcript: dict[str, Any] | None = None,
    profile: dict[str, Any] | None = None,
    request: StageRequest | None = None,
) -> Scope:
    plan = SimpleNamespace(
        prepared=prepared,
        checkpoint=SimpleNamespace(stage=stage),
        duration_ms=1_000,
        transcript=transcript,
        profile=profile,
        request=request,
    )
    return cast(
        Scope,
        SimpleNamespace(
            task=SimpleNamespace(stage=stage),
            recording=SimpleNamespace(),
            run=SimpleNamespace(),
            quoted=SimpleNamespace(),
            plan=plan,
        ),
    )


def test_openai_usage_receipt_preserves_cache_and_reasoning_breakdown() -> None:
    assert _safe_receipt_usage(
        {
            "input_tokens": 100,
            "output_tokens": 30,
            "total_tokens": 130,
            "cached_tokens": 20,
            "cache_write_tokens": 10,
            "reasoning_tokens": 5,
            "unrecognized": 999,
        }
    ) == {
        "input_tokens": 100,
        "output_tokens": 30,
        "total_tokens": 130,
        "cached_tokens": 20,
        "cache_write_tokens": 10,
        "reasoning_tokens": 5,
    }


def test_text_stages_send_prepared_bytes_without_reading_audio() -> None:
    transcript = _transcript()
    prepared = prepare_fact_inputs(transcript)[0]
    worker = ConversationInferenceWorker.__new__(ConversationInferenceWorker)

    def unexpected_audio_read(_: Any) -> bytes:
        raise AssertionError("C4 must not read source audio")

    cast(Any, worker)._audio = unexpected_audio_read
    scope = _scope("C4", prepared, transcript=transcript)

    assert worker._payload(scope) == prepared.payload


def test_c2_payload_still_uses_fenced_audio_loader() -> None:
    worker = ConversationInferenceWorker.__new__(ConversationInferenceWorker)
    calls: list[Any] = []

    def synthetic_audio(recording: Any, source_key: Any) -> bytes:
        calls.append((recording, source_key))
        return b"synthetic-audio"

    cast(Any, worker)._audio = synthetic_audio
    recording = object()
    scope = _scope("C2", SimpleNamespace(payload=b"c2-reference"))
    cast(Any, scope).recording = recording
    cast(Any, scope).source_key = ObjectKey(uuid4(), uuid4(), uuid4(), ObjectKind.SOURCE_AUDIO)

    assert worker._payload(scope) == b"synthetic-audio"
    assert calls == [(recording, scope.source_key)]


def test_c4_validation_binds_result_to_plan_transcript() -> None:
    transcript = _transcript()
    prepared = prepare_fact_inputs(transcript)[0]
    payload = {
        "overview": "The buyer raised a price question.",
        "observations": [
            {"fact": "The buyer asked about price.", "segment_id": "s1", "quote": "price"}
        ],
        "uncertainties": [],
    }
    scope = _scope("C4", prepared, transcript=transcript)

    output = ConversationInferenceWorker._validate(
        scope,
        _result(
            payload,
            provider=prepared.provider,
            model=prepared.model,
            input_sha256=prepared.input_sha256,
        ),
    )

    assert output.task == "facts"
    assert output.data()["source_sha256"] == transcript["source_sha256"]
    assert output.data()["covered_segment_ids"] == ["s1"]


def test_c5_validation_passes_plan_transcript_and_profile() -> None:
    transcript = _transcript()
    fact_input = prepare_fact_inputs(transcript)[0]
    fact_data = {
        "overview": "The buyer raised a price question.",
        "observations": [
            {"fact": "The buyer asked about price.", "segment_id": "s1", "quote": "price"}
        ],
        "uncertainties": [],
    }
    facts = validate_fact_result(
        _result(
            fact_data,
            provider=fact_input.provider,
            model=fact_input.model,
            input_sha256=fact_input.input_sha256,
        ),
        fact_input,
        transcript,
    )
    profile = load_report_profile()
    prepared = prepare_coaching_input(
        transcript,
        [FactPacket.model_validate(facts.data())],
        profile=profile,
    )
    report = {
        "summary": "Qualitative draft.",
        "strengths": [],
        "missed_opportunities": [],
        "improvements": [],
        "objection_analysis": [],
        "closing_analysis": [],
        "verdict": "Human review is required.",
        "review_status": "draft_not_dipak_adjudicated",
    }
    from tests.conversation_overview_fixtures import overview_for

    report["overview"] = overview_for(report)
    scope = _scope(
        "C5",
        prepared,
        transcript=transcript,
        profile=profile,
        request=StageRequest(
            stage="C5",
            transcript_checkpoint_id=uuid4(),
            fact_checkpoint_ids=(uuid4(),),
            profile=profile,
        ),
    )

    output = ConversationInferenceWorker._validate(
        scope,
        _result(
            report,
            provider=prepared.provider,
            model=prepared.model,
            input_sha256=prepared.input_sha256,
        ),
    )

    assert output.task == "coaching"
    assert output.profile_revision == profile["revision"]
    assert output.data()["source_sha256"] == transcript["source_sha256"]


def test_unknown_stage_cannot_become_a_provider_payload() -> None:
    worker = ConversationInferenceWorker.__new__(ConversationInferenceWorker)

    with pytest.raises(ConversationConflict, match="stage is invalid"):
        worker._payload(_scope("C6", SimpleNamespace(payload=b"prepared")))


def test_save_raw_streams_provider_response_in_storage_chunks(tmp_path) -> None:
    storage = PrivateLocalRecordingStorage(tmp_path / "objects")
    worker = ConversationInferenceWorker.__new__(ConversationInferenceWorker)
    worker.storage = storage
    tenant_id, recording_id, run_id = uuid4(), uuid4(), uuid4()
    scope = cast(
        Scope,
        SimpleNamespace(
            task=SimpleNamespace(tenant_id=tenant_id, run_id=run_id),
            recording=SimpleNamespace(id=recording_id),
        ),
    )
    raw = b"provider-response" * ((CHUNK_BYTES // 17) + 2)
    raw = raw[: CHUNK_BYTES + 17]
    result_value = ProviderResult(
        provider="elevenlabs",
        model="scribe_v2",
        request_id="synthetic-large-response",
        response_sha256=hashlib.sha256(raw).hexdigest(),
        raw_json=raw,
        data={},
        usage={"total_tokens": 0},
        input_sha256="a" * 64,
    )

    worker._save_raw(scope, result_value)

    key = ObjectKey(tenant_id, recording_id, run_id, ObjectKind.PROVIDER_RESPONSE)
    assert b"".join(storage.iter_bytes(key, expected_sha256=result_value.response_sha256)) == raw


@pytest.mark.asyncio
@pytest.mark.parametrize("revision", ["coaching-v6", "coaching-v7", "legacy", "drifted_template"])
async def test_worker_checks_queued_c5_legacy_provenance_drift_and_revision_gates(
    monkeypatch: pytest.MonkeyPatch,
    revision: str,
) -> None:
    run_id, job_id = uuid4(), uuid4()
    tenant_id, person_id, recording_id = uuid4(), uuid4(), uuid4()
    task = SimpleNamespace(
        run_id=run_id,
        job_id=job_id,
        tenant_id=tenant_id,
        person_id=person_id,
        recording_id=recording_id,
        state="queued",
        erased_at=None,
        generation=1,
        stage="C5",
        intent={"request": {"coaching_prompt_revision": revision}},
    )
    run = SimpleNamespace(
        state="queued",
        generation=1,
        job_id=job_id,
        tenant_id=tenant_id,
        person_id=person_id,
        recording_id=recording_id,
    )
    recording = SimpleNamespace(state="ready", generation=1, id=recording_id)
    application = SimpleNamespace(
        admit=AsyncMock(return_value=datetime.now(UTC)),
        get=AsyncMock(),
        _recording=AsyncMock(return_value=recording),
    )
    database = SimpleNamespace(scalar=AsyncMock(side_effect=[task, task, run]))
    monkeypatch.setattr(
        worker_module,
        "ConversationApplication",
        lambda _database, *, clock: application,
    )
    monkeypatch.setattr(worker_module, "actor_from_row", lambda _task: object())
    worker = ConversationInferenceWorker.__new__(ConversationInferenceWorker)
    worker.clock = lambda: datetime.now(UTC)
    worker.authority = None
    job = SimpleNamespace(
        payload={"schema": 1, "run_id": str(run_id)},
        id=job_id,
        tenant_id=tenant_id,
    )

    if revision in {"legacy", "drifted_template"}:
        from tests.unit.conversation_intelligence.test_coaching_source_context import (
            source_and_facts,
        )

        transcript, packet = source_and_facts()
        prepared = prepare_coaching_input(transcript, [packet], profile=load_report_profile())
        intent = {"input": prepared.as_dict(), "request": {}}
        saved = deepcopy(intent)
        if revision == "legacy":
            saved["input"].pop("prompt_provenance")
        else:
            saved["input"]["prompt_provenance"]["template_sha256"] = "0" * 64
        checkpoint = SimpleNamespace(stage="C5", cache_key="fictional-cache-key")
        plan = SimpleNamespace(
            prepared=prepared,
            checkpoint=checkpoint,
            recipe_revision="qualitative-coaching-v1",
            intent=lambda: deepcopy(intent),
        )
        task.intent, task.intent_sha256 = deepcopy(saved), content_hash(saved)
        task.input_sha256, task.cache_key = prepared.input_sha256, checkpoint.cache_key
        task.quote_id, run.recipe_revision = uuid4(), plan.recipe_revision
        service = SimpleNamespace(
            plan_task=AsyncMock(return_value=plan),
            _quote=AsyncMock(return_value=(object(), None, None)),
        )
        monkeypatch.setattr(worker_module, "ConversationInference", lambda *args, **kwargs: service)
        if revision == "legacy":
            assert (await worker._scope(database, job)).plan is plan
            service._quote.assert_awaited_once()
        else:
            with pytest.raises(ConversationConflict, match="immutable provider input changed"):
                await worker._scope(database, job)
            service._quote.assert_not_awaited()
        assert task.intent == saved and content_hash(task.intent) == task.intent_sha256
    else:
        with pytest.raises(ConversationDenied, match="AC-SVAL-01 Gate 2"):
            await worker._scope(database, job)

    assert database.scalar.await_count == 3
    application.get.assert_awaited_once()
