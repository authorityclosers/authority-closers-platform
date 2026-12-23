"""Today's connected lead calls with no recording yet (owner, 30 Oct 2026, fix 5: "if a
connected call has no recording file after 2 minutes, show the rep a banner ... the owner
sees a calls without recordings today count").

A connected call with a lead (capture_stuck.expects_recording) that ended at least two
minutes ago, India time today, and has no recording attached is "missing": the seller's
phone most likely isn't recording calls. Counted per seller, never naming the lead, its
number or the audio. Private and sample calls are left out, as on the seller's own screens.
Read-only and bounded.

The calls a seller makes are the count beside Home's Tried. Answered calls in expect a
recording just the same and are counted apart, so that count never passes Tried.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import String, and_, cast, exists, select
from sqlalchemy.orm import aliased

from ac_platform.lead_desk.capture_stuck import expects_recording
from ac_platform.lead_desk.models import LeadEvent

# The owner's two minutes: past this, a recording that hasn't been found isn't coming.
WAIT = timedelta(minutes=2)
INDIA = ZoneInfo("Asia/Kolkata")
LIMIT = 2000


@dataclass(frozen=True, slots=True)
class Missing:
    total: int = 0
    by_person: dict[UUID, int] = field(default_factory=dict)
    latest: dict[UUID, datetime] = field(default_factory=dict)
    # Each counted call's seller and lead, so a screen showing one side counts that
    # side's (owner, 4 Nov 2026, #174: 11 on Cold beside Inbound's 0 tried).
    calls: tuple[tuple[UUID, UUID], ...] = ()
    # Answered calls in with no recording, apart from the calls above.
    incoming_by_person: dict[UUID, int] = field(default_factory=dict)
    # Of all these, the calls whose recording the phone found and the server refused
    # ("found, not attached", G2, 10 Dec 2026): the phone records, the call wasn't matched.
    refused_by_person: dict[UUID, int] = field(default_factory=dict)

    @property
    def incoming(self) -> int:
        return sum(self.incoming_by_person.values())


def day_start(now: datetime) -> datetime:
    """Midnight India time today, in UTC."""
    local = now.astimezone(INDIA)
    return datetime.combine(local.date(), time(0), INDIA).astimezone(UTC)


def _utc(at: datetime) -> datetime:
    return at.replace(tzinfo=UTC) if at.tzinfo is None else at.astimezone(UTC)


def lacks_recording(at: datetime, data: dict[str, Any], now: datetime) -> bool:
    """A connected lead call, made or answered, that ended at least WAIT ago and expects a
    recording."""
    if not expects_recording(data):
        return False
    ended = _utc(at) + timedelta(seconds=float(data.get("duration_seconds") or 0))
    return now - ended >= WAIT


def is_missing(at: datetime, data: dict[str, Any], now: datetime) -> bool:
    """The same for a call the seller made. Calls in are counted apart: Home's Tried counts
    the calls a seller makes."""
    from ac_platform.lead_desk.store import call_out  # the store imports half the app

    return call_out(data) and lacks_recording(at, data, now)


@dataclass(frozen=True, slots=True)
class MissingCall:
    """One connected call with no recording: its lead, when, how long (never the number)."""

    event_id: UUID
    lead_id: UUID
    person_id: UUID
    at: datetime
    seconds: int
    # Its recording was found and refused (capture_refusals): "found, not attached".
    refused: bool = False


@dataclass(frozen=True, slots=True)
class Today:
    """Home's own calls today (persona QA, 31 Oct 2026: the banner said "2 calls have no
    recording" while Home said "Tried 0"): how many each seller tried, and the connected
    ones still without a recording."""

    tried: dict[UUID, int] = field(default_factory=dict)
    missing: Missing = field(default_factory=Missing)
    # The missing calls themselves, newest first (teardown 13, ph1-27).
    items: tuple[MissingCall, ...] = ()
    # The answered calls in with no recording, newest first.
    incoming: tuple[MissingCall, ...] = ()


def tally(rows: Any, recorded: set[str], now: datetime) -> Today:
    """From the calls Home lists (``LeadDesk._call_rows``): tried per seller, and the
    connected ones that ended two minutes ago with no recording attached; the answered
    calls in apart."""
    from ac_platform.lead_desk.store import TALKED, call_answered, call_out, call_seconds

    tried: Counter[UUID] = Counter()
    items: list[MissingCall] = []
    incoming: list[MissingCall] = []
    latest: dict[UUID, datetime] = {}
    for row in rows:
        if row.actor is None:
            continue
        made = call_out(row.data)
        if made:
            tried[row.actor] += 1
        if (
            str(row.event_id) in recorded
            # "We talked" still expects its recording, though it isn't Connected alone.
            or not (call_answered(row.data) or row.data.get(TALKED) is True)
            or not lacks_recording(row.at, row.data, now)
        ):
            continue
        at = _utc(row.at)
        call = MissingCall(row.event_id, row.lead_id, row.actor, at, call_seconds(row.data))
        if not made:
            incoming.append(call)
            continue
        items.append(call)
        if row.actor not in latest or at > latest[row.actor]:
            latest[row.actor] = at
    return Today(
        tried=dict(tried),
        missing=Missing(
            total=len(items),
            by_person=_each(items),
            latest=latest,
            incoming_by_person=_each(incoming),
        ),
        items=_newest(items),
        incoming=_newest(incoming),
    )


def _each(calls: Iterable[MissingCall]) -> dict[UUID, int]:
    return dict(Counter(call.person_id for call in calls))


def _newest(calls: Iterable[MissingCall]) -> tuple[MissingCall, ...]:
    return tuple(sorted(calls, key=lambda call: call.at, reverse=True))


async def calls_today(
    database: Any,
    *,
    tenant_id: UUID,
    person_id: UUID,
    role: str,
    now: datetime,
    team: bool = False,
    day: date | None = None,
) -> Today:
    """Today's calls exactly as Home and Recent Calls read them (the same rows, the same
    privacy and undo rules): the person's own, or the team's for those who see it. With a
    day (India), that day's calls instead (the bell's reminder, ph1-27)."""
    from ac_platform.lead_desk.store import LeadDesk, Viewer

    desk = LeadDesk(
        database, Viewer(person_id=person_id, tenant_id=tenant_id, role=role, name=""), now=now
    )
    start = day_start(now) if day is None else datetime.combine(day, time(0), INDIA).astimezone(UTC)
    end = min(start + timedelta(days=1), now + timedelta(microseconds=1))
    rows = await desk._call_rows(start, end, team=team)
    return await with_refusals(
        database, tenant_id, tally(rows, await recorded_calls(database, tenant_id, rows), now)
    )


async def with_refusals(database: Any, tenant_id: UUID, today: Today) -> Today:
    """The missing calls whose recording was found and refused, marked (G2, 10 Dec 2026)."""
    from ac_platform.lead_desk.capture_refusals import Call, refused_calls

    every = (*today.items, *today.incoming)
    if not every:
        return today
    refused = await refused_calls(
        database,
        [Call(item.event_id, tenant_id, item.lead_id, item.person_id, item.at) for item in every],
    )
    if not refused:
        return today

    def marked(items: tuple[MissingCall, ...]) -> tuple[MissingCall, ...]:
        return tuple(replace(item, refused=item.event_id in refused) for item in items)

    return replace(
        today,
        items=marked(today.items),
        incoming=marked(today.incoming),
        missing=replace(
            today.missing,
            refused_by_person=_each(item for item in every if item.event_id in refused),
        ),
    )


async def recorded_calls(database: Any, tenant_id: UUID, rows: Any) -> set[str]:
    """Which of these calls (``LeadDesk._call_rows``) have a recording attached, by id."""
    ids = [str(row.event_id) for row in rows]
    if not ids:
        return set()
    found = await database.scalars(
        select(LeadEvent.data["for_call"].as_string()).where(
            LeadEvent.tenant_id == tenant_id,
            LeadEvent.kind == "call",
            LeadEvent.data["for_call"].as_string().in_(ids),
            LeadEvent.data["recording"].as_boolean().is_(True),
        )
    )
    return {value for value in found.all() if value}


async def missing_today(
    database: Any, *, tenant_id: UUID, now: datetime, person_id: UUID | None = None
) -> Missing:
    """Calls without a recording today in this organisation (or one seller's)."""
    from ac_platform.lead_desk.store import PRIVATE_CALL  # the store imports half the app

    since = day_start(now)
    attachment = aliased(LeadEvent)
    query = select(
        LeadEvent.id,
        LeadEvent.actor_person_id,
        LeadEvent.lead_id,
        LeadEvent.data,
        LeadEvent.created_at,
    ).where(
        LeadEvent.tenant_id == tenant_id,
        LeadEvent.kind == "call",
        LeadEvent.created_at >= since,
        LeadEvent.created_at <= now - WAIT,
        ~exists().where(
            and_(
                attachment.tenant_id == LeadEvent.tenant_id,
                attachment.kind == "call",
                attachment.data["for_call"].as_string() == cast(LeadEvent.id, String),
                attachment.data["recording"].as_boolean().is_(True),
            )
        ),
    )
    if person_id is not None:
        query = query.where(LeadEvent.actor_person_id == person_id)
    rows = (await database.execute(query.order_by(LeadEvent.created_at.desc()).limit(LIMIT))).all()
    candidates = [
        row
        for row in rows
        if row.actor_person_id is not None
        and isinstance(row.data, dict)
        and is_missing(row.created_at, row.data, now)
    ]
    if not candidates:
        return Missing()
    # Calls their sellers marked private (the newest marker wins), as the seller's screens.
    private: dict[str, bool] = {}
    for data in (
        await database.scalars(
            select(LeadEvent.data)
            .where(
                LeadEvent.tenant_id == tenant_id,
                LeadEvent.kind == "edited",
                LeadEvent.created_at >= since,
            )
            .order_by(LeadEvent.created_at)
        )
    ).all():
        call = data.get(PRIVATE_CALL) if isinstance(data, dict) else None
        if isinstance(call, str):
            private[call] = data.get("private") is True
    counted = [row for row in candidates if not private.get(str(row.id))]
    by_person = Counter(row.actor_person_id for row in counted)
    latest: dict[UUID, datetime] = {}
    for row in counted:
        at = _utc(row.created_at)
        if row.actor_person_id not in latest or at > latest[row.actor_person_id]:
            latest[row.actor_person_id] = at
    return Missing(
        total=len(counted),
        by_person=dict(by_person),
        latest=latest,
        calls=tuple((row.actor_person_id, row.lead_id) for row in counted),
    )


async def lead_names(database: Any, tenant_id: UUID, ids: list[UUID]) -> dict[UUID, str]:
    """The leads' names, for the seller's own list of calls without a recording."""
    from ac_platform.lead_desk.models import Lead

    if not ids:
        return {}
    rows = (
        await database.execute(
            select(Lead.id, Lead.name).where(Lead.tenant_id == tenant_id, Lead.id.in_(ids))
        )
    ).all()
    return {row.id: row.name for row in rows}
