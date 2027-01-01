"""The leakage report over whole made-up companies: amounts by hand, and what must hold for
every company there is."""

from __future__ import annotations

import logging
import random
from collections import Counter
from collections.abc import Iterator
from dataclasses import replace
from datetime import UTC, datetime, time, timedelta
from functools import lru_cache
from uuid import UUID, uuid5

import pytest

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk.leakage import contracts as view
from ac_platform.lead_desk.leakage import engine, maths
from ac_platform.lead_desk.leakage.facts import (
    Concern,
    Ended,
    Heard,
    LeadPath,
    Promise,
    Rules,
    Try,
)
from tests.unit.lead_desk import leakage_worlds as worlds

NOW = datetime(2026, 12, 22, 9, 30, tzinfo=UTC)
# Open every day, so each of these leads is called after the same work time.
RULES = Rules(
    hours=work_hours.WorkHours(tuple(range(7)), time(9, 30), time(19), pause_leads=False),
    hours_set=True,
)
SPACE = UUID("5a1e5a1e-0000-4000-8000-000000000002")
PEOPLE = tuple(UUID(int=number) for number in range(1, 6))
# The ninety days whose leads have had their forty-five days to buy.
START = engine.day_start((NOW - timedelta(days=45)).astimezone(engine.IST).date()) - timedelta(
    days=90
)
ALL = view.LeakageFilters()
HARM = {
    "unassigned": 0.8,
    "never_called": 0.9,
    "late_first_call": 0.6,
    "missed_promise": 0.6,
    **{f"objection_{key}": 0.5 for key in worlds.KEYS},
}


def leads(
    many: int,
    paid: int,
    *,
    wait: int = 5,
    still_open: int = 0,
    course: str | None = "Course",
    price: int = 18_000,
    since: datetime = START,
    days: int = 90,
    seller: UUID | None = None,
    **known: object,
) -> Iterator[LeadPath]:
    """Leads spread over the days, called after ``wait`` minutes, so many of them paid."""
    ends = ["paid"] * paid + ["open"] * still_open + ["not_paid"] * (many - paid - still_open)
    random.Random(many + paid).shuffle(ends)  # noqa: S311  (made-up data)
    for number, result in enumerate(ends):
        came = (since + timedelta(days=int(number * days / many))).replace(hour=11)
        person = seller or PEOPLE[number % len(PEOPLE)]
        yield LeadPath(
            **{  # type: ignore[arg-type]
                "lead_id": uuid5(SPACE, f"{many} {paid} {wait} {course} {since} {seller} {number}"),
                "arrived_at": came,
                "filed_at": came,
                "source": "Web",
                "course": course,
                "result": result,
                "result_at": None if result == "open" else came + timedelta(days=5),
                "lost_reason": "no_response" if result == "not_paid" else None,
                "amount": price if result == "paid" else None,
                "owners": ((came, None), (came + timedelta(minutes=1), person)),
                "calls": (Try(came + timedelta(minutes=wait), person, True, False),),
                **known,
            }
        )


def full(paths: list[LeadPath], **how: object) -> tuple[engine.Worked, view.LeakageReport]:
    worked = engine.work(paths, RULES, NOW, **how)  # type: ignore[arg-type]
    return worked, engine.report(worked, ALL, can_manage=True)


def row(report: view.LeakageReport, key: str) -> view.LeakageReason:
    return next(reason for reason in report.reasons if reason.key == key)


LATE = 400


def test_one_amount_by_hand() -> None:
    worked, report = full([*leads(540, 27, wait=LATE), *leads(900, 99)])
    late = row(report, "late_first_call")
    assert late.state == "shown"
    # 540 leads in three months, 5 in 100 bought; of those called in time 11 did.
    assert (late.per_month, late.affected.rate, late.gap, late.value) == (180, 5.0, 6.0, 18_000)
    assert late.compared is not None
    assert (late.compared.rate, late.compared.plain_rate) == (11.0, 11.0)
    assert late.amount == 180 * 6 * 180 == 194_400
    assert late.more_sales == 10.8
    head = report.headline
    assert (head.state, head.amount, head.leads) == ("money", 194_400, 540)
    # 126 sales of 18,000 in three months, and what could come on top.
    assert (head.now_amount, head.possible_amount, head.percent) == (756_000, 950_400, 25.7)
    assert [check.ok for check in late.checks] == [True] * 7
    assert len(engine.evidence(worked, "late_first_call", "affected")) == 540
    assert len(engine.evidence(worked, "late_first_call", "compared")) == 900
    assert (report.basis.leads, report.basis.paid, report.basis.not_paid) == (1440, 126, 1314)


@pytest.mark.parametrize(
    ("paths", "state", "failed"),
    [
        ([*leads(29, 0, wait=LATE), *leads(900, 99)], "few_leads", "affected"),
        ([*leads(300, 10, wait=LATE), *leads(29, 9)], "few_leads", "compared"),
        ([*leads(300, 10, wait=LATE, still_open=160), *leads(900, 99)], "few_results", "results"),
        ([*leads(300, 33, wait=LATE), *leads(900, 99)], "no_gap", "gap"),
        ([*leads(120, 9, wait=LATE), *leads(300, 33)], "not_steady", "gap"),
        ([*leads(540, 27, wait=LATE, price=0), *leads(900, 99, price=0)], "no_value", "value"),
        (
            # Only one salesperson's leads say so.
            [
                *leads(200, 0, wait=LATE, seller=PEOPLE[0]),
                *leads(200, 60, seller=PEOPLE[0]),
                *leads(200, 24, wait=LATE, seller=PEOPLE[1]),
                *leads(400, 44, seller=PEOPLE[1]),
            ],
            "not_steady",
            "sellers",
        ),
        (
            # Only the first half of the time says so.
            [
                *leads(270, 3, wait=LATE, days=44),
                *leads(270, 60, wait=LATE, days=44, since=START + timedelta(days=46)),
                *leads(400, 88, days=44),
                *leads(400, 80, days=44, since=START + timedelta(days=46)),
            ],
            "not_steady",
            "halves",
        ),
    ],
)
def test_a_check_that_fails_leaves_no_amount(
    paths: list[LeadPath], state: str, failed: str
) -> None:
    _, report = full(paths)
    late = row(report, "late_first_call")
    assert (late.state, late.amount, late.more_sales) == (state, None, None)
    assert next(check.key for check in late.checks if check.ok is False) == failed
    after = [check.key for check in late.checks].index(failed) + 1  # type: ignore[arg-type]
    assert all(check.ok is None for check in late.checks[after:])
    head = report.headline
    assert (head.state, head.amount, head.possible_amount) == ("counting", None, None)


def test_open_leads_count_both_ways_and_the_smaller_gap_is_taken() -> None:
    # Late leads still open: left out, 27 of 440 bought; counted as not bought, 27 of 540.
    # In-time leads still open: 99 of 800, or 99 of 1000.
    _, report = full([*leads(540, 27, wait=LATE, still_open=100), *leads(1000, 99, still_open=200)])
    late = row(report, "late_first_call")
    assert late.compared is not None
    assert (late.affected.rate, late.compared.rate, late.gap) == (5.0, 9.9, 4.9)
    assert (late.affected.open, late.affected.leads, late.open) == (100, 540, 100)
    assert late.amount == round(180 * 4.9 / 100 * 18_000)


CHEAP: dict[str, object] = {"course": "Cheap", "price": 10_000}
DEAR: dict[str, object] = {"course": "Dear", "price": 200_000}


def priced(paths: list[LeadPath]) -> tuple[view.LeakageReason, float]:
    """The late calls' row, and what they cost a month with each course on its own."""
    late: dict[str, list[LeadPath]] = {}
    other: dict[str, list[LeadPath]] = {}
    for path in paths:
        is_late = path.calls[0].at - path.arrived_at > timedelta(minutes=15)
        (late if is_late else other).setdefault(str(path.course), []).append(path)
    cost = 0.0
    for course, group in late.items():
        price = next(path.amount for path in paths if path.course == course and path.amount)
        bought, others = (
            sum(path.result == "paid" for path in found) / len(found)
            for found in (group, other[course])
        )
        cost += len(group) / 3 * (others - bought) * price
    return row(full(paths)[1], "late_first_call"), cost


def test_sales_lost_in_the_cheap_course_never_count_at_the_dear_one_s_price() -> None:
    late, cost = priced(
        [
            *leads(600, 30, wait=LATE, **CHEAP),  # type: ignore[arg-type]
            *leads(900, 135, **CHEAP),  # type: ignore[arg-type]
            *leads(300, 30, wait=LATE, **DEAR),  # type: ignore[arg-type]
            *leads(450, 45, **DEAR),  # type: ignore[arg-type]
        ]
    )
    assert (late.state, late.gap, late.value) == ("shown", 6.6, 10_000)
    assert late.amount == 300 * 6.6 / 100 * 10_000
    assert cost == pytest.approx(200_000)
    assert late.amount == pytest.approx(cost, rel=0.02)


def test_a_dear_course_that_shows_its_own_gap_counts_at_its_own_price() -> None:
    late, cost = priced(
        [
            *leads(600, 30, wait=LATE, **CHEAP),  # type: ignore[arg-type]
            *leads(900, 90, **CHEAP),  # type: ignore[arg-type]
            *leads(300, 15, wait=LATE, **DEAR),  # type: ignore[arg-type]
            *leads(450, 45, **DEAR),  # type: ignore[arg-type]
        ]
    )
    assert late.amount == pytest.approx(cost, rel=0.01)
    assert late.value == 73_300  # two extra sales of the cheap course to one of the dear


def test_a_gap_the_dear_course_does_not_show_counts_as_the_cheapest() -> None:
    late, cost = priced(
        [
            *leads(300, 24, wait=LATE, course="Cheap", price=10_000),
            *leads(500, 100, course="Cheap", price=10_000),
            # Three of 300 bought, against ten of 500: as good as chance.
            *leads(300, 3, wait=LATE, course="Dear", price=90_000),
            *leads(500, 10, course="Dear", price=90_000),
        ]
    )
    assert (late.gap, late.value, late.amount) == (6.5, 10_000, 130_000)
    assert cost == pytest.approx(210_000)


def test_no_amount_where_the_late_leads_brought_in_more_money() -> None:
    # Late leads bought the cheap course less often, and the dear one more often.
    late, cost = priced(
        [
            *leads(600, 30, wait=LATE, **CHEAP),  # type: ignore[arg-type]
            *leads(900, 135, **CHEAP),  # type: ignore[arg-type]
            *leads(300, 33, wait=LATE, **DEAR),  # type: ignore[arg-type]
            *leads(450, 41, **DEAR),  # type: ignore[arg-type]
        ]
    )
    assert cost < 0
    assert late.gap is not None
    assert late.gap > 0
    assert (late.state, late.amount) == ("not_steady", None)
    assert next(check.key for check in late.checks if check.ok is False) == "gap"
    assert late.value  # one of their sales still has a price to show


def test_far_apart_prices_nobody_named_a_course_for_count_at_the_lower_end() -> None:
    """Late calls cost only the cheap sales; nothing on a lead says which kind it would be."""
    paths = [
        *leads(600, 30, wait=LATE, course=None, price=10_000),
        *leads(900, 135, course=None, price=10_000),
        *leads(300, 30, wait=LATE, course=None, price=200_000),
        *leads(450, 45, course=None, price=200_000),
    ]
    _, report = full(paths)
    late = row(report, "late_first_call")
    # The middle sale of the company, not an average that no sale brought.
    assert (late.gap, late.value, late.amount) == (6.6, 10_000, 198_000)
    basis = report.basis
    assert (basis.value, basis.value_low, basis.value_high) == (10_000, 10_000, 200_000)
    # What came in is what came in: 165 sales of the cheap kind and 75 of the dear.
    assert report.headline.now_amount == round((165 * 10_000 + 75 * 200_000) / 3 / 100) * 100
    # A discount here and there changes nothing.
    near = [
        replace(path, amount=20_000 + 500 * (number % 9)) if path.amount else path
        for number, path in enumerate([*leads(300, 9, wait=LATE), *leads(500, 60)])
    ]
    values = engine.values_of(near, RULES)
    assert values.low == pytest.approx(values.overall)


def test_leads_that_say_what_they_would_bring_count_as_that() -> None:
    paths = [*leads(400, 20, wait=LATE, price=20_000), *leads(600, 90, price=20_000)]
    ours = replace(RULES, sales=(20_000,) * 5, typical_deal=None, earns="all")
    plain = engine.values_of(paths, ours)
    told = [replace(path, worth=5_000) if path.result != "paid" else path for path in paths]
    values = engine.values_of(told, ours)
    course = paths[0].course
    assert (plain.lost(course), values.lost(course)) == (20_000, 5_000)
    # What was sold is what it brought, and one lead alone says nothing of the others.
    assert values.overall == plain.overall == 20_000
    assert values.of(course) == 20_000
    unsold = next(path for path in paths if path.result != "paid")
    alone = [replace(path, worth=5_000) if path is unsold else path for path in paths]
    assert engine.values_of(alone, ours) == plain


def test_one_sale_is_worth_here_what_it_is_on_home() -> None:
    paths = [*leads(400, 20, wait=LATE, price=20_000), *leads(600, 90, price=20_000)]
    # Home's figure is of the company's last sales, wherever they came from.
    ours = replace(RULES, sales=(30_000,) * 5, typical_deal=70_000, earns="all")
    values = engine.values_of(paths, ours)
    assert (values.overall, values.source, values.deals) == (30_000, "own", 5)
    few = engine.values_of(paths, replace(ours, sales=(30_000,) * 4))
    assert (few.overall, few.source) == (70_000, "typical")
    # Three or four sales alone are too few to price a gap with.
    none = engine.values_of(paths, replace(ours, sales=(30_000,) * 4, typical_deal=None))
    assert (none.overall, none.source) == (None, None)
    # Nobody said what the company sells: what it typed counts, and what came in is what came in.
    unsaid = replace(ours, earns=None)
    assert engine.values_of(paths, unsaid).overall == 70_000
    report = engine.report(engine.work(paths, unsaid, NOW), ALL, can_manage=True)
    assert (report.basis.value, report.basis.value_from) == (70_000, "typical")
    assert (report.basis.value_stays, report.basis.value_earned) == (True, False)
    assert report.headline.now_amount == round(110 * 20_000 / 3 / 100) * 100


def test_a_broker_loses_what_he_earns_not_the_price_of_the_flat() -> None:
    paths = [
        *leads(400, 20, wait=LATE, course=None, price=8_000_000),
        *leads(600, 90, course=None, price=8_000_000),
    ]
    broker = replace(RULES, sales=(8_000_000,) * 9, typical_deal=160_000, earns="part")
    report = engine.report(engine.work(paths, broker, NOW), ALL, can_manage=True)
    late = row(report, "late_first_call")
    assert late.value == 160_000 and late.amount is not None
    assert report.basis.value_from == "typical" and report.basis.value == 160_000
    assert report.basis.value_stays and report.basis.value_earned
    assert report.headline.now_amount == round(110 * 160_000 / 3 / 100) * 100
    assert report.headline.usual_amounts == 110


def test_courses_at_nearly_one_price_count_together_each_at_its_own() -> None:
    near = [
        *leads(400, 20, wait=LATE, course="A", price=20_000),
        *leads(600, 90, course="A", price=20_000),
        *leads(400, 40, wait=LATE, course="B", price=28_000),
        *leads(600, 60, course="B", price=28_000),
    ]
    late, cost = priced(near)
    # Only A lost sales, so one of them is worth what A costs.
    assert late.value == 20_000
    assert late.amount == pytest.approx(cost, rel=0.02)


def test_a_salesperson_who_sells_better_is_not_the_measure_for_the_others() -> None:
    star, other = PEOPLE[:2]
    # Each sells the same late or in time. The star is nearly always in time, the other late:
    # over all leads together late ones buy 8 in 100, the others 23.
    paths = [
        *leads(60, 18, wait=LATE, seller=star),
        *leads(600, 180, seller=star),
        *leads(600, 36, wait=LATE, seller=other),
        *leads(300, 18, seller=other),
    ]
    _, report = full(paths)
    late = row(report, "late_first_call")
    assert late.compared is not None
    assert late.compared.plain_rate == 22.0
    assert (late.gap, late.state, late.amount) == (0.0, "no_gap", None)


def test_a_lead_given_twice_counts_once() -> None:
    paths = [*leads(540, 27, wait=LATE), *leads(900, 99)]
    _, once = full(paths)
    _, twice = full([*paths, *paths])
    assert once == twice


def test_a_young_company_counts_its_own_days() -> None:
    since = START + timedelta(days=60)
    _, report = full(
        [
            *leads(300, 9, wait=LATE, since=since, days=30),
            *leads(400, 60, since=since, days=30),
        ]
    )
    late = row(report, "late_first_call")
    # Thirty days of leads are one month of them, not a third of three.
    assert (report.period.days, report.period.monthly, late.per_month) == (30, False, 300)


def test_a_stray_old_lead_or_a_small_trial_is_not_where_a_company_begins() -> None:
    since = START + timedelta(days=60)
    real = [
        *leads(300, 9, wait=LATE, since=since, days=30),
        *leads(400, 60, since=since, days=30),
    ]
    alone = full(real)[1]
    late = row(alone, "late_first_call")
    old = [*leads(1, 0, since=START - timedelta(days=500), days=1)]
    trial = [*leads(12, 1, since=START + timedelta(days=5), days=20)]
    for before in (old, trial, [*old, *trial]):
        _, report = full([*before, *real])
        assert (report.period.days, report.basis.leads) == (30, 700)
        assert row(report, "late_first_call").per_month == late.per_month == 300
        assert row(report, "late_first_call").amount == late.amount
    # A slow start is a start: a lead every day for two months, then ten.
    slow = [*leads(60, 6, since=START, days=60), *leads(300, 30, since=since, days=30)]
    assert full(slow)[1].basis.leads == 360


def test_a_lead_that_bought_at_once_is_in_no_group_it_never_reached() -> None:
    quick = [
        replace(
            path,
            calls=(Try(path.arrived_at + timedelta(minutes=5), PEOPLE[0], True, True),),
            promises=(
                Promise(
                    path.arrived_at + timedelta(minutes=6), path.arrived_at + timedelta(days=9)
                ),
            ),
        )
        for path in leads(80, 80)
    ]
    worked, _ = full(quick)
    for reason in ("missed_promise", "gone_quiet", "no_next_step"):
        assert engine.sides(reason, worked)[1] == ([] if reason != "no_next_step" else [])


def test_a_lead_that_came_back_later_was_lost_when_its_time_was_over() -> None:
    (lost,) = leads(1, 0, since=START, days=1)
    closed, came = lost.arrived_at + timedelta(days=5), lost.arrived_at + timedelta(days=50)
    ended = (Ended(closed, came, "not_paid", "price"),)
    back = replace(lost, result="paid", result_at=came + timedelta(days=9), amount=18_000)
    back = replace(back, ended=ended, lost_reason=None)
    stood = engine.as_of(back, lost.arrived_at + timedelta(days=45))
    assert (stood.result, stood.result_at, stood.lost_reason) == ("not_paid", closed, "price")
    assert (stood.amount, stood.ended) == (None, ())
    # Closed and back within the time: what counts is how it stood in the end.
    soon = replace(back, ended=(replace(ended[0], until=closed + timedelta(days=2)),))
    soon = replace(soon, result_at=closed + timedelta(days=9))
    assert engine.as_of(soon, lost.arrived_at + timedelta(days=45)) is soon


# ----- periods, people and lists --------------------------------------------------------


@lru_cache(maxsize=1)
def company() -> tuple[worlds.World, engine.Worked, view.LeakageReport]:
    made = worlds.world(1, 2600, HARM)
    worked = engine.work(made.paths, made.rules, NOW)
    return made, worked, engine.report(worked, ALL, can_manage=True)


def test_this_month_and_this_week_use_the_gap_of_the_finished_leads() -> None:
    made, _, quarter = company()
    shown = {reason.key: reason for reason in quarter.reasons if reason.amount}
    assert shown
    for key in ("month", "week"):
        worked = engine.work(made.paths, made.rules, NOW, key=key)  # type: ignore[arg-type]
        report = engine.report(worked, ALL, can_manage=True)
        assert (report.period.finished, report.period.monthly) == (False, False)
        # What these leads bring isn't known yet, so there is no "now" to add to.
        assert report.headline.now_amount is None
        assert report.headline.possible_amount is None
        assert report.basis == quarter.basis
        for reason in report.reasons:
            if reason.key in shown:
                assert (reason.gap, reason.value) == (
                    shown[reason.key].gap,
                    shown[reason.key].value,
                )
                assert reason.per_month == reason.counted
            assert reason.open <= reason.leads
        in_period = [
            path
            for path in made.paths
            if worked.span.start <= path.arrived_at < worked.span.end and path.valid
        ]
        assert report.headline.leads <= len(in_period)


def test_the_people_s_parts_are_the_same_on_their_own_page() -> None:
    made, _, everybody = company()
    people = {share.person_id for reason in everybody.reasons for share in reason.people}
    assert len(people) > 2
    for person in people - {None}:
        report = engine.report(
            engine.work(made.paths, made.rules, NOW, person=person), ALL, can_manage=True
        )
        line = next(line for line in everybody.people if line.person_id == person)
        assert report.headline.amount == line.amount
        for reason in report.reasons:
            share = next(
                share for share in row(everybody, reason.key).people if share.person_id == person
            )
            assert (reason.leads, reason.amount) == (share.leads, share.amount)
            assert reason.gap == row(everybody, reason.key).gap


def _holds(worked: engine.Worked, report: view.LeakageReport) -> None:
    """What must hold for every company and period."""
    counted: Counter[UUID] = Counter()
    for reason in report.reasons:
        failed = [check for check in reason.checks if check.ok is False]
        if reason.amount is None:
            assert reason.more_sales is None
            assert all(share.amount is None for share in reason.people)
        else:
            assert reason.state == "shown"
            assert not failed
            assert reason.key not in engine.COUNT_ONLY
            assert reason.gap is not None
            assert reason.value is not None
            assert reason.compared is not None
            assert reason.gap > 0
            assert reason.gap == round(reason.compared.rate - reason.affected.rate, 1)
            # The numbers on the screen multiply to the amount, and the people's add up to it.
            product = reason.per_month * reason.gap / 100 * reason.value
            assert abs(reason.amount - product) <= (0.51 if worked.person is None else 1)
            assert sum(share.amount or 0 for share in reason.people) == reason.amount
            assert min(reason.affected.leads, reason.compared.leads) >= engine.NEED_LEADS
        assert reason.counted <= reason.leads
        assert sum(share.leads for share in reason.people) in (0, reason.leads)
        # Every count opens exactly the leads it counts, those that count under it first.
        behind = engine.evidence(worked, reason.key, "affected")
        opened = [path.lead_id for path, _ in behind]
        assert len(opened) == len(set(opened))
        if not reason.key.startswith("objection_"):
            assert len(opened) == reason.leads
            if reason.key not in engine.COUNT_ONLY:
                here = [case.counts(reason.key) for _, case in behind if case is not None]
                assert here == [True] * reason.counted + [False] * (reason.leads - reason.counted)
        for case in engine.hits(reason.key, worked):
            if case.counts(reason.key) and reason.key not in engine.COUNT_ONLY:
                counted[case.path.lead_id] += 1
        with_it, without_it = engine.sides(reason.key, worked)
        assert not {case.path.lead_id for case in with_it} & {
            case.path.lead_id for case in without_it
        }
    assert all(times == 1 for times in counted.values())  # one lead, one amount
    amounts = [reason.amount for reason in report.reasons if reason.amount is not None]
    head = report.headline
    assert head.amount == (sum(amounts) if amounts else None)
    assert sum(part.leads for part in report.categories) == head.leads
    if amounts:
        assert sum(part.amount or 0 for part in report.categories) == head.amount
        if head.now_amount is not None:
            assert head.possible_amount == head.now_amount + sum(amounts)
    assert head.need_now == sum(line.leads for line in report.act_now)
    for line in report.act_now:
        assert len(engine.evidence(worked, line.key, "now")) == line.leads
    waits = [path.lead_id for paths in worked.waiting.values() for path in paths]
    assert len(waits) == len(set(waits))
    for objection in report.objections:
        said = engine.evidence(worked, f"objection_{objection.key}", "affected")
        assert len(said) == objection.buyers
        ends = objection.paid + objection.declined + objection.no_response + objection.open
        assert ends == objection.buyers
        assert objection.handled <= objection.buyers
    sold = [path for path, _ in engine.evidence(worked, engine.WON_BACK, "now")]
    if report.won_back is not None:
        assert len(sold) == report.won_back.leads
        assert sum(path.amount or 0 for path in sold) == report.won_back.amount
        assert sum(part.leads for part in report.won_back.parts) == report.won_back.leads
        assert all(
            report.won_back.start <= path.result_at.astimezone(engine.IST).date()
            and path.result_at.astimezone(engine.IST).date() <= report.won_back.end
            for path in sold
            if path.result_at is not None
        )
    else:
        assert not sold
    if report.recovery is not None:
        assert len(engine.evidence(worked, "recovery", "now")) == report.recovery.leads
        if report.recovery.amount is not None:
            assert report.recovery.gap is not None
            assert report.recovery.value is not None
            assert report.recovery.amount == round(
                report.recovery.leads * report.recovery.gap / 100 * report.recovery.value
            )


@pytest.mark.parametrize("seed", range(400, 416))
def test_what_must_hold_for_every_company(seed: int) -> None:
    rng = random.Random(seed)  # noqa: S311  (made-up data)
    made = worlds.world(seed, rng.randrange(5, 1400), HARM if seed % 2 else None)
    for how in ({}, {"key": "month"}, {"person": made.paths[0].first_owner}):
        worked = engine.work(made.paths, made.rules, NOW, **how)  # type: ignore[arg-type]
        _holds(worked, engine.report(worked, ALL, can_manage=True))


def test_no_leads_at_all() -> None:
    worked, report = full([])
    _holds(worked, report)
    assert report.headline.state == "empty"
    assert (report.recovery, report.won_back) == (None, None)


# ----- the truth, where it is known -----------------------------------------------------


def test_where_nothing_costs_a_sale_there_is_no_amount() -> None:
    """Twenty-four companies whose problems change nothing: over several hundred of them about
    one in a hundred shows an amount by chance, so here at most one may."""
    shown = 0
    for seed in range(24):
        made = worlds.world(seed, 1500)
        report = engine.report(engine.work(made.paths, made.rules, NOW), ALL, can_manage=False)
        shown += report.headline.amount is not None
    assert shown <= 1


def test_an_amount_goes_away_with_the_harm_and_never_says_more_than_was_lost() -> None:
    """The same companies with and without the harm late calls do."""
    with_harm = without = 0
    worked_out = lost = 0.0
    for seed in range(12):
        for harm in ({"late_first_call": 0.7}, {}):
            made = worlds.world(seed, 2200, harm)
            worked = engine.work(made.paths, made.rules, NOW)
            late = worked.estimates["late_first_call"]
            if not harm:
                without += late.state == "shown"
                continue
            with_harm += late.state == "shown"
            assert late.gap is not None
            worked_out += late.affected.leads * late.gap.points / 100
            lost += sum(case.path.lead_id in made.stopped for case in worked.cohort)
    assert with_harm >= 8
    assert without <= 1
    # Close to what late calls really cost, and not above it by more than chance.
    assert 0.75 * lost < worked_out < 1.1 * lost


# ----- what only the whole company shows ------------------------------------------------


def test_one_buyer_is_not_a_business_problem() -> None:
    def told(many: int) -> set[str]:
        paths = [
            replace(
                path,
                heard=(
                    Heard(
                        path.arrived_at + timedelta(minutes=5),
                        PEOPLE[0],
                        concerns=(Concern("price", False),) if number < many else (),
                        next_step=True,
                    ),
                ),
            )
            for number, path in enumerate(leads(40, 4))
        ]
        return {reason.key for reason in full(paths)[1].reasons}

    assert "pricing" not in told(engine.NEED_REPEATS - 1)
    assert "pricing" in told(engine.NEED_REPEATS)


def test_a_price_a_buyer_paid_in_the_end_did_not_stop_them() -> None:
    price = Heard(NOW, PEOPLE[0], None, {}, (Concern("price", False),), True)
    paths = [
        replace(path, heard=(replace(price, at=path.arrived_at + timedelta(minutes=5)),))
        for path in leads(60, 20)
    ]
    worked, report = full(paths)
    assert row(report, "pricing").leads == 40
    found = engine.evidence(worked, "pricing", "affected")
    assert {path.result for path, _ in found} == {"not_paid"}
    # What buyers say counts everybody who said it.
    assert next(said.buyers for said in report.objections if said.key == "price") == 60


def test_where_no_reason_has_an_amount_the_most_leads_come_first() -> None:
    _, report = full([*leads(90, 5, wait=LATE), *leads(40, 2, calls=()), *leads(25, 1)])
    counts = [reason.leads for reason in report.reasons]
    assert all(reason.amount is None for reason in report.reasons)
    assert len(counts) > 1
    assert counts == sorted(counts, reverse=True)


def test_won_back_are_the_missed_ones_that_bought_after_another_call() -> None:
    came = START + timedelta(days=80)
    due = came.replace(hour=15) + timedelta(days=1)

    def path(number: int, back: tuple[Try, ...], heard: tuple[Heard, ...] = ()) -> LeadPath:
        return next(
            leads(
                1,
                1,
                since=came,
                price=20_000 + number,
                calls=(Try(came.replace(hour=11, minute=5), PEOPLE[0], True, True), *back),
                promises=(Promise(came.replace(hour=11, minute=6), due, PEOPLE[0]),),
                heard=heard,
                result_at=came + timedelta(days=30),
                lead_id=UUID(int=number),
            )
        )

    kept = path(1, (Try(due, PEOPLE[0], True, True),))
    missed = path(2, (Try(due + timedelta(days=5), PEOPLE[0], True, True),))
    alone = path(3, ())
    # A buyer who asked something, was answered and called as agreed was never lost.
    asked = Heard(kept.calls[0].at, PEOPLE[0], None, {}, (Concern("price", True),), True)
    answered = path(4, (Try(due, PEOPLE[0], True, True), *_weekly(due)), (asked,))
    later = replace(missed, lead_id=UUID(int=5), result_at=came + timedelta(days=33), amount=None)
    worked, report = full(
        [replace(kept, calls=(*kept.calls, *_weekly(due))), missed, alone, answered, later]
    )
    won = report.won_back
    assert won is not None
    assert (won.leads, won.amount, won.no_amount) == (2, 20_002, 1)
    assert [(part.key, part.leads, part.amount) for part in won.parts] == [
        ("follow_ups", 2, 20_002)
    ]
    # Sales of the last three months; behind the number are exactly these, the latest first.
    assert (won.start, won.end) == (
        (NOW - timedelta(days=90)).astimezone(engine.IST).date(),
        NOW.astimezone(engine.IST).date(),
    )
    behind = engine.evidence(worked, "won_back", "now")
    assert [path.lead_id for path, _ in behind] == [UUID(int=5), UUID(int=2)]


def _weekly(since: datetime) -> tuple[Try, ...]:
    return tuple(
        Try(since + timedelta(days=5 * number), PEOPLE[0], True, True) for number in range(1, 6)
    )


def test_a_recovery_never_counts_leads_that_never_answered() -> None:
    now_open = [
        replace(path, calls=(replace(path.calls[0], answered=number % 2 == 0),))
        for number, path in enumerate(leads(40, 0, still_open=40))
    ]
    worked, report = full(now_open)
    assert report.recovery is not None
    assert (report.recovery.leads, report.recovery.state) == (20, "few_leads")
    assert next(line for line in report.act_now if line.key == "gone_quiet").leads == 40
    assert len(engine.evidence(worked, "recovery", "now")) == 20


def test_sales_without_a_typed_amount_count_at_the_usual_one_and_are_said() -> None:
    paths = [
        replace(path, amount=None) if path.result == "paid" and number % 3 == 0 else path
        for number, path in enumerate([*leads(540, 27, wait=LATE), *leads(900, 99)])
    ]
    _, report = full(paths)
    missing = sum(path.result == "paid" and path.amount is None for path in paths)
    assert missing > 0
    assert report.headline.usual_amounts == missing
    assert report.headline.now_amount == 756_000


def test_the_parts_of_a_whole_add_up_to_it() -> None:
    rng = random.Random(3)  # noqa: S311  (made-up data)
    for _ in range(200):
        counts = {UUID(int=n + 1): rng.randrange(1, 90) for n in range(rng.randrange(1, 12))}
        whole = rng.randrange(1, 500_000)
        parts = engine._parts(whole, counts)
        assert sum(parts.values()) == whole
        total = sum(counts.values())
        assert all(abs(part - whole * counts[person] / total) < 1 for person, part in parts.items())
    assert maths.Z < 2


# ----- a lead or a rule nobody thought of -----------------------------------------------


def _never(monkeypatch: pytest.MonkeyPatch, name: str, lead_id: UUID) -> None:
    """One lead this step of the engine stumbles over."""
    usual = getattr(engine, name)

    def step(path: LeadPath, *rest: object) -> object:
        if path.lead_id == lead_id:
            raise ValueError("Fictional Buyer said it is too dear")
        return usual(path, *rest)

    monkeypatch.setattr(engine, name, step)


def _logged(caplog: pytest.LogCaptureFixture) -> set[UUID | None]:
    """Which leads the log names: each by its id, and with none of the error's own words."""
    for line in caplog.records:
        assert str(getattr(line, "lead", None)) in line.getMessage()
        assert line.exc_info is None
    assert "Fictional" not in caplog.text and "dear" not in caplog.text
    return {getattr(line, "lead", None) for line in caplog.records}


@pytest.mark.parametrize("result", ["paid", "not_paid", "open"])
def test_a_lead_that_cannot_be_judged_stays_in_every_total(
    result: str, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    late = list(leads(540, 27, wait=LATE, still_open=40))
    paths = [*late, *leads(900, 99)]
    _, whole = full(paths)
    one = next(path for path in late if path.result == result)
    _never(monkeypatch, "judge", one.lead_id)
    with caplog.at_level(logging.ERROR):
        worked, report = full(paths)
    assert _logged(caplog) == {one.lead_id}
    # Its enquiry, its result and its sale count as before...
    assert report.basis == whole.basis
    assert report.sources == whole.sources
    assert report.headline.now_amount == whole.headline.now_amount
    assert report.act_now == whole.act_now
    # ...and it is said to have been called neither late nor in time.
    before, after = row(whole, "late_first_call"), row(report, "late_first_call")
    assert (before.leads, after.leads) == (540, 539)
    assert before.affected is not None and after.affected is not None
    # The gap is measured without the leads still open.
    assert before.affected.leads - after.affected.leads == (result != "open")
    assert before.affected.paid - after.affected.paid == (result == "paid")
    assert after.compared == before.compared
    assert len(engine.evidence(worked, "late_first_call", "affected")) == 539
    _holds(worked, report)


def test_a_lead_that_cannot_be_judged_waits_for_nothing(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    waits = list(leads(30, 0, still_open=30, days=20, since=NOW - timedelta(days=30)))
    _, whole = full(waits)
    assert sum(now.leads for now in whole.act_now) == 30
    _never(monkeypatch, "waits_for", waits[3].lead_id)
    with caplog.at_level(logging.ERROR):
        _, report = full(waits)
    assert _logged(caplog) == {waits[3].lead_id}
    assert sum(now.leads for now in report.act_now) == 29


def test_breaks_as_long_as_the_day_leave_the_report_as_it_is_without_them() -> None:
    paths = [
        *leads(540, 27, wait=LATE),
        *leads(900, 99),
        *leads(30, 0, still_open=30, days=20, since=NOW - timedelta(days=30)),
    ]
    hours = replace(RULES.hours, breaks=((RULES.hours.start, RULES.hours.end),))
    worked = engine.work(paths, replace(RULES, hours=hours), NOW)
    assert engine.report(worked, ALL, can_manage=True) == full(paths)[1]


def test_a_call_agreed_for_the_last_day_there_is_leaves_the_report_as_with_any_later_day(
    caplog: pytest.LogCaptureFixture,
) -> None:
    def agreed(due: datetime) -> view.LeakageReport:
        paths = [
            replace(path, promises=(Promise(path.arrived_at, due, PEOPLE[0]),))
            for path in (
                *leads(540, 27, wait=LATE),
                *leads(900, 99),
                *leads(30, 0, still_open=30, days=20, since=NOW - timedelta(days=30)),
            )
        ]
        return full(paths)[1]

    with caplog.at_level(logging.ERROR):
        last = agreed(datetime(9999, 12, 31, 23, 45, tzinfo=engine.IST))
    assert not caplog.records
    assert last == agreed(NOW + timedelta(days=60))
