"""An organisation's owners: one or more, all equal (owner, 25 Dec 2026).

The one rule every command keeps: whatever takes an owner away leaves at least one usable
owner. A usable owner is an active owner membership of an active person with no open
request to delete the account, so someone who can still sign in and act. Adding an owner
never needs a count. The rule lives here, not in the database: ``memberships`` accepts any
number of owners.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.audit.models import AuditEvent
from ac_platform.identity.models import (
    DeletionRequest,
    DeletionRequestStatus,
    Person,
    PersonStatus,
)
from ac_platform.kernel.errors import ResourceConflict
from ac_platform.tenancy.models import (
    Membership,
    MembershipRole,
    MembershipStatus,
    Organisation,
)

OWNER_ADDED_ACTION = "organisation.owner_added"
OWNER_STEPPED_DOWN_ACTION = "organisation.owner_stepped_down"
OWNERSHIP_TRANSFERRED_ACTION = "organisation.ownership_transferred"
ONLY_OWNER = "You are the only owner. Make someone else an owner first."


class AlreadyOwner(ResourceConflict):
    code = "already_owner"


class LastOwner(ResourceConflict):
    code = "last_owner"


def _active_owner(tenant_id: UUID) -> tuple[Any, ...]:
    return (
        Membership.tenant_id == tenant_id,
        Membership.role == MembershipRole.OWNER.value,
        Membership.status == MembershipStatus.ACTIVE.value,
        Membership.ended_at.is_(None),
    )


def account_closing(person_id: Any) -> Any:
    """Whether this person asked for the account to be deleted and it is not done yet."""
    return exists().where(
        DeletionRequest.person_id == person_id,
        DeletionRequest.status.in_(
            (DeletionRequestStatus.REQUESTED.value, DeletionRequestStatus.PROCESSING.value)
        ),
    )


async def active_owners(database: AsyncSession, tenant_id: UUID) -> tuple[UUID, ...]:
    """Every active owner membership, whether or not the person can still sign in."""
    return tuple(
        await database.scalars(
            select(Membership.person_id)
            .where(*_active_owner(tenant_id))
            .order_by(Membership.created_at, Membership.person_id)
        )
    )


async def usable_owners(database: AsyncSession, tenant_id: UUID) -> tuple[UUID, ...]:
    """The owners who can act, longest member first. Always a fresh query: a caller that
    decides by it holds the organisation's row lock."""
    return tuple(
        await database.scalars(
            select(Membership.person_id)
            .join(Person, Person.id == Membership.person_id)
            .where(
                *_active_owner(tenant_id),
                Person.status == PersonStatus.ACTIVE.value,
                ~account_closing(Membership.person_id),
            )
            .order_by(Membership.created_at, Membership.person_id)
        )
    )


async def lock_organisations_of(database: AsyncSession, person_id: UUID) -> tuple[UUID, ...]:
    """Lock every organisation this person is an active member of, in one order.

    Closing an account counts the other owners. The person may be made an owner in the same
    second, so the organisations they only belong to are locked too.
    """
    return tuple(
        await database.scalars(
            select(Organisation.tenant_id)
            .where(
                Organisation.tenant_id.in_(
                    select(Membership.tenant_id).where(
                        Membership.person_id == person_id,
                        Membership.status == MembershipStatus.ACTIVE.value,
                        Membership.ended_at.is_(None),
                    )
                )
            )
            .order_by(Organisation.tenant_id)
            .with_for_update()
        )
    )


async def owner_rows(
    database: AsyncSession, tenant_id: UUID, *, viewer: UUID, closing: bool
) -> list[dict[str, object]]:
    """The owners as the app shows them: never an address. ``closing`` also lists an owner
    whose account is closing, which only the other owners are told."""
    became: dict[str, datetime] = {
        str(person): at
        for person, at in await database.execute(
            select(AuditEvent.resource_id, func.max(AuditEvent.occurred_at))
            .where(
                AuditEvent.tenant_id == tenant_id,
                AuditEvent.action.in_((OWNER_ADDED_ACTION, OWNERSHIP_TRANSFERRED_ACTION)),
            )
            .group_by(AuditEvent.resource_id)
        )
    }
    usable = set(await usable_owners(database, tenant_id))
    rows = []
    for member, person in await database.execute(
        select(Membership, Person)
        .join(Person, Person.id == Membership.person_id)
        .where(*_active_owner(tenant_id))
    ):
        if member.person_id not in usable and not closing:
            continue
        since = became.get(str(member.person_id)) or member.created_at
        rows.append((since.replace(tzinfo=since.tzinfo or UTC), member.person_id, person))
    rows.sort(key=lambda row: (row[0], str(row[1])))
    return [
        {
            "person_id": str(person_id),
            "name": person.display_name,
            "you": person_id == viewer,
            "since": since.isoformat(),
            "closing": person_id not in usable,
        }
        for since, person_id, person in rows
    ]


__all__ = [
    "ONLY_OWNER",
    "OWNERSHIP_TRANSFERRED_ACTION",
    "OWNER_ADDED_ACTION",
    "OWNER_STEPPED_DOWN_ACTION",
    "AlreadyOwner",
    "LastOwner",
    "account_closing",
    "active_owners",
    "lock_organisations_of",
    "owner_rows",
    "usable_owners",
]
