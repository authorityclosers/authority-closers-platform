"""Targets, progress and pace (team engine, docs/product/lead-desk/team-engine.md, section 2
and scenarios 7 to 9), with seeded property checks."""

from __future__ import annotations

import random
from dataclasses import replace
from datetime import datetime, time, timedelta

import pytest

from ac_platform.lead_desk.hours import IST, WorkHours
from ac_platform.lead_desk.targets import (
    DEFAULT_HOURS,
    METRICS,
    Fact,
    Target,
    count,
    pace,
    progress,
)

# Wednesday 28 Oct 2026.
WED = datetime(2026, 10, 28, tzinfo=IST)


def at(day: datetime, hour: int, minute: int = 0) -> datetime:
    return day.replace(hour=hour, minute=minute)


def test_calls_and_connects_are_the_calls_out_and_their_phone_evidence() -> None:
    # Dipak's honest numbers (3 Nov 2026; bug report #170): a result is never a call, and
    # only a call's own evidence connects it, not its saved outcome.
    facts = [
        Fact("call", at(WED, 11), call="c1", connected=True),
        Fact("result", at(WED, 11, 5), call="c1", connected=True),
        Fact("result", at(WED, 12), connected=True),
        Fact("call", at(WED, 13), call="c2", connected=False),
    ]
    assert count(facts, "calls") == 2
    assert count(facts, "connects") == 1


def test_day_pace_and_behind_with_slack() -> None:
    target = [Target("calls", "day", 50)]
    now = at(WED, 14, 30)
    calls = lambda n: [Fact("call", at(WED, 11), call=f"c{i}") for i in range(n)]  # noqa: E731
    behind = progress(calls(18), target, DEFAULT_HOURS, now)[0]
    assert behind.pace == pytest.approx(0.5) and behind.expected == pytest.approx(25)
    assert behind.behind and behind.short == 7
    on_pace = progress(calls(22), target, DEFAULT_HOURS, now)[0]
    assert not on_pace.behind


def test_week_pace_counts_work_days_done() -> None:
    assert pace("week", DEFAULT_HOURS, at(WED, 19)) == pytest.approx(0.5)
    week = progress([], [Target("calls", "week", 200)], DEFAULT_HOURS, at(WED, 19))[0]
    assert week.expected == pytest.approx(100)


def test_no_pace_before_work_on_a_day_off_and_full_after_work() -> None:
    assert pace("day", DEFAULT_HOURS, at(WED, 9)) == 0
    assert pace("day", DEFAULT_HOURS, at(WED, 20)) == 1
    sunday = WED + timedelta(days=4)
    assert pace("day", DEFAULT_HOURS, at(sunday, 12)) == 0
    assert not progress([], [Target("calls", "day", 40)], DEFAULT_HOURS, at(sunday, 12))[0].behind


def test_a_company_day_off_is_no_work_day_for_the_pace() -> None:
    monday = WED - timedelta(days=2)
    tuesday = WED - timedelta(days=1)
    closed = replace(DEFAULT_HOURS, days_off=(monday.date(),))
    # The day itself asks for nothing, and the week has not begun.
    assert pace("day", closed, at(monday, 15)) == 0
    assert pace("week", closed, at(monday, 20)) == 0
    # Tuesday is the first of five work days: 40 minutes into it is 40 of 5 x 540 minutes.
    assert pace("day", closed, at(tuesday, 14, 30)) == pytest.approx(0.5)
    assert pace("week", closed, at(tuesday, 10, 40)) == pytest.approx(40 / 540 / 5)
    calls = [Target("calls", "week", 300)]
    assert not progress([], calls, closed, at(tuesday, 10, 40))[0].behind
    # By Saturday evening the whole target is due, as in any week.
    assert pace("week", closed, at(WED + timedelta(days=3), 19)) == 1
    # A day off on the weekly day off takes nothing away, and one next week not from this one.
    sunday = WED + timedelta(days=4)
    for elsewhere in (sunday, sunday + timedelta(days=1)):
        same = replace(DEFAULT_HOURS, days_off=(elsewhere.date(),))
        assert pace("week", same, at(WED, 19)) == pace("week", DEFAULT_HOURS, at(WED, 19))
    # A week with nobody at work asks for nothing at all.
    away = replace(
        DEFAULT_HOURS, days_off=tuple((monday + timedelta(days=n)).date() for n in range(6))
    )
    assert pace("week", away, at(WED, 19)) == 0


def test_only_the_period_counts() -> None:
    yesterday = Fact("call", at(WED - timedelta(days=1), 12), call="old")
    monday = Fact("call", at(WED - timedelta(days=2), 12), call="mon")
    today = Fact("call", at(WED, 12), call="new")
    targets = [Target("calls", "day", 10), Target("calls", "week", 50)]
    day, week = progress([yesterday, monday, today], targets, None, at(WED, 13))
    assert (day.done, week.done) == (1, 3)


@pytest.mark.parametrize("seed", range(40))
def test_properties(seed: int) -> None:
    rng = random.Random(seed)  # noqa: S311 - seeded test data, not security
    start = rng.randint(7, 11)
    hours = WorkHours(
        days=tuple(sorted(rng.sample(range(7), rng.randint(1, 7)))),
        start=time(start),
        end=time(start + rng.randint(4, 10)),
        pause_leads=False,
    )
    now = WED + timedelta(minutes=rng.randint(0, 6 * 24 * 60))
    targets = [
        Target(metric, rng.choice(["day", "week"]), rng.randint(1, 80)) for metric in METRICS
    ]
    facts: list[Fact] = []
    previous = progress(facts, targets, hours, now)
    for _ in range(rng.randint(0, 60)):
        moment = now - timedelta(minutes=rng.randint(0, 3 * 24 * 60))
        facts.append(
            Fact(
                rng.choice(["call", "result", "follow_up", "meeting_booked"]),
                moment,
                call=rng.choice([None, f"c{rng.randint(1, 30)}"]),
                connected=rng.choice([None, True, False]),
            )
        )
        current = progress(facts, targets, hours, now)
        # More activity never lowers progress.
        for before, after in zip(previous, current, strict=True):
            assert after.done >= before.done
            assert after.pace == before.pace
            # Behind means short of the target.
            if after.behind:
                assert after.done < after.target
            assert 0 <= after.pace <= 1
        previous = current
