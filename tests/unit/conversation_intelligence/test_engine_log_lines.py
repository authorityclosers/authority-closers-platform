"""One line for each finished, held or failed unit of work: ids, codes, times (23 Dec 2026).

No line ever holds an error's text: a provider's or a parser's message can quote the call.
"""

from __future__ import annotations

import logging
import re
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from ac_platform.audit.service import AuditRepository
from ac_platform.conversation_intelligence import (
    inference_worker,
    processing_plan,
    service,
    worker,
)
from ac_platform.conversation_intelligence.application import (
    ConversationConflict,
    ConversationDenied,
)
from ac_platform.conversation_intelligence.inference_broker import InferenceBrokerError
from ac_platform.conversation_intelligence.runner import LocalJobFailed
from ac_platform.outbox.repository import JobRepository

PRIVATE = "Zoya said her number is 98000 00000"
ENGINE = "ac_platform.conversation_intelligence"


class _Database:
    """A session whose transactions do nothing; ``scalar`` hands out what it was given."""

    def __init__(self, *rows: Any) -> None:
        self.rows = list(rows)
        self.get = AsyncMock(return_value=rows[-1] if rows else None)

    async def __aenter__(self) -> _Database:
        return self

    async def __aexit__(self, *_exc: object) -> None:
        return None

    def begin(self) -> _Database:
        return self

    begin_nested = begin

    async def scalar(self, _statement: object) -> Any:
        return self.rows.pop(0)


def _provider_worker(database: _Database) -> inference_worker.ConversationInferenceWorker:
    made = inference_worker.ConversationInferenceWorker.__new__(
        inference_worker.ConversationInferenceWorker
    )
    made.sessions = lambda: database  # type: ignore[assignment]
    made.clock = lambda: datetime.now(UTC)
    made.org_lane_cap = None
    return made


def _work(kind: str) -> worker.Work:
    return worker.Work(uuid4(), uuid4(), 1, kind)


def _line(caplog: pytest.LogCaptureFixture, level: int) -> str:
    """The one line of the engine, without a word of the error."""
    (record,) = [item for item in caplog.records if item.name.startswith(ENGINE)]
    assert record.levelno == level and record.exc_info is None
    assert PRIVATE not in caplog.text and "Zoya" not in caplog.text
    message = re.sub(r"\bms=\d+$", "ms=N", record.getMessage())
    assert isinstance(message, str)
    return message


async def test_a_failed_provider_stage_leaves_one_line(monkeypatch, caplog) -> None:
    work = _work("conversation.infer_provider.v1")
    task = SimpleNamespace(run_id=uuid4(), stage="C5")
    job = SimpleNamespace(
        id=work.job_id,
        provider_receipt=None,
        dispatch_started_at=None,
        failure_detail=None,
        attempt_count=1,
        max_attempts=1,
    )
    engine = _provider_worker(_Database(task))
    engine.claim = AsyncMock(return_value=work)  # type: ignore[method-assign]
    engine._dispatch = AsyncMock(side_effect=RuntimeError(PRIVATE))  # type: ignore[method-assign]
    engine._locked_job = AsyncMock(return_value=job)  # type: ignore[method-assign]
    engine._finish_failed_task = AsyncMock()  # type: ignore[method-assign]
    monkeypatch.setattr(JobRepository, "fail", AsyncMock(return_value=SimpleNamespace()))
    with caplog.at_level(logging.INFO, logger=ENGINE):
        assert await engine.run_once() is True
    assert _line(caplog, logging.WARNING) == (
        f"conversation_job_failed kind=conversation.infer_provider.v1 job_id={work.job_id} "
        f"run_id={task.run_id} stage=C5 code=conversation_provider_execution_unresolved "
        "error=RuntimeError ms=N"
    )


async def test_a_failure_that_cannot_be_recorded_is_told_too(caplog) -> None:
    engine = _provider_worker(_Database())
    work = _work("conversation.infer_provider.v1")
    engine.claim = AsyncMock(return_value=work)  # type: ignore[method-assign]
    engine._dispatch = AsyncMock(  # type: ignore[method-assign]
        side_effect=InferenceBrokerError("provider_http_429")
    )
    engine._fail = AsyncMock(side_effect=ConversationConflict(PRIVATE))  # type: ignore[method-assign]
    with caplog.at_level(logging.INFO, logger=ENGINE):
        assert await engine.run_once() is True
    assert _line(caplog, logging.WARNING) == (
        "conversation_job_failure_not_recorded kind=conversation.infer_provider.v1 "
        f"job_id={work.job_id} code=conversation_provider_http_429 error=InferenceBrokerError "
        "lost=ConversationConflict"
    )


async def test_a_finished_provider_stage_leaves_one_line_and_an_empty_queue_none(caplog) -> None:
    engine = _provider_worker(_Database())
    work, run = _work("conversation.infer_provider.v1"), uuid4()
    engine.claim = AsyncMock(side_effect=[None, work])  # type: ignore[method-assign]
    engine._dispatch = AsyncMock(return_value=(run, "C2"))  # type: ignore[method-assign]
    with caplog.at_level(logging.DEBUG, logger=ENGINE):
        assert await engine.run_once() is False
        assert caplog.records == []
        assert await engine.run_once() is True
    assert _line(caplog, logging.INFO) == (
        f"conversation_job_finished kind=conversation.infer_provider.v1 job_id={work.job_id} "
        f"run_id={run} stage=C2 ms=N"
    )


def _local_worker(work: worker.Work, run: AsyncMock) -> worker.OfflineConversationWorker:
    made = worker.OfflineConversationWorker.__new__(worker.OfflineConversationWorker)
    made.sessions = lambda: _Database()  # type: ignore[assignment]
    made.claim = AsyncMock(side_effect=[None, work])  # type: ignore[method-assign]
    made._run_claimed = run  # type: ignore[method-assign]
    job = SimpleNamespace(id=work.job_id, tenant_id=uuid4(), attempt_count=1)
    made._job = AsyncMock(return_value=job)  # type: ignore[method-assign]
    return made


async def test_a_local_job_leaves_one_line_when_it_fails_and_when_it_is_done(
    monkeypatch, caplog
) -> None:
    monkeypatch.setattr(JobRepository, "fail", AsyncMock())
    monkeypatch.setattr(AuditRepository, "append", AsyncMock())
    work = _work(worker.LOCAL_JOB)
    engine = _local_worker(work, AsyncMock(side_effect=RuntimeError(PRIVATE)))
    with caplog.at_level(logging.DEBUG, logger=ENGINE):
        assert await engine.run_once() is False
        assert caplog.records == []
        with pytest.raises(LocalJobFailed):
            await engine.run_once()
        assert _line(caplog, logging.WARNING) == (
            f"conversation_local_job_failed kind={worker.LOCAL_JOB} job_id={work.job_id} "
            "code=conversation_local_phase_failed error=RuntimeError ms=N"
        )
        caplog.clear()
        engine = _local_worker(work, AsyncMock())
        await engine.claim()
        assert await engine.run_once() is True
    assert _line(caplog, logging.INFO) == (
        f"conversation_job_finished kind={worker.LOCAL_JOB} job_id={work.job_id} ms=N"
    )


@pytest.mark.parametrize("ends", ["denied", "expired", "finished"])
async def test_a_plan_that_ends_leaves_one_line(monkeypatch, caplog, ends) -> None:
    now = datetime.now(UTC)
    plan = SimpleNamespace(
        id=uuid4(),
        recording_id=uuid4(),
        tenant_id=uuid4(),
        state="active",
        progress={},
        processing_lease_id=None,
        expires_at=now + timedelta(hours=-1 if ends == "expired" else 1),
    )
    minutes = SimpleNamespace(
        settle_terminal_plan=AsyncMock(return_value=False),
        release_failed_local=AsyncMock(return_value=False),
        release_expired_source=AsyncMock(return_value=False),
        release_plan=AsyncMock(),
    )
    application = SimpleNamespace(
        admit=AsyncMock(side_effect=ConversationDenied(PRIVATE) if ends == "denied" else None),
        get=AsyncMock(),
    )

    async def advance(_actor: object, row: Any) -> None:
        row.state = "completed"

    monkeypatch.setattr(processing_plan, "ReportMinutes", lambda _db: minutes)
    monkeypatch.setattr(processing_plan, "ConversationApplication", lambda _db: application)
    monkeypatch.setattr(processing_plan, "actor_from_row", lambda _row: object())
    plans = SimpleNamespace(advance=advance, failure_diagnostic_code=None)
    monkeypatch.setattr(processing_plan, "ConversationProcessingPlans", lambda *_: plans)
    monkeypatch.setattr(
        processing_plan.RecoveryStateRepository,
        "require_ready",
        AsyncMock(return_value=SimpleNamespace(generation=1)),
    )
    monkeypatch.setattr(
        f"{ENGINE}.released_run_recovery.stop_released_run", AsyncMock(return_value=False)
    )
    rows = (plan, now, plan)
    scheduler = processing_plan.ProcessingPlanScheduler.__new__(
        processing_plan.ProcessingPlanScheduler
    )
    scheduler.sessions = lambda: _Database(*rows)  # type: ignore[assignment]
    scheduler.authority = scheduler.storage = None  # type: ignore[assignment]
    scheduler.tenant_turns = processing_plan.TenantTurns()
    with caplog.at_level(logging.INFO, logger=ENGINE):
        assert await scheduler.step() is True
    if ends == "denied":
        assert _line(caplog, logging.WARNING) == (
            f"conversation_plan_held plan_id={plan.id} "
            "code=processing_authorization_or_input_unavailable error=ConversationDenied"
        )
    elif ends == "expired":
        assert _line(caplog, logging.INFO) == (
            f"conversation_plan_ended plan_id={plan.id} state=held code=processing_budget_expired"
        )
    else:
        assert _line(caplog, logging.INFO) == (
            f"conversation_plan_ended plan_id={plan.id} state=completed code=None"
        )


def test_a_worker_that_stops_names_the_classes_of_its_errors_only(
    monkeypatch, caplog, capsys
) -> None:
    async def serve(*_args: object) -> None:
        raise ExceptionGroup(PRIVATE, [RuntimeError(PRIVATE), ConversationConflict(PRIVATE)])

    config = SimpleNamespace(bootstrap_only=False, environment="staging", provider_consumers=3)
    monkeypatch.setattr(service, "load_service_config", lambda *_: config)
    monkeypatch.setattr(service, "verify_installed_release", lambda *_: None)
    monkeypatch.setattr(service, "configured_launchers", lambda *_: {})
    monkeypatch.setattr(service, "validate_service_environment", lambda *_: None)
    monkeypatch.setattr(service, "configure_logging", lambda *_: None)
    monkeypatch.setattr(service, "serve", serve)
    with caplog.at_level(logging.INFO, logger=ENGINE):
        assert service.main(["--config", "/fictional", "--sha256", "0"]) == 1
    assert caplog.messages == [
        "conversation_worker_started environment=staging provider_consumers=3 bootstrap_only=False",
        "conversation_worker_failed error=ExceptionGroup(RuntimeError, ConversationConflict)",
    ]
    captured = capsys.readouterr()
    assert captured.err.splitlines()[-1] == "worker_service_failed"
    assert PRIVATE not in captured.err + captured.out + caplog.text
