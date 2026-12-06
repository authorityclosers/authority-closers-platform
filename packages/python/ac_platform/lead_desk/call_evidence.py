"""P0-1: native call pins, immutable phone evidence and explicit manual confirmation."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping, Sequence
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any
from uuid import UUID, uuid5

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .contracts import CallConfirmation, PhoneLogCall, PhoneLogged
from .models import LeadEvent

if TYPE_CHECKING:
    from .store import CallRow, LeadDesk

EVIDENCE = "phone_evidence_for"
MANUAL = "call_confirmation_for"
NAMESPACE = UUID("67e814cc-6fca-43b7-8872-15da3432b62b")
FIELDS = (
    "confirmation",
    "duration_seconds",
    "connected",
    "ring_seconds",
    "raw_type",
    "log_id",
    "started_at",
)


def values(call: PhoneLogCall) -> dict[str, Any]:
    known = call.confirmation == "call_log"
    return {
        "confirmation": call.confirmation,
        "duration_seconds": call.duration_seconds if known else 0,
        "connected": call.duration_seconds > 0 and call.direction in {"outgoing", "incoming"}
        if known
        else None,
        "ring_seconds": call.ring_seconds,
        "raw_type": call.raw_type,
        "log_id": call.log_id,
        **({"started_at": call.started_at.isoformat()} if known else {}),
    }


def overlay(base: Mapping[str, Any], markers: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    """A late missing-log retry cannot undo measured evidence or the seller's answer."""
    result = dict(base)
    manual: bool | None = None
    for marker in markers:
        if marker.get(MANUAL):
            manual = (
                marker.get("connected") if isinstance(marker.get("connected"), bool) else manual
            )
        elif marker.get(EVIDENCE):
            if (
                result.get("confirmation") == "call_log"
                and marker.get("confirmation") == "not_confirmed"
            ):
                continue
            old_log, new_log = result.get("log_id"), marker.get("log_id")
            if old_log and new_log and old_log != new_log and not str(old_log).startswith("app-"):
                continue  # A later provider row is another call, never this call's replacement.
            result.update(
                {
                    key: marker[key]
                    for key in FIELDS
                    if key in marker
                    and not (
                        key in {"ring_seconds", "raw_type"}
                        and marker[key] is None
                        and result.get(key) is not None
                    )
                }
            )
    if result.get("confirmation") == "not_confirmed" and manual is not None:
        result.update(confirmation="manual", connected=manual)
    return result


async def evidence_for(
    db: AsyncSession,
    tenant_id: UUID,
    ids: Sequence[UUID],
) -> dict[str, list[dict[str, Any]]]:
    result: dict[str, list[dict[str, Any]]] = {}
    for at in range(0, len(ids), 1000):
        wanted = [str(value) for value in ids[at : at + 1000]]
        rows = await db.scalars(
            select(LeadEvent)
            .where(
                LeadEvent.tenant_id == tenant_id,
                LeadEvent.kind == "edited",
                (
                    LeadEvent.data[EVIDENCE].as_string().in_(wanted)
                    | LeadEvent.data[MANUAL].as_string().in_(wanted)
                    | LeadEvent.data["timed_call"].as_string().in_(wanted)
                ),
            )
            .order_by(LeadEvent.created_at, LeadEvent.id)
        )
        for event in rows:
            marker = event.data
            target = marker.get(EVIDENCE) or marker.get(MANUAL)
            if (
                not target
                and marker.get("timed_call")
                and marker.get("changed") == ["call_timing"]
                and marker.get("device_id")
            ):
                seconds = marker.get("duration_seconds")
                if isinstance(seconds, int) and not isinstance(seconds, bool):
                    target = marker["timed_call"]
                    marker = {
                        **marker,
                        EVIDENCE: target,
                        "confirmation": "call_log",
                        "connected": seconds > 0,
                    }
            if target:
                result.setdefault(str(target), []).append(marker)
    return result


def call_started_at(data: Mapping[str, Any], fallback: datetime) -> datetime:
    """Provider time is a read projection; the intent/audit timestamp stays immutable."""
    value = data.get("started_at")
    if data.get("confirmation") == "call_log" and isinstance(value, str):
        try:
            started = datetime.fromisoformat(value)
        except ValueError:
            return fallback
        if started.tzinfo is not None:
            return started
    return fallback


async def project_rows(db: AsyncSession, tenant_id: UUID, rows: list[CallRow]) -> list[CallRow]:
    tracked = [row.event_id for row in rows]
    markers = await evidence_for(db, tenant_id, tracked)
    from .store import PHONE_SECONDS, is_dial

    projected = []
    for row in rows:
        data = overlay(row.data, markers.get(str(row.event_id), ()))
        if is_dial(row.data) and data.get("confirmation") == "call_log":
            data[PHONE_SECONDS] = data.get("duration_seconds", 0)
        projected.append(row._replace(data=data, at=call_started_at(data, row.at)))
    return projected


async def project_events(
    db: AsyncSession, tenant_id: UUID, events: Sequence[LeadEvent]
) -> dict[UUID, dict[str, Any]]:
    """The same immutable evidence projection for lead history and touch/API surfaces."""
    from .store import CallRow

    rows = [
        CallRow(event.id, event.actor_person_id, event.lead_id, event.created_at, event.data)
        for event in events
        if event.kind == "call"
    ]
    return {row.event_id: row.data for row in await project_rows(db, tenant_id, rows)}


async def ingest(desk: LeadDesk, device: UUID, call: PhoneLogCall) -> tuple[PhoneLogged, bool]:
    from .capture import normalise_phone
    from .errors import DeskError
    from .list_tools import contact_numbers

    if call.app_call_id is None or call.lead_id is None or not call.in_app:
        raise DeskError(422, "A tracked call needs its native pin and lead.")
    if call.direction != "outgoing":
        raise DeskError(422, "An app dial must be outgoing.")
    if not desk.now - timedelta(days=3650) <= call.started_at <= desk.now + timedelta(minutes=5):
        raise DeskError(422, "The call's time is outside the supported history.")
    # Lock before reading the command, including concurrent native/browser requests.
    lead = await desk._lead(call.lead_id, lock=True)
    if not (desk.viewer.can_manage or lead.owner_person_id == desk.viewer.person_id):
        raise DeskError(403, "Only the lead's owner or a manager can log this call.")
    _, config = await desk.settings()
    phone = normalise_phone(call.number, default_country=str(config.get("default_country") or "91"))
    if phone is None or phone not in contact_numbers(
        lead.phone, lead.payload, default_country=str(config.get("default_country") or "91")
    ):
        raise DeskError(409, "This number no longer belongs to that lead.")
    event = await desk._command_seen(call.app_call_id)
    created = event is None
    if event is not None and (
        event.lead_id != lead.id
        or event.actor_person_id != desk.viewer.person_id
        or event.kind != "call"
    ):
        raise DeskError(409, "This call id belongs to another call.")
    data = values(call)
    if event is None:
        lead.calls += 1
        lead.revision += 1
        lead.updated_at = desk.now
        lead.first_contact_at = min(lead.first_contact_at or call.started_at, call.started_at)
        lead.last_contact_at = max(lead.last_contact_at or call.started_at, call.started_at)
        event = desk._event(
            lead,
            "call",
            {
                "via": "phone",
                "direction": "outgoing",
                "device_id": str(device),
                "app_call_id": str(call.app_call_id),
                **data,
            },
            actor=desk.viewer.person_id,
            command_id=call.app_call_id,
            at=call.started_at,
        )
        await desk.db.flush()
        from . import outreach

        await outreach.phone_calls(desk, [(lead, event)])
    else:
        if (
            not event.created_at - timedelta(seconds=15)
            <= call.started_at
            <= event.created_at + timedelta(seconds=120)
        ):
            raise DeskError(409, "This provider row is outside the native dial window.")
        markers = await evidence_for(desk.db, desk.tenant_id, [event.id])
        current = overlay(event.data, markers.get(str(event.id), ()))
        bound = current.get("log_id")
        if bound and bound != f"app-{call.app_call_id}" and bound != call.log_id:
            raise DeskError(409, "This native call already belongs to another provider row.")
        await append_evidence(desk, lead, event.id, device, data)
    await desk.db.flush()
    return PhoneLogged(
        log_id=call.log_id, lead_id=lead.id, event_id=event.id, connected=data["connected"] is True
    ), created


async def append_evidence(
    desk: LeadDesk,
    lead: Any,
    event_id: UUID,
    device: UUID,
    data: dict[str, Any],
) -> None:
    # Each distinct reading is immutable; a lost reply reuses its marker.
    digest = hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()
    key = uuid5(NAMESPACE, f"{desk.tenant_id}:{event_id}:{device}:{digest}")
    if await desk._command_seen(key) is None:
        lead.revision += 1
        lead.updated_at = desk.now
        desk._event(
            lead,
            "edited",
            {"changed": ["call_evidence"], EVIDENCE: str(event_id), **data},
            actor=desk.viewer.person_id,
            command_id=key,
        )


async def confirm(desk: LeadDesk, lead_id: UUID, event_id: UUID, command: CallConfirmation) -> None:
    from .errors import DeskError

    lead = await desk._lead(lead_id, lock=True)
    event = await desk.db.scalar(
        select(LeadEvent).where(
            LeadEvent.tenant_id == desk.tenant_id,
            LeadEvent.lead_id == lead.id,
            LeadEvent.id == event_id,
            LeadEvent.kind == "call",
        )
    )
    if event is None:
        raise DeskError(404, "That call isn't on this lead.")
    if event.actor_person_id != desk.viewer.person_id:
        raise DeskError(403, "Only the caller can confirm their call.")
    previous = await desk._command_seen(command.command_id)
    if previous is not None:
        if previous.data.get(MANUAL) != str(event.id):
            raise DeskError(409, "That answer id was used for another call.")
        return
    markers = await evidence_for(desk.db, desk.tenant_id, [event.id])
    current = overlay(event.data, markers.get(str(event.id), ()))
    if current.get("confirmation") not in {"not_confirmed", "manual"}:
        raise DeskError(409, "This call already has a measured result.")
    desk._event(
        lead,
        "edited",
        {"changed": ["call_confirmation"], MANUAL: str(event.id), "connected": command.connected},
        actor=desk.viewer.person_id,
        command_id=command.command_id,
    )
    await desk.db.flush()


async def confirmation_rates(
    db: AsyncSession, tenant: UUID, since: datetime
) -> dict[UUID, dict[str, Any]]:
    events = list(
        await db.scalars(
            select(LeadEvent).where(
                LeadEvent.tenant_id == tenant,
                LeadEvent.kind == "call",
                LeadEvent.created_at >= since,
                LeadEvent.data["confirmation"].as_string().is_not(None),
            )
        )
    )
    markers = await evidence_for(db, tenant, [event.id for event in events])
    counts: dict[UUID, dict[str, Any]] = {}
    for event in events:
        if event.actor_person_id is None:
            continue
        row = counts.setdefault(
            event.actor_person_id,
            {"calls": 0, "automatic": 0, "manual": 0, "not_confirmed": 0, "rate": None},
        )
        state = overlay(event.data, markers.get(str(event.id), ())).get("confirmation")
        row["calls"] += 1
        row[
            "automatic"
            if state == "call_log"
            else "manual"
            if state == "manual"
            else "not_confirmed"
        ] += 1
    for row in counts.values():
        row["rate"] = round(100 * row["automatic"] / row["calls"], 1)
    return counts
