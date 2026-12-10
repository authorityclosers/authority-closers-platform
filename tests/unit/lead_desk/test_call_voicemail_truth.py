"""A voicemail is not a connected call (B07, 10 Dec 2026), and a refused recording has a
reason (G2): the pure rules."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from ac_platform.call_ai import policy
from ac_platform.lead_desk import capture_refusals
from ac_platform.lead_desk.call_evidence import (
    EVIDENCE,
    MANUAL,
    OUTCOME,
    overlay,
    voicemail,
)
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.store import call_answered, outcome_known


def _transcript(duration_ms: int, *segments: tuple[str, int, int]) -> dict[str, Any]:
    return {
        "duration_ms": duration_ms,
        "segments": [
            {"speaker_id": speaker, "start_ms": start, "end_ms": end}
            for speaker, start, end in segments
        ],
    }


def test_a_short_no_conversation_call_is_a_voicemail() -> None:
    # The carrier's "leave a message" greeting: one voice, 9 seconds.
    greeting = _transcript(12_000, ("A", 1_000, 10_000))
    assert policy.short_call_reason(greeting) == "no_conversation"
    assert policy.voicemail(greeting) is True
    # Dead air over a minute: no conversation, but too long to be read as a voicemail (a
    # silent recording of a real call keeps the phone's verdict).
    silent = _transcript(240_000, ("A", 0, 5_000))
    assert policy.short_call_reason(silent) == "no_conversation"
    assert policy.voicemail(silent) is False
    # A one-sided call over a minute: the prospect said a word; still connected.
    one_sided = _transcript(90_000, ("A", 0, 70_000), ("B", 70_000, 73_000))
    assert policy.short_call_reason(one_sided) == "no_conversation"
    assert policy.voicemail(one_sided) is False
    # A short real conversation is a short call, not a voicemail.
    short = _transcript(45_000, ("A", 0, 20_000), ("B", 20_000, 44_000))
    assert policy.short_call_reason(short) == "short_call"
    assert policy.voicemail(short) is False
    # No length at all: never guessed.
    assert policy.voicemail({"segments": []}) is False


def test_transcript_length_falls_back_to_the_last_segment() -> None:
    assert policy.transcript_ms({"segments": [{"start_ms": 0, "end_ms": 7_500}]}) == 7_500
    assert policy.transcript_ms({"duration_ms": "x", "segments": [{"end_ms": "y"}]}) == 0


def test_the_no_conversation_marker_reads_the_call_not_connected() -> None:
    call = {"via": "dialler_recording", "duration_seconds": 12, "connected": True}
    assert call_answered(call) is True
    marked = overlay(call, [{OUTCOME: "call-1", "connected": False, "reason": "voicemail"}])
    assert marked == {**call, "connected": False, "reason": "voicemail"}
    assert voicemail(marked) is True
    assert call_answered(marked) is False
    assert outcome_known(marked) is True
    # A recording joined to the call (its submission) no longer says it connected.
    assert call_answered({**marked, "submission_id": "s-1"}) is False
    # The marker wins over the phone's log and over the seller's own pick.
    tracked = {"via": "phone", "confirmation": "not_confirmed", "duration_seconds": 0}
    picked = overlay(
        tracked,
        [
            {MANUAL: "call-2", "connected": True},
            {OUTCOME: "call-2", "connected": False, "reason": "voicemail"},
        ],
    )
    assert picked["confirmation"] == "manual" and voicemail(picked)
    logged = overlay(
        {"via": "phone", "confirmation": "call_log", "duration_seconds": 8, "connected": True},
        [{EVIDENCE: "call-3", "confirmation": "call_log", "duration_seconds": 8}],
    )
    assert call_answered(logged) is True
    # Without the marker nothing changes, and another reason is not a voicemail.
    assert overlay(call, []) == call
    assert call_answered({**call, "connected": False, "reason": "busy"}) is True


def test_refusals_have_short_reasons() -> None:
    assert (
        capture_refusals.reason(DeskError(409, "This number must match exactly one of your leads."))
        == "lead_not_unique"
    )
    assert (
        capture_refusals.reason(DeskError(409, "Choose which call this recording belongs to."))
        == "ambiguous_call"
    )
    assert capture_refusals.reason(DeskError(409, "Something new.")) == "refused"


def test_a_refusal_window_is_recording_calls_own() -> None:
    start = datetime(2026, 12, 10, 10, 0, tzinfo=UTC)
    window = capture_refusals._window({"started_at": start.isoformat(), "duration_seconds": 30})
    assert window == (start - timedelta(seconds=90), start + timedelta(seconds=120))
    assert capture_refusals._window({"started_at": "not a time"}) is None
