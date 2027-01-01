"""What the leakage report knows of one lead: its way from an enquiry to a sale, as facts.

Loaded once per report (``read``), judged by ``judge``, compared by ``engine``. Everything
here happened and was stored; nothing is guessed. What was never recorded is None or left
out, and the report counts how often that is."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime, time
from typing import Final, Literal
from uuid import UUID

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk.one_sale import Earns

# paid: the lead is Won. not_paid: it was closed without a sale. open: no result yet.
Result = Literal["paid", "not_paid", "open"]
# How the lead came: by itself (an ad, the website), typed in by hand, or in a file. Only
# the first says when somebody was waiting for a call.
Came = Literal["itself", "hand", "file"]

# Kept until a company sets its own: Monday to Saturday, 9:30 to 19:00, as the work hours
# form offers.
ASSUMED_HOURS: Final = work_hours.WorkHours(
    days=(0, 1, 2, 3, 4, 5), start=time(9, 30), end=time(19, 0), pause_leads=False
)


@dataclass(frozen=True, slots=True)
class Rules:
    """The company's own rules the report judges by."""

    hours: work_hours.WorkHours = ASSUMED_HOURS
    hours_set: bool = False
    first_call_minutes: int = 15
    first_call_set: bool = False
    # How long a new lead may wait for a salesperson.
    share_minutes: int = 15
    # How long a sale may take: every lead is judged after the same number of days.
    window_days: int = 45
    # A promised call this much later still counts as kept (work minutes).
    grace_minutes: int = 60
    # Days without any activity before an interested lead has gone quiet.
    quiet_days: int = 7
    # The company's follow-up routine: this many tries before giving up. None: not set.
    routine_tries: int | None = None
    typical_deal: int | None = None
    # What the company's last sales brought (``revenue.last_sales``), so that this report and
    # Home say the same of one sale. None: the sales among the leads that are read.
    sales: tuple[int, ...] | None = None
    # Whose money the amount of a sale is (``one_sale.Earns``). "part": one sale is worth what
    # the company earns on it, as it typed it; the amount of a Won lead may be the whole price.
    earns: Earns | None = None
    # The company has more leads than one report reads: the newest were read.
    cut: bool = False


@dataclass(frozen=True, slots=True)
class Try:
    """One call between somebody of the team and the lead."""

    at: datetime
    by: UUID | None
    out: bool = True
    # None: the phone never said how it went.
    answered: bool | None = False


@dataclass(frozen=True, slots=True)
class Promise:
    """A time agreed with the buyer. ``moved_at``: another time took its place first."""

    made_at: datetime
    due_at: datetime
    by: UUID | None = None
    moved_at: datetime | None = None


@dataclass(frozen=True, slots=True)
class Concern:
    """What a buyer held against buying, in one call."""

    key: str
    resolved: bool
    quote: str | None = None
    start_ms: int | None = None
    end_ms: int | None = None


@dataclass(frozen=True, slots=True)
class Heard:
    """One call the AI listened to: its skills (1 to 5, only those the call asked for) and
    what the buyer said. ``at`` is when the call began, as in its ``Try``."""

    at: datetime
    by: UUID | None
    submission_id: UUID | None = None
    skills: Mapping[str, int] = field(default_factory=dict)
    concerns: tuple[Concern, ...] = ()
    # A next step both sides agreed on.
    next_step: bool = False
    unanswered: tuple[str, ...] = ()
    prices: tuple[int, ...] = ()


@dataclass(frozen=True, slots=True)
class Ended:
    """A result that did not last: the lead was closed at ``at`` and was back, or ended
    another way, at ``until``. In between nobody owed it a call."""

    at: datetime
    until: datetime
    result: Result = "not_paid"
    reason: str | None = None


@dataclass(frozen=True, slots=True)
class LeadPath:
    lead_id: UUID
    # When the person asked (the period it counts in), and when it reached Sales XRay (when
    # somebody could first call).
    arrived_at: datetime
    filed_at: datetime
    source: str
    came: Came = "itself"
    course: str | None = None
    campaign: str | None = None
    # False: not a real lead (junk, a wrong number); out of every rate and amount.
    valid: bool = True
    result: Result = "open"
    result_at: datetime | None = None
    lost_reason: str | None = None
    amount: int | None = None
    # What it would bring, where that is known of this very lead (``worth``). None: as the
    # company's others.
    worth: int | None = None
    # The results before this one, in order.
    ended: tuple[Ended, ...] = ()
    # Who had the lead from when; None: nobody.
    owners: tuple[tuple[datetime, UUID | None], ...] = ()
    calls: tuple[Try, ...] = ()
    # Other contact by a person of the team: a WhatsApp message, an email.
    contacts: tuple[datetime, ...] = ()
    # The buyer wrote or called.
    from_buyer: tuple[datetime, ...] = ()
    promises: tuple[Promise, ...] = ()
    # Any other step planned for the lead: a task, a meeting (made at, due at).
    steps: tuple[tuple[datetime, datetime | None], ...] = ()
    # When the lead first showed interest (an interested stage, a booked meeting).
    warm_at: datetime | None = None
    heard: tuple[Heard, ...] = ()

    @property
    def first_owner(self) -> UUID | None:
        """Who got the lead first, before anything could go wrong with it."""
        return next((person for _, person in self.owners if person is not None), None)

    def owner_at(self, at: datetime) -> UUID | None:
        found: UUID | None = None
        for since, person in self.owners:
            if since > at:
                break
            found = person
        return found

    @property
    def owner(self) -> UUID | None:
        return self.owners[-1][1] if self.owners else None


@dataclass(frozen=True, slots=True)
class Finding:
    """One reason judged on one lead: it happened (``hit``) or it was done well. A reason
    that cannot be judged on a lead has no finding, and the lead is in neither group."""

    hit: bool
    # Who had the lead when it happened; None: nobody had it.
    person: UUID | None = None
    at: datetime | None = None
    # The number behind it: work minutes waited, days quiet, a skill's score.
    figure: float | None = None
    heard: Heard | None = None
    concern: Concern | None = None
