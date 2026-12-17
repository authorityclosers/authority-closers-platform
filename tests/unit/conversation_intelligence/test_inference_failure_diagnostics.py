"""Failure details remain useful without retaining response or credential text."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from ac_platform.conversation_intelligence.inference_broker import InferenceBrokerError
from ac_platform.conversation_intelligence.inference_tasks import InferenceTaskError
from ac_platform.conversation_intelligence.inference_worker import (
    ConversationInferenceWorker,
    provider_failure_code,
)
from ac_platform.conversation_intelligence.storage import StorageError


@pytest.mark.parametrize(
    ("error", "expected"),
    [
        (
            InferenceTaskError("report_evidence_invalid"),
            "conversation_report_evidence_invalid",
        ),
        (
            InferenceTaskError("report_evidence_invalid: private words"),
            "conversation_provider_result_validation_failed",
        ),
        (
            InferenceTaskError("report_dimension_status_invalid"),
            "conversation_report_dimension_status_invalid",
        ),
        (
            InferenceTaskError("report_dimension_prospect_evidence_required"),
            "conversation_report_dimension_prospect_evidence_required",
        ),
        (
            InferenceTaskError("report_dimension_evidence_required"),
            "conversation_report_dimension_evidence_required",
        ),
        (
            InferenceTaskError("report_dimension_observation_invalid"),
            "conversation_provider_result_validation_failed",
        ),
        (
            InferenceTaskError("report_dimension_prospect_evidence_required: private words"),
            "conversation_provider_result_validation_failed",
        ),
        (
            InferenceTaskError("report_dimension_status_invalid: private response"),
            "conversation_provider_result_validation_failed",
        ),
        (
            InferenceTaskError("report_findings_invalid"),
            "conversation_report_findings_invalid",
        ),
        (
            InferenceTaskError("gemini_response_json_invalid"),
            "conversation_gemini_response_json_invalid",
        ),
        (
            InferenceTaskError("report_findings_invalid: private response"),
            "conversation_provider_result_validation_failed",
        ),
        (
            InferenceTaskError("report_evidence_quote_mismatch"),
            "conversation_report_evidence_quote_mismatch",
        ),
        (
            InferenceTaskError("fact_evidence_outside_chunk"),
            "conversation_fact_evidence_outside_chunk",
        ),
        (
            InferenceTaskError("report_evidence_quote_mismatch: private words"),
            "conversation_provider_result_validation_failed",
        ),
        (
            InferenceTaskError("report_evidence_quote_mismatch", "private words"),
            "conversation_provider_result_validation_failed",
        ),
        (
            ValueError("report_evidence_quote_mismatch"),
            "conversation_provider_execution_unresolved",
        ),
        (
            RuntimeError("https://provider.invalid/?key=private-value"),
            "conversation_provider_execution_unresolved",
        ),
        (TimeoutError("private response"), "conversation_provider_execution_timeout"),
        (StorageError("private path"), "conversation_provider_storage_failed"),
        (
            InferenceBrokerError("broker_service_identity_unavailable"),
            "conversation_broker_service_identity_unavailable",
        ),
        (
            InferenceBrokerError("gemini_audio_transcode_failed"),
            "conversation_gemini_audio_transcode_failed",
        ),
    ],
)
def test_only_explicitly_allowlisted_validation_codes_are_retained(
    error: BaseException, expected: str
) -> None:
    assert provider_failure_code(error) == expected


@pytest.mark.asyncio
async def test_validation_failure_is_reported_once_without_another_dispatch() -> None:
    worker = ConversationInferenceWorker.__new__(ConversationInferenceWorker)
    work = object()
    worker.claim = AsyncMock(return_value=work)  # type: ignore[method-assign]
    error = InferenceTaskError("report_evidence_quote_mismatch")
    worker._dispatch = AsyncMock(side_effect=error)  # type: ignore[method-assign]
    worker._fail = AsyncMock()  # type: ignore[method-assign]

    assert await worker.run_once() is True

    worker._dispatch.assert_awaited_once_with(work)
    worker._fail.assert_awaited_once_with(
        work, failure_code="conversation_report_evidence_quote_mismatch", error=error
    )


@pytest.mark.asyncio
async def test_cancellation_still_drains_failure_acknowledgement_and_propagates() -> None:
    worker = ConversationInferenceWorker.__new__(ConversationInferenceWorker)
    work = object()
    worker.claim = AsyncMock(return_value=work)  # type: ignore[method-assign]
    cancelled = asyncio.CancelledError()
    worker._dispatch = AsyncMock(side_effect=cancelled)  # type: ignore[method-assign]
    worker._fail = AsyncMock()  # type: ignore[method-assign]

    with pytest.raises(asyncio.CancelledError):
        await worker.run_once()

    worker._dispatch.assert_awaited_once_with(work)
    worker._fail.assert_awaited_once_with(
        work, failure_code="conversation_provider_execution_unresolved", error=cancelled
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("dispatched", "nothing_sent", "expected"),
    [(True, True, "failed"), (True, False, "uncertain"), (False, False, "failed")],
)
async def test_a_failure_before_any_provider_request_fails_the_task(
    dispatched: bool, nothing_sent: bool, expected: str
) -> None:
    worker = ConversationInferenceWorker.__new__(ConversationInferenceWorker)
    database = AsyncMock()
    database.get.return_value = None
    job = SimpleNamespace(dispatch_started_at=datetime.now(UTC) if dispatched else None)
    task = SimpleNamespace(run_id=uuid4(), recording_id=uuid4(), quote_id=uuid4(), state="running")
    await worker._finish_failed_task(
        database,
        job,  # type: ignore[arg-type]
        task,  # type: ignore[arg-type]
        rejected_audio=False,
        now=datetime.now(UTC),
        nothing_sent=nothing_sent,
    )
    assert task.state == expected
