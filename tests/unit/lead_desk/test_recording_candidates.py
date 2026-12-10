"""A recording after a redial attaches to the call that connected (Dipak, 10 Dec 2026)."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

from ac_platform.lead_desk.models import LeadEvent
from ac_platform.lead_desk.store import _recording_candidates

START = datetime(2026, 12, 10, 10, 24, 0, tzinfo=UTC)


def call(seconds_from_start: int, **data: object) -> LeadEvent:
    return LeadEvent(
        id=uuid4(),
        kind="call",
        data={"via": "phone", "direction": "outgoing", **data},
        created_at=START + timedelta(seconds=seconds_from_start),
    )


def test_failed_dial_before_the_redial_is_not_a_candidate() -> None:
    failed = call(-63, connected=False, duration_seconds=0)
    talked = call(0, connected=True, duration_seconds=690)
    assert _recording_candidates([failed, talked], START) == [talked]


def test_zero_second_dial_without_a_verdict_is_dropped_too() -> None:
    silent = call(-6, duration_seconds=0)
    talked = call(0, connected=True, duration_seconds=27)
    assert _recording_candidates([silent, talked], START) == [talked]


def test_app_dial_waiting_for_its_call_log_stays_a_candidate() -> None:
    app_dial = LeadEvent(
        id=uuid4(), kind="call", data={"via": "app"}, created_at=START + timedelta(seconds=2)
    )
    assert _recording_candidates([app_dial], START) == [app_dial]


def test_nearest_connected_call_wins_when_clearly_nearer() -> None:
    near = call(3, connected=True, duration_seconds=40)
    far = call(70, connected=True, duration_seconds=20)
    assert _recording_candidates([far, near], START) == [near]


def test_a_real_tie_is_still_asked() -> None:
    one = call(2, connected=True, duration_seconds=40)
    two = call(-3, connected=True, duration_seconds=40)
    assert len(_recording_candidates([one, two], START)) == 2


def test_only_unanswered_calls_keep_the_old_behaviour() -> None:
    lone = call(-5, connected=False, duration_seconds=0)
    assert _recording_candidates([lone], START) == [lone]


def test_in_app_dial_waiting_for_its_call_log_is_not_unanswered() -> None:
    waiting = call(1, duration_seconds=0, confirmation="not_confirmed")
    failed = call(-63, connected=False, duration_seconds=0)
    assert _recording_candidates([failed, waiting], START) == [waiting]
