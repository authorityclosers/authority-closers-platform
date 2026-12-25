"""Revenue targets' maths (owner meeting 28 Oct 2026, Dipak's idea): what it takes to reach
the rest of a month's target, from the workspace's own rates or typical ones."""

from dataclasses import replace
from datetime import UTC, date, datetime

import pytest

from ac_platform.lead_desk import revenue
from ac_platform.lead_desk.journey import transitions
from ac_platform.lead_desk.journey.model import Stage
from ac_platform.lead_desk.targets import DEFAULT_HOURS


def typical() -> revenue.Rates:
    return revenue.rates_from(revenue.Counts())[0]


def test_the_owners_example_is_four_wins_twelve_meetings_and_twenty_calls_a_day() -> None:
    # "₹5L this month → 4 wins → 12 meetings → 40 interested → about 20 calls a day".
    needs = revenue.what_it_takes(500_000, 125_000, typical(), 20, estimate=True)
    assert needs is not None
    assert (needs.wins, needs.meetings, needs.interested) == (4, 12, 40)
    assert (needs.connected, needs.calls, needs.calls_per_day) == (160, 400, 20)
    assert needs.estimate is True


def test_nothing_left_needs_nothing_and_no_average_deal_says_nothing() -> None:
    done = revenue.what_it_takes(-1, 50_000, typical(), 5, estimate=False)
    assert done is not None and (done.wins, done.calls, done.calls_per_day) == (0, 0, 0)
    assert revenue.what_it_takes(100_000, None, typical(), 5, estimate=False) is None


def test_its_own_rates_count_once_enough_happened() -> None:
    own, estimate = revenue.rates_from(
        revenue.Counts(calls=400, connected=200, interested=50, meetings=20, wins=10)
    )
    assert estimate is False
    assert own == revenue.Rates(0.5, 0.4, 0.25, 0.5)
    few, estimate = revenue.rates_from(revenue.Counts(calls=30, connected=20, interested=12))
    assert estimate is True
    # Too few calls and meetings: the typical rates stand in for those steps only.
    assert few.connected_per_call == pytest.approx(0.4)
    assert few.interested_per_connected == pytest.approx(0.6)


def test_working_days_left_count_today_and_skip_sundays() -> None:
    # Saturday 31 Oct 2026, India: today is the last working day of October.
    now = datetime(2026, 10, 31, 4, 0, tzinfo=UTC)
    assert revenue.working_days_left(now, date(2026, 10, 1), None) == 1
    # From Thursday 29 Oct with Monday to Friday set: Thursday and Friday.
    thursday = datetime(2026, 10, 29, 4, 0, tzinfo=UTC)
    weekdays = replace(DEFAULT_HOURS, days=(0, 1, 2, 3, 4))
    assert revenue.working_days_left(thursday, date(2026, 10, 1), weekdays) == 2
    # Next month, from the first.
    assert revenue.working_days_left(now, date(2026, 11, 1), None) == 25


def test_working_days_left_leave_out_the_company_s_days_off() -> None:
    month = date(2026, 12, 1)
    morning = datetime(2026, 12, 23, 4, 0, tzinfo=UTC)  # a Wednesday in India
    # 23 to 31 December without the Sunday: eight work days.
    assert revenue.working_days_left(morning, month, DEFAULT_HOURS) == 8
    # Christmas is one fewer; a day already gone, a Sunday and one next month are not.
    off = (date(2026, 12, 7), date(2026, 12, 25), date(2026, 12, 27), date(2027, 1, 26))
    closed = replace(DEFAULT_HOURS, days_off=off)
    assert revenue.working_days_left(morning, month, closed) == 7
    # On the day off itself, what is left starts tomorrow.
    christmas = datetime(2026, 12, 25, 4, 0, tzinfo=UTC)
    assert revenue.working_days_left(christmas, month, DEFAULT_HOURS) == 6
    assert revenue.working_days_left(christmas, month, closed) == 5


def test_month_gone_and_even_split() -> None:
    # October in India runs from 30 Sep 18:30 UTC for 31 days: halfway is 16 Oct 06:30 UTC.
    assert revenue.month_gone(datetime(2026, 10, 16, 6, 30, tzinfo=UTC), date(2026, 10, 1)) == 0.5
    assert revenue.even_split(1_200_000, 4) == 300_000
    assert revenue.even_split(None, 4) is None
    assert revenue.even_split(1_200_000, 0) is None


def test_a_won_stage_always_needs_the_amount_and_a_file_never_does() -> None:
    won = Stage(key="closed", label="Closed", kind="won", milestone="won")
    needs, _ = transitions.needs_of(won)
    assert transitions.AMOUNT in needs
    assert not transitions._has(transitions.AMOUNT, transitions.Given())
    assert transitions._has(transitions.AMOUNT, transitions.Given(amount=True))
    assert transitions.NEED_WORDS[transitions.AMOUNT] == "Add the deal amount."
    interested = Stage(key="keen", label="Interested", kind="interested", milestone="qualified")
    assert transitions.AMOUNT not in transitions.needs_of(interested)[0]


@pytest.mark.parametrize(
    ("kept", "wins"),
    [(None, None), (8, 8), (100, 100), (0, None), (101, None), (True, None), ("8", None)],
)
def test_only_a_whole_share_of_a_hundred_counts_as_the_wins(kept: object, wins: int | None):
    assert revenue.wins_of({"revenue": {"wins_in_100": kept}}) == wins
    assert revenue.wins_of({}) is None and revenue.wins_of({"revenue": "odd"}) is None


def test_the_days_of_a_month_are_indias_and_add_up_to_what_was_won() -> None:
    now = datetime(2026, 12, 25, 6, 0, tzinfo=UTC)
    won = [
        # 23:59 on the 1st in India, then the first minute of the 2nd.
        (datetime(2026, 12, 1, 18, 29, tzinfo=UTC), 100_000),
        (datetime(2026, 12, 1, 18, 30, tzinfo=UTC), 50_000),
        (datetime(2026, 12, 25, 5, 0, tzinfo=UTC), 7),
        # Dated later this month: today's, never lost.
        (datetime(2026, 12, 28, 5, 0, tzinfo=UTC), 3),
    ]
    days = revenue.by_day(won, now, date(2026, 12, 1))
    assert len(days) == 25
    assert days[:3] == (100_000, 50_000, 0)
    assert days[-1] == 10
    assert sum(days) == 150_010


@pytest.mark.parametrize(
    ("now", "month", "length"),
    [
        (datetime(2026, 2, 28, 12, 0, tzinfo=UTC), date(2026, 2, 1), 28),
        (datetime(2028, 2, 29, 12, 0, tzinfo=UTC), date(2028, 2, 1), 29),
        # Already the 1st in India.
        (datetime(2026, 12, 31, 18, 30, tzinfo=UTC), date(2027, 1, 1), 1),
        (datetime(2026, 12, 31, 18, 0, tzinfo=UTC), date(2026, 12, 1), 31),
    ],
)
def test_a_month_has_as_many_days_as_have_come(now: datetime, month: date, length: int) -> None:
    assert revenue.by_day([], now, month) == (0,) * length
