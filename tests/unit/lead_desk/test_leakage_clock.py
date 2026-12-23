"""Waits in work hours: nights, closing time, days off and a week off."""

from __future__ import annotations

import random
from dataclasses import replace
from datetime import UTC, date, datetime, time, timedelta

import pytest

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk.leakage import clock

IST = work_hours.IST
HOURS = work_hours.WorkHours(
    days=(0, 1, 2, 3, 4, 5), start=time(9, 45), end=time(18, 30), pause_leads=False
)


def at(day: int, clock_time: str) -> datetime:
    """A day of March 2026 (the 2nd is a Monday) in India time."""
    hour, minute, *second = (int(part) for part in clock_time.split(":"))
    return datetime(2026, 3, day, hour, minute, *second, tzinfo=IST)


def test_a_lead_at_night_waits_from_opening_time() -> None:
    assert clock.waited(HOURS, at(3, "03:10"), at(3, "10:00")) == 15
    assert clock.waited(HOURS, at(3, "03:10"), at(3, "10:01")) == 16
    assert clock.deadline(HOURS, at(3, "03:10"), 15) == at(3, "10:00")


def test_a_call_before_opening_waited_nothing() -> None:
    assert clock.waited(HOURS, at(3, "03:10"), at(3, "09:20")) == 0
    assert clock.waited(HOURS, at(3, "03:10"), at(3, "09:45")) == 0


def test_the_minute_of_the_target_is_in_time_to_its_last_second() -> None:
    came = at(3, "12:00")
    assert clock.waited(HOURS, came, at(3, "12:15")) == 15
    assert clock.waited(HOURS, came, at(3, "12:15:59")) == 15
    assert clock.waited(HOURS, came, at(3, "12:16")) == 16
    assert clock.in_time(HOURS, came, 15) == at(3, "12:16")


def test_just_before_closing_the_minutes_go_on_the_next_morning() -> None:
    came = at(3, "18:20")
    assert clock.waited(HOURS, came, at(3, "23:00")) == 10
    assert clock.waited(HOURS, came, at(4, "09:50")) == 15
    assert clock.deadline(HOURS, came, 15) == at(4, "09:50")
    # Ten minutes end exactly at closing; until the morning nothing more passes.
    assert clock.deadline(HOURS, came, 10) == at(3, "18:30")
    assert clock.waited(HOURS, came, at(4, "09:45")) == 10
    assert clock.in_time(HOURS, came, 10) == at(4, "09:46")


def test_a_sunday_and_a_holiday_are_no_work_time() -> None:
    # Saturday 7 March 18:00; Sunday is off, Monday 9 March a holiday.
    holiday = work_hours.WorkHours(
        HOURS.days, HOURS.start, HOURS.end, False, days_off=(date(2026, 3, 9),)
    )
    came = at(7, "18:00")
    assert clock.waited(HOURS, came, at(9, "10:00")) == 45
    assert clock.waited(holiday, came, at(9, "17:00")) == 30
    assert clock.waited(holiday, came, at(10, "10:00")) == 45
    assert clock.deadline(holiday, came, 45) == at(10, "10:00")
    assert clock.deadline(holiday, at(8, "11:00"), 0) == at(10, "09:45")


def test_a_week_off_counts_nothing() -> None:
    week = work_hours.WorkHours(
        HOURS.days,
        HOURS.start,
        HOURS.end,
        False,
        days_off=tuple(date(2026, 3, day) for day in range(9, 15)),
    )
    came = at(7, "18:25")
    assert clock.waited(week, came, at(15, "20:00")) == 5
    assert clock.waited(week, came, at(16, "09:55")) == 15
    assert clock.deadline(week, came, 15) == at(16, "09:55")


def test_a_break_counts_nothing() -> None:
    lunch = work_hours.WorkHours(
        HOURS.days, HOURS.start, HOURS.end, False, breaks=((time(13), time(13, 45)),)
    )
    assert clock.waited(lunch, at(3, "12:50"), at(3, "13:30")) == 10
    assert clock.waited(lunch, at(3, "12:50"), at(3, "13:50")) == 15
    assert clock.deadline(lunch, at(3, "13:10"), 0) == at(3, "13:45")


@pytest.mark.parametrize(
    "breaks",
    [
        ((time(9, 45), time(18, 30)),),
        ((time(9), time(13)), (time(13), time(16)), (time(16), time(20))),
    ],
)
def test_breaks_that_fill_the_whole_day_are_not_counted(
    breaks: tuple[tuple[time, time], ...],
) -> None:
    hours = replace(HOURS, breaks=breaks)
    assert clock.waited(hours, at(3, "12:00"), at(3, "12:20")) == 20
    assert clock.deadline(hours, at(3, "12:00"), 15) == at(3, "12:15")
    assert clock.deadline(hours, at(3, "20:00"), 0) == at(4, "09:45")
    # Saturday evening: the Sunday is off all the same.
    assert clock.deadline(hours, at(7, "18:20"), 15) == at(9, "09:50")


def test_where_nobody_ever_works_no_time_passes() -> None:
    never = replace(HOURS, days=())
    came = at(3, "12:00")
    assert clock.waited(never, came, at(20, "12:00")) == 0
    assert clock.deadline(never, came, 0) == clock.deadline(never, came, 15) == came


def test_no_wait_and_a_wait_of_two_years() -> None:
    came = at(3, "12:00")
    assert clock.waited(HOURS, came, came) == 0
    assert clock.waited(HOURS, came, came - timedelta(hours=1)) == 0
    # Six days a week of 525 minutes, over 104 whole weeks.
    assert clock.waited(HOURS, came, came + timedelta(weeks=104)) == 104 * 6 * 525
    assert clock.deadline(HOURS, came, 104 * 6 * 525) == came + timedelta(weeks=104)


def test_the_running_sum_is_the_minutes_counted_one_by_one() -> None:
    rng = random.Random(11)  # noqa: S311  (made-up data)
    for _ in range(12):
        hours = work_hours.WorkHours(
            days=tuple(sorted(rng.sample(range(7), rng.randint(2, 7)))),
            start=time(rng.randint(8, 11), rng.choice((0, 15, 30))),
            end=time(rng.randint(16, 21)),
            pause_leads=False,
            breaks=((time(13), time(14)),) if rng.random() < 0.5 else (),
            days_off=tuple(date(2026, 3, rng.randint(1, 28)) for _ in range(rng.randrange(4))),
        )
        since = datetime(2026, 3, 1, tzinfo=UTC) + timedelta(minutes=rng.randrange(20_000))
        until = since + timedelta(minutes=rng.randrange(12_000))
        slow = 0
        moment = since
        while moment < until:
            local = moment.astimezone(IST)
            slow += any(
                low <= local.time() < high
                for low, high in work_hours.day_spans(hours, local.date())
            )
            moment += timedelta(minutes=1)
        assert clock.waited(hours, since, until) == slow
        if slow:
            assert clock.waited(hours, since, clock.deadline(hours, since, slow)) == slow
