"""What ends with a membership (team audit B15 and B15b, 8 Dec 2026).

A removal, in the same transaction:

- revokes every live API key the person made in that organisation (a re-invite never
  brings one back: keys are made again, by someone who is a member);
- ends every app connection they gave in that organisation, whether the app acts as them
  (a platform app) or is the organisation's own (22 Dec 2026): an owner or admin connects
  the organisation's app again, and it then works with their role;
- leaves every lead and call exactly as it is, in the person's name (owner, 11 Dec 2026).
  ``unassign_open_leads`` can put open leads back in the unassigned pool; nothing calls it.

The counts and ids (never a lead's or key's content) go into the removal's audit event.

Closing one's own account ends the same keys and connections everywhere
(``end_account_access``).
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.integrations.models import (
    IntegrationApiKey,
    IntegrationOAuthGrant,
    IntegrationOAuthToken,
)

LEFT_REASON = "Back in the unassigned pool: its owner left the team"


@dataclass(frozen=True, slots=True)
class ReleasedWork:
    api_keys_revoked: tuple[UUID, ...]
    app_connections_ended: tuple[UUID, ...]
    open_leads_unassigned: int

    def audit(self) -> dict[str, object]:
        return {
            "api_keys_revoked": [str(key) for key in self.api_keys_revoked],
            "app_connections_ended": [str(grant) for grant in self.app_connections_ended],
            "open_leads_unassigned": self.open_leads_unassigned,
        }


async def revoke_member_keys(
    database: AsyncSession,
    tenant_id: UUID,
    person_id: UUID,
    *,
    actor_person_id: UUID,
    now: datetime,
) -> tuple[UUID, ...]:
    """Revoke every unrevoked API key ``person_id`` made in this organisation."""
    ids = tuple(
        await database.scalars(
            select(IntegrationApiKey.id)
            .where(
                IntegrationApiKey.tenant_id == tenant_id,
                IntegrationApiKey.created_by_person_id == person_id,
                IntegrationApiKey.revoked_at.is_(None),
            )
            .order_by(IntegrationApiKey.created_at, IntegrationApiKey.id)
        )
    )
    if ids:
        await database.execute(
            update(IntegrationApiKey)
            .where(IntegrationApiKey.id.in_(ids), IntegrationApiKey.revoked_at.is_(None))
            .values(revoked_at=now, revoked_by_person_id=actor_person_id)
            .execution_options(synchronize_session=False)
        )
    return ids


async def end_member_app_connections(
    database: AsyncSession, tenant_id: UUID, person_id: UUID, *, now: datetime
) -> tuple[UUID, ...]:
    """End every app connection ``person_id`` gave here, with its tokens."""
    ids = tuple(
        await database.scalars(
            select(IntegrationOAuthGrant.id)
            .where(
                IntegrationOAuthGrant.tenant_id == tenant_id,
                IntegrationOAuthGrant.person_id == person_id,
                IntegrationOAuthGrant.revoked_at.is_(None),
            )
            .order_by(IntegrationOAuthGrant.created_at, IntegrationOAuthGrant.id)
        )
    )
    if ids:
        await database.execute(
            update(IntegrationOAuthGrant)
            .where(IntegrationOAuthGrant.id.in_(ids), IntegrationOAuthGrant.revoked_at.is_(None))
            .values(revoked_at=now, revoked_by="member_removed")
            .execution_options(synchronize_session=False)
        )
        await database.execute(
            update(IntegrationOAuthToken)
            .where(
                IntegrationOAuthToken.grant_id.in_(ids), IntegrationOAuthToken.revoked_at.is_(None)
            )
            .values(revoked_at=now)
            .execution_options(synchronize_session=False)
        )
    return ids


async def end_account_access(
    database: AsyncSession, person_id: UUID, *, now: datetime
) -> tuple[tuple[UUID, ...], tuple[UUID, ...]]:
    """The person closes their account: every API key they made and every app connection
    they gave ends, in every workspace, their own (Personal) one included. In the closing's
    transaction; which ones, for its audit event."""
    keys = tuple(
        await database.scalars(
            update(IntegrationApiKey)
            .where(
                IntegrationApiKey.created_by_person_id == person_id,
                IntegrationApiKey.revoked_at.is_(None),
            )
            .values(revoked_at=now, revoked_by_person_id=person_id)
            .returning(IntegrationApiKey.id)
            .execution_options(synchronize_session=False)
        )
    )
    grants = tuple(
        await database.scalars(
            update(IntegrationOAuthGrant)
            .where(
                IntegrationOAuthGrant.person_id == person_id,
                IntegrationOAuthGrant.revoked_at.is_(None),
            )
            .values(revoked_at=now, revoked_by="account_closed")
            .returning(IntegrationOAuthGrant.id)
            .execution_options(synchronize_session=False)
        )
    )
    if grants:
        await database.execute(
            update(IntegrationOAuthToken)
            .where(
                IntegrationOAuthToken.grant_id.in_(grants),
                IntegrationOAuthToken.revoked_at.is_(None),
            )
            .values(revoked_at=now)
            .execution_options(synchronize_session=False)
        )
    return keys, grants


async def unassign_open_leads(
    database: AsyncSession,
    tenant_id: UUID,
    person_id: UUID,
    *,
    actor_person_id: UUID,
    actor_role: str,
    now: datetime,
) -> int:
    """Put ``person_id``'s open leads back in the unassigned pool; how many moved."""
    from ac_platform.lead_desk.history import HISTORY
    from ac_platform.lead_desk.models import Lead
    from ac_platform.lead_desk.store import LeadDesk, Viewer
    from ac_platform.lead_desk.vocabulary import CLOSED_STAGES

    # Open as the no-owner-pool data change reads it: not Won, Lost or Junk, not merged
    # into another lead; a lead in the bin stays where it is.
    leads = list(
        await database.scalars(
            select(Lead)
            .where(
                Lead.tenant_id == tenant_id,
                Lead.owner_person_id == person_id,
                Lead.stage.not_in(CLOSED_STAGES),
                Lead.merged_into_id.is_(None),
                Lead.binned_at.is_(None),
            )
            .order_by(Lead.id)
            .with_for_update()
        )
    )
    if not leads:
        return 0
    desk = LeadDesk(
        database,
        Viewer(
            person_id=actor_person_id,
            tenant_id=tenant_id,
            role=actor_role if actor_role in {"owner", "admin"} else "owner",
            name="Team change",
        ),
        now=now,
    )
    for lead in leads:
        await desk._set_owner(
            lead,
            None,
            LEFT_REASON,
            "member_removed",
            # A lead kept as history stays history: no actor, so the move never revives it.
            actor=None if lead.pipeline == HISTORY else actor_person_id,
            kind="reassigned",
            extra={"former_owner_removed": True},
        )
    await database.flush()
    return len(leads)


async def release_member_work(
    database: AsyncSession,
    tenant_id: UUID,
    person_id: UUID,
    *,
    actor_person_id: UUID,
    actor_role: str,
    now: datetime,
) -> ReleasedWork:
    """Everything a removal ends besides the membership itself (see the module doc)."""
    keys = await revoke_member_keys(
        database, tenant_id, person_id, actor_person_id=actor_person_id, now=now
    )
    grants = await end_member_app_connections(database, tenant_id, person_id, now=now)
    # Owner, 11 Dec 2026: a removed member's leads stay exactly as they are ("leave it, don't
    # touch those leads"; they are as good as archived and the team works fresh leads).
    # unassign_open_leads stays available for a future per-company choice; removal never
    # calls it.
    del actor_role
    return ReleasedWork(keys, grants, 0)


__all__ = [
    "LEFT_REASON",
    "ReleasedWork",
    "end_account_access",
    "end_member_app_connections",
    "release_member_work",
    "revoke_member_keys",
    "unassign_open_leads",
]
