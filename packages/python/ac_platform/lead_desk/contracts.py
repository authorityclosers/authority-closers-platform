"""Lead Desk API shapes (schema lead-desk/1). Strict in, strict out."""

from __future__ import annotations

import re
from datetime import date, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import (
    AliasChoices,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_serializer,
    model_validator,
)

from ac_platform.lead_desk.vocabulary import Channel, ConnectedStage, Reason

MeetingMode = Literal["zoom", "google_meet", "phone", "in_person", "other"]
MoveVia = Literal["board", "sheet", "after_call", "table", "bulk", "meeting", "chat", "api"]
# How the seller knows they spoke to the lead, for a move that says a talk happened.
Contact = Literal["call", "reply", "seller_said"]

SCHEMA: Literal["lead-desk/1"] = "lead-desk/1"
# A deal amount or revenue target, in whole rupees (migration 0150's checks).
DEAL_AMOUNT_MAX = 1_000_000_000_000
# How many of a thing one lead may want, and the lines of a price list (worth.py).
PIECES_MAX = 1_000_000
PRICE_LINES_MAX = 8
# The phone setup checklist (UX study item 7), in the order the app shows it.
PHONE_CHECKS: tuple[str, ...] = (
    "calls",
    "recordings",
    "notifications",
    "recorder",
    "folder",
    "battery",
    "autostart",
    "testCall",
    "callLog",
)
# The history line that links a lead to a question asked from it (say/say.py): never shown.
SAY_ASK = "say_ask"
# A special price asked of the founder for this lead, and the answer (say/prices.py).
SPECIAL = "special"
_Short = Field(default=None, max_length=200)


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class Command(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


# ----- views -----------------------------------------------------------------


class CallsClosed(Model):
    """What a seller who may not call yet reads instead of Start calling (permission.py)."""

    words: str
    href: str
    label: str


PermitState = Literal["not_asked", "asked", "yes", "no", "stop"]


class RowPermit(Model):
    """A lead's phone call and WhatsApp states, and whether Start calling takes it."""

    call: PermitState
    whatsapp: PermitState
    may_call: bool


class PermitLine(Model):
    """One channel's answer on the lead's page: how, when, and who noted it."""

    state: PermitState
    how: str | None = None
    said_on: date | None = None
    noted_at: datetime | None = None
    by: str | None = None
    call_at: datetime | None = None


class LeadPermit(Model):
    call: PermitLine
    whatsapp: PermitLine
    # False after a no or a stop to calls: the page has no Call button.
    may_call: bool
    can_note: bool


class Me(Model):
    person_id: UUID
    name: str
    role: str
    can_manage: bool
    # Reads the team's leads, calls, reports and team page: managers, and Viewers, who
    # change nothing (Roles B).
    can_see_team: bool = False
    # Off: the lead rules give this seller no new leads; their open leads stay
    # with them (UX study item 8, 18 Oct). Managers set the same switch on Team.
    taking_leads: bool = True
    # Outside the workspace's work hours with the pause on: new leads wait until then.
    paused_until: datetime | None = None
    # A new seller who may not call yet. Left out of the JSON for everyone else.
    calls_closed: CallsClosed | None = Field(default=None, exclude_if=lambda v: v is None)
    # The owner switched "Ask before calling" on (permission.py); left out while off.
    asks_first: bool | None = Field(default=None, exclude_if=lambda v: v is None)


class Unanswered(Model):
    """A call of mine with no answer saved since: Leads pins "Finish: <lead> · called 4 min
    ago · How did it go?" until it is answered (competitor teardown #3)."""

    lead_id: UUID
    name: str
    called_at: datetime
    event_id: UUID
    # False: a Call-button dial the phone's call log hasn't shown, which may never have been
    # placed; the line says "dialled", not "called" (phone QA, 3 Nov 2026).
    phone_saw: bool = True


class TeamPool(Model):
    """The workspace's open leads, for a person with none of their own (owner, 25 Oct 2026:
    a member saw "No leads yet" while 382 waited): how many are open, how many have no
    owner, and whether this person takes new leads."""

    open: int
    unassigned: int
    may_take: bool


class Numbers(Model):
    """My calls between two moments, counted from the calls Recent Calls lists."""

    # Attempted: every call out.
    calls: int
    # Answered: talk time above 0.
    connected: int
    talk_seconds: int
    # Calls out to a lead past New at the time.
    follow_ups_done: int
    new_assigned: int
    # Attempted minus connected.
    not_connected: int = 0
    # Call-button dials' time away from the app: an estimate, never talk time.
    talk_estimated_seconds: int = 0
    # Calls out whose outcome the phone never told us (a Call-button dial its call log
    # never matched): neither connected nor not (owner and Dipak, 2 Nov 2026).
    unknown: int = 0
    # Of the talk time, the seconds the phone's own recordings measured.
    talk_recorded_seconds: int = 0
    # The rest of the work: notes written and messages sent on leads.
    notes: int = 0
    messages: int = 0


class Counts(Model):
    open: int
    new: int
    follow_up_due: int
    not_connected: int
    later_today: int
    unassigned: int | None
    # Calls more than an hour late (new leads included): the red badge.
    overdue: int = 0
    # Leads who called and weren't reached since (the Call back list).
    call_back: int = 0


# The colours a tag may have (tags.py): the app's own tints, never a raw colour.
TagColour = Literal["mint", "sky", "amber", "rose", "violet", "slate", "lime", "orange"]


class TagChip(Model):
    """A tag on a lead's row and page (migration 0165, tags.py)."""

    tag_id: UUID
    name: str
    colour: TagColour


class SlaSignal(Model):
    started_at: datetime
    elapsed_minutes: float
    target_minutes: int
    paused: bool
    computed_at: datetime
    refresh_at: datetime | None = None


ActivityKind = Literal["came_in", "call", "stage_change", "given_to"]


class ListName(Model):
    """The list a lead stands in when it is not Sales (purposes.py), in the company's words."""

    key: str
    name: str
    purpose: str
    # What one of its people is called: "creator", "printer".
    word: str


class ListLine(Model):
    """One of the company's lists: Sales first (every sales pipeline together, no key), then
    the others this person may open, with how many wait for an answer and how many are late."""

    key: str | None
    name: str
    purpose: str
    word: str
    leads: int
    waiting: int | None = Field(default=None, exclude_if=lambda v: v is None)
    late: int | None = Field(default=None, exclude_if=lambda v: v is None)


class LeadRow(Model):
    lead_id: UUID
    revision: int
    name: str
    company: str | None
    city: str | None
    language: str | None
    interest: str | None
    phone_last4: str | None
    # The whole number, when the organisation shows full numbers in lists (owner, 25 Oct
    # 2026: "Always show full phone numbers"); else only the last four digits.
    phone: str | None = None
    stage: str
    stage_label: str
    source: str
    source_label: str
    owner_person_id: UUID | None
    owner_name: str | None
    # The owner's photo, on every list and the lead's own page; None means initials, or the
    # character the app picks from owner_person_id.
    owner_photo_url: str | None = None
    why: str
    why_kind: Literal["due", "new", "retry", "later", "open", "closed", "waiting"]
    next_action_at: datetime | None
    created_at: datetime
    # When the person sent it, when its source said and it differs from created_at (0139):
    # "Sent 3 Oct, brought in today".
    received_at: datetime | None = None
    # The lead page's Timeline (owner, 16 Nov 2026: "when it was added to the platform, when
    # it was updated"): the last change to the lead and when its owner was given it.
    updated_at: datetime | None = None
    assigned_at: datetime | None = None
    connected_calls: int = 0
    buyer_intent_score: int | None = None
    re_enquiry_count: int = 0
    latest_source: str | None = None
    last_enquiry_at: datetime | None = None
    sla: SlaSignal | None = None
    attempts: int
    calls: int
    last_result: str | None
    last_result_label: str | None
    test_data: bool
    overdue: bool = False
    # The business's own stage (its key) the lead is in, when it has a stage list.
    step: str | None = None
    # The organisation's pipeline the lead is in (lead_desk/journey/pipelines.py).
    pipeline: str = "main"
    # Inbound or Cold, for the page (a Cold lead never pops up as new: ph1-16).
    side: Literal["inbound", "cold"] = "inbound"
    # They called and nobody picked up, and nobody has called them since
    # (Salestrail's missed-call queue): the newest such call and how many.
    missed_at: datetime | None = None
    missed_calls: int = 0
    # Lead OS (24 Oct 2026): the card's fields from the sales team's spec (section 8).
    stage_at: datetime | None = None
    group: Literal["active", "won", "lost", "junk"] = "active"
    outcome_reason: str | None = None
    outcome_reason_label: str | None = None
    last_contact_at: datetime | None = None
    next_action_note: str | None = None
    # An open lead past New with no follow-up set (spec section 6: every active lead
    # has a next action).
    no_next_action: bool = False
    # It has an email address: the card offers one-tap Email (never the address itself).
    has_email: bool = False
    # Archive and Bin (migration 0158, shelf.py): when it was archived or moved to the Bin.
    # Lists on the desk never hold either; a search and the Archived and Bin lists do.
    archived_at: datetime | None = None
    binned_at: datetime | None = None
    # The workspace's tags on this lead, in the workspace's order (migration 0165).
    tags: tuple[TagChip, ...] = ()
    last_activity_at: datetime | None = Field(default=None, exclude_if=lambda v: v is None)
    last_activity_kind: ActivityKind | None = Field(default=None, exclude_if=lambda v: v is None)
    owner_left: bool | None = Field(default=None, exclude_if=lambda v: v is None)
    # Only where the owner switched "Ask before calling" on (permission.py).
    permit: RowPermit | None = Field(default=None, exclude_if=lambda v: v is None)
    # Its list, when that is not Sales; and "contacted, no reply yet": it stands where a
    # letter puts it, and nothing has come from them (interest.py).
    list_: ListName | None = Field(
        default=None,
        validation_alias=AliasChoices("list", "list_"),
        serialization_alias="list",
        exclude_if=lambda v: v is None,
    )
    no_reply: bool = Field(default=False, exclude_if=lambda v: not v)


class MessageTemplate(Model):
    key: str
    label: str
    text: str


class ToCallToday(Model):
    """Today's work counting down (Leads redesign section 6, 30 Oct 2026: 20 → 19 → 18)."""

    # My open leads due by tonight, or new and never given a time, not called today.
    left: int
    # The leads I called today.
    called: int


class BreakView(Model):
    """A gap between a seller's calls inside the working day."""

    start: datetime
    end: datetime
    minutes: int
    # Inside a break the team set (lunch): not red.
    planned: bool
    # An edge is a call placed with the app's Call button, whose time is the seller's
    # time away from the app: the gap is approximate.
    approximate: bool


class SideEffort(Model):
    """Effort on Inbound or on Cold leads, measured apart (Dipak's table, 30 Oct 2026)."""

    # Calls out, those answered, and their talk time.
    attempted: int = 0
    connected: int = 0
    talk_seconds: int = 0
    # Call-button dials' time away from the app: an estimate, never talk time.
    talk_estimated_seconds: int = 0
    # Calls out whose outcome the phone never told us (a Call-button dial its call log
    # never matched): neither connected nor not (owner and Dipak, 2 Nov 2026).
    unknown: int = 0
    # Different leads called, and different leads spoken to.
    leads_attempted: int = 0
    reached: int = 0
    # Different leads moved to Interested, given a meeting, won.
    interested: int = 0
    meetings: int = 0
    # Different leads whose demo or meeting took place: moved to the company's stage for it.
    held: int = 0
    won: int = 0
    # Of the leads called, those moved to Interested or Won: whether the calling makes
    # real chances (Dipak: "Cold Leads Worked -> Interested").
    worked_interested: int = 0
    # Open leads still in the first stage, as Leads counts New leads and Unworked:
    # untouched enquiries (Inbound), unworked imports (Cold).
    backlog: int = 0
    # Leads open now or called in the period: contact coverage is leads_attempted over this.
    eligible: int = 0
    # Inbound only: median minutes from a lead arriving to its first call.
    first_call_minutes: int | None = None
    # What was missed. Now (Inbound only, what the Late list shows): open leads whose
    # follow-up time has passed. In the period: calls in that nobody took, and of those
    # leads, the ones nobody reached afterwards.
    late: int = 0
    missed_calls: int = 0
    not_called_back: int = 0
    # Today's connected calls on this side's leads with no recording yet: a screen that
    # shows one side counts that side's (owner, 4 Nov 2026, #174 #175: Home's Inbound
    # said 0 tried beside "11 connected calls without a recording", all 11 on Cold).
    missing_recordings: int = 0


class SellerEffort(Model):
    person_id: UUID
    name: str
    inbound: SideEffort
    cold: SideEffort
    # The three longest gaps between their calls in the period, longest first, and all
    # the time between calls outside set breaks.
    breaks: tuple[BreakView, ...] = ()
    unplanned_break_minutes: int = 0
    # Today: their first call's start and their last call's end.
    first_call_at: datetime | None = None
    last_call_at: datetime | None = None
    # Open tasks past their time, now: the count Tasks' Overdue shows.
    tasks_late: int = 0
    # Today's connected lead calls with no recording yet.
    missing_recordings: int = 0
    # In the period: calls out to a lead past New, as Home counts them, and what their Won
    # leads were worth in whole rupees, as revenue credits them (teardown #18).
    follow_ups_done: int = 0
    won_amount: int = 0
    # Their photo; None means initials (owner, 15 Nov 2026: Home's team faces show
    # each seller's own photo, so he can see at a glance who has worked).
    photo_url: str | None = None


class Effort(Model):
    """The Performance engine (Leads redesign section 6; owner, 30 Oct 2026: "a great
    API"): each seller's work done, what they missed and their breaks, Inbound and Cold
    apart, over today, 7 or 30 days, India time."""

    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    days: int
    start: datetime
    end: datetime
    # Every seller (owners and admins), or the viewer's own.
    team: bool
    sellers: tuple[SellerEffort, ...]
    inbound: SideEffort
    cold: SideEffort
    missing_recordings: int = 0
    # The company's own name for the stage after the demo or meeting ("Demo Done").
    held_label: str | None = None


class SideCounts(Model):
    """A side's Home cards (handoff items 08-11), each the count of the Leads list it
    opens: To Call in the first stage (New Lead or Unworked), the Open Leads stage,
    follow-ups due today, and the owner's Interested and meeting-done stages."""

    new: int
    open_leads: int
    follow_ups_today: int
    interested: int = 0
    meetings_held: int = 0


class SideDay(Model):
    """One side of my day, Inbound or Cold (Dipak's Home, 31 Oct 2026)."""

    counts: SideCounts
    numbers: Numbers
    numbers_week: Numbers
    numbers_month: Numbers
    to_call_today: ToCallToday
    # The next lead to call on this side: a follow-up promised for today first, then
    # fresh enquiries, then the older backlog (handoff p.12's priority rule).
    next_lead: LeadRow | None = None
    # The next two planned follow-ups from now.
    upcoming: tuple[LeadRow, ...] = ()
    # The owner's stage keys the cards open: the first stage, and Open Leads (or the
    # follow-up kind's stage on a list not yet on the nine).
    new_key: str | None = None
    open_key: str | None = None
    # The stage for keen leads and the one after the demo or meeting, by the company's own
    # names; None where its list has no such stage.
    interested_key: str | None = None
    interested_label: str | None = None
    held_key: str | None = None
    held_label: str | None = None


class Badge(Model):
    """The Leads tab's badge and the phone's icon count: what is due for me now."""

    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    overdue: int
    to_call: int
    generated_at: datetime
    older: int | None = Field(default=None, exclude_if=lambda v: v is None)


class Desk(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    # The organisation's own lists from files' Source columns, for the source filter (ph1-18).
    file_sources: tuple[str, ...] = ()
    me: Me
    numbers: Numbers
    counts: Counts
    queue: tuple[LeadRow, ...]
    call_mode: Literal["simulated", "phone"]
    sandbox: bool
    generated_at: datetime
    # The next few days, after today ("Coming up").
    upcoming: tuple[LeadRow, ...] = ()
    templates: tuple[MessageTemplate, ...] = ()
    # Missed calls from my leads, newest first, until someone calls them back.
    call_back: tuple[LeadRow, ...] = ()
    # Home's zero states (owner, 25 Oct 2026: "show the next useful data, the last days
    # or weeks"): yesterday's numbers and the last seven days', today's included.
    numbers_yesterday: Numbers | None = None
    numbers_week: Numbers | None = None
    # This calendar month so far (Analyse yourself, 28 Oct 2026 meeting).
    numbers_month: Numbers | None = None
    # The workspace's open leads beside mine, for a member with none assigned.
    team_pool: TeamPool | None = None
    # Today's work counting down, and my three longest breaks today, longest first.
    to_call_today: ToCallToday | None = None
    breaks: tuple[BreakView, ...] = ()
    # Each side of my day ("inbound", "cold"), so Home's Inbound | Cold selector switches
    # with no new read.
    sides: dict[str, SideDay] | None = None
    # My calls of the last hours that nobody has answered yet, newest first, one per lead.
    unanswered: tuple[Unanswered, ...] = ()
    # The Leads badge, counted as GET /badge counts it (the whole day's desk only), so the
    # Leads page hands the badge the same number (#9 option A).
    badge: Badge | None = None
    older: int | None = Field(default=None, exclude_if=lambda v: v is None)
    # Sales and the lists beside it; empty while every list is Sales.
    lists: tuple[ListLine, ...] = Field(default=(), exclude_if=lambda v: not v)


# Leads sorted and filtered on the server, so a long list sorts as a whole, not
# one page at a time (owner, 24 Oct 2026).
LeadSort = Literal["next_action", "last_contact", "name", "created"]
LeadDue = Literal["late", "today", "week", "none"]
# "no_reply": contacted, still open, and nothing has come from them (interest.py).
LeadSince = Literal["today", "week", "month", "never", "no_reply"]
# "history": old leads brought in as history, which no other filter lists (2 Nov 2026).
# "yesterday": the business's day before today (owner, 16 Nov 2026: a date filter beside the
# stages, by when each lead came in).
LeadMade = Literal["today", "yesterday", "week", "month", "this_month", "last_month", "history"]
WorkDay = Literal["today", "yesterday", "week", "recent"]


class CallReportState(Model):
    """A call row's report (after-call spec, 11 Dec 2026): ``id`` is the call
    (submission) the report opens by, null with no recording; ``state`` is ``ready``,
    ``reading``, ``short``, ``no_recording`` or ``none``; ``eta_s`` the seconds left while
    ``reading``."""

    id: UUID | None
    state: Literal["ready", "reading", "short", "no_recording", "none"]
    eta_s: int | None = None


class ActivityItem(Model):
    """One thing a seller did on a lead: a call, its outcome, a note, a stage move, a
    meeting or a message."""

    event_id: UUID
    lead_id: UUID
    lead_name: str
    stage_label: str | None
    event: LeadEventView
    # The lead's side, inbound or cold: Calls filters one side's calls by it.
    side: str | None = None
    # A talked call's report, so its row opens it in one tap (calls only; else null).
    report: CallReportState | None = None
    # The lead's list, when that is not Sales.
    list_: ListName | None = Field(
        default=None,
        validation_alias=AliasChoices("list", "list_"),
        serialization_alias="list",
        exclude_if=lambda v: v is None,
    )


class ActivityPage(Model):
    """A seller's own work, newest first (My work)."""

    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    items: tuple[ActivityItem, ...]
    # The next page's upper bound, when there is more.
    next_before: datetime | None
    # How many of each kind in the whole window: "12 calls, 3 notes".
    counts: dict[str, int] = Field(default_factory=dict)

    today_counts: dict[str, int] = Field(default_factory=dict)
    week_counts: dict[str, int] = Field(default_factory=dict)
    last_active_at: datetime | None = None
    last_call_at: datetime | None = None
    timezone: str = "Asia/Kolkata"


class StageWorth(Model):
    leads: int
    amount: int


class LeadPage(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    leads: tuple[LeadRow, ...]
    total: int
    next_offset: int | None
    # Leads per stage for the same people, search and test filter, every stage
    # at once: the Leads page's stage tabs show real counts (owner, 22 Oct 2026).
    stage_counts: dict[str, int] = Field(default_factory=dict)
    # Each of the owner's stages' count before the stage pick, on a side's first page.
    step_counts: dict[str, int] = Field(default_factory=dict)
    # Owners and admins on the team's list: leads per seller ("none": nobody's) for the
    # same filters, without the seller picked, for the per-seller chips (25 Oct 2026).
    owner_counts: dict[str, int] = Field(default_factory=dict)
    # Each work view's count ("to_call", "follow_ups", "interested", "all") for the same
    # filters, on a side's first page: the work views' tabs (competitor teardown #9).
    view_counts: dict[str, int] = Field(default_factory=dict)
    # ``worth=1``: in each open stage, the leads with a figure of their own (worth.py) and what
    # those may bring together. Every other lead counts as the usual sale.
    stage_worth: dict[str, StageWorth] | None = Field(default=None, exclude_if=lambda v: v is None)
    older: int | None = Field(default=None, exclude_if=lambda v: v is None)
    age_counts: dict[str, int] | None = Field(default=None, exclude_if=lambda v: v is None)
    older_after_days: int | Literal["never"] | None = Field(
        default=None, exclude_if=lambda v: v is None
    )


class DayCount(Model):
    # The business's day (India time) and the leads that came in on it.
    day: date
    count: int


class LeadsPerDay(Model):
    """Leads that came in each day, by when the person sent them (owner, 16 Nov 2026: "when
    did this lead actually generate?"); owners and managers only."""

    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    days: tuple[DayCount, ...]
    total: int


class BulkDone(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    done: int
    # Gone, not on this desk, already there, or a stage that lead's pipeline lacks.
    skipped: int
    words: str


class LeadMatch(Model):
    """Whether a number is already a lead, for Add lead while typing (22 Oct 2026). A
    manager, or the lead's own owner, gets the lead; a seller learns only that a teammate
    has it (Add lead refuses that number anyway)."""

    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    found: bool
    lead_id: UUID | None = None
    name: str | None = None
    stage_label: str | None = None
    owner_name: str | None = None
    yours: bool = False


class LeadsDeleted(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    deleted: int
    lead_ids: tuple[UUID, ...]
    # Asked for but not in this workspace (deleted already, or never here).
    not_found: int


class BulkFailure(Model):
    reason: str
    count: int


class BulkJob(Model):
    """One bulk change (bulk_jobs.py): what was asked, what changed, and whether it can still
    be undone. ``lead_ids``: the leads that changed, in the order asked."""

    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    job_id: UUID
    action: str
    selection: Literal["ids", "filter"]
    selected: int
    changed: int
    unchanged: int
    not_found: int
    failed: tuple[BulkFailure, ...] = ()
    lead_ids: tuple[UUID, ...] = ()
    words: str
    by_person_id: UUID | None = None
    at: datetime
    undo_until: datetime
    undoable: bool
    undone_at: datetime | None = None
    # Leads given out by a rule that were all one seller's: whose they were.
    from_person_id: UUID | None = None
    # Undone: how many went back.
    restored: int | None = None


class BulkJobs(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    jobs: tuple[BulkJob, ...]


class BulkUndone(Model):
    """An undone bulk change: the leads put back, and the ones changed since (left as they
    are)."""

    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    job_id: UUID
    restored: int
    skipped: int


class LoadCounts(Model):
    """Open leads on one side, late, due today, untouched for 7 days, and per desk stage
    (load.py)."""

    open: int
    late: int
    due_today: int
    untouched_7d: int
    by_stage: dict[str, int]


class SellerLoad(Model):
    person_id: UUID
    name: str
    # Their role here; None: someone who holds leads but no longer works them.
    role: str | None
    takes_new_leads: bool
    # Their open-lead limit (Inbound); None: no limit.
    max_open: int | None
    load: LoadCounts


class SellerLoads(Model):
    """Each seller's load for the assign sheet and "By seller" (load.py): the sellers plus
    ``unassigned`` add up to ``totals``."""

    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    side: Literal["inbound", "cold"]
    generated_at: datetime
    sellers: tuple[SellerLoad, ...]
    unassigned: LoadCounts
    totals: LoadCounts


class LeadsShelved(Model):
    """Archive, Bin or Restore (shelf.py): the leads that moved, in the order asked, the
    ones already where they were asked to go, and ones not here (or not yours)."""

    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    action: Literal["archive", "bin", "restore_archive", "restore_bin"]
    changed: int
    unchanged: int
    not_found: int
    lead_ids: tuple[UUID, ...]


class FieldValue(Model):
    label: str
    value: str


class MoneyLine(Model):
    """What happened to the money a customer owes, on one line of their history: "added",
    "changed", "paid", "undone", "promised", "removed", "back", "reminded", "same" or "another"
    (money/book.py)."""

    did: str
    amount: int | float | None = None  # rupees
    day: date | None = None


class SpecialLine(Model):
    """A special price for this lead, on one line of its history: "asked", "yes", "other",
    "no", "ended" or "back" (say/prices.py). Whole rupees for one piece."""

    did: str
    pieces: int | None = None
    each: int | None = None
    name: str | None = None
    until: date | None = None


class SaleLine(Model):
    """What happened to what a lead buys, on one line of its history: "wants", "wants_none",
    "offered", "link", "link_off", "paid", "back" or "other", money in another currency
    (products/line.py)."""

    did: str
    words: str | None = None
    amount: int | None = None  # whole rupees


class WantView(Model):
    """One product a lead wants, with what it costs today (products/wants.py)."""

    # None: the product is no longer among the company's.
    product_id: str | None
    name: str
    version_id: str | None = None
    version: str | None = None
    pieces: int
    each: int | None = None
    amount: int | None = None
    # The price was given by a person, not read from the price list.
    by_hand: bool = False
    picture: UUID | None = None
    selling: bool = True


class SamePayment(Model):
    """A payment by link and a typed one of the same amount: one, or two? (money/same.py)."""

    pay_id: str
    amount: int | float  # rupees
    typed_at: datetime
    link_at: datetime


class SameRefund(Model):
    """A refund Razorpay told of after a person had written money given back: the same money?
    Rupees; ``written``: what they wrote (razorpay/twice.py)."""

    refund_id: str
    amount: int | float
    at: datetime
    written: int | float


class OtherMoney(Model):
    """What came by a link in another currency: shown, and counted nowhere."""

    amount: str  # "USD 25.00"
    back: bool = False


class PayLinkView(Model):
    """One payment link of the company's own Razorpay (razorpay/links.py)."""

    link_id: str
    url: str
    amount: int
    words: str
    state: Literal["open", "part", "paid", "back", "ended"]
    paid: int = 0
    back: int = 0
    made_at: datetime | None = None
    paid_at: datetime | None = None
    ends_at: datetime | None = None
    # Made with test keys: no real money.
    test: bool = False
    by_name: str | None = None
    other: tuple[OtherMoney, ...] = ()


class NamedView(Model):
    """A buyer's name, or logo, on a picture of the product (products/offers.py)."""

    name_id: str
    product_id: str
    product: str
    # Which of its pictures: "Hindi".
    label: str = ""
    # None: a logo.
    text: str | None = None
    at: datetime | None = None
    by_name: str | None = None
    # An offer shows it: it stays.
    used: bool = False


class OfferView(Model):
    """One offer as it was made: its price and its words never change after that."""

    offer_id: str
    product_id: str
    product: str
    version_id: str | None = None
    version: str | None = None
    language: str | None = None
    languages: tuple[str, ...] = ()
    buyer: str
    company: str = ""
    pieces: int
    each: int
    total: int
    # To pay first, where the company asks for a part.
    first: int | None = None
    includes: str = ""
    last_order: date | None = None
    delivery: date | None = None
    until: date
    ended: bool
    name_id: str | None = None
    # How to pay: the company's own link, else its UPI address.
    pay_url: str | None = None
    upi: str | None = None
    payee: str | None = None
    made_at: datetime | None = None
    by_name: str | None = None
    sent_at: datetime | None = None


class LeadSales(Model):
    """What a lead wants to buy and how it pays; there only where the company has products
    or its own Razorpay."""

    products: bool
    pay: bool
    # A product of theirs has its part for offers filled in, or a picture for a buyer's name.
    can_offer: bool = False
    can_name: bool = False
    names: tuple[NamedView, ...] = ()
    offers: tuple[OfferView, ...] = ()
    wants: tuple[WantView, ...] = ()
    # None while one of them has no price.
    total: int | None = None
    links: tuple[PayLinkView, ...] = ()
    # Asked beside what is left to pay, until somebody answers.
    same: tuple[SamePayment, ...] = ()
    same_refunds: tuple[SameRefund, ...] = ()


class StopLine(Model):
    """What one line of the history says about messages to them (stop_line.py)."""

    did: Literal["stopped", "stopped_offers", "yes_again", "not_a_stop"]
    channel: str | None = None  # "WhatsApp"; None: an old line that doesn't say it
    # They said it on another channel, and it holds here too.
    said_on: str | None = None
    # A teammate wrote it down for them, with how they said it.
    noted: bool = False
    how: str | None = None
    # Only what is automatic stopped: a person may still write.
    auto_only: bool = False


class PriceView(Model):
    """What was said about a price: "none", "budget", "quoted" or "removed" (taken off the
    lead), with whole rupees, or the words typed instead."""

    said: str
    amount: int | None = None
    words: str | None = None


class LeadPrice(PriceView):
    """The price that stands on a lead, with who gave it and when. Talk, never revenue."""

    at: datetime
    by_person_id: UUID | None = None
    by_name: str | None = None
    by_photo_url: str | None = None


class LeadWorth(Model):
    """What an open lead may bring, by the one rule (worth.py). Always an estimate, never
    revenue. ``by``: "set" by a person, "quoted" to the lead, "file", "pieces" times the
    company's price for so many, its "kind" of sale, or the "usual" sale; None: not known."""

    amount: int | None
    by: Literal["set", "quoted", "file", "pieces", "kind", "usual"] | None
    pieces: int | None = None
    pieces_from: Literal["person", "form"] | None = None
    each: int | None = None
    # The usual sale of a company whose sales lie far apart: its lowest and its highest.
    low: int | None = None
    high: int | None = None
    # The company has a price for each number of pieces: the lead may take a number.
    by_pieces: bool = False


class WorthSaid(Model):
    """What a history line says a lead may bring; neither: it was taken off."""

    amount: int | None = None
    pieces: int | None = None


class RefundView(Model):
    """Money given back on a sale: how much, and what is left of it (0: the sale is undone)."""

    amount: int | None = None
    left: int = 0


class LeadEventView(Model):
    # A call's report on the lead page (``GET /leads/{id}?include_report=1`` only): the same
    # ``{id, state, eta_s}`` as an Activity call item. Left out of the JSON while null, so
    # every other reader of an event sees exactly what it did.
    report: CallReportState | None = None
    kind: str
    at: datetime
    actor_name: str | None
    # Who did it, for their avatar: the photo when they have one, else their initials.
    actor_person_id: UUID | None = None
    actor_photo_url: str | None = None
    stage: str | None = None
    stage_label: str | None = None
    reason: str | None = None
    reason_label: str | None = None
    connected: bool | None = None
    note: str | None = None
    next_action_at: datetime | None = None
    owner_name: str | None = None
    previous_owner_name: str | None = None
    allocation_reason: str | None = None
    source_label: str | None = None
    source_answers: tuple[FieldValue, ...] = ()
    attribution: dict[str, str] = Field(default_factory=dict)
    submission_id: UUID | None = None
    simulated: bool | None = None
    recording: bool | None = None
    duration_seconds: int | None = None
    # A Call-button dial: its seconds are the time away from the app, never talk time, so
    # the lead's history says "dialled", not "called · 7s" (seller Flow 1, F2, 13 Nov 2026).
    estimated: bool | None = None
    changed: tuple[str, ...] | None = None
    # Archive and Bin (shelf.py): "archive", "bin", "restore_archive" or "restore_bin" on an
    # edited event; its words are in allocation_reason.
    shelf: str | None = None
    channel: str | None = None
    template_label: str | None = None
    # A call the seller's phone logged by itself (UX study item 5): "phone", and
    # which way it went (outgoing, incoming, missed, rejected or blocked).
    via: str | None = None
    direction: str | None = None
    # via "call": a lead field the call's data filled in by itself (owner, 25 Oct 2026),
    # and the fact that filled it, for its one-tap undo (POST /v1/sales-xray/call-data/
    # objects/{id}/undo-fill, while the lead's facts say can_undo).
    fill_object_id: UUID | None = None
    # A call the phone logged: its id, so its own seller can mark it private
    # (Salestrail's untracked calls); private ones are shown to that seller only.
    event_id: UUID | None = None
    can_hide: bool = False
    private: bool = False
    # "Called by mistake": on the history for everyone, counted nowhere but the Calls
    # report's own column. Left out of the JSON while false.
    mistake: bool = False
    # A call on My work and Calls, as Home counts it (owner and Dipak, 2 Nov 2026):
    # connected, not_connected, or unknown when the phone never said how a Call-button
    # dial went; and where its seconds came from: call_log (the phone's call history)
    # or recording (the phone's recording of it).
    outcome: str | None = None
    seconds_from: str | None = None
    app_call_id: UUID | None = None
    confirmation: str | None = None
    ring_seconds: int | None = None
    raw_type: int | None = None
    # A stage move (Lead OS): from where, how (move, close, reopen, reclassify), who or
    # what made it (seller, ai_suggestion, rule, import, merge, capture), and the Lost or
    # Junk reason. A call that moved the lead carries these too.
    action: str | None = None
    from_label: str | None = None
    move_source: str | None = None
    # Something they did elsewhere, told by an app: "pay_click" (interest.py).
    signal: str | None = Field(default=None, exclude_if=lambda v: v is None)
    outcome_reason: str | None = None
    outcome_reason_label: str | None = None
    # A move to Won: what the deal was worth, in whole rupees, as that move said.
    amount: int | None = None
    # A price that came up: with an after-call answer, or added or corrected later
    # (price_talk.py). Left out of the JSON while there is none.
    price: PriceView | None = None
    # Money they owe: put in, paid, promised. Left out of the JSON while there is none.
    money: MoneyLine | None = None
    # A product they want, an offer, a payment link. Left out of the JSON while there is none.
    sale: SaleLine | None = None
    # A special price asked of the founder. Left out of the JSON while there is none.
    special: SpecialLine | None = Field(default=None, exclude_if=lambda v: v is None)
    # A line that says what the lead may bring, or that money of its sale was given back.
    worth: WorthSaid | None = Field(default=None, exclude_if=lambda v: v is None)
    refund: RefundView | None = Field(default=None, exclude_if=lambda v: v is None)
    # They asked us to stop, said yes again, or a teammate tapped "Not a stop". Left out of the
    # JSON while there is none.
    stop: StopLine | None = None
    # A meeting's history: scheduled, rescheduled, done, missed or cancelled.
    meeting_action: str | None = None
    starts_at: datetime | None = None
    from_starts_at: datetime | None = None
    mode_label: str | None = None
    # A task's history (work-memory engine): created, changed, snoozed, done, undone,
    # cancelled, reassigned, rolled over, or superseded by a later change.
    task_id: UUID | None = None
    task_action: str | None = None
    task_kind: str | None = None
    due_at: datetime | None = None
    # A change an AI app or an API key made (docs/product/ai-writes.md): which one
    # ("ChatGPT", "API key sxk_live_ab12"), its change id, and whether this viewer may
    # still undo it (7 days; the person who made it, the lead's owner or a manager).
    app_label: str | None = None
    change_id: UUID | None = None
    can_undo: bool = False
    # An after-call answer its seller undid (store.undo_result): its line stays in the
    # story, and it counts nowhere else (phone QA ph2-37, 1 Nov 2026).
    answer_undone: bool = False
    # A repeat enquiry that brought a Cold lead back to Inbound (teardown #23).
    to_inbound: bool = False
    # The outreach touch this line is (v1.95, outreach.py): who sent it, what, its delivery
    # state and the reply that answered it. None for every other line.
    touch: TouchView | None = None

    @model_serializer(mode="wrap")
    def _report_only_when_asked(self, handler: Any) -> dict[str, Any]:
        out: dict[str, Any] = handler(self)
        if out.get("report") is None:
            out.pop("report", None)
        if not out.get("mistake"):
            out.pop("mistake", None)
        if out.get("price") is None:
            out.pop("price", None)
        if out.get("money") is None:
            out.pop("money", None)
        if out.get("sale") is None:
            out.pop("sale", None)
        if out.get("stop") is None:
            out.pop("stop", None)
        return out


class RepOption(Model):
    person_id: UUID
    name: str
    open_leads: int
    available: bool
    on_leave: bool = False
    # Their photo; None means their character, picked from person_id.
    photo_url: str | None = None


class StageSuggestion(Model):
    """Where the lead's last call says it got to (call facts), when that is further
    than its stage. Offered with one tap; a person confirms it."""

    step: str
    label: str
    kind: str
    why: str
    at: datetime


class ReasonOption(Model):
    key: str
    label: str


class MoveOption(Model):
    """One stage this lead may go to now: what the server needs (``needs``) and what
    the sheet also offers (``asks``), with the reasons for Lost and Junk."""

    step: str
    label: str
    kind: str
    milestone: str
    group: Literal["active", "won", "lost", "junk"]
    action: Literal["move", "close", "reopen", "reclassify"]
    needs: tuple[str, ...]
    asks: tuple[str, ...]
    reasons: tuple[ReasonOption, ...] = ()


class MeetingView(Model):
    meeting_id: UUID
    revision: int
    status: Literal["scheduled", "done", "missed", "cancelled"]
    starts_at: datetime
    duration_minutes: int
    mode: MeetingMode
    mode_label: str
    link: str | None
    location: str | None
    agenda: str | None
    outcome_note: str | None
    host_person_id: UUID | None
    host_name: str | None = None


class BoardColumn(Model):
    step: str
    label: str
    kind: str
    milestone: str
    count: int
    overdue: int
    no_next: int
    cards: tuple[LeadRow, ...]
    next_cursor: str | None = None
    rot_hours: int | None = None
    # Where a lead in this column may go, for this person: the board lights these
    # up while a card is dragged, and the stage sheet asks only what each needs.
    moves: tuple[MoveOption, ...] = ()


class BoardGroup(Model):
    group: Literal["active", "won", "lost", "junk"]
    label: str
    count: int
    columns: tuple[BoardColumn, ...]


class Board(Model):
    """The pipeline board (Lead OS): every live stage as a column, grouped Active, Won,
    Lost and Junk. Each lead is in exactly one column."""

    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    pipeline: str
    version: int
    total: int
    groups: tuple[BoardGroup, ...]
    generated_at: datetime
    older: int | None = Field(default=None, exclude_if=lambda v: v is None)


class StageCount(Model):
    step: str
    label: str
    kind: str
    group: Literal["active", "won", "lost", "junk"]
    count: int


class ConversionView(Model):
    key: str
    label: str
    entered: int
    passed: int
    rate: float | None


class ReasonCount(Model):
    label: str
    count: int


class GroupRow(Model):
    """One seller's or one source's pipeline numbers (counts of leads)."""

    key: str
    label: str
    leads: int
    active: int
    overdue: int
    no_next: int
    created: int
    connected: int
    junk: int
    won: int
    meetings: int
    connect_rate: float | None
    junk_rate: float | None
    first_response_minutes: int | None
    # Leads that reached Interested or later (owner Analytics, 2 Nov 2026).
    interested: int = 0
    # A seller's own calls in the period: all, the ones that connected, their talk time.
    calls: int = 0
    connected_calls: int = 0
    talk_seconds: int = 0


class CampaignRow(GroupRow):
    """One campaign's numbers: a Meta campaign, a website campaign, a file or a form."""

    source: str
    status: Literal["live", "paused", "ended"]
    # Every lead in it is an old lead brought in as history.
    history: bool
    last_lead_at: datetime | None


class CampaignStatusCommand(Model):
    key: str = Field(min_length=1, max_length=140)
    status: Literal["live", "paused", "ended"]
    expected_revision: int = Field(ge=0)


class CampaignStatusSaved(Model):
    key: str
    status: Literal["live", "paused", "ended"]
    # The Lead Desk settings' new revision, for the next change.
    revision: int


class PipelineReport(Model):
    """The pipeline's numbers (Lead OS; spec section 9): each lead counted once. Counts
    only, never money."""

    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    pipeline: str
    days: int
    generated_at: datetime
    total: int
    # Fewer leads than this and the page says the numbers will come.
    enough: bool
    groups: dict[str, int]
    stages: tuple[StageCount, ...]
    first_connect: ConversionView
    first_connect_minutes: int | None
    conversions: tuple[ConversionView, ...]
    show_rate: float | None
    lost_now: tuple[ReasonCount, ...]
    lost_moves: tuple[ReasonCount, ...]
    junk_now: int
    junk_moves: int
    overdue: int
    no_next: int
    sellers: tuple[GroupRow, ...]
    sources: tuple[GroupRow, ...]
    # Sellers see their own leads' numbers; owners and admins the team's.
    mine: bool
    # Old leads brought in as history counted here: only All time (days 0) counts them.
    history_leads: int = 0
    campaigns: tuple[CampaignRow, ...] = ()
    # The most common places leads typed, and how many typed cities name no known place.
    cities: tuple[ReasonCount, ...] = ()
    cities_unplaced: int = 0
    # The Lead Desk settings' revision, for setting a campaign's status.
    revision: int = 0


class StageChoice(Model):
    """One of the business's own stages a seller can pick after a call that connected."""

    key: str
    label: str
    kind: str
    meaning: str


TaskKind = Literal["call_back", "whatsapp", "email", "send_file", "meeting", "other"]
# "assistant": sent from ChatGPT, Claude, an API key or the CLI (docs/product/ai-writes.md).
TaskSource = Literal["seller", "after_call", "note", "message", "commitment", "assistant", "rule"]
# How long a change an AI app made can be undone (owner order, 25 Oct 2026).
APP_CHANGE_UNDO_DAYS = 7
TaskSnoozeChoice = Literal["15m", "1h", "evening", "tomorrow", "week"]
TaskBucket = Literal["overdue", "today", "upcoming"]


class TaskView(Model):
    """A task as it stands (work-memory engine, migration 0129)."""

    task_id: UUID
    # Both empty for a task of your own, on no lead (migration 0147).
    lead_id: UUID | None
    lead_name: str | None
    kind: TaskKind
    title: str
    note: str | None
    starts_at: datetime
    ends_at: datetime | None
    location: str | None
    status: Literal["open", "done", "cancelled"]
    done_at: datetime | None
    original_due_at: datetime
    snoozes: int
    rollovers: int
    source: str
    revision: int
    owner_person_id: UUID | None
    # Open and a minute past its due.
    overdue: bool
    # Overdue, today or upcoming, for an open task.
    bucket: TaskBucket | None
    # Who wrote it (a person; None for the app's own), for their avatar.
    created_by_person_id: UUID | None = None
    created_by_photo_url: str | None = None
    # Whose task it is, by name: "for Priya" on a row that isn't the viewer's own
    # (owner bugs 218-219, 15 Nov 2026).
    owner_name: str | None = None
    # Who gave it, by name: "from Asha" on a task somebody else wrote for its owner.
    created_by_name: str | None = None
    # Its lead's side, Inbound or Cold (migration 0146), for Home's type tag; None for a
    # task of your own.
    lead_side: Literal["inbound", "cold"] | None = None


class TaskList(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    tasks: tuple[TaskView, ...]
    counts: dict[str, int] = Field(default_factory=dict)


TargetMetric = Literal["calls", "connects", "follow_ups", "meetings"]
TargetPeriod = Literal["day", "week"]


class TargetLine(Model):
    """One target: a metric over a day or a week (team engine, migration 0130)."""

    metric: TargetMetric
    period: TargetPeriod
    value: int = Field(ge=0, le=10000)


class MetricProgressView(Model):
    """Done against a target, the pace by now, and whether behind (and by how many)."""

    metric: TargetMetric
    period: TargetPeriod
    target: int
    done: int
    pace: float
    expected: float
    behind: bool
    short: int


class SellerTargets(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    person_id: UUID
    targets: tuple[TargetLine, ...]
    progress: tuple[MetricProgressView, ...]


class TeamTargets(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    sellers: tuple[SellerTargets, ...]


class TargetsCommand(Command):
    """An owner or manager sets a seller's targets, from today or a later day; a value of 0
    removes that target."""

    command_id: UUID
    person_id: UUID
    effective_from: date | None = None
    targets: tuple[TargetLine, ...] = Field(min_length=1, max_length=8)


class TeamTargetsCommand(Command):
    """An owner or manager sets the same targets for several sellers, from today; a value
    of 0 removes that target."""

    command_id: UUID
    person_ids: tuple[UUID, ...] = Field(min_length=1, max_length=200)
    targets: tuple[TargetLine, ...] = Field(min_length=1, max_length=8)


class MyDayItem(Model):
    """One thing to do now, ranked, with why in words (team engine, section 4)."""

    lead_id: UUID
    lead_name: str
    task_id: UUID | None = None
    due_at: datetime | None = None
    score: float
    because: tuple[str, ...]
    # The lead's list, when that is not Sales.
    list_: ListName | None = Field(
        default=None,
        validation_alias=AliasChoices("list", "list_"),
        serialization_alias="list",
        exclude_if=lambda v: v is None,
    )


class UpcomingItem(Model):
    lead_id: UUID
    lead_name: str
    at: datetime
    what: str


class TouchedItem(Model):
    lead_id: UUID
    lead_name: str
    at: datetime
    outcome: str | None = None


class MyDayFallback(Model):
    """When nothing is due and nothing is done today: what is next, this week's numbers
    beside last week's (no zeros), and the leads touched most recently."""

    next_up: tuple[UpcomingItem, ...] = ()
    week: dict[str, int] = Field(default_factory=dict)
    last_week: dict[str, int] = Field(default_factory=dict)
    recent: tuple[TouchedItem, ...] = ()


class MyDayView(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    person_id: UUID
    do_now: tuple[MyDayItem, ...]
    # Today's numbers worth showing: none that is zero, unless a target makes it meaningful.
    today: dict[str, int]
    progress: tuple[MetricProgressView, ...]
    fallback: MyDayFallback | None = None


class DistributeLeads(Command):
    """An owner or manager gives a chosen set of leads out by a rule (team engine, section
    1): the chosen rows, or every open lead nobody holds. A preview changes nothing."""

    command_id: UUID
    lead_ids: tuple[UUID, ...] = Field(default=(), max_length=1000)
    unassigned: bool = False
    # Which list's leads nobody holds; none: Sales.
    pipeline: str | None = Field(default=None, max_length=40)
    rule: Literal["even", "balanced", "by_source", "by_city"] = "even"
    # Even and Balanced: these sellers, in this order (none: every seller taking leads).
    sellers: tuple[UUID, ...] = Field(default=(), max_length=200)
    # By source or by city: each source or city to the sellers who take it.
    groups: dict[str, tuple[UUID, ...]] = Field(default_factory=dict, max_length=100)
    # Even and Balanced: leads already with a chosen seller move too.
    spread_all: bool = False
    preview: bool = True


class DistributedTo(Model):
    person_id: UUID
    name: str
    # Leads of this set they hold after it, and their open leads then, against their cap.
    leads: int
    open_after: int
    max_open: int | None


class Distribution(Model):
    """The plan (a preview) or what was done: per seller, how many; what stays and why. No
    lead names."""

    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    rule: str
    preview: bool
    leads: int
    moved: int
    given: tuple[DistributedTo, ...]
    # Leads left where they are, by why: closed, already_theirs, no_seller_for_it,
    # everyone_at_cap, gone.
    left: dict[str, int]
    # The sources and cities among these open leads, with how many, to map them.
    sources: dict[str, int]
    cities: dict[str, int]
    # More unassigned leads wait than one distribution takes.
    more: bool = False
    words: str
    # Done: until when it can be taken back (POST /leads/bulk-jobs/{command_id}/undo).
    undo_until: datetime | None = None


class MergeLeads(Command):
    """An owner or manager merges two leads that are one person (duplicates): the lead with
    the most human work is kept unless ``keep`` names it; ``owner_person_id`` picks who has it
    when two sellers worked on them lately."""

    command_id: UUID
    lead_ids: tuple[UUID, UUID]
    keep: UUID | None = None
    owner_person_id: UUID | None = None


class UndoMerge(Command):
    command_id: UUID


class MergeView(Model):
    """A merge: the lead kept and the lead merged into it, who has it now and why in one
    line, what moved, and until when it can be undone."""

    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    merge_id: UUID
    kept_lead_id: UUID
    kept_name: str
    merged_lead_id: UUID
    merged_name: str
    owner_person_id: UUID | None
    owner_name: str | None
    owner_reason: str
    # active, asked, chosen, first or nobody (dupes.OwnerChoice).
    owner_why: str
    # Others who worked on the lead in the last 14 days ("worked before").
    also_worked: tuple[str, ...] = ()
    moved: dict[str, int] = Field(default_factory=dict)
    created_at: datetime
    undo_until: datetime
    undone_at: datetime | None = None


class MergeList(Model):
    """The merges that can still be taken back, the newest first."""

    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    merges: tuple[MergeView, ...]


DuplicateBand = Literal["certain", "probable", "possible"]


class DuplicateLead(Model):
    """One side of a possible duplicate, as the review queue shows it."""

    lead_id: UUID
    name: str
    company: str | None = None
    city: str | None = None
    phone_last4: str | None = None
    # The whole number where the business shows full numbers (show_full_phones).
    phone: str | None = None
    email: str | None = None
    stage_label: str
    owner_person_id: UUID | None = None
    owner_name: str | None = None
    source_label: str
    received_at: datetime
    # People's own work on it (calls, notes, results, messages…), on the compare only.
    activity: int | None = None


class DuplicatePairView(Model):
    """Two leads that may be one person: how sure, and why (and why not)."""

    pair_id: UUID
    band: DuplicateBand
    score: int
    reasons: tuple[str, ...]
    against: tuple[str, ...] = ()
    first: DuplicateLead
    second: DuplicateLead
    computed_at: datetime


class DuplicateQueue(Model):
    """The pairs to review, the likeliest first; how many in each band."""

    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    pairs: tuple[DuplicatePairView, ...]
    total: int
    counts: dict[str, int] = Field(default_factory=dict)


class OwnerOption(Model):
    person_id: UUID
    name: str


class DuplicateCompare(Model):
    """One pair side by side, with what a merge would do: the lead kept, who would have
    it and why. With two sellers active lately (``choose_owner``), the manager picks one
    of ``owner_choices``."""

    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    pair: DuplicatePairView
    keep_lead_id: UUID
    owner_person_id: UUID | None
    owner_name: str | None
    owner_why: str
    owner_reason: str
    choose_owner: bool = False
    owner_choices: tuple[OwnerOption, ...] = ()


class NotSame(Command):
    """Two different people after all: the pair leaves the queue for good."""

    command_id: UUID
    note: str | None = Field(default=None, max_length=300)


class DuplicateHint(Model):
    """On a lead's page (owners and managers): another lead that may be the same person."""

    pair_id: UUID
    other_lead_id: UUID
    other_name: str
    band: DuplicateBand
    reasons: tuple[str, ...]


class MergedInto(Model):
    """On a merged lead's page: the lead it went into."""

    lead_id: UUID
    name: str
    merged_at: datetime | None = None
    # Whether this person may open it (theirs, a manager's, or "worked before").
    can_open: bool = False


class SearchResult(Model):
    """A few words, everywhere a seller looks (v0.89): leads, notes and open tasks."""

    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    leads: tuple[LeadRow, ...]
    notes: tuple[ActivityItem, ...]
    tasks: tuple[TaskView, ...]


class ResultUndo(Command):
    """Undo the lead's latest after-call answer: its seller, within 5 minutes."""

    command_id: UUID
    expected_revision: int = Field(ge=1)


class UndoResultView(Model):
    """The after-call answer its seller may still undo, and until when."""

    event_id: UUID
    until: datetime


class LeadSpecial(Model):
    """A special price asked for this lead, as it stands. What was asked and what was given;
    a no carries nothing more."""

    id: str
    state: Literal["waits", "yes", "other", "no", "ended"]
    product_id: str | None = None
    product: str | None = None
    pieces: int
    asked: int
    each: int | None = None
    until: date | None = None
    by: str
    asked_at: datetime
    mine: bool = False


class LeadSay(Model):
    """ "What do I say?" is on here; ``hold``: a message with a wrong price, date or promise
    waits before it goes. ``price``: the special price that waits or was answered last."""

    hold: bool
    price: LeadSpecial | None = Field(default=None, exclude_if=lambda v: v is None)


class LeadDetail(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    lead: LeadRow
    phone: str | None
    email: str | None
    owner_reason: str | None
    next_action_note: str | None
    fields: tuple[FieldValue, ...]
    source_fields: tuple[FieldValue, ...]
    phone_numbers: tuple[str, ...] = ()
    attribution: dict[str, str] = Field(default_factory=dict)
    events: tuple[LeadEventView, ...]
    can_edit: bool
    can_assign: bool
    reps: tuple[RepOption, ...]
    call_mode: Literal["simulated", "phone"]
    first_call_minutes: int | None = None
    stage_choices: tuple[StageChoice, ...] = ()
    stage_suggestion: StageSuggestion | None = None
    # Lead OS: where this lead may go now, for this person (with what each asks), and
    # its scheduled meeting.
    moves: tuple[MoveOption, ...] = ()
    meeting: MeetingView | None = None
    # The lead's open tasks, the next one first (work-memory engine).
    tasks: tuple[TaskView, ...] = ()
    # Duplicates (D4): other leads that may be this person (owners and managers), and the
    # lead this one was merged into.
    duplicates: tuple[DuplicateHint, ...] = ()
    merged_into: MergedInto | None = None
    # Read only: this person worked on a lead merged into this one lately ("worked before").
    worked_before: bool = False
    # The after-call answer this person saved a moment ago and may still undo.
    undo_result: UndoResultView | None = None
    # The answer may say its next call is the time the question opened with
    # (``Disposition.follow_up_chosen``). A page sends it only where it reads this.
    takes_follow_up_chosen: bool = True
    # A Won lead: what the deal was worth, the newest amount (a correction stands), whole
    # rupees; None while it is not Won or no amount was given (ph1-13, 1 Nov 2026).
    won_amount: int | None = None
    # The budget they said or the price quoted, as it stands (price_talk.py); it never
    # counts as won. ``takes_price``: an after-call answer may carry ``price``, and
    # POST /leads/{id}/price is there; a page sends either only where it reads this.
    price: LeadPrice | None = None
    takes_price: bool = True
    # What an open lead may bring, where the company's one usual price does not say it already.
    worth: LeadWorth | None = Field(default=None, exclude_if=lambda v: v is None)
    # POST /leads/{id}/worth and /refund are there: a page offers either only where it reads this.
    takes_worth: bool = True
    # A seller may give this lead of theirs to a colleague, with a reason (the workspace's
    # "Sellers can reassign leads", owner, Wise Life, 19 Nov 2026); ``reps`` lists who.
    # Owners and admins use ``can_assign`` instead.
    can_give: bool = False
    # The team's work hours, to read (v1.93.1, owner 22 Nov 2026): a seller's after-call
    # screen sets the next try in them, skipping days off. None when none are set.
    # Changing them stays with owners and admins (PUT /work-hours).
    work_hours: WorkHoursView | None = None
    # The touch counter and cadence guard for the lead's main channel (v1.95): WhatsApp when
    # it has a phone, else email. GET /leads/{id}/outreach?channel= gives another channel.
    outreach: OutreachGuard | None = None
    # What it wants to buy and its payment links (26 Dec 2026). Left out of the JSON where the
    # company has no products and no Razorpay of its own.
    sales: LeadSales | None = None
    # Only where the owner switched "Ask before calling" on (permission.py).
    permit: LeadPermit | None = Field(default=None, exclude_if=lambda v: v is None)
    # Only where the owner switched "What do I say?" on (say/switch.py).
    say: LeadSay | None = Field(default=None, exclude_if=lambda v: v is None)

    @model_serializer(mode="wrap")
    def _sales_only_where_used(self, handler: Any) -> dict[str, Any]:
        out: dict[str, Any] = handler(self)
        if out.get("sales") is None:
            out.pop("sales", None)
        return out


class PhoneHealth(Model):
    """A seller's phone as their app last reported it (UX study item 7)."""

    reported_at: datetime
    app_version: str | None = None
    family: str | None = None
    checks: dict[str, bool]
    done: int
    total: int
    call_log_on: bool
    # When the phone's call history last reached Sales Xray (every 15 minutes while on).
    synced_at: datetime | None = None


class RepView(Model):
    person_id: UUID
    name: str
    role: str
    revision: int
    available: bool
    # Preserve the saved switch while dated leave makes effective availability false.
    taking_leads: bool | None = None
    on_leave: bool = False
    # The seller's open-lead limit, or None for no limit; default_cap: it is the
    # organisation's default (the seller has no rules of their own yet). over_capacity: open
    # leads beyond the limit, which manual assigns and imports may make (owner, 25 Oct 2026).
    max_open: int | None
    default_cap: bool = False
    over_capacity: int = 0
    languages: tuple[str, ...]
    areas: tuple[str, ...]
    interests: tuple[str, ...]
    open_leads: int
    due_now: int
    calls_today: int
    connected_today: int
    first_call_minutes: int | None = None
    phone: PhoneHealth | None = None


class BreakTime(Model):
    """A break the team takes every work day (lunch), India time."""

    start: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    end: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")


class WorkHoursView(Model):
    """The team's work days and hours, India time (0 is Monday)."""

    days: tuple[int, ...]
    start: str
    end: str
    pause_leads: bool
    inside: bool
    next_start: datetime | None = None
    breaks: tuple[BreakTime, ...] = ()
    # Holidays and other days the whole team is off.
    days_off: tuple[date, ...] = ()
    # The clock the hours are in (v1.93.1): India time for every workspace today, said so
    # a phone counts the next work-hours slot in it, not in its own time zone.
    timezone: str = "Asia/Kolkata"


class SettingsView(Model):
    revision: int
    auto_reassign: bool
    reassign_minutes: int
    default_country: str
    work_hours: WorkHoursView | None = None
    # Lists show whole phone numbers, not only the last four digits.
    show_full_phones: bool = False
    # The open-lead limit of a seller with no rules of their own; None: no limit.
    default_max_open: int | None = None
    # Nudges (team engine, section 3): off until an owner turns them on, and off for these.
    nudges: bool = False
    nudges_off_for: tuple[UUID, ...] = ()
    # Languages are strict: a lead nobody free speaks waits for a manager instead of going
    # to the least loaded seller (27 Oct 2026). Off: languages are preferred.
    strict_language: bool = False
    # Sellers can give their own leads to a colleague, with a reason (owner, Wise Life,
    # 19 Nov 2026); owners and admins always can.
    sellers_reassign: bool = False
    # The desktop layout (switch desktop_calm), the company default: set by the platform admin
    # action org.set_desktop_ui and by owners and admins through /v1/lead-desk/settings/layout
    # (layout_prefs.py), so it is not in SettingsCommand. "choose": classic until each person
    # picks, and each is invited once. Phones never change with it.
    desktop_ui: Literal["classic", "calm", "choose"] = "classic"


class Team(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    reps: tuple[RepView, ...]
    settings: SettingsView
    by_stage: dict[str, int]
    by_source: dict[str, int]
    unassigned: int
    waiting_first_call: int
    first_call_minutes: int | None = None


class DayCalls(Model):
    day: date
    calls: int
    connected: int
    talk_seconds: int
    missed: int
    # "Called by mistake": never among ``calls``.
    mistakes: int = 0


class SellerCalls(Model):
    person_id: UUID
    name: str
    days: tuple[DayCalls, ...]
    calls: int
    connected: int
    talk_seconds: int
    missed: int
    mistakes: int = 0


class CallReport(Model):
    """Calls by seller by day, India time (Salestrail's dashboard; NeoDove's user report)."""

    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    start: date
    end: date
    sellers: tuple[SellerCalls, ...]


class Outcomes(Model):
    """One period's sales outcomes, counted the way My day counts calls."""

    calls: int
    connected: int
    # Calls out whose outcome the phone never told us (a Call-button dial its call log
    # never matched): neither connected nor not (owner and Dipak, 2 Nov 2026).
    unknown: int = 0
    # Different leads called at least once in the period.
    leads_called: int
    # Different leads moved to an interested or a won stage in the period.
    interested: int
    won: int
    new_leads: int
    # Speed to lead: the middle whole minutes from arriving to the first call.
    first_call_minutes: int | None


class SellerOutcome(Model):
    person_id: UUID
    name: str
    calls: int
    connected: int
    interested: int
    won: int
    open_leads: int
    # Calls out whose outcome the phone never told us (a Call-button dial its call log
    # never matched): neither connected nor not (owner and Dipak, 2 Nov 2026).
    unknown: int = 0
    # Inbound open leads whose follow-up time has passed, now (the Late list).
    late: int


class DayOutcome(Model):
    """One India-time day of the period, counted as the period is (Home's small bars)."""

    day: date
    calls: int
    connected: int
    # Calls out whose outcome the phone never told us (a Call-button dial its call log
    # never matched): neither connected nor not (owner and Dipak, 2 Nov 2026).
    unknown: int = 0
    # Different leads moved to an interested or a won stage that day.
    interested: int
    won: int
    new_leads: int


class Performance(Model):
    """How sales went (owners and admins; owner, 22 Oct 2026): outcomes first,
    then sellers ranked by outcome, then the open leads by stage."""

    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    days: int
    start: date
    end: date
    current: Outcomes
    # The period just before, as long: the trend.
    previous: Outcomes
    sellers: tuple[SellerOutcome, ...]
    pipeline: dict[str, int]
    # The same open leads by stage, per pipeline (key: the pipeline's key).
    pipelines: dict[str, dict[str, int]] = Field(default_factory=dict)
    # Each day of the period, oldest first (owner Home v3, 28 Oct 2026). A lead
    # interested on two days counts on both; the period's own count stays distinct.
    daily: tuple[DayOutcome, ...] = ()


class SheetTab(Model):
    """One sheet of an Excel file: how many leads and columns it has (0 when none), so the
    import asks which sheet has the leads when there are several (lead import I1-B)."""

    name: str
    rows: int
    columns: int


class ImportPreview(Model):
    file_name: str
    headers: tuple[str, ...]
    rows: tuple[dict[str, str], ...]
    total_rows: int
    truncated: bool
    mapping: dict[str, str]
    with_phone: int
    repeats_in_file: int
    # Numbers in the file that are already leads (anyone's): kept there, never added again.
    # Rows without a number count by their email (universal intake).
    known_leads: int = 0
    # The CRM whose export this is, when its headers say so ("Zoho CRM"), and how many rows
    # make a lead with the columns matched: the screen offers one-click Import when most do.
    detected: str | None = None
    importable: int = 0
    # Rows whose phone cell holds no number we can read, and no email: the import skips
    # them, and the Check step says so before anything is written (competitor teardown 5).
    # They aren't in ``importable``.
    bad_numbers: int = 0
    # For old leads kept as history: the enquiry date ("received") and campaign columns a
    # header names (owner, 2 Nov 2026), added to ``mapping`` when the file is Old leads.
    history_mapping: dict[str, str] = Field(default_factory=dict)
    # An Excel file's sheets in order, and the one these rows come from (none for a CSV).
    sheets: tuple[SheetTab, ...] = ()
    sheet: str | None = None
    # The workspace's earlier choices (lead import I2, intake_memory.py): the headers whose
    # match came from them, and the headers it starts as not imported (remembered, or a
    # Facebook lead form's own ids).
    remembered: tuple[str, ...] = ()
    skip: tuple[str, ...] = ()


class ImportSkip(Model):
    """A file row an import didn't make a lead from or change, and why (its index in rows)."""

    row: int
    reason: str


class ImportGiven(Model):
    """How many new leads a bulk upload gave one salesperson."""

    person_id: UUID
    name: str
    leads: int


class ImportResult(Model):
    created: int
    repeats: int
    skipped: int
    assigned: int
    waiting: int
    # Stage and owner columns (paste import, 23 Oct 2026): new leads given the stage or the
    # owner their row named, and the names that matched no stage or teammate (the first ten).
    staged: int = 0
    owned: int = 0
    unmatched_stages: tuple[str, ...] = ()
    unmatched_owners: tuple[str, ...] = ()
    # People an import took past their open-lead limit, said plainly (owner, 25 Oct 2026):
    # an import may go over; it never hides it.
    warnings: tuple[str, ...] = ()
    # Bulk upload (section 5): who got how many of the new leads, and their side.
    given: tuple[ImportGiven, ...] = ()
    side: Literal["live", "cold", "history"] = "live"
    # Old leads kept as history: how many came with no enquiry date the import could read
    # (they keep the day they were brought in), and how their dates were read.
    undated: int = 0
    dates_read_as: Literal["dmy", "mdy", "ymd"] | None = None
    # Undo import (competitor teardown 22): this import, and until when an owner or admin
    # may undo it; None for anyone else.
    import_id: UUID | None = None
    undo_until: datetime | None = None
    # Leads already here that Fill blanks or Replace changed, and every row that made no
    # lead and changed none, with why: the result's "Download skipped rows" (teardown 5).
    updated: int = 0
    skipped_rows: tuple[ImportSkip, ...] = ()
    # Rows that changed a lead already here but whose number stayed off it, and why.
    phone_held: tuple[ImportSkip, ...] = ()


class StageWord(Model):
    """One stage word in a file of old leads, how many rows say it, and the stage it reads
    as (a stage key; None: the owner picks one before the import)."""

    word: str
    rows: int
    stage: str | None
    # The stage's own name, for the screen (the import's check, 16 Nov 2026).
    label: str | None = None
    # Placed by the workspace's earlier import (lead import I2), not by its name.
    remembered: bool = False


class OwnerWord(Model):
    """One name in a file's owner column, how many rows say it, and the teammate it is
    (None: nobody on the team by that name; those rows go the way the owner picked)."""

    name: str
    rows: int
    person_id: UUID | None
    person_name: str | None
    # Said by the workspace's earlier import (lead import I2), not matched by name.
    remembered: bool = False


class ColumnFate(Model):
    """What becomes of one of the file's columns (owner's import study, 16 Nov 2026: every
    column accounted for). "matched": it fills ``field``; "kept": it shows on each lead as a
    detail; "empty": it has no values; "not_imported": a source's own id, never shown."""

    header: str
    fate: Literal["matched", "kept", "empty", "not_imported"]
    field: str | None = None


class RowFate(Model):
    """What one of the file's rows becomes (lead import I3, 17 Nov 2026: "Here's what
    happens to each row"; every row has exactly one outcome). ``row``: its index in the
    rows sent. "new": a new lead; "known": a lead already here (``lead_id``, ``lead_name``),
    kept as it is unless Fill blanks or Replace; "repeat": an earlier row of the file has
    the same number or email, so it is added once; "bad": its number can't be read and it
    has no email (fixable); "blank": no name, phone or email."""

    row: int
    outcome: Literal["new", "known", "repeat", "bad", "blank"]
    lead_id: UUID | None = None
    lead_name: str | None = None
    # The earlier row of the file a repeat repeats.
    same_as: int | None = None


class FileCheck(Model):
    """What a file would bring in, before anything is written (the import's Check step):
    the stage each of its stage words becomes, and the stage a word that matches none starts
    in (its words stay on the lead as the file's own column); whose its owner names are, and
    how many of the new leads already have an owner from the file (they keep that owner;
    only the rest are shared); and what becomes of every column."""

    stages: tuple[StageWord, ...]
    unmatched_stage: str | None
    owners: tuple[OwnerWord, ...]
    owned_new: int
    columns: tuple[ColumnFate, ...]
    # Every row's outcome, in order (lead import I3); empty from an older server.
    rows: tuple[RowFate, ...] = ()


class HistoryCheck(Model):
    """What a file of old leads would bring in, before anything is written: its stage words
    and their stages, how its dates read, and how many rows have none the import can read."""

    stages: tuple[StageWord, ...]
    # Every stage word has a stage: the import can go ahead.
    ready: bool
    dates_read_as: Literal["dmy", "mdy", "ymd"] | None
    undated: int
    campaigns: tuple[ReasonCount, ...]


class ImportKept(Model):
    """A lead an undo kept: someone already worked it."""

    lead_id: UUID
    name: str
    why: str


class ImportUndone(Model):
    """Undo import: the leads nobody had touched are gone; the rest stay, each with why."""

    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    removed: int
    kept: tuple[ImportKept, ...]
    # Leads already here the import changed: how many got their old details back (number
    # too), and how many kept a detail someone changed since, left as it is.
    restored: int = 0
    left: int = 0


class ImportView(Model):
    """One recent import in Import history (competitor teardown 22)."""

    import_id: UUID
    file_name: str
    at: datetime
    by_name: str
    # Its leads still here (an undo takes the untouched ones away).
    leads: int
    undone: bool
    undo_until: datetime | None


class Imports(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    imports: tuple[ImportView, ...]


class SourceView(Model):
    source_id: UUID
    kind: Literal["webhook", "sheet", "meta"]
    label: str
    active: bool
    received: int
    last_received_at: datetime | None
    endpoint: str | None
    sheet_url: str | None
    token: str | None = None  # shown once, right after it's made
    # A Google Sheet the 10-minute sync couldn't read: why, in plain words (else None).
    problem: str | None = None


class Sources(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    sources: tuple[SourceView, ...]
    meta: Literal["not_configured", "ready"]


# ----- commands ----------------------------------------------------------------


class MeetingInput(Command):
    """A meeting's date and time, its kind, and its link or place (spec section 2.5)."""

    starts_at: AwareDatetime
    duration_minutes: int = Field(default=30, ge=5, le=480)
    mode: MeetingMode
    link: str | None = Field(default=None, max_length=500)
    location: str | None = Field(default=None, max_length=300)
    agenda: str | None = Field(default=None, max_length=1000)


class StageMove(Command):
    """Move a lead to one of its pipeline's stages (board, stage sheet, table, API)."""

    command_id: UUID
    expected_revision: int = Field(ge=1)
    step: str = Field(max_length=40)
    note: str | None = Field(default=None, max_length=500)
    outcome_reason: str | None = Field(default=None, max_length=40)
    reason_note: str | None = Field(default=None, max_length=500)
    nc_reason: Reason | None = None
    next_action_at: AwareDatetime | None = None
    next_action_note: str | None = Field(default=None, max_length=500)
    meeting: MeetingInput | None = None
    contact: Contact | None = None
    source: Literal["seller", "ai_suggestion"] = "seller"
    suggestion_ref: str | None = Field(default=None, max_length=120)
    via: MoveVia | None = None
    # What the deal was worth, in whole rupees: every move to Won needs it (migration 0150).
    amount: int | None = Field(default=None, ge=1, le=DEAL_AMOUNT_MAX)


class Reopen(Command):
    """Back to work from Won, Lost or Junk, on the same lead (spec section 7)."""

    command_id: UUID
    expected_revision: int = Field(ge=1)
    # None: the stage it was closed from.
    step: str | None = Field(default=None, max_length=40)
    next_action_at: AwareDatetime | None = None
    note: str | None = Field(default=None, max_length=500)


class MeetingCommand(Command):
    """Book a meeting with a lead, or move it (the same meeting, its history kept)."""

    command_id: UUID
    expected_revision: int = Field(ge=1)
    meeting: MeetingInput


class MeetingDone(Command):
    command_id: UUID
    expected_revision: int = Field(ge=1)
    note: str | None = Field(default=None, max_length=1000)
    next_action_at: AwareDatetime | None = None
    outcome: Literal["interested", "needs_time", "not_interested", "other"] | None = None
    step: str | None = Field(default=None, max_length=40)


class MeetingClosed(Command):
    """The meeting didn't happen: missed or cancelled, and where the lead stands now."""

    command_id: UUID
    expected_revision: int = Field(ge=1)
    status: Literal["missed", "cancelled"]
    step: str = Field(max_length=40)
    nc_reason: Reason | None = None
    next_action_at: AwareDatetime | None = None
    note: str | None = Field(default=None, max_length=1000)
    cancel_reason: (
        Literal["buyer_unavailable", "seller_unavailable", "plans_changed", "other"] | None
    ) = None


class NewLead(Command):
    catalogue: str | None = Field(default=None, max_length=200)
    phone_numbers: tuple[str, ...] = Field(default=(), max_length=5)
    command_id: UUID
    source: Literal["manual", "referral"] = "manual"
    name: str = Field(min_length=1, max_length=200)
    phone: str | None = Field(default=None, max_length=40)
    email: str | None = Field(default=None, max_length=320)
    company: str | None = _Short
    city: str | None = Field(default=None, max_length=120)
    language: str | None = Field(default=None, max_length=40)
    interest: str | None = _Short
    referred_by: str | None = _Short
    note: str | None = Field(default=None, max_length=1000)
    assign: Literal["rules", "me", "person"] = "rules"
    person_id: UUID | None = None
    # A pipeline picked by hand; None: the one that takes added leads.
    pipeline: str | None = Field(default=None, max_length=40)
    # Inbound ("live") or Cold ("cold") for a new lead (section 5); a number already a lead
    # keeps its own.
    side: Literal["live", "cold"] = "live"


class PriceSaid(Command):
    """Did a price come up (price_talk.py)? "none", "budget" (they said it) or "quoted" (we
    did), with whole rupees, or the words typed when they were no single amount
    ("2 to 3 lakh")."""

    said: Literal["none", "budget", "quoted"]
    amount: int | None = Field(default=None, ge=1, le=DEAL_AMOUNT_MAX)
    words: str | None = Field(default=None, min_length=1, max_length=40)

    @model_validator(mode="after")
    def _one_amount(self) -> PriceSaid:
        if self.said == "none" and (self.amount is not None or self.words is not None):
            raise ValueError("No price came up, so there is no amount.")
        if self.amount is not None and self.words is not None:
            raise ValueError("Send the amount or the words, not both.")
        return self


class PriceCommand(Command):
    """Add, correct or take off a lead's price outside a call's answer."""

    command_id: UUID
    said: Literal["budget", "quoted", "removed"]
    amount: int | None = Field(default=None, ge=1, le=DEAL_AMOUNT_MAX)
    words: str | None = Field(default=None, min_length=1, max_length=40)

    @model_validator(mode="after")
    def _one_amount(self) -> PriceCommand:
        given = (self.amount is not None) + (self.words is not None)
        if given != (0 if self.said == "removed" else 1):
            raise ValueError("Add the amount, like 2.5 lakh.")
        return self


class WorthCommand(Command):
    """What an open lead may bring: an amount, or how many it wants where the price goes by
    the number. Neither: take off what was said."""

    command_id: UUID
    amount: int | None = Field(default=None, ge=1, le=DEAL_AMOUNT_MAX)
    pieces: int | None = Field(default=None, ge=1, le=PIECES_MAX)


RefundId = Annotated[str, Field(min_length=1, max_length=64)]


SaleRest = Literal["off", "still_due"]


class RefundCommand(Command):
    """Money given back on a Won lead. Left out, ``amount`` is all of it: the sale leaves
    revenue and the lead goes back to an open stage (``step``, else where it was won from).

    ``another_than``: refunds that Razorpay told of already, by its own ids, which a person was
    asked about and said this is not one of them.

    ``rest``: only where all that came in goes back while a part of the sale is still to pay
    (a 409 with ``rest_open`` asks for it): is the sale off, or do they still pay the rest?"""

    command_id: UUID
    amount: int | None = Field(default=None, ge=1, le=DEAL_AMOUNT_MAX)
    note: str | None = Field(default=None, max_length=500)
    step: str | None = Field(default=None, max_length=40)
    another_than: tuple[RefundId, ...] = Field(default=(), max_length=20)
    rest: SaleRest | None = None


class Disposition(Command):
    """'Was the call connected?' and what follows (NeoDove's dispose screen)."""

    command_id: UUID
    expected_revision: int = Field(ge=1)
    connected: bool
    reason: Reason | None = None
    stage: ConnectedStage | None = None
    # One of the business's own stages (lead_desk/journey): its kind becomes `stage`.
    step: str | None = Field(default=None, max_length=40)
    follow_up_at: AwareDatetime | None = None
    remark: str | None = Field(default=None, max_length=1000)
    deal_value: str | None = Field(default=None, max_length=24)
    # Lead OS: why it was lost or is junk, a note for "Other", the meeting the call booked,
    # and the call-fact suggestion the seller took (its ref).
    outcome_reason: str | None = Field(default=None, max_length=40)
    reason_note: str | None = Field(default=None, max_length=500)
    meeting: MeetingInput | None = None
    suggestion_ref: str | None = Field(default=None, max_length=120)
    # What the person wants ("Interested in"), picked after the call; left out, it stays.
    interest: str | None = Field(default=None, max_length=200)
    # False: ``follow_up_at`` is the time the question opened with, which the seller left as
    # it was. A day agreed in the call then sets the next call. Left out: they chose it.
    follow_up_chosen: bool | None = None
    # Did a price come up in the call? Left out: not answered. Never the deal's amount.
    price: PriceSaid | None = None

    @field_validator("deal_value")
    @classmethod
    def _amount(cls, value: str | None) -> str | None:
        if value is None or value == "":
            return None
        digits = value.replace(",", "").replace("₹", "").strip()
        if not digits.replace(".", "", 1).isdigit():
            raise ValueError("Enter the deal value as a number, like 60,000.")
        return digits


class LeadEdit(Command):
    """Correct a lead's details: a field left out stays; an empty one is cleared (not the name)."""

    phone_numbers: tuple[str, ...] | None = Field(default=None, max_length=5)

    command_id: UUID
    expected_revision: int = Field(ge=1)
    name: str | None = Field(default=None, max_length=200)
    phone: str | None = Field(default=None, max_length=40)
    email: str | None = Field(default=None, max_length=320)
    company: str | None = _Short
    city: str | None = Field(default=None, max_length=120)
    language: str | None = Field(default=None, max_length=40)
    interest: str | None = _Short


class TaskCommand(Command):
    """A new task on a lead: from the seller, after a call, from a note or a message, or
    a promise the rules read (``commitment``, with the event it came from)."""

    command_id: UUID
    kind: TaskKind
    starts_at: AwareDatetime
    ends_at: AwareDatetime | None = None
    location: str | None = Field(default=None, max_length=300)
    note: str | None = Field(default=None, max_length=1000)
    title: str | None = Field(default=None, max_length=200)
    source: TaskSource = "seller"
    source_event_id: UUID | None = None
    remind_before_minutes: int | None = Field(default=None, ge=0, le=1440)
    # When it was made on the device (offline: the later change wins).
    client_at: AwareDatetime | None = None


class OwnTaskCommand(TaskCommand):
    """A task on no lead: your own, or one a manager gives a seller."""

    owner_person_id: UUID | None = None


class TaskAction(Command):
    """Done, undo or cancel, on the revision the device saw."""

    command_id: UUID
    expected_revision: int = Field(ge=1)
    client_at: AwareDatetime | None = None


class TaskSnooze(TaskAction):
    choice: TaskSnoozeChoice


class TaskChange(TaskAction):
    """A new due, end, place, note, title or kind; fields left out stay."""

    kind: TaskKind | None = None
    starts_at: AwareDatetime | None = None
    ends_at: AwareDatetime | None = None
    location: str | None = Field(default=None, max_length=300)
    note: str | None = Field(default=None, max_length=1000)
    title: str | None = Field(default=None, max_length=200)


class NoteCommand(Command):
    command_id: UUID
    note: str = Field(min_length=1, max_length=1000)
    follow_up_at: AwareDatetime | None = None


class FollowUp(Command):
    """Set when to call next without a call (long-press on the list)."""

    command_id: UUID
    expected_revision: int = Field(ge=1)
    at: AwareDatetime


class BringBack(Command):
    command_id: UUID
    expected_revision: int = Field(ge=1)
    person_id: UUID | None = None


class MessageSent(Command):
    """The seller opened WhatsApp or SMS with a ready message. Only the template is kept."""

    command_id: UUID
    channel: Channel
    template: str | None = Field(default=None, max_length=40)
    edited: bool = False


# Why a lead moves to someone else (a seller must say; owners and admins may).
REASSIGN_REASONS: dict[str, str] = {
    "escalation": "Escalation",
    "importance": "Important lead",
    "wrong_person": "Wrong person for it",
    "other": "Other",
}


class Reassign(Command):
    command_id: UUID
    expected_revision: int = Field(ge=1)
    person_id: UUID | None = None  # None: run the allocation rules again
    # Why (owner, Wise Life, 19 Nov 2026): required when a seller gives their lead away,
    # with a note for "other"; kept on the lead's history.
    reason: Literal["escalation", "importance", "wrong_person", "other"] | None = None
    note: str | None = Field(default=None, max_length=300)


class BulkLeads(Command):
    """Owners and admins act on many leads at once (22 Oct 2026): give them to a person
    (none: the lead rules pick), move them to one of the stages, or to a pipeline."""

    command_id: UUID
    lead_ids: tuple[UUID, ...] = Field(min_length=1, max_length=500)
    action: Literal["assign", "stage", "pipeline"]
    person_id: UUID | None = None
    step: str | None = Field(default=None, max_length=40)
    pipeline: str | None = Field(default=None, max_length=40)
    # A move to Lost or Junk gives one reason for all; a move that needs a next action
    # gives one time for all (Lead OS). A lead the move doesn't suit is skipped.
    outcome_reason: str | None = Field(default=None, max_length=40)
    reason_note: str | None = Field(default=None, max_length=500)
    next_action_at: AwareDatetime | None = None


# What a lead can have reached in a period: the numbers of Growth's funnel (months.py).
Moved = Literal["interested", "meetings", "held", "won"]


class LeadFilter(Command):
    """A Leads list as GET /leads names it (the same options), for a bulk change on "all N
    matching": frozen when the request arrives (bulk_jobs.py)."""

    scope: Literal["mine", "team", "unassigned"] = "team"
    side: Literal["inbound", "cold"] | None = None
    view: Literal["to_call", "follow_ups", "interested", "all"] | None = None
    stage: str | None = Field(default=None, max_length=16)
    step: str | None = Field(default=None, max_length=40)
    search: str | None = Field(default=None, max_length=80)
    owner: UUID | None = None
    pipeline: str | None = Field(default=None, max_length=40)
    source: str | None = Field(default=None, max_length=120)
    due: LeadDue | None = None
    contact: LeadSince | None = None
    created: LeadMade | None = None
    when: Literal["today", "overdue", "upcoming"] | None = None
    since: date | None = None
    until: date | None = None
    test: bool = False
    # Without test leads (``LeadDesk.real_leads``), as Home's money card counts.
    no_test: bool = Field(default=False, exclude_if=lambda v: not v)
    older: bool = False
    fresh: bool = Field(default=False, exclude_if=lambda v: not v)
    duplicates: bool = False
    shelf: Literal["archived", "bin"] | None = None
    # The leads carrying this tag (migration 0165, tags.py).
    tag: UUID | None = None
    # "Interested in", as allocation.key reads it (SX-AFTERCALL, 19 Dec 2026).
    interest: str | None = Field(default=None, max_length=200)

    catalogue: str | None = Field(default=None, max_length=200)
    campaign: str | None = Field(default=None, max_length=200)
    ad_set: str | None = Field(default=None, max_length=200)
    ad: str | None = Field(default=None, max_length=200)
    form: str | None = Field(default=None, max_length=200)
    page: str | None = Field(default=None, max_length=200)
    import_batch: UUID | None = None
    # The leads that reached a stage between two days, both in.
    moved: Moved | None = Field(default=None, exclude_if=lambda v: v is None)
    moved_from: date | None = Field(default=None, exclude_if=lambda v: v is None)
    moved_to: date | None = Field(default=None, exclude_if=lambda v: v is None)
    # What they said to a phone call and to WhatsApp (permission.py).
    call_permit: PermitState | Literal["yes_not_called"] | None = Field(
        default=None, exclude_if=lambda v: v is None
    )
    whatsapp_permit: PermitState | None = Field(default=None, exclude_if=lambda v: v is None)


class BulkJobCommand(Command):
    """One bulk change (owner, 16 Nov 2026; bulk_jobs.py): the leads by id, or a list's filter
    frozen now; up to 2,000. ``expected_total``: the count the screen showed ("Select all 522"),
    refused with 409 when the list changed since. One command id is one job: a retry returns
    it, and Undo names it."""

    command_id: UUID
    lead_ids: tuple[UUID, ...] | None = Field(default=None, min_length=1, max_length=2000)
    filter: LeadFilter | None = None
    expected_total: int | None = Field(default=None, ge=1)
    action: Literal[
        "assign",
        "stage",
        "pipeline",
        "archive",
        "bin",
        "restore_archive",
        "restore_bin",
        "tag",
        "untag",
    ]
    # assign: the person (none: the lead rules pick). stage: the business's stage key, with a
    # Lost or Junk reason and a next action when the move asks. pipeline: its key. tag and
    # untag: the workspace's tags to add or take off (tags.py).
    tag_ids: tuple[UUID, ...] = Field(default=(), max_length=10)
    person_id: UUID | None = None
    step: str | None = Field(default=None, max_length=40)
    pipeline: str | None = Field(default=None, max_length=40)
    outcome_reason: str | None = Field(default=None, max_length=40)
    reason_note: str | None = Field(default=None, max_length=500)
    next_action_at: AwareDatetime | None = None


class SavedViewCommand(Command):
    """Save a Leads list as a view (saved_views.py): only me, or the team (owners, admins and
    managers). ``display``: how it shows (columns, density, sort), the screen's own JSON."""

    command_id: UUID
    name: str = Field(min_length=1, max_length=40)
    visibility: Literal["me", "team"] = "me"
    filter: LeadFilter
    display: dict[str, Any] = Field(default_factory=dict)


class SavedViewEdit(Command):
    """Change a view: only what is sent changes."""

    expected_revision: int = Field(ge=1)
    name: str | None = Field(default=None, min_length=1, max_length=40)
    visibility: Literal["me", "team"] | None = None
    filter: LeadFilter | None = None
    display: dict[str, Any] | None = None
    position: int | None = Field(default=None, ge=0, le=10_000)


class SavedViewDelete(Command):
    expected_revision: int = Field(ge=1)


class SavedView(Model):
    """A saved Leads list (saved_views.py). ``count``: its number for the person asking, when
    asked for (None: not asked, or a list their role can't open)."""

    view_id: UUID
    name: str
    visibility: Literal["me", "team"]
    owner_person_id: UUID
    mine: bool
    can_change: bool
    filter: LeadFilter
    display: dict[str, Any]
    position: int
    revision: int
    count: int | None = None
    created_at: datetime
    updated_at: datetime


class SavedViews(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    views: tuple[SavedView, ...]


class TagCommand(Command):
    """Make a tag (tags.py). Anyone in the workspace makes one; a name already here is
    that tag (case aside), so a retry or a twin tap never makes two."""

    command_id: UUID
    name: str = Field(min_length=1, max_length=32)
    colour: TagColour | None = None
    starter_pack: str | None = Field(default=None, max_length=40, pattern=r"^[a-z][a-z0-9_]*$")
    starter_version: Literal[1] | None = None

    @model_validator(mode="after")
    def _starter_origin(self) -> TagCommand:
        if (self.starter_pack is None) != (self.starter_version is None):
            raise ValueError("Choose a starter pack and its version together.")
        return self


class TagEdit(Command):
    """Rename or recolour a tag, or move it (owners, admins and managers)."""

    expected_revision: int = Field(ge=1)
    name: str | None = Field(default=None, min_length=1, max_length=32)
    colour: TagColour | None = None
    position: int | None = Field(default=None, ge=0, le=10_000)


class TagDelete(Command):
    expected_revision: int = Field(ge=1)


class TagView(Model):
    """A workspace tag; ``leads``: how many leads carry it that this person may see."""

    tag_id: UUID
    name: str
    colour: TagColour
    position: int
    revision: int
    leads: int = 0
    can_change: bool = False


class Tags(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    tags: tuple[TagView, ...]


class LeadTagsChange(Command):
    """Add or take off tags on one lead (anyone who may change it). ``new``: tag names to make
    and add in the same step (a name already here is that tag)."""

    command_id: UUID
    add: tuple[UUID, ...] = Field(default=(), max_length=10)
    remove: tuple[UUID, ...] = Field(default=(), max_length=10)
    new: tuple[str, ...] = Field(default=(), max_length=3)


class LeadTagsChanged(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    lead_id: UUID
    tags: tuple[TagChip, ...]
    added: int
    removed: int


class MovePipeline(Command):
    """Move a lead to another of the organisation's pipelines (owners and admins)."""

    command_id: UUID
    expected_revision: int = Field(ge=1)
    pipeline: str = Field(min_length=1, max_length=40)


class DeleteLeads(Command):
    """Delete these leads for good: owners and admins, after one confirm (21 Oct 2026).
    One command id per confirm, so a retry never deletes or audits twice."""

    command_id: UUID
    lead_ids: tuple[UUID, ...] = Field(min_length=1, max_length=500)


class DeleteLead(Command):
    command_id: UUID


class ShelveLeads(Command):
    """Archive these leads, or move them to the Bin (owner, 16 Nov 2026). One command id per
    confirm: a retry returns the first answer and audits once. Up to 2,000 at a time."""

    command_id: UUID
    lead_ids: tuple[UUID, ...] = Field(min_length=1, max_length=2000)


class RestoreLeads(Command):
    """Bring leads back from Archived, or from the Bin (owners and admins)."""

    command_id: UUID
    lead_ids: tuple[UUID, ...] = Field(min_length=1, max_length=2000)
    from_: Literal["archive", "bin"] = Field(alias="from")


class UndoImport(Command):
    command_id: UUID


class RepRules(Command):
    expected_revision: int = Field(ge=0)
    available: bool
    # None: no limit.
    max_open: int | None = Field(ge=1, le=1000)
    languages: tuple[str, ...] = Field(default=(), max_length=12)
    areas: tuple[str, ...] = Field(default=(), max_length=40)
    interests: tuple[str, ...] = Field(default=(), max_length=40)

    @field_validator("languages", "areas", "interests")
    @classmethod
    def _items(cls, values: tuple[str, ...]) -> tuple[str, ...]:
        cleaned: list[str] = []
        for value in values:
            text = " ".join(value.split())[:80]
            if text and text.lower() not in {item.lower() for item in cleaned}:
                cleaned.append(text)
        return tuple(cleaned)


class PhoneReport(Command):
    """The seller's own phone setup checklist, sent by the page inside the phone app."""

    device_id: UUID
    app_version: str | None = Field(default=None, max_length=40)
    family: str | None = Field(default=None, max_length=20, pattern=r"^[a-z]+$")
    # The phone's model as Android names it ("2406ERN9CI"), so Team names each phone.
    model: str | None = Field(default=None, max_length=80)
    checks: dict[str, bool] = Field(max_length=len(PHONE_CHECKS))

    @field_validator("checks")
    @classmethod
    def _known(cls, checks: dict[str, bool]) -> dict[str, bool]:
        unknown = set(checks) - set(PHONE_CHECKS)
        if unknown:
            raise ValueError("Unknown phone check.")
        return {name: checks[name] for name in PHONE_CHECKS if name in checks}


class CallPrivacy(Command):
    """The seller hides a call their phone logged from everyone else, or shows it again; or
    says a Call-button dial of theirs was never placed ("Didn't call")."""

    command_id: UUID
    private: bool
    # "not_placed": the seller backed out of the dialler, so it was never a call (Redmi QA,
    # 13 Nov 2026: a back-out counted as Attempted on a phone without call history).
    # "mistake": taking "Called by mistake" back (it is set by CallMistake).
    reason: Literal["not_placed", "mistake"] | None = None


class CallMistake(Command):
    """Called by mistake, said after a call (owner and Dipak, 19 Dec 2026): the call just placed
    to this lead was an accident. The phone names it when it can; the server finds it, or logs
    it first when the phone's own report hasn't arrived, so one tap always ends the question."""

    command_id: UUID
    app_call_id: UUID | None = None
    started_at: AwareDatetime | None = None


class TakingLeads(Command):
    """A seller turns new leads on or off for themselves."""

    taking: bool


class SettingsCommand(Command):
    expected_revision: int = Field(ge=0)
    auto_reassign: bool
    reassign_minutes: int = Field(ge=5, le=1440)
    # None keeps it as it is.
    show_full_phones: bool | None = None
    # Sent: the open-lead limit of sellers with no rules of their own (null: no limit).
    # Left out: kept as it is.
    default_max_open: int | None = Field(default=None, ge=1, le=1000)
    # None keeps it as it is.
    strict_language: bool | None = None
    # Sellers can give their own leads to a colleague, with a reason; None keeps it.
    sellers_reassign: bool | None = None


class NudgesCommand(Command):
    """An owner or manager turns nudges on for the workspace, and off for chosen sellers."""

    expected_revision: int = Field(ge=0)
    enabled: bool
    off_for: tuple[UUID, ...] = Field(default=(), max_length=200)


class WorkHoursCommand(Command):
    """A manager sets the team's work hours; no days clears them."""

    expected_revision: int = Field(ge=0)
    days: tuple[int, ...] = Field(default=(), max_length=7)
    start: str = Field(default="09:30", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    end: str = Field(default="19:00", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    pause_leads: bool = False
    # Left out (an older app): the breaks set before stay.
    breaks: tuple[BreakTime, ...] | None = Field(default=None, max_length=3)
    # Holidays and other days the whole team is off; left out, the ones set before stay.
    days_off: tuple[date, ...] | None = Field(default=None, max_length=60)

    @field_validator("days")
    @classmethod
    def _days(cls, days: tuple[int, ...]) -> tuple[int, ...]:
        if any(day < 0 or day > 6 for day in days):
            raise ValueError("Days are 0 (Monday) to 6 (Sunday).")
        return tuple(sorted(set(days)))

    @field_validator("breaks")
    @classmethod
    def _breaks(cls, breaks: tuple[BreakTime, ...] | None) -> tuple[BreakTime, ...] | None:
        if breaks and any(item.start >= item.end for item in breaks):
            raise ValueError("A break ends after it starts.")
        return breaks


class ImportShare(Command):
    """A salesperson the owner picked for a bulk upload and how many new leads they take."""

    person_id: UUID
    count: int = Field(ge=0, le=2000)


class ImportCommand(Command):
    command_id: UUID
    file_name: str = Field(min_length=1, max_length=200)
    mapping: dict[str, str]
    rows: tuple[dict[str, str], ...] = Field(min_length=1, max_length=2000)
    # The file's columns in order (the preview's headers), so the Check accounts for a
    # column whose cells are all empty too; none: the columns the rows have.
    headers: tuple[str, ...] = Field(default=(), max_length=500)
    # Bulk upload (section 5): "people" gives new leads to the salespeople in `shares`, in
    # order and as many as each takes, the rest unassigned; "none" leaves them all unassigned.
    assign: Literal["rules", "me", "people", "none"] = "rules"
    shares: tuple[ImportShare, ...] = Field(default=(), max_length=50)
    # Inbound ("live") or Cold ("cold") for the new leads; a number already a lead keeps its own.
    # "history": old leads already worked, kept out of every work list (owner, 2 Nov 2026):
    # their row's Enquiry date, Campaign, Stage and Salesperson say where they stand, nobody
    # is given them, and the owner says which stage each of the file's stage words means.
    side: Literal["live", "cold", "history"] = "live"
    # The file's stage words and the stage key each one means (history imports): a word
    # left out is read as before (match_stage), and history refuses a word neither places.
    stages: dict[str, str] = Field(default_factory=dict, max_length=200)
    # The file's owner names and the teammate each one is (lead import I2): a name left out
    # is matched as before (people_index), then by the workspace's earlier import.
    owners: dict[str, UUID] = Field(default_factory=dict, max_length=200)
    # Columns the importer chose not to bring in (their cells are not sent) and to keep on
    # the lead as details: remembered for the next import with the mapping (I2).
    skipped: tuple[str, ...] = Field(default=(), max_length=500)
    kept: tuple[str, ...] = Field(default=(), max_length=500)
    # The stage new leads start in (a stage key); none: the first stage.
    step: str | None = Field(default=None, max_length=40)
    # A pipeline picked by hand; None: the one that takes file imports.
    pipeline: str | None = Field(default=None, max_length=40)
    # The CRM the preview recognised: the leads' source says "<CRM> export: <file>".
    source_name: str | None = Field(default=None, max_length=40)
    # A row whose number or email is already a lead (competitor teardown 5): "skip" leaves
    # that lead as it is; owners and admins may "fill" its empty details from the row, or
    # "replace" its details with the row's filled cells. A blank cell never empties one.
    duplicates: Literal["skip", "fill", "replace"] = "skip"
    # A part of a larger import sent through the API (integrations/lead_imports.py): where
    # its rows start in the whole, so each row's own ids stay apart from the other parts'.
    start_row: int = Field(default=0, ge=0, le=100_000)
    # The caller's own id for each row (none, or one per row; None for a row without):
    # the same id again is the same lead, unless the row is someone else's (caller_ref).
    refs: tuple[str | None, ...] = Field(default=(), max_length=2000)

    @field_validator("refs")
    @classmethod
    def _refs_fit(cls, refs: tuple[str | None, ...]) -> tuple[str | None, ...]:
        if any(ref is not None and not 1 <= len(ref) <= 120 for ref in refs):
            raise ValueError("A row's id is 1 to 120 characters.")
        return refs


class NewSource(Command):
    kind: Literal["webhook", "sheet"]
    label: str = Field(min_length=1, max_length=120)
    sheet_url: str | None = Field(default=None, max_length=500)


class SimulationPick(Model):
    """The test recording a simulated call will use, and whose call it becomes."""

    sample_id: str
    duration_seconds: int
    language_mix: str
    business_name: str
    owner_person_id: UUID
    owner_name: str


class CallRecord(Command):
    """A simulated call made from the desk: a sample recording becomes the lead's call."""

    command_id: UUID
    submission_id: UUID
    simulated: Literal[True]
    duration_seconds: int = Field(ge=0, le=7200)
    sample: str = Field(min_length=1, max_length=160, pattern=r"^syn-[A-Za-z0-9._-]+$")


class PhoneCall(Command):
    """A call the seller placed from their own phone: the desk opened the dialer.

    Nothing is recorded or processed here; the seller's phone made the call. A recording,
    when there is one, arrives later through the normal upload and its processing plan.
    """

    command_id: UUID
    duration_seconds: int | None = Field(default=None, ge=0, le=7200)
    tracked_started_at: AwareDatetime | None = None


class AppCallRecordingTarget(Command):
    started_at: AwareDatetime
    app_call_id: UUID | None = None


class RecordingCommand(Command):
    """The recording of a call on this lead, uploaded as a Sales XRay call (its own consent)."""

    command_id: UUID
    submission_id: UUID
    # The call on this lead it is the recording of (a call the phone logged by itself,
    # owner 22 Oct 2026): it joins that call in the history instead of adding another.
    call_event_id: UUID | None = None
    app_call: AppCallRecordingTarget | None = None

    @model_validator(mode="after")
    def one_target(self) -> RecordingCommand:
        if self.call_event_id is not None and self.app_call is not None:
            raise ValueError("Choose one way to identify the call.")
        return self


class PushConfig(Model):
    """What the phone app needs to receive lead alerts; empty while alerts are off here."""

    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    enabled: bool
    project_id: str | None = None
    app_id: str | None = None
    api_key: str | None = None
    sender_id: str | None = None
    # Alerts on iPhones are on here (``apns``); older apps don't read it.
    iphone: bool = False


class DeviceCommand(Command):
    """This phone's alert address for the signed-in seller: an FCM registration token, or an
    iPhone's ``apns:`` and Apple's token in hex."""

    token: str = Field(min_length=20, max_length=4096, pattern=r"^[A-Za-z0-9_:\-]+$")
    platform: Literal["android", "ios"] = "android"
    app_version: str | None = Field(default=None, max_length=40)

    @model_validator(mode="after")
    def _address_fits(self) -> DeviceCommand:
        apple = re.fullmatch(r"apns:[0-9a-f]{64,200}", self.token) is not None
        if apple != (self.platform == "ios") or (not apple and self.token.startswith("apns:")):
            raise ValueError("This phone's alert address doesn't fit its platform.")
        return self


class SoonItem(Model):
    """One thing due within the hour, for the red banner (demo, 26 Oct 2026)."""

    lead_id: UUID
    lead_name: str
    what: Literal["follow_up", "task", "meeting"]
    at: datetime
    # Whole minutes from now; 0 when it is due now.
    minutes: int
    # A task's own title.
    title: str | None = None
    # "Asha Sample: follow-up in 40 min".
    words: str
    # They asked for no more messages: ``words`` say it too.
    stopped: bool = False


class Soon(Model):
    """The soonest of this person's own follow-ups, tasks and meetings due within the hour,
    or none."""

    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    item: SoonItem | None
    generated_at: datetime


class AlertText(Model):
    """The words on a phone alert, read by the app on the seller's own session."""

    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    title: str
    body: str
    lead_id: UUID | None
    url: str
    # A nudge: the app plays its own urgent sound.
    urgency: Literal["urgent"] | None = None
    # They asked for no more messages: the words say it too.
    stopped: bool = False


class PhoneBook(Model):
    """The numbers of the leads this person can see: their phone logs calls with these only."""

    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    # Whose book it is: a phone that changes hands starts afresh, so one person's
    # calls are never logged as another's.
    person_id: UUID
    tenant_id: UUID | None = None
    organisation_workspace: bool = False
    numbers: tuple[str, ...]
    generated_at: datetime
    # The phone filters its call history by these. Always None since 25 Nov 2026 (owner via
    # the Mac orchestrator, SX-AUTOUPLOAD: "calls to/from a LEAD upload at ANY hour; work
    # hours only filter non-lead calls"), so every installed app sends its lead calls at any
    # hour; ``offer_hours`` keeps the team's hours for newer apps.
    work_hours: WorkHoursView | None = None
    # The team's work hours for what stays on the phone: a non-lead call outside them is not
    # offered as "Save as lead?" (newer apps; older ones read only ``work_hours``).
    offer_hours: WorkHoursView | None = None


class PhoneLogged(Model):
    """A call-history row that is on a lead: the phone looks for its recording."""

    log_id: str
    lead_id: UUID
    event_id: UUID
    lead_name: str | None = None
    connected: bool


class PhoneLogResult(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    logged: int
    # Sent before, or already logged by the app's own after-call sheet.
    already: int
    # No lead with that number here, too old or not a call worth logging.
    skipped: int
    # The rows on a lead's history (logged now or before), so the phone can attach
    # each call's recording to its own call (owner, 22 Oct 2026). Calls the app's
    # after-call sheet logged are not here: that sheet offers their recording.
    calls: tuple[PhoneLogged, ...] = ()
    # The app's own dials' rows that timed a dial (sent again, they are known): the phone
    # stops sending them.
    timed: tuple[str, ...] = ()
    # Exact native pin receipts; provider row ids may be reused after phone restore.
    tracked_ids: tuple[UUID, ...] = ()


class DeviceView(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    registered: bool


class PhoneLogCall(Command):
    """One row of the phone's call history whose number belongs to a lead."""

    log_id: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_.:\-]+$")
    number: str = Field(min_length=6, max_length=40)
    started_at: AwareDatetime
    duration_seconds: int = Field(ge=0, le=14400)
    direction: Literal["outgoing", "incoming", "missed", "rejected", "blocked"]
    # The phone placed it from a lead in the app (3 Nov 2026): it times that Call-button
    # dial with the phone's own seconds, never a call of its own.
    in_app: bool = False
    # Stable native pin, committed before the dialer opens. Its UUID is also the
    # browser's call command id, so either arrival order creates exactly one call.
    app_call_id: UUID | None = None
    lead_id: UUID | None = None
    confirmation: Literal["call_log", "not_confirmed"] = "call_log"
    ring_seconds: int | None = Field(default=None, ge=0, le=14400)
    raw_type: int | None = Field(default=None, ge=0, le=2147483647)


class CallConfirmation(Command):
    command_id: UUID
    connected: bool


class RecordingCall(Command):
    """A dialler recording with an explicit lead number and clock, without call-log access."""

    command_id: UUID
    number: str = Field(min_length=7, max_length=40)
    started_at: AwareDatetime
    duration_seconds: int = Field(ge=1, le=14400)


class PhoneLog(Command):
    """Work calls the seller's phone logged by itself (UX study item 5).

    The app sends only calls on the work SIM whose number is one of the
    seller's leads (from the phone book); every other number stays on the phone.
    """

    device_id: UUID
    calls: tuple[PhoneLogCall, ...] = Field(max_length=200)
    # The phone's first read after the seller allows the call history, once per phone. Every
    # row is logged however old (owner, 20 Nov 2026: no 7-day cut); kept for older apps.
    backfill: bool = False


class CallOutcome(Command):
    """One call recording on the seller's phone whose number is one of their leads: when it
    started and how long it ran. Never its audio."""

    key: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_.:\-]+$")
    number: str = Field(min_length=7, max_length=40)
    started_at: AwareDatetime
    duration_seconds: int = Field(ge=1, le=14400)


class CallOutcomes(Command):
    """What the seller's phone kept of their own Call-button dials, to fill the outcome of
    attempts that have none (owner via the orchestrator, 2 Nov 2026). Recordings only: the
    call history fills dials through PhoneLog."""

    device_id: UUID
    source: Literal["recording"]
    calls: tuple[CallOutcome, ...] = Field(max_length=200)


class FilledCall(Model):
    """A recording that belongs to a dial: the phone can offer it for analysis on that call."""

    key: str
    lead_id: UUID
    event_id: UUID


class CallOutcomesResult(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    # Dials whose outcome came from the phone now.
    filled: int
    # Sent before, or the dial had its outcome already.
    already: int
    # No dial of this seller at that time, two at once, or too old.
    unmatched: int
    calls: tuple[FilledCall, ...] = ()


class SeedCommand(Command):
    command_id: UUID
    count: int = Field(ge=1, le=200)


# ----- revenue targets (owner meeting 28 Oct 2026; migration 0150) ----------------------


class DealAmountCommand(Command):
    """The amount of a Won lead, added later or corrected: a new row, the newest stands."""

    command_id: UUID
    amount: int = Field(ge=1, le=DEAL_AMOUNT_MAX)


class SellerRevenueTarget(Command):
    person_id: UUID
    # 0 clears the seller's own target: they get the even share again.
    amount: int = Field(ge=0, le=DEAL_AMOUNT_MAX)


class RevenueTargetsCommand(Command):
    """A month's targets: the organisation's (owners and managers) and sellers' (managers,
    or a seller their own when the workspace allows it). Left out stays as it is."""

    command_id: UUID
    month: date
    organisation: int | None = Field(default=None, ge=0, le=DEAL_AMOUNT_MAX)
    sellers: tuple[SellerRevenueTarget, ...] = Field(default=(), max_length=500)


class RevenueSettingsCommand(Command):
    expected_revision: int = Field(ge=0)
    sellers_set_own: bool
    # Used for "what it takes" until the workspace has enough deals of its own.
    typical_deal: int | None = Field(default=None, ge=1, le=DEAL_AMOUNT_MAX)
    # Home's money card: how many of 100 leads buy. Left out, what is set stays.
    wins_in_100: int | None = Field(default=None, ge=1, le=100)


class PriceListLine(Command):
    """From this many pieces on, each costs this much."""

    start: int = Field(alias="from", ge=1, le=PIECES_MAX)
    price: int = Field(ge=1, le=DEAL_AMOUNT_MAX)
    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class PriceListCommand(Command):
    """The company's whole price list, for one that sells at more than one price; empty: one
    price is enough."""

    expected_revision: int = Field(ge=0)
    prices: tuple[PriceListLine, ...] = Field(max_length=PRICE_LINES_MAX)

    @field_validator("prices")
    @classmethod
    def _each_once(cls, lines: tuple[PriceListLine, ...]) -> tuple[PriceListLine, ...]:
        if len({line.start for line in lines}) != len(lines):
            raise ValueError("Each number of pieces has one price.")
        return lines


class RevenueNeedsView(Model):
    """What it takes to reach the rest of the target this month."""

    wins: int
    meetings: int
    interested: int
    connected: int
    calls: int
    calls_per_day: int
    working_days_left: int
    average_deal: int
    # True while the workspace's own deals or calls are too few: typical rates stand in.
    estimate: bool


class SellerRevenueView(Model):
    person_id: UUID
    name: str
    target: int | None
    # "own" (set for this seller), "split" (an even share of the organisation's), or None.
    target_source: Literal["own", "split"] | None
    won: int
    deals: int
    amount_not_set: int


class RevenueView(Model):
    """A month's revenue against target, for one seller (mine) or the team."""

    scope: Literal["mine", "team"]
    month: date
    currency: str
    # How much of the month has gone, 0 to 1 (India time).
    month_gone: float
    target: int | None
    target_source: Literal["own", "split", "organisation", "sellers"] | None
    won: int
    deals: int
    # Won this month with no amount (before amounts were asked, or added by a file).
    amount_not_set: int
    needs: RevenueNeedsView | None
    sellers: tuple[SellerRevenueView, ...] = ()
    # The team's month: what was won on each of its days so far, day 1 first, India time.
    # They add up to ``won``. Empty for one seller's own month.
    won_by_day: tuple[int, ...] = ()


class RevenueTargetLine(Model):
    person_id: UUID
    name: str
    # The seller's own target this month, or None.
    own: int | None
    # Their even share of the organisation's target when they have no own target.
    split: int | None


class OneSaleView(Model):
    """What one sale is worth in every estimate (``one_sale.py``)."""

    # None: nothing is known, and a page says how many leads, never an amount.
    amount: int | None
    source: Literal["own", "typed", "few"] | None
    # The sales an average is of.
    sales: int
    # Whether an amount somebody types now would count.
    can_type: bool
    # What was typed counts for good, however many sales there are.
    stays: bool
    # One sale is worth what the company earns on it, not the price of what it sold.
    earned: bool
    # The sales lie far apart: their lowest and their highest; ``amount`` is the middle one.
    low: int | None = Field(default=None, exclude_if=lambda v: v is None)
    high: int | None = Field(default=None, exclude_if=lambda v: v is None)


class RevenueTargetsView(Model):
    month: date
    currency: str
    organisation: int | None
    sellers: tuple[RevenueTargetLine, ...]
    sellers_set_own: bool
    typical_deal: int | None
    one_sale: OneSaleView
    # What the workspace set for Home's money card, or None: the usual 5 in 100.
    wins_in_100: int | None = None
    # The company's price list, where one price is not enough.
    prices: tuple[PriceListLine, ...] = Field(default=(), exclude_if=lambda v: not v)
    revision: int
    can_manage: bool


class RevenueSplitLine(Model):
    key: str
    label: str
    won: int
    deals: int


class RevenueBreakdownView(Model):
    """Revenue won in a period, by seller and by side (Growth, Analytics)."""

    days: int
    currency: str
    won: int
    deals: int
    amount_not_set: int
    by_seller: tuple[RevenueSplitLine, ...]
    by_side: tuple[RevenueSplitLine, ...]


# ----- the outreach log (v1.95, owner 22 Nov 2026; lead_desk/outreach.py) -----------------

TouchChannel = Literal[
    "whatsapp", "sms", "email", "call", "messenger", "instagram", "in_person", "other"
]
OutreachMode = Literal["off", "show", "warn", "block"]
OutreachVerdict = Literal["ok", "warn", "block"]
OverrideReason = Literal["lead_asked", "time_sensitive", "wrong_count", "other"]


class OutreachReason(Model):
    """Why the guard says what it says: a code, the plain words, and how strong it is here
    (``show`` is only shown: the channel's mode is Show only)."""

    code: str
    words: str
    level: Literal["show", "warn", "block"]


class OutreachCounts(Model):
    today: int
    # The last 7 days (a rolling window, the same as the limit), not the calendar week.
    week: int
    # Counted touches since the lead last wrote (or ever): the cool-off's streak.
    unanswered: int
    calls_week: int


class OverrideHint(Model):
    possible: bool
    who: Literal["manager"] = "manager"


class OutreachGuard(Model):
    """The touch counter and cadence guard for one lead and one channel (spec §3.3): the same
    shape in the app, the bulk check and the public API. ``words`` is the counter line:
    "Last touched 2 days ago · 3 touches this week"."""

    lead_id: UUID | None
    would_create: bool = False
    channel: TouchChannel
    mode: OutreachMode
    verdict: OutreachVerdict
    reasons: tuple[OutreachReason, ...]
    words: str
    last_touch_at: datetime | None
    counts: OutreachCounts
    next_ok_at: datetime | None = None
    quiet_until: datetime | None = None
    opted_out: bool = False
    # A send now would be a reply in the lead's 24-hour window: never counted.
    in_reply_window: bool = False
    override: OverrideHint
    override_id: UUID | None = None
    reservation_id: UUID | None = None


class TouchAttachment(Model):
    kind: Literal["image", "video", "document", "audio", "quote"]
    name: str = Field(max_length=200)
    bytes: int | None = Field(default=None, ge=0)
    sha256: str | None = Field(default=None, max_length=64)


class TouchCallEvidence(Model):
    outcome: Literal["connected", "not_connected", "unknown"]
    confirmation: str | None = None
    duration_seconds: int | None = None
    ring_seconds: int | None = None


class TouchView(Model):
    """One outbound touch, for the timeline line and the touch sheet."""

    touch_id: UUID
    call: TouchCallEvidence | None = Field(default=None, exclude_if=lambda value: value is None)
    lead_id: UUID
    # The lead's display name, for lists of many leads' touches ("By message"); None for a
    # lead in the Bin.
    lead_name: str | None = None
    channel: TouchChannel
    content_kind: str
    initiated: Literal["outreach", "reply"]
    sender_type: Literal["person", "automation"]
    # Who: the person (in Sales X-Ray, or the one a person's tool speaks for), else the
    # automation or outside sender's label ("sx-engage", "First reply").
    by_name: str
    person_id: UUID | None = None
    sender_id: UUID | None = None
    sender_label: str | None = None
    automation: str | None = None
    via: str
    provider: str | None = None
    summary: str | None = None
    template_name: str | None = None
    attachment: dict[str, Any] | None = None
    status: str
    # Why a WhatsApp message didn't go, in plain words.
    error: str | None = Field(default=None, exclude_if=lambda value: value is None)
    status_at: datetime | None = None
    sent_at: datetime
    counted: bool
    verdict: OutreachVerdict = "ok"
    after_block: bool = False
    # A manager's "send anyway": who and why ("Sent anyway by Shivam: lead asked for it").
    override_by_name: str | None = None
    override_reason: str | None = None
    replied_at: datetime | None = None
    event_id: UUID | None = None


class TouchPage(Model):
    touches: tuple[TouchView, ...]
    next_cursor: str | None = None


class TouchLogged(Model):
    """A logged touch and the counter after it."""

    touch: TouchView
    outreach: OutreachGuard


class TouchCommand(Command):
    """Log a touch made outside the app's own sends ("Log a touch": a call from another phone,
    an email from Gmail, a PDF handed over), or a mailto/sms link the app opened."""

    command_id: UUID
    channel: TouchChannel
    via: Literal["manual", "app_link"] = "manual"
    content_kind: Literal["text", "template", "file", "quote", "link", "call", "voice"] | None = (
        None
    )
    summary: str | None = Field(default=None, max_length=280)
    attachment: TouchAttachment | None = None
    sent_at: AwareDatetime | None = None
    # The manager's "send anyway" this touch uses (POST /leads/{id}/overrides).
    override_id: UUID | None = None


class OutreachChannelMode(Model):
    people: OutreachMode
    automations: OutreachMode


class SendHours(Model):
    # 0 is Monday.
    days: tuple[int, ...]
    start: str
    end: str


class OutreachRules(Model):
    """Lead rules › Outreach limits (``lead_desk_settings.config["outreach"]``)."""

    revision: int
    enabled: bool
    per_day: int
    per_week: int
    rest_after: int
    rest_days: int
    # The sending hours set here; None: the team's work hours, else 10:00-20:00 Mon-Sat.
    quiet: SendHours | None
    # The hours the guard uses now (``quiet``, else the work hours, else the default).
    hours_in_use: SendHours
    modes: dict[str, OutreachChannelMode]
    keep_reply_words: bool
    never_lead: tuple[str, ...]
    can_edit: bool


class ChannelModeCommand(Command):
    people: OutreachMode
    automations: OutreachMode


class SendHoursCommand(Command):
    days: tuple[int, ...] = Field(min_length=1, max_length=7)
    start: str = Field(pattern=r"^([01][0-9]|2[0-3]):[0-5][0-9]$")
    end: str = Field(pattern=r"^([01][0-9]|2[0-3]):[0-5][0-9]$")


class OutreachRulesCommand(Command):
    """Owners, admins and managers save the outreach limits; a field left out stays."""

    expected_revision: int = Field(ge=0)
    enabled: bool | None = None
    per_day: int | None = Field(default=None, ge=1, le=10)
    per_week: int | None = Field(default=None, ge=1, le=30)
    rest_after: int | None = Field(default=None, ge=0, le=20)
    rest_days: int | None = Field(default=None, ge=1, le=90)
    # Sent as null: back to the team's work hours.
    quiet: SendHoursCommand | None = None
    modes: dict[TouchChannel, ChannelModeCommand | OutreachMode] | None = None
    keep_reply_words: bool | None = None
    never_lead: tuple[str, ...] | None = Field(default=None, max_length=200)


class OverrideCommand(Command):
    command_id: UUID
    channel: TouchChannel
    reason_key: OverrideReason
    reason_text: str | None = Field(default=None, max_length=200)


class OverrideView(Model):
    override_id: UUID
    lead_id: UUID
    channel: TouchChannel
    reason_key: OverrideReason
    reason_text: str | None
    granted_by_name: str
    expires_at: datetime
    used_at: datetime | None
    guard: OutreachGuard


class BulkGuardCommand(Command):
    lead_ids: tuple[UUID, ...] = Field(min_length=1, max_length=500)
    channel: TouchChannel = "whatsapp"
    sender: Literal["person", "automation"] = "person"


class BulkGuardLead(Model):
    lead_id: UUID
    verdict: OutreachVerdict
    opted_out: bool
    words: str
    next_ok_at: datetime | None = None


class BulkGuard(Model):
    """Counts for many leads: "38 ok · 4 warned · 6 held (3 said stop)"."""

    channel: TouchChannel
    ok: int
    warned: int
    held: int
    said_stop: int
    words: str
    leads: tuple[BulkGuardLead, ...]


class LeadDefaults(Model):
    create: bool = False
    side: Literal["live", "cold"] = "live"
    tags: tuple[str, ...] = Field(default=(), max_length=3)
    assign: Literal["rules", "none"] = "none"


class SenderView(Model):
    sender_id: UUID
    key: str
    label: str
    kind: Literal["automation", "person_tool"]
    person_id: UUID | None
    person_name: str | None
    api_key_id: UUID | None
    api_key_prefix: str | None
    channels: tuple[TouchChannel, ...]
    lead_defaults: LeadDefaults
    guard_mode: Literal["report", "hold"]
    status: Literal["active", "paused"]
    revision: int
    last_seen_at: datetime | None
    touches_week: int = 0


class Senders(Model):
    senders: tuple[SenderView, ...]


class LeadDefaultsCommand(Command):
    create: bool = False
    side: Literal["live", "cold"] = "live"
    tags: tuple[str, ...] = Field(default=(), max_length=3)
    assign: Literal["rules", "none"] = "none"


class SenderCommand(Command):
    """Owners and admins register an outside sender and bind it to one API key."""

    command_id: UUID
    key: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{1,39}$")
    label: str = Field(min_length=1, max_length=80)
    kind: Literal["automation", "person_tool"]
    person_id: UUID | None = None
    api_key_id: UUID | None = None
    channels: tuple[TouchChannel, ...] = Field(min_length=1, max_length=8)
    lead_defaults: LeadDefaultsCommand = Field(default_factory=LeadDefaultsCommand)
    guard_mode: Literal["report", "hold"] = "report"


class SenderEdit(Command):
    expected_revision: int = Field(ge=1)
    label: str | None = Field(default=None, min_length=1, max_length=80)
    api_key_id: UUID | None = None
    channels: tuple[TouchChannel, ...] | None = Field(default=None, min_length=1, max_length=8)
    lead_defaults: LeadDefaultsCommand | None = None
    guard_mode: Literal["report", "hold"] | None = None


class SenderPause(Command):
    expected_revision: int = Field(ge=1)
    paused: bool = True


class OutreachHero(Model):
    """The Outreach view's one hero for the chosen filter: "142 touches · 38 leads · 9 replied"
    and one plain sentence ("6 were sent past a limit")."""

    touches: int
    leads: int
    replied: int
    past_limit: int
    # Leads the chosen person added in the period (``by=person:``); None for other filters.
    leads_added: int | None = None
    period: str
    words: str
    sentence: str


class OutreachLeadRow(Model):
    """One lead the chosen person added or touched (By lead), with what it received."""

    lead_id: UUID
    name: str
    added_by_person_id: UUID | None
    added_by_name: str | None
    added_at: datetime
    # Its touches in the filter and period, and the newest of them.
    touches: int
    last_touch_at: datetime | None
    replied: bool
    # What this lead received, oldest first (up to 20 in the filter and period).
    received: tuple[TouchView, ...]


class OutreachFilterView(Model):
    view: Literal["leads", "touches"]
    by: str | None
    channel: str | None
    date_from: date
    date_to: date
    replied: Literal["any", "replied", "no_reply"]
    over: bool
    # A seller's view is their own: the By filter is locked to them.
    locked_to_self: bool


class OutreachPage(Model):
    """GET /outreach: "what the owner sent" (spec §5). ``leads`` for view=leads, ``touches``
    for view=touches; the other is empty."""

    filter: OutreachFilterView
    hero: OutreachHero
    leads: tuple[OutreachLeadRow, ...] = ()
    touches: tuple[TouchView, ...] = ()
    next_cursor: str | None = None


LeadEventView.model_rebuild()
LeadDetail.model_rebuild()
