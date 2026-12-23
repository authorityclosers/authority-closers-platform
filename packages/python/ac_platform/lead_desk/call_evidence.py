"""P0-1: native call pins, immutable phone evidence and explicit manual confirmation."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping, Sequence
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any
from uuid import UUID, uuid4, uuid5

import structlog
from sqlalchemy import ARRAY, String, func, literal, or_, select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from .contracts import CallConfirmation, PhoneLogCall, PhoneLogged
from .models import LeadEvent

if TYPE_CHECKING:
    from .store import CallRow, LeadDesk

EVIDENCE = "phone_evidence_for"
MANUAL = "call_confirmation_for"
# The AI heard no conversation on the call's recording (B07, 10 Dec 2026): a machine marker,
# like the phone's evidence, that reads the call as not connected (``mark_no_conversation``).
OUTCOME = "no_conversation_for"
VOICEMAIL = "voicemail"
OUTCOME_ACTION = "lead_desk.call_outcome.no_conversation"
NAMESPACE = UUID("67e814cc-6fca-43b7-8872-15da3432b62b")
OUTCOME_NAMESPACE = UUID("0b8f8a52-7a4e-4f57-9a43-3c1f0d6e2b71")
# The calls one question to the database names.
ASKED_AT_ONCE = 10_000
events_log = structlog.get_logger(__name__)  # stdlib info lines don't reach the journal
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


def voicemail(data: Mapping[str, Any]) -> bool:
    """A call its recording showed never reached a person (``OUTCOME``): not connected."""
    return data.get("connected") is False and data.get("reason") == VOICEMAIL


def overlay(base: Mapping[str, Any], markers: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    """A late missing-log retry cannot undo measured evidence or the seller's answer.

    A no-conversation marker (``OUTCOME``) wins over both: the recording itself shows
    nobody answered, so the call reads ``connected: false, reason: "voicemail"``."""
    result = dict(base)
    manual: bool | None = None
    silent = False
    for marker in markers:
        if marker.get(OUTCOME):
            silent = True
        elif marker.get(MANUAL):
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
    if silent:
        result.update(connected=False, reason=VOICEMAIL)
    return result


async def evidence_for(
    db: AsyncSession,
    tenant_id: UUID,
    ids: Sequence[UUID],
) -> dict[str, list[dict[str, Any]]]:
    """What came in later about each of these calls, by the call's id, oldest first."""
    result: dict[str, list[dict[str, Any]]] = {}
    for at in range(0, len(ids), ASKED_AT_ONCE):
        # One list for the database to look in, however many calls: a period's numbers ask
        # for thousands.
        wanted = [str(value) for value in ids[at : at + ASKED_AT_ONCE]]
        these = select(func.unnest(literal(wanted, ARRAY(String))))
        rows = await db.scalars(
            select(LeadEvent.data)
            .where(
                LeadEvent.tenant_id == tenant_id,
                LeadEvent.kind == "edited",
                or_(
                    *(
                        LeadEvent.data[key].as_string().in_(these)
                        for key in (EVIDENCE, MANUAL, OUTCOME, "timed_call")
                    )
                ),
            )
            .order_by(LeadEvent.created_at, LeadEvent.id)
        )
        for marker in rows:
            target = marker.get(EVIDENCE) or marker.get(MANUAL) or marker.get(OUTCOME)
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
    country = str(config.get("default_country") or "91")
    phone = normalise_phone(call.number, default_country=country)
    numbers = contact_numbers(lead.phone, lead.payload, default_country=country)
    dialled = lead.id
    if lead.merged_into_id is not None:
        # Dialled before its lead was merged into another: the call goes where its dial went.
        kept = await desk._live(lead, lock=True)
        if desk.viewer.can_manage or kept.owner_person_id == desk.viewer.person_id:
            lead = kept
            numbers += contact_numbers(lead.phone, lead.payload, default_country=country)
    if phone is None or phone not in numbers:
        raise DeskError(409, "This number no longer belongs to that lead.")
    # Made with a number (or on the page) of a lead merged into this one: the call notes it,
    # so it goes back with that lead if the merge is taken back (merging.py).
    from . import merging

    came_with = await merging.came_with(desk, {phone: lead})
    merged = merging.mark(came_with.get(phone) or (dialled if dialled != lead.id else None))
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
        from .store import CALL_REVISION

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
                # The phone's own write: an after-call sheet open on the lead still saves.
                CALL_REVISION: lead.revision,
                **merged,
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
        await append_evidence(desk, lead, event.id, device, data, merged=merged)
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
    *,
    merged: Mapping[str, Any] | None = None,
) -> None:
    from .store import CALL_REVISION

    # Each distinct reading is immutable; a lost reply reuses its marker.
    digest = hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()
    key = uuid5(NAMESPACE, f"{desk.tenant_id}:{event_id}:{device}:{digest}")
    if await desk._command_seen(key) is None:
        lead.revision += 1
        lead.updated_at = desk.now
        # Marked as the phone's write, so the after-call Save made over it still goes
        # (``LeadDesk._only_call_writes``; SX-AFTERCALL, 19 Dec 2026).
        desk._event(
            lead,
            "edited",
            {
                "changed": ["call_evidence"],
                EVIDENCE: str(event_id),
                **data,
                CALL_REVISION: lead.revision,
                **(merged or {}),
            },
            actor=desk.viewer.person_id,
            command_id=key,
        )


async def confirm(desk: LeadDesk, lead_id: UUID, event_id: UUID, command: CallConfirmation) -> None:
    """The seller's "We talked" or "No answer" for a call the phone couldn't measure.

    A call the phone measured meanwhile (its call log came in while the after-call sheet
    was open) keeps the phone's result: nothing is written and nothing is refused, so the
    seller's Save goes on (SX-AFTERCALL, 19 Dec 2026: "This call already has a measured
    result" stopped the result, stage and follow-up from saving)."""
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
        return  # The phone's result stays.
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


_SUBMISSIONS = text(
    """
    SELECT submission_id FROM conversation_guest_submissions
    WHERE tenant_id = :tenant AND recording_id = :recording
    """
)


async def recording_calls(
    db: AsyncSession, tenant_id: UUID, submission_ids: Sequence[UUID]
) -> list[LeadEvent]:
    """The lead calls these recordings belong to: the call event a recording names
    (``for_call``, same lead), else the recording's own call event. Sample calls aside."""
    wanted = [str(value) for value in submission_ids]
    if not wanted:
        return []
    events = (
        await db.scalars(
            select(LeadEvent).where(
                LeadEvent.tenant_id == tenant_id,
                LeadEvent.kind == "call",
                LeadEvent.data["submission_id"].as_string().in_(wanted),
            )
        )
    ).all()
    calls: dict[UUID, LeadEvent] = {}
    parents: dict[UUID, UUID] = {}
    for event in events:
        if not isinstance(event.data, dict) or event.data.get("simulated") is True:
            continue
        parent = event.data.get("for_call")
        if parent is None:
            calls[event.id] = event
            continue
        try:
            parents[UUID(str(parent))] = event.lead_id
        except ValueError:
            continue
    if parents:
        for event in (
            await db.scalars(
                select(LeadEvent).where(
                    LeadEvent.tenant_id == tenant_id,
                    LeadEvent.kind == "call",
                    LeadEvent.id.in_(list(parents)),
                )
            )
        ).all():
            if parents.get(event.id) == event.lead_id and isinstance(event.data, dict):
                calls[event.id] = event
    return list(calls.values())


async def mark_no_conversation(
    db: AsyncSession,
    *,
    tenant_id: UUID,
    recording_id: UUID,
    submission_ids: Sequence[UUID],
    now: datetime,
    max_seconds: int,
) -> list[UUID]:
    """The calls these recordings belong to, marked not connected (B07, 10 Dec 2026).

    The AI held the recording as no conversation (a carrier voicemail, a network message).
    Its call is the call event the recording names (``for_call``), else the recording's own
    call event. Each gets one append-only ``edited`` marker (``OUTCOME``) that the read
    projection (``overlay``) turns into ``connected: false, reason: "voicemail"``, and one
    system audit event; the call's own event is never changed. Idempotent: the marker's
    command id is fixed per call and recording, and a call already read as voicemail, or
    whose phone measured more than ``max_seconds`` of talk, is left alone. The lead's
    revision stays as it is, so an after-call sheet open on the lead still saves (G8).
    Returns the calls marked now."""
    from ac_platform.audit.service import AuditRepository

    from .store import call_seconds

    calls = {call.id: call for call in await recording_calls(db, tenant_id, submission_ids)}
    if not calls:
        return []
    markers = await evidence_for(db, tenant_id, list(calls))
    audit = AuditRepository(db)
    marked: list[UUID] = []
    for call in sorted(calls.values(), key=lambda event: str(event.id)):
        current = overlay(call.data, markers.get(str(call.id), ()))
        if voicemail(current) or call_seconds(current) > max_seconds:
            continue
        inserted = await db.scalar(
            pg_insert(LeadEvent)
            .values(
                id=uuid4(),
                tenant_id=tenant_id,
                lead_id=call.lead_id,
                kind="edited",
                actor_person_id=None,
                command_id=uuid5(OUTCOME_NAMESPACE, f"{tenant_id}:{call.id}:{recording_id}"),
                data={
                    "changed": ["call_outcome"],
                    OUTCOME: str(call.id),
                    "connected": False,
                    "reason": VOICEMAIL,
                    "recording_id": str(recording_id),
                    "via": "call_ai",
                },
                created_at=now,
            )
            .on_conflict_do_nothing(
                index_elements=[LeadEvent.tenant_id, LeadEvent.command_id],
                index_where=LeadEvent.command_id.is_not(None),
            )
            .returning(LeadEvent.id)
        )
        if inserted is None:
            continue
        await audit.append(
            tenant_id=tenant_id,
            actor_person_id=None,
            actor_type="system",
            action=OUTCOME_ACTION,
            resource_type="lead_desk_call",
            resource_id=call.id,
            payload={
                "lead_id": str(call.lead_id),
                "recording_id": str(recording_id),
                "connected": False,
                "reason": VOICEMAIL,
            },
            now=now,
        )
        marked.append(call.id)
    return marked


async def held_no_conversation(
    db: AsyncSession,
    *,
    tenant_id: UUID,
    recording_id: UUID,
    transcript: Mapping[str, Any],
    now: datetime,
) -> list[UUID]:
    """The processing plan held this recording as no conversation: when it is short enough
    to be a voicemail (``call_ai.policy.voicemail``), mark its lead calls not connected.

    Best effort in its own savepoint: a failure here is logged and never stops the plan's
    hold (a later run of the data-change script finds the call)."""
    from ac_platform.call_ai import policy

    if not policy.voicemail(transcript):
        return []
    try:
        async with db.begin_nested():
            submissions = list(
                (
                    await db.scalars(_SUBMISSIONS, {"tenant": tenant_id, "recording": recording_id})
                ).all()
            )
            marked = await mark_no_conversation(
                db,
                tenant_id=tenant_id,
                recording_id=recording_id,
                submission_ids=submissions,
                now=now,
                max_seconds=policy.VOICEMAIL_MAX_MS // 1000,
            )
    except SQLAlchemyError:
        events_log.warning(
            "call_outcome_no_conversation_failed",
            tenant_id=str(tenant_id),
            recording_id=str(recording_id),
        )
        return []
    if marked:
        events_log.info(
            "call_outcome_no_conversation",
            tenant_id=str(tenant_id),
            recording_id=str(recording_id),
            calls=len(marked),
        )
    return marked
