"""A lead's prospect profile: what the seller and the calls know, field by field.

Owner, 11 Dec 2026: "Prospect profiles aren't being created. Updating isn't happening."
Every call fills the profile's empty fields by itself (``policy``: heard plainly,
confidence 0.8 or more) and says where each value came from:

- ``seller``: typed on the lead or came with it, or a person kept or changed the
  call's fact. A call never overwrites it.
- ``call``: the AI filled it from a call; one tap undoes it
  (``POST /objects/{id}/undo-fill``).
- ``None``: empty.

Name, interest, company and city are the lead's own columns. Budget, timeline,
objections, the next step and family or personal notes are the calls' facts (no
column), shown here. A value from a call carries its quotes and their moment in the
recording (``evidence[].start_ms``) so the phone can play it.

Synchronous reads inside the request's transaction (``run_sync``).
"""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import select

from ac_platform.call_data import facts, policy, taxonomy
from ac_platform.call_data.engine import IST, PLACEHOLDER_NAMES
from ac_platform.call_data.models import CallObject, CallObjectDecision
from ac_platform.lead_desk.models import LeadEvent

SCHEMA = "lead-profile/1"
COLUMNS = (("name", "Name"), ("interest", "Interest"), ("company", "Company"), ("city", "City"))
FACT_FIELDS = (
    ("budget", "Budget", "money.budget"),
    ("timeline", "Timeline", "decision.timeline"),
    ("next_step", "Next step", "commitment.next_step"),
)
OBJECTIONS = "friction.objection"
PERSONAL = "person.personal_context"
PERSON = ("accepted", "edited")


def _norm(value: str | None) -> str:
    return " ".join((value or "").casefold().split())


def _iso(moment: datetime | None) -> str | None:
    return moment.astimezone(IST).isoformat() if moment is not None else None


def _call(row: Any) -> dict[str, str | None]:
    return {
        "submission_id": str(row.submission_id) if row.submission_id else None,
        "recording_id": str(row.recording_id),
    }


def _empty(key: str, label: str) -> dict[str, Any]:
    return {"key": key, "label": label, "value": None, "source": None}


def _column_fills(connection: Any, tenant_id: UUID, lead_id: UUID) -> dict[str, Any]:
    """The newest call fill of each lead column that is still the engine's (an undone
    one is not), with its fact."""
    rows = connection.execute(
        select(
            LeadEvent.data,
            LeadEvent.created_at,
            CallObject.__table__.c.id,
            CallObject.confidence,
            CallObject.submission_id,
            CallObject.recording_id,
        )
        .join(
            CallObject,
            CallObject.id == LeadEvent.data["object_id"].as_string().cast(CallObject.id.type),
        )
        .where(
            LeadEvent.tenant_id == tenant_id,
            LeadEvent.lead_id == lead_id,
            LeadEvent.kind == "edited",
            LeadEvent.data["via"].as_string() == facts.FILL_VIA,
            # A profile fill (no column) is the fact's own row below, not a column's.
            LeadEvent.data["profile"].as_string().is_(None),
            CallObject.erased_at.is_(None),
        )
        .order_by(LeadEvent.created_at)
    ).all()
    fills: dict[str, Any] = {}
    for row in rows:
        changed = row.data.get("changed") if isinstance(row.data, dict) else None
        if isinstance(changed, list) and len(changed) == 1 and isinstance(changed[0], str):
            fills[changed[0]] = row
    return fills


def _engine_still(connection: Any, object_ids: list[UUID]) -> set[UUID]:
    """Facts whose newest decision is still the engine's fill (no person answered)."""
    if not object_ids:
        return set()
    newest: dict[UUID, Any] = {}
    for row in connection.execute(
        select(
            CallObjectDecision.object_id,
            CallObjectDecision.decision,
            CallObjectDecision.actor,
        )
        .where(
            CallObjectDecision.object_id.in_(object_ids),
            CallObjectDecision.erased_at.is_(None),
        )
        .order_by(CallObjectDecision.created_at)
    ):
        newest[row.object_id] = row
    return {
        object_id
        for object_id, row in newest.items()
        if row.actor == "engine" and row.decision == "auto_filled"
    }


def lead_profile(connection: Any, tenant_id: UUID, lead: Any) -> dict[str, Any]:
    """The profile of one lead (``lead``: its Lead Desk row or view, already checked
    as visible to the viewer)."""
    lead_id = getattr(lead, "lead_id", None) or lead.id
    items = facts._items(
        connection, (CallObject.tenant_id == tenant_id) & (CallObject.lead_id == lead_id)
    )
    fields: list[dict[str, Any]] = []

    # The lead's own columns.
    fills = _column_fills(connection, tenant_id, lead_id)
    still = _engine_still(connection, [row.id for row in fills.values()])
    by_id = {item.row.id: item for item in items}
    for key, label in COLUMNS:
        value = getattr(lead, key, None)
        phone = getattr(lead, "phone", None)
        if key == "name" and (
            _norm(value) in PLACEHOLDER_NAMES or (phone and _norm(value) == _norm(phone))
        ):
            value = None
        if not value:
            field = _empty(key, label)
        else:
            fill = fills.get(key)
            from_call = (
                fill is not None
                and fill.id in still
                and _norm(str(fill.data.get("value") or "")) == _norm(value)
            )
            field = {"key": key, "label": label, "value": value, "source": "seller"}
            if from_call and fill is not None:
                field.update(
                    source="call",
                    object_id=str(fill.id),
                    confidence=float(fill.confidence),
                    at=_iso(fill.created_at),
                    call=_call(fill),
                    can_undo=True,
                    evidence=facts.quotes(by_id[fill.id]) if fill.id in by_id else [],
                )
        if key == "name":
            heard = max(
                (i for i in items if i.row.type_key == "person.name" and i.status != "rejected"),
                key=lambda i: i.row.created_at,
                default=None,
            )
            if heard is not None and _norm(heard.shown_display) != _norm(field["value"]):
                field["heard"] = heard.shown_display
        fields.append(field)

    # Facts with no column: a person's word first, else the newest call fill.
    def pick(type_key: str) -> facts.Item | None:
        mine = [i for i in items if i.row.type_key == type_key]
        person = [i for i in mine if i.status in PERSON]
        filled = [i for i in mine if i.status == "auto_filled"]
        chosen = person or filled
        return max(chosen, key=lambda i: i.row.created_at) if chosen else None

    def fact_field(key: str, label: str, item: facts.Item | None) -> dict[str, Any]:
        if item is None:
            return _empty(key, label)
        person = item.status in PERSON
        return {
            "key": key,
            "label": label,
            "value": item.shown_display,
            "source": "seller" if person else "call",
            "object_id": str(item.row.id),
            "confidence": float(item.row.confidence),
            "at": _iso(item.row.created_at),
            "call": _call(item.row),
            "can_undo": not person,
            "evidence": facts.quotes(item),
        }

    for key, label, type_key in FACT_FIELDS[:2]:
        fields.append(fact_field(key, label, pick(type_key)))

    def many(type_key: str) -> list[facts.Item]:
        return [
            item
            for item in facts._merge([i for i in items if i.row.type_key == type_key])
            if item.status in (*PERSON, "auto_filled")
        ]

    objections = many(OBJECTIONS)
    fields.append(
        {
            "key": "objections",
            "label": "Objections",
            "values": [
                {
                    **fact_field("objection", "Objection", item),
                    "kind": item.shown_value.get("kind"),
                    "resolved": item.shown_value.get("resolved"),
                }
                for item in objections
            ],
        }
    )
    key, label, type_key = FACT_FIELDS[2]
    fields.append(fact_field(key, label, pick(type_key)))
    fields.append(
        {
            "key": "family",
            "label": "Family & personal",
            "values": [fact_field("family", "Family & personal", item) for item in many(PERSONAL)],
        }
    )
    at = getattr(lead, "next_action_at", None)
    return {
        "schema": SCHEMA,
        "lead_id": str(lead_id),
        "taxonomy_version": taxonomy.TAXONOMY_VERSION,
        "fields": fields,
        "next_action": {"at": _iso(at), "note": getattr(lead, "next_action_note", None)}
        if at is not None
        else None,
        "sources": {
            "interest": list(policy.INTEREST_SOURCES),
            **{field: [type_key] for type_key, field in policy.PROFILE_FIELDS.items()},
        },
    }
