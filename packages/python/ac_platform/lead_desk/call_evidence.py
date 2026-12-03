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
FIELDS = ("confirmation", "duration_seconds", "connected", "ring_seconds", "raw_type", "log_id")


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
            result.update({key: marker[key] for key in FIELDS if key in marker})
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
                ),
            )
            .order_by(LeadEvent.created_at, LeadEvent.id)
        )
        for event in rows:
            key = str(event.data.get(EVIDENCE) or event.data.get(MANUAL))
            result.setdefault(key, []).append(event.data)
    return result


async def project_rows(db: AsyncSession, tenant_id: UUID, rows: list[CallRow]) -> list[CallRow]:
    tracked = [row.event_id for row in rows if row.data.get("confirmation") is not None]
    markers = await evidence_for(db, tenant_id, tracked)
    return [
        row._replace(data=overlay(row.data, markers.get(str(row.event_id), ())))
        if row.event_id in tracked
        else row
        for row in rows
    ]


async def ingest(desk: LeadDesk, device: UUID, call: PhoneLogCall) -> tuple[PhoneLogged, bool]:
    from .capture import normalise_phone
    from .errors import DeskError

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
    if phone is None or phone != lead.phone:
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
