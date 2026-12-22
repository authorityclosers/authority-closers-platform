"""Work hours (Salestrail's business hours): when calls count and when new leads wait."""

from dataclasses import replace
from datetime import UTC, date, datetime, time, timedelta

from ac_platform.lead_desk import hours

# Monday to Saturday, 9:30 AM to 7 PM India time, new leads wait outside.
TEAM = hours.WorkHours((0, 1, 2, 3, 4, 5), time(9, 30), time(19, 0), True)


def ist(day: int, hour: int, minute: int = 0) -> datetime:
    """18 Oct 2026 is a Sunday; 19 Oct a Monday. India is UTC+5:30."""
    return datetime(2026, 10, day, hour, minute, tzinfo=hours.IST).astimezone(UTC)


def test_inside_follows_days_and_hours_in_india_time() -> None:
    assert hours.inside(TEAM, ist(19, 9, 30))
    assert hours.inside(TEAM, ist(19, 18, 59))
    assert not hours.inside(TEAM, ist(19, 19, 0))
    assert not hours.inside(TEAM, ist(19, 9, 29))
    assert not hours.inside(TEAM, ist(18, 12))  # Sunday
    # No work hours set: every hour counts.
    assert hours.inside(None, ist(18, 3))


def test_a_lead_at_night_waits_until_work_starts() -> None:
    assert hours.paused(TEAM, ist(19, 22))
    assert not hours.paused(TEAM, ist(19, 11))
    assert not hours.paused(hours.WorkHours(TEAM.days, TEAM.start, TEAM.end, False), ist(19, 22))
    assert hours.next_start(TEAM, ist(19, 22)) == ist(20, 9, 30)
    assert hours.next_start(TEAM, ist(19, 7)) == ist(19, 9, 30)
    # Saturday evening waits for Monday.
    assert hours.next_start(TEAM, ist(24, 20)) == ist(26, 9, 30)


def test_the_opening_is_said_in_plain_words() -> None:
    assert hours.opening_words(TEAM, ist(19, 7)) == "at 9:30 AM"
    assert hours.opening_words(TEAM, ist(19, 22)) == "tomorrow at 9:30 AM"
    assert hours.opening_words(TEAM, ist(24, 20)) == "on Monday at 9:30 AM"


def test_stored_hours_are_read_strictly() -> None:
    stored = hours.as_config(TEAM)
    assert stored == {
        "days": [0, 1, 2, 3, 4, 5],
        "start": "09:30",
        "end": "19:00",
        "pause_leads": True,
    }
    assert hours.parse({hours.KEY: stored}) == TEAM
    assert hours.parse({}) is None
    assert hours.parse({hours.KEY: None}) is None
    assert hours.parse({hours.KEY: {**stored, "days": []}}) is None
    assert hours.parse({hours.KEY: {**stored, "start": "19:00", "end": "09:30"}}) is None
    assert hours.parse({hours.KEY: {**stored, "start": "late"}}) is None
    assert hours.parse({hours.KEY: {**stored, "days": [9, "x", 2]}}) == hours.WorkHours(
        (2,), time(9, 30), time(19, 0), True
    )


def test_work_minutes_count_only_work_time() -> None:
    """Auto-reassign's clock (Wise Life, 19 Nov 2026): 30 work minutes, Mon-Sat."""
    # Inside one work day: the plain difference.
    assert hours.working_minutes(TEAM, ist(19, 10), ist(19, 10, 30)) == 30
    # Given out at night: the clock starts at 9:30 the next morning.
    assert hours.working_minutes(TEAM, ist(19, 23), ist(20, 9, 45)) == 15
    assert hours.working_minutes(TEAM, ist(19, 23), ist(20, 9, 29)) == 0
    # Across the evening close: 18:50-19:00 and 9:30-9:50 the next day.
    assert hours.working_minutes(TEAM, ist(19, 18, 50), ist(20, 9, 50)) == 30
    # Saturday evening to Monday: Sunday never counts.
    assert hours.working_minutes(TEAM, ist(24, 18, 45), ist(26, 9, 45)) == 30
    # A lunch break doesn't count either.
    lunch = hours.WorkHours(TEAM.days, TEAM.start, TEAM.end, False, ((time(13), time(14)),))
    assert hours.working_minutes(lunch, ist(19, 12, 50), ist(19, 14, 20)) == 30
    # No work hours: every minute; the clock never runs backwards.
    assert hours.working_minutes(None, ist(18, 23), ist(19, 0)) == 60
    assert hours.working_minutes(TEAM, ist(19, 11), ist(19, 10)) == 0


def test_a_day_off_is_no_work_time() -> None:
    off = replace(TEAM, days_off=(date(2026, 10, 20),))
    assert hours.inside(off, ist(19, 12)) and hours.inside(off, ist(21, 12))
    assert not hours.inside(off, ist(20, 12))
    assert hours.paused(off, ist(20, 12))
    assert hours.day_spans(off, date(2026, 10, 20)) == []
    # Monday night waits for Wednesday, and so does a lead on the day off itself.
    assert hours.next_start(off, ist(19, 22)) == ist(21, 9, 30)
    assert hours.next_start(off, ist(20, 12)) == ist(21, 9, 30)
    assert hours.opening_words(off, ist(19, 22)) == "on Wednesday at 9:30 AM"
    assert hours.working_minutes(off, ist(19, 18, 50), ist(21, 9, 50)) == 30
    assert hours.working_minutes(off, ist(20, 10), ist(20, 18)) == 0


def test_a_long_closing_ends_on_the_day_the_team_is_back() -> None:
    # Monday to Friday, closed for four weeks from 19 October.
    closed = tuple(date(2026, 10, 19) + timedelta(days=day) for day in range(26))
    off = hours.WorkHours(
        (0, 1, 2, 3, 4),
        TEAM.start,
        TEAM.end,
        True,
        days_off=tuple(day for day in closed if day.weekday() < 5),
    )
    back = datetime(2026, 11, 16, 9, 30, tzinfo=hours.IST)
    assert hours.next_start(off, ist(16, 20)) == back
    assert hours.opening_words(off, ist(16, 20)) == "on 16 November at 9:30 AM"
    assert hours.working_minutes(off, ist(16, 18, 50), back + timedelta(minutes=20)) == 30
    # A team that works on Mondays only, with two of them off.
    mondays = replace(off, days=(0,), days_off=(date(2026, 10, 19), date(2026, 10, 26)))
    assert hours.next_start(mondays, ist(18, 12)) == datetime(2026, 11, 2, 9, 30, tzinfo=hours.IST)


def test_days_off_are_stored_only_when_there_are_any() -> None:
    assert "days_off" not in (hours.as_config(TEAM) or {})
    off = replace(TEAM, days_off=(date(2026, 10, 20), date(2026, 11, 9)))
    stored = hours.as_config(off)
    assert stored is not None
    assert stored["days_off"] == ["2026-10-20", "2026-11-09"]
    assert hours.parse({hours.KEY: stored}) == off
    # Twice the same, out of order, and things that are no dates.
    mixed = ["2026-11-09", "2026-10-20", "2026-11-09", "Diwali", None, 5]
    assert hours.parse({hours.KEY: {**stored, "days_off": mixed}}) == off
    assert hours.parse({hours.KEY: {**stored, "days_off": "2026-11-09"}}) == TEAM
    # The latest ones are kept.
    many = [(date(2026, 1, 1) + timedelta(days=day)).isoformat() for day in range(90)]
    kept = hours.parse({hours.KEY: {**stored, "days_off": many}})
    assert kept is not None
    assert [day.isoformat() for day in kept.days_off] == many[-hours.DAYS_OFF_KEPT :]


def test_a_day_off_elsewhere_changes_nothing() -> None:
    """With no days off, or only far ones, every answer is the one of the weekly hours."""
    far = replace(TEAM, days_off=(date(2025, 1, 1), date(2028, 1, 3)))
    for step in range(0, 14 * 24 * 60, 97):
        at = ist(12, 0) + timedelta(minutes=step)
        assert hours.inside(far, at) == hours.inside(TEAM, at)
        assert hours.next_start(far, at) == hours.next_start(TEAM, at)
        assert hours.opening_words(far, at) == hours.opening_words(TEAM, at)
        until = at + timedelta(minutes=step % 9000)
        assert hours.working_minutes(far, at, until) == hours.working_minutes(TEAM, at, until)


def test_the_hours_view_says_its_clock() -> None:
    """v1.93.1: a seller's phone reads the hours on the lead and counts the next try in
    the team's own clock, not the phone's."""
    from ac_platform.lead_desk.store import hours_view

    view = hours_view(TEAM, ist(19, 22))
    assert view is not None
    assert (view.days, view.start, view.end) == ((0, 1, 2, 3, 4, 5), "09:30", "19:00")
    assert view.timezone == "Asia/Kolkata"
    assert view.inside is False and view.next_start == ist(20, 9, 30)
    assert hours_view(None, ist(19, 22)) is None
