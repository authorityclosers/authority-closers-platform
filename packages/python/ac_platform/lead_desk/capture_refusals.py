"""A dialler recording the server refused leaves a trail (G2, Dipak's calls, 10 Dec 2026).

``LeadDesk.recording_call`` refuses a recording it can't put on exactly one call (409/422).
The phone found and recorded the call, but nothing said so: the API logs never had the
reason, and the missing-recordings count read "no recording", as if the phone weren't
recording. Here the refusal gets a reason code and one append-only ``edited`` marker
(``REFUSED``) on the lead its number names: the one of the seller's own, else the one lead
the seller sees that holds their call at that time. So missing recordings, capture health
and Admin's stuck calls can say "found, not attached".

The marker never changes the lead (no revision, no stage, no history row: the lead's
history leaves it out), names no phone number, and is written once per recording command.
This module does not match calls: ``recording_call``'s own matching stays as it is.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, Final
from uuid import UUID, uuid5

from sqlalchemy import func, select, true

from .capture import normalise_phone
from .list_tools import contact_numbers, number_candidates
from .models import Lead, LeadEvent

if TYPE_CHECKING:
    from .contracts import RecordingCall
    from .errors import DeskError
    from .store import LeadDesk

REFUSED: Final = "capture_refused_for"
NAMESPACE: Final = UUID("d3a1f6a0-2c55-4a8e-bb7e-5f6e1c9d4a20")
# recording_call's own windows: a call this near the recording's start (or its end).
SLACK: Final = timedelta(seconds=90)
# recording_call's refusals, by their words, as short codes for logs and views.
REASONS: Final[Mapping[str, str]] = {
    "This recording's number or time cannot be matched.": "number_or_time",
    "This number must match exactly one of your leads.": "lead_not_unique",
    "This call was made before this lead was added.": "before_lead",
    "This call is private.": "private",
    "This recording belongs to another call.": "other_call",
    "Choose which call this recording belongs to.": "ambiguous_call",
}


def reason(error: DeskError) -> str:
    """The refusal's short code ("refused" for words this list doesn't know yet)."""
    return REASONS.get(str(error), "refused")


@dataclass(frozen=True, slots=True)
class Refusal:
    reason: str
    status: int
    lead_id: UUID | None
    recorded: bool


async def _lead(desk: LeadDesk, number: str) -> Lead | None:
    """The one lead of mine this number names, as recording_call reads it, else None."""
    _, config = await desk.settings()
    country = str(config.get("default_country") or "91")
    phone = normalise_phone(number, default_country=country)
    if phone is None:
        return None
    found = [
        lead
        for lead in (
            await desk.db.scalars(
                select(Lead)
                .where(
                    desk._visible(),
                    number_candidates({phone}, default_country=country),
                    true()
                    if desk.viewer.can_manage
                    else Lead.owner_person_id == desk.viewer.person_id,
                )
                .order_by(Lead.id)
            )
        ).all()
        if phone in contact_numbers(lead.phone, lead.payload, default_country=country)
    ]
    return found[0] if len(found) == 1 else None


async def record(desk: LeadDesk, command: RecordingCall, error: DeskError) -> Refusal:
    """The refusal's trail: its code, and its marker on the one lead its number names.

    A private call (the seller hid it) and a number naming no single lead, by itself or by
    the call it holds, get no marker.
    A phone's retry of the same recording (its command id) adds nothing."""
    code = reason(error)
    lead: Lead | None = None
    if code == "lead_not_unique":
        lead = await _holding(desk, command)
    elif code not in {"number_or_time", "private"}:
        lead = await _lead(desk, command.number)
    if lead is None:
        return Refusal(code, error.status, None, False)
    key = uuid5(NAMESPACE, f"{desk.tenant_id}:{desk.viewer.person_id}:{command.command_id}")
    if await desk._command_seen(key) is not None:
        return Refusal(code, error.status, lead.id, False)
    desk._event(
        lead,
        "edited",
        {
            "changed": ["capture_refused"],
            REFUSED: str(command.command_id),
            "reason": code,
            "status": error.status,
            "started_at": command.started_at.isoformat(),
            "duration_seconds": command.duration_seconds,
        },
        actor=desk.viewer.person_id,
        command_id=key,
    )
    await desk.db.flush()
    return Refusal(code, error.status, lead.id, True)


async def _holding(desk: LeadDesk, command: RecordingCall) -> Lead | None:
    """When the number names no single lead of the seller's own: the one lead they see with
    this number, one nobody owns yet included, that holds their own call at the recording's
    time (recording_call's own window), else None. A call they made private names no lead."""
    from .list_tools import contact_numbers, number_candidates

    _, config = await desk.settings()
    country = str(config.get("default_country") or "91")
    phone = normalise_phone(command.number, default_country=country)
    if phone is None:
        return None
    start = _utc(command.started_at)
    rows = (
        await desk.db.execute(
            select(Lead, LeadEvent)
            .join(
                LeadEvent,
                (LeadEvent.tenant_id == Lead.tenant_id) & (LeadEvent.lead_id == Lead.id),
            )
            .where(
                desk._visible(),
                number_candidates({phone}, default_country=country),
                LeadEvent.actor_person_id == desk.viewer.person_id,
                LeadEvent.kind == "call",
                LeadEvent.created_at >= start - SLACK,
                LeadEvent.created_at <= start + timedelta(seconds=command.duration_seconds) + SLACK,
            )
        )
    ).all()
    calls = [
        (lead, event)
        for lead, event in rows
        if phone in contact_numbers(lead.phone, lead.payload, default_country=country)
        and isinstance(event.data, Mapping)
        and not event.data.get("recording")
        and not event.data.get("simulated")
    ]
    if len({lead.id for lead, _ in calls}) != 1:
        return None
    lead = calls[0][0]
    private = await desk._private_calls(lead_id=lead.id)
    return None if all(str(event.id) in private for _, event in calls) else lead


@dataclass(frozen=True, slots=True)
class Call:
    """A call to check: its event, workspace, lead, seller and start."""

    event_id: UUID
    tenant_id: UUID
    lead_id: UUID
    actor: UUID | None
    at: datetime


def _utc(at: datetime) -> datetime:
    return at.replace(tzinfo=UTC) if at.tzinfo is None else at.astimezone(UTC)


def _window(data: Mapping[str, Any]) -> tuple[datetime, datetime] | None:
    try:
        start = _utc(datetime.fromisoformat(str(data["started_at"])))
        seconds = int(data.get("duration_seconds") or 0)
    except (KeyError, TypeError, ValueError):
        return None
    return start - SLACK, start + timedelta(seconds=seconds) + SLACK


async def refused_calls(db: Any, calls: Iterable[Call]) -> set[UUID]:
    """Which of these calls had a recording found and refused: the same seller and lead,
    starting inside the refused recording's window (recording_call's own 90 seconds either
    side). Read-only, one statement."""
    wanted = [call for call in calls if call.actor is not None]
    if not wanted:
        return set()
    since = min(_utc(call.at) for call in wanted) - timedelta(days=1)
    markers = (
        await db.execute(
            select(
                LeadEvent.tenant_id, LeadEvent.lead_id, LeadEvent.actor_person_id, LeadEvent.data
            ).where(
                LeadEvent.tenant_id.in_({call.tenant_id for call in wanted}),
                LeadEvent.lead_id.in_({call.lead_id for call in wanted}),
                LeadEvent.kind == "edited",
                LeadEvent.created_at >= since,
                LeadEvent.data[REFUSED].as_string().is_not(None),
            )
        )
    ).all()
    windows: dict[tuple[UUID, UUID, UUID], list[tuple[datetime, datetime]]] = {}
    for tenant, lead, actor, data in markers:
        span = _window(data) if isinstance(data, Mapping) and actor is not None else None
        if span is not None:
            windows.setdefault((tenant, lead, actor), []).append(span)
    found: set[UUID] = set()
    for call in wanted:
        assert call.actor is not None
        at = _utc(call.at)
        if any(
            start <= at <= end
            for start, end in windows.get((call.tenant_id, call.lead_id, call.actor), ())
        ):
            found.add(call.event_id)
    return found


async def refused_by_person(db: Any, tenant_id: UUID, since: datetime) -> dict[UUID, int]:
    """Recordings each seller's phone found that the server refused, since a moment."""
    rows = (
        await db.execute(
            select(LeadEvent.actor_person_id, func.count())
            .where(
                LeadEvent.tenant_id == tenant_id,
                LeadEvent.kind == "edited",
                LeadEvent.created_at >= since,
                LeadEvent.data[REFUSED].as_string().is_not(None),
                LeadEvent.actor_person_id.is_not(None),
            )
            .group_by(LeadEvent.actor_person_id)
        )
    ).all()
    return {person: int(count) for person, count in rows}
