"""The free trial of a new organisation: one per person who makes one, for good.

It is claimed when the organisation is made, or, for one made as a test, when it becomes a
real one (``closing.set_test``). The claim says only who was eligible; what is left of the
trial is counted elsewhere (``billing/ledger``).
"""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.billing.ledger import BillingLedger
from ac_platform.billing.models import OrganisationTrialClaim


async def claim(
    database: AsyncSession,
    *,
    person_id: UUID,
    tenant_id: UUID,
    command_id: UUID,
    now: datetime,
) -> bool:
    """Whether this organisation has the trial now. The caller holds the person's row lock."""
    if await database.get(OrganisationTrialClaim, person_id) is not None:
        return False
    if await BillingLedger(database, trial_enabled=False).consumed_organisation_trial(
        person_id=person_id, now=now
    ):
        return False
    database.add(
        OrganisationTrialClaim(
            creator_person_id=person_id,
            tenant_id=tenant_id,
            creation_command_id=command_id,
            policy="organisation-v1",
            created_at=now,
        )
    )
    await database.flush()
    return True


__all__ = ["claim"]
