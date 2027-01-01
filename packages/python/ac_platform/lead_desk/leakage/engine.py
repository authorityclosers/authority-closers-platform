"""The revenue leakage report: what a company's own leads say each problem costs.

One lead counts in money once, under the first thing that went wrong (``judge``). For each
problem the report compares the leads that had it with the company's own leads that didn't,
in the same mix of course, source and salesperson, after the same number of days to buy. The
amount is

    leads a month x how many more in 100 bought x one sale

and it is shown only when all of this holds: thirty leads with a result on each side, results
for at least half of them, a gap whose 95% limits stay above zero both without the open leads
and with them counted as not bought, still clear when every problem is looked at together
(``maths.stand_out``), a gap that stands without any one salesperson and in both halves of the
time, and a known value of a sale. Courses at different prices count on their own (``_worth``).
Otherwise the report gives the leads and the reason there is no amount yet. Nothing here is an
industry figure or a guess."""

from __future__ import annotations

import gc
import logging
from collections import Counter, defaultdict
from collections.abc import Hashable, Iterable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from datetime import date, datetime, time, timedelta
from statistics import median
from typing import Final, Literal, NamedTuple
from uuid import UUID

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk.leakage import clock, maths
from ac_platform.lead_desk.leakage import contracts as view
from ac_platform.lead_desk.leakage.facts import Finding, LeadPath, Result, Rules
from ac_platform.lead_desk.leakage.judge import (
    BUSINESS,
    BUSINESS_OF,
    CONCERNS,
    EARLY,
    NO_AMOUNT_SKILLS,
    PLANNED_WITHIN,
    PRICED,
    REASONS,
    REVIEW,
    ROUTINE,
    SKILLS,
    STRONG,
    WEAK,
    Judged,
    category_of,
    fault,
    first_call_with,
    judge,
    rank,
)
from ac_platform.lead_desk.one_sale import MIN_SALES, exact, one_sale, round_money

log = logging.getLogger(__name__)

IST: Final = work_hours.IST
MONTH: Final = 30
# How far back finished leads are measured: three months, longer only when they are too few.
MEASURED_DAYS: Final[tuple[int, ...]] = (90, 180, 365)
# A company's first lead this long after the start of that time: its months count from there.
YOUNG: Final = timedelta(days=7)
# A few leads tried out before that, or one with an old date, are no start: a tenth of the
# leads at most, at a tenth of the pace that came after them.
TRICKLE: Final = 0.1
NEED_LEADS: Final = 30
NEED_RESULTS: Final = 2 * NEED_LEADS
# At least this share of each side must have a result.
NEED_SHARE: Final = 0.5
# A sale's value comes from the company's own sales once there are this many.
NEED_DEALS: Final = MIN_SALES
# Courses up to this many times the cheapest of them count as one price.
SAME_PRICE: Final = 1.5
# A salesperson with fewer of the leads than this cannot carry the gap alone.
SELLER_SHARE: Final = 0.1
HALF_LEADS: Final = 10
# One buyer who finds it too expensive is one buyer; the business is the cause only when it
# comes back.
NEED_REPEATS: Final = 3
# A month's leads below this keep one decimal.
SMALL: Final = 10
TOP_PERSON_REASONS: Final = 5
# "Nobody had it" is won back only when the lead really waited: a work day.
WORK_DAY: Final = 480

COUNT_ONLY: Final[frozenset[str]] = frozenset(
    {REVIEW, ROUTINE, *NO_AMOUNT_SKILLS, *(key for key in BUSINESS if key not in PRICED)}
)
# What kept a buyer from buying though the salesperson did their part.
STOPPED: Final[frozenset[str]] = frozenset(BUSINESS_OF.values()) - PRICED
# Each priced reason's place on a lead's way.
PLACE: Final[dict[str, int]] = {
    reason: place
    for reason in REASONS
    if reason not in COUNT_ONLY and (place := rank(reason)) is not None
}
# What a lead stands under when nothing on its way can carry an amount.
COUNTED: Final[tuple[str, ...]] = (
    "missed_promise",
    REVIEW,
    *BUSINESS,
    "no_next_step",
    "gone_quiet",
    ROUTINE,
    *sorted(NO_AMOUNT_SKILLS),
)
FIGURES: Final[dict[str, view.FigureKind]] = {
    "unassigned": "minutes",
    "never_called": "minutes",
    "late_first_call": "minutes",
    "missed_promise": "minutes",
    "gone_quiet": "days",
    "routine_incomplete": "calls",
}
# (up to, name) for how late a first call was and how long a lead was quiet.
CALL_BANDS: Final[tuple[tuple[float, str], ...]] = (
    (60, "hour"),
    (240, "half_day"),
    (WORK_DAY + 90, "day"),
    (float("inf"), "later"),
)
# The list of the sales that came after all.
WON_BACK: Final = "won_back"
NOW_KEYS: Final[tuple[view.NowKey, ...]] = (
    "unassigned",
    "never_called",
    "missed_promise",
    "no_next_step",
    "gone_quiet",
)


@dataclass(frozen=True, slots=True)
class Span:
    """The time the report is about, by when leads asked: [start, end)."""

    key: view.PeriodKey
    start: datetime
    end: datetime

    @property
    def days(self) -> int:
        return max(1, round((self.end - self.start) / timedelta(days=1)))

    @property
    def monthly(self) -> bool:
        return self.days > 31

    @property
    def months(self) -> float:
        return self.days / MONTH if self.monthly else 1.0


@dataclass(frozen=True, slots=True)
class Case:
    """A judged lead. ``path`` is the whole lead; ``judged`` is the lead as it stood once
    its time to buy was over, or now when it isn't yet."""

    path: LeadPath
    judged: Judged
    finished: bool
    cause: str | None

    @property
    def person(self) -> UUID | None:
        """Who had the lead when its first thing went wrong."""
        if self.cause is None:
            return self.path.owner
        return self.judged.found[self.cause].person

    def counts(self, reason: str) -> bool:
        """Whether this lead stands under this reason: in money, where the reason can carry
        an amount, it does so only when it went wrong at the lead's first chance."""
        return self.cause == reason and (reason in COUNT_ONLY or self.judged.primary == reason)


@dataclass(slots=True)
class Worked:
    """Everything a report and its lists of leads need, worked out once."""

    rules: Rules
    now: datetime
    span: Span
    measured: Span
    cases: list[Case]
    cohort: list[Case]
    not_leads: list[LeadPath]
    waiting: dict[view.NowKey, list[LeadPath]]
    values: Values
    person: UUID | None = None
    estimates: dict[str, Estimate] = field(default_factory=dict)
    # The period's leads by every reason judged on them.
    of: dict[str, list[Case]] = field(default_factory=dict)
    # The finished leads by how far it went (``_banded``).
    bands: dict[str, dict[str, maths.Tally]] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class Values:
    """What one sale is worth: by course where the company sold enough of it."""

    overall: float | None
    by_course: Mapping[str | None, float]
    deals: int
    source: Literal["own", "typical"] | None
    # The same for a sale that was lost (``_careful``).
    low: float | None
    low_by_course: Mapping[str | None, float]
    # The company's sales lie far apart: the lowest and the highest of them.
    ends: tuple[int, int] | None = None

    def of(self, course: str | None) -> float | None:
        return self.by_course.get(course, self.overall)

    def lost(self, course: str | None) -> float | None:
        return self.low_by_course.get(course, self.low)


def values_of(paths: Iterable[LeadPath], rules: Rules) -> Values:
    """What one sale is worth: the figure Home counts with too (``one_sale``), and by course
    where these leads show it. Three or four sales are no value here. Where at least half the
    leads for a course say themselves what they would bring (``worth``: an amount somebody put
    on them, or so many pieces at the company's price), a lost sale of it counts as those."""
    amounts: dict[str | None, list[int]] = defaultdict(list)
    unsold: Counter[str | None] = Counter()
    told: dict[str | None, list[int]] = defaultdict(list)
    for path in paths:
        if path.result == "paid":
            if path.amount:
                amounts[path.course].append(path.amount)
        elif path.valid:
            unsold[path.course] += 1
            if path.worth:
                told[path.course].append(path.worth)
    said = {
        course: _careful(found)
        for course, found in told.items()
        if len(found) >= NEED_DEALS and 2 * len(found) >= unsold[course]
    }
    read = [amount for found in amounts.values() for amount in found]
    every = read if rules.sales is None else rules.sales
    worth = one_sale(every, rules.typical_deal, earns=rules.earns)
    if worth.source == "own":
        own = {course: found for course, found in amounts.items() if len(found) >= NEED_DEALS}
        return Values(
            exact(every),
            {course: exact(found) for course, found in own.items()},
            len(every),
            "own",
            _careful(every),
            {course: _careful(found) for course, found in own.items()} | said,
            None if worth.low is None or worth.high is None else (worth.low, worth.high),
        )
    usual = float(worth.amount) if worth.amount and worth.source == "typed" else None
    return Values(usual, {}, len(every), "typical" if usual else None, usual, said)


def _careful(amounts: Sequence[int]) -> float:
    """What a lost sale counts as beside these: what they say one is worth. Where they are far
    apart, as when nobody typed the course, which kind was lost isn't known, and it never
    counts for more than one price above what the cheaper quarter of them brought."""
    cheaper = sorted(amounts)[len(amounts) // 4]
    return min(exact(amounts), SAME_PRICE * cheaper)


def day_start(day: date) -> datetime:
    return datetime.combine(day, time(0), tzinfo=IST)


def as_of(path: LeadPath, at: datetime) -> LeadPath:
    """The lead as it stood at ``at``: nothing later is known, a later result is none, and
    one that was taken back only later still stands."""
    closed = path.result != "open" and path.result_at is not None and path.result_at <= at
    later = (
        (not closed and path.result != "open")
        or any(rest.until > at for rest in path.ended)
        or any(moment > at for moment, _ in path.owners)
        or any(call.at > at for call in path.calls)
        or any(promise.made_at > at for promise in path.promises)
        or any(made > at for made, _ in path.steps)
        or any(heard.at > at for heard in path.heard)
        or any(moment > at for moment in path.contacts)
        or any(moment > at for moment in path.from_buyer)
        or (path.warm_at is not None and path.warm_at > at)
    )
    if not later:
        return path
    stood = next((rest for rest in path.ended if rest.at <= at < rest.until), None)
    result: Result = "open"
    result_at: datetime | None = None
    reason: str | None = None
    if stood is not None:
        result, result_at, reason = stood.result, stood.at, stood.reason
    elif closed:
        result, result_at, reason = path.result, path.result_at, path.lost_reason
    return replace(
        path,
        result=result,
        result_at=result_at,
        lost_reason=reason,
        amount=path.amount if closed else None,
        ended=tuple(rest for rest in path.ended if rest.until <= at),
        owners=tuple(item for item in path.owners if item[0] <= at),
        calls=tuple(call for call in path.calls if call.at <= at),
        contacts=tuple(moment for moment in path.contacts if moment <= at),
        from_buyer=tuple(moment for moment in path.from_buyer if moment <= at),
        promises=tuple(promise for promise in path.promises if promise.made_at <= at),
        steps=tuple(step for step in path.steps if step[0] <= at),
        warm_at=path.warm_at if path.warm_at is not None and path.warm_at <= at else None,
        heard=tuple(heard for heard in path.heard if heard.at <= at),
    )


def cause_of(judged: Judged) -> str | None:
    """The one reason a lead stands under: the one its money counts in, else the first that
    is only counted. The three categories never share a lead."""
    if judged.primary is not None:
        return judged.primary
    return next((key for key in COUNTED if judged.hit(key)), None)


@contextmanager
def _in_one_go() -> Iterator[None]:
    """Python's search for reference cycles walks through all the leads again and again while
    thousands of small results are made, none of them in a cycle: it waits until the end."""
    searching = gc.isenabled()
    gc.disable()
    try:
        yield
    finally:
        if searching:
            gc.enable()


@_in_one_go()
def work(
    paths: Sequence[LeadPath],
    rules: Rules,
    now: datetime,
    *,
    key: view.PeriodKey = "quarter",
    start: date | None = None,
    end: date | None = None,
    person: UUID | None = None,
) -> Worked:
    """Judge every lead once and measure each problem on the finished ones."""
    window = timedelta(days=rules.window_days)
    paths = list({path.lead_id: path for path in paths}.values())  # each lead once
    real = [path for path in paths if path.valid]
    judged: list[tuple[LeadPath, Judged, bool]] = []
    due = now - window
    for path in real:
        finished = path.arrived_at <= due
        at = path.arrived_at + window if finished else now
        judged.append((path, _judged(path, rules, at, finished=finished), finished))
    _whole_company(judged)
    cases = [Case(path, found, finished, cause_of(found)) for path, found, finished in judged]
    measured, cohort = _measured(cases, now, window)
    span = measured if key == "quarter" else _span(key, now, start, end)
    worked = Worked(
        rules,
        now,
        span,
        measured,
        cases,
        cohort,
        [path for path in paths if not path.valid],
        waiting(real, rules, now),
        values_of(real, rules),
        person,
    )
    for case in cases:
        if in_span(case, span):
            for reason in case.judged.found:
                worked.of.setdefault(reason, []).append(case)
    tried = {
        reason: _compare(reason, affected, compared, worked)
        for reason, (affected, compared) in _grouped(worked).items()
    }
    worked.bands = _banded(cohort)
    clear = maths.stand_out(
        {reason: found.clearness for reason, found in tried.items() if found.enough}
    )
    for reason, found in tried.items():
        worked.estimates[reason] = _estimate(found, reason in clear, worked)
    return worked


def _judged(path: LeadPath, rules: Rules, at: datetime, *, finished: bool) -> Judged:
    """One lead judged at ``at``; once its time to buy is over, as it stood then. A lead that
    cannot be judged takes nothing down with it. It stays a lead, with its result and its sale,
    so every total is still the company's own; only a comparison has it on neither side."""
    stood = path
    try:
        if finished:
            stood = as_of(path, at)
        return judge(stood, rules, at)
    except Exception as error:  # noqa: BLE001 - whatever is wrong with it, it is one lead
        log.error(
            "leakage: lead %s could not be judged: %s",
            path.lead_id,
            fault(error),
            extra={"lead": path.lead_id},
        )
        return Judged(stood, {}, {}, None)


def _measured(cases: Sequence[Case], now: datetime, window: timedelta) -> tuple[Span, list[Case]]:
    """The finished leads the gaps are measured on: whole days, in the company's time, from
    its first lead on when it is younger than that."""
    last = day_start((now - window).astimezone(IST).date())
    over = [case for case in cases if case.finished and case.path.arrived_at < last]
    if not over:
        return Span("quarter", last - timedelta(days=MEASURED_DAYS[0]), last), []
    first = day_start(_begins([case.path.arrived_at for case in over], last).astimezone(IST).date())
    span, cohort = Span("quarter", first, last), over
    for days in MEASURED_DAYS:
        start = last - timedelta(days=days)
        young = first - start > YOUNG
        span = Span("quarter", first if young else start, last)
        cohort = [case for case in over if case.path.arrived_at >= span.start]
        results = sum(case.judged.path.result != "open" for case in cohort)
        if young or results >= NEED_RESULTS:
            break
    return span, cohort


def _begins(arrivals: Sequence[datetime], last: datetime) -> datetime:
    """When the company's leads really began to come. One lead with last year's date, or the
    few of a trial, would spread a month's leads over months that had none."""
    came = sorted(arrivals)
    most = int(TRICKLE * len(came))
    begin = 0
    moved = True
    while moved:
        moved = False
        for place in range(begin + 1, most + 1):
            before, after = came[place] - came[begin], last - came[place]
            if before <= YOUNG:
                continue
            # Leads a day before this one, against those from it on.
            if (place - begin) * after <= TRICKLE * (len(came) - place) * before:
                begin, moved = place, True
                break
    return came[begin]


def _span(key: view.PeriodKey, now: datetime, start: date | None, end: date | None) -> Span:
    today = now.astimezone(IST).date()
    if key == "month":
        first, last = today.replace(day=1), today
    elif key == "week":
        first, last = today - timedelta(days=today.weekday()), today
    else:
        first, last = start or today, min(end or today, today)
    return Span(key, day_start(first), day_start(max(first, last) + timedelta(days=1)))


# ----- one problem's gap ----------------------------------------------------------------


class Mix(NamedTuple):
    """What two leads must share to be compared."""

    course: str | None
    source: str
    seller: UUID | None


Cell = tuple[Mix, int]


def cell_of(case: Case, middle: datetime | None = None) -> Cell:
    path = case.path
    late_half = middle is not None and path.arrived_at >= middle
    return Mix(path.course, path.source, path.first_owner), int(late_half)


@dataclass(slots=True)
class Side:
    """One group's leads, counted by mix and half of the time."""

    cells: dict[Cell, list[int]] = field(default_factory=dict)
    paid: int = 0
    not_paid: int = 0
    open: int = 0

    def add(self, cell: Cell, result: str) -> None:
        counts = self.cells.get(cell)
        if counts is None:
            counts = self.cells[cell] = [0, 0, 0]
        if result == "paid":
            counts[0] += 1
            self.paid += 1
        elif result == "not_paid":
            counts[1] += 1
            self.not_paid += 1
        else:
            counts[2] += 1
            self.open += 1

    @property
    def settled(self) -> int:
        return self.paid + self.not_paid

    @property
    def leads(self) -> int:
        return self.settled + self.open


@dataclass(frozen=True, slots=True)
class Gap:
    """Two paid rates and what lies between them."""

    affected: float
    compared: float
    # The widest limits that still stay above zero (``maths.clearness``).
    clearness: float
    # What one of these extra sales is worth (``_worth``). None: no sale has a value; 0: with
    # each course at its own price nothing more would have come in.
    value: float | None
    # Open leads were counted as not bought.
    with_open: bool
    # The affected leads, and how much more a compared lead brought in than one of them.
    leads: int = 0
    more: float = 0.0

    @property
    def rate(self) -> float:
        return self.compared - self.affected

    @property
    def points(self) -> float:
        """More bought in 100, as the two rates stand on the screen."""
        return round(_percent(self.compared) - _percent(self.affected), 1)


@dataclass(frozen=True, slots=True)
class Compared:
    """One problem's two groups and their gap, worked out without the open leads and with
    them counted as not bought: the smaller one counts."""

    affected: Side
    compared: Side
    gap: Gap | None = None
    clearness: float = 0.0
    # The least share of a group with a result.
    results: float = 0.0
    count_only: bool = False

    @property
    def enough(self) -> bool:
        return (
            not self.count_only
            and min(self.affected.settled, self.compared.settled) >= NEED_LEADS
            and self.results >= NEED_SHARE
        )


@dataclass(frozen=True, slots=True)
class Estimate:
    state: view.MoneyState
    affected: Side
    compared: Side
    gap: Gap | None = None
    checks: tuple[view.LeakageCheck, ...] = ()


def _gap(
    affected: Side,
    compared: Side,
    values: Values,
    *,
    with_open: bool,
    without: UUID | None = None,
    half: int | None = None,
    among: frozenset[str | None] | None = None,
) -> Gap | None:
    """The gap over these leads, or without one salesperson's, in one half of the time, or
    among the leads for some courses."""

    def wanted(cell: Cell) -> bool:
        return (
            (without is None or cell[0].seller != without)
            and (half is None or cell[1] == half)
            and (among is None or cell[0].course in among)
        )

    own = maths.Tally()
    brought = 0.0
    mixes: Counter[Mix] = Counter()
    for cell, (paid, not_paid, still_open) in affected.cells.items():
        leads = paid + not_paid + (still_open if with_open else 0)
        if wanted(cell) and leads:
            own.leads += leads
            own.paid += paid
            brought += paid * (values.lost(cell[0].course) or 0.0)
            mixes[cell[0]] += leads
    others: dict[Hashable, maths.Tally] = {}
    worth: dict[Hashable, float] = defaultdict(float)
    for cell, (paid, not_paid, still_open) in compared.cells.items():
        leads = paid + not_paid + (still_open if with_open else 0)
        if wanted(cell) and leads:
            sale = values.lost(cell[0].course) or 0.0
            for group in maths.mixes(*cell[0]):
                tally = others.setdefault(group, maths.Tally())
                tally.leads += leads
                tally.paid += paid
                worth[group] += paid * sale
    if not own.leads or not others:
        return None
    found = maths.matched(((maths.mixes(*mix), leads) for mix, leads in mixes.items()), others)
    if found is None:
        return None
    more = 0.0
    if values.overall is not None:
        # What a lead brought in on either side, each group weighted as its rate is.
        more = (
            sum(
                leads / own.leads * worth[group] / others[group].leads
                for group, leads in found.weights.items()
            )
            - brought / own.leads
        )
    clear = maths.clearness(own.rate, own.leads, found.rate, found.leads)
    return Gap(own.rate, found.rate, clear, None, with_open, own.leads, more)


def _both_ways(
    affected: Side, compared: Side, values: Values, among: frozenset[str | None] | None = None
) -> tuple[Gap, float] | None:
    """The gap without the open leads or with them counted as not bought, whichever is
    smaller, and how clear the less clear of the two is."""
    gaps = [
        gap
        for with_open in (False, True)
        if (gap := _gap(affected, compared, values, with_open=with_open, among=among)) is not None
    ]
    if len(gaps) < 2:
        return None
    return min(gaps, key=lambda gap: gap.points), min(gap.clearness for gap in gaps)


def _priced(gap: Gap, affected: Side, compared: Side, values: Values) -> Gap:
    return replace(gap, value=_worth(gap, affected, compared, values))


def _worth(gap: Gap, affected: Side, compared: Side, values: Values) -> float | None:
    """What one more sale is worth, on the careful side. Late calls that cost sales of the
    cheap course only must never count at the price of the dear one, so courses at different
    prices are looked at on their own: a price whose own leads show the gap counts its extra
    sales at that price, and all the others count as the cheapest course. It is never more
    than what every price's leads say together: where those with the problem bought more of
    a dear course, that is taken off."""
    if values.low is None or gap.rate <= 0:
        return None
    usual = values.low
    price = {cell[0].course: values.lost(cell[0].course) or usual for cell in affected.cells}
    groups: list[list[str | None]] = []
    for course in sorted(price, key=lambda course: (price[course], course or "")):
        if groups and price[course] <= SAME_PRICE * price[groups[-1][0]]:
            groups[-1].append(course)
        else:
            groups.append([course])

    def brings(part: Gap, group: Sequence[str | None]) -> float:
        # What a compared lead brought in more: at least the cheapest of these courses for
        # each extra sale, at most the dearest.
        ends = (part.rate * price[group[0]], part.rate * price[group[-1]])
        return min(max(part.more, min(ends)), max(ends))

    if len(groups) == 1:
        return brings(gap, groups[0]) / gap.rate
    known = shown = money = 0.0
    for group in groups:
        courses = frozenset(group)
        found = _both_ways(affected, compared, values, courses)
        part = _gap(affected, compared, values, with_open=gap.with_open, among=courses)
        if found is None or part is None:
            continue
        share = part.leads / gap.leads
        known += share * brings(part, group)
        if found[1] > maths.Z and _enough(affected, courses) and _enough(compared, courses):
            shown += share * part.rate
            money += share * brings(part, group)
    money += max(0.0, gap.rate - shown) * price[groups[0][0]]
    return max(0.0, min(money, known)) / gap.rate


def _enough(side: Side, courses: frozenset[str | None]) -> bool:
    """Whether one side's leads for these courses can be measured on their own."""
    settled = leads = 0
    for (mix, _), (paid, not_paid, still_open) in side.cells.items():
        if mix.course in courses:
            settled += paid + not_paid
            leads += paid + not_paid + still_open
    return settled >= NEED_LEADS and settled >= NEED_SHARE * leads


def _stands(judged: Judged) -> Iterator[tuple[str, bool]]:
    """Each reason this lead is counted for: True, it had the problem as its first one; False,
    it got this far without it and did well here."""
    for reason in COUNT_ONLY:
        if judged.hit(reason):
            yield reason, True
    primary = judged.primary
    reached = PLACE[primary] if primary is not None else None
    for reason, finding in judged.first.items():
        place = PLACE.get(reason)
        if place is None:
            continue
        if finding.hit:
            if primary == reason:
                yield reason, True
        elif reached is None or reached >= place:
            yield reason, False


def sides(reason: str, worked: Worked) -> tuple[list[Case], list[Case]]:
    """The finished leads with the problem, and the ones they are compared with."""
    affected: list[Case] = []
    compared: list[Case] = []
    for case in worked.cohort:
        for key, hit in _stands(case.judged):
            if key == reason:
                (affected if hit else compared).append(case)
    return affected, compared


def _grouped(worked: Worked) -> dict[str, tuple[Side, Side]]:
    """Both groups of every reason, counted in one pass."""
    middle = worked.measured.start + (worked.measured.end - worked.measured.start) / 2
    groups = {reason: (Side(), Side()) for reason in REASONS}
    for case in worked.cohort:
        cell, result = cell_of(case, middle), case.judged.path.result
        for reason, hit in _stands(case.judged):
            groups[reason][0 if hit else 1].add(cell, result)
    return groups


def _compare(reason: str, affected: Side, compared: Side, worked: Worked) -> Compared:
    if reason in COUNT_ONLY:
        return Compared(affected, compared, count_only=True)
    share = min(
        (side.settled / side.leads for side in (affected, compared) if side.leads), default=0.0
    )
    found = _both_ways(affected, compared, worked.values)
    if found is None:
        return Compared(affected, compared, results=share)
    gap, clear = found
    return Compared(
        affected, compared, _priced(gap, affected, compared, worked.values), clear, share
    )


def _estimate(found: Compared, clear: bool, worked: Worked) -> Estimate:
    """The checks one after the other: the first that fails says why there is no amount."""
    affected, compared, gap = found.affected, found.compared, found.gap
    if found.count_only:
        return Estimate("count_only", affected, compared)
    checks: list[view.LeakageCheck] = []
    state: view.MoneyState = "shown"

    def check(
        key: Literal["affected", "compared", "results", "gap", "sellers", "halves", "value"],
        ok: bool | None,
        have: float | None,
        need: float | None,
        fails: view.MoneyState,
    ) -> None:
        nonlocal state
        if state != "shown":
            ok = None
        checks.append(view.LeakageCheck(key=key, ok=ok, have=have, need=need))
        if ok is False:
            state = fails

    check("affected", affected.settled >= NEED_LEADS, affected.settled, NEED_LEADS, "few_leads")
    check("compared", compared.settled >= NEED_LEADS, compared.settled, NEED_LEADS, "few_leads")
    share = found.results
    check("results", share >= NEED_SHARE, _percent(share), _percent(NEED_SHARE), "few_results")
    points = gap.points if gap is not None else None
    check(
        "gap",
        points is not None and points > 0 and clear and gap is not None and gap.value != 0,
        points,
        0,
        "no_gap" if points is None or points <= 0 else "not_steady",
    )
    alone = _alone(affected, compared, gap, worked) if state == "shown" and gap else None
    check("sellers", alone, None, None, "not_steady")
    both = _both_halves(affected, compared, gap, worked) if state == "shown" and gap else None
    check("halves", both, None, None, "not_steady")
    check(
        "value",
        worked.values.overall is not None,
        worked.values.deals,
        NEED_DEALS,
        "no_value",
    )
    return Estimate(state, affected, compared, gap, tuple(checks))


def _alone(affected: Side, compared: Side, gap: Gap, worked: Worked) -> bool | None:
    """Whether the gap stands without any one salesperson."""
    counts: Counter[UUID] = Counter()
    for side in (affected, compared):
        for (mix, _), cell in side.cells.items():
            if mix.seller is not None:
                counts[mix.seller] += sum(cell)
    if len(counts) < 2:
        return None
    leads = affected.leads + compared.leads
    for person, count in counts.items():
        if count < SELLER_SHARE * leads:
            continue
        other = _gap(affected, compared, worked.values, with_open=gap.with_open, without=person)
        if other is not None and other.points <= 0:
            return False
    return True


def _both_halves(affected: Side, compared: Side, gap: Gap, worked: Worked) -> bool | None:
    """Whether the gap was there in both halves of the time."""
    for half in (0, 1):
        for side in (affected, compared):
            leads = sum(sum(cell) for key, cell in side.cells.items() if key[1] == half)
            if leads < HALF_LEADS:
                return None
        found = _gap(affected, compared, worked.values, with_open=gap.with_open, half=half)
        if found is not None and found.points <= 0:
            return False
    return True


# ----- what only the whole company shows ------------------------------------------------


def _whole_company(judged: Sequence[tuple[LeadPath, Judged, bool]]) -> None:
    """What no single lead shows. Different prices told for one course: the leads that heard
    another price than most. Questions nobody could answer, asked of more than one
    salesperson. And a business reason stands only when it comes back, and never on a lead
    that bought in the end: the price was not too high for it."""
    told: dict[str, Counter[int]] = defaultdict(Counter)
    asked: set[UUID | None] = set()
    for path, _, _ in judged:
        for heard in path.heard:
            if path.course is not None and heard.prices:
                told[path.course].update(set(heard.prices))
            if heard.unanswered:
                asked.add(heard.by)
    usual: dict[str, int] = {}
    for course, prices in told.items():
        repeated = [price for price, times in prices.items() if times > 1]
        if len(repeated) > 1:
            usual[course] = prices.most_common(1)[0][0]
    times: Counter[str] = Counter()
    for path, one, _ in judged:
        for heard in path.heard:
            price = usual.get(path.course or "")
            if price is not None and heard.prices and price not in heard.prices:
                one.found.setdefault(
                    "mixed_information",
                    Finding(True, None, heard.at, float(heard.prices[0]), heard),
                )
            if heard.unanswered and len(asked) > 1:
                one.found.setdefault(
                    "missing_information", Finding(True, None, heard.at, None, heard)
                )
        if path.result == "paid":
            for key in STOPPED:
                one.found.pop(key, None)
        times.update(key for key in BUSINESS if one.hit(key))
    once = [key for key in BUSINESS if key in COUNT_ONLY and 0 < times[key] < NEED_REPEATS]
    for _, one, _ in judged if once else ():
        for key in once:
            one.found.pop(key, None)


def sources(worked: Worked) -> list[view.LeakageSource]:
    span = worked.span
    rows: dict[str, list[int]] = defaultdict(lambda: [0, 0, 0])
    for case in worked.cases:
        if span.start <= case.path.arrived_at < span.end:
            row = rows[case.path.source]
            row[0] += 1
            row[2] += case.path.result == "paid"
    for path in worked.not_leads:
        if span.start <= path.arrived_at < span.end:
            row = rows[path.source]
            row[0] += 1
            row[1] += 1
    return [
        view.LeakageSource(key=key, label=key, leads=row[0], not_leads=row[1], paid=row[2])
        for key, row in sorted(rows.items(), key=lambda item: -item[1][0])
    ]


def poor_sources(worked: Worked) -> set[str]:
    """The sources whose share of non-leads is above the others', beyond chance."""
    rows = sources(worked)
    poor: set[str] = set()
    for row in rows:
        others = [other for other in rows if other.key != row.key]
        leads = sum(other.leads for other in others)
        if row.leads < NEED_LEADS or leads < NEED_LEADS:
            continue
        rate = sum(other.not_leads for other in others) / leads
        low, _ = maths.gap_limits(rate, leads, row.not_leads / row.leads, row.leads)
        if low > 0:
            poor.add(row.key)
    return poor


# ----- open leads that wait now ---------------------------------------------------------


def waiting(
    paths: Iterable[LeadPath], rules: Rules, now: datetime
) -> dict[view.NowKey, list[LeadPath]]:
    """Open leads somebody should act on now, each under the first thing it waits for."""
    found: dict[view.NowKey, list[LeadPath]] = {key: [] for key in NOW_KEYS}
    for path in paths:
        if path.result != "open":
            continue
        try:
            key = waits_for(path, rules, now)
        except Exception as error:  # noqa: BLE001 - as in _judged
            log.error(
                "leakage: what lead %s waits for could not be told: %s",
                path.lead_id,
                fault(error),
                extra={"lead": path.lead_id},
            )
            continue
        if key is not None:
            found[key].append(path)
    return found


def waits_for(path: LeadPath, rules: Rules, now: datetime) -> view.NowKey | None:
    itself = path.came == "itself"
    # A lead that was closed and is back waits from then on.
    back = path.ended[-1].until if path.ended else path.filed_at
    if path.owner is None:
        limit = clock.deadline(rules.hours, back, rules.share_minutes)
        return "unassigned" if not itself or now > limit else None
    touched = max((*(call.at for call in path.calls), *path.contacts), default=None)
    if touched is None:
        limit = clock.deadline(rules.hours, back, rules.first_call_minutes)
        return "never_called" if not itself or now > limit else None
    last = max((touched, *path.from_buyer, *(rest.until for rest in path.ended)))
    standing = [
        promise
        for promise in path.promises
        if (promise.moved_at is None or promise.moved_at > promise.due_at)
        and (not path.ended or promise.due_at > back)
    ]
    ahead = any(promise.due_at > now for promise in standing) or any(
        due is not None and due > now for _, due in path.steps
    )
    if ahead:
        return None
    newest = max(standing, key=lambda promise: promise.due_at, default=None)
    if newest is not None and last < newest.due_at - EARLY:
        limit = clock.deadline(rules.hours, newest.due_at, rules.grace_minutes)
        return "missed_promise" if now > limit else None
    if now - last > timedelta(days=rules.quiet_days):
        return "gone_quiet"
    spoke = path.warm_at is not None or any(call.answered for call in path.calls)
    if spoke and now > clock.deadline(rules.hours, last + PLANNED_WITHIN, 0):
        return "no_next_step"
    return None


# ----- the report -----------------------------------------------------------------------


def _percent(rate: float) -> float:
    return round(100 * rate + 1e-9, 1)


def _a_month(leads: int, months: float) -> float:
    each = leads / months
    return round(each, 1) if each < SMALL else float(round(each))


def in_span(case: Case, span: Span) -> bool:
    return span.start <= case.path.arrived_at < span.end


def _parts(whole: int, counts: Mapping[UUID | None, int]) -> dict[UUID | None, int]:
    """A whole number split in this proportion so that the parts add up to it exactly."""
    total = sum(counts.values())
    if not total:
        return dict.fromkeys(counts, 0)
    parts = {person: whole * leads // total for person, leads in counts.items()}
    rest = whole - sum(parts.values())
    order = sorted(counts, key=lambda person: (-(whole * counts[person] % total), str(person)))
    for person in order[:rest]:
        parts[person] += 1
    return parts


@dataclass(frozen=True, slots=True)
class Money:
    """One reason's leads a month and amount in the period, and each person's part of both.
    The parts add up to the whole, on the company's page and on a person's own."""

    per_month: Mapping[UUID | None, float]
    amounts: Mapping[UUID | None, int]
    all_leads: float
    amount: int | None


def _money(reason: str, worked: Worked) -> Money:
    counts: Counter[UUID | None] = Counter()
    for case in worked.of.get(reason, ()):
        if case.counts(reason):
            counts[case.judged.found[reason].person] += 1
    leads = _a_month(sum(counts.values()), worked.span.months)
    tenths = _parts(round(leads * 10), counts)
    estimate = worked.estimates[reason]
    amount = None
    amounts: dict[UUID | None, int] = {}
    if estimate.state == "shown" and estimate.gap is not None and counts:
        value = _one(estimate.gap.value, worked.values)
        if value is not None:
            amount = round(leads * estimate.gap.points / 100 * value)
            amounts = _parts(amount, tenths)
    return Money({person: part / 10 for person, part in tenths.items()}, amounts, leads, amount)


def _one(value: float | None, values: Values) -> int | None:
    """One sale's figure: to the rupee where small sales stand beside big ones, as on Home."""
    if values.ends is None or value is None or value <= 0:
        return _hundreds(value)
    return round_money(value)


def _hundreds(value: float | None) -> int | None:
    return None if value is None else round(value / 100) * 100


def hits(reason: str, worked: Worked) -> list[Case]:
    """The period's leads with this reason, whatever else went wrong, newest first."""
    found = [
        case
        for case in worked.of.get(reason, ())
        if (finding := case.judged.found[reason]).hit
        and (worked.person is None or finding.person == worked.person)
    ]
    return sorted(
        found, key=lambda case: case.judged.found[reason].at or case.path.arrived_at, reverse=True
    )


BAND_NAMES: Final[tuple[str, ...]] = ("in_time", *(name for _, name in CALL_BANDS), *"12345")


def _banded(cohort: Iterable[Case]) -> dict[str, dict[str, maths.Tally]]:
    """The finished leads by how late the first call was, and by the score in the first call
    that asked for each skill, with how many of each bought."""
    rows: dict[str, dict[str, maths.Tally]] = defaultdict(dict)
    for case in cohort:
        path = case.judged.path
        if path.result == "open":
            continue
        paid = path.result == "paid"
        call = case.judged.first.get("late_first_call")
        if call is not None and call.figure is not None:
            name = "in_time"
            if call.hit:
                name = next(label for top, label in CALL_BANDS if call.figure <= top)
            rows["late_first_call"].setdefault(name, maths.Tally()).add(paid)
        seen: set[str] = set()
        for heard in path.heard:
            for dimension, score in heard.skills.items():
                if dimension not in seen:
                    seen.add(dimension)
                    skill = rows[f"skill_{dimension[1:]}"]
                    skill.setdefault(str(score), maths.Tally()).add(paid)
    return rows


def _bands(reason: str, worked: Worked) -> tuple[view.LeakageBand, ...]:
    rows = worked.bands.get(reason, {})
    return tuple(
        view.LeakageBand(key=name, leads=rows[name].leads, paid=rows[name].paid)
        for name in BAND_NAMES
        if name in rows
    )


def _group(side: Side, gap: Gap | None, rate: float | None) -> view.LeakageGroup:
    with_open = gap is not None and gap.with_open
    leads = side.leads if with_open else side.settled
    own = side.paid / leads if leads else 0.0
    return view.LeakageGroup(
        leads=leads,
        paid=side.paid,
        rate=_percent(own if rate is None else rate),
        open=side.open if with_open else 0,
        plain_rate=_percent(own),
    )


def reason_view(reason: str, worked: Worked) -> view.LeakageReason | None:
    """One reason in the period, or None when no lead has it."""
    found = hits(reason, worked)
    if not found:
        return None
    estimate = worked.estimates[reason]
    counted = sum(case.counts(reason) for case in found)
    money = _money(reason, worked)
    per_month, amount = money.all_leads, money.amount
    if worked.person is not None:
        per_month = money.per_month.get(worked.person, 0.0)
        amount = money.amounts.get(worked.person) if amount is not None else None
    gap = estimate.gap
    points = gap.points if gap is not None else None
    value = _one(gap.value, worked.values) or None if gap is not None else None
    more: float | None = None
    if amount is not None and points is not None:
        more = round(per_month * points / 100, 1)
    figures = [
        finding.figure
        for case in found
        if (finding := case.judged.found[reason]).figure is not None
    ]
    kind: view.FigureKind | None = "score" if reason in SKILLS else FIGURES.get(reason)
    people: dict[UUID | None, list[Case]] = defaultdict(list)
    for case in found:
        people[case.judged.found[reason].person].append(case)
    return view.LeakageReason(
        key=reason,
        category=category_of(reason),
        state=estimate.state,
        amount=amount,
        more_sales=more,
        leads=len(found),
        counted=counted,
        per_month=per_month,
        open=sum(case.path.result == "open" for case in found),
        affected=_group(estimate.affected, gap, None),
        compared=(
            _group(estimate.compared, gap, gap.compared if gap is not None else None)
            if estimate.compared.leads
            else None
        ),
        gap=points,
        value=value if value is not None else _value(found, worked),
        checks=estimate.checks,
        figure=float(median(figures)) if figures and kind is not None else None,
        figure_kind=kind if figures else None,
        target=_target(reason, worked.rules),
        bands=_bands(reason, worked),
        people=tuple(
            sorted(
                (
                    view.LeakageShare(
                        person_id=person,
                        leads=len(cases),
                        amount=money.amounts.get(person) or None,
                        figure=_middle(cases, reason) if kind is not None else None,
                    )
                    for person, cases in people.items()
                ),
                key=lambda share: (-(share.amount or 0), -share.leads, str(share.person_id)),
            )
        ),
    )


def _middle(cases: Iterable[Case], reason: str) -> float | None:
    figures = [
        finding.figure
        for case in cases
        if (finding := case.judged.found[reason]).figure is not None
    ]
    return float(median(figures)) if figures else None


def _target(reason: str, rules: Rules) -> float | None:
    targets: dict[str, float | None] = {
        "unassigned": rules.share_minutes,
        "never_called": rules.first_call_minutes,
        "late_first_call": rules.first_call_minutes,
        "missed_promise": rules.grace_minutes,
        "gone_quiet": rules.quiet_days,
        "routine_incomplete": rules.routine_tries,
    }
    return targets.get(reason, STRONG if reason in SKILLS else None)


def _value(cases: Sequence[Case], worked: Worked) -> int | None:
    """One sale's value in these leads' own courses, to ₹100: shown while there is no gap to
    weigh it by."""
    if worked.values.low is None or not cases:
        return None
    each = [
        case.path.worth or worked.values.lost(case.path.course) or worked.values.low
        for case in cases
    ]
    return _one(sum(each) / len(each), worked.values)


def _said(reason: str, worked: Worked) -> list[Case]:
    """The period's buyers who said it, answered well or not."""
    return [
        case
        for case in worked.of.get(reason, ())
        if worked.person is None or case.judged.found[reason].person == worked.person
    ]


def objection_view(key: str, worked: Worked, heard: int) -> view.LeakageObjection | None:
    """One thing buyers say, over the period's buyers whose calls were heard."""
    reason = f"objection_{key}"
    said = _said(reason, worked)
    if not said:
        return None
    results = Counter(_ending(case.path) for case in said)
    good = [case for case in said if not case.judged.hit(reason)]
    bad = [case for case in said if case.judged.hit(reason)]
    estimate = worked.estimates[reason]
    row = reason_view(reason, worked)
    quote = next(
        (
            concern.quote
            for case in sorted((*bad, *good), key=lambda case: case.path.arrived_at, reverse=True)
            if (concern := case.judged.found[reason].concern) is not None and concern.quote
        ),
        None,
    )
    return view.LeakageObjection(
        key=key,
        buyers=len(said),
        share=_percent(len(said) / heard) if heard else 0.0,
        handled=len(good),
        next_step=sum(
            (finding := case.judged.found[reason]).heard is not None and finding.heard.next_step
            for case in said
        ),
        paid=results["paid"],
        declined=results["declined"],
        no_response=results["no_response"],
        open=results["open"],
        with_handling=_settled(good),
        without_handling=_settled(bad),
        state=estimate.state,
        amount=row.amount if row is not None else None,
        quote=quote,
        people=row.people if row is not None else (),
    )


def _settled(cases: Sequence[Case]) -> view.LeakageGroup | None:
    ended = [case for case in cases if case.path.result != "open"]
    if not ended:
        return None
    paid = sum(case.path.result == "paid" for case in ended)
    return view.LeakageGroup(leads=len(ended), paid=paid, rate=_percent(paid / len(ended)))


def _ending(path: LeadPath) -> str:
    if path.result != "not_paid":
        return path.result
    return "no_response" if path.lost_reason == "no_response" else "declined"


def _skills(worked: Worked) -> tuple[view.LeakageSkill, ...]:
    counts: dict[str, list[int]] = {key: [0, 0, 0] for key in SKILLS}
    for case in worked.cases:
        if not in_span(case, worked.span):
            continue
        seen: set[str] = set()
        for heard in case.path.heard:
            if worked.person is not None and heard.by != worked.person:
                continue
            for dimension, score in heard.skills.items():
                key = f"skill_{dimension[1:]}"
                if key in counts and key not in seen:
                    seen.add(key)
                    counts[key][0 if score <= WEAK else 2 if score >= STRONG else 1] += 1
    return tuple(
        view.LeakageSkill(key=key, weak=row[0], between=row[1], strong=row[2])
        for key, row in counts.items()
        if any(row)
    )


def _people(
    worked: Worked, reasons: Sequence[view.LeakageReason]
) -> tuple[view.LeakagePersonLine, ...]:
    """Each salesperson: only what happened while they had the lead."""
    had: Counter[UUID] = Counter()
    leads: Counter[UUID] = Counter()
    for case in worked.cases:
        if not in_span(case, worked.span):
            continue
        for owner in {owner for _, owner in case.path.owners if owner is not None}:
            had[owner] += 1
        if case.cause is not None and (person := case.person) is not None:
            leads[person] += 1
    rows: dict[UUID, list[view.LeakagePersonReason]] = defaultdict(list)
    for reason in reasons:
        for share in reason.people:
            if share.person_id is not None:
                rows[share.person_id].append(
                    view.LeakagePersonReason(
                        key=reason.key,
                        leads=share.leads,
                        amount=share.amount,
                        figure=share.figure,
                    )
                )
    lines = []
    for person, found in rows.items():
        if worked.person is not None and person != worked.person:
            continue
        amounts = [row.amount for row in found if row.amount is not None]
        found.sort(key=lambda row: (-(row.amount or 0), -row.leads))
        lines.append(
            view.LeakagePersonLine(
                person_id=person,
                had=had[person],
                leads=leads[person],
                amount=sum(amounts) if amounts else None,
                reasons=tuple(found[:TOP_PERSON_REASONS]),
            )
        )
    return tuple(sorted(lines, key=lambda line: (-(line.amount or 0), -line.leads, line.person_id)))


def _again(path: LeadPath, after: datetime) -> bool:
    """Somebody of the team was in touch again after this moment."""
    return any(call.at > after for call in path.calls) or any(
        moment > after for moment in path.contacts
    )


def could_return(worked: Worked) -> list[LeadPath]:
    """The open leads a recovery is worked out for: they showed interest or were promised a
    call, and nobody is in touch now. Leads that never answered are not among them."""
    return [
        path
        for key in ("missed_promise", "gone_quiet")
        for path in worked.waiting[key]
        if (worked.person is None or path.owner == worked.person)
        and (
            key == "missed_promise"
            or path.warm_at is not None
            or any(call.answered for call in path.calls)
        )
    ]


def _recovery(worked: Worked) -> view.LeakageRecovery | None:
    """Leads quiet or missed right now, valued by what contacting such leads again brought."""
    now_leads = could_return(worked)
    if not now_leads:
        return None
    left, called = Side(), Side()
    for case in worked.cohort:
        at = min(
            (
                finding.at
                for key in ("missed_promise", "gone_quiet")
                if (finding := case.judged.found.get(key)) is not None
                and finding.hit
                and finding.at is not None
            ),
            default=None,
        )
        if at is None:
            continue
        side = called if _again(case.judged.path, at) else left
        side.add(cell_of(case), case.judged.path.result)
    if left.settled < NEED_LEADS or called.settled < NEED_LEADS:
        return view.LeakageRecovery(state="few_leads", leads=len(now_leads))
    found = _both_ways(left, called, worked.values)
    if found is None or found[1] <= maths.Z or found[0].points <= 0:
        return view.LeakageRecovery(state="not_steady", leads=len(now_leads))
    gap = _priced(found[0], left, called, worked.values)
    if gap.value == 0:
        return view.LeakageRecovery(state="not_steady", leads=len(now_leads))
    rates = {
        "rate": _percent(gap.compared),
        "left_rate": _percent(gap.affected),
        "gap": gap.points,
    }
    value = _one(gap.value, worked.values)
    if value is None:
        return view.LeakageRecovery(state="no_value", leads=len(now_leads), **rates)
    return view.LeakageRecovery(
        state="shown",
        leads=len(now_leads),
        amount=round(len(now_leads) * gap.points / 100 * value),
        value=value,
        **rates,
    )


def _won_back_time(worked: Worked) -> tuple[datetime, datetime]:
    """When its sales were made: the period, or for the quarter the last three months. The
    report's leads are older then, their late sales are not."""
    if worked.span.key == "quarter":
        since = (worked.now - timedelta(days=MEASURED_DAYS[0])).astimezone(IST).date()
        return day_start(since), worked.now
    return worked.span.start, min(worked.span.end, worked.now)


def won_back(worked: Worked) -> list[tuple[LeadPath, str]]:
    """The sales of that time from leads that had been missed or quiet first, the newest
    first, and what each had been waiting for."""
    since, until = _won_back_time(worked)
    found: list[tuple[LeadPath, datetime, str]] = []
    for case in worked.cases:
        path, sold = case.path, case.path.result_at
        if path.result != "paid" or sold is None or not since <= sold < until:
            continue
        if worked.person is not None and path.owner != worked.person:
            continue
        judged = case.judged
        if case.finished:
            judged = _judged(path, worked.rules, worked.now, finished=False)
        part = _part(path, judged)
        if part is not None:
            found.append((path, sold, part))
    found.sort(key=lambda sale: sale[1], reverse=True)
    return [(path, part) for path, _, part in found]


def _won_back(worked: Worked) -> view.LeakageWonBack | None:
    sales = won_back(worked)
    if not sales:
        return None
    since, until = _won_back_time(worked)
    parts: dict[str, list[int | None]] = defaultdict(list)
    for path, part in sales:
        parts[part].append(path.amount)
    amounts = [path.amount for path, _ in sales]
    return view.LeakageWonBack(
        leads=len(sales),
        amount=sum(amount or 0 for amount in amounts),
        no_amount=sum(not amount for amount in amounts),
        start=since.astimezone(IST).date(),
        end=(until - timedelta(microseconds=1)).astimezone(IST).date(),
        parts=tuple(
            view.LeakageWonBackPart(
                key=key, leads=len(parts[key]), amount=sum(amount or 0 for amount in parts[key])
            )
            for key in ("follow_ups", "stalled", "objections", "other")
            if key in parts
        ),
    )


def _part(path: LeadPath, judged: Judged) -> str | None:
    def back(key: str) -> bool:
        finding = judged.found.get(key)
        return (
            finding is not None
            and finding.hit
            and finding.at is not None
            and _again(path, finding.at)
        )

    if back("missed_promise"):
        return "follow_ups"
    if back("gone_quiet") or back("no_next_step"):
        return "stalled"
    if any(back(f"objection_{key}") for key in CONCERNS):
        return "objections"
    waited = judged.found.get("unassigned") or judged.found.get("never_called")
    if waited is not None and waited.hit and (waited.figure or 0) >= WORK_DAY:
        return "other"
    return None


@_in_one_go()
def report(worked: Worked, filters: view.LeakageFilters, *, can_manage: bool) -> view.LeakageReport:
    """The whole report of one period."""
    span = worked.span
    reasons = [row for reason in REASONS if (row := reason_view(reason, worked)) is not None]
    poor = poor_sources(worked)
    if poor and worked.person is None:
        reasons.append(_quality(worked, poor))
    reasons.sort(key=lambda row: (-(row.amount or 0), -row.leads, -row.counted, row.key))
    in_period = [case for case in worked.cases if in_span(case, span)]
    caused = [
        case
        for case in in_period
        if case.cause is not None and (worked.person is None or case.person == worked.person)
    ]
    amounts = [row.amount for row in reasons if row.amount is not None]
    amount = sum(amounts) if amounts else None
    more = sum(row.more_sales or 0 for row in reasons if row.amount is not None)
    finished = span.end <= worked.measured.end
    now_amount, usual = (
        _now_amount(in_period, worked) if finished and worked.person is None else (None, 0)
    )
    possible = now_amount + amount if now_amount is not None and amount is not None else None
    waiting_now = {
        key: [path for path in paths if worked.person is None or path.owner == worked.person]
        for key, paths in worked.waiting.items()
    }
    heard = sum(
        any(worked.person is None or call.by == worked.person for call in case.path.heard)
        for case in in_period
    )
    return view.LeakageReport(
        now=worked.now,
        can_manage=can_manage,
        period=view.LeakagePeriod(
            key=span.key,
            start=span.start.astimezone(IST).date(),
            end=(span.end - timedelta(days=1)).astimezone(IST).date(),
            finished=finished,
            monthly=span.monthly,
            days=span.days,
        ),
        filters=filters,
        headline=view.LeakageHeadline(
            state="money" if amount is not None else "counting" if in_period else "empty",
            amount=amount,
            now_amount=now_amount,
            possible_amount=possible,
            percent=(
                round(100 * amount / now_amount, 1) if amount is not None and now_amount else None
            ),
            more_sales=(
                None if amount is None else round(more, 1) if more < SMALL else float(round(more))
            ),
            leads=len(caused),
            need_now=sum(len(paths) for paths in waiting_now.values()),
            usual_amounts=usual,
        ),
        categories=tuple(
            _category(key, reasons, caused) for key in ("process", "skill", "business")
        ),
        reasons=tuple(reasons),
        act_now=tuple(
            view.LeakageNow(
                key=key,
                leads=len(paths),
                from_file=sum(path.came == "file" for path in paths),
                oldest_at=min((path.arrived_at for path in paths), default=None),
            )
            for key, paths in waiting_now.items()
            if paths
        ),
        objections=tuple(
            sorted(
                (
                    objection
                    for key in CONCERNS
                    if (objection := objection_view(key, worked, heard)) is not None
                ),
                key=lambda objection: (-objection.buyers, objection.key),
            )
        ),
        skills=_skills(worked),
        people=_people(worked, reasons),
        sources=tuple(sources(worked)),
        recovery=_recovery(worked),
        won_back=_won_back(worked),
        basis=_basis(worked),
    )


def _quality(worked: Worked, poor: set[str]) -> view.LeakageReason:
    rows = [row for row in sources(worked) if row.key in poor]
    wrong = sum(row.not_leads for row in rows)
    return view.LeakageReason(
        key="lead_quality",
        category="business",
        state="count_only",
        leads=wrong,
        counted=0,
        per_month=_a_month(wrong, worked.span.months),
        affected=view.LeakageGroup(leads=0, paid=0, rate=0.0),
    )


def _category(
    key: view.Category, reasons: Sequence[view.LeakageReason], caused: Sequence[Case]
) -> view.LeakageCategory:
    rows = [row for row in reasons if row.category == key]
    amounts = [row.amount for row in rows if row.amount is not None]
    return view.LeakageCategory(
        key=key,
        leads=sum(category_of(case.cause) == key for case in caused if case.cause is not None),
        amount=sum(amounts) if amounts else None,
        reasons=len(rows),
    )


def _now_amount(in_period: Iterable[Case], worked: Worked) -> tuple[int | None, int]:
    """What these leads brought in, a month, each after the same number of days: their own
    amounts, the usual one where none was typed (and how many those were). Where a sale is
    worth what the company earns on it, the usual one counts for each."""
    values = worked.values
    if values.overall is None:
        return None, 0
    won = [case.path for case in in_period if case.judged.path.result == "paid"]
    part = worked.rules.earns == "part" and values.source == "typical"
    own = [None if part else path.amount for path in won]
    total = sum(
        amount or values.of(path.course) or values.overall
        for path, amount in zip(won, own, strict=True)
    )
    return _hundreds(total / worked.span.months), sum(not amount for amount in own)


def _basis(worked: Worked) -> view.LeakageBasis:
    rules, cohort = worked.rules, worked.cohort
    results = Counter(case.judged.path.result for case in cohort)
    span = worked.measured
    overall = worked.values.overall
    return view.LeakageBasis(
        start=span.start.astimezone(IST).date(),
        end=(span.end - timedelta(days=1)).astimezone(IST).date(),
        outcome_days=rules.window_days,
        leads=len(cohort),
        paid=results["paid"],
        not_paid=results["not_paid"],
        no_result=results["open"],
        not_leads=sum(span.start <= path.arrived_at < span.end for path in worked.not_leads),
        from_file=sum(case.path.came == "file" for case in cohort),
        calls=sum(len(case.path.calls) for case in cohort),
        calls_heard=sum(len(case.path.heard) for case in cohort),
        calls_rated=sum(bool(heard.skills) for case in cohort for heard in case.path.heard),
        need=NEED_RESULTS,
        have=results["paid"] + results["not_paid"],
        hours=hours_view(rules),
        first_call_minutes=rules.first_call_minutes,
        first_call_set=rules.first_call_set,
        grace_minutes=rules.grace_minutes,
        quiet_days=rules.quiet_days,
        routine_tries=rules.routine_tries,
        value=None if overall is None else round_money(overall),
        value_from=worked.values.source,
        value_deals=worked.values.deals,
        value_low=worked.values.ends[0] if worked.values.ends else None,
        value_high=worked.values.ends[1] if worked.values.ends else None,
        value_stays=rules.earns != "all",
        value_earned=rules.earns == "part",
        cut=rules.cut,
    )


def hours_view(rules: Rules) -> view.LeakageHours:
    return view.LeakageHours(
        set=rules.hours_set,
        days=rules.hours.days,
        start=rules.hours.start.strftime("%H:%M"),
        end=rules.hours.end.strftime("%H:%M"),
        days_off=rules.hours.days_off,
    )


# ----- the leads behind a number --------------------------------------------------------


def _as_compared(case: Case, key: str) -> Case:
    """A compared lead shows the moment it went well, also when it went wrong later."""
    went = first_call_with(case.judged.path, key) if key in SKILLS else case.judged.first.get(key)
    if went is None or case.judged.found.get(key) is went:
        return case
    return replace(case, judged=replace(case.judged, found={**case.judged.found, key: went}))


def evidence(
    worked: Worked, key: str, group: Literal["affected", "compared", "now"]
) -> list[tuple[LeadPath, Case | None]]:
    """The leads behind one number, so anybody can check it: the ones with the problem in the
    period, the ones it is compared with, or the ones that wait now."""
    if key == WON_BACK:
        return [(path, None) for path, _ in won_back(worked)]
    if group == "now":
        paths = (
            could_return(worked) if key == "recovery" else worked.waiting.get(key, [])  # type: ignore[call-overload]
        )
        return [
            (path, None)
            for path in sorted(paths, key=lambda path: path.arrived_at)
            if worked.person is None or path.owner == worked.person
        ]
    if key == "lead_quality":
        poor = poor_sources(worked)
        return [
            (path, None)
            for path in sorted(worked.not_leads, key=lambda path: path.arrived_at, reverse=True)
            if path.source in poor and worked.span.start <= path.arrived_at < worked.span.end
        ]
    if group == "compared":
        found = sorted(sides(key, worked)[1], key=lambda case: case.path.arrived_at, reverse=True)
        return [(case.path, _as_compared(case, key)) for case in found]
    if key.startswith("objection_"):
        said = _said(key, worked)
        said.sort(key=lambda case: case.path.arrived_at, reverse=True)
        said.sort(key=lambda case: not case.judged.hit(key))
        return [(case.path, case) for case in said]
    found = hits(key, worked)
    if key not in COUNT_ONLY:
        # Those that count under it first: the others had an earlier problem too.
        found.sort(key=lambda case: not case.counts(key))
    return [(case.path, case) for case in found]
