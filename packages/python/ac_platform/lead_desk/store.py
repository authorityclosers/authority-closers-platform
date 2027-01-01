"""Lead Desk reads and writes for one workspace and one signed-in person.

Who sees what: a seller sees the leads they own (and ones they added); an
owner or admin of the workspace sees every lead, the team and the sources.
Every change to a lead adds a history event; nothing is deleted, except leads an
owner or admin deletes after a confirm (deletion.py), and that is audited.
"""

from __future__ import annotations

import contextlib
import hashlib
import json
from collections import Counter
from collections.abc import AsyncIterator, Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, time, timedelta
from typing import Any, Final, Literal, NamedTuple
from uuid import UUID, uuid4, uuid5
from zoneinfo import ZoneInfo

from sqlalchemy import and_, case, delete, false, func, or_, select, text, true, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.audit.service import AuditRepository
from ac_platform.conversation_intelligence.synthetic_import_models import (
    ConversationSandboxOrganisation,
)
from ac_platform.identity import person_photos
from ac_platform.identity.models import Person
from ac_platform.lead_desk import (
    allocation,
    apns,
    bell,
    call_marks,
    campaigns,
    choices,
    deletion,
    duplicate_queue,
    list_lines,
    months,
    older_leads,
    outreach,
    owner_words,
    permission,
    price_talk,
    purposes,
    reassign_guard,
    recording_guard,
    refunds,
    reports,
    routing_rules,
    worths,
)
from ac_platform.lead_desk import breaks as call_breaks
from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk import interest as interests
from ac_platform.lead_desk import meetings as meeting_rows
from ac_platform.lead_desk import tags as lead_tags
from ac_platform.lead_desk import tasks as task_book
from ac_platform.lead_desk.call_evidence import voicemail as heard_voicemail
from ac_platform.lead_desk.call_marks import PRIVATE_CALL as PRIVATE_CALL
from ac_platform.lead_desk.capture import (
    REFERENCE_KEYS,
    CaptureError,
    bounded_payload,
    display_name,
    extract,
    flatten,
    normalise_phone,
)
from ac_platform.lead_desk.contracts import (
    APP_CHANGE_UNDO_DAYS,
    DEAL_AMOUNT_MAX,
    PHONE_CHECKS,
    REASSIGN_REASONS,
    SAY_ASK,
    ActivityItem,
    ActivityKind,
    ActivityPage,
    AlertText,
    AppCallRecordingTarget,
    Badge,
    Board,
    BoardColumn,
    BoardGroup,
    BreakTime,
    BreakView,
    BringBack,
    BulkDone,
    BulkLeads,
    CallMistake,
    CallOutcome,
    CallOutcomes,
    CallOutcomesResult,
    CallPrivacy,
    CallReport,
    CallReportState,
    CampaignRow,
    CampaignStatusCommand,
    ConversionView,
    Counts,
    DayCalls,
    DayCount,
    DayOutcome,
    DeleteLeads,
    Desk,
    DeviceCommand,
    Disposition,
    Effort,
    FieldValue,
    FilledCall,
    FollowUp,
    GroupRow,
    LeadDetail,
    LeadDue,
    LeadEdit,
    LeadEventView,
    LeadMade,
    LeadMatch,
    LeadPage,
    LeadPrice,
    LeadRow,
    LeadSales,
    LeadsDeleted,
    LeadSince,
    LeadSort,
    LeadsPerDay,
    ListLine,
    ListName,
    Me,
    MeetingClosed,
    MeetingCommand,
    MeetingDone,
    MeetingInput,
    MessageSent,
    MessageTemplate,
    Moved,
    MoveOption,
    NewLead,
    NoteCommand,
    Numbers,
    Outcomes,
    Performance,
    PermitState,
    PhoneBook,
    PhoneHealth,
    PhoneLog,
    PhoneLogCall,
    PhoneLogged,
    PhoneLogResult,
    PhoneReport,
    PipelineReport,
    ReasonCount,
    ReasonOption,
    Reassign,
    RecordingCall,
    Reopen,
    RepOption,
    RepRules,
    RepView,
    ResultUndo,
    SellerCalls,
    SellerEffort,
    SellerOutcome,
    SettingsCommand,
    SettingsView,
    SideCounts,
    SideDay,
    SideEffort,
    StageChoice,
    StageCount,
    StageMove,
    StageSuggestion,
    TagChip,
    TakingLeads,
    Team,
    TeamPool,
    ToCallToday,
    TouchView,
    Unanswered,
    UndoResultView,
    WorkDay,
    WorkHoursCommand,
    WorkHoursView,
)

# Re-exported: many modules import DeskError from here.
from ac_platform.lead_desk.errors import DeskError as DeskError
from ac_platform.lead_desk.facets import rupees
from ac_platform.lead_desk.history import HISTORY, NOT_INBOUND, inbound_only, on_desk, worked
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.lead_desk.journey import pipelines, signals, transitions
from ac_platform.lead_desk.journey.engine import not_undone
from ac_platform.lead_desk.journey.templates import MILESTONE_WORDS
from ac_platform.lead_desk.leakage import settings as leakage_settings
from ac_platform.lead_desk.list_tools import (
    attribution,
    contact_numbers,
    number_candidates,
    unique_number_leads,
)
from ac_platform.lead_desk.models import (
    Lead,
    LeadConversion,
    LeadDealAmount,
    LeadDeskSettings,
    LeadDevice,
    LeadEvent,
    LeadMeeting,
    LeadRep,
    LeadSource,
)
from ac_platform.lead_desk.money.line import money_line, promise_task
from ac_platform.lead_desk.products import wants as lead_wants
from ac_platform.lead_desk.products.line import sale_line
from ac_platform.lead_desk.say import prices as say_prices
from ac_platform.lead_desk.scheduler import OVERDUE_FROM as TASK_OVERDUE_FROM
from ac_platform.lead_desk.sides import Side, is_cold, older_enquiry, on_side
from ac_platform.lead_desk.stop_line import stop_line, told_already
from ac_platform.lead_desk.vocabulary import (
    CHANNEL_LABELS,
    CLOSED_STAGES,
    IMPORTED_LOST,
    MERGED_DUPLICATE,
    MERGED_WORDS,
    MESSAGE_TEMPLATES,
    NEEDS_FOLLOW_UP,
    NOT_A_LEAD,
    OPEN_STAGES,
    OVERDUE_AFTER,
    REASON_LABELS,
    SOURCE_LABELS,
    STAGE_LABELS,
    TEMPLATE_KEYS,
    TEMPLATE_LABELS,
    UPCOMING_DAYS,
    is_overdue,
    retry_after,
    stage_after_connected,
    stage_after_not_connected,
)
from ac_platform.lead_desk.work_views import (
    FollowUpWhen,
    WorkView,
    call_backs_first,
    call_order,
    count_steps,
    in_step,
    in_view,
    in_when,
)
from ac_platform.tenancy.models import Membership
from ac_platform.tenancy.roles import roles_with

MANAGERS = frozenset(roles_with("leads.manage"))
# A lead that came in by itself rings the bell only this soon after it arrived
# (push.WINDOW): one a source delivers later is no news.
NEW_LEAD_FRESH = timedelta(hours=2)
# Deleting leads stays with owners and admins (Roles B: not Sales managers).
DELETERS = frozenset(roles_with("leads.delete"))
# Reading the team's leads (team.view): managers, and Viewers who change nothing.
SEERS = frozenset(roles_with("team.view"))
# A phone alert names a task due within this of now (task_push reminds up to two hours
# before an in-person meeting).
TASK_ALERT_WINDOW = timedelta(hours=2)
# When a lead reached the business (migration 0139): the time its source gave, else when
# it was filed. Counts of what came in read it; how fast someone called reads created_at,
# since nobody could call a lead before it was filed (owner, 26 Oct 2026, dev report #7).
ARRIVED = func.coalesce(Lead.received_at, Lead.created_at)
# New leads that came in this recently are "just in" on a grouped alert: "5 new leads",
# and from forty on "40+ new leads" (owner, 26 Oct 2026, dev report #3).
JUST_IN = timedelta(minutes=15)
MANY_NEW = 40
WhyKind = Literal["due", "new", "retry", "later", "open", "closed", "waiting"]
SELLER_ROLES = roles_with("leads.work")
# Who sells: new leads go by themselves to sellers, never to owners (owner, 2 Nov 2026).
SELLER_ROLE = "member"
# Who takes new leads by default (``takes_new_leads``): sellers and sales managers.
TAKERS = frozenset({SELLER_ROLE, "manager"})
AI_MEMORY = "ai_memory"  # a line of what the AI remembers (ai_replies.memory_store)
QUEUE_LIMIT = 30
UPCOMING_LIMIT = 20
PAGE_SIZE = 50
# My work includes assignments and follow-up tasks; bookkeeping stays out.
WORK_KINDS = (
    "call",
    "result",
    "note",
    "stage",
    "meeting",
    "message",
    "scheduled",
    "task",
    "assigned",
    "reassigned",
)
# The team's day (Home's Team today, 27 Oct 2026) adds the leads given out and the leads
# that came in.
TEAM_KINDS = (*WORK_KINDS, "assigned", "reassigned", "captured")
# A person's line on an old lead kept as history that makes it work again (owner, 3 Nov 2026:
# "a call, a stage change or a follow-up"; also a meeting, a message, a task, or giving it to
# someone). A note alone does not.
REVIVING_KINDS = frozenset(
    {"call", "result", "stage", "meeting", "message", "scheduled", "task", "assigned", "reassigned"}
)
WORK_PAGE = 100
# Days back from today's start for "this week" and "this month".
BACK_DAYS: dict[str, int] = {"today": 0, "week": 6, "month": 29}
# Leads per day reads at most this many days at once.
PER_DAY_MAX = 92


def business_day(day: date) -> datetime:
    """The business's day ``day`` starts at midnight in India: as UTC."""
    return datetime.combine(day, time.min, tzinfo=IST).astimezone(UTC)


DEVICES_PER_PERSON = 5
DEFAULT_MAX_OPEN = 50
# Calls the phone logged by itself (UX study item 5): the phone book is the leads
# a person can see, newest first. Every call-history row the phone sends is kept, however
# old (owner, 20 Nov 2026: "No data should be deleted ... every call, everything needs to
# be there"; a 7-day cut dropped older rows); the bound only refuses a broken clock.
PHONE_BOOK_LIMIT = 20000
PHONE_LOG_MAX_DAYS = 3650
PHONE_LOG_NAMESPACE = UUID("0d0b7c52-6f1e-4c55-9d8e-5a3f2b8e1c47")
PHONE_DIRECTIONS = frozenset({"outgoing", "incoming", "missed", "rejected", "blocked"})
# Attempts with no outcome are filled in later from what the seller's phone kept (owner via
# the orchestrator, 2 Nov 2026): this far back, and only on the seller's own dials.
OUTCOME_FILL_DAYS = 30
OUTCOME_NAMESPACE = UUID("d9dc3ee0-38f1-40f1-aeb9-c5fe65c4a025")
# Each seller's phone setup (UX study item 7) lives under this key of the
# workspace's Lead Desk settings, one entry per person. It is the app's own report,
# not a manager's setting, so writing it never changes the settings revision.
PHONES_KEY = "phones"
# Every phone a seller uses, by install, beside PHONES_KEY (their newest phone, as
# before): {person: {install: report}} (phone personas ph1-55 and ph1-46, 1 Nov 2026:
# one entry per seller hid their second phone from Team and Connections).
PHONE_DEVICES_KEY = "phone_devices"
# A seller's installs kept, newest first; one not heard from in this long is left out.
PHONE_DEVICES_KEPT = 5
PHONE_DEVICE_STALE = timedelta(days=30)
# A phone keeps offering a recording for 14 days (no network, app closed, sign-in needed):
# its call is found and logged for as long.
RECORDING_CALL_WITHIN = timedelta(days=14)
# Auto-reassign moves leads that came in this recently; older uncalled ones stay put.
SWEEP_DAYS = 3
# Leads named in one question to the database.
ASKED_AT_ONCE = 10_000
# The calls report covers at most this many days at once.
REPORT_DAYS = 92
# A missed call waits on the desk this long for a call back.
CALL_BACK_DAYS = 3
# How long a call of mine waits for its answer before it stops asking (teardown #3).
UNANSWERED_WINDOW = timedelta(hours=12)
ANSWER_SLACK = timedelta(minutes=30)
# A dialer call this close to a call the app already logged is that same call.
IN_APP_BEFORE = timedelta(minutes=2)
IN_APP_AFTER = timedelta(minutes=20)
# Directions that are not a call out (Home's Attempted, owner 30 Oct 2026).
NOT_OUT = frozenset({"incoming", "missed", "rejected", "blocked"})
# Calls read at once for a window (a team's month).
CALL_ROWS = 20000
DEFAULT_SETTINGS: dict[str, Any] = {
    "auto_reassign": False,
    "reassign_minutes": 10,
    "default_country": "91",
    "show_full_phones": False,
    # The open-lead limit of a seller with no rules of their own; None: no limit.
    "default_max_open": DEFAULT_MAX_OPEN,
    # Languages are preferred: a lead nobody free speaks still goes to someone.
    "strict_language": False,
    # Sellers can give their own leads to a colleague, with a reason (owner, Wise Life,
    # 19 Nov 2026: a workspace switch; owners and admins always can).
    "sellers_reassign": False,
    # The desktop layout (switch desktop_calm, BUILD-PLAN S0): the company default. "choose"
    # (22 Dec 2026): classic until each person picks, and each is invited once to try the new
    # one (layout_prefs.py). An owner or admin (Settings, Company) or a platform admin action
    # (org.set_desktop_ui) can set "classic" or "calm" (the new layout) for everyone instead.
    # A person's own pick beats it. Phones never change with it.
    "desktop_ui": "choose",
}
DESKTOP_UIS = ("classic", "calm", "choose")
IST = ZoneInfo("Asia/Kolkata")
# The pipeline board (Lead OS): cards per column per page.
BOARD_CARDS = 25
# Where a lead is reopened when its old stage is gone: a not-connected reason for a lead
# reopened to Couldn't reach without one.
REOPEN_NC_REASON = "other"
# Meta's Lead Ads Testing Tool fills the answers with "<test lead: dummy data for …>".
# Since 21 Oct 2026 capture files such leads as test data (connectors.meta.is_test_lead);
# leads captured before that came in with test_data false, and the Test data filter
# still finds them by this name.
META_TEST_LEAD = older_leads.META_TEST_LEAD


@dataclass(frozen=True, slots=True)
class Viewer:
    person_id: UUID
    tenant_id: UUID
    role: str
    name: str
    # The sign-in session, for audit events (a lead delete).
    session_id: UUID | None = None

    @property
    def can_manage(self) -> bool:
        return self.role in MANAGERS

    @property
    def can_delete(self) -> bool:
        return self.role in DELETERS

    @property
    def can_see_team(self) -> bool:
        return self.role in SEERS


@dataclass(frozen=True, slots=True)
class _Rep:
    state: allocation.RepState
    role: str
    row: LeadRep | None


def desktop_ui(config: Mapping[str, Any]) -> Literal["classic", "calm", "choose"]:
    """A workspace's desktop layout from its settings: the default when it never set one,
    classic for anything unknown."""
    value = config.get("desktop_ui", DEFAULT_SETTINGS["desktop_ui"])
    return "calm" if value == "calm" else "choose" if value == "choose" else "classic"


def utcnow() -> datetime:
    return datetime.now(UTC)


def default_cap(config: Mapping[str, Any]) -> int | None:
    """The open-lead limit of a seller with no rules of their own; None: no limit."""
    value = config.get("default_max_open", DEFAULT_MAX_OPEN)
    return int(value) if value is not None else None


def over_cap(open_leads: int, cap: int | None) -> int:
    return max(0, open_leads - cap) if cap is not None else 0


def _team_config(config: Mapping[str, Any]) -> dict[str, Any]:
    """The team engine's part of the desk settings (nudges)."""
    return dict(config.get("team") or {})


async def owner_names(db: AsyncSession, ids: Iterable[UUID | None]) -> dict[UUID, str]:
    """The names of the people who own these leads (for inbox rows)."""
    wanted = {value for value in ids if value is not None}
    if not wanted:
        return {}
    people = (await db.scalars(select(Person).where(Person.id.in_(wanted)))).all()
    return {person.id: person_name(person) for person in people}


def person_name(person: Person | None) -> str:
    if person is None:
        return "A teammate"
    if person.display_name and person.display_name.strip():
        return person.display_name.strip()
    if person.first_name and person.first_name.strip():
        return person.first_name.strip()
    if person.email:
        return person.email.split("@", 1)[0]
    return "A teammate"


def content_ref(record: Mapping[str, Any]) -> str:
    """A stable id for a record that has none, so re-imports don't duplicate it."""
    encoded = json.dumps(record, sort_keys=True, ensure_ascii=False, default=str)
    return "h:" + hashlib.sha256(encoded.encode()).hexdigest()[:40]


def joined_id(source: str, record: str, lead_id: UUID) -> UUID:
    """The history line of one source record on the lead it joined, always the same: the
    record read again is told from a new enquiry by it."""
    return uuid5(lead_id, f"joined:{source}:{record}")


# The numbers a lead keeps besides its main one (LeadEdit.phone_numbers).
MORE_NUMBERS = 5


class NumberPlaced(NamedTuple):
    """A lead's numbers once a row's number is its main one: the main number, the more
    numbers, and whether those changed (else the lead's payload stays as it is)."""

    phone: str
    more: tuple[str, ...]
    more_changed: bool


def place_number(
    phone: str | None,
    payload: Mapping[str, Any],
    number: str,
    *,
    replace: bool,
    default_country: str,
) -> NumberPlaced | Literal["same", "kept", "full"]:
    """A row's number as a lead's main number (an import's Fill blanks or Replace).

    "same": it already is. "kept": Fill blanks, and the lead has another main number.
    "full": Replace, and the old main number has no room among the lead's more numbers;
    a number is never dropped. Else the old main number goes first among the more numbers
    and the row's number leaves them, so no number is there twice."""
    if number == phone:
        return "same"
    if phone is not None and not replace:
        return "kept"
    more = [
        value
        for value in contact_numbers(phone, payload, default_country=default_country)
        if value != phone
    ]
    after = [*([phone] if phone else []), *(value for value in more if value != number)]
    if len(after) > MORE_NUMBERS:
        return "full"
    return NumberPlaced(number, tuple(after), after != more)


def first_call_minutes(created_at: datetime, first_contact_at: datetime | None) -> int | None:
    """Speed to lead: whole minutes from the lead arriving to its first call."""
    if first_contact_at is None:
        return None
    return max(0, round((first_contact_at - created_at).total_seconds() / 60))


def counted_phone_call(data: Any) -> bool:
    """A call the phone logged by itself that counts in a day: any call out, or one taken."""
    if isinstance(data, dict) and data.get("via") == "dialler_recording":
        return data.get("connected") is True
    if not isinstance(data, dict) or data.get("via") != "phone":
        return False
    return data.get("direction") == "outgoing" or (
        data.get("direction") == "incoming" and data.get("connected") is True
    )


def _heard_at(entry: Mapping[str, Any]) -> datetime | None:
    """When an install last reported anything: its checklist, its call history or its
    newest recording."""
    moments: list[datetime] = []
    for name in ("reported_at", "synced_at", "recording_reported_at"):
        value = entry.get(name)
        if isinstance(value, str):
            with contextlib.suppress(ValueError):
                at = datetime.fromisoformat(value)
                moments.append(at if at.tzinfo else at.replace(tzinfo=UTC))
    return max(moments) if moments else None


def keep_device(mine: Any, report: Mapping[str, Any], now: datetime) -> dict[str, Any]:
    """A seller's installs with this report merged into its own (``device_id``): a checklist
    keeps the install's call-history look, and a look keeps its checklist. Installs not
    heard from in PHONE_DEVICE_STALE drop out; at most PHONE_DEVICES_KEPT stay, newest
    first. Read only by Team and Connections; nothing about a call or a number."""
    kept = {
        install: dict(entry)
        for install, entry in (mine.items() if isinstance(mine, dict) else ())
        if isinstance(install, str) and isinstance(entry, dict)
    }
    device = report.get("device_id")
    if isinstance(device, str) and device:
        kept[device] = {**kept.get(device, {}), **report, "device_id": device}
    fresh = [
        (heard, install)
        for install, entry in kept.items()
        if (heard := _heard_at(entry)) is not None and now - heard <= PHONE_DEVICE_STALE
    ]
    fresh.sort(reverse=True)
    return {install: kept[install] for _, install in fresh[:PHONE_DEVICES_KEPT]}


def phone_devices(config: Mapping[str, Any], person: str, now: datetime) -> list[dict[str, Any]]:
    """A seller's phones, newest first: each install's own report. Their newest report
    (PHONES_KEY, all there was before installs were kept apart) lies under its install's
    own and always shows; another install not heard from in PHONE_DEVICE_STALE doesn't."""
    stored = config.get(PHONE_DEVICES_KEY)
    mine = stored.get(person) if isinstance(stored, dict) else None
    kept: dict[str, dict[str, Any]] = {
        install: dict(entry)
        for install, entry in (mine.items() if isinstance(mine, dict) else ())
        if isinstance(install, str) and isinstance(entry, dict)
    }
    legacy = config.get(PHONES_KEY)
    newest = legacy.get(person) if isinstance(legacy, dict) else None
    current: str | None = None
    if isinstance(newest, dict):
        install = newest.get("device_id")
        current = install if isinstance(install, str) else ""
        kept[current] = {**newest, **kept.get(current, {})}
    epoch = datetime.min.replace(tzinfo=UTC)
    entries = [
        entry
        for install, entry in kept.items()
        if install == current
        or ((heard := _heard_at(entry)) is not None and now - heard <= PHONE_DEVICE_STALE)
    ]
    return sorted(entries, key=lambda entry: _heard_at(entry) or epoch, reverse=True)


def phone_health(entry: Any) -> PhoneHealth | None:
    """A seller's phone from its stored report, or None when it never reported."""
    if not isinstance(entry, dict) or not isinstance(entry.get("reported_at"), str):
        return None
    raw = entry.get("checks")
    checks = {
        name: bool(raw[name]) for name in PHONE_CHECKS if isinstance(raw, dict) and name in raw
    }
    synced = entry.get("synced_at")
    return PhoneHealth(
        reported_at=datetime.fromisoformat(entry["reported_at"]),
        app_version=entry.get("app_version") if isinstance(entry.get("app_version"), str) else None,
        family=entry.get("family") if isinstance(entry.get("family"), str) else None,
        checks=checks,
        done=sum(checks.values()),
        total=len(checks),
        call_log_on=checks.get("callLog", False),
        synced_at=datetime.fromisoformat(synced) if isinstance(synced, str) else None,
    )


def hours_view(hours: work_hours.WorkHours | None, now: datetime) -> WorkHoursView | None:
    if hours is None:
        return None
    inside = work_hours.inside(hours, now)
    return WorkHoursView(
        days=hours.days,
        start=hours.start.strftime("%H:%M"),
        end=hours.end.strftime("%H:%M"),
        pause_leads=hours.pause_leads,
        inside=inside,
        next_start=None if inside else work_hours.next_start(hours, now),
        timezone=work_hours.IST.key,
        breaks=tuple(
            BreakTime(start=begins.strftime("%H:%M"), end=ends.strftime("%H:%M"))
            for begins, ends in hours.breaks
        ),
        days_off=hours.days_off,
    )


class CallRow(NamedTuple):
    """A call as Recent Calls lists it, and its lead's side."""

    event_id: UUID
    actor: UUID | None
    lead_id: UUID
    at: datetime
    data: dict[str, Any]
    side: str = "inbound"


SIDES: tuple[Side, Side] = ("inbound", "cold")

# How far ahead a person may plan a lead's next call.
FOLLOW_UP_WITHIN: Final = timedelta(days=366)
FOLLOW_UP_WORDS: Final = "Pick a follow-up time in the next year that's still ahead."


def interest_key(column: Any) -> Any:
    """SQL for ``allocation.key``: lower case, hyphens as spaces, single spaces."""
    return func.btrim(
        func.regexp_replace(func.replace(func.lower(column), "-", " "), r"\s+", " ", "g")
    )


def search_needle(search: str) -> str:
    """What a search matches anywhere in a name, company or city: its words with one space
    between them (persona QA, 31 Oct 2026: "prasad  pandey" found nothing)."""
    return f"%{' '.join(search.split())[:80]}%"


def call_out(data: Mapping[str, Any]) -> bool:
    """A call out (Home's Attempted): not a call in, a missed, rejected or blocked call."""
    return data.get("direction") not in NOT_OUT


def is_dial(data: Mapping[str, Any]) -> bool:
    """A Call-button dial (``/calls/phone``): its seconds are the seller's time away from the
    app while the phone's dialer was open, never talk time (owner via the orchestrator, 31 Oct
    2026: "Talk time 1 min" with no phone duration behind it). New dials say so
    (``estimated``); older ones are known by their shape when read: no ``via`` or
    ``direction``, not simulated, no recording. No saved row changes."""
    return data.get("estimated") is True or (
        "via" not in data
        and "direction" not in data
        and data.get("simulated") is False
        and not data.get("submission_id")
        and not data.get("recording")
    )


def away_seconds(data: Mapping[str, Any]) -> int:
    """A dial's time away from the app while the phone hasn't timed it: an estimate."""
    if not is_dial(data) or PHONE_SECONDS in data:
        return 0
    return max(0, int(data.get("duration_seconds") or 0))


def call_seconds(data: Mapping[str, Any]) -> int:
    """Talk time: the phone's own duration (for a dial, the one its call log matched later),
    never a dial's time away."""
    if is_dial(data):
        return max(0, int(data.get(PHONE_SECONDS) or 0))
    return max(0, int(data.get("duration_seconds") or 0))


def dial_placed(data: Mapping[str, Any], at: datetime, synced_at: datetime | None) -> bool:
    """A Call-button dial counts once the phone's own call log shows it (any seconds) or its
    seller answered "We talked". When that phone's call history was read after the dial
    (``synced_at``) without it, the seller backed out of the dialler: never placed, counted
    nowhere (phone personas, 1 Nov 2026, ph2-13). No capture (web, capture off), or no look
    since: it counts, as before. Other calls are always placed."""
    if not is_dial(data) or PHONE_SECONDS in data or data.get(TALKED) is True:
        return True
    return synced_at is None or synced_at <= at + DIAL_MATCH


def call_answered(data: Mapping[str, Any]) -> bool:
    """Connected, by the phone's own evidence alone (Dipak's honest numbers, the orchestrator,
    3 Nov 2026): talk seconds the phone measured, the phone's log said so, or a transcript (the
    call's recording). The seller's "We talked" alone is not (a back-out from the dialler
    answered "We talked" read Connected), and a dial's time away is none of these.

    A call whose recording the AI heard as no conversation (a carrier voicemail, a network
    message: ``call_evidence.voicemail``) is not connected, whatever its seconds (B07, Dipak
    10 Dec 2026: "8 leads but 12 connected")."""
    if heard_voicemail(data):
        return False
    return (
        call_seconds(data) > 0 or data.get("connected") is True or bool(data.get("submission_id"))
    )


def outcome_known(data: Mapping[str, Any]) -> bool:
    """Whether we know how a call went (owner and Dipak, 2 Nov 2026: 35 Call-button dials
    counted as "not connected" when the phone never said). A call the phone logged or
    recorded, or the seller logged, always says; a Call-button dial only once its phone's
    call log matched it, its recording came in or its seller answered that they didn't
    talk. "We talked" alone leaves it unknown until the phone times it (3 Nov 2026). An
    unknown outcome is neither connected nor not connected. A call heard as voicemail is
    known: not connected (B07)."""
    if heard_voicemail(data):
        return True
    if data.get("confirmation") == "not_confirmed":
        return False
    if not is_dial(data):
        return True
    return (
        PHONE_SECONDS in data
        or data.get(TALKED) is False
        or bool(data.get("submission_id"))
        or bool(data.get("recording"))
    )


def seconds_from(data: Mapping[str, Any]) -> str | None:
    """Where a call's talk seconds came from (owner, 2 Nov 2026): "call_log", the phone's
    call history (a call it logged, or the dial it matched), or "recording", the phone's
    recording of it; None without seconds, or for a sample call."""
    if call_seconds(data) <= 0 or data.get("simulated") is True:
        return None
    if is_dial(data) and PHONE_SECONDS in data:
        return "recording" if data.get(TIMED_BY) == "recording" else "call_log"
    if data.get("via") == "phone":
        return "call_log"
    return "recording"


def _same_call(lead_id: UUID, at: datetime, data: Mapping[str, Any]) -> tuple[UUID, int, str, int]:
    """One phone-logged call, whichever phone or call-history row sent it: its lead, start
    second, direction and length."""
    return (
        lead_id,
        int(at.timestamp()),
        str(data.get("direction") or ""),
        int(data.get("duration_seconds") or 0),
    )


def dial_start(at: datetime, data: Mapping[str, Any]) -> datetime:
    """When a Call-button dial began: its row is written on the way back, its seconds later."""
    return at - timedelta(seconds=max(0, int(data.get("duration_seconds") or 0)))


def dial_for(
    start: datetime, calls: Sequence[tuple[datetime, UUID, Mapping[str, Any]]]
) -> UUID | None:
    """The one Call-button dial among ``calls`` (time, id, data) that started within two
    minutes of a phone-logged call at ``start``; none when there is none or more than one."""
    near = [
        event_id
        for at, event_id, data in calls
        if is_dial(data) and abs(dial_start(at, data) - start) <= DIAL_MATCH
    ]
    return near[0] if len(near) == 1 else None


# Deal amounts and revenue targets are whole rupees for now (migration 0150 keeps the code).
DEAL_CURRENCY = "INR"


def deal_amount(text: str | None) -> int | None:
    """The after-call answer's deal value ("60,000", "₹1.5", digits only by then) in whole
    rupees, or None."""
    if not text:
        return None
    try:
        value = round(float(text))
    except ValueError:
        return None
    return value if 1 <= value <= DEAL_AMOUNT_MAX else None


def lead_side(pipeline: str | None) -> str:
    """Inbound or Cold (migration 0146): only "cold" is Cold; empty is Inbound. An old lead
    kept as history counts with Cold: never late, never a "your lead now" line, and an ad
    or website enquiry from its number brings it back to Inbound (_repeat)."""
    return "cold" if pipeline in NOT_INBOUND else "inbound"


def break_view(gap: call_breaks.Gap) -> BreakView:
    return BreakView(
        start=gap.start,
        end=gap.end,
        minutes=round(gap.length.total_seconds() / 60),
        planned=gap.planned,
        approximate=gap.approximate,
    )


# The marker a phone's call log adds beside a Call-button dial it matched later (kind
# "edited"): the dial's id and the phone's own seconds. The dial itself never changes.
TIMED_CALL = "timed_call"
# Read beside a dial's data, never saved into it: the phone's own seconds for that dial.
PHONE_SECONDS = "phone_seconds"
# A phone-logged call matches the app's dial that started within this of it.
DIAL_MATCH = timedelta(minutes=2)
# Read beside a dial's data, never saved into it: its seller answered "We talked" after it.
TALKED = "talked"
# Read beside a dial its phone timed from a recording (never saved): where the phone's
# seconds came from (the capture session's reconcile, 3 Nov 2026).
TIMED_BY = "timed_by"
# The after-call answer that belongs to a dial comes within this of it.
DIAL_ANSWER = timedelta(minutes=30)
# How long the seller who saved a call's answer may undo it (undo_result).
RESULT_UNDO = timedelta(minutes=5)
# History lines that set where a lead stands: the newest of them is the one an undo may take back.
STANDING_KINDS = ("result", "stage", "meeting", "captured", "repeat")
# Sources that are not someone asking: a file, a sheet, a row added by hand, test data. A
# repeat from any other source is an enquiry (teardown #23).
NOT_ENQUIRIES = frozenset({"manual", "csv", "sheet", "synthetic"})


def missed_call(kind: str, data: Any) -> bool:
    """They called and nobody picked up (or the seller cut it), from the phone's call log."""
    return (
        kind == "call"
        and isinstance(data, dict)
        and data.get("via") == "phone"
        and data.get("direction") in {"missed", "rejected"}
    )


def reached(kind: str, data: Any) -> bool:
    """A later contact that answers a missed call: any call out, a call taken, or a result."""
    if kind == "result":
        return True
    if kind != "call" or not isinstance(data, dict):
        return False
    if data.get("via") == "phone":
        return counted_phone_call(data)
    return not data.get("recording")


class CountedCall(NamedTuple):
    """What a period's numbers keep of one call, so that a team's month of them stays small."""

    lead_id: UUID
    actor: UUID | None
    at: datetime
    side: str
    out: bool
    missed: bool
    contact: bool
    answered: bool
    known: bool
    talk: int
    away: int
    on_phone: call_breaks.Span | None


def counted_call(row: CallRow) -> CountedCall:
    return CountedCall(
        row.lead_id,
        row.actor,
        row.at,
        row.side,
        out=call_out(row.data),
        missed=missed_call("call", row.data),
        contact=reached("call", row.data),
        answered=call_answered(row.data),
        known=outcome_known(row.data),
        talk=call_seconds(row.data),
        away=away_seconds(row.data),
        on_phone=call_breaks.span(row.at, row.data),
    )


def median(values: Sequence[int]) -> int | None:
    if not values:
        return None
    ordered = sorted(values)
    middle = len(ordered) // 2
    if len(ordered) % 2:
        return ordered[middle]
    return round((ordered[middle - 1] + ordered[middle]) / 2)


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def overdue_filter(now: datetime) -> Any:
    """SQL for "more than an hour late": a follow-up time, or a new lead's arrival."""
    late = now - OVERDUE_AFTER
    return or_(
        Lead.next_action_at < late,
        and_(Lead.stage == "new", Lead.next_action_at.is_(None), Lead.created_at < late),
    )


# A lead whose next step is a task other than a call says the task's kind, never "Call
# booked" (hardcore phone QA ph2-24, 1 Nov 2026: a WhatsApp task read "Call booked").
TASK_BOOKED: dict[str, str] = {
    "whatsapp": "WhatsApp booked",
    "email": "Email booked",
    "send_file": "File to send",
    "meeting": "Meeting booked",
    "other": "Task booked",
}


def ago_text(at: datetime, now: datetime) -> str:
    minutes = max(0, round((now - at).total_seconds() / 60))
    if minutes < 1:
        return "just now"
    if minutes < 60:
        return f"{minutes} min ago"
    hours = round(minutes / 60)
    return f"{hours} h ago" if hours < 24 else f"{round(hours / 24)} d ago"


def clock_text(at: datetime) -> str:
    """A time as a seller in India reads it: 3:05 PM."""
    local = at.astimezone(IST)
    return f"{local.hour % 12 or 12}:{local.minute:02d} {'PM' if local.hour >= 12 else 'AM'}"


def _short(name: str, limit: int = 60) -> str:
    name = " ".join(name.split())
    return name if len(name) <= limit else name[: limit - 1] + "…"


def _proper(name: str) -> str:
    """A name as the alert shows it: "asha patil" reads "Asha Patil" (the bell's "New lead"
    line does the same); a name already written with capitals keeps them."""
    return " ".join(word[:1].upper() + word[1:] for word in name.split())


def sent_at(lead: Lead) -> datetime | None:
    """When the person sent the lead, as its source said: the stored time, else a Meta
    form's ``payload.meta.created_time`` (a lead filed before ``received_at`` existed).
    Never ahead of the time it was filed. Bipin, 9 Dec 2026: "we need the time at which
    the lead is originally generated"."""
    if lead.received_at is not None:
        return lead.received_at
    meta = lead.payload.get("meta") if isinstance(lead.payload, dict) else None
    raw = meta.get("created_time") if isinstance(meta, dict) else None
    if lead.source != "meta" or not isinstance(raw, str):
        return None
    try:
        sent = datetime.strptime(raw, "%Y-%m-%dT%H:%M:%S%z")
    except ValueError:
        return None
    return min(sent, lead.created_at) if lead.created_at.tzinfo else sent


def arrived_text(at: datetime, now: datetime) -> str:
    """When a new lead came in, on its phone alert: "7:42 PM, 2 min ago" (owner, 17 Nov 2026:
    the alert says the time)."""
    return f"{clock_text(at)}, {ago_text(at, now)}"


def takes_new_leads(role: str | None, rules: LeadRep | None) -> bool:
    """Whether the lead rules give this person new leads by themselves (owner, 2 Nov 2026:
    leads go to sellers, not owners). A seller or a sales manager does unless they switched
    "Taking new leads" off (owner, Wise Life, 19 Nov 2026: "only salespeople ... and the
    sales manager"); an owner or admin only once they switched it on, saying they also
    sell. Anyone may still be given a lead by hand."""
    if rules is not None:
        return bool(rules.available)
    return role in TAKERS


def _strings(values: Any) -> tuple[str, ...]:
    if not isinstance(values, list):
        return ()
    return tuple(str(item) for item in values if isinstance(item, str) and item.strip())


# An undo of a change an AI app made: the marker event's pointer (ai-writes.md).
UNDO_OF = "undo_of"
# What an app's stage move replaced, kept on its history line for its undo.
APP_BEFORE = "app_before"
# A lead field the call data engine filled from a call (call_data.engine.write_lead).
CALL_FILL = "call_data"


# How far back Home's date can look (owner, 15 Nov 2026).
EFFORT_DAYS_BACK = 90


class LeadDesk:
    def __init__(
        self,
        database: AsyncSession,
        viewer: Viewer,
        *,
        call_mode: Literal["simulated", "phone"] = "simulated",
        sandbox: bool = False,
        now: datetime | None = None,
    ) -> None:
        self.db = database
        self.viewer = viewer
        self.tenant_id = viewer.tenant_id
        self.call_mode = call_mode
        self.sandbox = sandbox
        self.now = now or utcnow()
        self._sequence = 0
        # Which leads the numbers count, read once per request (_counted_leads).
        self._counted: tuple[Any, ...] | None = None
        self._test_company: bool | None = None
        self._interest: interests.Interest | None = None
        # Each pipeline's own stages, read once per request (lists build many rows).
        self._journeys: dict[str, journeys.Journey] = {}
        self._pipelines: tuple[pipelines.Pipeline, ...] | None = None
        # While an app moves many leads at once: its sales, told in one line (paid_push.py).
        self.sales: list[tuple[Lead, LeadEvent]] | None = None
        # A bulk change's frozen selection (``leads(freeze=...)``).
        self.frozen_ids: list[UUID] = []
        # Per routing split, the leads it gave each person, read once and kept current
        # as this request gives more out (an import gives many).
        self._split_given: dict[str, Counter[UUID]] | None = None
        # While a long list comes in, no bell line for each of its leads (Intake.file_sheet).
        self.quiet = False
        # Off while the work is about money a customer owes (money/book.py): someone who
        # bought long ago is asked to pay, and is no lead again for it.
        self.revives = True
        # A lead without an owner is also for the seller who made it (money/book.py).
        self.made_too = False
        self._meta_forms: tuple[routing_rules.FormChoice, ...] | None = None
        # What the last auto-reassign sweep did (reassign_guard.Tally; the API logs it).
        self.reassign_tally = reassign_guard.Tally()

    # ----- shared reads --------------------------------------------------------

    def _day_start(self) -> datetime:
        local = self.now.astimezone(IST)
        return datetime.combine(local.date(), time.min, tzinfo=IST).astimezone(UTC)

    def _month_start(self) -> datetime:
        """The first of this month, midnight in India, as UTC."""
        local = self.now.astimezone(IST)
        return datetime.combine(local.date().replace(day=1), time.min, tzinfo=IST).astimezone(UTC)

    async def settings(self) -> tuple[int, dict[str, Any]]:
        row = await self.db.get(LeadDeskSettings, self.tenant_id)
        if row is None:
            return 0, dict(DEFAULT_SETTINGS)
        return row.revision, {**DEFAULT_SETTINGS, **row.config}

    async def settings_for_edit(self) -> LeadDeskSettings:
        """Lock the settings shared by lead rules, creating the row if needed."""
        self._require_manager()
        row = await self.db.get(
            LeadDeskSettings, self.tenant_id, with_for_update=True, populate_existing=True
        )
        if row is None:
            await self.db.execute(
                insert(LeadDeskSettings)
                .values(tenant_id=self.tenant_id, revision=1, config={}, updated_at=self.now)
                .on_conflict_do_nothing(index_elements=[LeadDeskSettings.tenant_id])
            )
            row = await self.db.get(LeadDeskSettings, self.tenant_id, with_for_update=True)
            assert row is not None
        return row

    async def older_predicate(self) -> Any:
        _, config = await self.settings()
        return older_leads.predicate(self.now, older_leads.days(config))

    async def older_count(self, *where: Any, predicate: Any) -> int:
        return int(await self.db.scalar(select(func.count()).where(*where, predicate)) or 0)

    async def mark_older(self, rows: tuple[LeadRow, ...]) -> tuple[LeadRow, ...]:
        if not rows:
            return rows
        predicate = await self.older_predicate()
        found = await self.db.execute(
            select(Lead.id, *older_leads.last_activity(), older_leads.active_owner()).where(
                self._seen(), Lead.id.in_([row.lead_id for row in rows]), predicate
            )
        )
        kinds: tuple[ActivityKind, ...] = ("came_in", "call", "stage_change", "given_to")
        facts = {}
        for lead_id, came, called, moved, assigned, owner_active in found:
            latest, kind = max(
                (at, kind)
                for at, kind in zip((came, called, moved, assigned), kinds, strict=True)
                if at is not None
            )
            facts[lead_id] = {
                "last_activity_at": latest,
                "last_activity_kind": kind,
                "owner_left": not owner_active,
            }
        return tuple(
            row.model_copy(
                update={
                    **facts[row.lead_id],
                    "owner_left": bool(row.owner_person_id and facts[row.lead_id]["owner_left"]),
                }
            )
            if row.lead_id in facts
            else row
            for row in rows
        )

    async def _names(self, person_ids: Iterable[UUID | None]) -> dict[UUID, str]:
        ids = {person_id for person_id in person_ids if person_id is not None}
        if not ids:
            return {}
        people = (await self.db.scalars(select(Person).where(Person.id.in_(ids)))).all()
        return {person.id: person_name(person) for person in people}

    async def _reps(self) -> list[_Rep]:
        from ac_platform.lead_desk.leave import away

        on_leave = await away(self.db, self.tenant_id, self.now)
        cap = default_cap((await self.settings())[1])
        members = (
            await self.db.execute(
                select(Membership.person_id, Membership.role, Person)
                .join(Person, Person.id == Membership.person_id)
                .where(
                    Membership.tenant_id == self.tenant_id,
                    Membership.status == "active",
                    Membership.ended_at.is_(None),
                    Membership.role.in_(SELLER_ROLES),
                )
            )
        ).all()
        rows = {
            row.person_id: row
            for row in (
                await self.db.scalars(select(LeadRep).where(LeadRep.tenant_id == self.tenant_id))
            ).all()
        }
        # The open-lead limit and the fair share count Inbound leads only (ph1-17, 1 Nov
        # 2026): a Cold list handed to a seller never fills their limit.
        loads: dict[UUID | None, int] = dict(
            (
                await self.db.execute(
                    select(Lead.owner_person_id, func.count())
                    .where(
                        Lead.tenant_id == self.tenant_id,
                        Lead.owner_person_id.is_not(None),
                        Lead.stage.in_(OPEN_STAGES),
                        inbound_only(),
                        # Nor does a test lead.
                        *await self._counted_leads(),
                    )
                    .group_by(Lead.owner_person_id)
                )
            )
            .tuples()
            .all()
        )
        latest: dict[UUID | None, datetime | None] = dict(
            (
                await self.db.execute(
                    select(Lead.owner_person_id, func.max(Lead.assigned_at))
                    .where(Lead.tenant_id == self.tenant_id, Lead.owner_person_id.is_not(None))
                    .group_by(Lead.owner_person_id)
                )
            )
            .tuples()
            .all()
        )
        reps: list[_Rep] = []
        for person_id, role, person in members:
            row = rows.get(person_id)
            reps.append(
                _Rep(
                    allocation.RepState(
                        person_id=person_id,
                        name=person_name(person),
                        available=takes_new_leads(role, row) and person_id not in on_leave,
                        on_leave=person_id in on_leave,
                        max_open=row.max_open if row else cap,
                        open_leads=int(loads.get(person_id, 0)),
                        languages=_strings(row.languages) if row else (),
                        areas=_strings(row.areas) if row else (),
                        interests=_strings(row.interests) if row else (),
                        last_assigned_at=latest.get(person_id),
                    ),
                    role,
                    row,
                )
            )
        reps.sort(key=lambda rep: rep.state.name.lower())
        return reps

    def _event(
        self,
        lead: Lead,
        kind: str,
        data: dict[str, Any],
        *,
        actor: UUID | None,
        command_id: UUID | None = None,
        at: datetime | None = None,
    ) -> LeadEvent:
        if (
            lead.pipeline == HISTORY
            and self.revives
            and actor is not None
            and kind in REVIVING_KINDS
            and data.get("source") != "import"
            and lead.created_at != self.now
            and not (kind == "task" and promise_task(lead.payload, data))
        ):
            # Someone works an old lead kept as history: it is work again, on Cold (owner,
            # 3 Nov 2026), so its follow-up shows in their lists. Its import is not work.
            lead.pipeline = "cold"
            data = {**data, "from_history": True}
        event = LeadEvent(
            id=uuid4(),
            tenant_id=self.tenant_id,
            lead_id=lead.id,
            kind=kind,
            actor_person_id=actor,
            command_id=command_id,
            data=json.loads(json.dumps(data, default=str)),
            # One request can add several events; a microsecond apart keeps their order.
            created_at=(at or self.now) + timedelta(microseconds=self._sequence),
        )
        self._sequence += 1
        self.db.add(event)
        return event

    def _visible(self) -> Any:
        if self.viewer.can_manage:
            return Lead.tenant_id == self.tenant_id
        return and_(
            Lead.tenant_id == self.tenant_id,
            # Their own leads, in the lists they may open.
            purposes.open_to(self.viewer),
            or_(
                Lead.owner_person_id == self.viewer.person_id,
                and_(
                    Lead.owner_person_id.is_(None),
                    Lead.created_by_person_id == self.viewer.person_id,
                ),
            ),
        )

    def _seen(self) -> Any:
        """The leads this person may read in a list: the team's for those who see the
        team (Viewers read them, Roles B), else exactly ``_visible()``. Writes never use
        this: every write finds its lead through ``_lead()``."""
        if self.viewer.can_see_team:
            return and_(Lead.tenant_id == self.tenant_id, purposes.open_to(self.viewer))
        return self._visible()

    def works(self, lead: Lead) -> bool:
        """The lead's owner or a manager; with ``made_too`` also who made a lead that has no
        owner."""
        viewer = self.viewer
        return (
            viewer.can_manage
            or lead.owner_person_id == viewer.person_id
            or (
                self.made_too
                and lead.owner_person_id is None
                and lead.created_by_person_id == viewer.person_id
            )
        )

    async def _lead(self, lead_id: UUID, *, lock: bool = False) -> Lead:
        # A lead in the Bin opens nowhere and takes no change (shelf.py): restore it first.
        query = select(Lead).where(Lead.id == lead_id, self._visible(), Lead.binned_at.is_(None))
        if lock:
            query = query.with_for_update()
        lead = await self.db.scalar(query)
        if lead is None:
            raise DeskError(404, "This lead isn't on your desk.")
        return lead

    async def hold(self, lead_ids: Iterable[UUID]) -> None:
        """Takes these leads for one change to all of them, together and in one order, before
        the first is changed: a lead someone is working on is waited for here, while this
        request holds nothing they still need."""
        await self.db.execute(
            select(Lead.id)
            .where(Lead.tenant_id == self.tenant_id, Lead.id.in_(list(lead_ids)))
            .order_by(Lead.id)
            .with_for_update()
        )

    async def _joined(self, source: str, record: str, leads: Iterable[UUID]) -> bool:
        """Whether this source record already stands in one of these leads' history."""
        lines = [joined_id(source, record, lead_id) for lead_id in leads]
        seen = await self.db.scalar(
            select(LeadEvent.id)
            .where(LeadEvent.tenant_id == self.tenant_id, LeadEvent.command_id.in_(lines))
            .limit(1)
        )
        return seen is not None

    async def _live(self, lead: Lead, *, lock: bool = False) -> Lead:
        """The lead itself, or the lead it was merged into (followed to the last one)."""
        seen = {lead.id}
        while lead.merged_into_id is not None and lead.merged_into_id not in seen:
            query = select(Lead).where(
                Lead.tenant_id == self.tenant_id, Lead.id == lead.merged_into_id
            )
            survivor = await self.db.scalar(query.with_for_update() if lock else query)
            if survivor is None:
                break
            seen.add(survivor.id)
            lead = survivor
        return lead

    async def joined(self, lead_id: UUID) -> list[UUID]:
        """The leads merged into this one, and into those, down to the last."""
        found: list[UUID] = []
        last = [lead_id]
        while last:
            rows = await self.db.scalars(
                select(Lead.id).where(
                    Lead.tenant_id == self.tenant_id, Lead.merged_into_id.in_(last)
                )
            )
            last = [one for one in rows.all() if one != lead_id and one not in found]
            found += last
        return found

    async def number_leads(
        self, phones: set[str], country: str, *, own: bool = False, lock: bool = False
    ) -> dict[str, tuple[Lead, datetime]]:
        """The one lead each of these numbers names, among those I may see (``own``: a
        seller's own only), and since when it is here. A lead merged into another is read as
        the lead it went into, so a call with either number is on the lead that stayed; the
        pair is here since the first of the two. Where I may not see the lead that stayed,
        the call is on mine, as before."""
        mine = [self._visible()]
        if own and not self.viewer.can_manage:
            mine.append(Lead.owner_person_id == self.viewer.person_id)
        query = (
            select(Lead)
            .where(*mine, number_candidates(phones, default_country=country))
            .order_by(Lead.id)
        )
        found = (await self.db.scalars(query.with_for_update() if lock else query)).all()
        into: dict[UUID, Lead] = {}
        for lead in found:
            if lead.merged_into_id is None:
                continue
            kept = await self._live(lead, lock=lock)
            if await self.db.scalar(select(Lead.id).where(Lead.id == kept.id, *mine)) is not None:
                into[lead.id] = kept
        named = unique_number_leads(found, phones, default_country=country, into=into)
        return {
            number: (
                kept,
                min(lead.created_at for lead in found if into.get(lead.id, lead).id == kept.id),
            )
            for number, kept in named.items()
        }

    async def _ever_reached(self, lead_id: UUID) -> bool:
        """Whether a lead was ever reached (bug 134): an answered call by the phone's own
        evidence (call_answered, or a dial its phone timed), or a logged "We talked"."""
        rows = (
            await self.db.execute(
                select(LeadEvent.id, LeadEvent.kind, LeadEvent.data).where(
                    LeadEvent.tenant_id == self.tenant_id,
                    LeadEvent.lead_id == lead_id,
                    LeadEvent.kind.in_(("call", "result", "edited")),
                )
            )
        ).all()
        # A call made by mistake reached nobody, though they picked up for a moment.
        slips = await call_marks.mistakes(self.db, self.tenant_id, lead_ids=(lead_id,))
        for event_id, kind, data in rows:
            found = data if isinstance(data, Mapping) else {}
            if str(event_id) in slips or found.get(TIMED_CALL) in slips:
                continue
            if kind == "call" and call_answered(found):
                return True
            if kind == "result" and found.get("connected") is True:
                return True
            if (
                kind == "edited"
                and found.get(TIMED_CALL)
                and (found.get("duration_seconds") or 0) > 0
            ):
                return True
        return False

    async def _readable(self, lead_id: UUID) -> tuple[Lead, bool]:
        """A lead this person may open: one on their desk, or, to read only, the lead a
        merge kept from a lead they worked on lately (duplicates, "worked before")."""
        # Viewers read any of the team's leads (Roles B); others only what a merge kept
        # from a lead they worked on.
        team = self.viewer.can_see_team and not self.viewer.can_manage
        try:
            return await self._lead(lead_id), False
        except DeskError:
            if self.viewer.can_delete:
                # A lead in the Bin, to read only (owners and admins, the Bin's own list;
                # owner's M3-A, 17 Nov 2026): every change still refuses it until restored.
                binned: Lead | None = await self.db.scalar(
                    select(Lead).where(
                        Lead.tenant_id == self.tenant_id,
                        Lead.id == lead_id,
                        Lead.binned_at.is_not(None),
                    )
                )
                if binned is not None:
                    return binned, True
            if not team and (
                self.viewer.can_manage or not await duplicate_queue.worked_before(self, lead_id)
            ):
                raise
        lead: Lead | None = await self.db.scalar(
            select(Lead).where(
                Lead.tenant_id == self.tenant_id,
                Lead.id == lead_id,
                Lead.binned_at.is_(None),
                purposes.open_to(self.viewer),
            )
        )
        if lead is None:
            raise DeskError(404, "This lead isn't on your desk.")
        return lead, not team

    async def _command_seen(self, command_id: UUID) -> LeadEvent | None:
        seen: LeadEvent | None = await self.db.scalar(
            select(LeadEvent).where(
                LeadEvent.tenant_id == self.tenant_id, LeadEvent.command_id == command_id
            )
        )
        return seen

    async def _labels(self, pipeline: str = journeys.MAIN_PIPELINE) -> journeys.Journey:
        if pipeline not in self._journeys:
            self._journeys[pipeline] = await journeys.read(self.db, self.tenant_id, pipeline)
        return self._journeys[pipeline]

    async def _pipeline_list(self) -> tuple[pipelines.Pipeline, ...]:
        if self._pipelines is None:
            self._pipelines = await pipelines.listed(self.db, self.tenant_id)
        return self._pipelines

    async def _pipeline(self, key: str) -> pipelines.Pipeline:
        """The list named, for somebody who may open it; to anybody else it isn't there."""
        shut = not purposes.may_open(
            (await self.settings())[1],
            key,
            # A form or a webhook is the company's own source: it files where it is sent.
            manages=self.viewer.can_manage or self.viewer.role == "system",
            person_id=self.viewer.person_id,
        )
        try:
            return pipelines.find(() if shut else await self._pipeline_list(), key)
        except journeys.JourneyError as error:
            raise DeskError(422, str(error)) from None

    # ----- what a list is for (purposes.py) and who is interested (interest.py) ------------

    async def list_leads(self, pipeline: str | None) -> tuple[Any, ...]:
        """SQL for the leads of the list on screen: the one named, else all of Sales."""
        key = (await self._pipeline(pipeline)).key if pipeline is not None else None
        return (purposes.shown(self.tenant_id, key),)

    async def may_open(self, lead: Lead) -> bool:
        """Whether this person may open the list this lead is in."""
        return self.viewer.role == "system" or purposes.may_open(
            (await self.settings())[1],
            lead.pipeline_key,
            manages=self.viewer.can_manage,
            person_id=self.viewer.person_id,
        )

    async def lists(self) -> tuple[ListLine, ...]:
        """Sales and the other lists this person may open, with what waits in each; empty
        while every list is Sales."""
        return await list_lines.lines(self)

    async def _list_names(self) -> dict[str, ListName]:
        """The lists that are not Sales, by key."""
        rules = purposes.read((await self.settings())[1])
        if not rules:
            return {}
        return {
            item.key: ListName(
                key=item.key,
                name=item.name,
                purpose=rules[item.key].purpose,
                word=rules[item.key].word,
            )
            for item in await self._pipeline_list()
            if item.key in rules
        }

    async def interest(self) -> interests.Interest:
        """Who counts as Interested in this company, its stages read once per request."""
        if self._interest is None:
            self._interest = await interests.whole(self)
        return self._interest

    async def _no_reply(self, leads: Sequence[Lead]) -> frozenset[UUID]:
        """Those of these leads who were only written to: contacted, no reply yet."""
        asked = [lead.id for lead in leads if lead.stage == "interested"]
        rule = self._interest
        if asked and rule is None:
            # A few are asked one by one; many in the one question the numbers ask.
            rule = await (self.interest() if len(asked) > 100 else interests.rule(self))
        if not asked or rule is None or rule.plain:
            return frozenset()
        return frozenset(
            await self.db.scalars(
                select(Lead.id).where(
                    Lead.tenant_id == self.tenant_id, Lead.id.in_(asked), rule.sent_only
                )
            )
        )

    def _stage_label(self, lead: Lead) -> str:
        """The business's own name for the lead's stage (in its pipeline), else the desk's. A
        Cold lead's first stage says its Cold name (Unworked), in its sheet as in the lists
        (persona QA, 31 Oct 2026)."""
        journey = self._journeys.get(journeys.pipeline_of(lead))
        if journey is not None:
            stage = journey.resolve(lead.stage, lead.step)
            if is_cold(lead) and lead.stage == "new" and stage and stage.cold_label:
                return stage.cold_label
            label = journey.label(lead.stage, lead.step)
            if label:
                return label
        return STAGE_LABELS[lead.stage]

    def _step(self, lead: Lead) -> str | None:
        journey = self._journeys.get(journeys.pipeline_of(lead))
        if journey is None:
            return lead.step
        stage = journey.resolve(lead.stage, lead.step)
        return stage.key if stage else lead.step

    # ----- rows ------------------------------------------------------------------

    def _why(
        self, lead: Lead, day_end: datetime, task_kind: str | None = None
    ) -> tuple[WhyKind, str]:
        source = lead.source_label or SOURCE_LABELS.get(lead.source, lead.source)
        if lead.stage in CLOSED_STAGES:
            return "closed", self._stage_label(lead)
        if lead.owner_person_id is None:
            return "waiting", "Waiting for an owner"
        due = lead.next_action_at
        # Its next step's own kind when that is a task other than a call (ph2-24).
        booked = TASK_BOOKED.get(task_kind or "", "Call booked")
        if lead.stage == "new" and due is None:
            return "new", "New lead"
        if due is not None and due <= self.now:
            if lead.repeats and lead.last_result is None:
                return "due", f"Asked again · {source}"
            if lead.stage == "not_connected":
                label = REASON_LABELS.get(lead.last_result or "", "Not connected")
                tries = f"{lead.attempts} tr{'y' if lead.attempts == 1 else 'ies'}"
                return "retry", f"Try again · {label.lower()} · {tries}"
            if lead.stage == "new":
                return "due", f"Asked again · {source}" if lead.repeats else booked
            return "due", f"{self._stage_label(lead)} due"
        if due is not None and due <= day_end:
            if lead.stage == "new":
                return "later", booked
            return "later", "Try again" if lead.stage == "not_connected" else "Follow-up"
        if due is not None and lead.stage == "new":
            return "open", booked
        return "open", self._stage_label(lead)

    def _row(
        self,
        lead: Lead,
        names: Mapping[UUID, str],
        day_end: datetime,
        *,
        full_phone: bool = False,
        task_kind: str | None = None,
        tags: tuple[TagChip, ...] = (),
    ) -> LeadRow:
        kind, why = self._why(lead, day_end, task_kind)
        result_label = (
            STAGE_LABELS.get(lead.last_result) or REASON_LABELS.get(lead.last_result)
            if lead.last_result
            else None
        )
        return LeadRow(
            lead_id=lead.id,
            revision=lead.revision,
            name=lead.name,
            company=lead.company,
            city=lead.city,
            language=lead.language,
            interest=lead.interest,
            phone_last4=lead.phone[-4:] if lead.phone else None,
            phone=lead.phone if full_phone else None,
            stage=lead.stage,
            stage_label=self._stage_label(lead),
            step=self._step(lead),
            pipeline=journeys.pipeline_of(lead),
            side=lead_side(lead.pipeline),
            source=lead.source,
            source_label=lead.source_label or SOURCE_LABELS.get(lead.source, lead.source),
            owner_person_id=lead.owner_person_id,
            owner_name=names.get(lead.owner_person_id) if lead.owner_person_id else None,
            why=why,
            why_kind=kind,
            next_action_at=lead.next_action_at,
            created_at=lead.created_at,
            received_at=sent_at(lead),
            updated_at=lead.updated_at,
            assigned_at=lead.assigned_at,
            attempts=lead.attempts,
            calls=lead.calls,
            last_result=lead.last_result,
            last_result_label=result_label,
            test_data=lead.test_data,
            # A cold lead is never late for a seller: a 1,000-lead list would be all red
            # (Dipak, 30 Oct 2026). Owners and admins still see a worked one late; an untouched
            # one is late for no one (persona QA, 31 Oct 2026: "Late follow-ups 232").
            overdue=lead.owner_person_id is not None
            and not (is_cold(lead) and (lead.stage == "new" or not self.viewer.can_manage))
            and is_overdue(lead.stage, lead.next_action_at, lead.created_at, self.now),
            stage_at=lead.stage_at,
            group=transitions.group(lead.stage),
            outcome_reason=lead.outcome_reason,
            outcome_reason_label=self._reason_label(lead),
            last_contact_at=lead.last_contact_at,
            next_action_note=lead.next_action_note,
            no_next_action=lead.stage in OPEN_STAGES
            and lead.stage != "new"
            and lead.next_action_at is None,
            has_email=bool(lead.email),
            archived_at=lead.archived_at,
            binned_at=lead.binned_at,
            tags=tags,
        )

    def _reason_label(self, lead: Lead) -> str | None:
        """The Lost or Junk reason in the pipeline's own words."""
        if lead.outcome_reason is None:
            return None
        if lead.outcome_reason == IMPORTED_LOST:
            return "Imported"
        if lead.outcome_reason == MERGED_DUPLICATE:
            return MERGED_WORDS
        journey = self._journeys.get(journeys.pipeline_of(lead))
        stage = journey.resolve(lead.stage, lead.step) if journey is not None else None
        reasons = dict(transitions.reasons_of(stage)) if stage is not None else {}
        return reasons.get(lead.outcome_reason, lead.outcome_reason.replace("_", " ").capitalize())

    async def _rows(self, leads: Sequence[Lead]) -> tuple[LeadRow, ...]:
        for key in {journeys.pipeline_of(lead) for lead in leads}:
            await self._labels(key)
        names = await self._names(lead.owner_person_id for lead in leads)
        photos = await person_photos.photo_urls(self.db, (lead.owner_person_id for lead in leads))
        day_end = self._day_start() + timedelta(days=1)
        full = bool((await self.settings())[1].get("show_full_phones"))
        kinds = await self._next_task_kinds(leads)
        chips = await lead_tags.chips(self, (lead.id for lead in leads))
        from ac_platform.lead_desk.response_ladder import signals

        summaries = await signals(self, leads)
        permits = await permission.rows(self, leads)
        names_of = await self._list_names()
        quiet = await self._no_reply(leads)
        return tuple(
            self._row(
                lead,
                names,
                day_end,
                full_phone=full,
                task_kind=kinds.get(lead.id),
                tags=chips.get(lead.id, ()),
            ).model_copy(
                update={
                    **summaries[lead.id].model_dump(exclude={"sla"}),
                    "sla": summaries[lead.id].sla,
                    "list_": names_of.get(journeys.pipeline_of(lead)),
                    "no_reply": lead.id in quiet,
                    "owner_photo_url": photos.get(lead.owner_person_id)
                    if lead.owner_person_id
                    else None,
                    "permit": permits.get(lead.id),
                }
            )
            for lead in leads
        )

    async def _next_task_kinds(self, leads: Sequence[Lead]) -> dict[UUID, str]:
        """Each lead's next step when it is an open task (its next action is its earliest
        open task, tasks.project): that task's kind, for the row's words (ph2-24)."""
        from ac_platform.lead_desk.models import LeadTask

        planned = {lead.id: lead.next_action_at for lead in leads if lead.next_action_at}
        if not planned:
            return {}
        rows = (
            await self.db.execute(
                select(LeadTask.lead_id, LeadTask.kind, LeadTask.starts_at)
                .where(
                    LeadTask.tenant_id == self.tenant_id,
                    LeadTask.lead_id.in_(list(planned)),
                    LeadTask.status == "open",
                )
                .order_by(LeadTask.starts_at, LeadTask.id)
            )
        ).all()
        found: dict[UUID, str] = {}
        for lead_id, kind, starts_at in rows:
            if lead_id not in found and starts_at == planned[lead_id]:
                found[lead_id] = str(kind)
        return found

    # ----- the desk --------------------------------------------------------------

    async def desk(self, pipeline: str | None = None, *, fresh: bool = False) -> Desk:
        """My day. With ``pipeline``, its leads only (orchestrator, 23 Oct 2026: calling
        one pipeline at a time, cold partner outreach apart from enquiries); today's
        numbers stay the whole day's."""
        me = self.viewer.person_id
        day_start = self._day_start()
        day_end = day_start + timedelta(days=1)
        in_pipeline = and_(
            # The list named, else Sales: a printer is in no sales number (26 Dec 2026).
            *await self.list_leads(pipeline),
            # Old leads kept as history are nobody's work today (2 Nov 2026).
            worked(),
        )
        older = await self.older_predicate() if fresh else None
        older_count = None
        if older is not None:
            older_count = await self.older_count(
                self._seen(),
                in_pipeline,
                *(() if self.viewer.can_see_team else (Lead.owner_person_id == me,)),
                predicate=older,
            )
            in_pipeline = and_(in_pipeline, ~older)
        mine = and_(
            Lead.tenant_id == self.tenant_id,
            Lead.owner_person_id == me,
            Lead.stage.in_(OPEN_STAGES),
            in_pipeline,
            # A test lead is nobody's work: not in the queue, the cards, the countdown or
            # the next lead (Redmi tester, 17 Nov 2026: Meta's "<test lead: dummy data for
            # full_name>" sat in AC's To Call 7 and led Call Next Lead).
            *await self.no_tests(),
        )
        to_ring = await self._to_ring()
        due = (
            await self.db.scalars(
                select(Lead)
                .where(mine, *to_ring, Lead.next_action_at <= self.now)
                .order_by(Lead.next_action_at, Lead.created_at)
                .limit(QUEUE_LIMIT)
            )
        ).all()
        uncalled = (
            await self.db.scalars(
                select(Lead)
                .where(mine, *to_ring, Lead.stage == "new", Lead.next_action_at.is_(None))
                .order_by(Lead.created_at)
                .limit(QUEUE_LIMIT)
            )
        ).all()
        later = (
            await self.db.scalars(
                select(Lead)
                .where(
                    mine, *to_ring, Lead.next_action_at > self.now, Lead.next_action_at < day_end
                )
                .order_by(Lead.next_action_at)
                .limit(QUEUE_LIMIT)
            )
        ).all()
        queue = [*due, *uncalled, *later][:QUEUE_LIMIT]

        counts_row = (
            await self.db.execute(
                select(
                    func.count(),
                    func.count().filter(Lead.stage == "new", Lead.next_action_at.is_(None)),
                    func.count().filter(
                        Lead.stage.in_(NEEDS_FOLLOW_UP), Lead.next_action_at <= self.now
                    ),
                    func.count().filter(Lead.stage == "not_connected"),
                    func.count().filter(
                        Lead.next_action_at > self.now, Lead.next_action_at < day_end
                    ),
                    # Late is Inbound's alone, as on the badge: a Cold list is never late
                    # (phone personas ph1-47, 1 Nov 2026: "904 late" was the Unworked list).
                    func.count().filter(overdue_filter(self.now), on_side("inbound")),
                ).where(mine)
            )
        ).one()
        upcoming = (
            await self.db.scalars(
                select(Lead)
                .where(
                    mine,
                    Lead.next_action_at >= day_end,
                    Lead.next_action_at < day_end + timedelta(days=UPCOMING_DAYS),
                )
                .order_by(Lead.next_action_at)
                .limit(UPCOMING_LIMIT)
            )
        ).all()
        unassigned = None
        if self.viewer.can_manage:
            unassigned = int(
                await self.db.scalar(
                    select(func.count()).where(
                        Lead.tenant_id == self.tenant_id,
                        Lead.owner_person_id.is_(None),
                        Lead.stage.in_(OPEN_STAGES),
                        in_pipeline,
                        *await self.no_tests(),
                    )
                )
                or 0
            )

        waiting = await self._waiting_call_back(in_pipeline)
        call_back = await self._call_back(in_pipeline, waiting)
        who = await self.me()
        # The workspace's open leads beside mine: Home and Leads say what is there to take
        # when none are mine (owner, 25 Oct 2026).
        pool = (
            await self.db.execute(
                select(func.count(), func.count().filter(Lead.owner_person_id.is_(None))).where(
                    Lead.tenant_id == self.tenant_id,
                    Lead.stage.in_(OPEN_STAGES),
                    in_pipeline,
                    *await self.no_tests(),
                )
            )
        ).one()
        # The calls once, from the earliest window on: every window's numbers, each
        # side's, the countdown and the breaks.
        end = self.now + timedelta(seconds=1)
        week_start = day_start - timedelta(days=6)
        month_start = self._month_start()
        calls = await self._call_rows(min(week_start, month_start), end)
        numbers = await self._windows(
            calls,
            {
                "today": (day_start, end),
                "yesterday": (day_start - timedelta(days=1), day_start),
                "week": (week_start, end),
                "month": (month_start, end),
            },
        )
        if pipeline is not None and pipeline in await self._list_names():
            # The day's numbers are of sales. A list beside it counts its own calls down.
            calls = await self._call_rows(week_start, end, pipeline=pipeline)
        today_calls = [row for row in calls if row.at >= day_start]
        to_call = await self._to_call_today(mine, day_end, today_calls)
        journey = await self._labels(
            (await self._pipeline(pipeline)).key if pipeline is not None else journeys.MAIN_PIPELINE
        )
        cards, card_keys = await self._side_cards(mine, journey, day_start)
        sides: dict[str, SideDay] = {}
        for side in SIDES:
            first = await self._next_on(mine, side, day_start, waiting)
            next_up = (
                await self.db.scalars(
                    select(Lead)
                    .where(
                        mine,
                        on_side(side),
                        in_view("follow_ups", day_end),
                        Lead.next_action_at >= self.now,
                    )
                    .order_by(Lead.next_action_at)
                    .limit(2)
                )
            ).all()
            sides[side] = SideDay(
                counts=cards[side],
                numbers=numbers[("today", side)],
                numbers_week=numbers[("week", side)],
                numbers_month=numbers[("month", side)],
                to_call_today=to_call[side],
                next_lead=await self._next_row(first, waiting),
                upcoming=await self._rows(next_up),
                **card_keys,
            )
        file_sources = tuple(
            (
                await self.db.scalars(
                    select(Lead.source_label)
                    .where(
                        Lead.tenant_id == self.tenant_id,
                        # Every sales list's files on each of them, as always.
                        purposes.shown(
                            self.tenant_id,
                            pipeline if pipeline in await self._list_names() else None,
                        ),
                        Lead.source == "csv",
                        Lead.source_label.not_like("File: %"),
                        Lead.source_label.not_like("% export: %"),
                    )
                    .distinct()
                    .order_by(Lead.source_label)
                    .limit(12)
                )
            ).all()
        )
        return Desk(
            file_sources=file_sources,
            older=older_count,
            me=who,
            numbers=numbers[("today", None)],
            numbers_yesterday=numbers[("yesterday", None)],
            numbers_week=numbers[("week", None)],
            numbers_month=numbers[("month", None)],
            sides=sides,
            team_pool=TeamPool(
                open=int(pool[0]), unassigned=int(pool[1]), may_take=who.taking_leads
            ),
            counts=Counts(
                open=int(counts_row[0]),
                new=int(counts_row[1]),
                follow_up_due=int(counts_row[2]),
                not_connected=int(counts_row[3]),
                later_today=int(counts_row[4]),
                unassigned=unassigned,
                overdue=int(counts_row[5]),
                call_back=len(call_back),
            ),
            queue=await self._rows(queue),
            call_mode=self.call_mode,
            sandbox=self.sandbox,
            generated_at=self.now,
            upcoming=await self._rows(upcoming),
            templates=tuple(
                MessageTemplate(key=key, label=label, text=text)
                for key, label, text in MESSAGE_TEMPLATES
            ),
            call_back=call_back,
            to_call_today=to_call[None],
            breaks=await self._breaks_today(today_calls),
            unanswered=await self._unanswered(calls),
            # The badge as the Leads page hands it over (the whole day's, never one pipeline's).
            badge=await self.badge(waiting, fresh=fresh) if pipeline is None else None,
            lists=await self.lists(),
        )

    async def _unanswered(self, calls: Sequence[CallRow]) -> tuple[Unanswered, ...]:
        """My calls out of the last hours with nothing saved about them since, newest first,
        one per lead: an answer is never lost when the seller leaves the after-call sheet
        (competitor teardown #3, 1 Nov 2026). An answer, a stage move or a meeting after the
        call answers it; a dial never placed (``calls`` come from _call_rows) never asks."""
        since = self.now - UNANSWERED_WINDOW
        latest: dict[UUID, CallRow] = {}
        for row in calls:  # newest first
            if row.at < since or row.actor != self.viewer.person_id:
                continue
            if not call_out(row.data) or row.data.get("recording") or row.data.get("for_call"):
                continue
            latest.setdefault(row.lead_id, row)
        if not latest:
            return ()
        answered: dict[UUID, datetime] = {
            lead_id: at
            for lead_id, at in (
                await self.db.execute(
                    select(LeadEvent.lead_id, func.max(LeadEvent.created_at))
                    .where(
                        LeadEvent.tenant_id == self.tenant_id,
                        LeadEvent.lead_id.in_(list(latest)),
                        LeadEvent.kind.in_(("result", "stage", "meeting")),
                        LeadEvent.created_at >= since - ANSWER_SLACK,
                        not_undone(),
                    )
                    .group_by(LeadEvent.lead_id)
                )
            ).all()
        }
        # A phone's call log can arrive after the answer: an answer shortly before the
        # logged call still answers it.
        waiting = [
            row
            for row in latest.values()
            if row.lead_id not in answered or answered[row.lead_id] < row.at - ANSWER_SLACK
        ]
        if not waiting:
            return ()
        names: dict[UUID, str] = {
            lead_id: name
            for lead_id, name in (
                await self.db.execute(
                    select(Lead.id, Lead.name).where(
                        Lead.tenant_id == self.tenant_id,
                        Lead.id.in_([row.lead_id for row in waiting]),
                        Lead.stage.in_(OPEN_STAGES),
                    )
                )
            ).all()
        }
        return tuple(
            Unanswered(
                lead_id=row.lead_id,
                name=names[row.lead_id],
                called_at=row.at,
                event_id=row.event_id,
                # A dial the phone's call log hasn't matched (a back-out from the dialler
                # looks the same until the log is read): never "called" (3 Nov 2026).
                phone_saw=not is_dial(row.data) or PHONE_SECONDS in row.data,
            )
            for row in waiting
            if row.lead_id in names
        )[:3]

    async def _numbers(
        self, start: datetime, end: datetime, rows: Sequence[CallRow] | None = None
    ) -> Numbers:
        """My numbers between two moments, read from the calls Recent Calls and My work
        list (owner, 30 Oct 2026: Home said 0 beside a list of calls, because a call
        placed in the app never counted). Counted on read from the stored calls, so a
        past day counts the same way; nothing is rewritten.

        Attempted: every call out: placed in the app (it has no direction), logged by
        the phone or recorded; an after-call answer saved with no call of its own is none
        (3 Nov 2026). Connected: those answered by the phone's own evidence (call_answered).
        Unknown: a dial the phone never said about. Not
        connected: the rest. Talk time: the connected calls' seconds. Follow-ups done:
        calls out to a lead that was past New then. A call the seller made private
        (a personal call) stays out, as it does from the lead's calls. A phone or
        recorded call keeps its start (the event's time) and its seconds, so it ends at
        start + seconds."""
        if rows is None:
            rows = await self._call_rows(start, end)
        return (await self._windows(rows, {"": (start, end)}))[("", None)]

    async def _call_rows(
        self,
        start: datetime,
        end: datetime,
        *,
        person: UUID | None = None,
        team: bool = False,
        counted: bool = True,
        pipeline: str | None = None,
        limit: int | None = CALL_ROWS,
    ) -> list[CallRow]:
        """The calls Recent Calls and My work list between two moments, newest first:
        mine, a seller's (``person``) or the whole team's (``team``), for those who may
        see them. A call its seller made private (a personal call) stays out. The numbers
        (``counted``, the default) leave calls on test leads out (_counted_leads); a feed
        that lists the calls passes ``counted=False``. ``pipeline``: one list's calls, for
        a list that is not Sales."""
        rows, _ = await self._calls_page(
            start, end, person=person, team=team, counted=counted, limit=limit, pipeline=pipeline
        )
        return rows

    async def _every_call(
        self,
        start: datetime,
        end: datetime,
        *,
        person: UUID | None = None,
        team: bool = False,
        counted: bool = True,
    ) -> AsyncIterator[CallRow]:
        """The calls of ``_call_rows``, however many a period has, newest first: for a
        total, which is of all of them. CALL_ROWS are read and held at a time."""
        older: tuple[datetime, UUID] | None = None
        while True:
            rows, older = await self._calls_page(
                start,
                end,
                person=person,
                team=team,
                counted=counted,
                limit=CALL_ROWS,
                older=older,
            )
            for row in rows:
                yield row
            if older is None:
                return

    async def _calls_page(
        self,
        start: datetime,
        end: datetime,
        *,
        person: UUID | None,
        team: bool,
        counted: bool,
        limit: int | None,
        older: tuple[datetime, UUID] | None = None,
        pipeline: str | None = None,
    ) -> tuple[list[CallRow], tuple[datetime, UUID] | None]:
        """At most ``limit`` calls of ``_call_rows``, those before ``older``; and where the
        next page starts, None when these were the last."""
        from ac_platform.lead_desk.activity_summary import activity_window

        only = await self._counted_leads() if counted else ()
        if pipeline is not None:
            only = (journeys.lead_in(pipeline), *await self.no_tests())
        elif not counted:
            only = (purposes.open_to(self.viewer),)
        if older is not None:
            last_at, last_id = older
            end = min(end, last_at + timedelta(microseconds=1))
            only = (*only, or_(LeadEvent.created_at < last_at, LeadEvent.id < last_id))
        joined = and_(Lead.id == LeadEvent.lead_id, Lead.tenant_id == LeadEvent.tenant_id)
        found = (
            await self.db.execute(
                select(
                    LeadEvent.id,
                    LeadEvent.actor_person_id,
                    LeadEvent.lead_id,
                    LeadEvent.created_at,
                    LeadEvent.data,
                    Lead.pipeline,
                )
                .join(Lead, joined)
                .where(
                    *activity_window(self, start, end, person=person, team=team),
                    LeadEvent.kind == "call",
                    *only,
                )
                .order_by(LeadEvent.created_at.desc(), LeadEvent.id.desc())
                .limit(limit)
            )
        ).all()
        last = found[-1] if limit is not None and len(found) == limit else None
        hidden = await self._private_calls(start)
        rows = [
            CallRow(
                event_id,
                actor,
                lead_id,
                at,
                data if isinstance(data, dict) else {},
                lead_side(pipeline),
            )
            for event_id, actor, lead_id, at, data, pipeline in found
            if str(event_id) not in hidden
        ]
        return await self._placed(rows), (last.created_at, last.id) if last else None

    async def _placed(self, rows: list[CallRow]) -> list[CallRow]:
        """These calls beside what came in later (their phone's call log, a recording, the
        seller's answer), less the dials never placed."""
        from .call_evidence import project_rows

        rows = await project_rows(self.db, self.tenant_id, rows)
        recorded: set[str] = set()
        timed = await self._call_timings(
            [row.event_id for row in rows if is_dial(row.data)], recorded=recorded
        )
        talked = await self._dials_talked(
            [row for row in rows if is_dial(row.data) and str(row.event_id) not in timed]
        )

        def read_beside(row: CallRow) -> CallRow:
            if str(row.event_id) in timed:
                by = {TIMED_BY: "recording"} if str(row.event_id) in recorded else {}
                return row._replace(
                    data={**row.data, PHONE_SECONDS: timed[str(row.event_id)], **by}
                )
            if row.event_id in talked:
                return row._replace(data={**row.data, TALKED: talked[row.event_id]})
            return row

        beside = [read_beside(row) for row in rows]
        synced = await self._phones_synced() if any(is_dial(r.data) for r in beside) else {}
        # A dial its phone's call log never showed was not placed (dial_placed).
        placed = [
            row
            for row in beside
            if dial_placed(row.data, row.at, synced.get(row.actor) if row.actor else None)
        ]
        # An answer saved with no call of its own is no call (the orchestrator, 3 Nov 2026:
        # Attempted counts call events only, so it equals what Calls lists).
        return placed

    async def _phones_synced(self) -> dict[UUID, datetime]:
        """When each seller's phone last sent its call history (_phone_seen), read only."""
        row = await self.db.get(LeadDeskSettings, self.tenant_id)
        phones = row.config.get(PHONES_KEY) if row is not None else None
        found: dict[UUID, datetime] = {}
        for person, entry in (phones or {}).items() if isinstance(phones, dict) else ():
            at = entry.get("synced_at") if isinstance(entry, dict) else None
            if isinstance(at, str):
                with contextlib.suppress(ValueError):
                    found[UUID(person)] = datetime.fromisoformat(at)
        return found

    async def _dials_talked(self, dials: list[CallRow]) -> dict[UUID, bool]:
        """Call-button dials whose seller answered right after (DIAL_ANSWER): the same lead
        and person. "We talked" says the call connected, any other answer that it didn't,
        so its outcome is known (owner and Dipak, 2 Nov 2026); an answer its seller undid
        says nothing (hardcore phone QA ph1-40, 1 Nov 2026)."""
        if not dials:
            return {}
        leads = list({row.lead_id for row in dials})
        since = min(row.at for row in dials) - DIAL_MATCH
        until = max(row.at for row in dials) + DIAL_ANSWER
        # By lead and person first, so a dial is held only against its own answers.
        given: dict[tuple[UUID, UUID | None], list[tuple[datetime, bool]]] = {}
        # A quarter's report can hold more leads than one question to the database takes.
        for part in range(0, len(leads), ASKED_AT_ONCE):
            answers = await self.db.execute(
                select(
                    LeadEvent.lead_id,
                    LeadEvent.actor_person_id,
                    LeadEvent.created_at,
                    LeadEvent.data,
                ).where(
                    LeadEvent.tenant_id == self.tenant_id,
                    LeadEvent.kind == "result",
                    LeadEvent.lead_id.in_(leads[part : part + ASKED_AT_ONCE]),
                    LeadEvent.created_at >= since,
                    LeadEvent.created_at <= until,
                    not_undone(),
                )
            )
            for lead, actor, at, data in answers.all():
                if isinstance(data, dict) and isinstance(data.get("connected"), bool):
                    given.setdefault((lead, actor), []).append((at, data["connected"]))
        said: dict[UUID, bool] = {}
        for row in dials:
            for at, talked in given.get((row.lead_id, row.actor), ()):
                if row.at - DIAL_MATCH <= at <= row.at + DIAL_ANSWER:
                    said[row.event_id] = said.get(row.event_id, False) or talked
        return said

    async def _to_call_today(
        self, mine: Any, day_end: datetime, today: Sequence[CallRow]
    ) -> dict[str | None, ToCallToday]:
        """Today's work counting down (Leads redesign section 6, 20 → 19 → 18): my open
        leads due by tonight, or new and never given a time (an untouched Cold list
        aside: no daily cold-call targets), that I haven't called today; and the leads I
        called today. For the whole day (None) and for each side."""
        called: dict[str | None, set[UUID]] = {None: set(), **{side: set() for side in SIDES}}
        for row in today:
            if call_out(row.data):
                called[None].add(row.lead_id)
                called[row.side].add(row.lead_id)
        due = (
            await self.db.execute(
                select(Lead.id, Lead.pipeline)
                .where(
                    mine,
                    *await self._to_ring(),
                    or_(
                        Lead.next_action_at < day_end,
                        and_(
                            Lead.stage == "new",
                            Lead.next_action_at.is_(None),
                            inbound_only(),
                        ),
                    ),
                )
                .limit(CALL_ROWS)
            )
        ).all()
        found: dict[str | None, ToCallToday] = {}
        for side in (None, *SIDES):
            left = sum(
                1
                for lead_id, pipeline in due
                if (side is None or lead_side(pipeline) == side) and lead_id not in called[side]
            )
            found[side] = ToCallToday(left=left, called=len(called[side]))
        return found

    async def _breaks_today(self, today: Sequence[CallRow]) -> tuple[BreakView, ...]:
        """My three longest breaks today: the gaps between my calls inside the team's
        work hours on a work day, from my first call inside them (none without hours)."""
        hours = work_hours.parse((await self.settings())[1])
        spans = [found for row in today if (found := call_breaks.span(row.at, row.data))]
        day = self.now.astimezone(IST).date()
        return tuple(
            break_view(gap)
            for gap in call_breaks.longest(call_breaks.day_gaps(day, spans, hours, self.now))
        )

    async def _windows(
        self, calls: Sequence[CallRow], windows: Mapping[str, tuple[datetime, datetime]]
    ) -> dict[tuple[str, str | None], Numbers]:
        """My numbers for each window, for the whole day's calls (None) and each side's,
        from these calls, one read of their leads' stages and one of the leads given to
        me. Attempted: every call out. Connected: talk time above 0. Talk time: the
        connected calls' seconds. Follow-ups done: calls out to a lead past New then."""
        me = self.viewer.person_id
        out = [row for row in calls if call_out(row.data)]
        moments = [(row.lead_id, row.at) for row in out]
        stage_at = dict(zip(moments, await self._stages_then(moments), strict=True))
        earliest = min((start for start, _ in windows.values()), default=self.now)
        given = (
            await self.db.execute(
                select(Lead.assigned_at, Lead.pipeline)
                .where(
                    Lead.tenant_id == self.tenant_id,
                    Lead.owner_person_id == me,
                    Lead.assigned_at >= earliest,
                    purposes.sales(self.tenant_id),
                )
                .limit(CALL_ROWS)
            )
        ).all()
        # Notes and messages: the rest of the work a manager sees beside the calls (owner,
        # 2 Nov 2026: 29 notes and 11 messages behind "36 tried").
        worked = (
            await self.db.execute(
                select(LeadEvent.kind, LeadEvent.created_at, Lead.pipeline)
                .join(Lead, Lead.id == LeadEvent.lead_id)
                .where(
                    LeadEvent.tenant_id == self.tenant_id,
                    LeadEvent.actor_person_id == me,
                    LeadEvent.kind.in_(("note", "message")),
                    LeadEvent.created_at >= earliest,
                    purposes.sales(self.tenant_id),
                )
                .limit(CALL_ROWS)
            )
        ).all()
        found: dict[tuple[str, str | None], Numbers] = {}
        for name, (start, end) in windows.items():
            for side in (None, *SIDES):
                rows = [
                    row
                    for row in out
                    if start <= row.at < end and (side is None or row.side == side)
                ]
                connected = [row for row in rows if call_answered(row.data)]
                # A dial whose phone never said how it went is neither connected nor
                # not (owner and Dipak, 2 Nov 2026): counted apart.
                unknown = sum(
                    1 for row in rows if not call_answered(row.data) and not outcome_known(row.data)
                )
                done = [
                    kind
                    for kind, at, pipeline in worked
                    if start <= at < end and (side is None or lead_side(pipeline) == side)
                ]
                found[(name, side)] = Numbers(
                    calls=len(rows),
                    connected=len(connected),
                    not_connected=len(rows) - len(connected) - unknown,
                    unknown=unknown,
                    talk_seconds=sum(call_seconds(row.data) for row in connected),
                    talk_recorded_seconds=sum(
                        call_seconds(row.data)
                        for row in connected
                        if seconds_from(row.data) == "recording"
                    ),
                    talk_estimated_seconds=sum(away_seconds(row.data) for row in connected),
                    notes=done.count("note"),
                    messages=done.count("message"),
                    follow_ups_done=sum(
                        1
                        for row in rows
                        if stage_at.get((row.lead_id, row.at)) not in (None, "new")
                    ),
                    new_assigned=sum(
                        1
                        for at, pipeline in given
                        if start <= at < end and (side is None or lead_side(pipeline) == side)
                    ),
                )
        return found

    async def _next_on(
        self,
        mine: Any,
        side: Side,
        day_start: datetime,
        waiting: Mapping[UUID, tuple[datetime, int]] | None = None,
    ) -> Lead | None:
        """The next lead to call on one side: the first row of the side's To Call list, in
        its calling order (work_views.call_order), so Home and the dialler agree (phone
        personas, 1 Nov 2026: Home said Kiara while Leads dialled Krishna). A lead waiting
        for a call back comes first there, and here (#9 option A)."""
        day_end = day_start + timedelta(days=1)
        held = waiting or {}
        found: Lead | None = await self.db.scalar(
            select(Lead)
            .where(
                mine,
                on_side(side),
                in_view("to_call", day_end, held),
                *await self._to_ring(),
            )
            .order_by(*call_backs_first(held), *call_order(self.now, day_start))
            .limit(1)
        )
        return found

    async def _next_row(
        self, lead: Lead | None, waiting: Mapping[UUID, tuple[datetime, int]]
    ) -> LeadRow | None:
        """Home's next lead as To Call shows it: one who rang and wasn't reached says when
        and how often (missed_at, missed_calls), as their row on Leads does (Leads 2, 1 Nov
        2026: a missed call not yet returned is To Call's first row)."""
        if lead is None:
            return None
        row = (await self._rows([lead]))[0]
        if lead.id in waiting:
            at, count = waiting[lead.id]
            row = row.model_copy(update={"missed_at": at, "missed_calls": count})
        return row

    async def _side_cards(
        self, mine: Any, journey: Any, day_start: datetime
    ) -> tuple[dict[str, SideCounts], dict[str, str | None]]:
        """Each side's Home cards, counted exactly as the Leads lists they open
        (work_views): To Call in the first stage, the Open Leads stage, follow-ups due
        today, and the owner's Interested and meeting-done stages. Also the stage keys
        those lists filter by, and the last two stages' own names."""
        day_end = day_start + timedelta(days=1)

        def key_for(preferred: str, kind: str) -> str | None:
            if preferred in journey.by_key:
                return preferred
            stage = journey.resolve(kind, None)
            return stage.key if stage is not None else None

        new_key = key_for("new", "new")
        open_key = key_for("open_leads", "follow_up")
        # Found by what each stage means, never by its name: every company names its own.
        held = next((s for s in journey.live if s.milestone == "appointment_done"), None)
        keen = next(
            (
                s
                for s in journey.live
                if s.kind == "interested"
                and s.milestone not in ("appointment_booked", "appointment_done")
            ),
            None,
        )
        rule = await self.interest()
        side_of = case((Lead.pipeline == "cold", "cold"), else_="inbound")
        to_ring = await self._to_ring()
        found: dict[str, SideCounts] = {
            side: SideCounts(new=0, open_leads=0, follow_ups_today=0) for side in SIDES
        }
        for side, new, open_leads, today, interested, meetings_held in (
            await self.db.execute(
                select(
                    side_of,
                    func.count().filter(
                        and_(
                            in_view("to_call", day_end),
                            *to_ring,
                            in_step(journey, new_key) if new_key else false(),
                        )
                    ),
                    func.count().filter(in_step(journey, open_key) if open_key else false()),
                    func.count().filter(
                        and_(in_view("follow_ups", day_end), in_when("today", day_start))
                    ),
                    func.count().filter(
                        # A letter alone is no interest (interest.py).
                        and_(in_step(journey, keen.key), rule.not_a_letter) if keen else false()
                    ),
                    func.count().filter(in_step(journey, held.key) if held else false()),
                )
                .where(mine)
                .group_by(side_of)
            )
        ).all():
            found[str(side)] = SideCounts(
                new=int(new),
                open_leads=int(open_leads),
                follow_ups_today=int(today),
                interested=int(interested),
                meetings_held=int(meetings_held),
            )
        # The Open Leads card opens All Leads at that stage on its own side, so it counts
        # that side (orchestrator, 15 Nov 2026, Leads part 05; until then All Leads listed
        # both sides and each side's card counted both).
        return found, {
            "new_key": new_key,
            "open_key": open_key,
            "interested_key": keen.key if keen else None,
            "interested_label": keen.label if keen else None,
            "held_key": held.key if held else None,
            "held_label": held.label if held else None,
        }

    async def _stages_then(self, moments: Sequence[tuple[UUID, datetime]]) -> list[str | None]:
        """Each lead's stage at each moment, from its append-only history: what the last
        move before then set, else what the first move from then on left, else where the
        lead stands now."""
        leads = list({lead_id for lead_id, _ in moments})
        if not leads:
            return []
        moves: dict[UUID, list[tuple[datetime, dict[str, Any]]]] = {}
        for lead_id, at, data in (
            await self.db.execute(
                select(LeadEvent.lead_id, LeadEvent.created_at, LeadEvent.data)
                .where(
                    LeadEvent.tenant_id == self.tenant_id,
                    LeadEvent.lead_id.in_(leads),
                    LeadEvent.kind.in_(("stage", "result")),
                )
                .order_by(LeadEvent.created_at, LeadEvent.id)
            )
        ).all():
            if isinstance(data, dict) and isinstance(data.get("stage"), str):
                moves.setdefault(lead_id, []).append((at, data))
        now = {
            lead_id: stage
            for lead_id, stage in (
                await self.db.execute(
                    select(Lead.id, Lead.stage).where(
                        Lead.tenant_id == self.tenant_id, Lead.id.in_(leads)
                    )
                )
            ).all()
        }
        found: list[str | None] = []
        for lead_id, at in moments:
            history = moves.get(lead_id, [])
            before = [data for when, data in history if when < at]
            later = [data for when, data in history if when >= at]
            if before:
                found.append(before[-1]["stage"])
            elif later:
                found.append(later[0].get("from_stage") or later[0].get("previous_stage"))
            else:
                found.append(now.get(lead_id))
        return found

    async def _call_back(
        self,
        in_pipeline: Any = None,
        waiting: dict[UUID, tuple[datetime, int]] | None = None,
    ) -> tuple[LeadRow, ...]:
        """My leads who called in the last few days and weren't reached since, newest first."""
        if waiting is None:
            waiting = await self._waiting_call_back(in_pipeline)
        if not waiting:
            return ()
        leads = (
            await self.db.scalars(
                select(Lead).where(Lead.tenant_id == self.tenant_id, Lead.id.in_(list(waiting)))
            )
        ).all()
        found = {row.lead_id: row for row in await self._rows(leads)}
        return tuple(
            found[lead_id].model_copy(update={"missed_at": at, "missed_calls": count})
            for lead_id, (at, count) in sorted(
                waiting.items(), key=lambda item: item[1][0], reverse=True
            )
            if lead_id in found
        )[:QUEUE_LIMIT]

    async def _waiting_call_back(
        self, in_pipeline: Any = None, *, team: bool = False
    ) -> dict[UUID, tuple[datetime, int]]:
        """My leads who called in the last few days and weren't reached since: when each
        last called, and how many of their calls were missed. ``team``: every lead this
        person may list (the team's To Call), not only their own."""
        rows = (
            await self.db.execute(
                select(
                    LeadEvent.id,
                    LeadEvent.lead_id,
                    LeadEvent.kind,
                    LeadEvent.data,
                    LeadEvent.created_at,
                )
                .join(
                    Lead,
                    and_(Lead.tenant_id == LeadEvent.tenant_id, Lead.id == LeadEvent.lead_id),
                )
                .where(
                    LeadEvent.tenant_id == self.tenant_id,
                    self._seen() if team else Lead.owner_person_id == self.viewer.person_id,
                    LeadEvent.kind.in_(("call", "result")),
                    LeadEvent.created_at >= self.now - timedelta(days=CALL_BACK_DAYS),
                    true() if in_pipeline is None else in_pipeline,
                )
                # The newest calls when there are more than the limit (a team's three days).
                .order_by(LeadEvent.created_at.desc())
                .limit(5000)
            )
        ).all()
        hidden = await self._private_calls(self.now - timedelta(days=CALL_BACK_DAYS))
        waiting: dict[UUID, tuple[datetime, int]] = {}
        for event_id, lead_id, kind, data, at in reversed(rows):
            if str(event_id) in hidden:
                continue
            if missed_call(kind, data):
                waiting[lead_id] = (at, waiting.get(lead_id, (at, 0))[1] + 1)
            elif reached(kind, data):
                waiting.pop(lead_id, None)
        return waiting

    async def badge(
        self,
        waiting: dict[UUID, tuple[datetime, int]] | None = None,
        *,
        fresh: bool = False,
        pipeline: str | None = None,
    ) -> Badge:
        """What is due for me: the Leads tab's badge and the phone's icon count. It counts
        exactly the rows of my Inbound To Call list (orchestrator, 1 Nov 2026, #9 option A:
        the badge said 4 over a list of 8), a lead who called and wasn't reached among them,
        once. Inbound leads only, as on Home: a Cold lead is never late or due on it
        (persona QA, 31 Oct 2026: "99+" over 7 leads). Sales alone, or the list named."""
        in_list = await self.list_leads(pipeline)
        mine = and_(
            Lead.tenant_id == self.tenant_id,
            Lead.owner_person_id == self.viewer.person_id,
            Lead.stage.in_(OPEN_STAGES),
            on_side("inbound"),
            *in_list,
            # As its To Call list: test leads aren't due for anyone.
            *await self.no_tests(),
        )
        older_count = None
        if fresh:
            older = await self.older_predicate()
            older_count = await self.older_count(mine, predicate=older)
            mine = and_(mine, ~older)
        if waiting is None:
            waiting = await self._waiting_call_back(and_(*in_list))
        day_end = self._day_start() + timedelta(days=1)
        row = (
            await self.db.execute(
                select(
                    func.count().filter(overdue_filter(self.now)),
                    func.count().filter(
                        in_view("to_call", day_end, waiting), *await self._to_ring()
                    ),
                ).where(mine)
            )
        ).one()
        return Badge(
            overdue=int(row[0]), to_call=int(row[1]), generated_at=self.now, older=older_count
        )

    async def _to_ring(self, person: UUID | None = None, *, once: bool = False) -> tuple[Any, ...]:
        """SQL for whom Start calling takes: nothing more than ever, until the owner says that
        people are asked first (permission.py). Nobody, for a seller who still learns.
        ``person``: another seller, whose list this is. ``once``: read now, for many counts."""
        if await permission.closed(self, person) is not None:
            return (false(),)
        rule = permission.read((await self.settings())[1])
        if once:
            return await permission.callable_now(self.db, rule, self.tenant_id)
        clause = permission.callable_clause(rule, self.tenant_id)
        return () if clause is None else (clause,)

    async def not_to_ring(
        self, lead_ids: Collection[UUID], person: UUID | None = None
    ) -> frozenset[UUID]:
        """Those of these leads that no list and no alert asks this seller to call."""
        ring = await self._to_ring(person)
        if not ring or not lead_ids:
            return frozenset()
        found = await self.db.scalars(
            select(Lead.id).where(Lead.tenant_id == self.tenant_id, Lead.id.in_(lead_ids), *ring)
        )
        return frozenset(lead_ids) - frozenset(found.all())

    async def next_lead(
        self, skip: UUID | None = None, pipeline: str | None = None, *, fresh: bool = False
    ) -> LeadDetail | None:
        """'Start calling': the one lead to call now (follow-ups due, then new leads), in
        one pipeline when ``pipeline`` is given."""
        me = self.viewer.person_id
        closed = await permission.closed(self)
        if closed is not None:
            # A new seller who may not call yet (permission.may_call).
            raise DeskError(403, closed.words)
        mine = and_(
            Lead.tenant_id == self.tenant_id,
            Lead.owner_person_id == me,
            Lead.stage.in_(OPEN_STAGES),
            worked(),
            # The list they stand in, else Sales; never a list they may not open.
            *await self.list_leads(pipeline),
            purposes.open_to(self.viewer),
            # "Start calling" never dials a test lead (Redmi tester, 17 Nov 2026).
            *await self.no_tests(),
            # Nor anyone the company's own rule leaves out.
            *await self._to_ring(),
        )
        if skip is not None:
            mine = and_(mine, Lead.id != skip)
        if fresh:
            mine = and_(mine, ~await self.older_predicate())
        lead = await self.db.scalar(
            select(Lead)
            .where(mine, Lead.next_action_at <= self.now)
            .order_by(Lead.next_action_at, Lead.created_at)
            .limit(1)
        ) or await self.db.scalar(
            select(Lead)
            .where(mine, Lead.stage == "new", Lead.next_action_at.is_(None))
            .order_by(Lead.created_at)
            .limit(1)
        )
        return None if lead is None else await self.detail(lead.id)

    async def leads(
        self,
        *,
        scope: Literal["mine", "team", "unassigned"],
        stage: str | None,
        search: str | None,
        offset: int,
        limit: int = PAGE_SIZE,
        test_only: bool = False,
        no_test: bool = False,
        older_only: bool = False,
        inactive_only: bool = False,
        fresh: bool = False,
        mark_older: bool = False,
        age: older_leads.AgeBand | None = None,
        owner_state: older_leads.OwnerState | None = None,
        owner: UUID | None = None,
        pipeline: str | None = None,
        sort: LeadSort | None = None,
        descending: bool | None = None,
        source: str | None = None,
        due: LeadDue | None = None,
        contact: LeadSince | None = None,
        created: LeadMade | None = None,
        duplicates: bool = False,
        side: Side | None = None,
        view: WorkView | None = None,
        step: str | None = None,
        when: FollowUpWhen | None = None,
        since: date | None = None,
        until: date | None = None,
        shelf: Literal["archived", "bin"] | None = None,
        tag: UUID | None = None,
        catalogue: str | None = None,
        campaign: str | None = None,
        ad_set: str | None = None,
        ad: str | None = None,
        form: str | None = None,
        page: str | None = None,
        import_batch: UUID | None = None,
        interest: str | None = None,
        freeze: int | None = None,
        moved: Moved | None = None,
        moved_from: date | None = None,
        moved_to: date | None = None,
        call_permit: permission.PermitFilter | None = None,
        whatsapp_permit: PermitState | None = None,
        worth: bool = False,
    ) -> LeadPage:
        """One page of leads. ``worth``: also what the open ones may bring (worths.py).
        ``freeze``: a bulk change's selection instead (bulk_jobs.py):
        no rows or counts, only ``total``, and up to ``freeze`` matching ids kept in
        ``self.frozen_ids`` (none when more match)."""
        limit = max(1, min(PAGE_SIZE, limit))
        if scope != "mine" and not self.viewer.can_see_team:
            raise DeskError(403, "Your role sees your own leads only.")
        # The list named, else Sales. A search looks through every list the person may open, as
        # the Bin and the review of possible duplicates do.
        in_list = (
            ()
            if pipeline is None and (search or shelf == "bin" or duplicates)
            else await self.list_leads(pipeline)
        )
        where: list[Any] = [self._seen(), *in_list]
        # The leads a person moved in a period, as Growth counts them: theirs by who moved
        # them, not by whose they are now; archived and older ones too (months.py).
        mover: UUID | None = None
        if moved is not None:
            if moved_from is None or moved_to is None or moved_to < moved_from:
                raise DeskError(422, "Choose the days the leads moved in.")
            mover = owner or (self.viewer.person_id if scope == "mine" else None)
            if not self.viewer.can_see_team:
                mover = self.viewer.person_id
            where.extend(await months.moved_leads(self, moved, moved_from, moved_to, person=mover))
            fresh = False
        older_count = None
        age_counts: dict[str, int] | None = None
        threshold = None
        fresh_clause: Any = None
        day_old: Any = None
        stage_old: Any = None
        if fresh or inactive_only:
            _, config = await self.settings()
            threshold = older_leads.days(config)
            older = older_leads.predicate(self.now, threshold)
            # Out of the way means out of the day's work. A lead that was interested or had
            # its demo in August stays in its stage's list and count, however quiet since.
            # A promise to an interested lead that is long past is late, on a computer as on
            # a phone: it is never a lead that can still come.
            quiet = and_(older, ~(await self.interest()).interested)
            day_old = quiet if due == "late" else older
            stage_old = quiet if due is None or due == "late" else older
            kept_out = day_old if view in ("to_call", "follow_ups") else stage_old
            older_scope = list(where)
            if scope == "mine":
                older_scope.append(Lead.owner_person_id == self.viewer.person_id)
            elif scope == "unassigned":
                older_scope.append(Lead.owner_person_id.is_(None))
            if side is not None:
                older_scope.append(on_side(side))
            older_count = await self.older_count(*older_scope, predicate=older)
            if inactive_only:
                where.append(older)
                if owner_state == "none":
                    where.append(Lead.owner_person_id.is_(None))
                elif owner_state == "left":
                    where.extend((Lead.owner_person_id.is_not(None), ~older_leads.active_owner()))
            elif since is None and until is None:
                # Asked for by the days they came in, they all show, however quiet since.
                fresh_clause = ~kept_out
                where.append(fresh_clause)
        if shelf is not None:
            # The Archived list and the Bin (shelf.py): every side, no work view; the Bin
            # is for owners and admins only.
            if shelf == "bin":
                if not self.viewer.can_delete:
                    raise DeskError(403, "Only owners and admins open the Bin.")
                where.append(Lead.binned_at.is_not(None))
            else:
                where.extend((Lead.archived_at.is_not(None), Lead.binned_at.is_(None)))
            created = view = when = None
            side = None
        elif created == "history":
            # Old leads brought in as history (2 Nov 2026): only this filter lists them,
            # all of them; none is in To Call or Follow-ups, so the work view is set aside.
            where.extend((Lead.pipeline == HISTORY, on_desk()))
            created = view = when = None
        else:
            # A lead in the Bin is in no list but the Bin, not even a search's.
            where.append(Lead.binned_at.is_(None))
            if not search and moved is None:
                # Nobody's work: in no list, tab or count. A search still finds them below,
                # and archived leads too ("findable").
                where.append(worked())
            # Inbound Leads or Cold Leads (migration 0146): every list, tab and count keeps
            # to the side picked, All Leads too (orchestrator, 15 Nov 2026, Leads part 05
            # and L1 #166: "All Leads 1.8K" on both sides read as unscoped; All Leads listed
            # both sides from 2 Nov 2026 until then). A search also finds an old lead kept as
            # history: "this person enquired in June".
            if side is not None and moved is not None:
                # The side Growth counted the lead on (lead_side), archived since or not.
                old = func.coalesce(Lead.pipeline, "live").in_(NOT_INBOUND)
                where.append(old if side == "cold" else ~old)
            elif side is not None:
                where.append(
                    or_(on_side(side), Lead.pipeline == HISTORY, Lead.archived_at.is_not(None))
                    if search
                    else on_side(side)
                )
        # To Call holds the leads who rang and weren't reached since, first (#9 option A).
        waiting: dict[UUID, tuple[datetime, int]] = {}
        # The first page of a side, or of a work view over both sides (?side=all), also
        # carries the tabs' and the stages' numbers.
        first_page = offset == 0 and (side is not None or view is not None)
        if view == "to_call" or first_page:
            waiting = await self._waiting_call_back(
                and_(*in_list) if in_list else None, team=scope != "mine"
            )
        day_end = self._day_start() + timedelta(days=1)
        # The late ones are money Home counts, and its number is this list's length: without
        # the test leads an older import left unmarked too.
        counted = await self.no_tests(money=due == "late")
        keen = (await self.interest()).interested
        view_clause: Any = None
        counting = first_page and freeze is None
        ring = await self._to_ring(once=True) if view == "to_call" or counting else ()
        if view is not None and view != "all":
            # A work view (Dipak's mockup, 31 Oct 2026): what to call today, the follow-ups.
            view_clause = in_view(view, day_end, waiting, interested=keen)
            if view == "to_call":
                view_clause = and_(view_clause, *ring)
            if not test_only:
                # Test leads are in no one's To Call, Follow-ups or Interested, as on the badge and
                # Home (Redmi tester, 17 Nov 2026); All Leads and Test data still list them.
                view_clause = and_(view_clause, *counted)
            where.append(view_clause)
        when_clause: Any = None
        if when is not None:
            # Follow-ups due today, overdue or upcoming.
            when_clause = in_when(when, self._day_start())
            where.append(when_clause)
        # The stage picker's numbers come with a side's first page (owner, 31 Oct 2026).
        journey: journeys.Journey | None = None
        if step is not None or counting:
            journey_key = (
                (await self._pipeline(pipeline)).key
                if pipeline is not None
                else journeys.MAIN_PIPELINE
            )
            journey = await self._labels(journey_key)
        step_clause: Any = None
        if step is not None and journey is not None:
            # One of the owner's stages; a lead with no step counts in its kind's stage.
            step_clause = in_step(journey, step)
            where.append(step_clause)
        chosen: Any = None
        if owner is not None:
            # One seller's leads, for their profile (owner, 21 Oct 2026): the team list only.
            if scope != "team":
                raise DeskError(422, "Choose the team's leads to see one seller's.")
            if moved is None:
                chosen = Lead.owner_person_id == owner
                where.append(chosen)
        if test_only:
            # Test and sample leads (sandbox seed, practice workspaces, Meta's testing
            # tool): easy to find and clear.
            where.append(or_(Lead.test_data.is_(True), Lead.name.like(META_TEST_LEAD)))
        elif no_test:
            # Home's money card and the lists it opens: the same leads in both.
            where.extend(await self.no_tests(money=True))
        if older_only:
            # Older enquiries from a Facebook Page, to give out in bulk or leave on Cold.
            where.append(older_enquiry())
        if tag is not None:
            # The leads carrying one of the workspace's tags (migration 0165, tags.py).
            where.append(lead_tags.clause(self, tag))
        if duplicates:
            # Leads that may be one person, for owners and managers to review (D4).
            if not self.viewer.can_manage:
                raise DeskError(403, "Only owners and admins review duplicate leads.")
            where.append(Lead.id.in_(duplicate_queue.reviewable(self.tenant_id)))
        if scope == "mine" and moved is None:
            where.append(Lead.owner_person_id == self.viewer.person_id)
        elif scope == "unassigned":
            where.append(Lead.owner_person_id.is_(None))
        if search:
            needle = search_needle(search)
            digits = "".join(ch for ch in search if ch.isdigit())
            terms = [Lead.name.ilike(needle), Lead.company.ilike(needle), Lead.city.ilike(needle)]
            if len(digits) >= 4:
                terms.append(Lead.phone.like(f"%{digits}%"))
            where.append(or_(*terms))
        where.extend(await permission.filter_clauses(self, call_permit, whatsapp_permit))
        if interest is not None and interest.strip():
            where.append(interest_key(Lead.interest) == allocation.key(interest))
        where.extend(
            self._list_filters(
                source=source,
                due=due,
                contact=contact,
                created=created,
                since=since,
                until=until,
            )
        )
        if contact == "no_reply":
            where.append((await self.interest()).quiet)
        from ac_platform.lead_desk.list_tools import source_clauses

        where.extend(
            source_clauses(
                {
                    "catalogue": catalogue,
                    "campaign": campaign,
                    "ad_set": ad_set,
                    "ad": ad,
                    "form": form,
                    "page": page,
                    "import_batch": import_batch,
                }
            )
        )
        if inactive_only:
            if offset == 0:
                activity = select(older_leads.last_touched().label("at")).where(*where).subquery()
                bands = (
                    await self.db.execute(
                        select(
                            *(
                                func.count().filter(
                                    older_leads.age_band(self.now, band, activity.c.at)
                                )
                                for band in older_leads.AGE_BANDS
                            )
                        ).select_from(activity)
                    )
                ).one()
                age_counts = dict(zip(older_leads.AGE_BANDS, map(int, bands), strict=True))
            if age is not None:
                where.append(older_leads.age_band(self.now, age, older_leads.last_touched()))
        # Each of the owner's stages' count for the same filters, before the stage pick:
        # the Pipeline stage picker's numbers (owner, 31 Oct 2026).
        step_counts: dict[str, int] = {}
        if counting and journey is not None:
            step_counts = count_steps(
                journey,
                (
                    await self.db.execute(
                        select(Lead.stage, Lead.step, func.count())
                        .where(*(item for item in where if item is not step_clause))
                        .group_by(Lead.stage, Lead.step)
                    )
                ).all(),
            )
        # Every stage's count for the same people and search, before the stage
        # filter: the stage tabs' numbers (owner, 22 Oct 2026).
        stage_counts = {
            str(key): int(count)
            for key, count in (
                await self.db.execute(
                    select(Lead.stage, func.count()).where(*where).group_by(Lead.stage)
                )
            ).all()
        }
        stage_worth = None
        if worth:
            stage_worth = await worths.by_stage(self, where)
        # Each work view's count for the same people, search and filters, on a side's first
        # page: the tabs read "To Call 7 · Follow-ups 4 · All Leads 1,178", and a seller's own
        # Inbound To Call is the badge's number (competitor teardown #9). Not the stage
        # picked: the tabs count the side, the stage chips count the tab (design-research,
        # Leads part 05 item 8, 15 Nov 2026: "To Call 0" beside "All stages 540" with Won
        # picked).
        view_counts: dict[str, int] = {}
        if counting:
            # The follow-up filter counts as the list applies it (robot J181, 2 Nov 2026: To
            # Call said 3 over an empty list); only inside Follow-ups is it the tab's own split.
            split = when_clause if view == "follow_ups" else None
            # All of them on the side picked (orchestrator, 15 Nov 2026).
            rest = [
                item
                for item in where
                if item is not view_clause
                and item is not split
                and item is not step_clause
                and item is not fresh_clause
            ]
            to_call = and_(in_view("to_call", day_end, waiting), *ring)
            follow_ups = in_view("follow_ups", day_end)
            interested = in_view("interested", day_end, interested=keen)
            if not test_only:
                # The tabs count their lists: no test leads ("To Call 7" over a Meta test
                # lead, Redmi tester, 17 Nov 2026).
                to_call = and_(to_call, *counted)
                follow_ups = and_(follow_ups, *counted)
                interested = and_(interested, *counted)
            everyone: Any = true()
            if fresh_clause is not None:
                # Each tab leaves out what its own list does, whichever tab is open.
                to_call = and_(to_call, ~day_old)
                follow_ups = and_(follow_ups, ~day_old)
                interested = and_(interested, ~stage_old)
                everyone = ~stage_old
            found = (
                await self.db.execute(
                    select(
                        func.count().filter(to_call),
                        func.count().filter(follow_ups),
                        func.count().filter(interested),
                        func.count().filter(everyone),
                    ).where(*rest)
                )
            ).one()
            view_counts = {
                "to_call": int(found[0]),
                "follow_ups": int(found[1]),
                "interested": int(found[2]),
                "all": int(found[3]),
            }
        if stage == "open":
            where.append(Lead.stage.in_(OPEN_STAGES))
        elif stage is not None:
            where.append(Lead.stage == stage)
        if freeze is not None:
            # "All 522 matching", frozen now: the ids, or none past the cap.
            matching = int(await self.db.scalar(select(func.count()).where(*where)) or 0)
            ids = (
                list(
                    await self.db.scalars(
                        select(Lead.id).where(*where).order_by(Lead.id).limit(freeze + 1)
                    )
                )
                if matching <= freeze
                else []
            )
            # READ COMMITTED can see new matches after the count. One extra id
            # detects overflow without loading the full selection or truncating it.
            matching = max(matching, len(ids))
            self.frozen_ids = ids if matching <= freeze else []
            return LeadPage(leads=(), total=matching, next_offset=None)
        owner_counts: dict[str, int] = {}
        if scope == "team":
            # Per seller for the same filters, the seller picked left out (25 Oct 2026).
            owner_counts = {
                str(person) if person is not None else "none": int(count)
                for person, count in (
                    await self.db.execute(
                        select(Lead.owner_person_id, func.count())
                        .where(*(item for item in where if item is not chosen))
                        .group_by(Lead.owner_person_id)
                    )
                ).all()
            }
        total = int(await self.db.scalar(select(func.count()).where(*where)) or 0)
        # The lead's id ends every order (owner's bug report, 31 Oct 2026): leads that share
        # their times, as an import's do, otherwise came back on two pages.
        # Every view and stage, Cold too, shows the newest arrival first (owner, 12 Dec 2026:
        # no sort is needed on the list, the API puts the most recently arrived lead first).
        # To Call keeps who rang and wasn't reached ahead of it; its order is call_order,
        # the same newest-first order, which Home's next lead reads as its first row.
        order: tuple[Any, ...] = (
            (*call_backs_first(waiting), *call_order(self.now, self._day_start()))
            if view == "to_call"
            else self._list_order("created", True)
        )
        if inactive_only:
            order = (older_leads.last_touched(), Lead.id)
        elif sort is not None:
            # A sort an API caller picks still wins.
            order = self._list_order(sort, descending)
        leads = (
            await self.db.scalars(
                select(Lead).where(*where).order_by(*order).offset(offset).limit(limit)
            )
        ).all()
        rows = await self._rows(leads)
        if inactive_only or mark_older:
            rows = await self.mark_older(rows)
        if view == "to_call" and waiting:
            # A missed call's row says so: "Missed call 4 min ago · 2 calls".
            rows = tuple(
                row.model_copy(
                    update={
                        "missed_at": waiting[row.lead_id][0],
                        "missed_calls": waiting[row.lead_id][1],
                    }
                )
                if row.lead_id in waiting
                else row
                for row in rows
            )
        return LeadPage(
            leads=rows,
            total=total,
            next_offset=offset + limit if offset + limit < total else None,
            stage_counts=stage_counts,
            step_counts=step_counts,
            owner_counts=owner_counts,
            view_counts=view_counts,
            stage_worth=stage_worth,
            older=older_count,
            age_counts=age_counts,
            older_after_days=(threshold or "never") if inactive_only else None,
        )

    def _list_filters(
        self,
        *,
        source: str | None,
        due: LeadDue | None,
        contact: LeadSince | None,
        created: LeadMade | None,
        since: date | None = None,
        until: date | None = None,
    ) -> list[Any]:
        """The list's filters, by the business's day (India time, as the desk counts days):
        where the lead came from, its next follow-up, the last contact, when it came.
        ``since`` and ``until``: a range of the business's days, both days in."""
        day = self._day_start()
        where: list[Any] = []
        if source is not None:
            # A kind ("csv"), or a list's own name from a file's Source column (ph1-18).
            where.append(
                Lead.source == source if source in SOURCE_LABELS else Lead.source_label == source
            )
        if due == "late":
            where.append(and_(Lead.stage.in_(OPEN_STAGES), Lead.next_action_at < self.now))
        elif due == "today":
            where.append(
                and_(Lead.next_action_at >= day, Lead.next_action_at < day + timedelta(days=1))
            )
        elif due == "week":
            where.append(
                and_(Lead.next_action_at >= day, Lead.next_action_at < day + timedelta(days=7))
            )
        elif due == "none":
            # No next step: an open lead past New with nothing planned.
            where.append(
                and_(
                    Lead.stage.in_(OPEN_STAGES),
                    Lead.stage != "new",
                    Lead.next_action_at.is_(None),
                )
            )
        if contact == "never":
            where.append(Lead.last_contact_at.is_(None))
        elif contact is not None and contact != "no_reply":  # which leads() reads itself
            where.append(Lead.last_contact_at >= day - timedelta(days=BACK_DAYS[contact]))
        if created == "yesterday":
            # The day before today, by when it came in (owner, 16 Nov 2026).
            where.append(and_(day - timedelta(days=1) <= ARRIVED, day > ARRIVED))
        elif created in ("this_month", "last_month"):
            first = self.now.astimezone(IST).date().replace(day=1)
            start = (first - timedelta(days=1)).replace(day=1) if created == "last_month" else first
            end = first if created == "last_month" else (first + timedelta(days=32)).replace(day=1)
            where.append(and_(business_day(start) <= ARRIVED, business_day(end) > ARRIVED))
        elif created is not None:
            # When it came in, as the person sent it: an older enquiry brought in today
            # came in on its own day, not today (owner, 2 Nov 2026).
            where.append(day - timedelta(days=BACK_DAYS[created]) <= ARRIVED)
        if since is not None:
            where.append(business_day(since) <= ARRIVED)
        if until is not None:
            where.append(business_day(until + timedelta(days=1)) > ARRIVED)
        return where

    @staticmethod
    def _list_order(sort: LeadSort, descending: bool | None) -> tuple[Any, ...]:
        """A sort over the whole list. By default the next action and the name go up,
        the last contact and the newest arrival come first; empty values go last."""
        column: Any = {
            "next_action": Lead.next_action_at,
            "last_contact": Lead.last_contact_at,
            "name": func.lower(Lead.name),
            # Newest first by when it came in, as the person sent it, not when it was
            # brought into Sales X-Ray (owner, 16 Nov 2026).
            "created": ARRIVED,
        }[sort]
        down = descending if descending is not None else sort in ("last_contact", "created")
        primary = column.desc() if down else column.asc()
        return (primary.nulls_last(), Lead.id)

    async def leads_per_day(
        self, *, since: date, until: date, side: Side | None = None
    ) -> LeadsPerDay:
        """Leads that came in on each of the business's days from ``since`` to ``until``
        (both in), by when the person sent them, for the same leads the list shows: owners
        and managers only (owner, 16 Nov 2026). Every day is listed, a quiet day as 0."""
        if not self.viewer.can_see_team:
            raise DeskError(403, "Only owners and managers see leads per day.")
        if until < since or (until - since).days >= PER_DAY_MAX:
            raise DeskError(422, f"Choose up to {PER_DAY_MAX} days.")
        where: list[Any] = [
            self._seen(),
            worked(),
            purposes.sales(self.tenant_id),
            business_day(since) <= ARRIVED,
            business_day(until + timedelta(days=1)) > ARRIVED,
        ]
        if side is not None:
            where.append(on_side(side))
        counts: dict[date, int] = {}
        for (arrived,) in (await self.db.execute(select(ARRIVED).where(*where))).all():
            local = arrived.astimezone(IST).date() if arrived.tzinfo else arrived.date()
            counts[local] = counts.get(local, 0) + 1
        days = tuple(
            DayCount(day=since + timedelta(days=n), count=counts.get(since + timedelta(days=n), 0))
            for n in range((until - since).days + 1)
        )
        return LeadsPerDay(days=days, total=sum(day.count for day in days))

    async def activity(
        self,
        *,
        day: WorkDay = "today",
        before: datetime | None = None,
        person: UUID | None = None,
        team: bool = False,
        limit: int = WORK_PAGE,
        calls: bool = False,
        month: date | None = None,
        connected: bool = False,
    ) -> ActivityPage:
        """What a seller did, newest first: calls, outcomes, notes, stage moves, meetings
        and messages, on the leads the viewer can see. A seller sees their own work; an
        owner or admin may look at a seller's (a private call stays private).

        ``team``: the whole team's day for those who see the team (Home's Team today,
        owner, 27 Oct 2026): everyone's work, the leads given out and the leads that came
        in, on the team's leads; private calls stay their sellers' own.

        ``calls``: the calls alone (Calls opened from a number on Home or Team, owner,
        2 Nov 2026), each read as Home counts it.

        ``month``: its first day; the calls a month's Growth counts and no others, or only
        the ``connected`` ones (months.calls). Its pages carry no counts: Growth has them."""
        from ac_platform.lead_desk.activity_summary import activity_window, never_placed

        who = person or self.viewer.person_id
        limit = max(1, min(WORK_PAGE, limit))
        start = self._day_start()
        if month is not None:
            # Its calls are found below; an empty window, so no page counts the month again.
            after = upto = months.moments(month, self.now)[0]
        elif day == "yesterday":
            after, upto = start - timedelta(days=1), start
        elif day == "recent":
            after, upto = datetime(1970, 1, 1, tzinfo=UTC), self.now + timedelta(minutes=1)
        elif day == "week":
            after, upto = start - timedelta(days=6), self.now + timedelta(minutes=1)
        else:
            after, upto = start, self.now + timedelta(minutes=1)
        window = activity_window(self, after, upto, person=person, team=team)
        # A dial its phone's call log never showed was not placed (phone QA ph1-50, 1 Nov
        # 2026: five "You called" rows that were back-outs from the dialler), and "Didn't
        # call" is never a call, for its seller too: in no count and on no page.
        alone = None if team and person is None else who
        window.append(~await never_placed(self, after, who=alone))
        window.append(purposes.open_to(self.viewer))
        joined = and_(Lead.id == LeadEvent.lead_id, Lead.tenant_id == LeadEvent.tenant_id)
        hidden = await self._private_calls(after)
        aggregate = (
            select(
                LeadEvent.kind,
                func.count(),
                func.count().filter(LeadEvent.created_at >= start),
                func.count().filter(LeadEvent.created_at >= start - timedelta(days=6)),
            )
            .join(Lead, joined)
            .where(*window)
            .group_by(LeadEvent.kind)
        )
        grouped = (await self.db.execute(aggregate)).all()
        counts = {str(kind): int(total) for kind, total, _, _ in grouped}
        today_counts = {str(kind): int(today) for kind, _, today, _ in grouped}
        week_counts = {str(kind): int(week) for kind, _, _, week in grouped}
        # The last week's calls as Home counts them (_call_rows): connected is call_answered,
        # never a dial's time away; unknown is neither connected nor not, the phone never said
        # (owner and Dipak, 2 Nov 2026). A feed: calls on test leads stay listed here (only
        # the numbers leave them out).
        week_start = start - timedelta(days=6)
        for number in ("connected", "unknown"):
            today_counts[number] = week_counts[number] = 0
        async for call in self._every_call(
            max(after, week_start), upto, person=person, team=team, counted=False
        ):
            if call_answered(call.data):
                number = "connected"
            elif not outcome_known(call.data):
                number = "unknown"
            else:
                continue
            today_counts[number] += call.at >= start
            week_counts[number] += call.at >= week_start
        latest = (
            await self.db.execute(
                select(
                    func.max(LeadEvent.created_at),
                    func.max(LeadEvent.created_at).filter(LeadEvent.kind == "call"),
                )
                .join(Lead, joined)
                .where(*window)
            )
        ).one()
        page = [*window, LeadEvent.kind == "call"] if calls else [*window]
        if before is not None:
            page.append(LeadEvent.created_at < before)
        found: list[UUID] = []
        further = False
        if month is not None:
            found, further = await months.calls(
                self,
                month,
                person=person,
                team=team,
                connected=connected,
                before=before,
                limit=limit,
            )
            page = [LeadEvent.tenant_id == self.tenant_id, LeadEvent.id.in_(found)]
        rows = (
            await self.db.execute(
                select(LeadEvent, Lead)
                .join(Lead, joined)
                .where(*page)
                .order_by(LeadEvent.created_at.desc(), LeadEvent.id.desc())
                .limit(len(found) if month is not None else limit + 1)
            )
        ).all()
        more = further if month is not None else len(rows) > limit
        rows = rows if month is not None else rows[:limit]
        # The public cursor is a timestamp. Include every event at the boundary
        # so a batch of synced calls with identical timestamps is never skipped.
        if more and rows and month is None:
            boundary = rows[-1][0].created_at
            ties = (
                await self.db.execute(
                    select(LeadEvent, Lead)
                    .join(Lead, joined)
                    .where(*page, LeadEvent.created_at == boundary)
                    .order_by(LeadEvent.id.desc())
                )
            ).all()
            rows = [row for row in rows if row[0].created_at != boundary] + list(ties)
        # Each call as Home counts it: beside its phone's call log and its seller's answer.
        listed = [
            CallRow(event.id, event.actor_person_id, lead.id, event.created_at, event.data)
            for event, lead in rows
            if event.kind == "call" and str(event.id) not in hidden
        ]
        counted = {call.event_id: call.data for call in await self._placed(listed)}
        recordings = (
            await self.db.scalars(
                select(LeadEvent)
                .where(
                    LeadEvent.tenant_id == self.tenant_id,
                    LeadEvent.kind == "call",
                    LeadEvent.data["for_call"].as_string().in_([str(row[0].id) for row in rows]),
                )
                .order_by(LeadEvent.created_at.desc())
            )
        ).all()
        joined_recordings = self._joined_recordings([*recordings, *(row[0] for row in rows)])
        removed = await self._undone(
            str(event.id)
            for event, _ in rows
            if event.kind == "note" or event.data.get("via") == CALL_FILL
        )
        # The team's day names everyone in it: who did it, and whom a lead went to or from.
        people = (
            {
                person_id
                for event, _ in rows
                for person_id in (
                    event.actor_person_id,
                    self._uuid(event.data.get("to")),
                    self._uuid(event.data.get("from")),
                )
                if person_id is not None
            }
            if team
            else {who}
        )
        names = await self._names(people)
        photos = await person_photos.photo_urls(self.db, list(people))
        labels: dict[str, journeys.Journey] = {}
        items: list[ActivityItem] = []
        for event, lead in rows:
            if (str(event.id) in hidden and event.actor_person_id != self.viewer.person_id) or str(
                event.id
            ) in removed:
                continue
            key = journeys.pipeline_of(lead)
            if key not in labels:
                labels[key] = await self._labels(key)
            items.append(
                ActivityItem(
                    event_id=event.id,
                    lead_id=lead.id,
                    lead_name=lead.name,
                    stage_label=labels[key].label(lead.stage, lead.step),
                    side=lead_side(lead.pipeline),
                    event=self._event_view(
                        event,
                        names,
                        photos=photos,
                        hidden=hidden,
                        recording=joined_recordings.get(str(event.id)),
                        counted=counted.get(event.id),
                    ),
                )
            )
        items = await self._with_reports(items)
        return ActivityPage(
            items=tuple(items),
            next_before=rows[-1][0].created_at if more and rows else None,
            counts=counts,
            today_counts=today_counts,
            week_counts=week_counts,
            last_active_at=latest[0],
            last_call_at=latest[1],
            timezone=str(IST),
        )

    async def _call_reports(self, events: list[LeadEventView]) -> list[CallReportState | None]:
        """Each event's report, parallel to ``events`` (after-call spec, 11 Dec 2026): a
        connected call's state from its recording, or ``no_recording`` for a talked call
        nothing was uploaded for. Not-connected calls and other events carry none. One
        statement for the lot."""
        from ac_platform.conversation_intelligence.acquisition_library import (
            report_state,
            report_states,
        )

        states = await report_states(
            self.db,
            self.tenant_id,
            [e.submission_id for e in events if e.kind == "call" and e.submission_id],
            self.now,
        )
        out: list[CallReportState | None] = []
        for event in events:
            state: dict[str, Any] | None = None
            if event.kind == "call" and event.submission_id is not None:
                state = states.get(event.submission_id)
            elif event.kind == "call" and event.connected is True and not event.simulated:
                state = report_state(
                    None, has_report=False, plan_state=None, seconds=None, since=None, now=self.now
                )
            out.append(None if state is None else CallReportState(**state))
        return out

    async def _with_reports(self, items: list[ActivityItem]) -> list[ActivityItem]:
        """Each connected call row's report (``_call_reports``); other rows carry none."""
        reports = await self._call_reports([item.event for item in items])
        return [
            item if report is None else item.model_copy(update={"report": report})
            for item, report in zip(items, reports, strict=True)
        ]

    async def lead_for_call(self, submission_id: UUID) -> LeadDetail | None:
        """The lead a call's report belongs to, when this person may open it, else None
        (competitor teardown #24: the Report's AI notes offer Apply chips only over a lead
        the viewer can change; the chips write nothing until the seller taps Save). A lead
        merged away answers with the lead it went into. Reads only."""
        lead_id: UUID | None = await self.db.scalar(
            select(LeadEvent.lead_id)
            .where(
                LeadEvent.tenant_id == self.tenant_id,
                LeadEvent.kind == "call",
                LeadEvent.data["submission_id"].as_string() == str(submission_id),
            )
            .order_by(LeadEvent.created_at.desc())
            .limit(1)
        ) or await self.db.scalar(
            select(Lead.id).where(
                Lead.tenant_id == self.tenant_id, Lead.last_submission_id == submission_id
            )
        )
        found = (
            await self.db.scalar(
                select(Lead).where(Lead.tenant_id == self.tenant_id, Lead.id == lead_id)
            )
            if lead_id is not None
            else None
        )
        if found is None:
            return None
        try:
            return await self.detail((await self._live(found)).id)
        except DeskError:
            return None

    async def detail(
        self, lead_id: UUID, *, mark_older: bool = False, include_report: bool = False
    ) -> LeadDetail:
        """The lead and its history. ``include_report`` (the lead page's call history,
        ``?include_report=1``) adds each call event's ``report``; without it the events are
        exactly as before."""
        found = await self._detail(lead_id, mark_older=mark_older)
        if not include_report:
            return found
        reports = await self._call_reports(list(found.events))
        return found.model_copy(
            update={
                "events": tuple(
                    event if report is None else event.model_copy(update={"report": report})
                    for event, report in zip(found.events, reports, strict=True)
                )
            }
        )

    async def _detail(self, lead_id: UUID, *, mark_older: bool = False) -> LeadDetail:
        lead, worked_before = await self._readable(lead_id)
        _, config = await self.settings()
        journey = await self._labels(journeys.pipeline_of(lead))
        suggestion = await signals.lead_suggestion(
            self.db, self.tenant_id, lead.id, lead.stage, lead.step, journey
        )
        events = (
            await self.db.scalars(
                select(LeadEvent)
                .where(LeadEvent.tenant_id == self.tenant_id, LeadEvent.lead_id == lead.id)
                .order_by(LeadEvent.created_at.desc(), LeadEvent.id)
                .limit(100)
            )
        ).all()
        priced = await price_talk.current(self.db, self.tenant_id, lead.id)
        people: set[UUID | None] = {lead.owner_person_id}
        if priced is not None:
            people.add(priced.actor_person_id)
        for event in events:
            people.add(event.actor_person_id)
            for key in ("to", "from"):
                value = event.data.get(key)
                if isinstance(value, str):
                    with contextlib.suppress(ValueError):
                        people.add(UUID(value))
        # Who the lead may go to (managers; a seller giving their own lead, their
        # colleagues), read first so one look-up finds every photo.
        can_give = await self._may_give(lead)
        sellers = (
            [rep.state for rep in await self._reps()]
            if self.viewer.can_manage
            else [
                rep.state
                for rep in await self._reps()
                if rep.state.person_id != self.viewer.person_id
            ]
            if can_give
            else []
        )
        names = await self._names(people)
        photos = await person_photos.photo_urls(
            self.db, people | {seller.person_id for seller in sellers}
        )
        # Each message, email and call line's outreach touch (v1.95, outreach.py).
        touches = await outreach.lines(self, events)
        said = await call_marks.read(self.db, self.tenant_id, lead_ids=(lead.id,))
        # "Called by mistake" stays on the history for everyone who sees the lead.
        mistaken = frozenset(call for call, what in said.items() if what == call_marks.MISTAKE)
        hidden = frozenset(said) - mistaken
        never = frozenset(call for call, what in said.items() if what == call_marks.NOT_PLACED)
        # Changes an AI app made and someone undid (docs/product/ai-writes.md).
        undone = frozenset(
            str(event.data[UNDO_OF])
            for event in events
            if event.kind == "edited" and isinstance(event.data.get(UNDO_OF), str)
        )
        # A recording that names its call joins that call's row (owner, 22 Oct 2026).
        joined = self._joined_recordings(events)
        can_edit = self.viewer.can_manage or lead.owner_person_id == self.viewer.person_id
        reps = tuple(
            RepOption(
                person_id=seller.person_id,
                name=seller.name,
                open_leads=seller.open_leads,
                available=seller.available,
                on_leave=seller.on_leave,
                photo_url=photos.get(seller.person_id),
            )
            for seller in sellers
        )
        current = journey.resolve(lead.stage, lead.step)
        moves = (
            tuple(
                self._move_option(move)
                for move in transitions.moves(journey, current, can_manage=self.viewer.can_manage)
            )
            if can_edit
            else ()
        )
        meeting = await meeting_rows.open_meeting(self.db, self.tenant_id, lead.id)
        if meeting is not None and meeting.host_person_id not in names:
            names.update(await self._names([meeting.host_person_id]))
        fields = tuple(
            FieldValue(label=label, value=value)
            for label, value in (
                ("Phone", lead.phone),
                ("Email", lead.email),
                ("Company", lead.company),
                ("City", lead.city),
                ("Language", lead.language),
                ("Interested in", lead.interest),
            )
            if value
        )
        rows = await self._rows([lead])
        row = (await self.mark_older(rows) if mark_older else rows)[0]
        # After-call answers their seller undid: marked, so they count nowhere (ph2-37).
        answers_undone = frozenset(
            str(event.data[transitions.UNDONE_RESULT])
            for event in events
            if event.kind == "edited" and isinstance(event.data.get(transitions.UNDONE_RESULT), str)
        )
        from .call_evidence import EVIDENCE, MANUAL, OUTCOME, project_events
        from .capture_refusals import REFUSED

        projected = await project_events(self.db, self.tenant_id, events)
        # A call heard as voicemail reads as Home counts it, not connected (B07).
        tracked_data = {
            event_id: data
            for event_id, data in projected.items()
            if data.get("confirmation") or heard_voicemail(data)
        }
        return LeadDetail(
            lead=row.model_copy(
                update={
                    "owner_photo_url": photos.get(lead.owner_person_id)
                    if lead.owner_person_id
                    else None
                }
            ),
            phone=lead.phone,
            email=lead.email,
            owner_reason=lead.owner_reason,
            next_action_note=lead.next_action_note,
            fields=fields,
            source_fields=self._source_fields(lead.payload),
            phone_numbers=contact_numbers(
                lead.phone, lead.payload, default_country=str(config["default_country"])
            ),
            attribution=attribution(lead.payload),
            events=tuple(
                self._event_view(
                    event,
                    names,
                    hidden=hidden,
                    recording=joined.get(str(event.id)),
                    undone=undone,
                    lead_owner=lead.owner_person_id,
                    photos=photos,
                    answers_undone=answers_undone,
                    touch=touches.get(event.id),
                    counted=tracked_data.get(event.id),
                    mistaken=mistaken,
                )
                for event in events
                if not (
                    event.kind == "edited"
                    and (
                        event.data.get(EVIDENCE)
                        or event.data.get(MANUAL)
                        or event.data.get(OUTCOME)
                        or event.data.get(REFUSED)
                    )
                )
                and not (event.kind == "edited" and event.data.get(PRIVATE_CALL))
                and not (event.kind == "edited" and event.data.get(TIMED_CALL))
                and not (event.kind == "edited" and UNDO_OF in event.data)
                and not (event.kind == "edited" and SAY_ASK in event.data)
                and not told_already(event.kind, event.data)
                # What the AI remembers of a chat stands in its own place (ai_replies.memory).
                and not (event.kind == "suggestion" and AI_MEMORY in event.data)
                and not (event.kind == "note" and str(event.id) in undone)
                # A field the call filled and someone undid (call_data undo-fill).
                and not (event.data.get("via") == CALL_FILL and str(event.id) in undone)
                and (str(event.id) not in hidden or event.actor_person_id == self.viewer.person_id)
                and str(event.id) not in never
                and not (event.kind == "call" and str(event.data.get("for_call")) in joined)
            ),
            can_edit=can_edit,
            can_assign=self.viewer.can_manage,
            can_give=can_give,
            reps=reps,
            call_mode=self.call_mode,
            first_call_minutes=first_call_minutes(lead.created_at, lead.first_contact_at),
            stage_suggestion=StageSuggestion(**suggestion) if suggestion else None,
            stage_choices=tuple(
                StageChoice(
                    key=stage.key,
                    label=stage.label,
                    kind=stage.kind,
                    meaning=MILESTONE_WORDS[stage.milestone],
                )
                for stage in journey.pickable()
            ),
            moves=moves,
            meeting=meeting_rows.view(
                meeting,
                names.get(meeting.host_person_id) if meeting.host_person_id else None,
            )
            if meeting is not None
            else None,
            tasks=await task_book.views(
                self.db, await task_book.TaskBook(self).open_for(lead.id), lead.name, self.now
            ),
            duplicates=await duplicate_queue.hints(self, lead),
            merged_into=await duplicate_queue.merged_into(self, lead),
            worked_before=worked_before,
            undo_result=await self._undoable(lead),
            won_amount=await self._won_amount(lead),
            price=self._lead_price(priced, names, photos),
            worth=await worths.of_lead(self, lead),
            # Read by any member (v1.93.1): the next try after a call falls in them.
            work_hours=hours_view(work_hours.parse((await self.settings())[1]), self.now),
            outreach=await outreach.for_lead(self, lead),
            sales=await self._sales(lead, config),
            permit=await permission.of_lead(self, lead, can_note=can_edit),
            say=await say_prices.flags(self, lead.id),
        )

    async def _sales(self, lead: Lead, config: Mapping[str, Any]) -> LeadSales | None:
        """What it wants to buy and its payment links, also of leads merged into it."""
        merged: Sequence[Lead] = ()
        if lead_wants.looks_back(config):
            merged = (
                await self.db.scalars(select(Lead).where(Lead.id.in_(await self.joined(lead.id))))
            ).all()
        # Whose money isn't asked for has no question either (money/book.py).
        from ac_platform.lead_desk.money.book import apart
        from ac_platform.lead_desk.razorpay import links, twice

        asks = [one.payload for one in merged if not apart(lead, one)]
        found = lead_wants.sales(
            config,
            lead.payload,
            more=[one.payload for one in merged],
            asks=asks,
            today=self.now.astimezone(IST).date(),
        )
        if found is None or lead.stage != "won":
            return found
        back = twice.questions((lead.payload, *asks), links._run(lead))
        return found.model_copy(update={"same_refunds": back}) if back else found

    @staticmethod
    def _lead_price(
        event: LeadEvent | None,
        names: Mapping[UUID, str],
        photos: Mapping[UUID, str | None],
    ) -> LeadPrice | None:
        found = price_talk.read(event.data) if event is not None else None
        if event is None or found is None:
            return None
        by = event.actor_person_id
        return LeadPrice(
            **found.model_dump(),
            at=event.created_at,
            by_person_id=by,
            by_name=names.get(by) if by else None,
            by_photo_url=photos.get(by) if by else None,
        )

    async def _won_amount(self, lead: Lead) -> int | None:
        """A Won lead's newest deal amount: a correction is a newer row (0150)."""
        if lead.stage != "won":
            return None
        amount: int | None = await self.db.scalar(
            select(LeadDealAmount.amount)
            .where(
                LeadDealAmount.tenant_id == self.tenant_id,
                LeadDealAmount.lead_id == lead.id,
                refunds.kept(),
            )
            .order_by(LeadDealAmount.created_at.desc(), LeadDealAmount.id.desc())
            .limit(1)
        )
        return amount

    @staticmethod
    def _move_option(move: transitions.Move) -> MoveOption:
        return MoveOption(
            step=move.stage.key,
            label=move.stage.label,
            kind=move.stage.kind,
            milestone=move.stage.milestone,
            group=move.group,
            action=move.action,
            needs=move.needs,
            asks=move.asks,
            reasons=tuple(ReasonOption(key=key, label=label) for key, label in move.reasons),
        )

    @staticmethod
    def _source_fields(payload: Mapping[str, Any]) -> tuple[FieldValue, ...]:
        values: list[FieldValue] = []
        for name, value in flatten(payload).items():
            if (
                value is None
                or isinstance(value, (dict, list))
                or str(name).startswith("_")
                or str(name) in REFERENCE_KEYS  # a source's own id, not an answer
            ):
                continue
            text = " ".join(str(value).split())
            if text:
                label = str(name).replace("_", " ").strip()
                values.append(FieldValue(label=label[:1].upper() + label[1:120], value=text[:500]))
            if len(values) >= 60:
                break
        return tuple(values)

    @staticmethod
    def _uuid(value: Any) -> UUID | None:
        try:
            return UUID(str(value)) if value else None
        except ValueError:
            return None

    @staticmethod
    def _joined_recordings(events: Sequence[LeadEvent]) -> dict[str, LeadEvent]:
        """Call event id -> the newest recording event naming that call.

        Only calls in ``events`` count: a recording whose call is older than the
        shown history stays a row of its own.
        """
        present = {str(event.id) for event in events}
        joined: dict[str, LeadEvent] = {}
        for event in events:  # newest first
            target = event.data.get("for_call") if event.kind == "call" else None
            if (
                isinstance(target, str)
                and event.data.get("recording") is True
                and target in present
                and target not in joined
            ):
                joined[target] = event
        return joined

    def _event_view(
        self,
        event: LeadEvent,
        names: Mapping[UUID, str],
        *,
        hidden: frozenset[str] = frozenset(),
        recording: LeadEvent | None = None,
        undone: frozenset[str] = frozenset(),
        lead_owner: UUID | None = None,
        photos: Mapping[UUID, str | None] | None = None,
        answers_undone: frozenset[str] = frozenset(),
        counted: Mapping[str, Any] | None = None,
        touch: TouchView | None = None,
        mistaken: frozenset[str] = frozenset(),
    ) -> LeadEventView:
        mistake = event.kind == "call" and str(event.id) in mistaken
        phone_call = event.kind == "call" and event.data.get("via") in {
            "phone",
            "dialler_recording",
        }
        data = event.data
        by_app = data.get("by_app") if isinstance(data.get("by_app"), dict) else None
        change_id = self._uuid(by_app.get("change")) if by_app else None
        can_undo = (
            change_id is not None
            and str(event.id) not in undone
            and event.created_at >= self.now - timedelta(days=APP_CHANGE_UNDO_DAYS)
            and (
                self.viewer.can_manage
                or self.viewer.person_id in {event.actor_person_id, lead_owner}
            )
        )
        to, previous = self._uuid(data.get("to")), self._uuid(data.get("from"))
        stage = data.get("stage") if isinstance(data.get("stage"), str) else None
        reason = data.get("reason") if isinstance(data.get("reason"), str) else None
        follow = data.get("follow_up_at")
        moved = data.get("v") == 2
        # A call as Home counted it (``counted``, My work and Calls): its outcome, its talk
        # seconds, never a dial's time away, and where they came from (owner and Dipak,
        # 2 Nov 2026). A recording joined to it says it connected.
        call: Mapping[str, Any] | None = None
        if event.kind == "call" and counted is not None:
            call = (
                {**counted, "submission_id": recording.data.get("submission_id")}
                if recording is not None and recording.data.get("submission_id")
                else counted
            )
        meeting = event.kind == "meeting"

        def text(key: str) -> str | None:
            value = data.get(key)
            return value if isinstance(value, str) else None

        def when(key: str) -> datetime | None:
            value = data.get(key)
            if not isinstance(value, str):
                return None
            with contextlib.suppress(ValueError):
                return datetime.fromisoformat(value)
            return None

        from .call_evidence import call_started_at

        return LeadEventView(
            kind=event.kind,
            at=call_started_at(call, event.created_at) if call is not None else event.created_at,
            actor_name=names.get(event.actor_person_id) if event.actor_person_id else None,
            actor_person_id=event.actor_person_id,
            actor_photo_url=(photos or {}).get(event.actor_person_id)
            if event.actor_person_id
            else None,
            stage=stage,
            stage_label=text("step_label")
            or (text("to_label") if moved else None)
            or (STAGE_LABELS.get(stage) if stage else None),
            reason=reason,
            reason_label=REASON_LABELS.get(reason) if reason else None,
            # A call is connected when the one rule finds it (call_answered: talk seconds,
            # the phone's log, a recording), as Home counts it; otherwise what was saved.
            # One made by mistake is neither.
            connected=None
            if mistake
            else True
            if event.kind == "call" and call_answered(call if call is not None else data)
            else (call if call is not None else data).get("connected")
            if isinstance((call if call is not None else data).get("connected"), bool)
            else None,
            note=data.get("remark") or data.get("note") or None,
            next_action_at=datetime.fromisoformat(follow) if isinstance(follow, str) else None,
            owner_name=names.get(to) if to else None,
            previous_owner_name=names.get(previous) if previous else None,
            allocation_reason=data.get("reason_text"),
            source_label=data.get("source_label"),
            submission_id=self._uuid((recording.data if recording else data).get("submission_id")),
            changed=tuple(str(name) for name in data["changed"])
            if isinstance(data.get("changed"), list)
            else None,
            shelf=text("shelf") if event.kind == "edited" else None,
            simulated=data.get("simulated") if isinstance(data.get("simulated"), bool) else None,
            estimated=True
            if event.kind == "call"
            and data.get("estimated") is True
            and (call or {}).get("confirmation") != "call_log"
            else None,
            recording=True if recording is not None or data.get("recording") is True else None,
            duration_seconds=(
                call_seconds(call)
                if call.get("confirmation") == "call_log"
                else call_seconds(call) or None
            )
            if call is not None
            else int(data["duration_seconds"])
            if isinstance(data.get("duration_seconds"), (int, float))
            else None,
            outcome=None
            if call is None
            else "connected"
            if call_answered(call)
            else "not_connected"
            if outcome_known(call)
            else "unknown",
            seconds_from=seconds_from(call) if call is not None else None,
            app_call_id=self._uuid(data.get("app_call_id")),
            confirmation=(call or data).get("confirmation"),
            ring_seconds=(call or data).get("ring_seconds"),
            raw_type=(call or data).get("raw_type"),
            channel=CHANNEL_LABELS.get(data["channel"])
            if isinstance(data.get("channel"), str)
            else None,
            template_label=TEMPLATE_LABELS.get(data["template"])
            if isinstance(data.get("template"), str)
            else None,
            via=data.get("via")
            if data.get("via") in {"phone", "dialler_recording"}
            else "call"
            if event.kind == "edited" and data.get("via") == CALL_FILL
            else None,
            fill_object_id=self._uuid(data.get("object_id"))
            if event.kind == "edited" and data.get("via") == CALL_FILL
            else None,
            event_id=event.id if event.kind == "call" else None,
            can_hide=(phone_call or mistake) and event.actor_person_id == self.viewer.person_id,
            private=str(event.id) in hidden,
            mistake=mistake,
            direction=data["direction"]
            if data.get("direction") in PHONE_DIRECTIONS
            else "outgoing"
            if event.kind == "call" and call is not None and call.get("confirmation")
            else None,
            action=text("action") if moved or meeting else None,
            from_label=text("from_label") if moved else None,
            move_source=text("source") if moved else None,
            signal=text(interests.SIGNAL) if event.kind == "edited" else None,
            outcome_reason=text("outcome_reason") if moved else None,
            outcome_reason_label=text("outcome_reason_label") if moved else None,
            amount=int(data["amount"])
            if moved
            and isinstance(data.get("amount"), int)
            and not isinstance(data["amount"], bool)
            else None,
            price=price_talk.read(data) if event.kind in ("result", "edited") else None,
            money=money_line(data) if event.kind == "edited" else None,
            sale=sale_line(data) if event.kind in ("edited", "stage") else None,
            special=say_prices.history_line(data) if event.kind == "edited" else None,
            worth=worths.read(data) if event.kind == "edited" else None,
            refund=refunds.read(data) if event.kind in ("edited", "stage") else None,
            stop=stop_line(event.kind, data, by_person=event.actor_person_id is not None),
            meeting_action=text("action") if meeting else None,
            task_id=self._uuid(data.get("task_id")) if event.kind == "task" else None,
            task_action=text("action") if event.kind == "task" else None,
            task_kind=text("kind") if event.kind == "task" else None,
            due_at=when("due_at") if event.kind == "task" else None,
            starts_at=when("starts_at") if meeting else None,
            from_starts_at=when("from_starts_at") if meeting else None,
            mode_label=meeting_rows.MODE_LABELS.get(text("mode") or "") if meeting else None,
            app_label=str(by_app["label"])[:80] if by_app and by_app.get("label") else None,
            change_id=change_id,
            can_undo=can_undo,
            answer_undone=event.kind == "result" and str(event.id) in answers_undone,
            source_answers=self._source_fields(data.get("payload", {}))
            if event.kind == "repeat"
            else (),
            attribution=attribution(data.get("payload", {})) if event.kind == "repeat" else {},
            to_inbound=event.kind == "repeat" and data.get("to_inbound") is True,
            touch=touch,
        )

    # ----- capture ---------------------------------------------------------------

    async def ingest(
        self,
        record: Mapping[str, Any],
        *,
        source: str,
        source_label: str | None = None,
        source_ref: str | None = None,
        mapping: Mapping[str, str] | None = None,
        assign: Literal["rules", "me", "person", "none"] = "rules",
        person_id: UUID | None = None,
        actor: UUID | None = None,
        test_data: bool = False,
        reps: list[_Rep] | None = None,
        command_id: UUID | None = None,
        pipeline: str | None = None,
        received_at: datetime | None = None,
        kind: str | None = None,
        batch: tuple[UUID, str] | None = None,
        as_is: bool = False,
        side: str | None = None,
        once: str | None = None,
    ) -> tuple[Lead | None, Literal["created", "repeat", "known", "skipped"]]:
        """Store one record as a lead. The same record again (same source id) is "known"
        and changes nothing; another record with the same phone, or with no phone and the
        same email, is a "repeat". A new lead
        goes to the pipeline picked, else the one that takes its source (pipelines.route).
        ``received_at``: when the person sent it, when the source says (a Meta form's
        created_time); a time ahead of now is taken as now. ``batch``: the file import
        (its id and file name) a new lead came in, for Undo import (imports.py). ``as_is``:
        a lead already here comes back untouched, not counted as asking again (a file
        import's Skip, Fill blanks and Replace; intake.commit decides). ``side``: a new
        lead's side from the start (0146), so its owner and the lead rules see it as it is:
        an old lead kept as history is never routed and never a "your lead now" line.
        ``once``: what names this one record for good (a Meta lead id, a sheet's row, a form's
        submission): a record that joined a lead already here is "known" too when its source
        sends it again, and the lead stays as it was set since."""
        _, config = await self.settings()
        test_data = test_data or await self.test_company()
        found = extract(record, mapping, default_country=config["default_country"])
        if not (found.name or found.phone or found.email):
            return None, "skipped"
        payload = bounded_payload(record)
        if source_ref:
            known = await self.db.scalar(
                select(Lead).where(
                    Lead.tenant_id == self.tenant_id,
                    Lead.source == source,
                    Lead.source_ref == source_ref,
                )
            )
            if known is not None:
                return await self._live(known), "known"
        existing = None
        if found.phone:
            existing = await self.db.scalar(
                select(Lead)
                .where(Lead.tenant_id == self.tenant_id, Lead.phone == found.phone)
                .with_for_update()
            )
        elif found.email and not test_data:
            # No usable phone: the same email is the same person (universal intake). Test
            # data never merges: testing tools send the same dummy address every time.
            existing = await self.db.scalar(
                select(Lead)
                .where(Lead.tenant_id == self.tenant_id, Lead.email == found.email)
                .order_by(Lead.created_at)
                .limit(1)
                .with_for_update()
            )
        if existing is not None:
            # A lead merged into another: the record joins the lead it went into.
            first = existing.id
            existing = await self._live(existing, lock=True)
            if as_is:
                return existing, "repeat"
            if once and command_id is None:
                if await self._joined(source, once, {first, existing.id}):
                    return existing, "known"
                command_id = joined_id(source, once, existing.id)
            await self._repeat(
                existing, found, payload, source, source_label, actor, reps, command_id
            )
            return existing, "repeat"

        route = (
            (await self._pipeline(pipeline)).key
            if pipeline is not None
            else pipelines.route(await self._pipeline_list(), source, kind=kind)
        )
        lead = Lead(
            id=uuid4(),
            tenant_id=self.tenant_id,
            revision=1,
            pipeline_key=route,
            source=source,
            source_ref=source_ref,
            source_label=source_label,
            payload=payload,
            name=display_name(found),
            phone=found.phone,
            email=found.email,
            company=found.company,
            city=found.city,
            language=found.language,
            interest=found.interest,
            stage="new",
            attempts=0,
            calls=0,
            repeats=0,
            test_data=test_data,
            created_by_person_id=actor,
            created_at=self.now,
            updated_at=self.now,
            received_at=min(received_at, self.now) if received_at is not None else None,
            **({"pipeline": side} if side else {}),
        )
        try:
            async with self.db.begin_nested():
                self.db.add(lead)
                await self.db.flush()
        except IntegrityError:
            # Another delivery of the same lead won the race: count it as a repeat.
            clash = await self.db.scalar(
                select(Lead)
                .where(
                    Lead.tenant_id == self.tenant_id,
                    or_(
                        and_(Lead.source == source, Lead.source_ref == source_ref)
                        if source_ref
                        else Lead.id.is_(None),
                        Lead.phone == found.phone if found.phone else Lead.id.is_(None),
                    ),
                )
                .with_for_update()
            )
            if clash is None:
                raise
            if once and command_id is None:
                same = source_ref is not None and (clash.source, clash.source_ref) == (
                    source,
                    source_ref,
                )
                if same or await self._joined(source, once, {clash.id}):
                    return await self._live(clash), "known"
                command_id = joined_id(source, once, clash.id)
            await self._repeat(clash, found, payload, source, source_label, actor, reps, command_id)
            return clash, "repeat"
        self._event(
            lead,
            "captured",
            {
                "source": source,
                "source_label": source_label or SOURCE_LABELS.get(source, source),
                "used": found.used,
                **({"import": str(batch[0]), "import_file": batch[1]} if batch else {}),
                # Brought in as history: ad platforms learn nothing from it (journey/engine).
                **({"history": True} if side == HISTORY else {}),
            },
            actor=actor,
            command_id=command_id,
        )
        if side == HISTORY and assign not in ("person", "none"):
            assign = "none"  # an old lead is never routed or handed to its importer
        if assign == "me" and actor is not None:
            await self._set_owner(lead, actor, f"Added by {await self._name(actor)}", "self")
        elif assign == "person" and person_id is not None:
            await self._require_seller(person_id)
            await self.require_opens(person_id, (lead,))
            await self._set_owner(
                lead, person_id, f"Chosen by {await self._name(actor)}", "manual", actor=actor
            )
        elif assign == "none":
            pass  # the owner gives it out later (bulk upload, section 5)
        else:
            await self._allocate(lead, reps=reps)
        # A lead that came in by itself, just now, rings the bell (bell.NEW; owner, 17 Nov
        # 2026): never one typed in, imported, kept as history or Cold, nor one a source
        # sends late (a Meta backfill).
        arrived = lead.received_at or lead.created_at
        if (
            actor is None
            and batch is None
            and side != HISTORY
            and lead_side(lead.pipeline) != "cold"
            and arrived > self.now - NEW_LEAD_FRESH
            and not self.quiet
        ):
            await self._tell_new_lead(lead, config)
        return lead, "created"

    async def _tell_new_lead(self, lead: Lead, config: Mapping[str, Any]) -> None:
        name = " ".join(word[:1].upper() + word[1:] for word in lead.name.split()) or "Someone"
        source = lead.source_label or SOURCE_LABELS.get(lead.source or "", "") or "New"
        owner = await self._name(lead.owner_person_id) if lead.owner_person_id else ""
        await bell.announce(
            self.db,
            lead,
            self.now,
            config=config,
            title=f"New lead: {name}",
            waiting=f"{source} · No one has it yet. Call now or give it to a seller.",
            owned=f"{source} · Given to {owner}." if owner else source,
        )

    async def move_pipeline(
        self, lead_id: UUID, *, pipeline: str, expected_revision: int, command_id: UUID
    ) -> LeadDetail:
        """A manager moves a lead to another pipeline. It keeps its desk stage (To call,
        follow-ups and its owner stay as they were) and lands in the new pipeline's stage
        for it."""
        self._require_manager()
        seen = await self._command_seen(command_id)
        if seen is not None:
            if seen.lead_id != lead_id:
                raise DeskError(409, "That request was already used for another lead.")
            return await self.detail(lead_id)
        lead = await self._lead(lead_id, lock=True)
        if lead.revision != expected_revision:
            raise DeskError(409, "This lead changed. Check it and try again.")
        target = await self._pipeline(pipeline)
        if journeys.pipeline_of(lead) == target.key:
            raise DeskError(409, f"This lead is already in {target.name}.")
        if (worth := await self._leaves_revenue(lead, target)) is not None:
            raise DeskError(409, worth)
        await self._to_pipeline(lead, target, command_id=command_id)
        await self.db.flush()
        return await self.detail(lead_id)

    async def _leaves_revenue(self, lead: Lead, target: pipelines.Pipeline) -> str | None:
        """What to say when this move would take a won deal out of Sales: that is asked with
        its amount, on the Leads screen, never done on the side. None: nothing leaves."""
        others = await self._list_names()
        if lead.stage != "won" or target.key not in others or journeys.pipeline_of(lead) in others:
            return None
        amount = await self.db.scalar(
            select(LeadDealAmount.amount)
            .where(
                LeadDealAmount.tenant_id == self.tenant_id,
                LeadDealAmount.lead_id == lead.id,
                refunds.kept(),
            )
            .order_by(LeadDealAmount.created_at.desc(), LeadDealAmount.id)
            .limit(1)
        )
        worth = f"This deal is worth {rupees(amount)}." if amount else "This lead is won."
        return f"{worth} Move it from the new Leads screen."

    async def _to_pipeline(
        self, lead: Lead, target: pipelines.Pipeline, *, command_id: UUID
    ) -> None:
        """Move a lead into another pipeline: its desk stage stays, its step becomes the new
        pipeline's stage for it, and its history says so."""
        previous = journeys.pipeline_of(lead)
        before = (await self._labels(previous)).resolve(lead.stage, lead.step)
        was = lead.stage
        if target.key in await self._list_names():
            # A list that is not sales has no Interested, Won or Junk: they stand where it
            # talks to people, or in its closed stage.
            lead.stage = {"interested": "follow_up", "won": "follow_up", "junk": "lost"}.get(
                was, was
            )
        after = (await self._labels(target.key)).resolve(lead.stage, None)
        landed = after.label if after else STAGE_LABELS[lead.stage]
        lead.pipeline_key = target.key
        lead.step = None
        lead.revision += 1
        lead.updated_at = self.now
        self._event(
            lead,
            "stage",
            {
                "stage": lead.stage,
                "from_stage": was,
                "step": after.key if after else None,
                "from_step": before.key if before else None,
                "step_label": f"{target.name} · {landed}",
                "pipeline": target.key,
                "from_pipeline": previous,
            },
            actor=self.viewer.person_id,
            command_id=command_id,
        )

    # ----- stage moves (Lead OS, 24 Oct 2026) ------------------------------------------

    def _move(
        self,
        lead: Lead,
        journey: journeys.Journey,
        move: transitions.Move,
        *,
        source: str,
        via: str | None = None,
        command_id: UUID | None = None,
        outcome_reason: str | None = None,
        reason_note: str | None = None,
        note: str | None = None,
        next_action_at: datetime | None = None,
        next_action_note: str | None = None,
        contact: str | None = None,
        meeting_id: UUID | None = None,
        suggestion: str | None = None,
        rule_id: str | None = None,
        nc_reason: str | None = None,
        carrier: tuple[str, dict[str, Any]] | None = None,
        desk_step: bool = False,
        actor: UUID | None | Literal["viewer"] = "viewer",
        amount: int | None = None,
        by_app: Mapping[str, Any] | None = None,
    ) -> LeadEvent:
        """The one place a lead's stage changes (Lead OS). Every move goes through
        ``transitions.check`` (or ``transitions.forced`` for the desk's own) first.

        It changes the same record, never a copy: the stage, when the lead entered it,
        the Lost or Junk reason while it is there, and no next action once it closes. It
        writes exactly one history line: a ``stage`` event, or the event that carried
        the move (``carrier``: a call's ``result``, a capture's ``repeat``), with the
        move's fields beside that event's own keys. A move to Won with its ``amount``
        also writes what the deal was worth (migration 0150). A move an app sent
        (``by_app``) also keeps what it replaced, for its undo (``undo_app_move``)."""
        target = move.stage
        before = journey.resolve(lead.stage, lead.step)
        previous_kind, previous_step = lead.stage, lead.step
        replaced = {
            "stage": lead.stage,
            "step": lead.step,
            "stage_at": lead.stage_at.isoformat() if lead.stage_at else None,
            "next_action_at": lead.next_action_at.isoformat() if lead.next_action_at else None,
            "next_action_note": lead.next_action_note,
            "outcome_reason": lead.outcome_reason,
        }
        lead.stage = target.kind
        lead.step = None if desk_step or target is journeys.JUNK else target.key
        lead.stage_at = self.now
        lead.outcome_reason = outcome_reason if target.kind in ("lost", "junk") else None
        if target.kind in CLOSED_STAGES:
            lead.next_action_at = None
            lead.next_action_note = None
        elif next_action_at is not None:
            lead.next_action_at = next_action_at
            lead.next_action_note = next_action_note
        lead.revision += 1
        lead.updated_at = self.now
        moved: dict[str, Any] = {
            "v": 2,
            "action": move.action,
            "from_kind": previous_kind,
            "from_key": before.key if before else previous_step,
            "from_label": before.label if before else STAGE_LABELS.get(previous_kind),
            "to_kind": target.kind,
            "to_key": target.key,
            "to_label": target.label,
            "outcome_reason": lead.outcome_reason,
            "outcome_reason_label": transitions.reason_label(move, lead.outcome_reason),
            # An open stage's own reason (Open Leads: Discussion Incomplete or Call Later).
            "stage_reason": None if target.kind in ("lost", "junk") else outcome_reason,
            "stage_reason_label": None
            if target.kind in ("lost", "junk")
            else transitions.reason_label(move, outcome_reason),
            "reason_note": (reason_note or "").strip() or None,
            "source": source,
            "via": via,
            "contact": contact,
            "meeting_id": str(meeting_id) if meeting_id else None,
            "next_action_at": lead.next_action_at.isoformat() if lead.next_action_at else None,
            "suggestion": suggestion,
            "rule_id": rule_id,
            "pipeline": journeys.pipeline_of(lead),
        }
        won_amount = amount if target.kind == "won" and amount is not None else None
        if won_amount is not None:
            moved["amount"] = won_amount
            moved["currency"] = DEAL_CURRENCY
        if by_app:
            moved["by_app"] = dict(by_app)
            moved[APP_BEFORE] = replaced
        if carrier is not None:
            kind, data = carrier[0], {**carrier[1], **moved}
        else:
            kind = "stage"
            data = {
                "stage": target.kind,
                "from_stage": previous_kind,
                "step": target.key,
                "from_step": before.key if before else previous_step,
                "step_label": target.label,
                "remark": note,
                **({"reason": nc_reason} if nc_reason else {}),
                **moved,
            }
        by = self.viewer.person_id if isinstance(actor, str) else actor
        event = self._event(lead, kind, data, actor=by, command_id=command_id)
        if won_amount is not None:
            self._deal_amount(lead, won_amount, at=lead.stage_at or self.now, event=event, by=by)
        return event

    def _deal_amount(
        self,
        lead: Lead,
        amount: int,
        *,
        at: datetime,
        event: LeadEvent | None,
        by: UUID | None,
        command_id: UUID | None = None,
    ) -> LeadDealAmount:
        """What a Won lead was worth, credited to its owner (or whoever won it)."""
        row = LeadDealAmount(
            id=uuid4(),
            tenant_id=self.tenant_id,
            lead_id=lead.id,
            event_id=event.id if event is not None else None,
            amount=amount,
            currency=DEAL_CURRENCY,
            won_at=at,
            credited_person_id=lead.owner_person_id or by,
            side=lead_side(lead.pipeline),
            actor_person_id=by,
            command_id=command_id,
            created_at=self.now,
        )
        self.db.add(row)
        return row

    async def place_leads(
        self,
        before: journeys.Journey,
        after: journeys.Journey,
        places: Mapping[str, str],
    ) -> int:
        """Put the leads of the columns a manager picked into the new list's stages (the
        template's map), each with one history line. These moves only rename where a lead
        stood: ad platforms and the pipeline's numbers skip them. How many moved."""
        if not places:
            return 0
        rows = (
            await self.db.scalars(
                select(Lead)
                .where(Lead.tenant_id == self.tenant_id, journeys.lead_in(after.pipeline))
                .order_by(Lead.id)
                .with_for_update()
            )
        ).all()
        moved = 0
        for lead in rows:
            column = before.column(lead.stage, lead.step)
            if column.key not in places:
                continue
            target = after.stage_for(places[column.key])
            current = after.resolve(lead.stage, lead.step)
            if target is None or (
                lead.stage == target.kind and current is not None and current.key == target.key
            ):
                continue
            move = transitions.forced(after, current, target)
            self._move(
                lead,
                after,
                move,
                source=transitions.STAGES_CHANGED,
                # A Junk lead going to Lost (a list with no Junk): never a real lead.
                outcome_reason=NOT_A_LEAD
                if lead.stage == "junk" and target.kind == "lost"
                else lead.outcome_reason,
            )
            moved += 1
        await self.db.flush()
        return moved

    def _check(
        self,
        journey: journeys.Journey,
        lead: Lead,
        step: str,
        given: transitions.Given,
        *,
        source: str = "seller",
    ) -> transitions.Move:
        try:
            return transitions.check(
                journey,
                journey.resolve(lead.stage, lead.step),
                step,
                given,
                can_manage=self.viewer.can_manage,
                source=source,
            )
        except transitions.MoveRefused as refused:
            raise DeskError(refused.status, str(refused)) from None

    def to_stage(
        self,
        lead: Lead,
        journey: journeys.Journey,
        stage: journeys.Stage,
        *,
        note: str | None,
        command_id: UUID,
        source: str = "seller",
        via: str | None = None,
        outcome_reason: str | None = None,
        next_action_at: datetime | None = None,
        actor: UUID | None | Literal["viewer"] = "viewer",
    ) -> LeadEvent:
        """Move a lead to one of its pipeline's stages without a call ("Site visit done"),
        through the stage list's moves. Imports skip the moves; a Lost or Junk lead
        imported without a reason is "Imported". ``actor`` None: nobody's move (an old
        lead brought in as history is no one's win or progress today)."""
        if source == "import" and outcome_reason is None and stage.kind in ("lost", "junk"):
            outcome_reason = IMPORTED_LOST
        move = self._check(
            journey,
            lead,
            stage.key,
            transitions.Given(reason=outcome_reason, next_action=next_action_at is not None),
            source=source,
        )
        return self._move(
            lead,
            journey,
            move,
            source=source,
            via=via,
            command_id=command_id,
            outcome_reason=outcome_reason,
            note=note,
            next_action_at=next_action_at,
            actor=actor,
        )

    async def _meeting_for(
        self,
        lead: Lead,
        move: transitions.Move,
        meeting: MeetingInput | None,
        *,
        note: str | None,
    ) -> tuple[UUID | None, datetime | None]:
        """The meeting side of a move: book or move the lead's meeting when the seller gave
        one; leaving the meeting stage closes the open one (held when the lead goes to the
        meeting-held stage, else called off). Returns the meeting and its start."""
        open_row = await meeting_rows.open_meeting(self.db, self.tenant_id, lead.id, lock=True)
        if meeting is not None:
            try:
                fields = meeting_rows.checked(meeting, self.now)
            except meeting_rows.MeetingError as error:
                raise DeskError(422, str(error)) from None
            if open_row is not None:
                meeting_rows.move(self, lead, open_row, fields, command_id=None)
                return open_row.id, open_row.starts_at
            row = meeting_rows.book(self, lead, fields, command_id=None)
            return row.id, row.starts_at
        if open_row is not None and move.stage.milestone != "appointment_booked":
            held = move.stage.milestone == "appointment_done"
            meeting_rows.close(self, lead, open_row, "done" if held else "cancelled", note=note)
            return open_row.id, None
        return None, None

    def _check_follow_up(self, at: datetime | None) -> None:
        """A follow-up time a person picked, if any: still ahead (its save may take five
        minutes to arrive) and within the next year."""
        if at is not None and not (
            self.now - timedelta(minutes=5) <= at <= self.now + FOLLOW_UP_WITHIN
        ):
            raise DeskError(422, FOLLOW_UP_WORDS)

    async def _apply_move(
        self,
        lead: Lead,
        journey: journeys.Journey,
        step: str,
        *,
        source: str,
        via: str | None,
        command_id: UUID | None,
        note: str | None = None,
        outcome_reason: str | None = None,
        reason_note: str | None = None,
        nc_reason: str | None = None,
        next_action_at: datetime | None = None,
        next_action_note: str | None = None,
        meeting: MeetingInput | None = None,
        contact: str | None = None,
        suggestion: str | None = None,
        amount: int | None = None,
        by_app: Mapping[str, Any] | None = None,
    ) -> LeadEvent:
        """A move a person asked for: checked, with its meeting and next action."""
        self._check_follow_up(next_action_at)
        target = journey.stage_for(step)
        if target is not None and target.kind == "not_connected" and nc_reason:
            # Couldn't reach without a call: the retry rule sets the next try.
            lead.last_result = nc_reason
            if next_action_at is None:
                gap = retry_after(nc_reason, max(1, lead.attempts))
                next_action_at = self.now + gap if gap else None
        given = transitions.Given(
            reason=outcome_reason,
            reason_note=reason_note,
            nc_reason=nc_reason,
            next_action=next_action_at is not None or meeting is not None,
            meeting=meeting is not None,
            amount=amount is not None,
        )
        move = self._check(journey, lead, step, given, source=source)
        meeting_id, starts = await self._meeting_for(lead, move, meeting, note=note)
        event = self._move(
            lead,
            journey,
            move,
            source=source,
            via=via,
            command_id=command_id,
            outcome_reason=outcome_reason,
            reason_note=reason_note,
            note=note,
            next_action_at=starts or next_action_at,
            next_action_note=lead.next_action_note if starts else next_action_note,
            contact=contact,
            meeting_id=meeting_id,
            suggestion=suggestion,
            nc_reason=nc_reason,
            amount=amount,
            by_app=by_app,
        )
        await self._sold(lead, event)
        return event

    async def _sold(self, lead: Lead, event: LeadEvent) -> None:
        """A lead that was won: what its money earned until now is written down, and those who
        want to know of a sale are told."""
        if lead.stage == "won":
            from ac_platform.lead_desk import paid_push
            from ac_platform.lead_desk.money import commission

            await commission.came_in(self, lead)
            await paid_push.won(self, lead, event)

    async def _writable(self, lead_id: UUID, command_id: UUID, revision: int) -> Lead | None:
        """The lead for a write, locked; None when this request was already done."""
        seen = await self._command_seen(command_id)
        if seen is not None:
            if seen.lead_id != lead_id:
                raise DeskError(409, "That request was already used for another lead.")
            return None
        lead = await self._lead(lead_id, lock=True)
        if not (self.viewer.can_manage or lead.owner_person_id == self.viewer.person_id):
            raise DeskError(403, "Only the lead's owner or a manager can move it.")
        if lead.revision != revision:
            # Sent twice at once: the other one saved it while this one waited for the lead.
            seen = await self._command_seen(command_id)
            if seen is not None and seen.lead_id == lead_id:
                return None
            raise DeskError(409, "This lead changed. Check it and try again.")
        return lead

    async def move(
        self, lead_id: UUID, command: StageMove, *, by_app: Mapping[str, Any] | None = None
    ) -> Lead:
        """The board, the stage sheet, the table and the API move a lead here.

        ``by_app``: the AI app or API key that sent it (ai-writes.md); its history line
        keeps what the lead was before, so ``undo_app_move`` can put it back."""
        lead = await self._writable(lead_id, command.command_id, command.expected_revision)
        if lead is None:
            return await self._lead(lead_id)
        journey = await self._labels(journeys.pipeline_of(lead))
        await self._apply_move(
            lead,
            journey,
            command.step,
            source=command.source,
            via=command.via,
            command_id=command.command_id,
            note=command.note,
            outcome_reason=command.outcome_reason,
            reason_note=command.reason_note,
            nc_reason=command.nc_reason,
            next_action_at=command.next_action_at,
            next_action_note=command.next_action_note,
            meeting=command.meeting,
            contact=command.contact,
            suggestion=command.suggestion_ref,
            amount=command.amount,
            by_app=by_app,
        )
        await self.db.flush()
        return lead

    async def _closed_from(self, lead: Lead, journey: journeys.Journey) -> str | None:
        """The stage a closed lead was closed from, when it may still go back there."""
        events = (
            await self.db.scalars(
                select(LeadEvent)
                .where(
                    LeadEvent.tenant_id == self.tenant_id,
                    LeadEvent.lead_id == lead.id,
                    LeadEvent.kind.in_(("stage", "result")),
                )
                .order_by(LeadEvent.created_at.desc())
                .limit(50)
            )
        ).all()
        current = journey.resolve(lead.stage, lead.step)
        # Every way back, whoever asks: the move's own check says who may make it.
        options = [
            move.stage
            for move in transitions.moves(journey, current, can_manage=True)
            if move.group == "active"
        ]
        allowed = [stage.key for stage in options]
        for event in events:
            data = event.data
            if data.get("stage") != lead.stage or data.get("from_stage") == lead.stage:
                continue
            came = data.get("from_key") or data.get("from_step")
            if not isinstance(came, str):
                found = journey.resolve(str(data.get("from_stage") or ""), None)
                came = found.key if found else None
            if came in allowed:
                return came
            break
        # Gone back to work: a lead who re-engages is interested again.
        keen = next((stage.key for stage in options if stage.milestone == "qualified"), None)
        return keen or (allowed[0] if allowed else None)

    async def reopen(self, lead_id: UUID, command: Reopen) -> Lead:
        """Back to work from Won, Lost or Junk, on the same lead: its history stays."""
        lead = await self._writable(lead_id, command.command_id, command.expected_revision)
        if lead is None:
            return await self._lead(lead_id)
        if lead.stage not in CLOSED_STAGES:
            raise DeskError(409, "This lead is open already.")
        journey = await self._labels(journeys.pipeline_of(lead))
        step = command.step or await self._closed_from(lead, journey)
        target = journey.stage_for(step) if step else None
        if target is None:
            raise DeskError(422, "Pick the stage to reopen it in.")
        if target.kind != "new" and command.next_action_at is None:
            raise DeskError(422, "Pick when to follow up.")
        await self._apply_move(
            lead,
            journey,
            target.key,
            source="seller",
            via="sheet",
            command_id=command.command_id,
            note=command.note,
            nc_reason=REOPEN_NC_REASON if target.kind == "not_connected" else None,
            next_action_at=command.next_action_at,
        )
        await self.db.flush()
        return lead

    # ----- meetings ----------------------------------------------------------------------

    async def schedule_meeting(self, lead_id: UUID, command: MeetingCommand) -> Lead:
        """Book a meeting, or move the one booked: the lead goes to its pipeline's
        meeting-booked stage when it isn't there yet and may go there."""
        lead = await self._writable(lead_id, command.command_id, command.expected_revision)
        if lead is None:
            return await self._lead(lead_id)
        if lead.stage in CLOSED_STAGES:
            raise DeskError(409, "This lead is closed. Reopen it first.")
        journey = await self._labels(journeys.pipeline_of(lead))
        booked = meeting_rows.booked_stage(journey)
        current = journey.resolve(lead.stage, lead.step)
        if booked is not None and (current is None or current.key != booked.key):
            await self._apply_move(
                lead,
                journey,
                booked.key,
                source="seller",
                via="meeting",
                command_id=command.command_id,
                meeting=command.meeting,
            )
        else:
            try:
                fields = meeting_rows.checked(command.meeting, self.now)
            except meeting_rows.MeetingError as error:
                raise DeskError(422, str(error)) from None
            row = await meeting_rows.open_meeting(self.db, self.tenant_id, lead.id, lock=True)
            if row is None:
                meeting_rows.book(self, lead, fields, command_id=command.command_id)
            else:
                meeting_rows.move(self, lead, row, fields, command_id=command.command_id)
            lead.revision += 1
            lead.updated_at = self.now
        await self.db.flush()
        return lead

    async def _meeting_lead(
        self, meeting_id: UUID, command_id: UUID, revision: int
    ) -> tuple[Lead, LeadMeeting] | Lead:
        row = await self.db.scalar(
            select(LeadMeeting)
            .where(LeadMeeting.tenant_id == self.tenant_id, LeadMeeting.id == meeting_id)
            .with_for_update()
        )
        if row is None:
            raise DeskError(404, "This meeting isn't on your desk.")
        lead = await self._writable(row.lead_id, command_id, revision)
        if lead is None:
            return await self._lead(row.lead_id)
        if row.status != "scheduled":
            raise DeskError(409, "This meeting is over already.")
        return lead, row

    async def meeting_done(self, meeting_id: UUID, command: MeetingDone) -> Lead:
        """It happened: the lead goes to the meeting-held stage (spec: Demo / Zoom Meeting
        Completed), with the next follow-up while the deal is under consideration."""
        found = await self._meeting_lead(meeting_id, command.command_id, command.expected_revision)
        if isinstance(found, Lead):
            return found
        lead, row = found
        journey = await self._labels(journeys.pipeline_of(lead))
        if command.next_action_at is None:
            raise DeskError(422, "Pick when to follow up after the visit.")
        if command.next_action_at > self.now + FOLLOW_UP_WITHIN:
            raise DeskError(422, FOLLOW_UP_WORDS)
        held = meeting_rows.held_stage(journey)
        if command.outcome == "other" and not command.note:
            raise DeskError(422, "Add feedback for Other.")
        if command.step is not None:
            held = next((s for s in journey.live if s.key == command.step), None)
            if held is None or held.kind in CLOSED_STAGES:
                raise DeskError(422, "Pick an open stage for the next follow-up.")
        current = journey.resolve(lead.stage, lead.step)
        move = (
            self._check(
                journey,
                lead,
                held.key,
                transitions.Given(next_action=command.next_action_at is not None),
            )
            if held is not None
            and (command.step is not None or current is None or current.key != held.key)
            else None
        )
        meeting_rows.close(
            self,
            lead,
            row,
            "done",
            note=command.note,
            command_id=command.command_id,
            outcome=command.outcome,
        )
        if move is not None:
            self._move(
                lead,
                journey,
                move,
                source="seller",
                via="meeting",
                note=command.note,
                next_action_at=command.next_action_at,
                meeting_id=row.id,
            )
        else:
            lead.next_action_at = command.next_action_at
            lead.revision += 1
            lead.updated_at = self.now
        await self.db.flush()
        return lead

    async def meeting_not_held(self, meeting_id: UUID, command: MeetingClosed) -> Lead:
        """Missed or cancelled without a new time: the seller says where the lead stands."""
        found = await self._meeting_lead(meeting_id, command.command_id, command.expected_revision)
        if isinstance(found, Lead):
            return found
        lead, row = found
        journey = await self._labels(journeys.pipeline_of(lead))
        if command.status == "cancelled" and command.cancel_reason is None:
            raise DeskError(422, "Pick why the visit was cancelled.")
        if command.cancel_reason == "other" and not command.note:
            raise DeskError(422, "Add a short cancellation reason for Other.")
        meeting_rows.close(
            self,
            lead,
            row,
            command.status,
            note=command.note,
            command_id=command.command_id,
            cancel_reason=command.cancel_reason,
        )
        await self._apply_move(
            lead,
            journey,
            command.step,
            source="seller",
            via="meeting",
            command_id=None,
            note=command.note,
            nc_reason=command.nc_reason,
            next_action_at=command.next_action_at,
        )
        await self.db.flush()
        return lead

    # ----- the pipeline's numbers (Lead OS, spec section 9) --------------------------------

    async def _sandbox_organisation(self) -> bool:
        """An organisation marked as a sandbox holds only test data, so its own reports
        count it (owner, 31 Oct 2026: every owner view fills in a sandbox organisation).
        Every other organisation's reports leave test leads out, as before."""
        found = await self.db.scalar(
            select(ConversationSandboxOrganisation.tenant_id).where(
                ConversationSandboxOrganisation.tenant_id == self.tenant_id
            )
        )
        return found is not None or await self.test_company()

    async def test_company(self) -> bool:
        """The company was made as a test: every lead that comes into it is a test lead."""
        if self._test_company is None:
            from ac_platform.lead_desk.company_marks import is_test_company

            self._test_company = await is_test_company(self.db, self.tenant_id)
        return self._test_company

    async def no_tests(self, *, money: bool = False) -> tuple[Any, ...]:
        """SQL for leads that are no test: for a list that is named, and what is counted of
        it. A sandbox organisation's leads are all test data, so there they count. ``money``:
        nor one that Meta's testing tool named and an older import left unmarked."""
        if self._counted is None:
            sandbox = self.sandbox or await self._sandbox_organisation()
            self._counted = () if sandbox else (Lead.test_data.is_(False),)
        if money and self._counted:
            return (*self._counted, Lead.name.not_like(META_TEST_LEAD))
        return self._counted

    async def real_leads(self) -> tuple[Any, ...]:
        """SQL for the leads money is counted from: sales leads (purposes.py), and no test
        lead, nor one that Meta's testing tool named and an older import left unmarked."""
        return (*await self.no_tests(money=True), purposes.sales(self.tenant_id))

    async def _counted_leads(self) -> tuple[Any, ...]:
        """SQL for the leads every number counts: sales leads alone (26 Dec 2026: a printer
        is no lead; purposes.py), and test leads stay out of totals, rates, seller bars and
        charts (owner, 17 Nov 2026: "test leads pollute karuu naye data ... data clean
        disaayalaa paahije"), except in a sandbox organisation, whose leads are all test
        data. Lists still show test leads; only counting leaves them out."""
        return (*await self.no_tests(), purposes.sales(self.tenant_id))

    async def pipeline_report(
        self,
        *,
        days: int = 30,
        pipeline: str | None = None,
        owner: UUID | None = None,
        source: str | None = None,
    ) -> PipelineReport:
        """Each lead counted once; conversions from history; Junk left out of them. A
        seller sees their own leads' numbers. All time (days 0) also counts old leads
        brought in as history, by campaign (owner Analytics, 2 Nov 2026)."""
        if days not in reports.PERIODS:
            raise DeskError(422, "Pick 7, 30 or 90 days, or all time.")
        mine = not self.viewer.can_manage
        if mine:
            owner = self.viewer.person_id
        key = (await self._pipeline(pipeline or journeys.MAIN_PIPELINE)).key
        if key in await self._list_names():
            raise DeskError(422, "This list has no sales report.")
        journey = await self._labels(key)
        found = await reports.pipeline_report(
            self.db,
            self.tenant_id,
            journey,
            now=self.now,
            days=days,
            owner=owner,
            source=source,
            reasons=reports.reason_words(journey),
            test_data=await self._sandbox_organisation(),
        )
        names = await self._names(person for person in found.sellers if person)
        # Each seller's own calls in the period, counted as Home and Performance count them:
        # calls out, the ones answered, and their talk time.
        since = reports.EPOCH if days == reports.ALL_TIME else self.now - timedelta(days=days)
        calls: dict[UUID | None, list[int]] = {}
        async for call in self._every_call(
            since,
            self.now + timedelta(seconds=1),
            person=self.viewer.person_id if mine else None,
            team=not mine,
        ):
            if not call_out(call.data):
                continue
            tally = calls.setdefault(call.actor, [0, 0, 0])
            tally[0] += 1
            if call_answered(call.data):
                tally[1] += 1
                tally[2] += call_seconds(call.data)
        revision, config = await self.settings()
        said = campaigns.statuses(config)

        def conversion(item: reports.Conversion) -> ConversionView:
            return ConversionView(
                key=item.key,
                label=reports.CONVERSION_WORDS[item.key],
                entered=item.entered,
                passed=item.passed,
                rate=item.rate,
            )

        def row(key: str, label: str, tally: reports.Group) -> GroupRow:
            genuine = tally.created - tally.junk
            return GroupRow(
                key=key,
                label=label,
                leads=tally.leads,
                active=tally.active,
                overdue=tally.overdue,
                no_next=tally.no_next,
                created=tally.created,
                connected=tally.connected,
                junk=tally.junk,
                won=tally.won,
                meetings=tally.meetings,
                connect_rate=round(tally.connected / genuine, 3) if genuine > 0 else None,
                junk_rate=round(tally.junk / tally.created, 3) if tally.created else None,
                first_response_minutes=median(tally.first_minutes),
                interested=tally.interested,
            )

        sellers = [
            row(
                str(person) if person else "none",
                names.get(person, "A teammate") if person else "No owner",
                tally,
            ).model_copy(
                update=dict(
                    zip(
                        ("calls", "connected_calls", "talk_seconds"),
                        calls.get(person, (0, 0, 0)),
                        strict=True,
                    )
                )
            )
            for person, tally in found.sellers.items()
        ]
        sources = [row(label, label, tally) for label, tally in found.sources.items()]
        campaign_rows = [
            CampaignRow(
                **row(key, campaign.label, campaign.numbers).model_dump(),
                source=campaign.source,
                status=campaigns.status_of(
                    said,
                    key,
                    history_only=campaign.numbers.history == campaign.numbers.leads,
                ),
                history=campaign.numbers.history == campaign.numbers.leads,
                last_lead_at=campaign.numbers.last_at,
            )
            for key, campaign in found.campaigns.items()
        ]
        return PipelineReport(
            pipeline=key,
            days=days,
            generated_at=self.now,
            total=found.total,
            enough=found.total >= 10,
            groups=found.groups,
            stages=tuple(
                StageCount(
                    step=stage.key,
                    label=stage.label,
                    kind=stage.kind,
                    group=transitions.group(stage.kind),
                    count=count,
                )
                for stage, count in found.by_stage
            ),
            first_connect=conversion(found.first_connect),
            first_connect_minutes=found.first_connect_minutes,
            conversions=tuple(conversion(item) for item in found.steps),
            show_rate=found.show_rate,
            lost_now=tuple(ReasonCount(label=a, count=b) for a, b in found.lost_now),
            lost_moves=tuple(ReasonCount(label=a, count=b) for a, b in found.lost_moves),
            junk_now=found.junk_now,
            junk_moves=found.junk_moves,
            overdue=found.overdue,
            no_next=found.no_next,
            sellers=tuple(sorted(sellers, key=lambda item: (-item.won, -item.active, item.label))),
            sources=tuple(sorted(sources, key=lambda item: -item.created)),
            mine=mine,
            history_leads=found.history_leads,
            campaigns=tuple(
                sorted(
                    campaign_rows,
                    key=lambda item: (
                        campaigns.STATUSES.index(item.status),
                        -item.created,
                        item.label,
                    ),
                )
            ),
            cities=tuple(ReasonCount(label=a, count=b) for a, b in found.cities),
            cities_unplaced=found.cities_unplaced,
            revision=revision,
        )

    async def set_campaign_status(self, command: CampaignStatusCommand) -> int:
        """An owner or admin marks a campaign Live, Paused or Ended (campaigns.py)."""
        return await campaigns.set_status(self, command)

    # ----- the pipeline board ------------------------------------------------------------

    def _board_where(
        self,
        pipeline: str,
        owner: UUID | None,
        source: str | None,
        search: str | None,
    ) -> list[Any]:
        # Archived and binned leads are on no board, card or count (shelf.py; PR 637 review).
        where: list[Any] = [self._visible(), journeys.lead_in(pipeline), on_desk()]
        if owner is not None:
            if not self.viewer.can_manage:
                raise DeskError(403, "Only owners and admins see another seller's leads.")
            where.append(Lead.owner_person_id == owner)
        if source is not None:
            # A kind ("csv"), or a list's own name from a file's Source column (ph1-18).
            where.append(
                Lead.source == source if source in SOURCE_LABELS else Lead.source_label == source
            )
        if search:
            needle = search_needle(search)
            digits = "".join(ch for ch in search if ch.isdigit())
            terms = [Lead.name.ilike(needle), Lead.company.ilike(needle), Lead.city.ilike(needle)]
            if len(digits) >= 4:
                terms.append(Lead.phone.like(f"%{digits}%"))
            where.append(or_(*terms))
        return where

    def _no_next(self) -> Any:
        return and_(Lead.stage.in_(OPEN_STAGES), Lead.stage != "new", Lead.next_action_at.is_(None))

    async def _column_cards(
        self,
        where: Sequence[Any],
        pairs: Sequence[tuple[str, str | None]],
        closed: bool,
        offset: int,
        limit: int,
    ) -> list[Lead]:
        """One column's cards: overdue first, then no next step, then by when they're due
        (Pipedrive's order); a closed column shows the newest first."""
        inside = or_(
            *(
                and_(
                    Lead.stage == kind,
                    Lead.step == step if step is not None else Lead.step.is_(None),
                )
                for kind, step in pairs
            )
        )
        if closed:
            order: tuple[Any, ...] = (
                func.coalesce(Lead.stage_at, Lead.updated_at).desc(),
                Lead.id,
            )
        else:
            bucket = case(
                (overdue_filter(self.now), 0),
                (self._no_next(), 1),
                else_=2,
            )
            order = (bucket, func.coalesce(Lead.next_action_at, Lead.created_at), Lead.id)
        return list(
            (
                await self.db.scalars(
                    select(Lead).where(*where, inside).order_by(*order).offset(offset).limit(limit)
                )
            ).all()
        )

    async def board(
        self,
        *,
        pipeline: str | None = None,
        owner: UUID | None = None,
        source: str | None = None,
        search: str | None = None,
        step: str | None = None,
        cursor: int = 0,
        limit: int = BOARD_CARDS,
        fresh: bool = False,
    ) -> Board:
        """Every live stage as a column, each lead in exactly one (spec section 4). With
        ``step``, that column alone, from ``cursor``."""
        key = (await self._pipeline(pipeline or journeys.MAIN_PIPELINE)).key
        journey = await self._labels(key)
        where = self._board_where(key, owner, source, search)
        older_count = None
        if fresh:
            older = await self.older_predicate()
            older_count = await self.older_count(*where, predicate=older)
            where.append(~older)
        rows = (
            await self.db.execute(
                select(
                    Lead.stage,
                    Lead.step,
                    func.count(),
                    func.count().filter(
                        and_(
                            Lead.owner_person_id.is_not(None),
                            overdue_filter(self.now),
                            Lead.stage.in_(OPEN_STAGES),
                        )
                    ),
                    func.count().filter(self._no_next()),
                )
                .where(*where)
                .group_by(Lead.stage, Lead.step)
            )
        ).all()
        per: dict[str, dict[str, Any]] = {}
        for kind, lead_step, count, overdue, no_next in rows:
            column = journey.column(str(kind), lead_step)
            slot = per.setdefault(column.key, {"pairs": [], "count": 0, "overdue": 0, "no": 0})
            slot["pairs"].append((str(kind), lead_step))
            slot["count"] += int(count)
            slot["overdue"] += int(overdue)
            slot["no"] += int(no_next)
        limit = max(1, min(100, limit))
        groups: dict[str, list[BoardColumn]] = {"active": [], "won": [], "lost": [], "junk": []}
        total = 0
        for stage in journey.board():
            if step is not None and stage.key != step:
                continue
            slot = per.get(stage.key, {"pairs": [], "count": 0, "overdue": 0, "no": 0})
            total += slot["count"]
            closed = stage.kind in CLOSED_STAGES
            start = cursor if step is not None else 0
            leads = (
                await self._column_cards(where, slot["pairs"], closed, start, limit)
                if slot["pairs"]
                else []
            )
            more = start + len(leads) < slot["count"]
            groups[transitions.group(stage.kind)].append(
                BoardColumn(
                    step=stage.key,
                    label=stage.label,
                    kind=stage.kind,
                    milestone=stage.milestone,
                    count=slot["count"],
                    overdue=slot["overdue"],
                    no_next=slot["no"],
                    cards=await self._rows(leads),
                    next_cursor=str(start + len(leads)) if more else None,
                    rot_hours=stage.rot_hours,
                    moves=tuple(
                        self._move_option(move)
                        for move in transitions.moves(
                            journey, stage, can_manage=self.viewer.can_manage
                        )
                    ),
                )
            )
        words = {"active": "Active", "won": "Won", "lost": "Lost", "junk": "Junk"}
        return Board(
            pipeline=key,
            version=journey.version,
            total=total,
            older=older_count,
            groups=tuple(
                BoardGroup(
                    group=name,
                    label=words[name],
                    count=sum(column.count for column in columns),
                    columns=tuple(columns),
                )
                for name, columns in groups.items()
                if columns
            ),
            generated_at=self.now,
        )

    async def bulk(self, command: BulkLeads) -> BulkDone:
        """Many leads at once (owners and admins; 22 Oct 2026). Each lead changes as its own
        action would change it, with its own history line; one that is gone, already there,
        or whose pipeline has no such stage is skipped and counted."""
        self._require_manager()
        target: pipelines.Pipeline | None = None
        if command.action == "assign" and command.person_id is not None:
            await self._require_seller(command.person_id)
        elif command.action == "pipeline":
            if not command.pipeline:
                raise DeskError(422, "Pick a pipeline.")
            target = await self._pipeline(command.pipeline)
        elif command.action == "stage" and not command.step:
            raise DeskError(422, "Pick a stage.")
        done = skipped = 0
        label = ""
        why: dict[str, int] = {}
        await self.hold(command.lead_ids)
        for lead_id in dict.fromkeys(command.lead_ids):
            one = uuid5(command.command_id, str(lead_id))
            if await self._command_seen(one) is not None:
                done += 1  # Done by this request already (a retry).
                continue
            try:
                lead = await self._lead(lead_id, lock=True)
            except DeskError:
                skipped += 1
                continue
            if command.action == "assign":
                if command.person_id is None:
                    exclude = (
                        frozenset({lead.owner_person_id}) if lead.owner_person_id else frozenset()
                    )
                    await self._allocate(
                        lead,
                        exclude=exclude,
                        kind="reassigned",
                        actor=self.viewer.person_id,
                        command_id=one,
                    )
                elif command.person_id == lead.owner_person_id:
                    skipped += 1
                    continue
                else:
                    await self.require_opens(command.person_id, (lead,))
                    await self._set_owner(
                        lead,
                        command.person_id,
                        f"Moved by {self.viewer.name}",
                        "manual",
                        actor=self.viewer.person_id,
                        kind="reassigned",
                        command_id=one,
                    )
            elif command.action == "pipeline" and target is not None:
                if journeys.pipeline_of(lead) == target.key:
                    skipped += 1
                    continue
                if (worth := await self._leaves_revenue(lead, target)) is not None:
                    skipped += 1
                    why[worth] = why.get(worth, 0) + 1
                    continue
                await self._to_pipeline(lead, target, command_id=one)
                label = target.name
            else:
                journey = await self._labels(journeys.pipeline_of(lead))
                stage = journey.stage_for(command.step or "")
                now = journey.resolve(lead.stage, lead.step)
                if (
                    stage is None
                    or stage.archived
                    or stage.kind == "not_connected"
                    or (now is not None and now.key == stage.key)
                ):
                    skipped += 1
                    continue
                try:
                    self._check_follow_up(command.next_action_at)
                    self.to_stage(
                        lead,
                        journey,
                        stage,
                        note=command.reason_note,
                        command_id=one,
                        via="bulk",
                        outcome_reason=command.outcome_reason,
                        next_action_at=command.next_action_at,
                    )
                except DeskError as refused:
                    # Not a move from this lead's stage, or it needs something this
                    # request didn't give: left as it was, and said why.
                    skipped += 1
                    why[str(refused)] = why.get(str(refused), 0) + 1
                    continue
                label = stage.label
            done += 1
        await self.db.flush()
        leads = f"{done} lead{'' if done == 1 else 's'}"
        if command.action == "assign":
            if command.person_id is None:
                words = f"{leads} given out by the lead rules"
            else:
                words = f"{leads} given to {await self._name(command.person_id)}"
        else:
            words = f"{leads} moved to {label}" if done else "Nothing moved"
        if skipped:
            words += f"; {skipped} skipped (already there, or not on this desk)"
        if why:
            words += ". " + " ".join(
                f"{count} not moved: {reason}" for reason, count in sorted(why.items())
            ).rstrip(".")
        if command.action == "assign" and command.person_id is not None and done:
            # A manager may give past a seller's limit; it is said, never hidden.
            beyond = await self.over_limit([command.person_id])
            if beyond:
                words += ". " + " ".join(beyond).rstrip(".")
        return BulkDone(done=done, skipped=skipped, words=words + ".")

    async def over_limit(self, people: Iterable[UUID]) -> list[str]:
        """For each of these sellers now past their open-lead limit, one plain line."""
        wanted = set(people)
        lines: list[str] = []
        for rep in await self._reps():
            state = rep.state
            beyond = over_cap(state.open_leads, state.max_open)
            if state.person_id in wanted and beyond:
                lines.append(
                    f"{state.name} now has {state.open_leads} open Inbound leads, {beyond} over "
                    f"their limit of {state.max_open}."
                )
        return lines

    async def match(self, phone: str) -> LeadMatch:
        """Whether this number is already a lead, said before Add lead (a repeat joins
        that lead; a teammate's is refused). Only a manager or its owner sees the lead."""
        _, config = await self.settings()
        try:
            found = extract(
                {"phone": phone[:40]}, None, default_country=config["default_country"]
            ).phone
        except CaptureError:
            found = None
        if not found:
            return LeadMatch(found=False)
        lead = await self.db.scalar(
            select(Lead).where(Lead.tenant_id == self.tenant_id, Lead.phone == found).limit(1)
        )
        if lead is None:
            return LeadMatch(found=False)
        lead = await self._live(lead)  # Merged into another lead: Add lead joins that one.
        mine = lead.owner_person_id == self.viewer.person_id
        if not (self.viewer.can_manage or mine) or (
            await self.closed_list(self.viewer.person_id, (lead,)) is not None
        ):
            return LeadMatch(found=True)
        await self._labels(journeys.pipeline_of(lead))
        names = await self._names([lead.owner_person_id]) if lead.owner_person_id else {}
        return LeadMatch(
            found=True,
            lead_id=lead.id,
            name=lead.name,
            stage_label=self._stage_label(lead),
            owner_name=names.get(lead.owner_person_id) if lead.owner_person_id else None,
            yours=mine,
        )

    async def _name(self, person_id: UUID | None) -> str:
        if person_id is None:
            return "the desk"
        if person_id == self.viewer.person_id:
            return self.viewer.name
        return (await self._names([person_id])).get(person_id, "a teammate")

    async def _repeat(
        self,
        lead: Lead,
        found: Any,
        payload: dict[str, Any],
        source: str,
        source_label: str | None,
        actor: UUID | None,
        reps: list[_Rep] | None,
        command_id: UUID | None = None,
    ) -> None:
        # A Lost lead who asks again is back to work, on the same record. Won and Junk
        # stay as they are (Lead OS, 24 Oct 2026): the history says they came again.
        reopened = lead.stage == "lost"
        # Someone on a Cold list who sends an enquiry (an ad's or a website's form, never a
        # file, a sheet or a row added by hand) is an Inbound lead now: the same record moves
        # sides, its stage stays (competitor teardown #23, 1 Nov 2026).
        # An old lead kept as history who asks again is Inbound whatever its old stage: a
        # returning customer must show in a list (2 Nov 2026).
        to_inbound = source not in NOT_ENQUIRIES and (
            lead.pipeline == HISTORY
            or (
                lead_side(lead.pipeline) == "cold" and (lead.stage not in CLOSED_STAGES or reopened)
            )
        )
        if to_inbound:
            lead.pipeline = "live"
        # An archived or binned lead who enquires again is back on the desk (shelf.py): a
        # returning customer is never lost in Archived or the Bin. A file never brings one back.
        from_shelf = (
            None
            if source in NOT_ENQUIRIES
            else "bin"
            if lead.binned_at is not None
            else "archive"
            if lead.archived_at is not None
            else None
        )
        if from_shelf is not None:
            lead.archived_at = lead.archived_by_person_id = None
            lead.binned_at = lead.binned_by_person_id = None
        lead.repeats += 1
        lead.updated_at = self.now
        for name in ("email", "company", "city", "language", "interest"):
            if getattr(lead, name) is None and getattr(found, name) is not None:
                setattr(lead, name, getattr(found, name))
        if (lead.stage not in CLOSED_STAGES or reopened) and (
            lead.next_action_at is None or lead.next_action_at > self.now
        ):
            lead.next_action_at = self.now
        repeat = {
            "source": source,
            # The move back from Lost writes its own source on the same line.
            **({"asked_from": source} if reopened else {}),
            "source_label": source_label or SOURCE_LABELS.get(source, source),
            "reopened": reopened,
            "to_inbound": to_inbound,
            "payload": payload,
            **({"from_shelf": from_shelf} if from_shelf is not None else {}),
        }
        if reopened:
            journey = await self._labels(journeys.pipeline_of(lead))
            target = journey.resolve("new", None)
            assert target is not None  # every list keeps one New stage
            move = transitions.forced(journey, journey.resolve(lead.stage, lead.step), target)
            self._move(
                lead,
                journey,
                move,
                source="capture",
                command_id=command_id,
                next_action_at=self.now,
                carrier=("repeat", repeat),
                desk_step=True,
                actor=actor,
            )
        else:
            lead.revision += 1
            self._event(lead, "repeat", repeat, actor=actor, command_id=command_id)
        # Back to its seller while they are still on the team; else the lead rules decide.
        gone = lead.owner_person_id is not None and not await self._on_team(lead.owner_person_id)
        if reopened or lead.owner_person_id is None or gone:
            previous = None if gone else lead.owner_person_id
            await self._allocate(lead, previous_owner=previous, reps=reps)

    async def _on_team(self, person_id: UUID) -> bool:
        """Whether this person is still an active seller here."""
        found = await self.db.scalar(
            select(Membership.person_id).where(
                Membership.tenant_id == self.tenant_id,
                Membership.person_id == person_id,
                Membership.status == "active",
                Membership.ended_at.is_(None),
                Membership.role.in_(SELLER_ROLES),
            )
        )
        return found is not None

    async def _require_seller(self, person_id: UUID) -> None:
        member = await self.db.scalar(
            select(Membership.person_id).where(
                Membership.tenant_id == self.tenant_id,
                Membership.person_id == person_id,
                Membership.status == "active",
                Membership.ended_at.is_(None),
                Membership.role.in_(SELLER_ROLES),
            )
        )
        if member is None:
            raise DeskError(422, "Choose someone who is an active member of this workspace.")

    async def closed_list(self, person_id: UUID, leads: Iterable[Lead]) -> ListName | None:
        """The list one of these leads is in that this person may not open, if any."""
        keys = {journeys.pipeline_of(lead) for lead in leads} - {journeys.MAIN_PIPELINE}
        if not keys:
            return None
        names = await self._list_names()
        for key in sorted(keys & names.keys()):
            config = (await self.settings())[1]
            if not await purposes.opens(self.db, self.tenant_id, config, key, person_id):
                return names[key]
        return None

    async def require_opens(self, person_id: UUID, leads: Iterable[Lead]) -> None:
        """A lead is given by hand only to who may open its list."""
        if (shut := await self.closed_list(person_id, leads)) is not None:
            raise DeskError(
                422, f"{await self._name(person_id)} can't open {shut.name}. Give access first."
            )

    async def _set_owner(
        self,
        lead: Lead,
        person_id: UUID | None,
        reason: str,
        rule: str,
        *,
        actor: UUID | None = None,
        kind: str = "assigned",
        command_id: UUID | None = None,
        split: str | None = None,
        extra: Mapping[str, Any] | None = None,
    ) -> LeadEvent:
        previous = lead.owner_person_id
        lead.owner_person_id = person_id
        lead.assigned_at = self.now if person_id is not None else None
        lead.owner_reason = reason[:300]
        lead.revision += 1 if kind == "reassigned" else 0
        lead.updated_at = self.now
        data: dict[str, Any] = {
            "to": str(person_id) if person_id else None,
            "from": str(previous) if previous else None,
            "reason_text": reason[:300],
            "rule": rule,
        }
        if split is not None and person_id is not None:
            # A routing split gave it: the split counts it (routing.py).
            data["split"] = split
            if self._split_given is not None:
                self._split_given.setdefault(split, Counter())[person_id] += 1
        data.update(extra or {})
        event = self._event(lead, kind, data, actor=actor, command_id=command_id)
        # Its open tasks go with it (work-memory engine). Last: the update below flushes
        # the lead, which must be whole by then.
        if previous != person_id:
            await task_book.follow_owner(self, lead, person_id)
            # The one who had it is told no more: their "is your lead now" goes quiet.
            if previous is not None:
                await bell.retire(
                    self.db,
                    lead.tenant_id,
                    [lead.id],
                    self.now,
                    person_id=previous,
                    kinds=(bell.KIND,),
                )
            # Someone took a waiting lead: its "New lead" goes quiet for everyone (bell.NEW).
            elif person_id is not None:
                await bell.retire(self.db, lead.tenant_id, [lead.id], self.now, kinds=(bell.NEW,))
        # The bell's "<name> is your lead now" (owner, 27 Oct 2026; migration 0142): for a
        # seller someone else gave it to (the lead rules, a manager), never for their own pick
        # (an add for oneself passes no actor, so the person asking counts too).
        # A Cold lead comes in a list: never a bell line (ph1-16, 1 Nov 2026).
        if (
            person_id is not None
            and person_id != previous
            and person_id not in {actor, self.viewer.person_id}
            and lead_side(lead.pipeline) != "cold"
            and not self.quiet
        ):
            self._tell_new_owner(lead, person_id, event)
        return event

    def _tell_new_owner(self, lead: Lead, person_id: UUID, event: LeadEvent) -> None:
        """One bell line per hand-over: whose lead it is now, why, and a tap to open it.
        The page pops it as a banner (urgent); the bell keeps it."""
        from ac_platform.product_updates.models import Notification

        name = " ".join(word[:1].upper() + word[1:] for word in lead.name.split()) or "A lead"
        # Where it came from in a person's words: its own label, else its source's
        # (Redmi QA on production, 14 Nov 2026: a website lead's card had only the
        # rules' shorthand).
        source = lead.source_label or SOURCE_LABELS.get(lead.source or "", "")
        why = [
            f"New from {source}." if source and event.kind == "assigned" else "",
            # Why, in plain words to the seller: never the rules' "(fewest)".
            owner_words.note(lead.owner_reason, you=True) or "",
        ]
        self.db.add(
            Notification(
                id=uuid4(),
                person_id=person_id,
                tenant_id=lead.tenant_id,
                kind=bell.KIND,
                dedupe_key=f"lead-assigned:{event.id}",
                title=f"{name} is your lead now"[:200],
                body=" ".join(part for part in why if part)[:1000],
                href=bell.link(lead.id),
                urgent=True,
                created_at=self.now,
            )
        )

    async def _allocate(
        self,
        lead: Lead,
        *,
        previous_owner: UUID | None = None,
        exclude: frozenset[UUID] = frozenset(),
        reps: list[_Rep] | None = None,
        kind: str = "assigned",
        actor: UUID | None = None,
        prefix: str = "",
        command_id: UUID | None = None,
        extra: Mapping[str, Any] | None = None,
    ) -> allocation.Allocation:
        _, config = await self.settings()
        hours = work_hours.parse(config)
        if hours is not None and work_hours.paused(hours, self.now):
            reason = (
                f"{work_hours.HELD} It goes to a seller "
                f"{work_hours.opening_words(hours, self.now)}."
            )
            await self._set_owner(
                lead,
                None,
                reason,
                "hours",
                actor=actor,
                kind=kind,
                command_id=command_id,
                extra=extra,
            )
            return allocation.Allocation(None, reason, "hours")
        team = reps if reps is not None else await self._reps()
        rule = purposes.read(config).get(journeys.pipeline_of(lead))
        if rule is not None:
            # Only people who may open its list are in line for it.
            team = [
                rep for rep in team if rep.role in MANAGERS or rep.state.person_id in rule.people
            ]
        # Routing rules first (owner, 27 Oct 2026); a returning lead goes back to its seller.
        decision = None if previous_owner is not None else await self._routed(lead, team, exclude)
        if decision is None or decision.person_id is None:
            fallback = allocation.allocate(
                allocation.LeadFacts(
                    language=lead.language,
                    city=lead.city,
                    interest=lead.interest,
                    previous_owner=previous_owner,
                    exclude=exclude,
                    cold=lead_side(lead.pipeline) == "cold",
                ),
                [rep.state for rep in team],
                strict_language=bool(config.get("strict_language")),
            )
            if fallback.person_id is None and not any(
                rep.role == SELLER_ROLE or rep.state.available for rep in team
            ):
                # Nobody here sells yet: owners and admins take new leads only when they
                # say they also sell (owner, 2 Nov 2026).
                fallback = allocation.Allocation(
                    None, "No sellers yet: it waits for you to give it out.", "none"
                )
            # A rule matched but its people were away or full: the reason says so.
            passed = f"{decision.reason}; then " if decision is not None else ""
            decision = allocation.Allocation(
                fallback.person_id,
                passed + fallback.reason[:1].lower() + fallback.reason[1:]
                if passed
                else fallback.reason,
                fallback.rule,
            )
        await self._set_owner(
            lead,
            decision.person_id,
            prefix + decision.reason,
            decision.rule,
            actor=actor,
            kind=kind,
            command_id=command_id,
            split=decision.split,
            extra=extra,
        )
        if reps is not None and decision.person_id is not None:
            # Keep the caller's load counts current inside a batch import.
            for index, rep in enumerate(reps):
                if rep.state.person_id == decision.person_id:
                    state = rep.state
                    reps[index] = _Rep(
                        allocation.RepState(
                            person_id=state.person_id,
                            name=state.name,
                            available=state.available,
                            max_open=state.max_open,
                            open_leads=state.open_leads + 1,
                            languages=state.languages,
                            areas=state.areas,
                            interests=state.interests,
                            last_assigned_at=self.now,
                        ),
                        rep.role,
                        rep.row,
                    )
        return decision

    async def add(self, command: NewLead) -> LeadDetail:
        seen = await self._command_seen(command.command_id)
        if seen is not None:
            return await self.detail(seen.lead_id)
        if command.assign == "person" and not self.viewer.can_manage:
            raise DeskError(403, "Only owners and admins choose who gets a lead.")
        record: dict[str, Any] = {
            key: value
            for key, value in {
                "name": command.name,
                "phone": command.phone,
                "email": command.email,
                "company": command.company,
                "city": command.city,
                "language": command.language,
                "interest": command.interest,
                "catalogue": command.catalogue,
                "phone_numbers": list(command.phone_numbers),
                "referred_by": command.referred_by,
                "note": command.note,
            }.items()
            if value
        }
        if command.phone and extract({"phone": command.phone}).phone is None:
            raise DeskError(422, "Enter a phone number with 10 digits, or with its country code.")
        assign = command.assign if self.viewer.can_manage or command.assign != "rules" else "me"
        try:
            lead, outcome = await self.ingest(
                record,
                source=command.source,
                assign=assign,
                person_id=command.person_id,
                actor=self.viewer.person_id,
                test_data=self.sandbox,
                command_id=command.command_id,
                pipeline=command.pipeline,
            )
        except CaptureError as error:
            raise DeskError(422, str(error)) from None
        if lead is None:
            raise DeskError(422, "Add a name or a phone number.")
        if outcome == "created":
            lead.pipeline = command.side
        await self.db.flush()
        if outcome == "repeat" and not (
            self.viewer.can_manage or lead.owner_person_id == self.viewer.person_id
        ):
            # The whole request rolls back: the lead stays with its owner, unchanged.
            raise DeskError(409, "This number is already a lead on a teammate's desk.")
        return await self.detail(lead.id)

    # ----- dispose ---------------------------------------------------------------

    async def dispose(self, lead_id: UUID, command: Disposition) -> LeadDetail:
        seen = await self._command_seen(command.command_id)
        if seen is not None:
            if seen.lead_id != lead_id:
                raise DeskError(409, "That request was already used for another lead.")
            return await self.detail(lead_id)
        lead = await self._lead(lead_id, lock=True)
        if not (self.viewer.can_manage or lead.owner_person_id == self.viewer.person_id):
            raise DeskError(403, "Only the lead's owner or a manager can record this call.")
        if lead.revision != command.expected_revision and not await self._only_call_writes(
            lead, command.expected_revision
        ):
            raise DeskError(409, "This lead changed while you were on it. Check it and try again.")
        was_due = lead.next_action_at is not None and lead.next_action_at <= self.now
        previous_stage = lead.stage
        previous_step = lead.step
        # Where the lead stood, so its seller can undo the answer for a moment (undo_result).
        before = {
            "stage": lead.stage,
            "step": lead.step,
            "stage_at": lead.stage_at.isoformat() if lead.stage_at else None,
            "next_action_at": lead.next_action_at.isoformat() if lead.next_action_at else None,
            "next_action_note": lead.next_action_note,
            "last_result": lead.last_result,
            "outcome_reason": lead.outcome_reason,
        }
        chosen: journeys.Stage | None = None
        journey = await self._labels(journeys.pipeline_of(lead))
        current = journey.resolve(lead.stage, lead.step)
        lead.attempts += 1
        follow = command.follow_up_at
        self._check_follow_up(follow)
        # Heard and booked already when the answer came late: a time nobody chose never
        # takes the place of the day this call agreed.
        agreed = (
            await self._agreed_call(lead)
            if command.connected and command.follow_up_chosen is False
            else None
        )
        if agreed is not None:
            follow = agreed.starts_at
        move: transitions.Move | None = None
        worth = deal_amount(command.deal_value)
        if command.connected:
            if command.step is not None:
                # One of the business's own stages: its kind is the desk's stage. A call
                # with the wrong person can mark the lead Junk (Lead OS).
                chosen = journey.stage_for(command.step)
                if (
                    chosen is None
                    or chosen.archived
                    or chosen.kind not in (*journeys.CONNECTED_KINDS, "junk")
                ):
                    raise DeskError(422, "Pick one of your current stages.")
                if command.stage is not None and command.stage != chosen.kind:
                    raise DeskError(422, "That stage changed. Reload the lead and try again.")
            elif command.stage is None:
                raise DeskError(422, "Choose the lead's stage: Follow-up, Interested, Won or Lost.")
            stage = (
                "junk"
                if chosen is not None and chosen.kind == "junk"
                else stage_after_connected(chosen.kind if chosen else str(command.stage))
            )
            if stage in NEEDS_FOLLOW_UP and follow is None:
                raise DeskError(422, "Pick when to follow up: in one hour, tomorrow or next week.")
            target = chosen or journey.resolve(stage, None)
            if target is not None and (current is None or target.key != current.key):
                move = self._check(
                    journey,
                    lead,
                    target.key,
                    transitions.Given(
                        reason=command.outcome_reason,
                        reason_note=command.reason_note,
                        next_action=follow is not None,
                        meeting=command.meeting is not None,
                        amount=worth is not None,
                    ),
                    source="ai_suggestion" if command.suggestion_ref else "seller",
                )
            lead.stage = stage
            lead.step = chosen.key if chosen else None
            lead.last_result = stage
            lead.next_action_at = follow if stage in NEEDS_FOLLOW_UP else None
            lead.next_action_note = (
                (
                    command.remark
                    or ((agreed.note or "")[:500] or None if agreed is not None else None)
                )
                if stage in NEEDS_FOLLOW_UP
                else None
            )
        else:
            if command.reason is None:
                raise DeskError(422, "Choose why the call didn't connect.")
            after = stage_after_not_connected(lead.stage, reached=await self._ever_reached(lead.id))
            if after != previous_stage:
                target = journey.resolve(after, None)
                if target is not None:
                    try:
                        move = transitions.check(
                            journey,
                            current,
                            target.key,
                            transitions.Given(nc_reason=command.reason, next_action=True),
                            can_manage=self.viewer.can_manage,
                        )
                    except transitions.MoveRefused:
                        # Not a move this list allows: the call is logged, the stage stays.
                        after = previous_stage
            lead.stage = after
            if lead.stage != previous_stage:
                lead.step = None
            lead.last_result = command.reason
            gap = retry_after(command.reason, lead.attempts)
            lead.next_action_at = follow or (self.now + gap if gap else None)
            lead.next_action_note = command.remark
        lead.last_contact_at = self.now
        lead.first_contact_at = lead.first_contact_at or self.now
        # What the person wants, picked with the answer (SX-AFTERCALL, 19 Dec 2026); the
        # answer's Undo puts the old one back.
        interest = " ".join((command.interest or "").split()) or None
        if interest is not None and interest != lead.interest:
            before["interest"] = lead.interest
            lead.interest = interest
        call = {
            "connected": command.connected,
            "stage": lead.stage,
            "from_stage": previous_stage,
            "step": lead.step,
            "from_step": previous_step,
            "step_label": chosen.label if chosen else None,
            "reason": command.reason,
            "follow_up_at": lead.next_action_at.isoformat() if lead.next_action_at else None,
            "remark": command.remark,
            "deal_value": command.deal_value,
            # Only said when the seller left the time the question opened with.
            **(
                {"follow_up_chosen": False}
                if command.follow_up_chosen is False
                and command.connected
                and follow is not None
                and lead.next_action_at == follow
                and command.meeting is None
                else {}
            ),
            "was_due": was_due,
            "before": before,
            **({"interest": lead.interest} if "interest" in before else {}),
            # A price that came up in the talk: kept with the answer, and undone with it.
            **(
                {price_talk.PRICE: price_talk.stored(command.price)}
                if command.price is not None and command.connected
                else {}
            ),
        }
        if move is not None:
            # The call moved the lead: the same record, one history line (the result).
            step_now, follow_now, note_now = lead.step, lead.next_action_at, lead.next_action_note
            lead.stage, lead.step = previous_stage, previous_step
            meeting_id, starts = await self._meeting_for(
                lead, move, command.meeting, note=command.remark
            )
            if starts is not None:
                follow_now = starts
                call["follow_up_at"] = starts.isoformat()
            event = self._move(
                lead,
                journey,
                move,
                source="ai_suggestion" if command.suggestion_ref else "seller",
                via="after_call",
                command_id=command.command_id,
                outcome_reason=command.outcome_reason,
                reason_note=command.reason_note,
                contact="call" if command.connected else None,
                meeting_id=meeting_id,
                suggestion=command.suggestion_ref,
                carrier=("result", call),
                desk_step=chosen is None,
                amount=worth,
            )
            if lead.stage not in CLOSED_STAGES:
                lead.next_action_at, lead.next_action_note = follow_now, note_now
            lead.step = step_now if chosen is not None else lead.step
            await self._sold(lead, event)
        else:
            if command.meeting is not None:
                raise DeskError(422, "Book the meeting from the lead's Meeting button.")
            lead.revision += 1
            lead.updated_at = self.now
            self._event(
                lead,
                "result",
                call,
                actor=self.viewer.person_id,
                command_id=command.command_id,
            )
        await self.db.flush()
        return await self.detail(lead.id)

    async def _agreed_call(self, lead: Lead) -> Any:
        """The open call back a call on this lead agreed in the last day, still ahead. One an
        earlier call agreed for today is what this call was: it sets no next call again."""
        from ac_platform.lead_desk.models import LeadTask

        agreed = await self.db.scalars(
            select(LeadTask)
            .where(
                LeadTask.tenant_id == self.tenant_id,
                LeadTask.lead_id == lead.id,
                LeadTask.status == "open",
                LeadTask.kind == "call_back",
                LeadTask.source == "commitment",
                LeadTask.created_at > self.now - timedelta(days=1),
                LeadTask.starts_at > self.now,
            )
            .order_by(LeadTask.starts_at, LeadTask.id)
            .limit(5)
        )
        tomorrow = self._day_start() + timedelta(days=1)
        for task in agreed.all():
            if task.starts_at >= tomorrow or not await self._called_since(lead, task):
                return task
        return None

    async def _called_since(self, lead: Lead, agreed: Any) -> bool:
        """Whether the lead was called again after the call that agreed this call back: that
        call has its answer already, or a newer call is on the history."""
        source = await self.db.scalar(
            select(LeadEvent.data["submission_id"].as_string())
            .where(
                LeadEvent.tenant_id == self.tenant_id,
                LeadEvent.lead_id == lead.id,
                LeadEvent.kind == "task",
                LeadEvent.data["task_id"].as_string() == str(agreed.id),
                LeadEvent.data["action"].as_string() == "created",
            )
            .limit(1)
        )
        calls = (
            await self.db.scalars(
                select(LeadEvent).where(
                    LeadEvent.tenant_id == self.tenant_id,
                    LeadEvent.lead_id == lead.id,
                    LeadEvent.kind == "call",
                )
            )
        ).all()
        own = {
            str(call.data.get("for_call") or call.id)
            for call in calls
            if source is not None and call.data.get("submission_id") == source
        }
        made = min(
            (call.created_at for call in calls if str(call.id) in own), default=agreed.created_at
        )
        if any(
            call.created_at > agreed.created_at
            and not call.data.get("for_call")
            and str(call.id) not in own
            for call in calls
        ):
            return True
        answers = (
            await self.db.scalars(
                select(LeadEvent.id).where(
                    LeadEvent.tenant_id == self.tenant_id,
                    LeadEvent.lead_id == lead.id,
                    LeadEvent.kind == "result",
                    LeadEvent.created_at > made,
                )
            )
        ).all()
        for answer in answers:
            if not await self._answer_undone(answer):
                return True
        return False

    async def _answer_undone(self, event_id: UUID) -> bool:
        return (
            await self.db.scalar(
                select(LeadEvent.id)
                .where(
                    LeadEvent.tenant_id == self.tenant_id,
                    LeadEvent.kind == "edited",
                    LeadEvent.data[transitions.UNDONE_RESULT].as_string() == str(event_id),
                )
                .limit(1)
            )
            is not None
        )

    @staticmethod
    def _undo_never(data: Mapping[str, Any]) -> str | None:
        """Why an answer can never be undone here, or None (orchestrator, 31 Oct 2026)."""
        if not isinstance(data.get("before"), dict):
            return "Can't undo this answer."
        if data.get("meeting_id"):
            return "Can't undo: the meeting is booked. Change it from the meeting card."
        if data.get("stage") == "won" and data.get("from_stage") != "won":
            return "Can't undo a Won: reopen the lead instead."
        return None

    async def _undoable(self, lead: Lead) -> UndoResultView | None:
        """The lead's latest call answer, while the person who saved it may still undo it."""
        latest = await self.db.scalar(
            select(LeadEvent)
            .where(
                LeadEvent.tenant_id == self.tenant_id,
                LeadEvent.lead_id == lead.id,
                LeadEvent.kind.in_(STANDING_KINDS),
                LeadEvent.created_at >= self.now - RESULT_UNDO,
            )
            .order_by(LeadEvent.created_at.desc(), LeadEvent.id.desc())
            .limit(1)
        )
        if (
            latest is None
            or latest.kind != "result"
            or latest.actor_person_id != self.viewer.person_id
            or self._undo_never(latest.data if isinstance(latest.data, dict) else {})
            or await self._answer_undone(latest.id)
        ):
            return None
        return UndoResultView(event_id=latest.id, until=latest.created_at + RESULT_UNDO)

    async def undo_result(self, lead_id: UUID, event_id: UUID, command: ResultUndo) -> LeadDetail:
        """Undo an after-call answer (orchestrator for the owner, 31 Oct 2026): the lead's
        latest, by the seller who saved it, within 5 minutes. It supersedes, never deletes:
        the lead's previous stage, next call and its note come back with a history line, and
        the call stays counted. Refused, calmly, once anything went or will go outward."""
        seen = await self._command_seen(command.command_id)
        if seen is not None:
            return await self.detail(seen.lead_id)
        lead = await self._lead(lead_id, lock=True)
        event = await self.db.scalar(
            select(LeadEvent).where(
                LeadEvent.tenant_id == self.tenant_id,
                LeadEvent.lead_id == lead.id,
                LeadEvent.id == event_id,
                LeadEvent.kind == "result",
            )
        )
        if event is None:
            raise DeskError(404, "That call answer isn't on this lead.")
        data = event.data if isinstance(event.data, dict) else {}
        if event.actor_person_id != self.viewer.person_id:
            raise DeskError(403, "Only the seller who saved this answer can undo it.")
        if self.now - event.created_at > RESULT_UNDO:
            raise DeskError(409, "Can't undo: it was saved more than 5 minutes ago.")
        never = self._undo_never(data)
        if never is not None:
            raise DeskError(409, never)
        if await self._answer_undone(event.id):
            raise DeskError(409, "This answer was undone already.")
        newer = await self.db.scalar(
            select(LeadEvent.id)
            .where(
                LeadEvent.tenant_id == self.tenant_id,
                LeadEvent.lead_id == lead.id,
                LeadEvent.kind.in_(STANDING_KINDS),
                LeadEvent.id != event.id,
                LeadEvent.created_at >= event.created_at,
            )
            .limit(1)
        )
        if newer is not None:
            raise DeskError(409, "Can't undo: the lead moved again since.")
        if lead.revision != command.expected_revision:
            raise DeskError(409, "This lead changed. Check it and try again.")
        heard = await self.db.scalar(
            select(LeadConversion.id)
            .where(
                LeadConversion.tenant_id == self.tenant_id,
                LeadConversion.source_event_id == event.id,
            )
            .limit(1)
        )
        if heard is not None:
            raise DeskError(409, "Can't undo: an ad platform already heard about it.")
        told = await self.db.scalar(
            text(
                "SELECT 1 FROM partner_lead_events"
                " WHERE tenant_id = :tenant AND source_event_id = :event"
                " UNION ALL"
                " SELECT 1 FROM partner_webhook_endpoints p"
                " WHERE p.tenant_id = :tenant AND p.status = 'active' AND p.events_since <= :at"
                " AND (jsonb_exists(CAST(p.events AS jsonb), 'lead.stage_changed')"
                " OR jsonb_exists(CAST(p.events AS jsonb), 'lead.closed'))"
                " LIMIT 1"
            ),
            {"tenant": self.tenant_id, "event": event.id, "at": event.created_at},
        )
        if told is not None:
            raise DeskError(409, "Can't undo: a partner app hears about stage changes.")
        before: dict[str, Any] = data["before"]

        def moment(key: str) -> datetime | None:
            value = before.get(key)
            return datetime.fromisoformat(value) if isinstance(value, str) else None

        undone_stage = lead.stage
        lead.stage = str(before.get("stage") or lead.stage)
        lead.step = before.get("step") if isinstance(before.get("step"), str) else None
        if data.get("v") == 2:
            lead.stage_at = moment("stage_at") or lead.stage_at
        lead.next_action_at = moment("next_action_at")
        lead.next_action_note = before.get("next_action_note")
        lead.last_result = before.get("last_result")
        lead.outcome_reason = before.get("outcome_reason")
        if "interest" in before:
            lead.interest = before["interest"]
        lead.revision += 1
        lead.updated_at = self.now
        journey = await self._labels(journeys.pipeline_of(lead))
        self._event(
            lead,
            "edited",
            {
                "changed": ["call_answer"],
                transitions.UNDONE_RESULT: str(event.id),
                "stage": lead.stage,
                "from_stage": undone_stage,
                "step": lead.step,
                "step_label": journey.label(lead.stage, lead.step),
                "follow_up_at": lead.next_action_at.isoformat() if lead.next_action_at else None,
            },
            actor=self.viewer.person_id,
            command_id=command.command_id,
        )
        # The answer's note stays, a note of its own (phone QA, 1 Nov 2026, ph2-26: Undo
        # took it out of sight with the next call it was written for).
        remark = data.get("remark")
        if isinstance(remark, str) and remark.strip():
            self._event(lead, "note", {"note": remark}, actor=self.viewer.person_id)
        await self.db.flush()
        return await self.detail(lead.id)

    async def edit(
        self,
        lead_id: UUID,
        command: LeadEdit,
        *,
        marks: Mapping[str, Any] | None = None,
        by_app: Mapping[str, Any] | None = None,
    ) -> LeadDetail:
        """``marks``: more for the history row (an undo of a call's fill names the fill).

        ``by_app``: the app that sent it (ai-writes.md); its undo restores ``before``.
        """
        seen = await self._command_seen(command.command_id)
        if seen is not None:
            return await self.detail(seen.lead_id)
        lead = await self._lead(lead_id, lock=True)
        if not (self.viewer.can_manage or lead.owner_person_id == self.viewer.person_id):
            raise DeskError(403, "Only the lead's owner or a manager can change it.")
        if lead.revision != command.expected_revision:
            raise DeskError(409, "This lead changed. Check it and try again.")
        updates = command.model_dump(exclude={"command_id", "expected_revision"}, exclude_none=True)
        if "name" in updates and not updates["name"].strip():
            raise DeskError(422, "A lead needs a name.")
        if "phone" in updates:
            raw = updates["phone"].strip()
            if raw:
                _, config = await self.settings()
                phone = extract({"phone": raw}, default_country=config["default_country"]).phone
                if phone is None:
                    raise DeskError(
                        422, "Enter a phone number with 10 digits, or with its country code."
                    )
                taken = await self.number_taken(phone, lead.id)
                if taken is not None:
                    raise DeskError(409, taken)
                await self.number_from_merged(phone, lead.id)
                updates["phone"] = phone
            else:
                updates["phone"] = None
        changed: list[str] = []
        before: dict[str, Any] = {}
        after: dict[str, Any] = {}
        extra_numbers = updates.pop("phone_numbers", None)
        if extra_numbers is not None:
            from ac_platform.lead_desk.capture import normalise_phone

            _, config = await self.settings()
            normalized = [
                normalise_phone(raw, default_country=str(config["default_country"]))
                for raw in extra_numbers
            ]
            if any(value is None for value in normalized):
                raise DeskError(422, "Enter each alternate number with its country code.")
            if lead.payload.get("phone_numbers") != normalized:
                before["phone_numbers"] = lead.payload.get("phone_numbers", [])
                after["phone_numbers"] = normalized
                lead.payload = {**lead.payload, "phone_numbers": normalized}
                changed.append("phone_numbers")
        for name, value in updates.items():
            value = value.strip() or None if isinstance(value, str) else value
            if name == "email" and value:
                value = value.lower()
            if getattr(lead, name) != value:
                before[name], after[name] = getattr(lead, name), value
                setattr(lead, name, value)
                changed.append(name)
        if not changed:
            return await self.detail(lead.id)
        lead.revision += 1
        lead.updated_at = self.now
        self._event(
            lead,
            "edited",
            {"changed": changed, **(marks or {})}
            | ({"by_app": dict(by_app), "before": before, "after": after} if by_app else {}),
            actor=self.viewer.person_id,
            command_id=command.command_id,
        )
        await self.db.flush()
        return await self.detail(lead.id)

    async def number_taken(self, phone: str, lead_id: UUID) -> str | None:
        """Why this number can't be this lead's main number (the edit screen, and an
        import's Fill blanks or Replace): another lead has it, as its main number or one of
        its more numbers, the way a call finds its lead (number_candidates). A number of a
        lead merged into another is that other lead's, and free for that lead itself. The
        lead is named only to someone who may see it. None: the number is free."""
        _, config = await self.settings()
        country = str(config["default_country"])
        rows = (
            await self.db.scalars(
                select(Lead)
                .where(
                    Lead.tenant_id == self.tenant_id,
                    Lead.id != lead_id,
                    number_candidates({phone}, default_country=country),
                )
                # A lead whose main number it is first.
                .order_by(case((Lead.phone == phone, 0), else_=1), Lead.created_at)
                .limit(50)
            )
        ).all()
        other: Lead | None = None
        for row in rows:
            if phone in contact_numbers(row.phone, row.payload, default_country=country):
                kept = await self._live(row)
                if kept.id != lead_id:
                    other = kept
                    break
        if other is None:
            return None
        seen = self.viewer.can_see_team or (
            await self.db.scalar(select(Lead.id).where(Lead.id == other.id, self._visible()))
            is not None
        )
        if not seen:
            return "That number is already on another lead."
        return f"That number is already on another lead ({other.name})."

    async def number_from_merged(self, phone: str, lead_id: UUID) -> None:
        """A number that came with a lead merged into this one, about to be this lead's main
        number (``number_taken`` found it free): the merged lead lets go of it, as a number is
        the main one of one lead only. An unmerge gives it back (merging.py)."""
        await self.db.execute(
            update(Lead)
            .where(
                Lead.tenant_id == self.tenant_id,
                Lead.phone == phone,
                Lead.id != lead_id,
                Lead.merged_into_id.is_not(None),
            )
            .values(phone=None)
        )

    async def note(
        self, lead_id: UUID, command: NoteCommand, *, by_app: Mapping[str, Any] | None = None
    ) -> LeadDetail:
        seen = await self._command_seen(command.command_id)
        if seen is not None:
            return await self.detail(seen.lead_id)
        lead = await self._lead(lead_id, lock=True)
        if not (self.viewer.can_manage or lead.owner_person_id == self.viewer.person_id):
            raise DeskError(403, "Only the lead's owner or a manager can add notes.")
        if command.follow_up_at is not None:
            from uuid import uuid5

            from ac_platform.lead_desk.contracts import TaskCommand
            from ac_platform.lead_desk.tasks import TaskBook

            await TaskBook(self).create(
                lead.id,
                TaskCommand(
                    command_id=uuid5(command.command_id, "note-follow-up"),
                    kind="call_back",
                    starts_at=command.follow_up_at,
                    note=command.note,
                    title="Follow up on note",
                ),
            )
        lead.updated_at = self.now
        if by_app is None and lead.owner_person_id == self.viewer.person_id:
            # The owner working it: first contact, and auto-reassign stops (reassign_guard).
            lead.first_contact_at = lead.first_contact_at or self.now
        self._event(
            lead,
            "note",
            # by_app: the AI app or API key that sent it, and its change (ai-writes.md).
            {"note": command.note, **({"by_app": dict(by_app)} if by_app else {})},
            actor=self.viewer.person_id,
            command_id=command.command_id,
        )
        await self.db.flush()
        return await self.detail(lead.id)

    async def undo_app_change(
        self, lead_id: UUID, event_id: UUID, command_id: UUID, *, change_id: UUID
    ) -> LeadEvent:
        """Undo a change an AI app or an API key made (docs/product/ai-writes.md): a
        marker event pointing at it, never a deletion. A note it added stops showing; the
        history keeps both. The AI-write service decides who may."""
        seen = await self._command_seen(command_id)
        if seen is not None:
            return seen
        lead = await self._lead(lead_id, lock=True)
        lead.updated_at = self.now
        event = self._event(
            lead,
            "edited",
            {UNDO_OF: str(event_id), "change": str(change_id)},
            actor=self.viewer.person_id,
            command_id=command_id,
        )
        await self.db.flush()
        return event

    async def undo_app_move(
        self, lead_id: UUID, event_id: UUID, command_id: UUID, *, change_id: UUID
    ) -> LeadEvent:
        """Undo a stage move an AI app or an API key made (ai-writes.md, "stage move"):
        the lead goes back to the stage, next action and reason the move replaced, with
        one history line pointing at it; nothing is deleted. Refused, calmly, as a call
        answer's undo is, when the lead moved again since or the move went outward (an ad
        platform heard about it, or a partner app hears stage changes). The AI-write
        service decides who may."""
        seen = await self._command_seen(command_id)
        if seen is not None:
            return seen
        lead = await self._lead(lead_id, lock=True)
        event = await self.db.scalar(
            select(LeadEvent).where(
                LeadEvent.tenant_id == self.tenant_id,
                LeadEvent.lead_id == lead.id,
                LeadEvent.id == event_id,
                LeadEvent.kind == "stage",
            )
        )
        data = event.data if event is not None and isinstance(event.data, dict) else {}
        before = data.get(APP_BEFORE)
        if (
            event is None
            or not isinstance(before, dict)
            or not isinstance(data.get("by_app"), dict)
        ):
            raise DeskError(409, "This change can't be undone here.")
        newer = await self.db.scalar(
            select(LeadEvent.id)
            .where(
                LeadEvent.tenant_id == self.tenant_id,
                LeadEvent.lead_id == lead.id,
                LeadEvent.kind.in_(STANDING_KINDS),
                LeadEvent.id != event.id,
                LeadEvent.created_at >= event.created_at,
            )
            .limit(1)
        )
        if newer is not None or lead.stage != data.get("stage"):
            raise DeskError(409, "Can't undo: the lead moved again since.")
        heard = await self.db.scalar(
            select(LeadConversion.id)
            .where(
                LeadConversion.tenant_id == self.tenant_id,
                LeadConversion.source_event_id == event.id,
            )
            .limit(1)
        )
        if heard is not None:
            raise DeskError(409, "Can't undo: an ad platform already heard about it.")
        told = await self.db.scalar(
            text(
                "SELECT 1 FROM partner_lead_events"
                " WHERE tenant_id = :tenant AND source_event_id = :event"
                " UNION ALL"
                " SELECT 1 FROM partner_webhook_endpoints p"
                " WHERE p.tenant_id = :tenant AND p.status = 'active' AND p.events_since <= :at"
                " AND (jsonb_exists(CAST(p.events AS jsonb), 'lead.stage_changed')"
                " OR jsonb_exists(CAST(p.events AS jsonb), 'lead.closed'))"
                " LIMIT 1"
            ),
            {"tenant": self.tenant_id, "event": event.id, "at": event.created_at},
        )
        if told is not None:
            raise DeskError(409, "Can't undo: a partner app hears about stage changes.")

        def moment(key: str) -> datetime | None:
            value = before.get(key)
            return datetime.fromisoformat(value) if isinstance(value, str) else None

        def words(key: str) -> str | None:
            value = before.get(key)
            return value if isinstance(value, str) else None

        undone_stage = lead.stage
        lead.stage = words("stage") or lead.stage
        lead.step = words("step")
        lead.stage_at = moment("stage_at") or lead.stage_at
        lead.next_action_at = moment("next_action_at")
        lead.next_action_note = words("next_action_note")
        lead.outcome_reason = words("outcome_reason")
        lead.revision += 1
        lead.updated_at = self.now
        journey = await self._labels(journeys.pipeline_of(lead))
        marker = self._event(
            lead,
            "edited",
            {
                UNDO_OF: str(event.id),
                "change": str(change_id),
                "changed": ["stage"],
                "stage": lead.stage,
                "from_stage": undone_stage,
                "step": lead.step,
                "step_label": journey.label(lead.stage, lead.step),
                "follow_up_at": lead.next_action_at.isoformat() if lead.next_action_at else None,
            },
            actor=self.viewer.person_id,
            command_id=command_id,
        )
        await self.db.flush()
        return marker

    async def _undone(self, event_ids: Iterable[str]) -> frozenset[str]:
        """Which of these events an undo marker points at."""
        ids = list(event_ids)
        if not ids:
            return frozenset()
        marked = LeadEvent.data[UNDO_OF].as_string()
        rows = await self.db.scalars(
            select(marked).where(
                LeadEvent.tenant_id == self.tenant_id,
                LeadEvent.kind == "edited",
                marked.in_(ids),
            )
        )
        return frozenset(str(row) for row in rows if row)

    async def follow_up(self, lead_id: UUID, command: FollowUp) -> LeadDetail:
        """When to call next, set from the list without a call (long-press)."""
        seen = await self._command_seen(command.command_id)
        if seen is not None:
            if seen.lead_id != lead_id:
                raise DeskError(409, "That request was already used for another lead.")
            return await self.detail(lead_id)
        lead = await self._lead(lead_id, lock=True)
        if not (self.viewer.can_manage or lead.owner_person_id == self.viewer.person_id):
            raise DeskError(403, "Only the lead's owner or a manager can set its next call.")
        if lead.revision != command.expected_revision:
            raise DeskError(409, "This lead changed. Check it and try again.")
        if lead.stage in CLOSED_STAGES:
            raise DeskError(409, "This lead is closed. Open it to reopen it.")
        at = command.at
        if at < self.now - timedelta(minutes=5) or at > self.now + timedelta(days=366):
            raise DeskError(422, "Pick a time in the next year that's still ahead.")
        await self._set_follow_up(lead, at, command.command_id)
        return await self.detail(lead.id)

    async def bring_back(self, lead_id: UUID, command: BringBack) -> None:
        lead = await self._lead(lead_id, lock=True)
        seen = await self._command_seen(command.command_id)
        if seen is not None:
            if seen.lead_id != lead_id or seen.kind != "scheduled":
                raise DeskError(409, "That request was already used.")
            return
        if not (self.viewer.can_manage or lead.owner_person_id == self.viewer.person_id):
            raise DeskError(403, "Only the lead's owner or a manager can set its next call.")
        if lead.revision != command.expected_revision:
            raise DeskError(409, "This lead changed. Check it and try again.")
        if not await self.db.scalar(
            select(Lead.id).where(Lead.id == lead.id, await self.older_predicate())
        ):
            raise DeskError(409, "This lead is already out of Older.")
        owner = lead.owner_person_id
        if owner is None or not await self._on_team(owner):
            if command.person_id is None:
                raise DeskError(409, "Choose who should call.")
            if not self.viewer.can_delete:
                raise DeskError(403, "Only owners and admins can choose who should call.")
            await self._require_seller(command.person_id)
            await self.require_opens(command.person_id, (lead,))
            await self._set_owner(
                lead,
                command.person_id,
                "Bring back",
                "manual",
                kind="reassigned",
                actor=self.viewer.person_id,
            )
        # The next call is still today, including in the request immediately after this one.
        at = self._day_start() + timedelta(days=1, microseconds=-1)
        await self._set_follow_up(lead, at, command.command_id)

    async def _set_follow_up(self, lead: Lead, at: datetime, command_id: UUID) -> None:
        previous = lead.next_action_at
        lead.next_action_at = at
        lead.revision += 1
        lead.updated_at = self.now
        self._event(
            lead,
            "scheduled",
            {
                "follow_up_at": at.isoformat(),
                "previous_at": previous.isoformat() if previous else None,
            },
            actor=self.viewer.person_id,
            command_id=command_id,
        )
        await self.db.flush()

    async def message(self, lead_id: UUID, command: MessageSent) -> LeadDetail:
        """A WhatsApp or SMS the seller opened with a ready message (the text isn't kept)."""
        seen = await self._command_seen(command.command_id)
        if seen is not None:
            if seen.lead_id != lead_id:
                raise DeskError(409, "That request was already used for another lead.")
            return await self.detail(lead_id)
        lead = await self._lead(lead_id, lock=True)
        if not (self.viewer.can_manage or lead.owner_person_id == self.viewer.person_id):
            raise DeskError(403, "Only the lead's owner or a manager can message this lead.")
        if lead.phone is None:
            raise DeskError(422, "Add a phone number to message this lead.")
        if command.template is not None and command.template not in TEMPLATE_KEYS:
            raise DeskError(422, "Pick one of the ready messages.")
        # The outreach limits first (v1.95): a STOP or a block refuses it.
        verdict = await outreach.enforce(self, lead, command.channel, "person")
        lead.updated_at = self.now
        # A WhatsApp or SMS from the app is contact: auto-reassign stops (reassign_guard).
        lead.first_contact_at = lead.first_contact_at or self.now
        event = self._event(
            lead,
            "message",
            {"channel": command.channel, "template": command.template, "edited": command.edited},
            actor=self.viewer.person_id,
            command_id=command.command_id,
        )
        # The touch: a wa.me or sms: link the app opened; whether it went, we can't see.
        await outreach.mirror(
            self,
            lead,
            event,
            channel=command.channel,
            content_kind="template" if command.template else "text",
            via="app_link",
            person_id=self.viewer.person_id,
            status="opened",
            template_name=command.template,
            result=verdict,
        )
        await self.db.flush()
        return await self.detail(lead.id)

    # ----- phone alerts ----------------------------------------------------------

    async def alert_text(self, lead_id: UUID) -> AlertText:
        """The words on a phone alert for one lead: who, why now, from where."""
        lead = await self._lead(lead_id)
        mine = lead.owner_person_id == self.viewer.person_id
        # An organisation's owners and admins hear of each new lead too, and whose it is
        # (owner, 26 Oct 2026, dev report #3), or that it waits for them (Wise Life, 17 Nov
        # 2026: a lead the rules gave to nobody told nobody).
        told = (
            not mine
            and self.viewer.can_manage
            and lead.stage == "new"
            and lead.next_action_at is None
        )
        if lead.stage in CLOSED_STAGES or not (mine or told):
            raise DeskError(404, "This lead isn't waiting on you.")
        name = _proper(_short(lead.name))
        source = lead.source_label or SOURCE_LABELS.get(lead.source, lead.source)
        if (named := (await self._list_names()).get(journeys.pipeline_of(lead))) is not None:
            source = named.name  # a reminder of a supplier says so
        if told:
            seller = (
                (await self._names([lead.owner_person_id])).get(lead.owner_person_id)
                if lead.owner_person_id
                else None
            )
            body = " · ".join(
                part
                for part in (
                    source,
                    lead.interest,
                    None if seller else "No owner yet: tap to assign",
                    arrived_text(lead.received_at or lead.created_at, self.now),
                )
                if part
            )
            return AlertText(
                title=(f"New lead for {seller}: {name}" if seller else f"New lead waiting: {name}")[
                    :120
                ],
                body=body[:240],
                lead_id=lead.id,
                url=f"/leads#lead={lead.id}",
                # A new lead must grab attention at once (owner, 17 Nov 2026): the app puts
                # it on its Urgent work channel, heads-up with the urgent sound.
                urgency="urgent",
            )
        from ac_platform.lead_desk import due_soon

        # A reminder of somebody who said stop says so first.
        stopped = await due_soon.said_stop(self, lead)
        no_call = await permission.no_call(self, lead)
        no_more = (
            " · ".join(
                part
                for part in ("They asked for no more messages" if stopped else None, no_call)
                if part
            )
            or None
        )
        meeting = await meeting_rows.open_meeting(self.db, self.tenant_id, lead.id)
        if meeting is not None and meeting.starts_at - self.now <= 2 * meeting_rows.REMIND_BEFORE:
            mode = meeting_rows.MODE_LABELS.get(meeting.mode, "Meeting")
            return AlertText(
                title=f"Meeting with {name} at {clock_text(meeting.starts_at)}"[:120],
                body=" · ".join(part for part in (no_more, mode, meeting.agenda, source) if part)[
                    :240
                ],
                lead_id=lead.id,
                url=f"/leads#lead={lead.id}",
                stopped=stopped,
            )
        # A task due about now speaks for itself (work-memory engine): "Call back Asha at
        # 5:30 PM", its note and place.
        task = next(iter(await task_book.TaskBook(self).open_for(lead.id)), None)
        if (
            task is not None
            and abs(task.starts_at - self.now) <= TASK_ALERT_WINDOW
            and (no_call is None or task.kind not in task_book.CALLING_KINDS)
        ):
            return AlertText(
                title=f"{task.title} at {clock_text(task.starts_at)}"[:120],
                body=" · ".join(
                    part for part in (no_more, task.note, task.location, source) if part
                )[:240],
                lead_id=lead.id,
                url=f"/leads#lead={lead.id}",
                stopped=stopped,
            )
        if lead.stage == "new" and lead.next_action_at is None:
            body = " · ".join(
                part
                for part in (
                    source,
                    lead.interest,
                    arrived_text(lead.received_at or lead.created_at, self.now),
                )
                if part
            )
            title = f"New lead: {name}"
            urgency: Literal["urgent"] | None = "urgent"
        else:
            _, why = self._why(lead, self._day_start() + timedelta(days=1))
            when = f"was {clock_text(lead.next_action_at)}" if lead.next_action_at else None
            # What the call is for (owner, 11 Dec 2026, G11: the 7 PM push had no context).
            parts = (no_more, "" if no_call is not None else why, lead.next_action_note, when)
            body = " · ".join(part for part in parts if part)
            title = (
                f"Follow-up: {name} said stop"
                if stopped
                else f"Follow-up: {name}"
                if no_call is not None
                else f"Call {name} now"
            )
            urgency = None
        return AlertText(
            title=title[:120],
            body=body[:240],
            lead_id=lead.id,
            url=f"/leads#lead={lead.id}",
            urgency=urgency,
            stopped=stopped,
        )

    async def _just_in(self) -> int:
        """New leads that came in within JUST_IN and wait for their first call: this
        seller's, or for an owner or admin, the organisation's that nobody typed in by hand."""
        mine = not self.viewer.can_manage
        return int(
            await self.db.scalar(
                select(func.count())
                .select_from(Lead)
                .where(
                    Lead.tenant_id == self.tenant_id,
                    Lead.stage == "new",
                    Lead.next_action_at.is_(None),
                    func.coalesce(Lead.assigned_at, Lead.created_at) > self.now - JUST_IN,
                    # An old lead brought in now is not new (dev report #7).
                    self.now - timedelta(days=1) < ARRIVED,
                    *await self._counted_leads(),
                    *(
                        (
                            Lead.owner_person_id == self.viewer.person_id,
                            or_(
                                Lead.created_by_person_id.is_(None),
                                Lead.created_by_person_id != self.viewer.person_id,
                            ),
                        )
                        if mine
                        else (Lead.created_by_person_id.is_(None),)
                    ),
                )
            )
            or 0
        )

    async def alert_summary(self) -> AlertText:
        """The words on a phone alert for several leads at once: new leads just in ("5 new
        leads", "40+ new leads"; an owner's count is the organisation's), else who to call
        now. Counts only: a grouped alert names nobody."""
        fresh = await self._just_in()
        ring = await self._to_ring()
        if fresh >= 2:
            owner = self.viewer.can_manage
            return AlertText(
                title=f"{MANY_NEW}+ new leads" if fresh >= MANY_NEW else f"{fresh} new leads",
                body="Your lead rules gave them out. Tap to see who has them."
                if owner
                else "Tap to open Leads."
                if ring
                else "Waiting for your first call. Tap to open Leads.",
                lead_id=None,
                url="/leads",
            )
        badge = await self.badge()
        names = (
            await self.db.scalars(
                select(Lead.name)
                .where(
                    Lead.tenant_id == self.tenant_id,
                    Lead.owner_person_id == self.viewer.person_id,
                    Lead.stage.in_(OPEN_STAGES),
                    or_(
                        Lead.next_action_at <= self.now,
                        and_(Lead.stage == "new", Lead.next_action_at.is_(None)),
                    ),
                    *ring,
                    *await self._counted_leads(),
                )
                .order_by(func.coalesce(Lead.next_action_at, Lead.created_at).desc())
                .limit(3)
            )
        ).all()
        shown = [_short(name, 30) for name in names[:2]]
        rest = badge.to_call - len(shown)
        body = ", ".join(shown) + (f" and {rest} more" if rest > 0 else "")
        count = max(badge.to_call, len(names))
        if count == 0 and ring:
            # None of them is to be called.
            return AlertText(
                title="Follow-ups are due",
                body="Open Sales XRay to see who.",
                lead_id=None,
                url="/leads",
            )
        return AlertText(
            title=f"{count} lead{'' if count == 1 else 's'} to call now",
            body=body or "Open Sales XRay to see who.",
            lead_id=None,
            url="/leads",
        )

    async def register_device(self, command: DeviceCommand) -> bool:
        """This phone gets my lead alerts in this workspace (and nobody else's)."""
        if command.platform == "ios" and apns.config() is None:
            raise DeskError(409, "Alerts on an iPhone aren't set up here yet.")
        digest = token_digest(command.token)
        me = self.viewer.person_id
        # A phone has one owner: someone else signing in on it takes its alerts over.
        await self.db.execute(
            delete(LeadDevice).where(LeadDevice.token_sha256 == digest, LeadDevice.person_id != me)
        )
        device = await self.db.scalar(
            select(LeadDevice).where(
                LeadDevice.tenant_id == self.tenant_id, LeadDevice.token_sha256 == digest
            )
        )
        if device is None:
            self.db.add(
                LeadDevice(
                    id=uuid4(),
                    tenant_id=self.tenant_id,
                    person_id=me,
                    platform=command.platform,
                    token=command.token,
                    token_sha256=digest,
                    app_version=command.app_version,
                    created_at=self.now,
                    last_seen_at=self.now,
                )
            )
        else:
            device.app_version = command.app_version
            device.last_seen_at = self.now
        await self.db.flush()
        stale = (
            await self.db.scalars(
                select(LeadDevice.id)
                .where(LeadDevice.tenant_id == self.tenant_id, LeadDevice.person_id == me)
                .order_by(LeadDevice.last_seen_at.desc())
                .offset(DEVICES_PER_PERSON)
            )
        ).all()
        if stale:
            await self.db.execute(delete(LeadDevice).where(LeadDevice.id.in_(stale)))
        return True

    async def forget_device(self, command: DeviceCommand) -> bool:
        """This phone stops getting my alerts (signed out, or alerts switched off)."""
        await self.db.execute(
            delete(LeadDevice).where(
                LeadDevice.token_sha256 == token_digest(command.token),
                LeadDevice.person_id == self.viewer.person_id,
            )
        )
        return False

    async def _may_give(self, lead: Lead) -> bool:
        """A seller may give this lead to a colleague: it is theirs and the workspace lets
        sellers reassign (owner, Wise Life, 19 Nov 2026). Owners and admins move any lead."""
        if self.viewer.can_manage or self.viewer.role not in SELLER_ROLES:
            return False
        if lead.owner_person_id != self.viewer.person_id:
            return False
        return bool((await self.settings())[1].get("sellers_reassign"))

    async def _detail_after(self, lead_id: UUID, *, given: bool) -> LeadDetail:
        """The lead after a move. A seller who just gave it away no longer has it on their
        desk, so they read it this once as a Viewer would: nothing on it is theirs to change."""
        if not given:
            return await self.detail(lead_id)
        reader = LeadDesk(
            self.db,
            replace(self.viewer, role="viewer"),
            call_mode=self.call_mode,
            sandbox=self.sandbox,
            now=self.now,
        )
        return await reader.detail(lead_id)

    async def reassign(self, lead_id: UUID, command: Reassign) -> LeadDetail:
        if not self.viewer.can_manage and self.viewer.role not in SELLER_ROLES:
            raise DeskError(403, "Only owners and admins move leads between people.")
        seen = await self._command_seen(command.command_id)
        if seen is not None:
            return await self._detail_after(seen.lead_id, given=not self.viewer.can_manage)
        lead = await self._lead(lead_id, lock=True)
        giving = not self.viewer.can_manage
        if giving and not await self._may_give(lead):
            raise DeskError(
                403,
                "Only owners and admins move leads between people here. They can let sellers "
                "give their leads to a colleague in Lead rules.",
            )
        if lead.revision != command.expected_revision:
            raise DeskError(409, "This lead changed. Check it and try again.")
        note = " ".join((command.note or "").split()) or None
        if giving and (command.person_id is None or command.reason is None):
            raise DeskError(422, "Pick who takes it and say why.")
        if command.reason == "other" and note is None:
            raise DeskError(422, "Say why in a few words.")
        if command.person_id is not None:
            await self._require_seller(command.person_id)
            if command.person_id == lead.owner_person_id:
                return await self.detail(lead.id)
            await self.require_opens(command.person_id, (lead,))
            why = f"{'Given' if giving else 'Moved'} by {self.viewer.name}"
            extra: dict[str, Any] = {}
            if command.reason is not None:
                label = REASSIGN_REASONS[command.reason]
                why += f": {label}" + (f" ({note})" if note else "")
                extra = {"reason": command.reason, "note": note}
            await self._set_owner(
                lead,
                command.person_id,
                why,
                "given" if giving else "manual",
                actor=self.viewer.person_id,
                kind="reassigned",
                command_id=command.command_id,
                extra=extra,
            )
            if giving:
                await self.db.flush()
                return await self._detail_after(lead.id, given=True)
        else:
            exclude = frozenset({lead.owner_person_id}) if lead.owner_person_id else frozenset()
            await self._allocate(
                lead,
                exclude=exclude,
                kind="reassigned",
                actor=self.viewer.person_id,
                command_id=command.command_id,
            )
        await self.db.flush()
        return await self.detail(lead.id)

    async def delete_leads(self, command: DeleteLeads, *, one: bool = False) -> LeadsDeleted:
        """Delete chosen leads for good (test, demo or junk leads), audited: deletion.py.

        One: a single lead's own Delete, which says so when the lead isn't here."""
        if not self.viewer.can_delete:
            raise DeskError(403, "Only owners and admins delete leads.")
        wanted = list(dict.fromkeys(command.lead_ids))
        found: list[UUID] = []
        before = await deletion.done_before(self.db, self.tenant_id, command.command_id)
        if before is None:
            found = await deletion.lock(self.db, self.tenant_id, wanted)
            # A twin request (a second tap, a retry) may have finished while this one waited.
            before = await deletion.done_before(self.db, self.tenant_id, command.command_id)
        if before is not None:
            return LeadsDeleted(
                deleted=int(before.payload.get("deleted", 0)),
                lead_ids=tuple(UUID(value) for value in before.payload.get("lead_ids", ())),
                not_found=int(before.payload.get("not_found", 0)),
            )
        if not found:
            if one:
                raise DeskError(404, "This lead isn't on your desk.")
            return LeadsDeleted(deleted=0, lead_ids=(), not_found=len(wanted))
        removal = await deletion.remove(self.db, self.tenant_id, found, self.now)
        present = set(found)
        lead_ids = tuple(lead_id for lead_id in wanted if lead_id in present)
        result = LeadsDeleted(
            deleted=len(lead_ids), lead_ids=lead_ids, not_found=len(wanted) - len(lead_ids)
        )
        # Ids and counts only: never a lead's name, number or words.
        await AuditRepository(self.db).append(
            tenant_id=self.tenant_id,
            actor_person_id=self.viewer.person_id,
            session_id=self.viewer.session_id,
            action=deletion.AUDIT_ACTION,
            resource_type=deletion.AUDIT_RESOURCE,
            resource_id=str(command.command_id),
            payload={
                "deleted": result.deleted,
                "lead_ids": [str(lead_id) for lead_id in lead_ids],
                "not_found": result.not_found,
                "removed": removal.removed,
                "emptied": removal.emptied,
                "kept": removal.kept,
                "retired": removal.retired,
            },
            reason="Deleted in Leads after a confirm",
            now=self.now,
        )
        return result

    async def simulation_target(self, lead_id: UUID) -> tuple[Lead, str | None, str]:
        """The lead, its test-data business (if any) and its owner's name, for a simulated call."""
        lead = await self._lead(lead_id)
        if not (self.viewer.can_manage or lead.owner_person_id == self.viewer.person_id):
            raise DeskError(403, "Only the lead's owner or a manager can call this lead.")
        if lead.owner_person_id is None:
            raise DeskError(409, "Give this lead an owner first: the call becomes theirs.")
        business = lead.payload.get("business") if isinstance(lead.payload, dict) else None
        return (
            lead,
            business if isinstance(business, str) else None,
            await self._name(lead.owner_person_id),
        )

    async def record_call(
        self,
        lead_id: UUID,
        *,
        command_id: UUID,
        submission_id: UUID | None,
        simulated: bool,
        duration_seconds: int | None,
        sample: str | None = None,
        away: bool = False,
        tracked_started_at: datetime | None = None,
    ) -> LeadDetail:
        lead = await self._lead(lead_id, lock=True)
        seen = await self._command_seen(command_id)
        if seen is not None:
            if seen.lead_id != lead.id or seen.actor_person_id != self.viewer.person_id:
                raise DeskError(409, "That call id belongs to another call.")
            return await self.detail(seen.lead_id)
        if not (self.viewer.can_manage or lead.owner_person_id == self.viewer.person_id):
            raise DeskError(403, "Only the lead's owner or a manager can call this lead.")
        lead.calls += 1
        lead.revision += 1
        call_rev = {CALL_REVISION: lead.revision}
        lead.updated_at = self.now
        # A call tap is first contact, with or without a saved result (Wise Life, 20 Nov
        # 2026: a lead called twice moved as "No call in 30 work minutes"; reassign_guard).
        lead.first_contact_at = lead.first_contact_at or self.now
        if submission_id is not None:
            lead.last_submission_id = submission_id
        event = self._event(
            lead,
            "call",
            {
                "submission_id": str(submission_id) if submission_id else None,
                "simulated": simulated,
                "duration_seconds": duration_seconds,
                "sample": sample,
                **call_rev,
                # A Call-button dial's seconds are time away from the app, never talk time.
                **({"estimated": True} if away and tracked_started_at is None else {}),
                **(
                    {
                        "via": "phone",
                        "direction": "outgoing",
                        "confirmation": "not_confirmed",
                        "app_call_id": str(command_id),
                        "duration_seconds": 0,
                    }
                    if tracked_started_at is not None
                    else {}
                ),
            },
            actor=self.viewer.person_id,
            command_id=command_id,
            at=min(tracked_started_at, self.now) if tracked_started_at else None,
        )
        # The call is a touch too (v1.95): shown on the counter, not limited by default.
        await outreach.mirror(
            self,
            lead,
            event,
            channel="call",
            content_kind="call",
            via="phone",
            provider="phone",
            person_id=self.viewer.person_id,
        )
        await self.db.flush()
        return await self.detail(lead.id)

    async def attach_recording(
        self,
        lead_id: UUID,
        *,
        command_id: UUID,
        submission_id: UUID,
        call_event_id: UUID | None = None,
        app_call: AppCallRecordingTarget | None = None,
    ) -> LeadDetail:
        """Puts an uploaded call recording on the lead; the call itself was already counted.

        With ``call_event_id`` (a call already on this lead, such as one the phone
        logged by itself) the recording joins that call in the history. The call's
        own event is never changed: this event names it, and the newest one wins.
        ``app_call`` resolves that same attachment from the call pin or provider time.
        Without a target the recording is a call of its own: a lead holds one recording per
        call, as many as it had (Rajesh, 11 Dec 2026: a dropped call captured by the
        phone, then a 30-minute call from his other number uploaded by hand). The same
        audio twice is still refused (recording_guard).
        """
        lead = await self._lead(lead_id, lock=True)
        if not (self.viewer.can_manage or lead.owner_person_id == self.viewer.person_id):
            raise DeskError(403, "Only the lead's owner or a manager can add its call recording.")
        seen = await self._command_seen(command_id)
        if seen is not None:
            if seen.lead_id != lead.id or seen.data.get("submission_id") != str(submission_id):
                raise DeskError(409, "That upload id was used for another recording.")
            return await self.detail(lead.id)
        if app_call is not None:
            call_event_id = await self._app_call_recording_target(lead.id, app_call)
        data: dict[str, Any] = {
            "submission_id": str(submission_id),
            "simulated": False,
            "recording": True,
        }
        if call_event_id is not None:
            call = await self.db.scalar(
                select(LeadEvent.id).where(
                    LeadEvent.tenant_id == self.tenant_id,
                    LeadEvent.lead_id == lead.id,
                    LeadEvent.id == call_event_id,
                    LeadEvent.kind == "call",
                )
            )
            if call is None:
                from . import merging

                # The phone was told this lead while another was merged into it, and the merge
                # was taken back since: the recording goes where its call went.
                back = await self.db.scalar(
                    select(LeadEvent).where(
                        LeadEvent.tenant_id == self.tenant_id,
                        LeadEvent.id == call_event_id,
                        LeadEvent.kind == "call",
                    )
                )
                if back is None or back.data.get(merging.MERGED_LEAD) != str(back.lead_id):
                    raise DeskError(404, "That call isn't on this lead.")
                return await self.attach_recording(
                    back.lead_id,
                    command_id=command_id,
                    submission_id=submission_id,
                    call_event_id=call_event_id,
                )
            data["for_call"] = str(call_event_id)
        # One recording, one call (Oppo CPH2835, 20 Nov 2026): audio already on another call
        # is refused here (409, the phone looks again); the same call again changes nothing.
        if await recording_guard.already_here(self, lead.id, submission_id, call_event_id):
            return await self.detail(lead.id)
        lead.last_submission_id = submission_id
        lead.revision += 1
        data[CALL_REVISION] = lead.revision
        lead.updated_at = self.now
        self._event(lead, "call", data, actor=self.viewer.person_id, command_id=command_id)
        await self.db.flush()
        return await self.detail(lead.id)

    async def _app_call_recording_target(
        self, lead_id: UUID, target: AppCallRecordingTarget
    ) -> UUID:
        from .call_evidence import call_started_at, project_events

        calls = select(LeadEvent).where(
            LeadEvent.tenant_id == self.tenant_id,
            LeadEvent.lead_id == lead_id,
            LeadEvent.actor_person_id == self.viewer.person_id,
            LeadEvent.kind == "call",
        )
        if target.app_call_id is not None:
            pinned = await self.db.scalar(
                calls.where(LeadEvent.data["app_call_id"].as_string() == str(target.app_call_id))
            )
            if pinned is not None:
                if str(pinned.id) in await self._private_calls(lead_id=lead_id):
                    raise DeskError(409, "This call is private.")
                return pinned.id
            claimed = await self._command_seen(target.app_call_id)
            if claimed is not None:
                raise DeskError(409, "This recording belongs to another call.")

        # Provider evidence can move a tracked call's projected start by up to two minutes.
        # Search that extra range, then use the measured start for the 90-second match.
        window = timedelta(seconds=90)
        start = target.started_at
        nearby = (
            await self.db.scalars(
                calls.where(
                    LeadEvent.created_at >= start - window - DIAL_MATCH,
                    LeadEvent.created_at <= start + window + DIAL_MATCH,
                )
            )
        ).all()
        candidates = [
            event
            for event in nearby
            if not (event.data.get("recording") or event.data.get("simulated"))
            and not (target.app_call_id and event.data.get("app_call_id"))
            and event.data.get("direction") in {None, "outgoing"}
        ]
        evidence = await project_events(self.db, self.tenant_id, candidates)
        matches = [
            event
            for event in candidates
            if (measured := evidence[event.id]).get("confirmation") == "call_log"
            and call_seconds(measured) > 0
            and abs(call_started_at(measured, event.created_at) - start) <= window
        ]
        if len(matches) > 1:
            raise DeskError(
                409, "More than one call matches this recording. Open the right call to attach it."
            )
        if not matches:
            raise DeskError(
                409, "The phone's call hasn't synced yet. Try again after it appears on the lead."
            )
        if str(matches[0].id) in await self._private_calls(lead_id=lead_id):
            raise DeskError(409, "This call is private.")
        return matches[0].id

    # ----- calls the phone logged by itself (UX study item 5) -----------------------

    async def _only_call_writes(self, lead: Lead, expected: int) -> bool:
        """True when every revision after ``expected`` was made by the call machinery (a call
        tap, a recording found or attached), never by a person: the after-call sheet saved
        over them loses nothing (Dipak, 10 Dec 2026: 5 saves refused with "This lead changed
        while you were on it" while his own calls were being logged). A call's own lead fill
        (call_data: name, company, city or interest) and the one-tap undo of one count too:
        the sheet never sets those columns (owner, 11 Dec 2026: the after-call screen waits
        for the call's facts while the sheet is open). A call's commitments make tasks and
        set the next call without a new revision, so they never stop the sheet."""
        if not 0 <= expected < lead.revision or lead.revision - expected > 20:
            return False
        made = (
            await self.db.scalars(
                select(LeadEvent.data[CALL_REVISION].as_integer()).where(
                    LeadEvent.tenant_id == self.tenant_id,
                    LeadEvent.lead_id == lead.id,
                    LeadEvent.kind.in_(("call", "edited")),
                    LeadEvent.data[CALL_REVISION].as_integer() > expected,
                )
            )
        ).all()
        return set(made) == set(range(expected + 1, lead.revision + 1))

    async def recording_call(self, command: RecordingCall) -> PhoneLogged:
        """Revalidate a recording number against exactly one call-authorised lead in this workspace.

        No direction is inferred from audio. Replays return the same call event.
        """
        from ac_platform.call_ai.capture_health import recording_found

        _, config = await self.settings()
        phone = normalise_phone(
            command.number, default_country=str(config.get("default_country") or "91")
        )
        country = str(config.get("default_country") or "91")
        start = command.started_at
        if phone is None or not self.now - RECORDING_CALL_WITHIN <= start <= self.now:
            raise DeskError(422, "This recording's number or time cannot be matched.")
        # A call with one of my leads uploads at any hour (owner via the Mac orchestrator,
        # 25 Nov 2026, SX-AUTOUPLOAD: "Calls to/from a LEAD upload at ANY hour. Work hours only
        # filter non-lead calls"); a 19:15 lead call was refused as outside work hours on launch
        # day. Non-lead numbers are refused below.
        named = (await self.number_leads({phone}, country, own=True, lock=True)).get(phone)
        if named is None:
            raise DeskError(409, "This number must match exactly one of your leads.")
        lead, since = named
        # Its own words: the phone tells the seller this one (simulation lab, 2 Nov 2026).
        if start < since:
            raise DeskError(409, "This call was made before this lead was added.")
        private = await self._private_calls(lead_id=lead.id)
        seen = await self._command_seen(command.command_id)
        if seen is not None:
            if str(seen.id) in private:
                raise DeskError(409, "This call is private.")
            if (
                seen.kind != "call"
                or seen.lead_id != lead.id
                or seen.actor_person_id != self.viewer.person_id
            ):
                raise DeskError(409, "This recording belongs to another call.")
            await recording_found(self, seen.id, lead.id)
            return PhoneLogged(
                log_id=str(command.command_id),
                lead_id=lead.id,
                event_id=seen.id,
                lead_name=lead.name,
                connected=True,
            )
        # Reuse a call already logged by this seller at the recording's start.
        candidates = (
            await self.db.scalars(
                select(LeadEvent).where(
                    LeadEvent.tenant_id == self.tenant_id,
                    LeadEvent.lead_id == lead.id,
                    LeadEvent.actor_person_id == self.viewer.person_id,
                    LeadEvent.kind == "call",
                    LeadEvent.created_at >= start - timedelta(seconds=90),
                    LeadEvent.created_at
                    <= start + timedelta(seconds=command.duration_seconds + 90),
                )
            )
        ).all()
        calls = [
            event
            for event in candidates
            if isinstance(event.data, dict)
            and not event.data.get("recording")
            and not event.data.get("simulated")
            and (
                abs((event.created_at - start).total_seconds()) <= 90
                or abs((event.created_at - start).total_seconds() - command.duration_seconds) <= 90
            )
        ]
        if any(str(event.id) in private for event in calls):
            raise DeskError(409, "This call is private.")
        calls = _recording_candidates(calls, start)
        if len(calls) > 1:
            raise DeskError(409, "Choose which call this recording belongs to.")
        if calls:
            event = calls[0]
        else:
            from . import merging

            lead.calls += 1
            lead.revision += 1
            lead.updated_at = self.now
            came_with = await merging.came_with(self, {phone: lead})
            event = self._event(
                lead,
                "call",
                {
                    "via": "dialler_recording",
                    "duration_seconds": command.duration_seconds,
                    "connected": True,
                    CALL_REVISION: lead.revision,
                    **merging.mark(came_with.get(phone)),
                },
                actor=self.viewer.person_id,
                command_id=command.command_id,
                at=start,
            )
            await self.db.flush()
        await recording_found(self, event.id, lead.id)
        return PhoneLogged(
            log_id=str(command.command_id),
            lead_id=lead.id,
            event_id=event.id,
            lead_name=lead.name,
            connected=True,
        )

    async def phone_book(self) -> PhoneBook:
        """The numbers of the leads I can see, newest first: my phone logs calls with these only."""
        leads = (
            await self.db.execute(
                select(Lead.phone, Lead.payload)
                .where(self._visible())
                .order_by(Lead.updated_at.desc())
                .limit(PHONE_BOOK_LIMIT)
            )
        ).all()
        country = str((await self.settings())[1].get("default_country") or "91")
        numbers = [
            number
            for lead in leads
            for number in contact_numbers(lead.phone, lead.payload, default_country=country)
        ]
        # No hours for the phone's call-history filter: every installed app sends its lead calls
        # at any hour (25 Nov 2026, SX-AUTOUPLOAD); the team's hours only keep non-lead calls out
        # of "Save as lead?" (offer_hours).
        return PhoneBook(
            work_hours=None,
            offer_hours=hours_view(work_hours.parse((await self.settings())[1]), self.now),
            person_id=self.viewer.person_id,
            tenant_id=self.tenant_id,
            organisation_workspace=True,
            numbers=tuple(dict.fromkeys(numbers))[:PHONE_BOOK_LIMIT],
            generated_at=self.now,
        )

    async def log_phone_calls(self, command: PhoneLog) -> PhoneLogResult:
        """Puts the work calls my phone logged by itself on their leads' history.

        Each call-history row is logged once, at the time the call was made: its
        command id comes from this person, this phone, the row and its time. A
        call the app's own after-call sheet already logged is not counted twice.
        The stage and the next call stay as they are; only the seller's own
        answer changes those. Every row is taken however old it is (owner, 20 Nov 2026:
        "every call, everything needs to be there"), first read (``backfill``) or not, up to
        PHONE_LOG_MAX_DAYS back; a row from before its lead existed stays off the lead. A call
        with a lead counts at any hour (owner via the Mac orchestrator, 25 Nov 2026, SX-AUTOUPLOAD:
        "Calls to/from a LEAD upload at ANY hour"); only lead numbers ever reach here.
        """
        from . import call_evidence, merging

        tracked = [call for call in command.calls if call.app_call_id is not None]
        if tracked:
            tracked_refs: list[tuple[PhoneLogged, bool]] = []
            accepted: list[str] = []
            accepted_pins: list[UUID] = []
            refused = 0
            # A stale/reassigned lead stays pending on the device, while other calls
            # in the batch continue. Lock ordering also avoids crossed-batch deadlocks.
            for call in sorted(tracked, key=lambda item: str(item.lead_id)):
                try:
                    tracked_refs.append(await call_evidence.ingest(self, command.device_id, call))
                    accepted.append(call.log_id)
                    if call.app_call_id is not None:
                        accepted_pins.append(call.app_call_id)
                except DeskError as error:
                    if error.status not in {403, 404, 409}:
                        raise
                    refused += 1
            legacy = command.model_copy(
                update={"calls": tuple(call for call in command.calls if call.app_call_id is None)}
            )
            rest = await self.log_phone_calls(legacy)
            return rest.model_copy(
                update={
                    "logged": rest.logged + sum(created for _, created in tracked_refs),
                    "already": rest.already + sum(not created for _, created in tracked_refs),
                    "calls": rest.calls + tuple(ref for ref, _ in tracked_refs),
                    "timed": rest.timed + tuple(accepted),
                    "tracked_ids": rest.tracked_ids + tuple(accepted_pins),
                    "skipped": rest.skipped + refused,
                }
            )
        _, config = await self.settings()
        country = str(config.get("default_country") or "91")
        oldest = self.now - timedelta(days=PHONE_LOG_MAX_DAYS)
        newest = self.now + timedelta(minutes=5)
        wanted: dict[UUID, tuple[PhoneLogCall, str]] = {}
        dialled: list[tuple[Lead, LeadEvent]] = []
        skipped = already = 0
        for call in command.calls:
            phone = normalise_phone(call.number, default_country=country)
            if phone is None or not oldest <= call.started_at <= newest:
                skipped += 1
                continue
            key = uuid5(
                PHONE_LOG_NAMESPACE,
                f"{self.tenant_id}:{self.viewer.person_id}:{command.device_id}:"
                f"{call.log_id}:{int(call.started_at.timestamp())}",
            )
            if key in wanted:
                already += 1
                continue
            wanted[key] = (call, phone)
        if not wanted:
            await self._phone_seen(command.device_id)
            return PhoneLogResult(logged=0, already=already, skipped=skipped)
        refs: list[PhoneLogged] = []
        # The app's own dials' rows that timed a dial: the phone stops sending them.
        timed_logs: list[str] = []
        seen: set[UUID] = set()
        for key, event_id, lead_id, data in (
            await self.db.execute(
                select(LeadEvent.command_id, LeadEvent.id, LeadEvent.lead_id, LeadEvent.data).where(
                    LeadEvent.tenant_id == self.tenant_id,
                    LeadEvent.command_id.in_(list(wanted)),
                )
            )
        ).all():
            seen.add(key)
            if isinstance(data, dict) and data.get(TIMED_CALL):
                timed_logs.append(wanted[key][0].log_id)
            # Sent again (after a dropped answer): the phone still learns which call it is.
            if isinstance(data, dict) and data.get("via") == "phone":
                # OEMs may first publish a zero-length row, then fill its talk duration.
                # Replayed provider ids enrich that same call without rewriting it. One whose
                # lead is a colleague's by now (given away, or merged into theirs) is logged
                # already, and the rest of the batch goes on.
                try:
                    seen_lead = await self._lead(lead_id, lock=True)
                except DeskError:
                    continue
                reading = call_evidence.values(wanted[key][0])
                if any(data.get(name) != value for name, value in reading.items()):
                    await call_evidence.append_evidence(
                        self, seen_lead, event_id, command.device_id, reading
                    )
                refs.append(
                    PhoneLogged(
                        log_id=wanted[key][0].log_id,
                        lead_id=lead_id,
                        event_id=event_id,
                        connected=reading["connected"] is True,
                    )
                )
        already += len(seen)
        fresh = sorted(
            ((key, call, phone) for key, (call, phone) in wanted.items() if key not in seen),
            key=lambda item: item[1].started_at,
        )
        phones = {phone for _, _, phone in fresh}
        named = await self.number_leads(phones, country, lock=True) if phones else {}
        leads = {phone: lead for phone, (lead, _) in named.items()}
        # A number its lead has from a merge: the call notes the merged lead (merging.py).
        came_with = await merging.came_with(self, leads) if leads else {}
        in_app: dict[UUID, list[tuple[datetime, UUID, dict[str, Any]]]] = {}
        if leads:
            starts = [call.started_at for _, call, _ in fresh]
            rows = (
                await self.db.execute(
                    select(
                        LeadEvent.lead_id, LeadEvent.created_at, LeadEvent.data, LeadEvent.id
                    ).where(
                        LeadEvent.tenant_id == self.tenant_id,
                        LeadEvent.lead_id.in_([lead.id for lead in leads.values()]),
                        LeadEvent.actor_person_id == self.viewer.person_id,
                        LeadEvent.kind == "call",
                        LeadEvent.created_at >= min(starts) - IN_APP_BEFORE,
                        LeadEvent.created_at
                        <= max(starts) + timedelta(seconds=14400) + IN_APP_AFTER,
                    )
                )
            ).all()
            for lead_id, at, data, event_id in rows:
                if isinstance(data, dict) and not (
                    data.get("via") == "phone" or data.get("recording") or data.get("simulated")
                ):
                    in_app.setdefault(lead_id, []).append((at, event_id, data))
        resolved_dials = set(
            await self._call_timings(
                [event_id for rows in in_app.values() for _, event_id, _ in rows]
            )
        )
        # The same call already logged from another of my phones (a reinstall or a second
        # device sends the same history under a new device id) or from another row of this
        # one: same lead, same start second, direction and length. It is one call, never two
        # (WL-SX-ACTIVITY, 23 Nov 2026: a phone's calls were stored twice, same second).
        logged_at: dict[tuple[UUID, int, str, int], UUID] = {}
        if leads and fresh:
            starts = [min(call.started_at, self.now) for _, call, _ in fresh]
            for event_id, lead_id, at, data in (
                await self.db.execute(
                    select(
                        LeadEvent.id, LeadEvent.lead_id, LeadEvent.created_at, LeadEvent.data
                    ).where(
                        LeadEvent.tenant_id == self.tenant_id,
                        LeadEvent.lead_id.in_([lead.id for lead in leads.values()]),
                        LeadEvent.actor_person_id == self.viewer.person_id,
                        LeadEvent.kind == "call",
                        LeadEvent.data["via"].as_string() == "phone",
                        LeadEvent.created_at >= min(starts) - timedelta(seconds=1),
                        LeadEvent.created_at <= max(starts) + timedelta(seconds=1),
                    )
                )
            ).all():
                if isinstance(data, dict):
                    logged_at[_same_call(lead_id, at, data)] = event_id
        # Log calls that are the app's own dials: the phone's seconds go beside the dial.
        timing: list[tuple[UUID, PhoneLogCall, Lead, UUID]] = []
        claimed: set[UUID] = set()
        logged = 0
        for key, call, phone in fresh:
            lead = leads.get(phone)
            start = call.started_at
            # No lead of mine has this number, or the call was long before they were a lead.
            if lead is None or start < named[phone][1] - timedelta(hours=1):
                skipped += 1
                continue
            # A SAF-only scan may already have registered this conversation before call-log sync.
            recorded = (
                await self.db.scalars(
                    select(LeadEvent)
                    .where(
                        LeadEvent.tenant_id == self.tenant_id,
                        LeadEvent.lead_id == lead.id,
                        LeadEvent.actor_person_id == self.viewer.person_id,
                        LeadEvent.kind == "call",
                        LeadEvent.data["via"].as_string() == "dialler_recording",
                        LeadEvent.created_at >= start - timedelta(seconds=90),
                        LeadEvent.created_at <= start + timedelta(seconds=90),
                    )
                    .limit(2)
                )
            ).all()
            if len(recorded) == 1:
                refs.append(
                    PhoneLogged(
                        log_id=call.log_id, lead_id=lead.id, event_id=recorded[0].id, connected=True
                    )
                )
                already += 1
                continue
            # The app's own dial, as the phone says (3 Nov 2026): its row times the first
            # untimed dial made since the call began, however late the seller came back
            # to the app to log it; it is never a call of its own.
            candidates = [
                (at, event_id, data)
                for at, event_id, data in in_app.get(lead.id, ())
                if abs(dial_start(at, data) - start) <= DIAL_MATCH
            ]
            eligible = [
                (at, event_id, data)
                for at, event_id, data in candidates
                if str(event_id) not in resolved_dials and event_id not in claimed
            ]
            if call.direction == "outgoing" and len(eligible) == 1:
                dial = eligible[0][1]
                claimed.add(dial)
                already += 1
                timing.append((key, call, lead, dial))
                timed_logs.append(call.log_id)
                continue
            if call.direction == "outgoing" and len(eligible) > 1:
                skipped += 1  # Ambiguous: keep it pending rather than swallow or guess.
                continue
            if call.in_app and not candidates:
                skipped += 1  # An old app's browser dial has not arrived yet; keep its retry.
                continue
            # Every nearby dial was already bound: this is a separate phone call.
            talked = call.duration_seconds > 0 and call.direction in {"outgoing", "incoming"}
            twin = _same_call(
                lead.id,
                min(start, self.now),
                {"direction": call.direction, "duration_seconds": call.duration_seconds},
            )
            if (logged_before := logged_at.get(twin)) is not None:
                already += 1
                refs.append(
                    PhoneLogged(
                        log_id=call.log_id,
                        lead_id=lead.id,
                        event_id=logged_before,
                        connected=talked,
                    )
                )
                continue
            if call.direction == "outgoing" or talked:
                lead.calls += 1
                contact = max(start, lead.created_at)
                lead.last_contact_at = max(lead.last_contact_at or contact, contact)
                lead.first_contact_at = min(lead.first_contact_at or contact, contact)
                lead.updated_at = self.now
            event = self._event(
                lead,
                "call",
                {
                    "via": "phone",
                    "direction": call.direction,
                    "duration_seconds": call.duration_seconds,
                    "connected": talked,
                    **call_evidence.values(call),
                    "device_id": str(command.device_id),
                    **merging.mark(came_with.get(phone)),
                },
                actor=self.viewer.person_id,
                command_id=key,
                at=min(start, self.now),
            )
            logged_at[twin] = event.id
            refs.append(
                PhoneLogged(
                    log_id=call.log_id, lead_id=lead.id, event_id=event.id, connected=talked
                )
            )
            if call.direction == "outgoing":
                dialled.append((lead, event))
            logged += 1
        # Calls out are touches too (v1.95): on the counter, not limited by default.
        await outreach.phone_calls(self, dialled)
        if timing:
            per_dial: dict[UUID, list[tuple[UUID, PhoneLogCall, Lead]]] = {}
            for key, call, lead, dial in timing:
                per_dial.setdefault(dial, []).append((key, call, lead))
            timed = await self._call_timings(list(per_dial))
            for dial, matched in per_dial.items():
                # Two log calls for one dial, or a dial already timed: none is attached.
                if len(matched) != 1 or str(dial) in timed:
                    continue
                key, call, lead = matched[0]
                self._event(
                    lead,
                    "edited",
                    {
                        "changed": ["call_timing"],
                        TIMED_CALL: str(dial),
                        call_evidence.EVIDENCE: str(dial),
                        **call_evidence.values(call),
                        "device_id": str(command.device_id),
                        **merging.mark(came_with.get(wanted[key][1])),
                    },
                    actor=self.viewer.person_id,
                    command_id=key,
                )
        try:
            await self.db.flush()
        except IntegrityError:
            raise DeskError(409, "These calls are being logged already. Try again.") from None
        await self._phone_seen(command.device_id)
        return PhoneLogResult(
            logged=logged,
            already=already,
            skipped=skipped,
            calls=tuple(refs),
            timed=tuple(timed_logs),
        )

    async def fill_call_outcomes(self, command: CallOutcomes) -> CallOutcomesResult:
        """Fills my own Call-button dials that have no outcome from what my phone kept of each
        call: its recording's lead number, start and length, up to OUTCOME_FILL_DAYS back
        (owner via the orchestrator, 2 Nov 2026). Fill only: a recording with no dial of mine
        adds nothing, and the dial itself never changes. Its seconds go beside it as the call
        log's do (TIMED_CALL), once per dial; a recording sent again is known by its key.
        """
        from . import merging

        _, config = await self.settings()
        country = str(config.get("default_country") or "91")
        oldest = self.now - timedelta(days=OUTCOME_FILL_DAYS)
        newest = self.now + timedelta(minutes=5)
        wanted: dict[UUID, tuple[CallOutcome, str]] = {}
        unmatched = already = 0
        for call in command.calls:
            phone = normalise_phone(call.number, default_country=country)
            if phone is None or not oldest <= call.started_at <= newest:
                unmatched += 1
                continue
            key = uuid5(
                OUTCOME_NAMESPACE,
                f"{self.tenant_id}:{self.viewer.person_id}:{command.device_id}:{call.key}",
            )
            if key in wanted:
                already += 1
                continue
            wanted[key] = (call, phone)
        refs: list[FilledCall] = []
        for key, lead_id, data in (
            await self.db.execute(
                select(LeadEvent.command_id, LeadEvent.lead_id, LeadEvent.data).where(
                    LeadEvent.tenant_id == self.tenant_id,
                    LeadEvent.command_id.in_(list(wanted)),
                )
            )
        ).all():
            call, _ = wanted.pop(key)
            already += 1
            # Sent again (after a dropped answer): the phone still learns which dial it is.
            dial = self._uuid(data.get(TIMED_CALL)) if isinstance(data, dict) else None
            if dial is not None:
                refs.append(FilledCall(key=call.key, lead_id=lead_id, event_id=dial))
        phones = {phone for _, phone in wanted.values()}
        named = await self.number_leads(phones, country) if phones else {}
        leads = {phone: lead for phone, (lead, _) in named.items()}
        came_with = await merging.came_with(self, leads) if leads else {}
        dials: dict[UUID, list[tuple[datetime, UUID, dict[str, Any]]]] = {}
        if leads and wanted:
            starts = [call.started_at for call, _ in wanted.values()]
            for lead_id, at, data, event_id in (
                await self.db.execute(
                    select(
                        LeadEvent.lead_id, LeadEvent.created_at, LeadEvent.data, LeadEvent.id
                    ).where(
                        LeadEvent.tenant_id == self.tenant_id,
                        LeadEvent.lead_id.in_([lead.id for lead in leads.values()]),
                        LeadEvent.actor_person_id == self.viewer.person_id,
                        LeadEvent.kind == "call",
                        LeadEvent.created_at >= min(starts) - DIAL_MATCH,
                        LeadEvent.created_at
                        <= max(starts) + timedelta(seconds=14400) + IN_APP_AFTER,
                    )
                )
            ).all():
                if isinstance(data, dict) and is_dial(data):
                    dials.setdefault(lead_id, []).append((at, event_id, data))
        per_dial: dict[UUID, list[tuple[UUID, CallOutcome, Lead]]] = {}
        for key, (call, phone) in wanted.items():
            lead = leads.get(phone)
            dial = dial_for(call.started_at, dials.get(lead.id, ())) if lead else None
            if lead is None or dial is None:
                unmatched += 1
                continue
            per_dial.setdefault(dial, []).append((key, call, lead))
        timed = await self._call_timings(list(per_dial))
        filled = 0
        for dial, matched in per_dial.items():
            # Two recordings for one dial: neither is its outcome.
            if len(matched) != 1:
                unmatched += len(matched)
                continue
            key, call, lead = matched[0]
            refs.append(FilledCall(key=call.key, lead_id=lead.id, event_id=dial))
            if str(dial) in timed:
                already += 1
                continue
            self._event(
                lead,
                "edited",
                {
                    "changed": ["call_timing"],
                    TIMED_CALL: str(dial),
                    "duration_seconds": call.duration_seconds,
                    "device_id": str(command.device_id),
                    "source": command.source,
                    **merging.mark(came_with.get(wanted[key][1])),
                },
                actor=self.viewer.person_id,
                command_id=key,
            )
            filled += 1
        try:
            await self.db.flush()
        except IntegrityError:
            raise DeskError(409, "These calls are being filled in already. Try again.") from None
        return CallOutcomesResult(
            filled=filled, already=already, unmatched=unmatched, calls=tuple(refs)
        )

    async def _call_timings(
        self, event_ids: list[UUID], *, recorded: set[str] | None = None
    ) -> dict[str, int]:
        """The phone's own seconds for Call-button dials its call log matched later, by the
        dial's id: the first marker beside each dial (``TIMED_CALL``). ``recorded`` gathers
        the dials whose first marker came from the phone's recording (source "recording")."""
        ids = sorted({str(event_id) for event_id in event_ids})
        found: dict[str, int] = {}
        for at in range(0, len(ids), 1000):
            markers = await self.db.scalars(
                select(LeadEvent.data)
                .where(
                    LeadEvent.tenant_id == self.tenant_id,
                    LeadEvent.kind == "edited",
                    LeadEvent.data[TIMED_CALL].as_string().in_(ids[at : at + 1000]),
                )
                .order_by(LeadEvent.created_at)
            )
            for data in markers.all():
                seconds = data.get("duration_seconds") if isinstance(data, dict) else None
                if isinstance(seconds, int) and str(data[TIMED_CALL]) not in found:
                    found[str(data[TIMED_CALL])] = max(0, seconds)
                    if recorded is not None and data.get("source") == "recording":
                        recorded.add(str(data[TIMED_CALL]))
        return found

    async def _private_calls(
        self,
        since: datetime | None = None,
        *,
        lead_id: UUID | None = None,
    ) -> frozenset[str]:
        """Ids of the calls their sellers took out of the counts (call_marks.py; the newest
        marker wins): private, never placed or made by mistake.

        A marker always comes after its call, so markers since ``since`` cover the
        calls since then.
        """
        said = await call_marks.read(
            self.db,
            self.tenant_id,
            since=since,
            lead_ids=None if lead_id is None else (lead_id,),
        )
        return frozenset(said)

    async def set_call_privacy(self, event_id: UUID, command: CallPrivacy) -> LeadDetail:
        """The seller hides a call their phone logged from everyone else, or shows it again;
        or says their own Call-button dial was never placed (``reason`` "not_placed": a
        back-out from the dialler, on a phone whose call history can't say so).

        Nothing is removed: a marker is added, the call stays on the lead's history
        for its seller, and it leaves every count, report and Finish line while marked,
        so Attempted counts calls only (the orchestrator's honest numbers, 3 Nov 2026).
        """
        seen = await self._command_seen(command.command_id)
        if seen is not None:
            return await self.detail(seen.lead_id)
        event = await self.db.scalar(
            select(LeadEvent).where(
                LeadEvent.tenant_id == self.tenant_id,
                LeadEvent.id == event_id,
                LeadEvent.kind == "call",
            )
        )
        if event is None or event.actor_person_id != self.viewer.person_id:
            raise DeskError(404, "Only your own calls from your phone can be made private.")
        if command.reason == "not_placed":
            # Only a Call-button dial the phone's call history hasn't timed (its seconds
            # sit in a marker beside it): a call the phone logged was placed, whatever
            # the seller taps (honest numbers).
            if (
                not is_dial(event.data)
                or PHONE_SECONDS in event.data
                or str(event.id) in await self._call_timings([event.id])
            ):
                raise DeskError(409, "Your phone logged this call, so it was placed.")
        elif command.reason == "mistake":
            # It is set right after the call (call_mistake); here it is only taken back.
            if command.private:
                raise DeskError(422, "Say it on the call's own question.")
        elif event.data.get("via") not in {"phone", "dialler_recording"}:
            raise DeskError(404, "Only your own calls from your phone can be made private.")
        lead = await self._lead(event.lead_id, lock=True)
        said = (await call_marks.read(self.db, self.tenant_id, lead_ids=(lead.id,))).get(
            str(event.id)
        )
        if said == call_marks.MISTAKE and command.private:
            # Counted per seller: it can be taken back, never tucked away.
            raise DeskError(409, "This call is marked as called by mistake. Undo that first.")
        if (said is not None) != command.private:
            await self._mark_call(
                lead,
                event,
                (command.reason or call_marks.PRIVATE) if command.private else None,
                undoing=said,
                reason=command.reason,
                command_id=command.command_id,
            )
        return await self.detail(lead.id)

    async def call_mistake(self, lead_id: UUID, command: CallMistake) -> LeadDetail:
        """Called by mistake (owner and Dipak, 19 Dec 2026: a seller dialled a lead, cut it
        at once to look at the lead first, and had only wrong answers to pick from). The
        newest call this seller placed to the lead leaves the tries, counts and rates; the
        lead's stage, follow-up and owner stay as they are. Its line stays on the history
        and the Calls report counts it for its seller."""
        seen = await self._command_seen(command.command_id)
        if seen is not None:
            return await self.detail(seen.lead_id)
        lead = await self._lead(lead_id, lock=True)
        event = await self._call_just_placed(lead, command)
        if event is None:
            # The phone's own report hasn't arrived: logged first, as a saved answer does.
            await self.record_call(
                lead.id,
                command_id=command.app_call_id or uuid5(command.command_id, "call"),
                submission_id=None,
                simulated=False,
                duration_seconds=0,
                away=True,
                tracked_started_at=command.started_at if command.app_call_id else None,
            )
            event = await self._call_just_placed(lead, command)
        if event is None:
            raise DeskError(409, "This call hasn't reached Sales XRay yet. Try again.")
        said = (await call_marks.read(self.db, self.tenant_id, lead_ids=(lead.id,))).get(
            str(event.id)
        )
        if said != call_marks.MISTAKE:
            await self._mark_call(
                lead,
                event,
                call_marks.MISTAKE,
                undoing=said,
                reason=call_marks.MISTAKE,
                command_id=command.command_id,
            )
        return await self.detail(lead.id)

    async def _call_just_placed(self, lead: Lead, command: CallMistake) -> LeadEvent | None:
        """The viewer's own call to this lead that ``command`` means: the phone's id for it,
        else the one logged nearest to when it started (a tap that waited for the internet
        means its own call, not one made since), or their newest in the last three hours."""
        mine = select(LeadEvent).where(
            LeadEvent.tenant_id == self.tenant_id,
            LeadEvent.lead_id == lead.id,
            LeadEvent.actor_person_id == self.viewer.person_id,
            LeadEvent.kind == "call",
        )
        if command.app_call_id is not None:
            named: LeadEvent | None = await self.db.scalar(
                mine.where(
                    or_(
                        LeadEvent.data["app_call_id"].as_string() == str(command.app_call_id),
                        LeadEvent.command_id == command.app_call_id,
                    )
                )
            )
            return named
        since = (
            command.started_at - DIAL_MATCH
            if command.started_at is not None
            else self.now - timedelta(hours=3)
        )
        recent = await self.db.scalars(
            mine.where(LeadEvent.created_at >= since)
            .order_by(LeadEvent.created_at.desc(), LeadEvent.id.desc())
            .limit(20)
        )
        slips = await call_marks.mistakes(self.db, self.tenant_id, lead_ids=(lead.id,))
        calls = [
            event
            for event in recent.all()
            if (is_dial(event.data) or event.data.get("via") == "phone")
            and event.data.get("direction") in {None, "outgoing"}
            and str(event.id) not in slips
        ]
        began = command.started_at
        if began is not None:
            return min(calls, key=lambda event: abs(event.created_at - began), default=None)
        return calls[0] if calls else None

    async def _mark_call(
        self,
        lead: Lead,
        event: LeadEvent,
        said: str | None,
        *,
        undoing: str | None,
        reason: str | None,
        command_id: UUID,
    ) -> None:
        """Adds the marker, and gives the lead back what the call counted for."""
        # A dial counted on the lead when it was logged (record_call), so it gives
        # its count back as it leaves, and takes it again if shown.
        if (said is None) != (undoing is None) and (
            counted_phone_call(event.data) or is_dial(event.data)
        ):
            lead.calls = max(0, lead.calls + (1 if said is None else -1))
        contact: dict[str, str] = {}
        if said == call_marks.MISTAKE:
            contact = await self._uncontact(lead, event)
            await outreach.call_counts(self, event.id, False)
        elif undoing == call_marks.MISTAKE:
            await self._recontact(lead, event)
            await outreach.call_counts(self, event.id, True)
        lead.updated_at = self.now
        self._event(
            lead,
            "edited",
            {
                "changed": [PRIVATE_CALL],
                PRIVATE_CALL: str(event.id),
                "private": said is not None,
                **({"reason": reason} if reason else {}),
                **contact,
            },
            actor=self.viewer.person_id,
            command_id=command_id,
        )
        await self.db.flush()

    async def _uncontact(self, lead: Lead, event: LeadEvent) -> dict[str, str]:
        """A call made by mistake reached nobody: the lead's first and last contact go back
        to what its other history says. Returns what they were, for the Undo."""
        from .call_evidence import call_started_at, project_events
        from .journey.engine import not_undone

        data = (await project_events(self.db, self.tenant_id, [event]))[event.id]
        began = min(event.created_at, call_started_at(data, event.created_at)) - DIAL_MATCH
        marked = set(await call_marks.read(self.db, self.tenant_id, lead_ids=(lead.id,)))
        others = [
            row
            for row in (
                await self.db.scalars(
                    select(LeadEvent).where(
                        LeadEvent.tenant_id == self.tenant_id,
                        LeadEvent.lead_id == lead.id,
                        LeadEvent.id != event.id,
                        LeadEvent.kind.in_(("call", "result", "message", "email", "note")),
                        LeadEvent.actor_person_id.is_not(None),
                        not_undone(),
                    )
                )
            ).all()
            if str(row.id) not in marked
            # Their own missed call is no contact (``reached``: a call out, or one taken).
            and (row.kind != "call" or reached(row.kind, row.data))
            and row.data.get("for_call") != str(event.id)
            and not row.data.get("failed")
            and (row.kind != "note" or row.actor_person_id == lead.owner_person_id)
        ]
        was: dict[str, str] = {}
        if lead.first_contact_at is not None and lead.first_contact_at >= began:
            was["first_contact_at"] = lead.first_contact_at.isoformat()
            lead.first_contact_at = min(
                (row.created_at for row in others if row.created_at >= began), default=None
            )
        if lead.last_contact_at is not None and lead.last_contact_at >= began:
            was["last_contact_at"] = lead.last_contact_at.isoformat()
            lead.last_contact_at = max(
                (row.created_at for row in others if row.kind in {"call", "result"}), default=None
            )
        return was

    async def _recontact(self, lead: Lead, event: LeadEvent) -> None:
        """Its Undo: the contact the mistake took away is there again."""
        was = await self.db.scalar(
            select(LeadEvent.data)
            .where(
                LeadEvent.tenant_id == self.tenant_id,
                LeadEvent.lead_id == lead.id,
                LeadEvent.kind == "edited",
                LeadEvent.data[PRIVATE_CALL].as_string() == str(event.id),
                LeadEvent.data["reason"].as_string() == call_marks.MISTAKE,
                LeadEvent.data["private"].as_boolean().is_(True),
            )
            .order_by(LeadEvent.created_at.desc())
            .limit(1)
        )
        if not isinstance(was, dict):
            return
        if isinstance(first := was.get("first_contact_at"), str):
            at = datetime.fromisoformat(first)
            lead.first_contact_at = min(lead.first_contact_at or at, at)
        if isinstance(last := was.get("last_contact_at"), str):
            at = datetime.fromisoformat(last)
            lead.last_contact_at = max(lead.last_contact_at or at, at)

    # ----- the phone setup checklist (UX study item 7) -----------------------------

    async def _phones(self) -> tuple[LeadDeskSettings, dict[str, Any]]:
        """The settings row, locked, and a copy of every seller's phone entry."""
        row = await self.db.get(LeadDeskSettings, self.tenant_id, with_for_update=True)
        if row is None:
            row = LeadDeskSettings(
                tenant_id=self.tenant_id,
                revision=1,
                config={},
                updated_by_person_id=None,
                updated_at=self.now,
            )
            self.db.add(row)
        phones = row.config.get(PHONES_KEY)
        return row, dict(phones) if isinstance(phones, dict) else {}

    async def _save_phone(
        self,
        row: LeadDeskSettings,
        phones: dict[str, Any],
        entry: dict[str, Any],
        device: dict[str, Any] | None = None,
    ) -> None:
        person = str(self.viewer.person_id)
        phones[person] = entry
        # The same report kept for its own install too (``device``: just what this one
        # said), beside the seller's other phones (ph1-55, ph1-46).
        stored = row.config.get(PHONE_DEVICES_KEY)
        every = dict(stored) if isinstance(stored, dict) else {}
        every[person] = keep_device(every.get(person), device or entry, self.now)
        # A new dict, so the change is saved; the revision stays (not a manager's edit).
        row.config = {**row.config, PHONES_KEY: phones, PHONE_DEVICES_KEY: every}
        await self.db.flush()

    async def _phone_seen(self, device_id: UUID) -> None:
        """The phone's call history reached Sales XRay just now (its 15-minute look)."""
        row, phones = await self._phones()
        entry = dict(phones.get(str(self.viewer.person_id)) or {})
        entry.update(device_id=str(device_id), synced_at=self.now.isoformat())
        await self._save_phone(
            row,
            phones,
            entry,
            {"device_id": str(device_id), "synced_at": self.now.isoformat()},
        )

    async def report_phone(self, command: PhoneReport) -> PhoneHealth:
        """The seller's phone app reports its setup checklist; managers see it on Team."""
        row, phones = await self._phones()
        previous = phones.get(str(self.viewer.person_id))
        entry = {
            "device_id": str(command.device_id),
            "app_version": command.app_version,
            "family": command.family,
            "checks": command.checks,
            "reported_at": self.now.isoformat(),
        }
        # The phone's own model (newer pages send it), so Team names each phone.
        if command.model:
            entry["model"] = command.model
        # The last call-history look stays when it came from this same phone.
        if isinstance(previous, dict) and previous.get("device_id") == str(command.device_id):
            entry["synced_at"] = previous.get("synced_at")
        await self._save_phone(row, phones, entry)
        health = phone_health(entry)
        if health is None:  # pragma: no cover - the entry above always has its report time
            raise DeskError(500, "The phone's report wasn't saved. Try again.")
        return health

    # ----- team, rules and settings ------------------------------------------------

    async def set_desktop_ui(self, ui: str) -> str:
        """The workspace's desktop layout, "classic", "calm" or "choose" (switch desktop_calm):
        the company default. The platform admin action org.set_desktop_ui and the owners' and
        admins' Settings, Company (layout_prefs.save_team) call it; nothing else in the settings
        changes. Returns the layout before."""
        self._require_manager()
        if ui not in DESKTOP_UIS:
            raise DeskError(422, "Pick Classic, New or Let each person choose.")
        row = await self.db.get(LeadDeskSettings, self.tenant_id, with_for_update=True)
        config = {**DEFAULT_SETTINGS, **(row.config if row else {})}
        before = desktop_ui(config)
        if before == ui:
            return before
        if row is None:
            row = LeadDeskSettings(tenant_id=self.tenant_id, revision=0, config={})
            self.db.add(row)
        row.revision = (row.revision or 0) + 1
        row.config = {**config, "desktop_ui": ui}
        row.updated_by_person_id = self.viewer.person_id
        row.updated_at = self.now
        await self.db.flush()
        return before

    async def set_older_after(
        self, days: older_leads.OlderDays | None
    ) -> older_leads.OlderDays | None:
        if self.viewer.role not in roles_with("org.manage"):
            raise DeskError(403, "Only owners and admins change this setting.")
        row = await self.db.get(LeadDeskSettings, self.tenant_id, with_for_update=True)
        config = row.config if row is not None else {}
        before = older_leads.days(config)
        if before == days:
            return before
        if row is None:
            row = LeadDeskSettings(tenant_id=self.tenant_id, revision=0, config={})
            self.db.add(row)
        row.revision += 1
        row.config = {**config, older_leads.KEY: days}
        row.updated_by_person_id = self.viewer.person_id
        row.updated_at = self.now
        await self.db.flush()
        return before

    def _require_manager(self) -> None:
        if not self.viewer.can_manage:
            raise DeskError(403, "Only owners and admins manage the team's lead rules.")

    async def effort(
        self,
        days: int,
        *,
        month: bool = False,
        chosen: date | None = None,
        whole: date | None = None,
    ) -> Effort:
        """The Performance engine (Leads redesign section 6; owner and Dipak, 30 Oct 2026):
        for each seller, the work done, what was missed and the breaks taken, with Inbound
        and Cold leads measured apart (Dipak's table).

        Work done: calls attempted and connected, talk time, different leads called and
        reached, moved to Interested, given a meeting or won, and contact coverage;
        first-call speed for Inbound only, since a Cold list's import time says nothing.
        Missed: leads more than an hour late now, calls in nobody took and the leads not
        called back since, open tasks more than an hour late, connected calls with no
        recording today. Breaks: the three longest gaps between calls inside the working
        day, all the time between calls outside set breaks, and today's first and last
        call. Owners and admins see every seller (the people who take leads, and anyone
        who called or moved a lead in the period); a seller sees their own. Read from the
        calls Recent Calls lists, so it agrees with Home; a lead's side is its pipeline
        (migration 0146, empty is Inbound).

        `chosen` reads one day, India time, for Home's date (owner, 15 Nov 2026):
        that day's calls, moves, breaks and first and last call; what is "now" (late
        follow-ups, open leads, overdue tasks) stays now. Up to 90 days back. `whole` is
        the first day of one month, read from end to end, however long ago (months.py).
        """
        from ac_platform.call_ai import missing_recordings
        from ac_platform.lead_desk.models import LeadTask

        if whole is not None:
            if month or chosen is not None:
                raise DeskError(422, "Pick a month or a day, not both.")
            first, month_end = months.window(whole, self.now.astimezone(IST).date())
            days, chosen = (month_end - first).days + 1, month_end
        elif month:
            # This month so far, India time (teardown #18: Today, 7 days, Month).
            days = self.now.astimezone(IST).date().day
        elif days not in (1, 7, 30):
            raise DeskError(422, "Pick today, 7 days or 30 days.")
        team = self.viewer.can_see_team
        me = self.viewer.person_id
        this_day = self.now.astimezone(IST).date()
        if chosen is not None and whole is None:
            if days != 1 or month:
                raise DeskError(422, "A chosen day reads one day.")
            if chosen > this_day or chosen < this_day - timedelta(days=EFFORT_DAYS_BACK):
                raise DeskError(422, "Pick a day in the last 90 days.")
        last = chosen or this_day
        begin = datetime.combine(last - timedelta(days=days - 1), time.min, tzinfo=IST)
        begin = begin.astimezone(UTC)
        # A past day ends at its midnight; today, now.
        until = (
            self.now + timedelta(seconds=1)
            if last == this_day
            else datetime.combine(last + timedelta(days=1), time.min, tzinfo=IST).astimezone(UTC)
        )
        # Every call of the period, however many: only what is counted of each one stays,
        # and today's whole, for their missing recordings below.
        rows: list[CountedCall] = []
        today_rows: list[CallRow] = []
        async for call_row in self._every_call(begin, until, team=team):
            rows.append(counted_call(call_row))
            if call_row.at >= missing_recordings.day_start(self.now):
                today_rows.append(call_row)
        acted = () if team else (LeadEvent.actor_person_id == me,)
        counted = await self._counted_leads()
        owned = (*(() if team else (Lead.owner_person_id == me,)), *counted)
        wrote = LeadEvent.data
        moves = (
            await self.db.execute(
                select(
                    LeadEvent.actor_person_id,
                    LeadEvent.lead_id,
                    LeadEvent.kind,
                    LeadEvent.created_at,
                    wrote["action"].as_string().label("action"),
                    wrote["stage"].as_string().label("stage"),
                    wrote["step"].as_string().label("step"),
                    wrote["from_step"].as_string().label("step_before"),
                    func.coalesce(
                        wrote["from_stage"].as_string(), wrote["previous_stage"].as_string()
                    ).label("before"),
                    Lead.binned_at,
                )
                .join(
                    Lead, and_(Lead.id == LeadEvent.lead_id, Lead.tenant_id == LeadEvent.tenant_id)
                )
                .where(
                    LeadEvent.tenant_id == self.tenant_id,
                    LeadEvent.kind.in_(("result", "stage", "meeting")),
                    LeadEvent.created_at >= begin,
                    LeadEvent.created_at < until,
                    LeadEvent.actor_person_id.is_not(None),
                    *acted,
                    *counted,
                    # An answer its seller undid moved nobody (ph1-40), nor did a merge's own move.
                    not_undone(),
                    func.coalesce(wrote["source"].as_string(), "").not_in(transitions.BOOKKEEPING),
                    # Nor did a letter: a program that sent one made nobody interested.
                    (await self.interest()).move_counts,
                )
            )
        ).all()
        open_leads = (
            Lead.tenant_id == self.tenant_id,
            Lead.stage.in_(OPEN_STAGES),
            Lead.owner_person_id.is_not(None),
            # An archived lead is in no list, so in no number either (19 Dec 2026:
            # Home said 22 overdue over a list of 20).
            on_desk(),
            *owned,
        )
        # Counted by the database, so a company's older leads don't slow its Home down.
        open_now = (
            await self.db.execute(
                select(
                    Lead.owner_person_id,
                    Lead.pipeline,
                    func.count(),
                    # Still in the first stage, as Leads counts New leads and Unworked
                    # (hardcore phone QA ph1-31: 898 not called beside 899 Unworked, a
                    # phantom dial between them).
                    func.count().filter(Lead.stage == "new"),
                    # Late as the Late list (due=late) shows it: a follow-up time passed.
                    func.count().filter(
                        Lead.next_action_at.is_not(None), Lead.next_action_at < self.now
                    ),
                )
                .where(*open_leads)
                .group_by(Lead.owner_person_id, Lead.pipeline)
            )
        ).all()
        # Of the leads called, the ones still open, and with whom.
        called = {row.lead_id for row in rows if row.actor is not None and row.out}
        still_open = (
            (
                await self.db.execute(
                    select(Lead.id, Lead.owner_person_id, Lead.pipeline).where(
                        *open_leads, Lead.id.in_(called)
                    )
                )
            ).all()
            if called
            else ()
        )
        arrivals = (
            await self.db.execute(
                select(
                    Lead.owner_person_id, Lead.pipeline, Lead.created_at, Lead.first_contact_at
                ).where(
                    Lead.tenant_id == self.tenant_id,
                    begin <= ARRIVED,
                    # A past day or month: not the leads that came in since.
                    until > ARRIVED,
                    Lead.owner_person_id.is_not(None),
                    # Speeds only: a lead nobody called yet has none.
                    Lead.first_contact_at.is_not(None),
                    *owned,
                )
            )
        ).all()
        sides = await self._sides({row.lead_id for row in rows} | {move.lead_id for move in moves})
        # The stages after the demo or meeting, whatever the company calls them.
        held = set(await months.held_steps(self))

        tally: dict[tuple[UUID, str], dict[str, Any]] = {}

        def bucket(person: UUID, side: str) -> dict[str, Any]:
            return tally.setdefault(
                (person, side),
                {
                    "attempted": 0,
                    "connected": 0,
                    "unknown": 0,
                    "talk": 0,
                    "away": 0,
                    "tried": set(),
                    "reached": set(),
                    "interested": set(),
                    "meetings": set(),
                    "held": set(),
                    "won": set(),
                    "backlog": 0,
                    "open": 0,
                    "still_open": set(),
                    "speeds": [],
                    "late": 0,
                    "missed": 0,
                    "unanswered": 0,
                },
            )

        spans: dict[UUID, dict[date, list[call_breaks.Span]]] = {}
        # Each lead's calls in nobody took and later contacts, oldest first: a lead
        # still waiting at the end was not called back.
        contacts: dict[UUID, list[tuple[datetime, UUID | None]]] = {}
        for row in rows:
            if row.missed:
                contacts.setdefault(row.lead_id, []).append((row.at, row.actor))
            elif row.contact:
                contacts.setdefault(row.lead_id, []).append((row.at, None))
        for move in moves:
            if move.kind == "result":
                contacts.setdefault(move.lead_id, []).append((move.created_at, None))
        for lead_id, seen_by in contacts.items():
            waiting: UUID | None = None
            for _, missed_by in sorted(seen_by, key=lambda item: item[0]):
                waiting = missed_by
            if waiting is not None:
                bucket(waiting, sides.get(lead_id, "inbound"))["unanswered"] += 1
        for row in rows:
            if row.actor is None:
                continue
            if row.on_phone is not None:
                spans.setdefault(row.actor, {}).setdefault(
                    row.at.astimezone(IST).date(), []
                ).append(row.on_phone)
            if row.missed:
                bucket(row.actor, sides.get(row.lead_id, "inbound"))["missed"] += 1
            if not row.out:
                continue
            into = bucket(row.actor, sides.get(row.lead_id, "inbound"))
            into["attempted"] += 1
            into["tried"].add(row.lead_id)
            # Neither connected nor not: the phone never said (owner and Dipak, 2 Nov 2026).
            if not row.answered and not row.known:
                into["unknown"] += 1
            if row.answered:
                into["connected"] += 1
                into["talk"] += row.talk
                into["away"] += row.away
                into["reached"].add(row.lead_id)
        for move in moves:
            if move.binned_at is not None:
                continue  # In the Bin: in no list, so in no number that opens one.
            into = bucket(move.actor_person_id, sides.get(move.lead_id, "inbound"))
            if move.kind == "meeting":
                if move.action == "scheduled":
                    into["meetings"].add(move.lead_id)
                continue
            if move.step in held and move.step != move.step_before:
                into["held"].add(move.lead_id)
            if move.stage in ("interested", "won") and move.stage != move.before:
                into[move.stage].add(move.lead_id)
        for owner, pipeline, total, not_worked, late in open_now:
            into = bucket(owner, lead_side(pipeline))
            into["open"] += total
            into["backlog"] += not_worked
            # Home's "Follow-ups late" opens the Late list on Inbound: it counts those only
            # (phone personas, 1 Nov 2026: "2 late" over a list of 0).
            if lead_side(pipeline) == "inbound":
                into["late"] += late
        for lead_id, owner, pipeline in still_open:
            bucket(owner, lead_side(pipeline))["still_open"].add(lead_id)
        for owner, pipeline, created, first_contact in arrivals:
            minutes = first_call_minutes(created, first_contact)
            if lead_side(pipeline) == "inbound" and minutes is not None:
                bucket(owner, "inbound")["speeds"].append(minutes)

        def side_view(
            parts: list[dict[str, Any]], inbound: bool, unrecorded: int = 0
        ) -> SideEffort:
            def union(key: str) -> set[UUID]:
                joined: set[UUID] = set()
                for part in parts:
                    joined |= part[key]
                return joined

            tried = union("tried")
            return SideEffort(
                attempted=sum(part["attempted"] for part in parts),
                connected=sum(part["connected"] for part in parts),
                unknown=sum(part["unknown"] for part in parts),
                talk_seconds=sum(part["talk"] for part in parts),
                talk_estimated_seconds=sum(part["away"] for part in parts),
                leads_attempted=len(tried),
                # The leads spoken to on calls, a logged answer saying they talked among them:
                # never more than were called (ph1-59, 1 Nov 2026: 0 attempted, 2 reached).
                reached=len(union("reached")),
                interested=len(union("interested")),
                meetings=len(union("meetings")),
                held=len(union("held")),
                won=len(union("won")),
                worked_interested=len(tried & (union("interested") | union("won"))),
                backlog=sum(part["backlog"] for part in parts),
                # The open leads, and the called ones that are closed or someone else's now.
                eligible=sum(part["open"] for part in parts) + len(tried - union("still_open")),
                first_call_minutes=(
                    median([minutes for part in parts for minutes in part["speeds"]])
                    if inbound
                    else None
                ),
                late=sum(part["late"] for part in parts),
                missed_calls=sum(part["missed"] for part in parts),
                not_called_back=sum(part["unanswered"] for part in parts),
                missing_recordings=unrecorded,
            )

        def parts_of(person: UUID | None, side: str) -> list[dict[str, Any]]:
            return [
                part
                for (who, which), part in tally.items()
                if which == side and (person is None or who == person)
            ]

        hours = work_hours.parse((await self.settings())[1])
        # Today's connected calls without a recording, from the very calls Attempted and
        # Connected count, as Home's own banner counts them (missing_recordings.tally): a dial
        # the phone never confirmed is no connected call missing its recording (bug reports
        # #174 #175, 4 Nov 2026: 11 counted the looser way, all on Cold leads, beside
        # Inbound's 0 tried). Each on its lead's side; keyed by seller, and None for all.
        today_calls = missing_recordings.tally(
            today_rows,
            await missing_recordings.recorded_calls(self.db, self.tenant_id, today_rows),
            self.now,
        )
        missing = today_calls.missing
        side_of = {row.event_id: row.side for row in today_rows}
        unrecorded: dict[tuple[UUID | None, str], int] = {}
        for call in today_calls.items:
            on = side_of.get(call.event_id, "inbound")
            for key in ((call.person_id, on), (None, on)):
                unrecorded[key] = unrecorded.get(key, 0) + 1
        tasks_late: dict[UUID | None, int] = {
            owner: int(total)
            for owner, total in (
                await self.db.execute(
                    select(LeadTask.owner_person_id, func.count())
                    .where(
                        LeadTask.tenant_id == self.tenant_id,
                        LeadTask.status == "open",
                        # As Tasks' Overdue counts them: a minute past due, and never a
                        # call back, which is the lead's own late follow-up (Redmi QA on
                        # production, 10 Nov 2026: Growth said 4 tasks overdue, Tasks 2).
                        LeadTask.starts_at <= self.now - TASK_OVERDUE_FROM,
                        LeadTask.kind.not_in(task_book.CALLING_KINDS),
                        # A task on somebody in another list is no sales work.
                        or_(
                            LeadTask.lead_id.is_(None),
                            select(Lead.id)
                            .where(
                                Lead.tenant_id == LeadTask.tenant_id,
                                Lead.id == LeadTask.lead_id,
                                purposes.sales(self.tenant_id),
                            )
                            .exists(),
                        ),
                        *(() if team else (LeadTask.owner_person_id == me,)),
                    )
                    .group_by(LeadTask.owner_person_id)
                )
            ).all()
        }
        if team:
            # The people who take leads (15 Nov 2026: an owner or admin who sells
            # nothing is no seller "not started"): sellers, and anyone who switched
            # Taking new leads on; anyone else once they called or moved a lead.
            people = {
                rep.state.person_id: rep.state.name
                for rep in await self._reps()
                if rep.role == SELLER_ROLE or rep.state.available
            }
            acting = {row.actor for row in rows} | {row[0] for row in moves}
            people.update(await self._names(acting - set(people)))
        else:
            people = {me: self.viewer.name}
        from ac_platform.lead_desk import revenue as revenue_rules

        # Each seller's wins in rupees in the period, as revenue credits them (teardown #18).
        won_amount: dict[UUID, int] = {}
        for deal in (await revenue_rules._deals(self, begin, until)).values():
            if deal.credited_person_id is not None:
                person_id = deal.credited_person_id
                won_amount[person_id] = won_amount.get(person_id, 0) + deal.amount
        # Their follow-ups done, as Home counts them (calls out to a lead past New then): one
        # look at the leads' stages for everyone, however many sellers.
        dialled = [
            (row.actor, row.lead_id, row.at)
            for row in rows
            if row.actor is not None and row.out and begin <= row.at < until
        ]
        stages_then = await self._stages_then([(lead_id, at) for _, lead_id, at in dialled])
        follow_ups: dict[UUID, int] = {}
        for (actor, _, _), stage in zip(dialled, stages_then, strict=True):
            if stage not in (None, "new"):
                follow_ups[actor] = follow_ups.get(actor, 0) + 1
        # Every seller's photo in one look-up, as the lead page's reps get theirs.
        photos = await person_photos.photo_urls(self.db, people)
        sellers = []
        for person, name in people.items():
            seen = spans.get(person, {})
            gaps = [
                gap
                for day in sorted({*seen, last})
                for gap in call_breaks.day_gaps(day, seen.get(day, []), hours, self.now)
            ]
            today = seen.get(last, [])
            unplanned = sum(
                (
                    gap.length
                    for gap in gaps
                    if not gap.planned and gap.length >= call_breaks.AT_LEAST
                ),
                timedelta(),
            )
            sellers.append(
                SellerEffort(
                    person_id=person,
                    name=name,
                    inbound=side_view(
                        parts_of(person, "inbound"), True, unrecorded.get((person, "inbound"), 0)
                    ),
                    cold=side_view(
                        parts_of(person, "cold"), False, unrecorded.get((person, "cold"), 0)
                    ),
                    breaks=tuple(break_view(gap) for gap in call_breaks.longest(gaps)),
                    unplanned_break_minutes=round(unplanned.total_seconds() / 60),
                    first_call_at=min((span.start for span in today), default=None),
                    last_call_at=max((span.end for span in today), default=None),
                    tasks_late=int(tasks_late.get(person, 0)),
                    missing_recordings=missing.by_person.get(person, 0),
                    follow_ups_done=follow_ups.get(person, 0),
                    won_amount=int(won_amount.get(person, 0)),
                    photo_url=photos.get(person),
                )
            )
        sellers.sort(
            key=lambda seller: (
                -(seller.inbound.attempted + seller.cold.attempted),
                seller.name.lower(),
            )
        )
        return Effort(
            days=days,
            start=begin,
            end=min(self.now, until),
            team=team,
            sellers=tuple(sellers),
            inbound=side_view(
                parts_of(None if team else me, "inbound"),
                True,
                unrecorded.get((None, "inbound"), 0),
            ),
            cold=side_view(
                parts_of(None if team else me, "cold"),
                False,
                unrecorded.get((None, "cold"), 0),
            ),
            missing_recordings=missing.total if team else missing.by_person.get(me, 0),
            held_label=next(
                (s.label for s in (await self._labels()).live if s.milestone == "appointment_done"),
                None,
            ),
        )

    async def _sides(self, lead_ids: set[UUID]) -> dict[UUID, str]:
        """Inbound or Cold for each lead (migration 0146; empty reads Inbound)."""
        if not lead_ids:
            return {}
        found = await self.db.execute(
            select(Lead.id, Lead.pipeline).where(
                Lead.tenant_id == self.tenant_id, Lead.id.in_(list(lead_ids))
            )
        )
        return {lead_id: lead_side(pipeline) for lead_id, pipeline in found.all()}

    def _require_team_view(self) -> None:
        # Roles B: Viewers read the team's calls, reports and team page, and change
        # nothing (every write is refused before the route runs).
        if not self.viewer.can_see_team:
            raise DeskError(403, "Your role sees your own leads and calls only.")

    async def team_choices(self, days: int) -> choices.TeamChoices:
        """What a seller's languages, areas and products are picked from (owner bug #49)."""
        self._require_manager()
        journey = await self._labels()
        rows = await self._lead_traits(days)
        return choices.view(rows, days=days, industry=journey.industry)

    async def interest_choices(self) -> choices.Interests:
        """The company's own most used "Interested in" values, for anyone in the workspace:
        the after-call quick pick and the Leads filter (SX-AFTERCALL, 19 Dec 2026)."""
        rows = await self.db.execute(
            select(Lead.interest, func.count())
            .where(
                Lead.tenant_id == self.tenant_id,
                true() if self.sandbox else Lead.test_data.is_(False),
                Lead.merged_into_id.is_(None),
                purposes.sales(self.tenant_id),
                Lead.binned_at.is_(None),
                Lead.interest.is_not(None),
            )
            .group_by(Lead.interest)
        )
        return choices.interests([(value, count) for value, count in rows.all()])

    async def choices_fit(self, command: choices.FitCommand) -> choices.FitView:
        """How many of last month's leads a seller profile would take on its rules."""
        self._require_manager()
        return choices.fit(await self._lead_traits(choices.FIT_DAYS), command)

    async def _lead_traits(self, days: int) -> list[choices.Row]:
        """The window's leads (no test data, none merged away) by city, language and
        interest, with how many share each."""
        result = await self.db.execute(
            select(Lead.city, Lead.language, Lead.interest, func.count())
            .where(
                Lead.tenant_id == self.tenant_id,
                Lead.test_data.is_(False),
                Lead.merged_into_id.is_(None),
                purposes.sales(self.tenant_id),
                Lead.created_at >= self.now - timedelta(days=days),
            )
            .group_by(Lead.city, Lead.language, Lead.interest)
        )
        return [
            (city, language, interest, count) for city, language, interest, count in result.all()
        ]

    async def team(self) -> Team:
        self._require_team_view()
        reps = await self._reps()
        day_start = self._day_start()
        counted = await self._counted_leads()
        due: dict[UUID | None, int] = dict(
            (
                await self.db.execute(
                    select(Lead.owner_person_id, func.count())
                    .where(
                        Lead.tenant_id == self.tenant_id,
                        Lead.stage.in_(OPEN_STAGES),
                        Lead.next_action_at <= self.now,
                        *counted,
                    )
                    .group_by(Lead.owner_person_id)
                )
            )
            .tuples()
            .all()
        )
        # Each seller's calls and connected calls today, as their own Home counts them.
        calls: dict[UUID, int] = {}
        connected: dict[UUID, int] = {}
        for row in await self._call_rows(day_start, self.now + timedelta(seconds=1), team=True):
            if row.actor is None or not call_out(row.data):
                continue
            calls[row.actor] = calls.get(row.actor, 0) + 1
            if call_answered(row.data):
                connected[row.actor] = connected.get(row.actor, 0) + 1
        # The team's work now: old leads kept as history are in Analytics, not here.
        stage_now = (await self.interest()).stage()
        by_stage: dict[str, int] = dict(
            (
                await self.db.execute(
                    select(stage_now, func.count())
                    .where(Lead.tenant_id == self.tenant_id, worked(), *counted)
                    .group_by(stage_now)
                )
            )
            .tuples()
            .all()
        )
        by_source: dict[str, int] = dict(
            (
                await self.db.execute(
                    select(Lead.source, func.count())
                    .where(Lead.tenant_id == self.tenant_id, worked(), *counted)
                    .group_by(Lead.source)
                )
            )
            .tuples()
            .all()
        )
        unassigned = int(
            await self.db.scalar(
                select(func.count()).where(
                    Lead.tenant_id == self.tenant_id,
                    Lead.owner_person_id.is_(None),
                    Lead.stage.in_(OPEN_STAGES),
                    worked(),
                    *counted,
                )
            )
            or 0
        )
        waiting = int(
            await self.db.scalar(
                select(func.count()).where(
                    Lead.tenant_id == self.tenant_id,
                    Lead.stage == "new",
                    Lead.attempts == 0,
                    worked(),
                    *counted,
                )
            )
            or 0
        )
        speed_rows = (
            await self.db.execute(
                select(Lead.owner_person_id, Lead.created_at, Lead.first_contact_at).where(
                    Lead.tenant_id == self.tenant_id,
                    Lead.first_contact_at.is_not(None),
                    Lead.created_at >= self.now - timedelta(days=7),
                    *counted,
                )
            )
        ).all()
        speeds: dict[UUID, list[int]] = {}
        everyone: list[int] = []
        for owner, created, first in speed_rows:
            minutes = first_call_minutes(created, first)
            if minutes is None:
                continue
            everyone.append(minutes)
            if owner is not None:
                speeds.setdefault(owner, []).append(minutes)
        revision, config = await self.settings()
        stored = config.get(PHONES_KEY)
        phones: dict[str, Any] = stored if isinstance(stored, dict) else {}
        return Team(
            reps=tuple(
                RepView(
                    person_id=rep.state.person_id,
                    name=rep.state.name,
                    role=rep.role,
                    revision=rep.row.revision if rep.row else 0,
                    available=rep.state.available,
                    taking_leads=takes_new_leads(rep.role, rep.row),
                    on_leave=rep.state.on_leave,
                    max_open=rep.state.max_open,
                    default_cap=rep.row is None,
                    over_capacity=over_cap(rep.state.open_leads, rep.state.max_open),
                    languages=rep.state.languages,
                    areas=rep.state.areas,
                    interests=rep.state.interests,
                    open_leads=rep.state.open_leads,
                    due_now=int(due.get(rep.state.person_id, 0)),
                    calls_today=calls.get(rep.state.person_id, 0),
                    connected_today=connected.get(rep.state.person_id, 0),
                    first_call_minutes=median(speeds.get(rep.state.person_id, [])),
                    phone=phone_health(phones.get(str(rep.state.person_id))),
                )
                for rep in reps
            ),
            settings=SettingsView(
                revision=revision,
                auto_reassign=bool(config["auto_reassign"]),
                reassign_minutes=int(config["reassign_minutes"]),
                default_country=str(config["default_country"]),
                work_hours=hours_view(work_hours.parse(config), self.now),
                show_full_phones=bool(config.get("show_full_phones")),
                default_max_open=default_cap(config),
                nudges=bool(_team_config(config).get("nudges", True)),
                nudges_off_for=tuple(
                    UUID(str(person)) for person in _team_config(config).get("nudges_off_for") or ()
                ),
                strict_language=bool(config.get("strict_language")),
                sellers_reassign=bool(config.get("sellers_reassign")),
                desktop_ui=desktop_ui(config),
            ),
            by_stage={stage: int(count) for stage, count in by_stage.items()},
            by_source={source: int(count) for source, count in by_source.items()},
            unassigned=unassigned,
            waiting_first_call=waiting,
            first_call_minutes=median(everyone),
        )

    async def call_report(self, start: date, end: date) -> CallReport:
        """Calls, connected calls, talk time and missed calls per seller per day (India time).

        Counted the way Home counts (``call_out``, ``call_answered``): every call out, and
        connected by the phone's own evidence; talk time from every call; missed calls
        are the leads' calls nobody picked up.
        """
        self._require_team_view()
        if end < start or (end - start).days >= REPORT_DAYS:
            raise DeskError(422, f"Pick up to {REPORT_DAYS} days, ending after they start.")
        days = [start + timedelta(days=offset) for offset in range((end - start).days + 1)]
        begin = datetime.combine(start, time.min, tzinfo=IST).astimezone(UTC)
        finish = datetime.combine(end + timedelta(days=1), time.min, tzinfo=IST).astimezone(UTC)
        empty = {"calls": 0, "connected": 0, "talk_seconds": 0, "missed": 0, "mistakes": 0}
        tally: dict[UUID, dict[date, dict[str, int]]] = {}

        def cell(actor: UUID, at: datetime) -> dict[str, int]:
            return tally.setdefault(actor, {}).setdefault(at.astimezone(IST).date(), dict(empty))

        # Every call of these days, however many: a total never stops at a page's end.
        for row in await self._call_rows(begin, finish, team=True, limit=None):
            if row.actor is None:
                continue
            into = cell(row.actor, row.at)
            if call_out(row.data):
                into["calls"] += 1
                into["connected"] += int(call_answered(row.data))
            into["talk_seconds"] += call_seconds(row.data)
            into["missed"] += int(missed_call("call", row.data))
        mistaken = await call_marks.mistakes(self.db, self.tenant_id, since=begin)
        if mistaken:
            found = await self.db.execute(
                select(LeadEvent.actor_person_id, LeadEvent.created_at)
                .join(
                    Lead, and_(Lead.id == LeadEvent.lead_id, Lead.tenant_id == LeadEvent.tenant_id)
                )
                .where(
                    LeadEvent.tenant_id == self.tenant_id,
                    LeadEvent.id.in_([UUID(call) for call in mistaken]),
                    LeadEvent.kind == "call",
                    LeadEvent.created_at >= begin,
                    LeadEvent.created_at < finish,
                    LeadEvent.actor_person_id.is_not(None),
                    *await self._counted_leads(),
                )
            )
            for actor, at in found.all():
                if actor is not None:
                    cell(actor, at)["mistakes"] += 1
        sellers = []
        for rep in await self._reps():
            mine = tally.get(rep.state.person_id, {})
            cells = [DayCalls(day=day, **mine.get(day, empty)) for day in days]
            sellers.append(
                SellerCalls(
                    person_id=rep.state.person_id,
                    name=rep.state.name,
                    days=tuple(cells),
                    calls=sum(cell.calls for cell in cells),
                    connected=sum(cell.connected for cell in cells),
                    talk_seconds=sum(cell.talk_seconds for cell in cells),
                    missed=sum(cell.missed for cell in cells),
                    mistakes=sum(cell.mistakes for cell in cells),
                )
            )
        sellers.sort(key=lambda seller: (-seller.calls, seller.name.lower()))
        return CallReport(start=start, end=end, sellers=tuple(sellers))

    async def performance(self, days: int, *, whole: date | None = None) -> Performance:
        """How sales went over today, 7 or 30 days, India time (those who see the team).

        Outcomes first (owner, 22 Oct 2026: "sales performance and business
        benefit" before activity): different leads moved to an interested or a
        won stage, leads called, new leads and speed to lead, beside the period
        before for the trend. Calls count the way My day counts them; private
        phone calls stay out. Then sellers ranked by what they won, and the open
        leads by stage. `whole` is the first day of one month (months.py): that month,
        so far while it runs, beside as many days of the month before.
        """
        self._require_team_view()
        end = self.now.astimezone(IST).date()
        if whole is not None:
            start, end = months.window(whole, end)
            earlier, earlier_end = months.compared(start, end)
            days = (end - start).days + 1
        elif days not in (1, 7, 30):
            raise DeskError(422, "Pick today, 7 days or 30 days.")
        else:
            start = end - timedelta(days=days - 1)
            earlier, earlier_end = start - timedelta(days=days), start - timedelta(days=1)
        begin, before = business_day(start), business_day(earlier)
        until = business_day(end + timedelta(days=1))
        before_until = business_day(earlier_end + timedelta(days=1))
        rows = (
            await self.db.execute(
                select(
                    LeadEvent.id,
                    LeadEvent.actor_person_id,
                    LeadEvent.lead_id,
                    LeadEvent.kind,
                    LeadEvent.data,
                    LeadEvent.created_at,
                )
                .join(
                    Lead, and_(Lead.id == LeadEvent.lead_id, Lead.tenant_id == LeadEvent.tenant_id)
                )
                .where(
                    LeadEvent.tenant_id == self.tenant_id,
                    LeadEvent.kind.in_(("result", "stage")),
                    LeadEvent.created_at >= before,
                    LeadEvent.created_at < until,
                    # An answer its seller undid moved nobody (ph1-40), and an old lead filed
                    # as history is no one's win; the Bin is in no list. As the lists these
                    # numbers open (months.moved_leads).
                    not_undone(),
                    LeadEvent.actor_person_id.is_not(None),
                    Lead.binned_at.is_(None),
                    *await self._counted_leads(),
                    (await self.interest()).move_counts,
                )
            )
        ).all()

        # Calls are counted as Home and Growth count them (_call_rows: calls out, connected
        # by call_answered, a dial never placed left out; hardcore phone QA ph1-30, 1 Nov
        # 2026: Reports said 3 calls where Home said 2). An after-call answer is not a call.
        def blank() -> dict[str, Any]:
            return {
                "calls": 0,
                "connected": 0,
                "unknown": 0,
                "called": set(),
                "interested": set(),
                "won": set(),
            }

        current, previous = blank(), blank()
        per: dict[UUID, dict[str, Any]] = {}
        by_day: dict[date, dict[str, Any]] = {}

        def tallies_at(actor: UUID | None, at: datetime) -> list[dict[str, Any]]:
            if at < begin and at >= before_until:
                # Between the days compared: a month still running, its last days before.
                return []
            found = [current if at >= begin else previous]
            if actor is not None and at >= begin:
                found.append(per.setdefault(actor, blank()))
            if at >= begin:
                found.append(by_day.setdefault(at.astimezone(IST).date(), blank()))
            return found

        async for row in self._every_call(before, min(self.now, until), team=True):
            if not call_out(row.data):
                continue
            for tally in tallies_at(row.actor, row.at):
                tally["calls"] += 1
                tally["called"].add(row.lead_id)
                tally["connected"] += 1 if call_answered(row.data) else 0
                tally["unknown"] += (
                    1 if not call_answered(row.data) and not outcome_known(row.data) else 0
                )
        for _, actor, lead_id, _kind, data, at in rows:
            if not isinstance(data, dict):
                continue
            if transitions.stages_changed(data):
                continue  # A merge's own move, or the stage list's: nobody's sale.
            tallies = tallies_at(actor, at)
            stage = data.get("stage")
            came = data.get("from_stage") or data.get("previous_stage")
            if stage in ("interested", "won") and stage != came:
                for tally in tallies:
                    tally[stage].add(lead_id)

        arrivals_by_day: dict[date, int] = {}
        # A sandbox organisation's leads are all test data: they count there.
        counted = await self._counted_leads()

        async def arrived(since: datetime, up_to: datetime, daily: bool) -> tuple[int, int | None]:
            # New leads and their first call's speed are Inbound: an imported Cold list is
            # never "new leads" (ph1-20, 1 Nov 2026: 903 with 900 Cold imports in it).
            where = [
                Lead.tenant_id == self.tenant_id,
                *counted,
                inbound_only(),
                since <= ARRIVED,
                up_to > ARRIVED,
            ]
            leads = (
                await self.db.execute(
                    select(Lead.created_at, Lead.first_contact_at, ARRIVED).where(*where)
                )
            ).all()
            speeds = [
                minutes
                for created, first, _ in leads
                if (minutes := first_call_minutes(created, first)) is not None
            ]
            if daily:
                for _, _, came in leads:
                    day = came.astimezone(IST).date()
                    arrivals_by_day[day] = arrivals_by_day.get(day, 0) + 1
            return len(leads), median(speeds)

        def outcomes(tally: dict[str, Any], arrivals: tuple[int, int | None]) -> Outcomes:
            return Outcomes(
                calls=tally["calls"],
                connected=tally["connected"],
                unknown=tally["unknown"],
                leads_called=len(tally["called"]),
                interested=len(tally["interested"]),
                won=len(tally["won"]),
                new_leads=arrivals[0],
                first_call_minutes=arrivals[1],
            )

        late_rows = (
            await self.db.execute(
                select(Lead.owner_person_id, func.count())
                .where(
                    Lead.tenant_id == self.tenant_id,
                    Lead.stage.in_(OPEN_STAGES),
                    # What the Late list Home opens shows: Inbound, a follow-up time passed.
                    Lead.next_action_at < self.now,
                    inbound_only(),
                    Lead.owner_person_id.is_not(None),
                    *counted,
                )
                .group_by(Lead.owner_person_id)
            )
        ).all()
        late = {owner: int(count) for owner, count in late_rows}
        sellers = []
        for rep in await self._reps():
            tally = per.get(rep.state.person_id, blank())
            sellers.append(
                SellerOutcome(
                    person_id=rep.state.person_id,
                    name=rep.state.name,
                    calls=tally["calls"],
                    connected=tally["connected"],
                    unknown=tally["unknown"],
                    interested=len(tally["interested"]),
                    won=len(tally["won"]),
                    open_leads=rep.state.open_leads,
                    late=late.get(rep.state.person_id, 0),
                )
            )
        sellers.sort(
            key=lambda seller: (
                -seller.won,
                -seller.interested,
                -seller.connected,
                -seller.calls,
                seller.name.lower(),
            )
        )
        key = func.coalesce(Lead.pipeline_key, journeys.MAIN_PIPELINE)
        pipeline: dict[str, int] = {}
        pipelines: dict[str, dict[str, int]] = {}
        stage_now = (await self.interest()).stage()
        for owner_pipeline, stage, count in (
            await self.db.execute(
                select(key, stage_now, func.count())
                .where(Lead.tenant_id == self.tenant_id, Lead.stage.in_(OPEN_STAGES), *counted)
                .group_by(key, stage_now)
            )
        ).all():
            pipeline[str(stage)] = pipeline.get(str(stage), 0) + int(count)
            pipelines.setdefault(str(owner_pipeline), {})[str(stage)] = int(count)
        now_outcomes = outcomes(current, await arrived(begin, until, True))
        daily = []
        for offset in range(days):
            day = start + timedelta(days=offset)
            tally = by_day.get(day, blank())
            daily.append(
                DayOutcome(
                    day=day,
                    calls=tally["calls"],
                    connected=tally["connected"],
                    unknown=tally["unknown"],
                    interested=len(tally["interested"]),
                    won=len(tally["won"]),
                    new_leads=arrivals_by_day.get(day, 0),
                )
            )
        return Performance(
            days=days,
            start=start,
            end=end,
            current=now_outcomes,
            previous=outcomes(previous, await arrived(before, before_until, False)),
            sellers=tuple(sellers),
            pipeline=pipeline,
            pipelines=pipelines,
            daily=tuple(daily),
        )

    async def save_rep(self, person_id: UUID, command: RepRules) -> Team:
        self._require_manager()
        await self._require_seller(person_id)
        row = await self.db.get(LeadRep, (self.tenant_id, person_id), with_for_update=True)
        current = row.revision if row else 0
        if current != command.expected_revision:
            raise DeskError(409, "Someone changed these rules. Reload and try again.")
        if row is None:
            row = LeadRep(tenant_id=self.tenant_id, person_id=person_id, revision=0)
            self.db.add(row)
        row.revision = current + 1
        row.available = command.available
        row.max_open = command.max_open
        row.languages = list(command.languages)
        row.areas = list(command.areas)
        row.interests = list(command.interests)
        row.updated_by_person_id = self.viewer.person_id
        row.updated_at = self.now
        await self.db.flush()
        return await self.team()

    async def set_taking(self, command: TakingLeads) -> Me:
        """The seller's own "Taking new leads" switch: the same flag a manager
        sets on Team, so the lead rules skip them while it is off. Their open
        leads stay with them."""
        me = self.viewer.person_id
        await self._require_seller(me)
        row = await self.db.get(LeadRep, (self.tenant_id, me), with_for_update=True)
        if row is None:
            row = LeadRep(
                tenant_id=self.tenant_id,
                person_id=me,
                revision=0,
                available=True,
                max_open=default_cap((await self.settings())[1]),
                languages=[],
                areas=[],
                interests=[],
            )
            self.db.add(row)
        if row.revision == 0 or row.available != command.taking:
            row.revision += 1
            row.available = command.taking
            row.updated_by_person_id = me
            row.updated_at = self.now
            await self.db.flush()
        return await self.me()

    async def me(self) -> Me:
        """Me on the desk: whether new leads come to me, and until when they wait."""
        rules = await self.db.get(LeadRep, (self.tenant_id, self.viewer.person_id))
        _, config = await self.settings()
        hours = work_hours.parse(config)
        return Me(
            person_id=self.viewer.person_id,
            name=self.viewer.name,
            role=self.viewer.role,
            can_manage=self.viewer.can_manage,
            can_see_team=self.viewer.can_see_team,
            taking_leads=takes_new_leads(self.viewer.role, rules),
            paused_until=work_hours.next_start(hours, self.now)
            if hours is not None and work_hours.paused(hours, self.now)
            else None,
            calls_closed=await permission.closed(self),
            asks_first=permission.read(config).on or None,
        )

    async def save_settings(self, command: SettingsCommand) -> Team:
        self._require_manager()
        row = await self.db.get(LeadDeskSettings, self.tenant_id, with_for_update=True)
        current = row.revision if row else 0
        if current != command.expected_revision:
            raise DeskError(409, "Someone changed these settings. Reload and try again.")
        config = {**DEFAULT_SETTINGS, **(row.config if row else {})}
        # When it was switched on: only leads given out since then move (reassign_guard).
        if not command.auto_reassign:
            config.pop(reassign_guard.ENABLED_AT, None)
        elif not config["auto_reassign"] or reassign_guard.enabled_at(config) is None:
            config[reassign_guard.ENABLED_AT] = self.now.isoformat()
        config.update(
            auto_reassign=command.auto_reassign, reassign_minutes=command.reassign_minutes
        )
        if command.show_full_phones is not None:
            config["show_full_phones"] = command.show_full_phones
        if "default_max_open" in command.model_fields_set:
            config["default_max_open"] = command.default_max_open
        if command.strict_language is not None:
            config["strict_language"] = command.strict_language
        if command.sellers_reassign is not None:
            config["sellers_reassign"] = command.sellers_reassign
        if row is None:
            row = LeadDeskSettings(tenant_id=self.tenant_id, revision=0, config={})
            self.db.add(row)
        row.revision = current + 1
        row.config = config
        row.updated_by_person_id = self.viewer.person_id
        row.updated_at = self.now
        await self.db.flush()
        return await self.team()

    async def save_work_hours(self, command: WorkHoursCommand) -> Team:
        """A manager sets the team's work hours (India time); no days clears them. The days
        off stay either way: with the hours, or for the report until hours are set again."""
        self._require_manager()
        start = time.fromisoformat(command.start)
        end = time.fromisoformat(command.end)
        if command.days and start >= end:
            raise DeskError(422, "Work ends after it starts. Pick the hours again.")
        row = await self.db.get(LeadDeskSettings, self.tenant_id, with_for_update=True)
        current = row.revision if row else 0
        if current != command.expected_revision:
            raise DeskError(409, "Someone changed these settings. Reload and try again.")
        config = {**DEFAULT_SETTINGS, **(row.config if row else {})}
        # Breaks (lunch) and days off; an app that doesn't send them keeps the ones set before.
        before = work_hours.parse(config)
        days_off = leakage_settings.days_off_after(
            config, command.days_off, hours=bool(command.days)
        )
        if command.breaks is None:
            breaks = before.breaks if before else ()
        else:
            breaks = tuple(
                (time.fromisoformat(item.start), time.fromisoformat(item.end))
                for item in command.breaks
            )
        if any(not start <= begins < ends <= end for begins, ends in breaks):
            raise DeskError(422, "A break sits inside work hours. Pick its time again.")
        hours = (
            work_hours.WorkHours(
                command.days, start, end, command.pause_leads, tuple(sorted(breaks)), days_off
            )
            if command.days
            else None
        )
        config[work_hours.KEY] = work_hours.as_config(hours)
        if hours is None:
            config = leakage_settings.keep_days_off(config, days_off)
        if row is None:
            row = LeadDeskSettings(tenant_id=self.tenant_id, revision=0, config={})
            self.db.add(row)
        row.revision = current + 1
        row.config = config
        row.updated_by_person_id = self.viewer.person_id
        row.updated_at = self.now
        await self.db.flush()
        if not work_hours.paused(hours, self.now):
            await self.release_held()
        return await self.team()

    async def _routed(
        self, lead: Lead, team: Sequence[_Rep], exclude: frozenset[UUID]
    ) -> allocation.Allocation | None:
        """What the routing rules say for a new lead: its owner and why; a decision with no
        owner when a rule matched but its people were away or full; None when no rule is on
        or none matched."""
        _, config = await self.settings()
        routed = routing_rules.decide(
            config,
            routing_rules.facts(
                source=lead.source,
                source_label=lead.source_label,
                city=lead.city,
                language=lead.language,
                interest=lead.interest,
                payload=lead.payload,
                value_answer=config.get(routing_rules.VALUE_KEY),
                form_names={form.id: form.name for form in await self._lead_forms()},
            ),
            routing_rules.seats([rep.state for rep in team], exclude),
            await self._splits_given(routing_rules.split_keys(config)),
        )
        if routed is None:
            return None
        decision, _ = routed
        if decision.person_id is not None:
            return allocation.Allocation(
                decision.person_id, decision.why, "routing", split=decision.split
            )
        if decision.passed_over:
            return allocation.Allocation(None, "; ".join(decision.passed_over), "routing")
        return None

    async def _splits_given(self, keys: Sequence[str]) -> dict[str, Counter[UUID]]:
        """How many leads each routing split gave each person so far, from the history
        lines it marked (a split is fair over time, not per day). Read once a request."""
        if self._split_given is None:
            self._split_given = {}
        missing = [key for key in keys if key not in self._split_given]
        if missing:
            split = LeadEvent.data["split"].as_string()
            given_to = LeadEvent.data["to"].as_string()
            rows = (
                await self.db.execute(
                    select(split, given_to, func.count())
                    .where(
                        LeadEvent.tenant_id == self.tenant_id,
                        LeadEvent.kind.in_(("assigned", "reassigned")),
                        split.in_(missing),
                    )
                    .group_by(split, given_to)
                )
            ).all()
            for key in missing:
                self._split_given[key] = Counter()
            for key, person, count in rows:
                if person:
                    self._split_given[key][UUID(person)] += int(count)
        return {key: self._split_given[key] for key in keys}

    async def _lead_forms(self) -> tuple[routing_rules.FormChoice, ...]:
        """The lead forms of the workspace's connected Meta Pages (each Page's last list of
        forms), for a rule's form condition. Read once a request."""
        if self._meta_forms is None:
            sources = (
                await self.db.scalars(
                    select(LeadSource).where(
                        LeadSource.tenant_id == self.tenant_id, LeadSource.kind == "meta"
                    )
                )
            ).all()
            self._meta_forms = routing_rules.forms_of_pages(
                (
                    str((source.config or {}).get("page_id") or ""),
                    str((source.config or {}).get("page_name") or source.label),
                    source.config or {},
                )
                for source in sources
            )
        return self._meta_forms

    async def routing_view(self) -> routing_rules.RoutingView:
        self._require_manager()
        revision, config = await self.settings()
        team = await self._reps()
        recent = (
            await self.db.scalars(
                select(Lead.payload)
                .where(Lead.tenant_id == self.tenant_id, Lead.test_data.is_(False))
                .order_by(Lead.created_at.desc())
                .limit(300)
            )
        ).all()
        return routing_rules.view(
            config,
            revision,
            [rep.state for rep in team],
            questions=routing_rules.questions(recent),
            forms=(*await self._lead_forms(), *routing_rules.google_forms(recent)),
            can_edit=self.viewer.can_manage,
        )

    async def save_routing(
        self, command: routing_rules.RoutingCommand
    ) -> routing_rules.RoutingView:
        self._require_manager()
        row = await self.db.get(LeadDeskSettings, self.tenant_id, with_for_update=True)
        current = row.revision if row else 0
        if current != command.expected_revision:
            raise DeskError(409, "Someone changed these settings. Reload and try again.")
        team = await self._reps()
        try:
            changes = routing_rules.saved(command, (rep.state.person_id for rep in team))
        except ValueError as error:
            raise DeskError(422, str(error)) from None
        if row is None:
            row = LeadDeskSettings(tenant_id=self.tenant_id, revision=0, config={})
            self.db.add(row)
        row.revision = current + 1
        row.config = {**DEFAULT_SETTINGS, **(row.config or {}), **changes}
        row.updated_by_person_id = self.viewer.person_id
        row.updated_at = self.now
        await self.db.flush()
        return await self.routing_view()

    async def try_routing(self, lead: routing_rules.TryLead) -> routing_rules.TryView:
        """Where a lead like this would go now, and why: nothing is saved or given out."""
        self._require_manager()
        _, config = await self.settings()
        team = await self._reps()
        names = {rep.state.person_id: rep.state.name for rep in team}
        routed = routing_rules.decide(
            config,
            routing_rules.facts(
                source=lead.source,
                city=lead.city,
                language=lead.language,
                interest=lead.interest,
                payload=lead.answers,
                value_answer=None,
                value=lead.value,
                form=lead.form,
                form_names={form.id: form.name for form in await self._lead_forms()},
            ),
            routing_rules.seats([rep.state for rep in team]),
            await self._splits_given(routing_rules.split_keys(config)),
        )
        if routed is not None and (person := routed[0].person_id) is not None:
            decision, name = routed
            return routing_rules.TryView(
                person_id=person,
                name=names.get(person),
                rule=decision.rule,
                rule_name=name,
                why=decision.why,
                passed_over=decision.passed_over,
            )
        fallback = allocation.allocate(
            allocation.LeadFacts(language=lead.language, city=lead.city, interest=lead.interest),
            [rep.state for rep in team],
            strict_language=bool(config.get("strict_language")),
        )
        passed = routed[0].passed_over if routed is not None else ()
        lead_rules = "Lead rules: " + fallback.reason
        return routing_rules.TryView(
            person_id=fallback.person_id,
            name=names.get(fallback.person_id) if fallback.person_id else None,
            rule=None,
            rule_name=None,
            why=f"{'; '.join(passed)}; then {lead_rules[:1].lower()}{lead_rules[1:]}"
            if passed
            else lead_rules,
            passed_over=passed,
        )

    async def release_held(self, *, limit: int = 500) -> int:
        """Leads that waited for work hours go out to sellers once work has started."""
        hours = work_hours.parse((await self.settings())[1])
        if work_hours.paused(hours, self.now):
            return 0
        held = (
            await self.db.scalars(
                select(Lead)
                .where(
                    Lead.tenant_id == self.tenant_id,
                    Lead.owner_person_id.is_(None),
                    Lead.stage.in_(OPEN_STAGES),
                    Lead.owner_reason.like(f"{work_hours.HELD}%"),
                )
                .order_by(Lead.created_at)
                .limit(limit)
                .with_for_update(skip_locked=True)
            )
        ).all()
        if not held:
            return 0
        reps = await self._reps()
        released = 0
        for lead in held:
            decision = await self._allocate(lead, reps=reps, prefix="Work hours started. ")
            released += decision.person_id is not None
        await self.db.flush()
        return released

    async def sweep(self, *, limit: int = 200) -> int:
        """Move new leads nobody called in time to someone else (when switched on). With
        work hours set, the time is work time (``work_hours.working_minutes``): a lead given
        out at night, or on a day off, starts its clock when work starts (owner, Wise Life,
        19 Nov 2026). Only leads that came in the last ``SWEEP_DAYS`` move: an older one
        nobody called is a manager's backlog, not a lead to pass round every half hour.

        The guard rails (reassign_guard, Wise Life's first day, 20 Nov 2026): any call,
        message or owner's note stops the clock; only leads given out since the rule was
        switched on move; at most two automatic moves a lead a day, never back to someone
        it left today, never to someone away; after that, or with nobody left, it waits
        for a manager. ``self.reassign_tally`` keeps what it did."""
        tally = self.reassign_tally = reassign_guard.Tally()
        _, config = await self.settings()
        hours = work_hours.parse(config)
        if (config.get("response_ladder") or {}).get("on") is True:
            return 0
        if not config["auto_reassign"] or work_hours.paused(hours, self.now):
            return 0
        since = reassign_guard.enabled_at(config)
        if since is None:
            # Switched on before the switch kept its time: from now on (nothing given out
            # before moves by itself).
            row = await self.db.get(LeadDeskSettings, self.tenant_id, with_for_update=True)
            if row is not None:
                row.config = {**row.config, reassign_guard.ENABLED_AT: self.now.isoformat()}
                await self.db.flush()
            tally.add("enabled_at_set")
            return 0
        minutes = int(config["reassign_minutes"])
        stale = (
            await self.db.scalars(
                select(Lead)
                .where(
                    Lead.tenant_id == self.tenant_id,
                    Lead.stage == "new",
                    Lead.owner_person_id.is_not(None),
                    # Nobody called, messaged or wrote a note on it (reassign_guard).
                    reassign_guard.not_contacted(),
                    # Given out since the rule was switched on: never retroactive.
                    Lead.assigned_at >= since,
                    # Work time is never more than the time on the clock, so this finds
                    # every lead that may be due; work time decides below.
                    Lead.assigned_at < self.now - timedelta(minutes=minutes),
                    func.coalesce(Lead.received_at, Lead.created_at)
                    >= self.now - timedelta(days=SWEEP_DAYS),
                    # A Cold list given to a seller is worked over days, not minutes; an old
                    # lead kept as history is not worked at all.
                    inbound_only(),
                    Lead.test_data.is_(False),
                )
                .order_by(Lead.assigned_at)
                .limit(limit)
                .with_for_update(skip_locked=True)
            )
        ).all()
        stale = [
            lead
            for lead in stale
            if lead.assigned_at is not None
            and work_hours.working_minutes(hours, lead.assigned_at, self.now) >= minutes
        ]
        if not stale:
            return 0
        reps = await self._reps()
        moves = await reassign_guard.moves(
            self.db, self.tenant_id, [lead.id for lead in stale], self._day_start()
        )
        away = await reassign_guard.away(
            self.db,
            [rep.state.person_id for rep in reps],
            hours=hours,
            now=self.now,
            after_hours=reassign_guard.away_hours(config),
        )
        moved = 0
        work = "work " if hours is not None else ""
        late = f"No call in {minutes} {work}minutes. "
        audit = AuditRepository(self.db)
        for lead in stale:
            owner = lead.owner_person_id
            done = moves[lead.id]
            if done.own_pick:
                # Their own lead: they added it or took it for themselves.
                tally.add("own_pick")
                continue
            left = {*done.left_today, *([owner] if owner else [])}
            free = [
                rep.state.person_id
                for rep in reps
                if rep.state.available
                and rep.state.person_id not in left
                and rep.state.person_id not in away
            ]
            skipped = sum(
                rep.state.available
                and rep.state.person_id not in left
                and rep.state.person_id in away
                for rep in reps
            )
            tally.add("away_skipped", skipped)
            why = None
            if done.auto_today >= reassign_guard.HOPS_PER_DAY:
                why = "cap"
                reason = (
                    f"{reassign_guard.NEEDS_MANAGER} no call in {minutes} {work}minutes, and "
                    f"it moved {done.auto_today} times today by itself."
                )
            elif not free:
                why = "away"
                reason = (
                    f"{reassign_guard.NEEDS_MANAGER} no call in {minutes} {work}minutes, and "
                    "every other seller is away or had it today."
                )
            mark = {"auto": reassign_guard.NO_CALL, "hop": done.auto_today + 1}
            event: LeadEvent | None = None
            to: UUID | None = None
            if why is not None:
                event = await self._set_owner(
                    lead, None, reason, "manager", kind="reassigned", extra={**mark, "why": why}
                )
            else:
                decision = await self._allocate(
                    lead,
                    exclude=frozenset({*left, *away}),
                    reps=reps,
                    kind="reassigned",
                    prefix=late,
                    extra=mark,
                )
                to = decision.person_id
                if to is None:
                    why = "nobody"
            if to is None:
                await self._ring_managers(lead, event)
                tally.add(f"needs_manager_{why}")
            else:
                moved += 1
                tally.add("moved")
            await audit.append(
                tenant_id=self.tenant_id,
                actor_person_id=None,
                actor_type="system",
                action=reassign_guard.AUDIT_MOVED if to else reassign_guard.AUDIT_WAITING,
                resource_type=reassign_guard.AUDIT_RESOURCE,
                resource_id=lead.id,
                payload={
                    "from": str(owner) if owner else None,
                    "to": str(to) if to else None,
                    "why": why or "no_call",
                    "minutes": minutes,
                    "hop": done.auto_today + 1,
                    "away_skipped": skipped,
                },
                reason=(lead.owner_reason or "")[:500] or None,
                now=self.now,
            )
        await self.db.flush()
        return moved

    async def _ring_managers(self, lead: Lead, event: LeadEvent | None) -> None:
        """A lead auto-reassign leaves with no owner: one urgent bell line for each owner,
        admin and manager (bell.WAITING_HEAR); it goes quiet when someone takes it."""
        people = (
            await self.db.scalars(
                select(Membership.person_id)
                .where(
                    Membership.tenant_id == self.tenant_id,
                    Membership.role.in_(bell.WAITING_HEAR),
                    Membership.status == "active",
                    Membership.ended_at.is_(None),
                )
                .distinct()
            )
        ).all()
        from ac_platform.product_updates.models import Notification

        name = " ".join(word[:1].upper() + word[1:] for word in lead.name.split()) or "A lead"
        key = f"lead-needs-manager:{event.id if event is not None else lead.id}:{lead.revision}"
        for person_id in people:
            self.db.add(
                Notification(
                    id=uuid4(),
                    person_id=person_id,
                    tenant_id=lead.tenant_id,
                    kind=bell.NEW,
                    dedupe_key=key[:128],
                    title=f"{name} needs an owner"[:200],
                    body=(lead.owner_reason or "")[:1000],
                    href=bell.link(lead.id),
                    urgent=True,
                    created_at=self.now,
                )
            )


# The revision a call write (call tap, recording found or attached) gave its lead, on that
# call's event: the after-call sheet may save over these, never over a person's change.
CALL_REVISION = "call_revision"


# A redial a minute after a failed dial left two calls in the recording's window, and the
# recording was refused (Dipak, 10 Dec 2026: an 11.5-minute call and a 27-second one lost to
# "Choose which call this recording belongs to."). A recording has audio, so it is never the
# dial the phone's own call log says did not connect or lasted 0 seconds. Of the rest, the call
# that started nearest the recording wins; only a real tie is still asked.
RECORDING_TIE_SECONDS = 5


def _recording_candidates(calls: Sequence[LeadEvent], start: datetime) -> list[LeadEvent]:
    def unanswered(event: LeadEvent) -> bool:
        data = event.data if isinstance(event.data, dict) else {}
        if data.get("confirmation") == "not_confirmed":
            return False  # An in-app dial still waiting for its call log: not known yet.
        silent = "duration_seconds" in data and not int(data.get("duration_seconds") or 0)
        return data.get("connected") is False or (silent and data.get("connected") is not True)

    live = [event for event in calls if not unanswered(event)] or list(calls)
    if len(live) <= 1:
        return live
    ranked = sorted(live, key=lambda event: abs((event.created_at - start).total_seconds()))
    gap = abs((ranked[1].created_at - start).total_seconds()) - abs(
        (ranked[0].created_at - start).total_seconds()
    )
    return ranked[:1] if gap > RECORDING_TIE_SECONDS else ranked
