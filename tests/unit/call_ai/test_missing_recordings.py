"""A connected lead call with no recording two minutes after it ended counts as missing
(owner, 30 Oct 2026, fix 5); the day is India's."""

from datetime import UTC, datetime, timedelta
from typing import Any, NamedTuple
from uuid import UUID, uuid4

from ac_platform.call_ai import missing_recordings

NOW = datetime(2026, 10, 30, 9, 0, tzinfo=UTC)  # 14:30 India time


class Row(NamedTuple):
    """A call as Home lists it (LeadDesk._call_rows' CallRow)."""

    event_id: UUID
    actor: UUID | None
    at: datetime
    data: dict[str, Any]
    lead_id: UUID = UUID(int=0)


def test_the_day_starts_at_midnight_india_time() -> None:
    assert missing_recordings.day_start(NOW) == datetime(2026, 10, 29, 18, 30, tzinfo=UTC)
    # Just after midnight India time is already the next day.
    late = datetime(2026, 10, 30, 18, 31, tzinfo=UTC)
    assert missing_recordings.day_start(late) == datetime(2026, 10, 30, 18, 30, tzinfo=UTC)


def test_two_minutes_after_the_call_ended() -> None:
    call = {"via": "phone", "duration_seconds": 60}
    started = NOW - timedelta(minutes=3)  # ended two minutes ago
    assert missing_recordings.is_missing(started, call, NOW)
    assert not missing_recordings.is_missing(started + timedelta(seconds=1), call, NOW)


def test_only_connected_lead_calls_expect_a_recording() -> None:
    long_ago = NOW - timedelta(hours=1)
    for data in (
        {"via": "phone", "direction": "missed"},
        {"via": "phone", "duration_seconds": 0},
        {"simulated": True, "duration_seconds": 40},
        {"recording": True, "for_call": "a-call", "duration_seconds": 40},
        # A call in: Home's Tried counts only the calls a seller makes.
        {"via": "phone", "direction": "incoming", "duration_seconds": 40},
    ):
        assert not missing_recordings.is_missing(long_ago, data, NOW), data
    # An answered call in expects a recording too: it is counted apart.
    came_in = {"via": "phone", "direction": "incoming", "duration_seconds": 40}
    assert missing_recordings.lacks_recording(long_ago, came_in, NOW)
    assert not missing_recordings.lacks_recording(NOW, came_in, NOW)
    assert not missing_recordings.lacks_recording(
        long_ago, {"via": "phone", "direction": "missed", "duration_seconds": 40}, NOW
    )


def test_the_count_comes_from_homes_own_calls_and_never_beats_tried() -> None:
    # Persona QA, 31 Oct 2026: "2 calls have no recording" beside Home's "Tried 0".
    seller, other = uuid4(), uuid4()
    earlier = NOW - timedelta(minutes=30)
    lead = uuid4()
    rows = [
        Row(missing := uuid4(), seller, earlier, {"duration_seconds": 45}, lead),
        Row(recorded := uuid4(), seller, earlier, {"duration_seconds": 30}),
        Row(uuid4(), seller, earlier, {"duration_seconds": 0}),  # tried, not connected
        Row(uuid4(), seller, earlier, {"direction": "incoming", "duration_seconds": 50}),
        Row(uuid4(), seller, NOW, {"duration_seconds": 20}),  # its recording may still come
        Row(uuid4(), other, earlier, {"duration_seconds": 25}),  # missing, another seller
    ]
    today = missing_recordings.tally(rows, {str(recorded)}, NOW)
    assert today.tried == {seller: 4, other: 1}
    assert today.missing.by_person == {seller: 1, other: 1}
    assert today.missing.total == 2
    assert today.missing.latest[seller] == earlier
    # The calls themselves, for the line on Calls and Reports (teardown 13, ph1-27).
    mine = [item for item in today.items if item.person_id == seller]
    assert mine == [missing_recordings.MissingCall(missing, lead, seller, earlier, 45)]
    assert len(today.items) == 2
    nothing = missing_recordings.tally([], set(), NOW)
    assert nothing.tried == {} and nothing.missing.total == 0 and nothing.items == ()


def test_answered_calls_in_are_counted_and_listed_apart() -> None:
    seller, other, lead = uuid4(), uuid4(), uuid4()
    earlier, later = NOW - timedelta(minutes=30), NOW - timedelta(minutes=20)
    came_in = {"via": "phone", "direction": "incoming", "duration_seconds": 50}
    rows = [
        Row(first := uuid4(), seller, earlier, came_in, lead),
        Row(second := uuid4(), seller, later, came_in, lead),
        Row(recorded := uuid4(), seller, earlier, came_in),
        Row(uuid4(), seller, NOW, came_in),  # its recording may still come
        Row(uuid4(), seller, earlier, {"via": "phone", "direction": "missed"}),
        Row(uuid4(), seller, earlier, {**came_in, "duration_seconds": 0}),  # never answered
        Row(made := uuid4(), seller, earlier, {"via": "phone", "duration_seconds": 45}, lead),
        Row(uuid4(), other, earlier, came_in),
        Row(uuid4(), None, earlier, came_in),
    ]
    today = missing_recordings.tally(rows, {str(recorded)}, NOW)
    assert today.missing.incoming_by_person == {seller: 2, other: 1}
    assert today.missing.incoming == 3
    assert [call.event_id for call in today.incoming if call.person_id == seller] == [second, first]
    assert today.incoming[0] == missing_recordings.MissingCall(second, lead, seller, later, 50)
    # The calls a seller makes keep their own numbers: Home's Tried, and never more missing.
    assert today.tried == {seller: 1}
    assert (today.missing.total, today.missing.by_person) == (1, {seller: 1})
    assert [call.event_id for call in today.items] == [made]
    assert today.missing.latest == {seller: earlier}
