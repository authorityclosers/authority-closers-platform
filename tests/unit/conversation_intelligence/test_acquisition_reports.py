from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import uuid4

import pytest

from ac_platform.conversation_intelligence import acquisition_reports
from ac_platform.conversation_intelligence.acquisition_reports import (
    AcquisitionReports,
    _progress_failure_code,
    _run_state,
    _safe_progress_failure_code,
)
from ac_platform.conversation_intelligence.application import ConversationNotFound
from ac_platform.conversation_intelligence.checkpoints import build_checkpoint, content_hash
from ac_platform.conversation_intelligence.inference import ConversationInference, binding_for
from ac_platform.conversation_intelligence.retained_c5_recovery import RetainedC5RecoveryService
from ac_platform.conversation_intelligence.sensitive_segments import WITHHELD_MARKER


def _recording() -> SimpleNamespace:
    return SimpleNamespace(
        id=uuid4(),
        tenant_id=uuid4(),
        person_id=uuid4(),
        source_sha256="a" * 64,
        source_revision=1,
        source_bytes=128,
        content_type="audio/wav",
        permission_id=uuid4(),
    )


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("conversation_provider_execution_timeout", "conversation_provider_execution_timeout"),
        ("conversation_report_payload_missing_field", "conversation_report_payload_missing_field"),
        ("conversation_provider_http_503", "conversation_provider_http_503"),
        ("stage_uncertain", "stage_uncertain"),
        ("provider response contained a secret", None),
        ("conversation_secret_value", None),
        (None, None),
    ],
)
def test_progress_failure_code_exposes_only_stable_allowlisted_values(
    value: object, expected: str | None
) -> None:
    assert _safe_progress_failure_code(value) == expected


def test_progress_failure_code_does_not_replay_a_superseded_generation() -> None:
    old_failed = SimpleNamespace(generation=1, state="failed")
    current_completed = SimpleNamespace(generation=2, state="completed")
    current_plan = SimpleNamespace(generation=2, state="completed", progress={})

    assert (
        _progress_failure_code(
            current_plan,
            [
                (old_failed, "conversation_provider_execution_timeout"),
                (current_completed, None),
            ],
            generation=2,
            has_report=False,
        )
        is None
    )


def test_progress_failure_code_clears_while_current_plan_is_active() -> None:
    current_plan = SimpleNamespace(
        generation=2,
        state="active",
        progress={"failure_code": "stage_uncertain"},
    )

    assert _progress_failure_code(current_plan, [], generation=2, has_report=False) is None


@pytest.mark.parametrize(
    ("report", "minutes", "plan_state", "retry", "local", "job", "expected"),
    [
        (True, "delivered", "completed", False, "completed", "done", "done"),
        (False, "released", None, False, "running", "leased", "failed"),
        (False, None, "held", False, "completed", "dead_letter", "failed"),
        (False, "reserved", "active", True, "completed", "queued", "retrying"),
        (False, "reserved", "active", False, "completed", "retry_wait", "retrying"),
        (False, None, "active", False, "completed", "leased", "working"),
        (False, None, None, False, "running", "leased", "working"),
        (False, None, "quoted", False, "completed", "done", "queued"),
        (False, None, None, False, "failed", "dead_letter", "failed"),
    ],
)
def test_public_run_state_comes_from_persisted_facts(
    report, minutes, plan_state, retry, local, job, expected
) -> None:
    plan = (
        None
        if plan_state is None
        else SimpleNamespace(state=plan_state, manifest={"retry_of": str(uuid4())} if retry else {})
    )
    assert (
        _run_state(
            has_report=report,
            minute_kind=minutes,
            plan=plan,
            local_state=local,
            jobs=[SimpleNamespace(status=job)],
        )
        == expected
    )


@pytest.mark.asyncio
async def test_recovered_guest_transcript_projects_native_tail_for_playback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    recording = _recording()
    binding = binding_for(recording)
    c0 = build_checkpoint(
        binding,
        "C0",
        "recording-v1",
        {},
        (),
        content_hash({"source_sha256": recording.source_sha256}),
    )
    transcript = {
        "source_sha256": recording.source_sha256,
        "revision": "deepgram-response-sha",
        "timebase_id": "deepgram-native-seconds",
        "duration_ms": 1_000,
        "segments": [
            {"id": "s1", "start_ms": 0, "end_ms": 800, "text": "Hello"},
            {"id": "s2", "start_ms": 800, "end_ms": 1_135, "text": "Goodbye"},
        ],
    }
    c2 = build_checkpoint(
        binding,
        "C2",
        "deepgram-transcript-v1",
        {},
        (c0,),
        content_hash(transcript),
    )
    checkpoint = SimpleNamespace(
        stage="C2",
        cache_key=c2.cache_key,
        manifest_sha256=c2.manifest_sha256,
        payload_sha256=c2.payload_sha256,
        manifest=c2.as_dict(),
        payload=transcript,
        erased_at=None,
    )

    class Database:
        async def scalars(self, _query: object) -> list[object]:
            return []  # no C2 checkpoints and no sensitive-segment marks

        async def scalar(self, _query: object) -> SimpleNamespace:
            return checkpoint

    ownership = SimpleNamespace(database=Database(), clock=lambda: datetime.now(UTC))
    reports = AcquisitionReports(ownership)
    recovered = SimpleNamespace(
        c2_checkpoint_id=uuid4(),
        c2_manifest_sha256=c2.manifest_sha256,
    )

    async def recording_read(*args: object, **kwargs: object) -> tuple[None, SimpleNamespace]:
        return None, recording

    async def recovery_read(self: RetainedC5RecoveryService, value: object) -> SimpleNamespace:
        return recovered

    async def source_plan(self: ConversationInference, value: SimpleNamespace) -> SimpleNamespace:
        assert value is recording
        return SimpleNamespace(duration_ms=1_000)

    monkeypatch.setattr(reports, "recording", recording_read)
    monkeypatch.setattr(RetainedC5RecoveryService, "latest_for_recording", recovery_read)
    monkeypatch.setattr(ConversationInference, "plan_transcription", source_plan)

    payload = await reports.transcript(uuid4())

    assert payload["duration_ms"] == 1_000
    assert payload["segments"][-1]["end_ms"] == 1_000
    assert "playback_projection" not in payload
    assert checkpoint.payload["segments"][-1]["end_ms"] == 1_135


def _being_analysed(
    monkeypatch: pytest.MonkeyPatch,
    *,
    plan_state: str | None = "active",
    listening: str | None = "completed",
    own: bool = True,
    texts: tuple[str, ...] = ("Hello, is this a good time?", "Yes, please go ahead."),
) -> tuple[AcquisitionReports, SimpleNamespace, SimpleNamespace]:
    """A call without a report: its newest plan, its listening step and its reader as given."""
    recording = _recording()
    binding = binding_for(recording)
    c0 = build_checkpoint(binding, "C0", "recording-v1", {}, (), "0" * 64)
    transcript = {
        "source_sha256": recording.source_sha256,
        "revision": "listening-r1",
        "timebase_id": "listening-seconds",
        "duration_ms": 1_000 * len(texts),
        "segments": [
            {
                "id": f"s{index + 1}",
                "speaker_id": f"speaker_{index % 2}",
                "start_ms": index * 1_000,
                "end_ms": index * 1_000 + 900,
                "text": text,
            }
            for index, text in enumerate(texts)
        ],
    }
    c2 = build_checkpoint(binding, "C2", "listening-v1", {}, (c0,), content_hash(transcript))
    checkpoint = SimpleNamespace(
        id=uuid4(),
        stage="C2",
        cache_key=c2.cache_key,
        manifest_sha256=c2.manifest_sha256,
        payload_sha256=c2.payload_sha256,
        manifest=c2.as_dict(),
        payload=transcript,
        erased_at=None,
    )

    class Database:
        async def scalars(self, _query: object) -> list[object]:
            return []  # nothing is marked yet

        async def scalar(self, _query: object) -> SimpleNamespace:
            return checkpoint

    scope = SimpleNamespace(processing_lease_id=uuid4())

    async def require_submission_owner(_submission_id: object, **asked: object) -> object:
        # Asked for the person's own call: never with a grant to read a colleague's.
        assert set(asked) == {"token", "actor", "shared_identity_locks"}
        if not own:
            raise ConversationNotFound("This upload is unavailable.")
        return scope

    reports = AcquisitionReports(
        SimpleNamespace(
            database=Database(),
            clock=lambda: datetime.now(UTC),
            require_submission_owner=require_submission_owner,
        )
    )
    plan = None if plan_state is None else SimpleNamespace(state=plan_state)

    async def recording_read(*args: object, **kwargs: object) -> tuple[object, SimpleNamespace]:
        return scope, recording

    async def nothing(*args: object, **kwargs: object) -> None:
        return None

    async def current_plan(asked: object, value: object) -> SimpleNamespace | None:
        assert asked is scope and value is recording
        return plan

    async def executions(
        database: object, value: object, lease: object, chosen: object, known: object
    ) -> list[SimpleNamespace]:
        assert value is recording and lease == scope.processing_lease_id and chosen is plan
        if listening is None:
            return []
        done = checkpoint.id if listening == "completed" else None
        return [
            SimpleNamespace(task=SimpleNamespace(stage="C2", state=listening, checkpoint_id=done))
        ]

    async def source_plan(self: ConversationInference, value: object) -> SimpleNamespace:
        return SimpleNamespace(duration_ms=transcript["duration_ms"])

    monkeypatch.setattr(reports, "recording", recording_read)
    monkeypatch.setattr(reports, "_draft", nothing)
    monkeypatch.setattr(reports, "_current_plan", current_plan)
    monkeypatch.setattr(RetainedC5RecoveryService, "latest_for_recording", nothing)
    monkeypatch.setattr(acquisition_reports, "read_selected_executions", executions)
    monkeypatch.setattr(ConversationInference, "plan_transcription", source_plan)
    return reports, recording, checkpoint


@pytest.mark.asyncio
async def test_early_transcript_is_the_listening_steps_own_result(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    reports, recording, checkpoint = _being_analysed(monkeypatch)

    payload = await reports.transcript(uuid4(), early=True)

    assert payload == {
        name: checkpoint.payload[name]
        for name in ("source_sha256", "revision", "timebase_id", "duration_ms", "segments")
    }
    assert payload["source_sha256"] == recording.source_sha256
    # Asked for as always, it comes with the report.
    with pytest.raises(ConversationNotFound):
        await reports.transcript(uuid4())


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("plan_state", "listening"),
    [
        (None, "completed"),
        ("quoted", "completed"),
        ("held", "completed"),
        ("cancelled", "completed"),
        ("completed", "completed"),
        ("active", None),
        ("active", "queued"),
        ("active", "running"),
        ("active", "failed"),
        ("active", "uncertain"),
    ],
)
async def test_early_transcript_waits_for_a_running_analysis_that_has_listened(
    monkeypatch: pytest.MonkeyPatch, plan_state: str | None, listening: str | None
) -> None:
    reports, _, _ = _being_analysed(monkeypatch, plan_state=plan_state, listening=listening)

    with pytest.raises(ConversationNotFound):
        await reports.transcript(uuid4(), early=True)


@pytest.mark.asyncio
async def test_early_transcript_is_for_the_person_who_added_the_call(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    reports, _, _ = _being_analysed(monkeypatch, own=False)

    # A colleague's call read through the organisation: it comes with the report, as always.
    with pytest.raises(ConversationNotFound, match="will appear with your sales report"):
        await reports.transcript(uuid4(), allow_organisation_read=True, early=True)


@pytest.mark.asyncio
async def test_early_transcript_leaves_out_what_waits_for_the_report(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    reports, _, checkpoint = _being_analysed(
        monkeypatch, texts=("How many are you?", "We are 12 here.", "And what do you use today?")
    )

    segments = (await reports.transcript(uuid4(), early=True))["segments"]

    assert [segment["text"] for segment in segments] == [
        "How many are you?",
        WITHHELD_MARKER,
        "And what do you use today?",
    ]
    assert [segment["id"] for segment in segments] == ["s1", "s2", "s3"]
    assert checkpoint.payload["segments"][1]["text"] == "We are 12 here."
