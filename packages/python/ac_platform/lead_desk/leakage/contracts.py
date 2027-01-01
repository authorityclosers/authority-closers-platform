"""The revenue leakage report as the API gives it: keys, counts, rupees and names.

The words are the screen's. Amounts are whole rupees, rates are percent with one decimal,
and an amount is None whenever a company's own leads don't show it (``state`` says why)."""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal
from uuid import UUID

from pydantic import Field, field_validator

from ac_platform.lead_desk.contracts import SCHEMA, Command, Model

Category = Literal["process", "skill", "business"]
Result = Literal["paid", "not_paid", "open"]
# Why there is an amount or none: too few leads with the problem or to compare with, too few
# results, no gap, a gap that doesn't hold, no sale value, or a reason that is only counted.
MoneyState = Literal[
    "shown", "few_leads", "few_results", "no_gap", "not_steady", "no_value", "count_only"
]
PeriodKey = Literal["quarter", "month", "week", "custom"]
NowKey = Literal["unassigned", "never_called", "missed_promise", "no_next_step", "gone_quiet"]
FigureKind = Literal["minutes", "days", "calls", "score"]


class LeakagePeriod(Model):
    key: PeriodKey
    start: date
    end: date
    # Every lead of the period has had its full time to buy: results are in.
    finished: bool
    # Amounts and leads are a month's average; False: the period's own total.
    monthly: bool
    days: int


class LeakagePerson(Model):
    person_id: UUID
    name: str
    photo_url: str | None = None


class LeakageChoice(Model):
    key: str
    label: str
    leads: int


class LeakageFilters(Model):
    people: tuple[LeakagePerson, ...] = ()
    courses: tuple[LeakageChoice, ...] = ()
    sources: tuple[LeakageChoice, ...] = ()
    person_id: UUID | None = None
    course: str | None = None
    source: str | None = None


class LeakageHeadline(Model):
    # money: at least one amount holds. counting: leads, but no amount yet. empty: no leads.
    state: Literal["money", "counting", "empty"]
    # What the company could earn more, in the period or a month of it.
    amount: int | None = None
    now_amount: int | None = None
    possible_amount: int | None = None
    percent: float | None = None
    more_sales: float | None = None
    # Different leads of the period that something went wrong with.
    leads: int = 0
    # Open leads somebody should act on now.
    need_now: int = 0
    # Sales in ``now_amount`` that count at the usual one: nobody typed an amount, or it is
    # not what the company earns.
    usual_amounts: int = 0


class LeakageGroup(Model):
    """A group of leads and how many bought. ``open``: the ones among them with no result
    yet, counted as not bought (0: they are left out). A comparison's ``rate`` is weighted to
    the same mix of courses, sources and salespeople as the leads with the problem, so it can
    differ a little from ``plain_rate``, which is paid out of leads as they are."""

    leads: int
    paid: int
    rate: float
    open: int = 0
    plain_rate: float | None = None


class LeakageCheck(Model):
    """One thing that must hold before an amount is shown. ``ok`` None: not looked at yet."""

    key: Literal["affected", "compared", "results", "gap", "sellers", "halves", "value"]
    ok: bool | None = None
    have: float | None = None
    need: float | None = None


class LeakageBand(Model):
    """The same leads by how far it went (how late, how many days, which score)."""

    key: str
    leads: int
    paid: int


class LeakageShare(Model):
    """One person's part of a reason; no person: nobody had these leads."""

    person_id: UUID | None = None
    leads: int
    amount: int | None = None
    figure: float | None = None


class LeakageReason(Model):
    key: str
    category: Category
    state: MoneyState
    amount: int | None = None
    more_sales: float | None = None
    # Different leads of the period with this reason; ``counted`` of them count in money
    # here (each lead counts once, under the first thing that went wrong).
    leads: int
    counted: int
    # The counted leads a month, as the amount multiplies them.
    per_month: float
    open: int = 0
    affected: LeakageGroup
    compared: LeakageGroup | None = None
    # Points: how many more in 100 bought without the problem.
    gap: float | None = None
    value: int | None = None
    checks: tuple[LeakageCheck, ...] = ()
    # The middle of what happened (the usual wait, days quiet, tries, score) and the
    # company's own target for it.
    figure: float | None = None
    figure_kind: FigureKind | None = None
    target: float | None = None
    bands: tuple[LeakageBand, ...] = ()
    people: tuple[LeakageShare, ...] = ()


class LeakageCategory(Model):
    key: Category
    leads: int
    amount: int | None = None
    reasons: int


class LeakageNow(Model):
    """Open leads that wait for somebody at this moment; each lead is in one line only."""

    key: NowKey
    leads: int
    from_file: int = 0
    oldest_at: datetime | None = None


class LeakageObjection(Model):
    """One thing buyers say, over different buyers. Its money is part of the reasons above,
    never added to them."""

    key: str
    buyers: int
    # Of the buyers whose calls were heard, the percent who said it.
    share: float
    handled: int
    next_step: int
    paid: int
    declined: int
    no_response: int
    open: int
    with_handling: LeakageGroup | None = None
    without_handling: LeakageGroup | None = None
    state: MoneyState = "count_only"
    amount: int | None = None
    quote: str | None = None
    people: tuple[LeakageShare, ...] = ()


class LeakageSkill(Model):
    """One of the eighteen skills over the leads' calls: weak (1 or 2 of 5), in between and
    strong (4 or 5)."""

    key: str
    weak: int
    between: int
    strong: int


class LeakagePersonReason(Model):
    key: str
    leads: int
    amount: int | None = None
    figure: float | None = None


class LeakagePersonLine(Model):
    person_id: UUID
    # The leads they had in the period, and those something went wrong with while they had them.
    had: int
    leads: int
    amount: int | None = None
    # The strongest first, five at most.
    reasons: tuple[LeakagePersonReason, ...] = ()


class LeakageRecovery(Model):
    """Open leads that could still buy, valued only when past leads like them did."""

    state: MoneyState
    leads: int
    amount: int | None = None
    # Of past leads contacted again, and of those left alone, the percent who bought, and
    # what lies between. The amount is leads x gap in 100 x value.
    rate: float | None = None
    left_rate: float | None = None
    gap: float | None = None
    value: int | None = None


class LeakageWonBackPart(Model):
    key: Literal["follow_ups", "stalled", "objections", "other"]
    leads: int
    amount: int


class LeakageWonBack(Model):
    """Sales from leads that had been missed or quiet and were contacted again: what was
    really won in the period, not proof of the cause."""

    leads: int
    amount: int
    # Won back, but nobody typed what the sale was worth.
    no_amount: int = 0
    # The days these sales were made on.
    start: date
    end: date
    parts: tuple[LeakageWonBackPart, ...] = ()


class LeakageHours(Model):
    set: bool
    days: tuple[int, ...]
    start: str
    end: str
    days_off: tuple[date, ...] = ()


class LeakageBasis(Model):
    """What the amounts stand on, for "How we work this out"."""

    start: date
    end: date
    outcome_days: int
    leads: int
    paid: int
    not_paid: int
    no_result: int
    not_leads: int
    from_file: int
    calls: int
    calls_heard: int
    calls_rated: int
    # Leads with a result before any amount can show, and how many there are.
    need: int
    have: int
    hours: LeakageHours
    first_call_minutes: int
    first_call_set: bool
    grace_minutes: int
    quiet_days: int
    routine_tries: int | None = None
    value: int | None = None
    value_from: Literal["own", "typical"] | None = None
    value_deals: int = 0
    # The sales lie far apart: their lowest and highest; ``value`` is the middle one.
    value_low: int | None = Field(default=None, exclude_if=lambda v: v is None)
    value_high: int | None = Field(default=None, exclude_if=lambda v: v is None)
    # What the company set counts for good, however many sales it has.
    value_stays: bool = False
    # One sale is worth what the company earns on it, not the price of what it sold.
    value_earned: bool = False
    # More leads than one report reads: the newest were read.
    cut: bool = False


class LeakageSource(Model):
    """Where leads came from: how many were real leads, and how many bought."""

    key: str
    label: str
    leads: int
    not_leads: int
    paid: int


class LeakageReport(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    now: datetime
    can_manage: bool = False
    period: LeakagePeriod
    filters: LeakageFilters
    headline: LeakageHeadline
    categories: tuple[LeakageCategory, ...] = ()
    # The strongest first: amounts, then the reasons without one by their leads.
    reasons: tuple[LeakageReason, ...] = ()
    act_now: tuple[LeakageNow, ...] = ()
    objections: tuple[LeakageObjection, ...] = ()
    skills: tuple[LeakageSkill, ...] = ()
    people: tuple[LeakagePersonLine, ...] = ()
    sources: tuple[LeakageSource, ...] = ()
    recovery: LeakageRecovery | None = None
    won_back: LeakageWonBack | None = None
    basis: LeakageBasis


class LeakageLead(Model):
    """One lead as evidence: what happened, when, and how it ended."""

    lead_id: UUID
    name: str
    course: str | None = None
    source: str
    arrived_at: datetime
    # When the wait began to count: the enquiry, or the next opening time.
    counts_from: datetime | None = None
    person_id: UUID | None = None
    at: datetime | None = None
    figure: float | None = None
    # Its money counts under this reason.
    counted: bool = False
    result: Result
    result_at: datetime | None = None
    lost_reason: str | None = None
    amount: int | None = None
    # The call the reason was heard in, and the moment.
    submission_id: UUID | None = None
    quote: str | None = None
    start_ms: int | None = None
    end_ms: int | None = None


class LeakageLeads(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    key: str
    total: int
    leads: tuple[LeakageLead, ...] = ()
    people: tuple[LeakagePerson, ...] = ()
    next: int | None = None


class LeakageSettingsView(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    revision: int
    outcome_days: int
    grace_minutes: int
    quiet_days: int
    routine_tries: int | None = None
    typical_deal: int | None = None
    hours: LeakageHours
    can_manage: bool = False


OUTCOME_DAYS = (15, 30, 45, 60, 90)


class LeakageSettingsCommand(Command):
    """What an owner sets for the report; a field left out stays as it is."""

    expected_revision: int = Field(ge=0)
    outcome_days: int | None = None
    grace_minutes: int | None = Field(default=None, ge=15, le=480)
    quiet_days: int | None = Field(default=None, ge=2, le=60)
    # 0 clears the routine.
    routine_tries: int | None = Field(default=None, ge=0, le=20)
    typical_deal: int | None = Field(default=None, ge=0, le=100_000_000)
    days_off: tuple[date, ...] | None = Field(default=None, max_length=60)

    @field_validator("outcome_days")
    @classmethod
    def _outcome_days(cls, value: int | None) -> int | None:
        if value is not None and value not in OUTCOME_DAYS:
            raise ValueError("Pick 15, 30, 45, 60 or 90 days.")
        return value
