"""Buyer profile decisions in the existing append-only lead event ledger.

The lead lock serializes revisions and retries. No mutable profile cache or new
table is needed: the latest decision holds the complete validated projection.
"""

from __future__ import annotations

from collections.abc import Sequence
from hashlib import sha256
from typing import TYPE_CHECKING, Annotated, Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from ac_platform.audit.service import append_audit_event
from ac_platform.lead_desk.buyer_capture import from_form
from ac_platform.lead_desk.buyer_profile import PROFILE_VERSION, BuyerProfile, apply_patch
from ac_platform.lead_desk.contracts import BuyerSummary
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.models import Lead, LeadEvent
from ac_platform.tenancy.roles import can

if TYPE_CHECKING:
    from ac_platform.lead_desk.contracts import NewLead
    from ac_platform.lead_desk.store import LeadDesk

KEY = "buyer_profile"


class ProfileEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")

    command_id: UUID
    expected_revision: int = Field(strict=True, ge=1)
    patch: BuyerProfile


class ProfileUndo(BaseModel):
    model_config = ConfigDict(extra="forbid")

    command_id: UUID
    expected_revision: int = Field(strict=True, ge=1)
    event_id: UUID


class ProfileReview(BaseModel):
    model_config = ConfigDict(extra="forbid")

    command_id: UUID
    expected_revision: int = Field(strict=True, ge=1)
    candidates: dict[UUID, Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]] = Field(
        min_length=1, max_length=20
    )


class ProfileView(BaseModel):
    lead_id: UUID
    revision: int
    profile: BuyerProfile
    event_id: UUID | None
    field_sources: dict[str, str]
    can_edit: bool
    can_undo: bool


async def latest(desk: LeadDesk, lead_id: UUID) -> LeadEvent | None:
    row: LeadEvent | None = await desk.db.scalar(
        select(LeadEvent)
        .where(
            LeadEvent.tenant_id == desk.tenant_id,
            LeadEvent.lead_id == lead_id,
            LeadEvent.kind == "edited",
            LeadEvent.data[KEY]["version"].as_string() == PROFILE_VERSION,
        )
        # Request start times can be out of order while waiting for a row lock.
        .order_by(LeadEvent.data[KEY]["revision"].as_integer().desc())
        .limit(1)
    )
    return row


def profile(row: LeadEvent | None) -> BuyerProfile:
    return BuyerProfile.model_validate(row.data[KEY]["after"]) if row else BuyerProfile()


def editable(desk: LeadDesk, lead: Lead) -> bool:
    return (
        can(desk.viewer.role, "leads.work")
        and (desk.viewer.can_manage or lead.owner_person_id == desk.viewer.person_id)
        and lead.merged_into_id is None
        and lead.binned_at is None
        and lead.archived_at is None
    )


async def view(desk: LeadDesk, lead: Lead, *, readonly: bool = False) -> ProfileView:
    row = await latest(desk, lead.id)
    changeable = not readonly and editable(desk, lead)
    return ProfileView(
        lead_id=lead.id,
        revision=lead.revision,
        profile=profile(row),
        event_id=row.id if row else None,
        field_sources=row.data[KEY]["field_sources"] if row else {},
        can_edit=changeable,
        can_undo=changeable
        and row is not None
        and row.data[KEY]["source"] in {"manual", "reviewed_call"},
    )


async def read(desk: LeadDesk, lead_id: UUID) -> ProfileView:
    if not (can(desk.viewer.role, "leads.work") or can(desk.viewer.role, "team.view")):
        raise DeskError(403, "Your role cannot read buyer profiles.")
    lead, readonly = await desk._readable(lead_id)
    return await view(desk, lead, readonly=readonly)


async def _write_target(desk: LeadDesk, lead_id: UUID) -> Lead:
    lead = await desk._lead(lead_id, lock=True)
    if not editable(desk, lead):
        raise DeskError(403, "Only the lead's owner or a manager can edit its buyer profile.")
    return lead


async def _replayed(
    desk: LeadDesk, lead: Lead, command: ProfileEdit | ProfileUndo | ProfileReview, operation: str
) -> bool:
    seen = await desk._command_seen(command.command_id)
    if seen is None:
        return False
    if (
        seen.lead_id != lead.id
        or seen.actor_person_id != desk.viewer.person_id
        or seen.data.get(KEY, {}).get("request")
        != {"operation": operation, **command.model_dump(mode="json", exclude_unset=True)}
    ):
        raise DeskError(409, "This request was already used. Reload and try again.")
    return True


async def _append(
    desk: LeadDesk,
    lead: Lead,
    before: BuyerProfile,
    after: BuyerProfile,
    *,
    source: str,
    fields: dict[str, str],
    actor: UUID | None,
    command_id: UUID | None = None,
    request: dict[str, Any] | None = None,
    provenance: dict[str, Any] | None = None,
    restored_sources: dict[str, str] | None = None,
) -> None:
    row = await latest(desk, lead.id)
    old_sources = row.data[KEY]["field_sources"] if row else {}
    lead.revision += 1
    lead.updated_at = desk.now
    desk._event(
        lead,
        "edited",
        {
            "changed": ["buyer_profile"],
            KEY: {
                "version": PROFILE_VERSION,
                "revision": lead.revision,
                "before": before.model_dump(mode="json"),
                "after": after.model_dump(mode="json"),
                "source": source,
                "before_field_sources": dict(old_sources),
                "field_sources": dict(restored_sources)
                if restored_sources is not None
                else {**old_sources, **fields},
                "request": request,
                "provenance": provenance or {},
            },
        },
        actor=actor,
        command_id=command_id,
    )
    try:
        await append_audit_event(
            desk.db,
            tenant_id=desk.tenant_id,
            actor_person_id=actor,
            session_id=desk.viewer.session_id if actor == desk.viewer.person_id else None,
            action="lead_desk.buyer_profile.changed",
            resource_type="lead",
            resource_id=lead.id,
            payload={"revision": lead.revision, "source": source, "fields": sorted(fields)},
            actor_type="person" if actor is not None else "system",
            request_id=str(command_id) if command_id else None,
            now=desk.now,
        )
        await desk.db.flush()
    except IntegrityError as error:
        # Two different leads can race on a reused workspace command id while
        # holding different lead locks. The unique ledger constraint is final.
        # Refuse and let the request transaction roll back; never expose a 500
        # or swallow unrelated integrity failures.
        diagnostic = getattr(error.orig, "diag", None)
        if getattr(diagnostic, "constraint_name", None) == "uq_lead_desk_event_command":
            raise DeskError(409, "This request was already used. Reload and try again.") from None
        raise


async def save(desk: LeadDesk, lead_id: UUID, command: ProfileEdit) -> ProfileView:
    lead = await _write_target(desk, lead_id)
    if await _replayed(desk, lead, command, "edit"):
        return await view(desk, lead)
    if command.expected_revision != lead.revision:
        raise DeskError(409, "This lead changed. Reload before saving the buyer profile.")
    values = command.patch.model_dump(exclude_unset=True)
    if not values:
        raise DeskError(422, "Choose a buyer field to change.")
    before = profile(await latest(desk, lead.id))
    try:
        after = apply_patch(before, values)
    except ValidationError:
        raise DeskError(422, "Check the buyer fields and budget range.") from None
    await _append(
        desk,
        lead,
        before,
        after,
        source="manual",
        fields=dict.fromkeys(values, "manual"),
        actor=desk.viewer.person_id,
        command_id=command.command_id,
        request={"operation": "edit", **command.model_dump(mode="json", exclude_unset=True)},
    )
    return await view(desk, lead)


async def undo(desk: LeadDesk, lead_id: UUID, command: ProfileUndo) -> ProfileView:
    lead = await _write_target(desk, lead_id)
    if await _replayed(desk, lead, command, "undo"):
        return await view(desk, lead)
    row = await latest(desk, lead.id)
    if (
        command.expected_revision != lead.revision
        or row is None
        or row.id != command.event_id
        or row.data[KEY]["source"] not in {"manual", "reviewed_call"}
    ):
        raise DeskError(409, "The buyer profile changed. Reload before undoing.")
    before = profile(row)
    after = BuyerProfile.model_validate(row.data[KEY]["before"])
    # New decisions retain their opening lineage. Older snapshots keep the
    # conservative legacy undo markers rather than inventing missing provenance.
    restored = row.data[KEY].get("before_field_sources")
    await _append(
        desk,
        lead,
        before,
        after,
        source="undo",
        fields={
            key: "undo"
            for key in BuyerProfile.model_fields
            if getattr(before, key) != getattr(after, key)
            or (
                restored is not None
                and row.data[KEY]["field_sources"].get(key) != restored.get(key)
            )
        },
        actor=desk.viewer.person_id,
        command_id=command.command_id,
        request={"operation": "undo", **command.model_dump(mode="json")},
        provenance={"undo_of": str(row.id)},
        restored_sources=restored,
    )
    return await view(desk, lead)


async def capture_form(
    desk: LeadDesk, lead: Lead, payload: dict[str, Any], *, actor: UUID | None, source: str
) -> None:
    """Called only by locked/new lead ingestion; source data cannot impersonate review.

    Only never-set fields fill. A person's explicit clear is protected as well.
    The source payload stays in the existing capture/repeat event unchanged.
    """
    captured = from_form(payload)
    if not captured.values:
        return
    row = await latest(desk, lead.id)
    before = profile(row)
    touched = row.data[KEY]["field_sources"] if row else {}
    values = {
        key: value
        for key, value in captured.values.items()
        if key not in touched and getattr(before, key) in (None, ())
    }
    if not values:
        return
    try:
        after = apply_patch(before, values)
    except ValidationError:
        # Conflicting open budget endpoints must not break otherwise valid intake.
        values = {key: value for key, value in values.items() if not key.startswith("budget_")}
        if not values:
            return
        after = apply_patch(before, values)
    await _append(
        desk,
        lead,
        before,
        after,
        source="form",
        fields=dict.fromkeys(values, "form"),
        actor=actor,
        provenance={
            "source": source,
            "questions": {key: captured.sources[key] for key in values},
            "issues": [{"field": issue.field, "code": issue.code} for issue in captured.issues],
            "project_match": "deferred" if captured.project_name else None,
        },
    )


async def summaries(desk: LeadDesk, leads: Sequence[Lead]) -> dict[UUID, BuyerSummary]:
    """Only already-authorized rows, in one query regardless of page size."""
    if not leads:
        return {}
    rows = await desk.db.scalars(
        select(LeadEvent)
        .where(
            LeadEvent.tenant_id == desk.tenant_id,
            LeadEvent.lead_id.in_([lead.id for lead in leads]),
            LeadEvent.kind == "edited",
            LeadEvent.data[KEY]["version"].as_string() == PROFILE_VERSION,
        )
        .distinct(LeadEvent.lead_id)
        .order_by(LeadEvent.lead_id, LeadEvent.data[KEY]["revision"].as_integer().desc())
    )
    return {
        row.lead_id: BuyerSummary.model_validate(
            {
                key: value
                for key, value in profile(row).model_dump().items()
                if key in BuyerSummary.model_fields
            }
        )
        for row in rows
    }


def _creation_digest(command: NewLead) -> str:
    return sha256(command.model_dump_json().encode()).hexdigest()


async def check_creation_retry(desk: LeadDesk, command: NewLead, seen: LeadEvent) -> None:
    row = await desk.db.scalar(
        select(LeadEvent).where(
            LeadEvent.tenant_id == desk.tenant_id,
            LeadEvent.lead_id == seen.lead_id,
            LeadEvent.data[KEY]["provenance"]["creation_command"].as_string()
            == str(command.command_id),
        )
    )
    if (command.buyer_profile is not None or row is not None) and (
        row is None
        or seen.actor_person_id != desk.viewer.person_id
        or row.data[KEY]["request"] != {"operation": "create", "sha256": _creation_digest(command)}
    ):
        raise DeskError(409, "This request was already used. Reload and try again.")


async def capture_creation(desk: LeadDesk, lead: Lead, command: NewLead) -> None:
    if command.buyer_profile is None:
        return
    values = command.buyer_profile.model_dump(exclude_unset=True)
    if not values:
        raise DeskError(422, "Choose a buyer field to save.")
    before = profile(await latest(desk, lead.id))
    await _append(
        desk,
        lead,
        before,
        apply_patch(before, values),
        source="manual",
        fields=dict.fromkeys(values, "manual"),
        actor=desk.viewer.person_id,
        request={"operation": "create", "sha256": _creation_digest(command)},
        provenance={"creation_command": str(command.command_id)},
    )
