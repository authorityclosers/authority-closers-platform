"""Dated leave in India time, independent of a seller's Taking new leads preference."""

from __future__ import annotations

from datetime import date, datetime
from typing import TYPE_CHECKING, Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.audit.service import append_audit_event
from ac_platform.identity.models import Person
from ac_platform.lead_desk.history import inbound_only
from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.models import Lead, LeadAvailability
from ac_platform.lead_desk.vocabulary import OPEN_STAGES
from ac_platform.tenancy.models import Membership
from ac_platform.tenancy.roles import can

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk


class AvailabilityCommand(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    command_id: UUID
    expected_revision: int = Field(ge=0)
    status: Literal["available", "on_leave"]
    starts_on: date | None = None
    ends_on: date | None = None
    reason: str | None = Field(default=None, max_length=200)

    @model_validator(mode="after")
    def dates(self) -> Self:
        if self.status == "on_leave":
            if self.starts_on is None:
                raise ValueError("Start date is required.")
            if self.ends_on is not None and self.ends_on < self.starts_on:
                raise ValueError("End date must be on or after the start date.")
            self.reason = self.reason or None
        elif self.starts_on is not None or self.ends_on is not None or self.reason is not None:
            raise ValueError("Mark available without leave dates or a reason.")
        return self


class AvailabilityView(BaseModel):
    person_id: UUID
    name: str
    revision: int
    status: Literal["available", "on_leave"]
    state: Literal["available", "scheduled", "on_leave", "ended"]
    starts_on: date | None
    ends_on: date | None
    reason: str | None
    assigned_leads: int
    today: date
    can_edit: bool


class AvailabilityList(BaseModel):
    people: tuple[AvailabilityView, ...]


def state(
    row: LeadAvailability | None, at: datetime
) -> Literal["available", "scheduled", "on_leave", "ended"]:
    if row is None or row.status == "available" or row.starts_on is None:
        return "available"
    today = at.astimezone(IST).date()
    if today < row.starts_on:
        return "scheduled"
    if row.ends_on is not None and today > row.ends_on:
        return "ended"
    return "on_leave"


async def current(db: AsyncSession, tenant_id: UUID) -> dict[UUID, LeadAvailability]:
    latest = (
        select(LeadAvailability.person_id, func.max(LeadAvailability.revision).label("revision"))
        .where(LeadAvailability.tenant_id == tenant_id)
        .group_by(LeadAvailability.person_id)
        .subquery()
    )
    rows = await db.scalars(
        select(LeadAvailability)
        .join(
            latest,
            (LeadAvailability.person_id == latest.c.person_id)
            & (LeadAvailability.revision == latest.c.revision),
        )
        .where(LeadAvailability.tenant_id == tenant_id)
    )
    return {row.person_id: row for row in rows}


async def away(db: AsyncSession, tenant_id: UUID, at: datetime) -> frozenset[UUID]:
    return frozenset(
        person
        for person, row in (await current(db, tenant_id)).items()
        if state(row, at) == "on_leave"
    )


async def read(desk: LeadDesk, person_id: UUID | None = None) -> AvailabilityList:
    from ac_platform.lead_desk.store import DeskError, person_name

    if person_id is None:
        desk._require_team_view()
    elif person_id != desk.viewer.person_id and not desk.viewer.can_see_team:
        raise DeskError(403, "You can only see your own availability.")
    members = (
        select(Membership.person_id, Person)
        .join(Person, Person.id == Membership.person_id)
        .where(
            Membership.tenant_id == desk.tenant_id,
            Membership.status == "active",
            Membership.ended_at.is_(None),
        )
    )
    if person_id is not None:
        members = members.where(Membership.person_id == person_id)
    people = (await desk.db.execute(members)).all()
    if person_id is not None and not people:
        raise DeskError(404, "This person is not an active member of this workspace.")
    rows = await current(desk.db, desk.tenant_id)
    loads: dict[UUID | None, int] = dict(
        (
            await desk.db.execute(
                select(Lead.owner_person_id, func.count())
                .where(
                    Lead.tenant_id == desk.tenant_id,
                    Lead.stage.in_(OPEN_STAGES),
                    inbound_only(),
                    Lead.binned_at.is_(None),
                    Lead.archived_at.is_(None),
                    Lead.merged_into_id.is_(None),
                    *await desk._counted_leads(),
                )
                .group_by(Lead.owner_person_id)
            )
        )
        .tuples()
        .all()
    )
    result = []
    for person, details in people:
        row = rows.get(person)
        result.append(
            AvailabilityView(
                person_id=person,
                name=person_name(details),
                revision=row.revision if row else 0,
                status="on_leave" if row and row.status == "on_leave" else "available",
                state=state(row, desk.now),
                starts_on=row.starts_on if row else None,
                ends_on=row.ends_on if row else None,
                reason=row.reason if row else None,
                assigned_leads=int(loads.get(person, 0)),
                today=desk.now.astimezone(IST).date(),
                can_edit=can(desk.viewer.role, "members.manage")
                or (person == desk.viewer.person_id and can(desk.viewer.role, "leads.work")),
            )
        )
    return AvailabilityList(people=tuple(sorted(result, key=lambda item: item.name.lower())))


async def save(desk: LeadDesk, person_id: UUID, command: AvailabilityCommand) -> AvailabilityView:
    from ac_platform.lead_desk.store import DeskError

    if person_id != desk.viewer.person_id and not can(desk.viewer.role, "members.manage"):
        raise DeskError(403, "Only an owner or admin can manage a teammate's leave.")
    if person_id == desk.viewer.person_id and not can(desk.viewer.role, "leads.work"):
        raise DeskError(403, "Your role can view availability but cannot change leave.")
    # Lock an existing membership even for the first decision; concurrent edits cannot
    # both claim revision 1. Every decision supersedes rather than deletes its predecessor.
    member = await desk.db.scalar(
        select(Membership)
        .where(
            Membership.tenant_id == desk.tenant_id,
            Membership.person_id == person_id,
            Membership.status == "active",
            Membership.ended_at.is_(None),
        )
        .with_for_update()
    )
    if member is None:
        raise DeskError(404, "This person is not an active member of this workspace.")
    seen = await desk.db.scalar(
        select(LeadAvailability).where(
            LeadAvailability.tenant_id == desk.tenant_id,
            LeadAvailability.command_id == command.command_id,
        )
    )
    if seen is not None:
        if (
            seen.person_id,
            seen.revision - 1,
            seen.status,
            seen.starts_on,
            seen.ends_on,
            seen.reason,
        ) != (
            person_id,
            command.expected_revision,
            command.status,
            command.starts_on,
            command.ends_on,
            command.reason,
        ):
            raise DeskError(409, "This request was already used. Reload and try again.")
        return (await read(desk, person_id)).people[0]
    row = (await current(desk.db, desk.tenant_id)).get(person_id)
    revision = row.revision if row else 0
    if command.expected_revision != revision:
        raise DeskError(409, "Availability changed. Reload and try again.")
    desk.db.add(
        LeadAvailability(
            tenant_id=desk.tenant_id,
            person_id=person_id,
            revision=revision + 1,
            command_id=command.command_id,
            status=command.status,
            starts_on=command.starts_on,
            ends_on=command.ends_on,
            reason=command.reason,
            actor_person_id=desk.viewer.person_id,
            created_at=desk.now,
        )
    )
    await append_audit_event(
        desk.db,
        tenant_id=desk.tenant_id,
        actor_person_id=desk.viewer.person_id,
        session_id=desk.viewer.session_id,
        action="lead_desk.availability.changed",
        resource_type="lead_availability",
        resource_id=person_id,
        payload={
            "revision": revision + 1,
            "status": command.status,
            "starts_on": command.starts_on.isoformat() if command.starts_on else None,
            "ends_on": command.ends_on.isoformat() if command.ends_on else None,
        },
        request_id=str(command.command_id),
        now=desk.now,
    )
    await desk.db.flush()
    return (await read(desk, person_id)).people[0]
