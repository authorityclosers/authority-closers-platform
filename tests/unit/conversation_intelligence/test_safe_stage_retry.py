"""Attempt lineage is bounded and source/input/effect evidence cannot drift."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from ac_platform.conversation_intelligence import gemini_audio
from ac_platform.conversation_intelligence.application import ConversationConflict
from ac_platform.conversation_intelligence.checkpoints import content_hash
from ac_platform.conversation_intelligence.failure_detail import PROVIDER_RESULT_VALIDATION_FAILED
from ac_platform.conversation_intelligence.models import ConversationInferenceTask
from ac_platform.conversation_intelligence.safe_stage_retry import (
    LOCAL_FAILURES_BEFORE_SEND,
    MAX_SOURCE_STAGE_ATTEMPTS,
    counted_attempts,
    excused_c2_attempts,
    predecessor_id,
    require_retry_predecessor,
    retried_attempts,
    sent_nothing,
)
from ac_platform.outbox.models import Job
from tests.database.test_conversation_postgresql import run
from tests.unit.conversation_intelligence.test_provider_failure_observation import _observation


def fixture():
    recording = SimpleNamespace(tenant_id=uuid4(), person_id=uuid4(), id=uuid4(), generation=1)
    tasks, jobs = {}, {}

    def add(previous=None, *, stage="C2", config=None):
        run_id, job_id = uuid4(), uuid4()
        intent = {
            "checkpoint": {
                "binding": {},
                "stage": stage,
                "revision": "fictional",
                "config": config or {},
                "parents": [],
                "replicate": "" if previous is None else f"retry:{previous.run_id}",
            }
        }
        task = SimpleNamespace(
            run_id=run_id,
            job_id=job_id,
            tenant_id=recording.tenant_id,
            person_id=recording.person_id,
            recording_id=recording.id,
            generation=1,
            erased_at=None,
            state="failed",
            checkpoint_id=None,
            intent=intent,
            intent_sha256=content_hash(intent),
            stage=stage,
        )
        job = SimpleNamespace(
            id=job_id,
            tenant_id=recording.tenant_id,
            status="dead_letter",
            lease_token=None,
            leased_until=None,
            external_side_effect=True,
            kind="conversation.infer_provider.v1",
            payload={"run_id": str(run_id)},
            provider_receipt=None,
            provider_receipt_digest=None,
            provider_idempotency_key=None,
            failure_detail=None,
            dispatch_started_at=None,
        )
        tasks[run_id], jobs[job_id] = task, job
        return task

    db = AsyncMock()
    db.get.side_effect = lambda model, identifier: (
        tasks if model is ConversationInferenceTask else jobs
    ).get(identifier)
    return recording, db, add, jobs


def test_three_attempts_are_the_technical_ceiling_and_cycles_are_rejected():
    recording, db, add, jobs = fixture()
    first = add()
    second = add(first)
    third = add(second)
    assert (
        run(require_retry_predecessor(db, recording, second.run_id, now=datetime.now(UTC)))
        is second
    )
    with pytest.raises(ConversationConflict, match="retry limit"):
        run(require_retry_predecessor(db, recording, third.run_id, now=datetime.now(UTC)))
    first.intent["checkpoint"]["replicate"] = f"retry:{first.run_id}"
    first.intent_sha256 = content_hash(first.intent)
    with pytest.raises(ConversationConflict, match="retry limit"):
        run(require_retry_predecessor(db, recording, first.run_id, now=datetime.now(UTC)))


@pytest.mark.parametrize(
    "field,value",
    [
        ("state", "running"),
        ("generation", 2),
        ("intent_sha256", "f" * 64),
        ("checkpoint_id", uuid4()),
        ("person_id", uuid4()),
    ],
)
def test_retries_require_terminal_exact_owned_intent(field, value):
    recording, db, add, jobs = fixture()
    task = add()
    setattr(task, field, value)
    with pytest.raises(ConversationConflict, match="safely retryable"):
        run(require_retry_predecessor(db, recording, task.run_id, now=datetime.now(UTC)))


@pytest.mark.parametrize(
    "field,value",
    [
        ("status", "leased"),
        ("lease_token", uuid4()),
        ("provider_receipt", {"fixture": True}),
        ("kind", "other.worker.v1"),
    ],
)
def test_retries_require_reconciled_job_without_a_returned_receipt(field, value):
    recording, db, add, jobs = fixture()
    task = add()
    setattr(jobs[task.job_id], field, value)
    with pytest.raises(ConversationConflict, match="reconciliation"):
        run(require_retry_predecessor(db, recording, task.run_id, now=datetime.now(UTC)))


@pytest.mark.parametrize(
    ("provider", "validation_state", "failure_code", "code", "allowed"),
    [
        ("gemini", "provider_returned", "validation", gemini_audio.ANSWER_TOO_LONG, True),
        ("gemini", "provider_returned", "validation", "gemini_audio_transcript_invalid", True),
        ("elevenlabs", "provider_returned", "validation", "scribe_transcript_invalid", True),
        ("openai", "provider_returned", "validation", "openai_response_invalid", True),
        # The answer is ours already: it is recovered, not asked for again.
        ("gemini", "provider_returned", "storage", gemini_audio.ANSWER_TOO_LONG, False),
        ("gemini", "validated", "validation", gemini_audio.ANSWER_TOO_LONG, False),
    ],
)
def test_try_again_follows_any_answer_our_check_refused(
    provider, validation_state, failure_code, code, allowed
):
    recording, db, add, jobs = fixture()
    previous = add()
    task = add(previous)
    job = jobs[previous.job_id]
    job.dispatch_started_at = datetime.now(UTC)
    job.provider_idempotency_key = "fictional-dispatch"
    job.provider_receipt = {
        "schema": "ac.sales-xray.provider-receipt/1",
        "validation_state": validation_state,
        "idempotency_key": job.provider_idempotency_key,
        "provider": provider,
    }
    job.failure_detail = {
        "stage": "C2",
        "failure_code": (
            "conversation_provider_result_validation_failed"
            if failure_code == "validation"
            else "conversation_provider_storage_failed"
        ),
        "code": code,
    }
    retry = require_retry_predecessor(db, recording, task.run_id, now=datetime.now(UTC))
    if allowed:
        assert run(retry) is task
        db.scalar.assert_not_awaited()
    else:
        with pytest.raises(ConversationConflict, match="reconciliation"):
            run(retry)


@pytest.mark.parametrize("change", ["stage", "input"])
def test_retry_lineage_cannot_change_stage_or_input(change):
    recording, db, add, jobs = fixture()
    first = add()
    second = add(first, stage="C4" if change == "stage" else "C2", config={"different": change})
    with pytest.raises(ConversationConflict, match="original stage input"):
        run(require_retry_predecessor(db, recording, second.run_id, now=datetime.now(UTC)))


@pytest.mark.parametrize("replicate", ["unapproved", "retry:invalid", 123])
def test_unapproved_replicates_do_not_create_retry_authority(replicate):
    with pytest.raises(ConversationConflict):
        predecessor_id({"replicate": replicate})


TRANSCODE_FAILED = "conversation_gemini_audio_transcode_failed"


def _archived(code=gemini_audio.ANSWER_TOO_LONG):
    """An in-job Gemini retry's archive of the answer it replaced."""
    return {
        "failure_detail": {
            "stage": "C2",
            "failure_code": PROVIDER_RESULT_VALIDATION_FAILED,
            "code": code,
        },
        "prior_receipt": {
            "schema": "ac.sales-xray.provider-receipt/1",
            "validation_state": "provider_returned",
            "provider": "gemini",
        },
    }


def allowance_fixture(
    *,
    failure_code=TRANSCODE_FAILED,
    code=None,
    receipt=False,
    observed=None,
    archived=(),
):
    """One dispatched C2 reservation, its terminal task and its dead-lettered job."""
    recording = SimpleNamespace(tenant_id=uuid4(), id=uuid4())
    run_id, job_id, quote_id = uuid4(), uuid4(), uuid4()
    key = f"conversation:provider:{run_id}"
    task = SimpleNamespace(
        run_id=run_id,
        job_id=job_id,
        quote_id=quote_id,
        stage="C2",
        tenant_id=recording.tenant_id,
        recording_id=recording.id,
        state="uncertain",
        checkpoint_id=None,
    )
    job = SimpleNamespace(
        id=job_id,
        tenant_id=recording.tenant_id,
        kind="conversation.infer_provider.v1",
        status="dead_letter",
        lease_token=None,
        payload={"schema": 1, "run_id": str(run_id)},
        provider_idempotency_key=key,
        dispatch_started_at=datetime.now(UTC),
        provider_receipt=(
            {
                "schema": "ac.sales-xray.provider-receipt/1",
                "validation_state": "provider_returned",
                "provider": "gemini",
                "idempotency_key": key,
            }
            if receipt
            else None
        ),
        provider_receipt_digest=None,
        failure_detail={"stage": "C2", "failure_code": failure_code, "code": code},
    )
    reservation = SimpleNamespace(
        reservation_id=str(run_id),
        state="uncertain",
        attempt_id=key,
        quote=SimpleNamespace(quote_id=str(quote_id)),
    )
    db = AsyncMock()
    db.get.side_effect = lambda model, identifier: (
        {run_id: task} if model is ConversationInferenceTask else {job_id: job}
    ).get(identifier)
    db.scalar.return_value = observed
    db.scalars.return_value = SimpleNamespace(
        all=lambda: [SimpleNamespace(payload=payload) for payload in archived]
    )
    return recording, db, reservation, task, job


def excused(recording, db, *reservations):
    return run(excused_c2_attempts(db, recording, reservations))


@pytest.mark.parametrize("failure_code", sorted(LOCAL_FAILURES_BEFORE_SEND))
def test_a_local_failure_before_any_send_does_not_use_the_allowance(failure_code):
    recording, db, reservation, _, _ = allowance_fixture(failure_code=failure_code)
    assert excused(recording, db, reservation) == 1
    # The recording's one approved C2 request is still free for Try again.
    assert counted_attempts(1, 1, adding=True) == 0


def test_an_over_long_answer_we_rejected_does_not_use_the_allowance():
    recording, db, reservation, _, _ = allowance_fixture(
        failure_code=PROVIDER_RESULT_VALIDATION_FAILED,
        code=gemini_audio.ANSWER_TOO_LONG,
        receipt=True,
        archived=(_archived(),),
    )
    assert excused(recording, db, reservation) == 1


def test_a_local_failure_after_an_in_job_too_long_answer_is_still_excused():
    recording, db, reservation, _, _ = allowance_fixture(archived=(_archived(),))
    assert excused(recording, db, reservation) == 1


@pytest.mark.parametrize(
    "failure_code",
    [
        "conversation_provider_dispatch_failed",
        "conversation_provider_connection_failed_before_send",
        "conversation_provider_transport_or_response_failed",
        "conversation_provider_http_503",
        "conversation_provider_execution_unresolved",
        "conversation_provider_execution_timeout",
        "conversation_gemini_audio_upload_failed",
        PROVIDER_RESULT_VALIDATION_FAILED,
    ],
)
def test_an_uncertain_provider_outcome_still_uses_the_allowance(failure_code):
    recording, db, reservation, _, _ = allowance_fixture(failure_code=failure_code)
    assert excused(recording, db, reservation) == 0
    assert counted_attempts(1, 0, adding=True) == 1


@pytest.mark.parametrize(
    "change",
    [
        "observed_provider_failure",
        "archived_other_answer",
        "receipt_after_transcode",
        "job_still_leased",
        "job_waiting_to_retry",
        "other_attempt",
        "other_recording",
        "completed_task",
        "other_stage",
    ],
)
def test_an_excuse_needs_exact_terminal_no_charge_evidence(change):
    recording, db, reservation, task, job = allowance_fixture(
        observed=uuid4() if change == "observed_provider_failure" else None,
        archived=(
            (_archived("gemini_audio_transcript_invalid"),)
            if change == "archived_other_answer"
            else ()
        ),
    )
    if change == "receipt_after_transcode":
        job.provider_receipt = {"schema": "ac.sales-xray.provider-receipt/1"}
    elif change == "job_still_leased":
        job.lease_token = uuid4()
    elif change == "job_waiting_to_retry":
        job.status = "retry_wait"
    elif change == "other_attempt":
        reservation.attempt_id = "conversation:provider:other"
    elif change == "other_recording":
        task.recording_id = uuid4()
    elif change == "completed_task":
        task.state = "completed"
    elif change == "other_stage":
        task.stage = "C5"
    assert excused(recording, db, reservation) == 0


def test_a_released_reservation_never_reached_the_provider():
    recording, db, reservation, _, _ = allowance_fixture(
        failure_code="conversation_provider_execution_unresolved"
    )
    reservation.state = "released"
    assert excused(recording, db, reservation) == 1
    db.get.assert_not_awaited()


def test_excused_attempts_stop_at_the_source_attempt_ceiling():
    assert MAX_SOURCE_STAGE_ATTEMPTS == 3
    # A second and a third attempt after excused failures are free...
    assert counted_attempts(1, 1, adding=True) == 0
    assert counted_attempts(2, 2, adding=True) == 0
    # ...and the third stays within the ceiling when the worker re-validates it.
    assert counted_attempts(3, 2, adding=False) == 1
    # A fourth attempt counts every earlier one again, whatever their outcome.
    assert counted_attempts(3, 3, adding=True) == 3
    assert counted_attempts(4, 4, adding=False) == 4
    # Nothing excused: the historical count is unchanged.
    assert counted_attempts(2, 0, adding=True) == 2


@pytest.mark.parametrize(
    ("stage", "failure_code", "receipt", "archived", "expected"),
    [
        ("C2", TRANSCODE_FAILED, None, (), True),
        ("C2", "conversation_gemini_audio_transcoder_unavailable", None, (), True),
        ("C2", "conversation_provider_dispatch_failed", None, (), False),
        ("C2", TRANSCODE_FAILED, {"validation_state": "provider_returned"}, (), False),
        ("C2", TRANSCODE_FAILED, None, (_archived(),), False),
        ("C5", TRANSCODE_FAILED, None, (), False),
    ],
)
def test_only_a_job_that_never_sent_is_failed_instead_of_uncertain(
    stage, failure_code, receipt, archived, expected
):
    _, db, _, _, job = allowance_fixture(archived=archived)
    job.provider_receipt = receipt
    assert run(sent_nothing(db, job, stage=stage, failure_code=failure_code)) is expected


def test_owner_retry_accepts_a_transcode_failure_that_sent_nothing():
    recording, db, add, jobs = fixture()
    previous = add()
    task = add(previous)
    job = jobs[previous.job_id]
    job.dispatch_started_at = datetime.now(UTC)
    job.provider_idempotency_key = "fictional-dispatch"
    job.failure_detail = {"stage": "C2", "failure_code": TRANSCODE_FAILED, "code": None}
    db.scalar.return_value = None
    db.scalars.return_value = SimpleNamespace(all=list)
    assert run(require_retry_predecessor(db, recording, task.run_id, now=datetime.now(UTC))) is task


def _lost(jobs, task):
    """The request left and the connection dropped before any answer."""
    job = jobs[task.job_id]
    job.dispatch_started_at = datetime.now(UTC)
    job.provider_idempotency_key = f"conversation:provider:{task.run_id}"
    job.attempt_count, job.max_attempts, job.recovery_generation = 1, 3, 1
    job.failure_detail = {
        "stage": task.stage,
        "failure_code": "conversation_provider_transport_or_response_failed",
        "code": None,
    }
    task.state = "uncertain"
    return job


@pytest.mark.parametrize("stage", ["C2", "C4", "C5"])
def test_try_again_works_after_a_lost_connection_at_every_step(stage):
    recording, db, add, jobs = fixture()
    db.scalar.return_value = None
    first = add(stage=stage)
    _lost(jobs, first)
    now = datetime.now(UTC)
    assert run(require_retry_predecessor(db, recording, first.run_id, now=now)) is first
    second = add(first, stage=stage)
    _lost(jobs, second)
    assert run(require_retry_predecessor(db, recording, second.run_id, now=now)) is second
    # The step's third request is its last, whatever became of it.
    third = add(second, stage=stage)
    _lost(jobs, third)
    with pytest.raises(ConversationConflict, match="retry limit"):
        run(require_retry_predecessor(db, recording, third.run_id, now=now))


@pytest.mark.parametrize("field", ["lease_token", "leased_until"])
def test_try_again_waits_while_the_first_request_is_still_running(field):
    recording, db, add, jobs = fixture()
    db.scalar.return_value = None
    task = add(stage="C5")
    job = _lost(jobs, task)
    setattr(job, field, uuid4() if field == "lease_token" else datetime.now(UTC))
    with pytest.raises(ConversationConflict, match="reconciliation"):
        run(require_retry_predecessor(db, recording, task.run_id, now=datetime.now(UTC)))


def _refused(job, task, *, state, not_before=None, job_id=None):
    """The saved evidence of one HTTP refusal, and what was decided about it."""
    observed = SimpleNamespace(
        id=uuid4(),
        event_hash="e" * 64,
        payload={
            "schema": "ac.sales_xray.provider_failure_evidence/1",
            "job_id": str(job_id or job.id),
            "attempt_count": 1,
            "recovery_generation": 1,
            "dispatch_started_at": job.dispatch_started_at.isoformat(),
            "failure_observation": _observation(
                reservation_id=str(task.run_id), attempt_id=job.provider_idempotency_key
            ).as_dict(),
        },
    )
    assessed = SimpleNamespace(
        payload={
            "schema": "ac.sales_xray.provider_retry_assessment/1",
            "job_id": str(job.id),
            "failure_event_id": str(observed.id),
            "failure_event_hash": observed.event_hash,
            "claim_count": 1,
            "claim_limit": 3,
            "recovery_generation": 1,
            "assessment": {
                "state": state,
                "not_before": None if not_before is None else not_before.isoformat(),
                "dispatch_authorized": False,
            },
        }
    )
    return observed, assessed


def test_try_again_keeps_the_wait_a_refusal_asked_for():
    recording, db, add, jobs = fixture()
    task = add(stage="C4")
    job = _lost(jobs, task)
    ready = datetime.now(UTC) + timedelta(seconds=12)
    evidence = _refused(job, task, state="transport_retry_eligible", not_before=ready)
    for now, allowed in ((ready - timedelta(seconds=1), False), (ready, True)):
        db.scalar.side_effect = list(evidence)
        retry = require_retry_predecessor(db, recording, task.run_id, now=now)
        if allowed:
            assert run(retry) is task
        else:
            with pytest.raises(ConversationConflict, match="waiting before"):
                run(retry)


@pytest.mark.parametrize("state", ["reconciliation_required", "non_retryable"])
def test_try_again_works_after_a_gateway_page_or_an_account_out_of_credit(state):
    recording, db, add, jobs = fixture()
    task = add(stage="C4")
    db.scalar.side_effect = list(_refused(_lost(jobs, task), task, state=state))
    assert run(require_retry_predecessor(db, recording, task.run_id, now=datetime.now(UTC))) is task


def test_try_again_refuses_another_requests_evidence():
    recording, db, add, jobs = fixture()
    task = add(stage="C4")
    evidence = _refused(_lost(jobs, task), task, state="non_retryable", job_id=uuid4())
    db.scalar.side_effect = list(evidence)
    with pytest.raises(ConversationConflict, match="fenced"):
        run(require_retry_predecessor(db, recording, task.run_id, now=datetime.now(UTC)))


def test_the_attempts_a_retry_replaces_leave_the_steps_one_request_free():
    recording, db, add, _ = fixture()
    first = add(stage="C4")
    second = add(first, stage="C4")
    replaced = {str(first.run_id), str(second.run_id)}
    retry = {"replicate": f"retry:{second.run_id}"}
    assert run(retried_attempts(db, recording, retry)) == replaced
    assert run(retried_attempts(db, recording, {"replicate": ""})) == frozenset()
    # A third earlier attempt, or another call's, is never set aside.
    third = add(second, stage="C4")
    with pytest.raises(ConversationConflict, match="safely retryable"):
        run(retried_attempts(db, recording, {"replicate": f"retry:{third.run_id}"}))
    first.recording_id = uuid4()
    with pytest.raises(ConversationConflict, match="safely retryable"):
        run(retried_attempts(db, recording, retry))


def test_a_lost_first_listening_request_leaves_the_allowance_free_only_for_its_own_retry():
    recording, db, reservation, _, _ = allowance_fixture(
        failure_code="conversation_provider_transport_or_response_failed"
    )
    assert excused(recording, db, reservation) == 0
    assert (
        run(excused_c2_attempts(db, recording, [reservation], retried={reservation.reservation_id}))
        == 1
    )


def test_job_model_carries_every_field_the_excuse_reads():
    for field in (
        "kind",
        "status",
        "lease_token",
        "provider_receipt",
        "provider_receipt_digest",
        "provider_idempotency_key",
        "failure_detail",
        "payload",
    ):
        assert hasattr(Job, field)
