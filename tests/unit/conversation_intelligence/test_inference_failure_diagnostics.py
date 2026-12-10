"""Failure details remain useful without retaining response or credential text."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.audit.service import AuditRepository
from ac_platform.conversation_intelligence.inference_broker import InferenceBrokerError
from ac_platform.conversation_intelligence.inference_tasks import InferenceTaskError
from ac_platform.conversation_intelligence.inference_worker import (
    ConversationInferenceWorker,
    provider_failure_code,
)
from ac_platform.conversation_intelligence.storage import StorageError
from ac_platform.conversation_intelligence.worker import LOCAL_JOB, OfflineConversationWorker
from ac_platform.outbox.repository import JobRepository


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


async def test_saved_provider_failure_logs_only_its_safe_code(monkeypatch, caplog) -> None:
    worker = ConversationInferenceWorker.__new__(ConversationInferenceWorker)
    work = SimpleNamespace(lease_token=uuid4())
    job = SimpleNamespace(id=uuid4(), provider_receipt=None, dispatch_started_at=None)
    session = MagicMock(spec=AsyncSession)
    session.__aenter__.return_value = session
    session.scalar.return_value = None
    worker.sessions = MagicMock(return_value=session)
    monkeypatch.setattr(worker, "_locked_job", AsyncMock(return_value=job))
    fail = AsyncMock(return_value=SimpleNamespace())
    monkeypatch.setattr(JobRepository, "fail", fail)

    error = RuntimeError("private provider response")
    await worker._fail(work, failure_code=provider_failure_code(error), error=error)

    assert fail.await_count == 1
    assert "conversation_provider_job_failed" in caplog.text
    assert "conversation_provider_execution_unresolved" in caplog.text
    assert "private provider response" not in caplog.text


async def test_saved_local_failure_logs_only_its_safe_code(monkeypatch, caplog) -> None:
    worker = OfflineConversationWorker.__new__(OfflineConversationWorker)
    work = SimpleNamespace(
        job_id=uuid4(), lease_token=uuid4(), kind=LOCAL_JOB, recovery_generation=1
    )
    job = SimpleNamespace(id=work.job_id, tenant_id=uuid4(), attempt_count=1)
    session = MagicMock(spec=AsyncSession)
    session.__aenter__.return_value = session
    worker.sessions = MagicMock(return_value=session)
    monkeypatch.setattr(worker, "claim", AsyncMock(return_value=work))
    monkeypatch.setattr(worker, "_job", AsyncMock(return_value=job))
    monkeypatch.setattr(
        worker, "_run_claimed", AsyncMock(side_effect=RuntimeError("private recording path"))
    )
    fail = AsyncMock()
    monkeypatch.setattr(JobRepository, "fail", fail)
    monkeypatch.setattr(AuditRepository, "append", AsyncMock())

    with pytest.raises(RuntimeError, match="local conversation job failed"):
        await worker.run_once()

    assert fail.await_count == 1
    assert "conversation_local_job_failed" in caplog.text
    assert "phase=local_inspection" in caplog.text
    assert "conversation_local_phase_failed" in caplog.text
    assert "private recording path" not in caplog.text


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
