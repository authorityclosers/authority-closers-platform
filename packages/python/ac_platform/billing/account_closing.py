"""The paid plans that end when a person's account closes (Settings, Delete account).

Their own plan, and the plan of each organisation that closes with the account: nobody is
left who could sign in and cancel it. The renewals are written down as owed to be stopped in
the closing's own transaction; ``renewal_stops`` then asks the payment provider until it
confirms, so closing an account never waits for the provider. Minutes already paid for and
refunds are not touched here.
"""

from __future__ import annotations

from collections.abc import Collection
from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.billing.models import BillingAccount
from ac_platform.billing.order_models import BillingSubscription
from ac_platform.billing.renewal_stops import latest_event, owe_stop
from ac_platform.identity.models import Person

# A checkout not finished yet can still become a plan, and a halted one can start again.
_MAY_RENEW = ("pending_authorisation", "active", "past_due", "halted")


@dataclass(frozen=True, slots=True)
class EndingPlan:
    subscription_id: UUID
    name: str
    # The organisation whose plan it is; none for the person's own.
    organisation_id: UUID | None
    # False while its first checkout isn't finished: nothing to tell the person.
    started: bool


async def plans_ending(
    database: AsyncSession, person_id: UUID, organisations: Collection[UUID]
) -> tuple[EndingPlan, ...]:
    """The plans that would still renew, of the person and of these closing organisations."""

    rows = await database.execute(
        select(BillingSubscription, BillingAccount)
        .join(BillingAccount, BillingAccount.id == BillingSubscription.account_id)
        .where(
            BillingSubscription.provider_subscription_ref.is_not(None),
            or_(
                BillingAccount.person_id == person_id,
                and_(
                    BillingAccount.kind == "organisation",
                    BillingAccount.tenant_id.in_(organisations),
                ),
            ),
        )
        .order_by(BillingSubscription.created_at, BillingSubscription.id)
    )
    plans: list[EndingPlan] = []
    for subscription, account in rows.all():
        latest = await latest_event(database, subscription.id)
        # Cancelled by the person before: the provider took that already.
        if latest is None or latest.status not in _MAY_RENEW or latest.cancel_state != "none":
            continue
        plans.append(
            EndingPlan(
                subscription_id=subscription.id,
                name=subscription.plan_name,
                organisation_id=None if account.kind == "personal" else account.tenant_id,
                started=latest.status != "pending_authorisation",
            )
        )
    return tuple(plans)


async def end_plans(
    database: AsyncSession, person_id: UUID, organisations: Collection[UUID], *, now: datetime
) -> tuple[EndingPlan, ...]:
    """In the closing's transaction: each plan ends here and its renewal stop is owed."""

    # Take close_account's person lock before scanning. A simultaneous checkout
    # either committed first and is included, or will observe the closed account.
    await database.execute(select(Person.id).where(Person.id == person_id).with_for_update())
    plans = await plans_ending(database, person_id, organisations)
    for plan in plans:
        await owe_stop(database, plan.subscription_id, now)
    return plans


__all__ = ["EndingPlan", "end_plans", "plans_ending"]
