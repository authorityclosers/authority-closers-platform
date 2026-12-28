"""After-call commitments: what a call promised becomes work, confirmed by the seller.

Owner, 11 Dec 2026: "'From this call' (I'm a bit busy now, let's talk tomorrow at 10) was
accurate. But it must be asked IMMEDIATELY after the call ends ... no seller will ever
update it later. What we promised doesn't get updated." Dipak's 10 Dec calls: both
call-back times were heard at 0.95-0.99, stayed questions, and nothing became a task.

Each commitment the AI hears in a call (the agreed next call or meeting, what we
promised, what they promised) is a card on the after-call sheet:

- the seller confirms it, changes it or says no, once (a retried answer changes nothing);
- confirmed or changed, it becomes a Lead Desk task (source ``commitment``), one per
  commitment; a call back becomes the lead's next call (the desk's own rule: its
  earliest open call back) and the lead's next-action note says what it is for;
- a time the seller typed for the next call is never overridden: the card shows both,
  and only the seller's own change picks the call's time;
- the time the after-call question opened with, left as it was, is nobody's choice: a
  call back heard surely, on a day still ahead, sets the next call instead (an undo puts
  the question's time back);
- a day agreed with no time of day is at the team's opening, as "Tomorrow morning" is;
- unanswered after the workspace's minutes (15 by default), Sales XRay adds it by
  itself, "Auto from call", and one tap undoes it.

The answers are ``call_object_decisions`` rows (who, when, the command), so the lead's
call facts stop asking them too. No new tables.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Iterable, Mapping
from contextlib import suppress
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta
from typing import Any, Final, Literal
from uuid import UUID, uuid4, uuid5

from sqlalchemy import insert, or_, select, text
from sqlalchemy.exc import IntegrityError

from ac_platform.call_data import engine, facts, taxonomy
from ac_platform.call_data.engine import IST
from ac_platform.call_data.models import CallDataRun, CallObject, CallObjectDecision
from ac_platform.call_data.values import CallValueError, display, validate_value
from ac_platform.lead_desk import commitments as promises
from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk import purposes
from ac_platform.lead_desk.contracts import TaskAction, TaskChange, TaskCommand
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadEvent, LeadTask
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer
from ac_platform.lead_desk.tasks import TaskBook
from ac_platform.lead_desk.vocabulary import CLOSED_STAGES

log = logging.getLogger(__name__)

SCHEMA: Final = "call-commitments/1"
FOLLOW_UP: Final = "commitment.follow_up"
SELLER_PROMISE: Final = "commitment.seller_promise"
PROSPECT_PROMISE: Final = "commitment.prospect_promise"
TYPES: Final = (FOLLOW_UP, SELLER_PROMISE, PROSPECT_PROMISE)
CONTEXT: Final = "person.personal_context"
NEXT_STEP: Final = "commitment.next_step"

# A lead's cards: its calls of the last day. Older unanswered ones are "expired".
SHOWN_FOR: Final = timedelta(hours=24)
# What a call left unanswered is still asked about on its lead this long; a task that
# added itself is there for as long as it is open.
ASKED_FOR: Final = timedelta(days=7)
LOOK_BACK: Final = timedelta(days=90)
# Added by itself only while the call is fresh (a release never adds yesterday's).
AUTO_FRESH: Final = timedelta(hours=2)
# "Listening to the call": a recording this new without facts, or a talk this new with
# no recording yet.
READING_FOR: Final = timedelta(minutes=30)
UPLOAD_WAIT: Final = timedelta(minutes=10)
TALKED: Final = 15  # seconds on the phone's call log that count as a conversation
SAME: Final = promises.SAME_PROMISE  # two times this close are one promise
# The after-call sheet's "in one hour" is a quick choice, not a time the seller typed.
QUICK_CHOICE: Final = timedelta(hours=1)
QUICK_SLACK: Final = timedelta(minutes=3)
# Heard at least this surely, a call back sets the next call over a time nobody chose.
SURE: Final = 0.8
# When the team opens, with no work hours set (the web's "Tomorrow morning").
OPENING: Final = time(10, 0)

SETTINGS_KEY: Final = "after_call_auto_minutes"
DEFAULT_AUTO_MINUTES: Final = 15
AUTO_MINUTES_RANGE: Final = (5, 240)  # or 0: never by itself
AUTO_NOTE: Final = "Auto from call"
AUTO_VIA: Final = "commitment_auto"
TASK_KEY: Final = "call-commitment-task"
AUTO_KEY: Final = "call-commitment-auto"
SYSTEM: Final = UUID(int=0)
NOTE_LIMIT: Final = 500
LOCK: Final = (1802, 1264)

Kind = Literal["call_back", "whatsapp", "email", "send_file", "meeting", "other"]
LABELS: Final[dict[str, str]] = {
    "call_back": "Call back",
    "whatsapp": "WhatsApp",
    "email": "Email",
    "send_file": "Send a file",
    "meeting": "Meeting",
    "other": "Follow up",
}
STATES: Final = ("pending", "confirmed", "edited", "dismissed", "auto", "expired")
ANSWERS: Final = {"accepted": "confirmed", "edited": "edited", "rejected": "dismissed"}


class CommitmentError(Exception):
    def __init__(self, status: int, code: str) -> None:
        self.status, self.code = status, code
        super().__init__(code)


WORDS: Final[dict[str, str]] = {
    "missing": "This isn't here any more. Refresh to see it.",
    "no_lead": "This call isn't on a lead.",
    "already_answered": "This was answered already.",
    "command_reused": "That answer was for something else.",
    "lead_closed": "This lead is closed. Reopen it to plan a call back.",
    "pick_time": "Pick when to do it.",
    "bad_time": "Pick a time in the next year.",
    "not_auto": "Only something added by itself can be undone here.",
    "task_done": "It's done already. Nothing was undone.",
    "bad_minutes": "Pick 0 (off) or 5 to 240 minutes.",
    "managers_only": "Only owners and admins change this.",
    "not_yours": "Only the lead's seller or a manager can answer this.",
}


# ----- settings ------------------------------------------------------------------------


def auto_minutes(config: Mapping[str, Any]) -> int:
    """Minutes before an unanswered card is added by itself; 0 is never."""
    value = config.get(SETTINGS_KEY, DEFAULT_AUTO_MINUTES)
    if isinstance(value, bool) or not isinstance(value, int):
        return DEFAULT_AUTO_MINUTES
    if value == 0 or AUTO_MINUTES_RANGE[0] <= value <= AUTO_MINUTES_RANGE[1]:
        return value
    return DEFAULT_AUTO_MINUTES


async def save_auto_minutes(desk: LeadDesk, minutes: int) -> int:
    if not desk.viewer.can_manage:
        raise CommitmentError(403, "managers_only")
    if minutes != 0 and not AUTO_MINUTES_RANGE[0] <= minutes <= AUTO_MINUTES_RANGE[1]:
        raise CommitmentError(422, "bad_minutes")
    row = await desk.db.get(LeadDeskSettings, desk.tenant_id, with_for_update=True)
    if row is None:
        row = LeadDeskSettings(tenant_id=desk.tenant_id, revision=0, config={})
        desk.db.add(row)
    row.revision = (row.revision or 0) + 1
    row.config = {**(row.config or {}), SETTINGS_KEY: minutes}
    row.updated_by_person_id = desk.viewer.person_id
    row.updated_at = desk.now
    await desk.db.flush()
    return minutes


# ----- reading the cards ---------------------------------------------------------------


@dataclass(slots=True)
class Card:
    item: facts.Item  # the current fact
    root_id: UUID  # the first reading of it (a deeper read replaces the fact, not the card)
    root_at: datetime
    chain: tuple[UUID, ...]
    kind: Kind
    who: Literal["we", "they"]
    text: str
    purpose: str | None
    due_at: datetime | None
    answer: Any | None  # the newest person answer or auto add, across the chain
    context: list[str] = field(default_factory=list)
    folded: list[Card] = field(default_factory=list)
    task: Any | None = None

    @property
    def state(self) -> str:
        if self.answer is None:
            return "pending"
        if self.answer.actor == "engine":
            return "auto"
        return ANSWERS.get(str(self.answer.decision), "pending")

    @property
    def objects(self) -> list[Card]:
        return [self, *self.folded]


def task_command(root_id: UUID) -> UUID:
    """The one task a commitment may make: a retry or a second answer finds it."""
    return uuid5(root_id, TASK_KEY)


def opening(connection: Any, tenant_id: UUID) -> time:
    """When this team's day begins: a day agreed with no time of day is called then."""
    config = connection.scalar(
        select(LeadDeskSettings.config).where(LeadDeskSettings.tenant_id == tenant_id)
    )
    team = work_hours.parse(config or {})
    return OPENING if team is None else team.start


def _moment(
    when: Mapping[str, Any] | None,
    at: datetime,
    *,
    typed: bool = False,
    opens: time = OPENING,
) -> datetime | None:
    """The moment a heard time means, said at ``at``: its words settle the day
    (``promises.settle``), and a day alone is at ``opens``. ``typed``: a person gave this
    date and time; it stays."""
    if not isinstance(when, Mapping):
        return None
    if not typed:
        when = promises.settle(when, at)
    day = when.get("date")
    if not isinstance(day, str):
        return None
    try:
        hour, minute = opens.hour, opens.minute
        clock = when.get("time")
        if isinstance(clock, str):
            hour, minute = (int(part) for part in clock.split(":")[:2])
        return datetime.combine(date.fromisoformat(day), time(hour, minute), tzinfo=IST)
    except ValueError:
        return None


def _kind(type_key: str, value: Mapping[str, Any]) -> Kind:
    words = promises.normalise(
        " ".join(str(value.get(key)) for key in ("text", "purpose") if value.get(key))
    )
    found = promises.kind_of(words)
    if type_key == FOLLOW_UP:
        return "meeting" if found == "meeting" else "call_back"
    if type_key == SELLER_PROMISE:
        return found or "other"
    return "other"


def _norm(value: str | None) -> str:
    return " ".join((value or "").casefold().split())


def _load(connection: Any, tenant_id: UUID, where: Any, now: datetime) -> list[Card]:
    items = facts._items(
        connection,
        (CallObject.tenant_id == tenant_id)
        & where
        & CallObject.type_key.in_((*TYPES, CONTEXT, NEXT_STEP)),
    )
    found = [item for item in items if item.row.type_key in TYPES]
    if not found:
        return []
    recordings = {item.row.recording_id for item in found}
    rows = connection.execute(
        select(CallObject.id, CallObject.supersedes_id, CallObject.created_at).where(
            CallObject.tenant_id == tenant_id,
            CallObject.recording_id.in_(recordings),
            CallObject.type_key.in_(TYPES),
        )
    ).all()
    parent = {row.id: row.supersedes_id for row in rows}
    born = {row.id: row.created_at for row in rows}
    answers: dict[UUID, list[Any]] = {}
    for row in connection.execute(
        select(CallObjectDecision.__table__)
        .where(
            CallObjectDecision.object_id.in_(list(parent)),
            CallObjectDecision.erased_at.is_(None),
        )
        .order_by(CallObjectDecision.created_at)
    ).all():
        answers.setdefault(row.object_id, []).append(row)
    # "Tomorrow at 10" counts from the call, however late a phone uploaded it.
    made = engine.call_moments(
        connection, tenant_id, {item.row.recording_id: item.row.submission_id for item in found}
    )
    context: dict[UUID, list[str]] = {}
    for item in items:
        if item.row.type_key in (CONTEXT, NEXT_STEP) and item.status != "rejected":
            context.setdefault(item.row.recording_id, []).append(item.shown_display)
    opens = opening(connection, tenant_id)
    cards: list[Card] = []
    for item in found:
        chain = [item.row.id]
        while (up := parent.get(chain[-1])) is not None and up not in chain and len(chain) < 20:
            chain.append(up)
        answer = None
        for object_id in chain:
            for row in answers.get(object_id, []):
                counted = row.actor == "person" or (
                    row.decision == "auto_filled"
                    and isinstance(row.value, dict)
                    and row.value.get("via") == AUTO_VIA
                )
                if counted and (answer is None or row.created_at > answer.created_at):
                    answer = row
        value = item.shown_value
        type_key = item.row.type_key
        call_at = born.get(chain[-1], item.row.created_at)
        when = value if type_key == FOLLOW_UP else value.get("due")
        heard = str(value.get("text") or item.shown_display)
        purpose = value.get("purpose") if type_key == FOLLOW_UP else None
        extra = [
            words
            for words in context.get(item.row.recording_id, [])
            if _norm(words) not in (_norm(heard), _norm(purpose))
        ]
        cards.append(
            Card(
                item=item,
                root_id=chain[-1],
                root_at=call_at,
                chain=tuple(chain),
                kind=_kind(type_key, value),
                who="they" if type_key == PROSPECT_PROMISE else "we",
                text=heard,
                purpose=purpose if isinstance(purpose, str) and purpose.strip() else None,
                due_at=_moment(
                    when,
                    made.get(item.row.recording_id, call_at),
                    typed=item.status == "edited",
                    opens=opens,
                ),
                answer=answer,
                context=extra[:3],
            )
        )
    return _fold(cards)


def _fold(cards: list[Card]) -> list[Card]:
    """A "we'll call you at 7" promise that is the agreed follow-up is one card with it."""
    kept: list[Card] = []
    follow_ups = {
        card.item.row.recording_id: card for card in cards if card.item.row.type_key == FOLLOW_UP
    }
    for card in sorted(cards, key=lambda c: (c.item.row.recording_id, c.item.row.type_key)):
        main = follow_ups.get(card.item.row.recording_id)
        if (
            main is not None
            and card is not main
            and card.item.row.type_key == SELLER_PROMISE
            and card.kind == main.kind
            and (
                card.due_at is None or main.due_at is None or abs(card.due_at - main.due_at) <= SAME
            )
        ):
            main.folded.append(card)
            continue
        kept.append(card)
    return sorted(
        kept,
        key=lambda c: (-c.root_at.timestamp(), taxonomy.TYPES[c.item.row.type_key].priority),
    )


@dataclass(slots=True)
class LeadPlan:
    """What the lead's seller already set: the next call they typed and their note."""

    lead: Any
    seller_time: datetime | None
    seller_note: bool
    # The seller's own remark on their last answer (what an undo puts back).
    remark: str | None = None
    # The next call is the time the after-call question opened with: nobody chose it.
    preset: datetime | None = None


def _parse(moment: object) -> datetime | None:
    if not isinstance(moment, str):
        return None
    try:
        return datetime.fromisoformat(moment)
    except ValueError:
        return None


def lead_plan(connection: Any, tenant_id: UUID, lead: Any) -> LeadPlan:
    """The next call a person typed (the after-call sheet or "set next call"; the sheet's
    one-hour quick choice, the time it opened with and the desk's own retry don't count),
    or an open call back a person added at that time; and whether the next-action note is
    their remark."""
    due = lead.next_action_at
    latest = connection.execute(
        select(LeadEvent.kind, LeadEvent.data, LeadEvent.created_at)
        .where(
            LeadEvent.tenant_id == tenant_id,
            LeadEvent.lead_id == lead.id,
            LeadEvent.kind.in_(("result", "scheduled")),
            LeadEvent.actor_person_id.is_not(None),
        )
        .order_by(LeadEvent.created_at.desc())
        .limit(1)
    ).first()
    typed: datetime | None = None
    preset: datetime | None = None
    remark = False
    said: object = None
    if latest is not None and isinstance(latest.data, dict):
        follow = _parse(latest.data.get("follow_up_at"))
        if due is not None and follow is not None and abs(follow - due) < timedelta(minutes=1):
            quick = abs(follow - (latest.created_at + QUICK_CHOICE)) <= QUICK_SLACK
            retry = latest.kind == "result" and latest.data.get("connected") is False
            if latest.data.get("follow_up_chosen") is False:
                preset = due
            elif not quick and not retry:
                typed = due
        said = latest.data.get("remark")
        remark = bool(
            isinstance(said, str) and said.strip() and _norm(said) == _norm(lead.next_action_note)
        )
    if typed is None and due is not None:
        own = connection.scalar(
            select(LeadTask.id).where(
                LeadTask.tenant_id == tenant_id,
                LeadTask.lead_id == lead.id,
                LeadTask.status == "open",
                LeadTask.kind == "call_back",
                LeadTask.source != "commitment",
                LeadTask.created_by_person_id.is_not(None),
                LeadTask.starts_at == due,
            )
        )
        typed = due if own is not None else None
    return LeadPlan(
        lead,
        typed,
        remark,
        said.strip()[:NOTE_LIMIT] if isinstance(said, str) and said else None,
        preset if typed is None else None,
    )


def next_call(card: Card, plan: LeadPlan, now: datetime) -> datetime | None:
    """When a call back added by itself is: the time the seller typed; else the one heard;
    but the time the question opened with stays unless the call named a day surely, and
    that day is still ahead."""
    if card.kind != "call_back":
        return card.due_at
    if plan.seller_time is not None:
        return plan.seller_time
    if plan.preset is None:
        return card.due_at
    sure = float(card.item.row.confidence) >= SURE
    return card.due_at if sure and card.due_at is not None and card.due_at > now else plan.preset


def reading(connection: Any, tenant_id: UUID, lead_id: UUID, now: datetime) -> bool:
    """A call on this lead is still being read: a recording from the last 30 minutes with
    no facts and no final word yet, or a conversation from the last 10 minutes whose
    recording has not arrived."""
    events = connection.execute(
        select(LeadEvent.data, LeadEvent.created_at)
        .where(
            LeadEvent.tenant_id == tenant_id,
            LeadEvent.lead_id == lead_id,
            LeadEvent.kind == "call",
            LeadEvent.created_at > now - READING_FOR,
        )
        .order_by(LeadEvent.created_at)
    ).all()
    recorded: list[tuple[datetime, str]] = []
    talks: list[datetime] = []
    for event in events:
        data = event.data if isinstance(event.data, dict) else {}
        submission = data.get("submission_id")
        if isinstance(submission, str) and ("recording" in data or "for_call" in data):
            recorded.append((event.created_at, submission))
        seconds = data.get("duration_seconds")
        if (
            data.get("connected") is True
            and isinstance(seconds, int | float)
            and seconds >= TALKED
            and event.created_at > now - UPLOAD_WAIT
        ):
            talks.append(event.created_at)
    if any(not any(at >= talk for at, _ in recorded) for talk in talks):
        return True
    for _, submission in recorded:
        try:
            submission_id = UUID(submission)
        except ValueError:
            continue
        if connection.scalar(
            select(CallObject.id).where(
                CallObject.tenant_id == tenant_id, CallObject.submission_id == submission_id
            )
        ):
            continue
        final = connection.scalar(
            select(CallDataRun.id).where(
                CallDataRun.tenant_id == tenant_id,
                CallDataRun.submission_id == submission_id,
                CallDataRun.state.in_(("skipped", "failed")),
                text("coalesce(call_data_runs.reason_code, '') <> 'one_pass_fills'"),
            )
        )
        if final is None:
            return True
    return False


def _tasks(connection: Any, tenant_id: UUID, cards: Iterable[Card]) -> None:
    """Each card's task: the one it made, or the seller's call back an auto add joined."""
    cards = list(cards)
    by_command = {task_command(card.root_id): card for card in cards}
    if by_command:
        for task in connection.execute(
            select(LeadTask.__table__).where(
                LeadTask.tenant_id == tenant_id, LeadTask.command_id.in_(list(by_command))
            )
        ).all():
            by_command[task.command_id].task = task
    for card in cards:
        value = card.answer.value if card.answer is not None else None
        linked = value.get("task_id") if isinstance(value, dict) else None
        if card.task is None and isinstance(linked, str):
            try:
                task_id = UUID(linked)
            except ValueError:
                continue
            card.task = connection.execute(
                select(LeadTask.__table__).where(
                    LeadTask.tenant_id == tenant_id, LeadTask.id == task_id
                )
            ).first()


def cards_for_lead(connection: Any, tenant_id: UUID, lead_id: UUID, now: datetime) -> list[Card]:
    cards = _load(
        connection,
        tenant_id,
        (CallObject.lead_id == lead_id) & (CallObject.created_at > now - SHOWN_FOR),
        now,
    )
    # A fact read again within the day keeps its card; one first heard earlier is gone.
    cards = [card for card in cards if card.root_at > now - SHOWN_FOR]
    _tasks(connection, tenant_id, cards)
    return cards


def cards_for_call(
    connection: Any, tenant_id: UUID, submission_id: UUID, now: datetime
) -> list[Card]:
    cards = _load(connection, tenant_id, CallObject.submission_id == submission_id, now)
    _tasks(connection, tenant_id, cards)
    return cards


# ----- the view ------------------------------------------------------------------------


def _iso(moment: datetime | None) -> str | None:
    return moment.astimezone(IST).isoformat() if moment is not None else None


def day_text(moment: datetime, now: datetime) -> str:
    local, today = moment.astimezone(IST), now.astimezone(IST).date()
    clock = local.strftime("%I:%M %p").lstrip("0")
    if local.date() == today:
        return f"Today {clock}"
    if local.date() == today + timedelta(days=1):
        return f"Tomorrow {clock}"
    return f"{local.strftime('%a')} {local.day} {local.strftime('%b')}, {clock}"


def when_text(moment: datetime) -> str:
    """A moment as words that stay true: "Wed 10 Dec, 7:00 PM"."""
    local = moment.astimezone(IST)
    clock = local.strftime("%I:%M %p").lstrip("0")
    return f"{local.strftime('%a')} {local.day} {local.strftime('%b')}, {clock}"


def _auto_at(card: Card, plan: LeadPlan, minutes: int) -> datetime | None:
    if (
        card.state != "pending"
        or minutes == 0
        or plan.lead.stage in CLOSED_STAGES
        or plan.lead.owner_person_id is None
    ):
        return None
    at = card.root_at + timedelta(minutes=minutes)
    return at if at < card.root_at + AUTO_FRESH else None


def item_view(card: Card, plan: LeadPlan, minutes: int, now: datetime) -> dict[str, Any]:
    row = card.item.row
    state = card.state
    if state == "pending" and card.root_at <= now - SHOWN_FOR:
        state = "expired"
    seller = plan.seller_time if card.kind == "call_back" else None
    task = card.task
    answer = card.answer
    evidence = [quote for c in card.objects for quote in facts.quotes(c.item)][:2]
    return {
        "id": str(row.id),
        "type": row.type_key,
        "who": card.who,
        "kind": card.kind,
        "label": LABELS[card.kind],
        "text": card.text,
        "purpose": card.purpose,
        "context": card.context,
        "due_at": _iso(card.due_at),
        "due_text": day_text(card.due_at, now) if card.due_at is not None else None,
        "confidence": float(row.confidence),
        "evidence": evidence,
        "call": {
            "submission_id": str(row.submission_id) if row.submission_id else None,
            "recording_id": str(row.recording_id),
            "at": _iso(card.root_at),
        },
        "state": state,
        "auto_at": _iso(_auto_at(card, plan, minutes)) if state == "pending" else None,
        "seller_time": {
            "at": _iso(seller),
            "same": card.due_at is not None and abs(seller - card.due_at) <= SAME,
        }
        if seller is not None
        else None,
        "task": {
            "task_id": str(task.id),
            "kind": task.kind,
            "title": task.title,
            "note": task.note,
            "starts_at": _iso(task.starts_at),
            "status": task.status,
        }
        if task is not None
        else None,
        "decided": {
            "by": "auto" if answer.actor == "engine" else "person",
            "person_id": str(answer.person_id) if answer.person_id else None,
            "at": _iso(answer.created_at),
        }
        if answer is not None
        else None,
        "can_undo": state == "auto"
        and task is not None
        and task.status == "open"
        and task.command_id == task_command(card.root_id),
    }


async def lead_view(desk: LeadDesk, lead_id: UUID) -> dict[str, Any]:
    """The after-call sheet's cards for one lead (its calls of the last day)."""
    lead = await desk._lead(lead_id)
    minutes = auto_minutes((await desk.settings())[1])
    now = desk.now

    def read(session: Any) -> tuple[list[Card], LeadPlan, bool]:
        connection = session.connection()
        return (
            cards_for_lead(connection, desk.tenant_id, lead.id, now),
            lead_plan(connection, desk.tenant_id, lead),
            reading(connection, desk.tenant_id, lead.id, now),
        )

    cards, plan, busy = await desk.db.run_sync(read)
    return {
        "schema": SCHEMA,
        "lead_id": str(lead.id),
        "reading": busy,
        "auto_minutes": minutes or None,
        "items": [item_view(card, plan, minutes, now) for card in cards],
    }


def _to_answer(card: Card) -> bool:
    """What the call's own sheet still asks (the web's ``unanswered``)."""
    if card.state == "auto":
        return card.task is None or card.task.status == "open"
    return card.state == "pending"


def _still_open(cards: Iterable[Card], now: datetime) -> list[Card]:
    """The cards of each call with something of the last week, or an open task that added
    itself: all that its sheet asks, so the lead's count is what the sheet shows."""
    left = [card for card in cards if _to_answer(card)]
    asked = {
        card.item.row.submission_id
        for card in left
        if card.state == "auto" or card.root_at > now - ASKED_FOR
    }
    return [card for card in left if card.item.row.submission_id in asked]


async def open_view(desk: LeadDesk, lead_id: UUID) -> dict[str, Any]:
    """What this lead's calls leave open, newest call first: cards of the last week nobody
    answered, and the open tasks that added themselves (each can be taken back). Calls
    marked private are left out."""
    lead = await desk._lead(lead_id)
    now = desk.now
    on_lead = (
        (CallObject.tenant_id == desk.tenant_id)
        & (CallObject.lead_id == lead.id)
        & (CallObject.created_at > now - LOOK_BACK)
    )
    empty = {"schema": SCHEMA, "lead_id": str(lead.id), "items": []}
    # Most leads have none: one short read says so.
    if not await desk.db.scalar(
        select(CallObject.id).where(on_lead, CallObject.type_key.in_(TYPES)).limit(1)
    ):
        return empty
    minutes = auto_minutes((await desk.settings())[1])
    marked = await desk._private_calls(lead_id=lead.id)
    private = (
        set(
            await desk.db.scalars(
                select(LeadEvent.data["submission_id"].as_string()).where(
                    LeadEvent.tenant_id == desk.tenant_id,
                    LeadEvent.lead_id == lead.id,
                    LeadEvent.kind == "call",
                    # The call's own recording, or one that came later and names it.
                    or_(
                        LeadEvent.id.in_([UUID(one) for one in marked]),
                        LeadEvent.data["for_call"].as_string().in_(sorted(marked)),
                    ),
                )
            )
        )
        if marked
        else set()
    )

    def read(session: Any) -> tuple[list[Card], LeadPlan]:
        connection = session.connection()
        cards = [
            card
            for card in _load(connection, desk.tenant_id, on_lead, now)
            if str(card.item.row.submission_id) not in private
        ]
        _tasks(connection, desk.tenant_id, cards)
        return cards, lead_plan(connection, desk.tenant_id, lead)

    cards, plan = await desk.db.run_sync(read)
    return {
        **empty,
        "items": [item_view(card, plan, minutes, now) for card in _still_open(cards, now)],
    }


async def call_view(desk: LeadDesk, submission_id: UUID) -> dict[str, Any]:
    """One call's cards. The call must be on a lead the viewer sees, or theirs."""
    now = desk.now
    lead_id = await desk.db.scalar(
        select(CallObject.lead_id)
        .where(
            CallObject.tenant_id == desk.tenant_id,
            CallObject.submission_id == submission_id,
            CallObject.type_key.in_(TYPES),
        )
        .limit(1)
    )
    if lead_id is None:
        return {
            "schema": SCHEMA,
            "lead_id": None,
            "reading": False,
            "auto_minutes": None,
            "items": [],
        }
    lead = await desk._lead(lead_id)
    minutes = auto_minutes((await desk.settings())[1])

    def read(session: Any) -> tuple[list[Card], LeadPlan]:
        connection = session.connection()
        return (
            cards_for_call(connection, desk.tenant_id, submission_id, now),
            lead_plan(connection, desk.tenant_id, lead),
        )

    cards, plan = await desk.db.run_sync(read)
    return {
        "schema": SCHEMA,
        "lead_id": str(lead.id),
        "reading": False,
        "auto_minutes": minutes or None,
        "items": [item_view(card, plan, minutes, now) for card in cards],
    }


async def pending_view(desk: LeadDesk, limit: int = 50) -> dict[str, Any]:
    """The viewer's own unanswered cards across their leads, newest first."""
    now = desk.now
    leads = (
        await desk.db.execute(
            select(Lead)
            .where(
                Lead.tenant_id == desk.tenant_id,
                Lead.owner_person_id == desk.viewer.person_id,
                purposes.open_to(desk.viewer),
                Lead.binned_at.is_(None),
                Lead.id.in_(
                    select(CallObject.lead_id).where(
                        CallObject.tenant_id == desk.tenant_id,
                        CallObject.type_key.in_(TYPES),
                        CallObject.created_at > now - SHOWN_FOR,
                    )
                ),
            )
            .order_by(Lead.updated_at.desc())
            .limit(limit)
        )
    ).scalars()
    minutes = auto_minutes((await desk.settings())[1])
    items: list[dict[str, Any]] = []
    for lead in list(leads):

        def read(session: Any, lead: Any = lead) -> tuple[list[Card], LeadPlan]:
            connection = session.connection()
            return (
                cards_for_lead(connection, desk.tenant_id, lead.id, now),
                lead_plan(connection, desk.tenant_id, lead),
            )

        cards, plan = await desk.db.run_sync(read)
        for card in cards:
            view = item_view(card, plan, minutes, now)
            if view["state"] == "pending":
                items.append({**view, "lead": {"lead_id": str(lead.id), "name": lead.name}})
    items.sort(key=lambda view: str(view["call"]["at"]), reverse=True)
    return {"schema": SCHEMA, "auto_minutes": minutes or None, "items": items}


# ----- answering -----------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Answer:
    command_id: UUID
    decision: Literal["confirm", "edit", "dismiss"]
    due_at: datetime | None = None
    kind: Kind | None = None
    note: str | None = None


def _note(card: Card, *, auto: bool, extra: str | None, heard_at: datetime | None) -> str:
    """The task's note: what it is for, what else the call said."""
    main = card.purpose or card.text
    if card.who == "we" and card.item.row.type_key == SELLER_PROMISE:
        main = f"We promised: {card.text}"
    elif card.who == "they":
        main = f"They promised: {card.text}"
    parts = [AUTO_NOTE] if auto else []
    parts.append(main)
    if extra:
        parts.append(extra)
    parts.extend(card.context)
    if heard_at is not None:
        parts.append(f"The call said {when_text(heard_at)}")
    seen: set[str] = set()
    kept = []
    for part in parts:
        if part and _norm(part) not in seen:
            seen.add(_norm(part))
            kept.append(part.strip())
    return " · ".join(kept)[:1000]


async def _locate(desk: LeadDesk, object_id: UUID) -> tuple[Card, LeadPlan]:
    """The card holding this fact (followed to a newer reading of it), on a lead the
    viewer sees."""
    db = desk.db
    row = (
        await db.execute(
            select(CallObject.lead_id, CallObject.type_key).where(
                CallObject.tenant_id == desk.tenant_id,
                CallObject.id == object_id,
                CallObject.erased_at.is_(None),
            )
        )
    ).first()
    if row is None or row.type_key not in TYPES:
        raise CommitmentError(404, "missing")
    if row.lead_id is None:
        raise CommitmentError(409, "no_lead")
    lead = await desk._lead(row.lead_id)
    now = desk.now

    def read(session: Any) -> tuple[list[Card], LeadPlan]:
        connection = session.connection()
        cards = _load(connection, desk.tenant_id, CallObject.lead_id == lead.id, now)
        _tasks(connection, desk.tenant_id, cards)
        return cards, lead_plan(connection, desk.tenant_id, lead)

    cards, plan = await db.run_sync(read)
    for card in cards:
        for one in card.objects:
            if object_id in one.chain:
                return card, plan
    raise CommitmentError(404, "missing")


def _may_answer(desk: LeadDesk, plan: LeadPlan) -> None:
    """The lead's seller (who made the call) or an owner or admin."""
    viewer = desk.viewer
    if not (viewer.can_manage or plan.lead.owner_person_id == viewer.person_id):
        raise CommitmentError(403, "not_yours")


async def _replayed(desk: LeadDesk, command_id: UUID, object_id: UUID) -> UUID | None:
    """The lead, when this command was already answered for this fact (a retry)."""
    seen = (
        await desk.db.execute(
            select(CallObjectDecision.object_id, CallObjectDecision.person_id, CallObject.lead_id)
            .join(CallObject, CallObject.id == CallObjectDecision.object_id)
            .where(
                CallObjectDecision.tenant_id == desk.tenant_id,
                CallObjectDecision.command_id == command_id,
            )
        )
    ).first()
    if seen is None:
        return None
    card, _ = await _locate(desk, object_id)
    ids = {one for c in card.objects for one in c.chain}
    if seen.object_id not in ids or seen.person_id != desk.viewer.person_id:
        raise CommitmentError(409, "command_reused")
    return UUID(str(seen.lead_id))


def _write_answers(
    connection: Any,
    card: Card,
    *,
    decision: str,
    person_id: UUID | None,
    command_id: UUID,
    value: dict[str, Any] | None,
    shown: str | None,
    now: datetime,
) -> None:
    """One decision row per fact on the card (folded promises too), each superseding
    that fact's newest one: the lead's call facts stop asking them as well."""
    for one in card.objects:
        row = one.item.row
        previous = connection.execute(
            select(
                CallObjectDecision.id,
                CallObjectDecision.question,
                CallObjectDecision.created_at,
            )
            .where(CallObjectDecision.object_id == row.id)
            .order_by(CallObjectDecision.created_at.desc())
            .limit(1)
        ).first()
        connection.execute(
            insert(CallObjectDecision).values(
                id=uuid4(),
                tenant_id=row.tenant_id,
                object_id=row.id,
                recording_id=row.recording_id,
                lead_id=row.lead_id,
                decision=decision,
                actor="person" if person_id is not None else "engine",
                person_id=person_id,
                question=previous.question if previous is not None else None,
                value=value if one is card else (value if decision == "auto_filled" else None),
                display=shown if one is card else None,
                lead_field=None,
                lead_written=False,
                command_id=command_id if one is card else uuid5(command_id, str(row.id)),
                supersedes_id=previous.id if previous is not None else None,
                # Never older than the answer it replaces (clocks across processes).
                created_at=max(now, previous.created_at + timedelta(microseconds=1))
                if previous is not None
                else now,
            )
        )


def _edited_value(card: Card, due: datetime, note: str | None) -> tuple[dict[str, Any], str]:
    kind_type = taxonomy.TYPES[card.item.row.type_key]
    local = due.astimezone(IST)
    when = {
        "text": when_text(due),
        "date": local.date().isoformat(),
        "time": local.strftime("%H:%M"),
    }
    if card.item.row.type_key == FOLLOW_UP:
        purpose = note or card.purpose
        value: dict[str, Any] = {**when, **({"purpose": purpose} if purpose else {})}
    else:
        value = {"text": card.text, "due": when}
    try:
        checked = validate_value(kind_type, value)
    except CallValueError:
        raise CommitmentError(422, "bad_time") from None
    return checked, display(kind_type, checked)


async def _make_task(
    desk: LeadDesk,
    card: Card,
    plan: LeadPlan,
    *,
    kind: Kind,
    due: datetime,
    note: str,
    auto: bool,
) -> Any:
    """The card's task (or the call back a person already has at that time), and the
    lead's next-action note when it is the next call."""
    lead = await desk._lead(plan.lead.id, lock=True)
    if kind == "call_back" and lead.stage in CLOSED_STAGES:
        raise CommitmentError(409, "lead_closed")
    if not desk.now - timedelta(days=1) <= due <= desk.now + timedelta(days=366):
        raise CommitmentError(422, "bad_time")
    if kind == "call_back":
        theirs = await desk.db.scalar(
            select(LeadTask).where(
                LeadTask.tenant_id == desk.tenant_id,
                LeadTask.lead_id == lead.id,
                LeadTask.status == "open",
                LeadTask.kind == "call_back",
                LeadTask.source != "commitment",
                LeadTask.starts_at.between(due - SAME, due + SAME),
            )
        )
        if theirs is not None:
            return theirs
    row = card.item.row
    view = await TaskBook(desk).create(
        lead.id,
        TaskCommand(
            command_id=task_command(card.root_id),
            kind=kind,
            starts_at=due,
            ends_at=due + promises.MEETING_LENGTH if kind == "meeting" else None,
            note=note,
            source="commitment",
        ),
        marks={
            "via": "call_commitment",
            "object_id": str(row.id),
            "submission_id": str(row.submission_id) if row.submission_id else None,
            "auto": auto,
        },
        by_system=auto,
    )
    await _settle_note(desk, lead, plan)
    return await desk.db.get(LeadTask, view.task_id)


async def _settle_note(desk: LeadDesk, lead: Any, plan: LeadPlan) -> None:
    """The lead's next call (the desk projects its earliest open call back, titled) says
    what it is for when it is a call's commitment, unless the seller wrote their own
    remark, which stays."""
    await desk.db.flush()
    first = await desk.db.scalar(
        select(LeadTask)
        .where(
            LeadTask.tenant_id == desk.tenant_id,
            LeadTask.lead_id == lead.id,
            LeadTask.status == "open",
            LeadTask.kind == "call_back",
        )
        .order_by(LeadTask.starts_at, LeadTask.id)
        .limit(1)
    )
    if first is None or first.source != "commitment" or lead.next_action_at != first.starts_at:
        return
    if plan.seller_note:
        lead.next_action_note = plan.remark
    else:
        lead.next_action_note = (first.note or first.title)[:NOTE_LIMIT]
    await desk.db.flush()


async def answer(desk: LeadDesk, object_id: UUID, command: Answer) -> UUID:
    """A seller's confirm, change or no; returns the lead. The same command again
    changes nothing."""
    replay = await _replayed(desk, command.command_id, object_id)
    if replay is not None:
        return replay
    card, plan = await _locate(desk, object_id)
    _may_answer(desk, plan)
    if card.answer is not None and card.answer.actor == "person":
        raise CommitmentError(409, "already_answered")
    person = desk.viewer.person_id
    now = desk.now
    if command.decision == "dismiss":
        if card.state == "auto":
            await _cancel(desk, card, plan, command.command_id)
        await desk.db.run_sync(
            lambda session: _write_answers(
                session.connection(),
                card,
                decision="rejected",
                person_id=person,
                command_id=command.command_id,
                value=None,
                shown=None,
                now=now,
            )
        )
        await desk.db.flush()
        return UUID(str(plan.lead.id))
    kind: Kind = command.kind or card.kind
    seller = plan.seller_time if kind == "call_back" else None
    if command.decision == "edit" and command.due_at is not None:
        due = command.due_at
    elif seller is not None:
        # Never over the time the seller typed: their change picks the call's time.
        due = seller
    elif card.due_at is not None:
        due = card.due_at
    else:
        raise CommitmentError(422, "pick_time")
    note = _note(
        card,
        auto=False,
        extra=command.note,
        heard_at=card.due_at if card.due_at is not None and abs(card.due_at - due) > SAME else None,
    )
    if card.state == "auto" and card.task is not None and card.task.status == "open":
        changes: dict[str, Any] = {}
        if due != card.task.starts_at:
            changes["starts_at"] = due
        if kind != card.task.kind:
            changes["kind"] = kind
        if command.note:
            changes["note"] = note
        if changes and card.task.command_id == task_command(card.root_id):
            await TaskBook(desk).change(
                card.task.id,
                TaskChange(
                    command_id=uuid5(command.command_id, "change"),
                    expected_revision=card.task.revision,
                    **changes,
                ),
            )
            await _settle_note(desk, await desk._lead(plan.lead.id), plan)
    else:
        await _make_task(desk, card, plan, kind=kind, due=due, note=note, auto=False)
    changed = command.decision == "edit" and (
        (command.due_at is not None and command.due_at != card.due_at)
        or kind != card.kind
        or bool(command.note)
    )
    value, shown = _edited_value(card, due, command.note) if changed else (None, None)
    await desk.db.run_sync(
        lambda session: _write_answers(
            session.connection(),
            card,
            decision="edited" if changed else "accepted",
            person_id=person,
            command_id=command.command_id,
            value=value,
            shown=shown,
            now=now,
        )
    )
    await desk.db.flush()
    return UUID(str(plan.lead.id))


async def _cancel(desk: LeadDesk, card: Card, plan: LeadPlan, command_id: UUID) -> None:
    task = card.task
    if task is None or task.command_id != task_command(card.root_id):
        return  # linked to a call back the seller made: theirs stays
    if task.status == "done":
        raise CommitmentError(409, "task_done")
    if task.status != "open":
        return
    await TaskBook(desk).cancel(
        task.id,
        TaskAction(command_id=uuid5(command_id, "cancel"), expected_revision=task.revision),
    )
    # The desk clears a next call that was the closed task's due. The seller's own time and
    # remark come back, and so does the time the question opened with when this took its place.
    value = card.answer.value if card.answer is not None else None
    before = plan.seller_time if task.starts_at == plan.seller_time else None
    if before is None and isinstance(value, dict):
        before = _parse(value.get("instead_of"))
    if before is not None and task.kind == "call_back":
        lead = await desk._lead(plan.lead.id, lock=True)
        if lead.next_action_at is None and lead.stage not in CLOSED_STAGES:
            lead.next_action_at = before
            lead.next_action_note = plan.remark
            await desk.db.flush()


async def undo(desk: LeadDesk, object_id: UUID, command_id: UUID) -> UUID:
    """One tap on a card added by itself: its task is cancelled, the card is a no."""
    replay = await _replayed(desk, command_id, object_id)
    if replay is not None:
        return replay
    card, plan = await _locate(desk, object_id)
    _may_answer(desk, plan)
    if card.state != "auto":
        raise CommitmentError(409, "not_auto")
    await _cancel(desk, card, plan, command_id)
    person = desk.viewer.person_id
    now = desk.now
    await desk.db.run_sync(
        lambda session: _write_answers(
            session.connection(),
            card,
            decision="rejected",
            person_id=person,
            command_id=command_id,
            value=None,
            shown=None,
            now=now,
        )
    )
    await desk.db.flush()
    return UUID(str(plan.lead.id))


# ----- added by itself -----------------------------------------------------------------


def system_viewer(tenant_id: UUID) -> Viewer:
    return Viewer(person_id=SYSTEM, tenant_id=tenant_id, role="owner", name="Sales XRay")


async def add_unanswered(database: Any, now: datetime) -> int:
    """One pass: every card left unanswered for its workspace's minutes, on an open lead
    with a seller, while its call is fresh, is added by itself. Returns how many."""
    rows = (
        await database.execute(
            select(CallObject.tenant_id, CallObject.lead_id)
            .where(
                CallObject.type_key.in_(TYPES),
                CallObject.lead_id.is_not(None),
                CallObject.erased_at.is_(None),
                CallObject.retracted.is_(False),
                CallObject.created_at > now - AUTO_FRESH,
                CallObject.created_at <= now - timedelta(minutes=AUTO_MINUTES_RANGE[0]),
            )
            .distinct()
        )
    ).all()
    added = 0
    minutes_of: dict[UUID, int] = {}
    for tenant_id, lead_id in rows:
        if tenant_id not in minutes_of:
            config = await database.scalar(
                select(LeadDeskSettings.config).where(LeadDeskSettings.tenant_id == tenant_id)
            )
            minutes_of[tenant_id] = auto_minutes(config or {})
        minutes = minutes_of[tenant_id]
        if minutes == 0:
            continue
        desk = LeadDesk(database, system_viewer(tenant_id), now=now)
        lead = await database.scalar(
            select(Lead).where(
                Lead.tenant_id == tenant_id,
                Lead.id == lead_id,
                Lead.binned_at.is_(None),
                Lead.merged_into_id.is_(None),
            )
        )
        if lead is None or lead.stage in CLOSED_STAGES or lead.owner_person_id is None:
            continue

        def read(session: Any, lead: Any = lead, tenant_id: UUID = tenant_id) -> Any:
            connection = session.connection()
            cards = _load(
                connection,
                tenant_id,
                (CallObject.lead_id == lead.id) & (CallObject.created_at > now - SHOWN_FOR),
                now,
            )
            _tasks(connection, tenant_id, cards)
            return cards, lead_plan(connection, tenant_id, lead)

        cards, plan = await database.run_sync(read)
        for card in cards:
            if card.state != "pending" or not now - AUTO_FRESH < card.root_at <= now - timedelta(
                minutes=minutes
            ):
                continue
            due = next_call(card, plan, now)
            if due is None or due < now - timedelta(days=1):
                continue
            differs = card.due_at is not None and abs(card.due_at - due) > SAME
            instead_of = plan.preset if card.kind == "call_back" else None
            planned = lead.next_action_at if card.kind == "call_back" else None
            note = _note(card, auto=True, extra=None, heard_at=card.due_at if differs else None)
            try:
                async with database.begin_nested():
                    task = await _make_task(
                        desk, card, plan, kind=card.kind, due=due, note=note, auto=True
                    )
                    marks: dict[str, Any] = {"via": AUTO_VIA, "task_id": str(task.id)}
                    if instead_of is not None:
                        marks["instead_of"] = instead_of.isoformat()
                    # The next call is where it was already: nothing to tell the seller.
                    if planned is not None and abs(planned - due) <= SAME:
                        marks["as_planned"] = True
                    await database.run_sync(
                        lambda session, card=card, marks=marks: _write_answers(
                            session.connection(),
                            card,
                            decision="auto_filled",
                            person_id=None,
                            command_id=uuid5(card.root_id, AUTO_KEY),
                            value=marks,
                            shown=None,
                            now=now,
                        )
                    )
            except (CommitmentError, DeskError, IntegrityError):
                # A closed lead, a time out of range, or someone answering just now: the
                # card stays as it is.
                continue
            added += 1
    return added


async def run_pass(sessions: Any, now: datetime) -> int:
    """One locked pass in its own transaction (one runner across API processes)."""
    async with sessions() as database, database.begin():
        if not await database.scalar(
            text("SELECT pg_try_advisory_xact_lock(:a, :b)"), {"a": LOCK[0], "b": LOCK[1]}
        ):
            return 0
        return await add_unanswered(database, now)


AUTO_TICK: Final = 60  # seconds between passes


async def run_auto(sessions: Any, stop: asyncio.Event, *, every: int = AUTO_TICK) -> None:
    """Every minute, for the API's lifetime: unanswered cards add themselves."""
    with suppress(TimeoutError):
        await asyncio.wait_for(stop.wait(), timeout=every)
    while not stop.is_set():
        try:
            added = await run_pass(sessions, datetime.now(UTC))
            if added:
                log.info("call commitments added %d unanswered after-call items", added)
        except Exception:  # noqa: BLE001 - the loop must survive a bad pass
            log.warning("call commitments pass failed")
        with suppress(TimeoutError):
            await asyncio.wait_for(stop.wait(), timeout=every)
