"""Explicit profile review of saved requirements; never starts call processing.

Every read/write rechecks live recording admission, transcript revision, evidence,
sensitive marks and current objects. The browser supplies ids/tokens, not values.
"""

from __future__ import annotations

import json
from datetime import datetime
from hashlib import sha256
from typing import TYPE_CHECKING, Any
from uuid import UUID

from pydantic import BaseModel, ValidationError
from sqlalchemy import select

from ac_platform.call_data.buyer_requirements import BUYER_TYPES, PACK_VERSION, from_call
from ac_platform.call_data.engine import Call, admission_refusal
from ac_platform.call_data.extraction import MAX_QUOTE, segments_from_transcript
from ac_platform.call_data.models import CallObject, CallObjectDecision
from ac_platform.conversation_intelligence.models import ConversationCheckpoint
from ac_platform.conversation_intelligence.sensitive_segments_store import effective_marks
from ac_platform.lead_desk import buyer_profiles
from ac_platform.lead_desk.buyer_profile import apply_patch
from ac_platform.lead_desk.errors import DeskError

if TYPE_CHECKING:
    from sqlalchemy.orm import Session

    from ac_platform.lead_desk.store import LeadDesk


class Requirement(BaseModel):
    object_id: UUID
    recording_id: UUID
    checkpoint_id: UUID
    token: str
    at: datetime
    label: str
    values: dict[str, Any]
    evidence: tuple[dict[str, Any], ...]
    transcript_revision: str


class RequirementsView(BaseModel):
    lead_id: UUID
    revision: int
    can_review: bool
    items: tuple[Requirement, ...]
    limited: bool


def _admitted(db: Session, call: Call, now: datetime) -> bool:
    return admission_refusal(db.connection(), call, now) is None


async def _requirements(desk: LeadDesk, lead_id: UUID) -> tuple[tuple[Requirement, ...], bool]:
    # Only lead-scoped, saved pack objects; extraction requires a separate tenant opt-in.
    objects = list(
        await desk.db.scalars(
            select(CallObject)
            .where(
                CallObject.tenant_id == desk.tenant_id,
                CallObject.lead_id == lead_id,
                CallObject.type_key.in_([kind.key for kind in BUYER_TYPES]),
                CallObject.erased_at.is_(None),
                CallObject.retracted.is_(False),
            )
            .order_by(CallObject.created_at.desc(), CallObject.id)
            .limit(101)
        )
    )
    if not objects:
        return (), False
    limited = len(objects) > 100
    objects = objects[:100]
    ids = [obj.id for obj in objects]
    successors = set(
        await desk.db.scalars(
            select(CallObject.supersedes_id).where(
                CallObject.tenant_id == desk.tenant_id, CallObject.supersedes_id.in_(ids)
            )
        )
    )
    decisions = list(
        await desk.db.scalars(
            select(CallObjectDecision).where(
                CallObjectDecision.tenant_id == desk.tenant_id,
                CallObjectDecision.object_id.in_(ids),
            )
        )
    )
    replaced_decisions = {decision.supersedes_id for decision in decisions}
    blocked_decisions = {
        decision.object_id
        for decision in decisions
        if decision.id not in replaced_decisions
        and (decision.erased_at is not None or decision.decision in {"rejected", "edited"})
    }
    recordings = {obj.recording_id for obj in objects}
    checkpoints: dict[UUID, ConversationCheckpoint] = {}
    for checkpoint_row in await desk.db.scalars(
        select(ConversationCheckpoint)
        .where(
            ConversationCheckpoint.tenant_id == desk.tenant_id,
            ConversationCheckpoint.recording_id.in_(recordings),
            ConversationCheckpoint.stage == "C2",
            ConversationCheckpoint.erased_at.is_(None),
        )
        .order_by(ConversationCheckpoint.created_at.desc(), ConversationCheckpoint.id)
    ):
        checkpoints.setdefault(checkpoint_row.recording_id, checkpoint_row)
    kinds = {kind.key: kind for kind in BUYER_TYPES}
    result: list[Requirement] = []
    admitted: dict[UUID, bool] = {}
    withheld: dict[UUID, frozenset[str]] = {}
    for obj in objects:
        checkpoint = checkpoints.get(obj.recording_id)
        if checkpoint is None:
            continue
        payload = checkpoint.payload
        if (
            obj.id in successors
            or obj.taxonomy_version != PACK_VERSION
            or not isinstance(payload, dict)
            or not obj.transcript_revision
            or payload.get("revision") != obj.transcript_revision
            or not obj.evidence
            or obj.basis != "observed"
            or obj.id in blocked_decisions
        ):
            continue
        if obj.recording_id not in admitted:
            call = Call(
                tenant_id=desk.tenant_id,
                recording_id=obj.recording_id,
                principal_id=checkpoint.person_id,
                checkpoint_id=checkpoint.id,
                transcript_revision=obj.transcript_revision,
                source_sha256=payload.get("source_sha256"),
                duration_ms=payload.get("duration_ms", 0),
                created_at=obj.created_at,
            )
            admitted[obj.recording_id] = await desk.db.run_sync(_admitted, call, desk.now)
            withheld[obj.recording_id] = frozenset(
                mark.segment_id
                for mark in await effective_marks(
                    desk.db,
                    recording_id=obj.recording_id,
                    transcript_revision=obj.transcript_revision,
                )
            )
        if not admitted[obj.recording_id]:
            continue
        segments = segments_from_transcript(payload)
        by_id = {segment.id: segment for segment in segments}
        # Hide the entire object if any evidence is missing, changed or withheld.
        if any(
            (segment := by_id.get(str(e.get("segment_id")))) is None
            or e.get("quote") != segment.text[:MAX_QUOTE]
            or e.get("start_ms") != segment.start_ms
            or e.get("end_ms") != segment.end_ms
            or e.get("speaker") != segment.speaker
            or segment.id in withheld[obj.recording_id]
            for e in obj.evidence
        ):
            continue
        checked = from_call(
            {
                "facts": [
                    {
                        "type": obj.type_key,
                        "value": obj.value,
                        "basis": obj.basis,
                        "confidence": float(obj.confidence),
                        "segments": [e["segment_id"] for e in obj.evidence],
                    }
                ]
            },
            segments,
        )
        if len(checked.candidates) != 1:
            continue
        candidate = checked.candidates[0]
        content = {
            "pack": PACK_VERSION,
            "object_id": str(obj.id),
            "revision": obj.transcript_revision,
            "checkpoint_id": str(checkpoint.id),
            "payload_sha256": checkpoint.payload_sha256,
            "values": candidate.values,
            "evidence": candidate.evidence,
        }
        token = sha256(
            json.dumps(content, sort_keys=True, separators=(",", ":")).encode()
        ).hexdigest()
        result.append(
            Requirement(
                object_id=obj.id,
                recording_id=obj.recording_id,
                checkpoint_id=checkpoint.id,
                token=token,
                at=obj.created_at,
                label=kinds[obj.type_key].label,
                values=candidate.values,
                evidence=candidate.evidence,
                transcript_revision=obj.transcript_revision,
            )
        )
    return tuple(result), limited


async def read(desk: LeadDesk, lead_id: UUID) -> RequirementsView:
    value = await buyer_profiles.read(desk, lead_id)
    # A previous seller's limited historical access does not include new call quotes.
    if not value.can_edit and not desk.viewer.can_manage:
        return RequirementsView(
            lead_id=lead_id, revision=value.revision, can_review=False, items=(), limited=False
        )
    items, limited = await _requirements(desk, lead_id)
    return RequirementsView(
        lead_id=lead_id,
        revision=value.revision,
        can_review=value.can_edit,
        items=items,
        limited=limited,
    )


async def review(
    desk: LeadDesk, lead_id: UUID, command: buyer_profiles.ProfileReview
) -> buyer_profiles.ProfileView:
    lead = await buyer_profiles._write_target(desk, lead_id)
    if await buyer_profiles._replayed(desk, lead, command, "review_call"):
        return await buyer_profiles.view(desk, lead)
    if lead.revision != command.expected_revision:
        raise DeskError(409, "This lead changed. Reload before reviewing the buyer profile.")
    items, _ = await _requirements(desk, lead_id)
    current = {item.object_id: item for item in items}
    values: dict[str, Any] = {}
    selected = []
    for object_id, token in command.candidates.items():
        item = current.get(object_id)
        if item is None or item.token != token:
            raise DeskError(409, "These call requirements changed. Reload before reviewing.")
        for field, value in item.values.items():
            if field in values and values[field] != value:
                raise DeskError(422, "Choose one call requirement for each buyer field.")
            values[field] = value
        selected.append(
            {
                "object_id": str(item.object_id),
                "recording_id": str(item.recording_id),
                "checkpoint_id": str(item.checkpoint_id),
                "transcript_revision": item.transcript_revision,
                "token": item.token,
                "fields": sorted(item.values),
                "evidence": [
                    {key: value for key, value in span.items() if key != "quote"}
                    for span in item.evidence
                ],
            }
        )
    before = buyer_profiles.profile(await buyer_profiles.latest(desk, lead.id))
    try:
        after = apply_patch(before, values)
    except ValidationError:
        raise DeskError(
            422, "Check the combined buyer budget before applying call requirements."
        ) from None
    await buyer_profiles._append(
        desk,
        lead,
        before,
        after,
        source="reviewed_call",
        fields=dict.fromkeys(values, "reviewed_call"),
        actor=desk.viewer.person_id,
        command_id=command.command_id,
        request={"operation": "review_call", **command.model_dump(mode="json")},
        provenance={"pack": PACK_VERSION, "requirements": selected},
    )
    return await buyer_profiles.view(desk, lead)
