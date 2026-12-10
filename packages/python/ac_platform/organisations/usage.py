"""Organisation-scoped Sales Xray usage and member directory reads."""

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from ac_platform.audit.models import AuditEvent
from ac_platform.billing.ledger import BillingLedger
from ac_platform.billing.models import (
    BillingAccount,
    BillingLedgerEntry,
    OrganisationTrialClaim,
)
from ac_platform.billing.order_models import BillingPeriod, BillingSubscription
from ac_platform.billing.projection import project
from ac_platform.billing.trial import ORGANISATION_TRIAL_POLICY
from ac_platform.conversation_intelligence.acquisition_models import (
    ConversationAcquisitionSettlement as Settlement,
)
from ac_platform.conversation_intelligence.acquisition_models import (
    ConversationAcquisitionUsage as Usage,
)
from ac_platform.conversation_intelligence.acquisition_models import (
    ConversationReportMinuteEvent,
)
from ac_platform.identity.models import Person
from ac_platform.identity.models import Session as IdentitySession
from ac_platform.organisations.invitations import active_pending_invites
from ac_platform.organisations.seat_grants import complimentary_seats
from ac_platform.tenancy.models import Membership, OrganisationInvite


async def current_plan(
    database: AsyncSession, tenant_id: UUID, at: datetime
) -> dict[str, Any] | None:
    """The plan of the organisation's paid period covering ``at`` (Admin), or None."""
    row = (
        await database.execute(
            select(
                BillingSubscription.plan_name,
                BillingSubscription.interval,
                BillingSubscription.seats,
                BillingPeriod.period_end,
            )
            .join(BillingPeriod, BillingPeriod.subscription_id == BillingSubscription.id)
            .join(BillingAccount, BillingAccount.id == BillingSubscription.account_id)
            .where(
                BillingAccount.tenant_id == tenant_id,
                BillingAccount.kind == "organisation",
                BillingPeriod.period_start <= at,
                BillingPeriod.period_end > at,
                BillingPeriod.created_at <= at,
            )
            .order_by(BillingPeriod.period_start.desc(), BillingPeriod.created_at.desc())
            .limit(1)
        )
    ).first()
    if row is None:
        return None
    name, interval, seats, period_end = row
    return dict(
        name=name,
        interval=interval,
        seats=seats,
        period_end=period_end.replace(tzinfo=period_end.tzinfo or UTC).isoformat(),
    )


async def organisation_usage(
    database: AsyncSession, since: datetime
) -> dict[UUID, tuple[int, int]]:
    """Every organisation's charged seconds and calls since ``since`` (Admin's directory)."""
    totals = await database.execute(
        select(Usage.tenant_id, func.sum(_charged_seconds()), func.count(Usage.id))
        .outerjoin(Settlement, Settlement.usage_id == Usage.id)
        .where(Usage.created_at >= since, Usage.person_id.is_not(None))
        .group_by(Usage.tenant_id)
    )
    return {tenant: (int(seconds or 0), calls) for tenant, seconds, calls in totals}


async def paid_seats(database: AsyncSession, tenant_id: UUID, at: datetime) -> int:
    """Seats of a paid current period, backed by an unclosed period grant.

    Provider/order status is not entitlement evidence. Rollover lots can retain
    minutes after a period ends, but do not extend its member seat capacity.
    """
    current = (
        await database.execute(
            select(BillingSubscription.seats, BillingPeriod.id, BillingAccount.id)
            .join(BillingPeriod, BillingPeriod.subscription_id == BillingSubscription.id)
            .join(BillingAccount, BillingAccount.id == BillingSubscription.account_id)
            .where(
                BillingAccount.tenant_id == tenant_id,
                BillingAccount.kind == "organisation",
                BillingPeriod.period_start <= at,
                BillingPeriod.period_end > at,
                BillingPeriod.created_at <= at,
            )
            .order_by(BillingPeriod.period_start.desc(), BillingPeriod.created_at.desc())
            .limit(1)
        )
    ).first()
    if current is None:
        return 0
    seats, period_id, account_id = current
    sources = {f"period:{period_id}", *(f"period:{period_id}:m{k}" for k in range(12))}
    closing = aliased(BillingLedgerEntry)
    net_closings = (
        select(func.sum(closing.seconds))
        .where(closing.lot_id == BillingLedgerEntry.id)
        .correlate(BillingLedgerEntry)
        .scalar_subquery()
    )
    grant = await database.scalar(
        select(BillingLedgerEntry.id)
        .where(
            BillingLedgerEntry.account_id == account_id,
            BillingLedgerEntry.kind == "period_grant",
            BillingLedgerEntry.source_ref.in_(sources),
            BillingLedgerEntry.valid_from <= at,
            BillingLedgerEntry.expires_at > at,
            BillingLedgerEntry.seconds + func.coalesce(net_closings, 0) > 0,
        )
        .limit(1)
    )
    return seats if grant is not None else 0


#: Seats a self-created company has while its 15-day trial runs (team audit B7, 8 Dec
#: 2026: a new company had 0 seats, so its owner could invite nobody during the trial).
#: Only while the company has no paid or complimentary seats. The number is the team
#: proposal's pick, pending the owner's word (sx-team-mgmt PROPOSAL.md, decision 3).
TRIAL_SEATS = 3


async def trial_seats(database: AsyncSession, tenant_id: UUID, at: datetime) -> int:
    """``TRIAL_SEATS`` while the organisation's shared trial window is open, else 0.

    Only a self-created company has a trial (its ``OrganisationTrialClaim``). The window is
    the trial's own: 15 days from the first call (or from now, before any call), read the
    same way as the minutes (``ORGANISATION_TRIAL_POLICY``). No row is written.
    """
    claimed = await database.scalar(
        select(OrganisationTrialClaim.tenant_id).where(
            OrganisationTrialClaim.tenant_id == tenant_id
        )
    )
    if claimed is None:
        return 0
    uses = await BillingLedger(database).organisation_uses(tenant_id=tenant_id)
    lot = ORGANISATION_TRIAL_POLICY.lot(
        first_use_at=min((use.at for use in uses), default=None), now=at
    )
    return TRIAL_SEATS if lot.expires_at is None or lot.expires_at > at else 0


async def organisation_seats(database: AsyncSession, tenant_id: UUID) -> dict[str, int]:
    """Seats from the paid period plus live complimentary grants, and who occupies them.

    A pending invite holds a seat until it is accepted, revoked or expires. While a
    self-created company's trial runs, and it has no other seats, it has ``TRIAL_SEATS``.
    """
    now = datetime.now(UTC)
    active = (
        await database.scalar(
            select(func.count())
            .select_from(Membership)
            .where(
                Membership.tenant_id == tenant_id,
                Membership.role != "processing",
                Membership.status == "active",
                Membership.ended_at.is_(None),
            )
        )
        or 0
    )
    pending = len(await active_pending_invites(database, tenant_id=tenant_id))
    paid = await paid_seats(database, tenant_id, now)
    complimentary = await complimentary_seats(database, tenant_id, now)
    # Trial seats only stand in while nothing else gives seats: once a company pays or
    # gets free seats, those decide alone.
    trial = await trial_seats(database, tenant_id, now) if paid == 0 == complimentary else 0
    total = paid + complimentary + trial
    return dict(
        paid_seats=paid,
        complimentary_seats=complimentary,
        trial_seats=trial,
        total_seats=total,
        active_members=active,
        pending_invites=pending,
        seats_available=max(0, total - active - pending),
    )


async def organisation_pool(database: AsyncSession, tenant_id: UUID) -> dict[str, int]:
    ledger = BillingLedger(database)
    projection = project(
        ledger.lots_from_entries(await ledger.organisation_entries(tenant_id=tenant_id)),
        await ledger.organisation_uses(tenant_id=tenant_id),
        at=datetime.now(UTC),
    )
    return dict(
        available_seconds=projection.available,
        balance_seconds=projection.balance,
        used_seconds=projection.used_seconds,
    )


def _latest_minute_kind() -> Any:
    """The call's latest minute event; a released call used no minutes."""
    event = ConversationReportMinuteEvent
    return (
        select(event.kind)
        .where(event.usage_id == Usage.id)
        .order_by(event.revision.desc())
        .limit(1)
        .correlate(Usage)
        .scalar_subquery()
    )


def _charged_seconds() -> Any:
    """A call's settled seconds, else its reservation unless it was released."""
    return func.coalesce(
        Settlement.charged_seconds,
        case((_latest_minute_kind() == "released", 0), else_=Usage.reserved_seconds),
    )


async def member_usage(
    database: AsyncSession, tenant_id: UUID, since: datetime
) -> dict[UUID, tuple[int, int, datetime | None]]:
    totals = await database.execute(
        select(
            Usage.person_id,
            func.sum(case((Usage.created_at >= since, _charged_seconds()), else_=0)),
            func.count(case((Usage.created_at >= since, Usage.id))),
            func.max(Usage.created_at),
        )
        .outerjoin(Settlement, Settlement.usage_id == Usage.id)
        .where(Usage.tenant_id == tenant_id, Usage.person_id.is_not(None))
        .group_by(Usage.person_id)
    )
    return {
        person: (int(seconds), calls, last)
        for person, seconds, calls, last in totals
        if person is not None
    }


async def member_rows(
    database: AsyncSession, tenant_id: UUID, person_id: UUID | None = None
) -> list[dict[str, Any]]:
    usage = await member_usage(database, tenant_id, datetime.now(UTC) - timedelta(days=30))
    session_rows = await database.execute(
        select(IdentitySession.person_id, func.max(IdentitySession.last_seen_at))
        .where(IdentitySession.selected_tenant_id == tenant_id)
        .group_by(IdentitySession.person_id)
    )
    sessions = {person: last for person, last in session_rows}
    rejoined = {}
    for audit in await database.scalars(
        select(AuditEvent)
        .where(
            AuditEvent.tenant_id == tenant_id,
            AuditEvent.action.in_(["organisation.member_added", "organisation.member_joined"]),
            AuditEvent.payload["before"]["status"].as_string() == "inactive",
        )
        .order_by(AuditEvent.sequence_no)
    ):
        if audit.resource_id is not None:
            joined = audit.payload.get("result", {}).get("joined_at")
            rejoined[UUID(audit.resource_id)] = (
                datetime.fromisoformat(joined) if joined else audit.occurred_at
            )
    statement = (
        select(Membership, Person)
        .join(Person, Person.id == Membership.person_id)
        .where(
            Membership.tenant_id == tenant_id,
            Membership.role != "processing",
            Membership.status == "active",
            Membership.ended_at.is_(None),
        )
        .order_by(Person.email, Person.id)
    )
    if person_id is not None:
        statement = statement.where(Person.id == person_id)
    rows = []
    for membership, person in await database.execute(statement):
        seconds, calls, last_call = usage.get(person.id, (0, 0, None))
        activity = [
            value.replace(tzinfo=UTC)
            for value in (sessions.get(person.id), last_call)
            if value is not None
        ]
        rows.append(
            dict(
                person_id=str(person.id),
                invite_id=None,
                name=person.display_name,
                email=person.email,
                role=membership.role,
                status="active",
                joined_at=(rejoined.get(person.id) or membership.created_at)
                .replace(tzinfo=UTC)
                .isoformat(),
                last_active_at=max(activity).isoformat() if activity else None,
                minutes_used_30d=round(seconds / 60, 1),
                calls_30d=calls,
            )
        )
    if person_id is None:
        rows.extend(
            invite_row(invite)
            for invite in await active_pending_invites(database, tenant_id=tenant_id)
        )
    return rows


def invite_row(invite: OrganisationInvite) -> dict[str, Any]:
    return dict(
        person_id=None,
        invite_id=str(invite.id),
        name=None,
        email=invite.email_normalized,
        role=invite.role,
        status="invited",
        joined_at=None,
        last_active_at=None,
        minutes_used_30d=0.0,
        calls_30d=0,
    )
