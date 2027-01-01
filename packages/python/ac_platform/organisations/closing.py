"""Delete a company: it closes at once, and an owner can take it back for 30 days.

Nothing is deleted here or by any timer. Closing suspends the company: nobody opens it, its
messages, alerts and reminders stop, and it is gone from every list. Its people, leads and
recordings stay as they are until a person carries the deletion out through the
owner-approved process, after the 30 days (docs/product/identity/delete-a-company.md).

Only an owner closes a company, with its name typed and a new sign-in; the other owners are
told by email and can take it back too. A company that was made as a test and has nothing of
anybody else in it (``one_tap``) closes the same way with all tests, without the typed name.
"""

from __future__ import annotations

from collections.abc import Collection, Mapping
from contextlib import suppress
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Final, Literal
from uuid import UUID

from sqlalchemy import and_, exists, func, or_, select, true
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.audit.models import AuditEvent
from ac_platform.audit.service import AuditRepository
from ac_platform.billing.models import BillingAccount
from ac_platform.billing.order_models import BillingSubscription, BillingSubscriptionEvent
from ac_platform.conversation_intelligence.models import ConversationRecording
from ac_platform.identity.models import Person, PersonStatus
from ac_platform.integrations.models import IntegrationApiKey, IntegrationOAuthGrant
from ac_platform.lead_desk import company_marks as marks
from ac_platform.lead_desk.email.models import EmailMailbox
from ac_platform.lead_desk.models import (
    GoogleConnection,
    Lead,
    LeadDeskSettings,
    LeadSite,
    LeadSocialAccount,
    LeadSource,
    LeadWhatsAppNumber,
)
from ac_platform.lead_desk.products.wants import PAY
from ac_platform.lead_desk.telephony.plivo import SETUP_KEY
from ac_platform.lead_desk.telephony.policy import KEY as CALLING
from ac_platform.organisations import trial
from ac_platform.organisations.owners import usable_owners
from ac_platform.organisations.owners_email import enqueue_owners_emails
from ac_platform.organisations.usage import paid_seats
from ac_platform.partner_events.models import PartnerHandoverRecipient, PartnerWebhookEndpoint
from ac_platform.tenancy.models import (
    Membership,
    MembershipRole,
    MembershipStatus,
    Organisation,
    OrganisationInvite,
    Tenant,
    TenantStatus,
)

CLOSED_ACTION: Final = "organisation.closed"
TAKEN_BACK_ACTION: Final = "organisation.taken_back"
REOPENED_ACTION: Final = "organisation.reopened"
TEST_ACTION: Final = "organisation.test_mark_changed"
DAYS_BACK: Final = 30
Via = Literal["delete", "tests"]
# A row of any of these, on or off by now, and the company was joined to something outside.
CONNECTED: Final = (
    LeadWhatsAppNumber,
    LeadSocialAccount,
    LeadSource,
    LeadSite,
    GoogleConnection,
    EmailMailbox,
    IntegrationApiKey,
    IntegrationOAuthGrant,
    PartnerWebhookEndpoint,
    PartnerHandoverRecipient,
)
# The same, kept in the company's lead settings: payments and its own calling number.
CONNECTED_KEYS: Final = (PAY, CALLING, SETUP_KEY)
# Leads people typed in or that we made up; every other way brings somebody from outside.
BY_HAND: Final = ("manual", "referral", "synthetic")


class ClosingError(Exception):
    """``code`` is a stable word; the HTTP layer has the sentence for it."""

    def __init__(self, status: int, code: str) -> None:
        super().__init__(code)
        self.status, self.code = status, code


@dataclass(frozen=True, slots=True)
class WhatGoes:
    """What closing this company takes out of sight."""

    name: str
    test: bool
    people: int
    leads: int
    recordings: int
    connections: int
    paid_seats: int
    # The plan takes the next payment by itself: stop that first.
    plan_renews: bool
    other_owners: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class ClosedCompany:
    tenant_id: UUID
    name: str
    test: bool
    closed_at: datetime
    until: datetime
    by: str
    via: str


def _active(tenant_id: Any) -> tuple[Any, ...]:
    return (
        Membership.tenant_id == tenant_id,
        Membership.status == MembershipStatus.ACTIVE.value,
        Membership.ended_at.is_(None),
    )


async def is_owner(database: AsyncSession, tenant_id: UUID, person_id: UUID) -> bool:
    found = await database.scalar(
        select(Membership.person_id).where(
            *_active(tenant_id),
            Membership.person_id == person_id,
            Membership.role == MembershipRole.OWNER.value,
        )
    )
    return found is not None


async def _names(database: AsyncSession, people: tuple[UUID, ...]) -> tuple[str, ...]:
    found = {
        person.id: person.display_name or "Another owner"
        for person in await database.scalars(select(Person).where(Person.id.in_(people)))
    }
    return tuple(found[one] for one in people if one in found)


async def what_goes(
    database: AsyncSession, tenant_id: UUID, person_id: UUID, now: datetime
) -> WhatGoes:
    async def count(statement: Any) -> int:
        return int(await database.scalar(statement) or 0)

    tenant = await database.get(Tenant, tenant_id)
    if tenant is None:
        raise ClosingError(404, "not_found")
    others = tuple(one for one in await usable_owners(database, tenant_id) if one != person_id)
    return WhatGoes(
        name=tenant.name,
        test=await marks.is_test_company(database, tenant_id),
        people=await count(
            select(func.count())
            .select_from(Membership)
            .where(*_active(tenant_id), Membership.role != "processing")
        ),
        leads=await count(
            select(func.count())
            .select_from(Lead)
            .where(Lead.tenant_id == tenant_id, Lead.binned_at.is_(None))
        ),
        recordings=await count(
            select(func.count())
            .select_from(ConversationRecording)
            .where(
                ConversationRecording.tenant_id == tenant_id,
                ConversationRecording.deleted_at.is_(None),
            )
        ),
        connections=await count(
            select(func.count())
            .select_from(LeadWhatsAppNumber)
            .where(LeadWhatsAppNumber.tenant_id == tenant_id, LeadWhatsAppNumber.status == "active")
        )
        + await count(
            select(func.count())
            .select_from(LeadSocialAccount)
            .where(LeadSocialAccount.tenant_id == tenant_id, LeadSocialAccount.status == "active")
        ),
        paid_seats=await paid_seats(database, tenant_id, now),
        plan_renews=await plan_renews(database, tenant_id),
        other_owners=await _names(database, others),
    )


async def plan_renews(database: AsyncSession, tenant_id: UUID) -> bool:
    """A plan that charges again by itself and was not told to stop."""
    last = (
        select(BillingSubscriptionEvent)
        .where(BillingSubscriptionEvent.subscription_id == BillingSubscription.id)
        .order_by(BillingSubscriptionEvent.created_at.desc(), BillingSubscriptionEvent.id.desc())
        .limit(1)
        .lateral()
    )
    found = await database.scalar(
        select(BillingSubscription.id)
        .join(BillingAccount, BillingAccount.id == BillingSubscription.account_id)
        .join(last, true())
        .where(
            BillingAccount.tenant_id == tenant_id,
            BillingAccount.kind == "organisation",
            last.c.status.in_(("active", "past_due")),
            last.c.cancel_state == "none",
        )
        .limit(1)
    )
    return found is not None


async def one_tap(database: AsyncSession, tenant_ids: Collection[UUID]) -> set[UUID]:
    """Which of these go with "Clear all tests": made as a test, and with nobody else and
    nothing real in it. Its Bin and what was disconnected or deleted count too. Every other
    company goes only by its name and a new sign-in."""
    from ac_platform.lead_desk.practice_leads import made_up

    if not tenant_ids:
        return set()
    here = Tenant.id
    rows = await database.execute(
        select(Tenant.id, LeadDeskSettings.config)
        .join(LeadDeskSettings, LeadDeskSettings.tenant_id == here)
        .where(
            here.in_(set(tenant_ids)),
            Tenant.status == TenantStatus.ACTIVE.value,
            select(func.count())
            .select_from(Membership)
            .where(*_active(here), Membership.role != "processing")
            .scalar_subquery()
            <= 1,
            ~exists().where(
                OrganisationInvite.tenant_id == here, OrganisationInvite.status == "pending"
            ),
            ~exists().where(
                Lead.tenant_id == here,
                ~made_up(),
                or_(Lead.test_data.is_(False), Lead.source.not_in(BY_HAND)),
            ),
            ~exists().where(ConversationRecording.tenant_id == here),
            ~exists().where(
                and_(
                    BillingAccount.tenant_id == here,
                    BillingSubscription.account_id == BillingAccount.id,
                )
            ),
            *(~exists().where(table.tenant_id == here) for table in CONNECTED),
        )
    )
    return {
        tenant_id
        for tenant_id, config in rows
        if marks.made_as_test(config) and not any(config.get(key) for key in CONNECTED_KEYS)
    }


def same_name(typed: str, name: str) -> bool:
    return " ".join(typed.split()).casefold() == " ".join(name.split()).casefold()


async def _locked(database: AsyncSession, tenant_id: UUID) -> Tenant:
    """The company alone: whatever else changes its owners or its state waits."""
    await database.scalar(
        select(Organisation.tenant_id).where(Organisation.tenant_id == tenant_id).with_for_update()
    )
    try:
        # Every signed-in request holds a shared lock on its company: never wait in a circle.
        tenant = await database.scalar(
            select(Tenant)
            .where(Tenant.id == tenant_id)
            .with_for_update(nowait=True)
            .execution_options(populate_existing=True)
        )
    except DBAPIError as error:
        if getattr(error.orig, "sqlstate", None) == "55P03":
            raise ClosingError(409, "busy") from error
        raise
    if tenant is None:
        raise ClosingError(404, "not_found")
    return tenant


async def close(
    database: AsyncSession,
    tenant_id: UUID,
    *,
    person_id: UUID,
    session_id: UUID | None,
    now: datetime,
    via: Via = "delete",
    confirm: str | None = None,
) -> datetime:
    """Close it; the day until which it can come back. Closed already: the same day again."""
    if not await is_owner(database, tenant_id, person_id):
        raise ClosingError(403, "owner_only")
    tenant = await _locked(database, tenant_id)
    # A transfer or rename can finish while we wait for the organisation.
    if not await is_owner(database, tenant_id, person_id):
        raise ClosingError(403, "owner_only")
    if confirm is not None and not same_name(confirm, tenant.name):
        raise ClosingError(422, "confirm")
    row = await marks.settings_row(database, tenant_id)
    mark = marks.closed_mark(row.config)
    if tenant.status != TenantStatus.ACTIVE.value:
        if mark is None:
            raise ClosingError(409, "not_open")
        return datetime.fromisoformat(mark["until"])
    if via == "tests" and tenant_id not in await one_tap(database, {tenant_id}):
        raise ClosingError(409, "by_name")
    if await plan_renews(database, tenant_id):
        raise ClosingError(409, "plan_renews")
    until = now + timedelta(days=DAYS_BACK)
    row.config = {
        **(row.config or {}),
        marks.CLOSED: {
            "at": now.isoformat(),
            "until": until.isoformat(),
            "by": str(person_id),
            "via": via,
        },
    }
    tenant.status = TenantStatus.SUSPENDED.value
    tenant.revision += 1
    await _told(database, tenant_id, CLOSED_ACTION, person_id, session_id, now, until=until)
    await database.flush()
    return until


async def _told(
    database: AsyncSession,
    tenant_id: UUID,
    action: str,
    person_id: UUID,
    session_id: UUID | None,
    now: datetime,
    *,
    until: datetime | None = None,
) -> AuditEvent:
    owners = await usable_owners(database, tenant_id)
    event = await AuditRepository(database).append(
        tenant_id=tenant_id,
        actor_person_id=person_id,
        session_id=session_id,
        action=action,
        resource_type="organisation",
        resource_id=str(person_id),
        payload={
            "organisation_id": str(tenant_id),
            "owners_told": {str(tenant_id): [str(owner) for owner in owners]},
            **({"until": until.isoformat()} if until else {}),
        },
        now=now,
    )
    await enqueue_owners_emails(database, event, tenant_id, owners)
    return event


async def closed_of(database: AsyncSession, person_id: UUID) -> list[ClosedCompany]:
    """The closed companies this person owns, the newest first."""
    rows = (
        await database.execute(
            select(Tenant.id, Tenant.name, LeadDeskSettings.config)
            .join(Organisation, Organisation.tenant_id == Tenant.id)
            .join(LeadDeskSettings, LeadDeskSettings.tenant_id == Tenant.id)
            .join(Membership, Membership.tenant_id == Tenant.id)
            .where(
                Membership.person_id == person_id,
                Membership.role == MembershipRole.OWNER.value,
                Membership.status == MembershipStatus.ACTIVE.value,
                Membership.ended_at.is_(None),
                Tenant.status == TenantStatus.SUSPENDED.value,
            )
        )
    ).all()
    found: list[ClosedCompany] = []
    for tenant_id, name, config in rows:
        mark = marks.closed_mark(config)
        if mark is None:
            continue  # closed by our own staff: not an owner's to open again
        by = await database.get(Person, UUID(mark["by"]))
        found.append(
            ClosedCompany(
                tenant_id=tenant_id,
                name=name,
                test=marks.is_test(config),
                closed_at=datetime.fromisoformat(mark["at"]),
                until=datetime.fromisoformat(mark["until"]),
                by=(by.display_name if by else None) or "An owner",
                via=str(mark.get("via") or "delete"),
            )
        )
    found.sort(key=lambda item: item.closed_at, reverse=True)
    return found


async def take_back(
    database: AsyncSession,
    tenant_id: UUID,
    *,
    person_id: UUID,
    session_id: UUID | None,
    now: datetime,
) -> str:
    """Open it again as it was; its name. Open already: nothing changes."""
    if not await is_owner(database, tenant_id, person_id):
        raise ClosingError(404, "not_found")
    tenant = await _locked(database, tenant_id)
    if not await is_owner(database, tenant_id, person_id):
        raise ClosingError(404, "not_found")
    row = await marks.settings_row(database, tenant_id)
    mark = marks.closed_mark(row.config)
    if tenant.status == TenantStatus.ACTIVE.value:
        if mark is not None:
            await _go_on(database, row, mark, now)
        return tenant.name
    if tenant.status != TenantStatus.SUSPENDED.value or mark is None:
        raise ClosingError(404, "not_found")
    if now > datetime.fromisoformat(mark["until"]):
        raise ClosingError(409, "too_late")
    await _go_on(database, row, mark, now)
    tenant.status = TenantStatus.ACTIVE.value
    tenant.revision += 1
    await _told(database, tenant_id, TAKEN_BACK_ACTION, person_id, session_id, now)
    await database.flush()
    return tenant.name


async def _go_on(
    database: AsyncSession, row: LeadDeskSettings, mark: Mapping[str, Any], now: datetime
) -> None:
    """The mark goes, and with it what fell due while the company was closed."""
    from ac_platform.lead_desk.whatsapp.campaigns import after_closing

    row.config = {key: value for key, value in row.config.items() if key != marks.CLOSED}
    await after_closing(database, row.tenant_id, datetime.fromisoformat(mark["at"]), now)


async def settle_reopened(sessions: async_sessionmaker[AsyncSession], now: datetime) -> int:
    """Companies our own staff opened again: the old mark of the closing goes, so that nothing
    acts on it later. An owner's own way back (``take_back``) leaves none."""
    async with sessions() as database:
        found = list(
            await database.scalars(
                select(Tenant.id).where(
                    Tenant.status == TenantStatus.ACTIVE.value, marks.still_marked(Tenant.id)
                )
            )
        )
    settled = 0
    for tenant_id in found:
        # Somebody works in it right now: the next look.
        with suppress(ClosingError):
            async with sessions() as database, database.begin():
                settled += await _settle(database, tenant_id, now)
    return settled


async def _settle(database: AsyncSession, tenant_id: UUID, now: datetime) -> bool:
    tenant = await _locked(database, tenant_id)
    row = await marks.settings_row(database, tenant_id)
    mark = marks.closed_mark(row.config)
    if tenant.status != TenantStatus.ACTIVE.value or mark is None:
        return False
    await _go_on(database, row, mark, now)
    await AuditRepository(database).append(
        tenant_id=tenant_id,
        actor_person_id=None,
        actor_type="system",
        action=REOPENED_ACTION,
        resource_type="organisation",
        resource_id=str(tenant_id),
        payload={"closed_at": mark["at"]},
        now=now,
    )
    return True


async def set_test(
    database: AsyncSession,
    tenant_id: UUID,
    on: bool,
    *,
    person_id: UUID,
    session_id: UUID | None,
    now: datetime,
    made: bool = False,
    people_real: bool = False,
) -> bool:
    """Say that a company is a test, or that it is none. ``made``: it is made as one just now.

    One that becomes real has what a new real one has, the free trial too. Its test leads stay
    tests unless its owner says that the people in it are real (``people_real``).
    """
    if not await is_owner(database, tenant_id, person_id):
        raise ClosingError(403, "owner_only")
    if not await marks.is_open(database, tenant_id):
        raise ClosingError(409, "not_open")
    # Before the settings, as every other way to a new company takes them.
    creator = (
        await database.execute(
            select(Person.id, Person.status, Organisation.creation_command_id)
            .join(Organisation, Organisation.created_by_person_id == Person.id)
            .where(Organisation.tenant_id == tenant_id)
            .with_for_update(of=Person)
        )
    ).first()
    # This can be a different company from the one locked by the session.
    # Keep its owner's rights and open status stable while converting test data.
    owner = await database.scalar(
        select(Membership.person_id)
        .join(Tenant, Tenant.id == Membership.tenant_id)
        .where(
            *_active(tenant_id),
            Membership.person_id == person_id,
            Membership.role == MembershipRole.OWNER.value,
            Tenant.status == TenantStatus.ACTIVE.value,
        )
        .with_for_update(read=True)
    )
    if owner is None:
        raise ClosingError(403, "owner_only")
    row = await marks.settings_row(database, tenant_id)
    if marks.is_test(row.config) == on:
        if not on and people_real and await _still_tests(database, tenant_id):
            # Somebody answered before, and otherwise: said, never lost without a word.
            raise ClosingError(409, "answered")
        return on
    mark: Mapping[str, Any] | None = (
        {
            "at": now.astimezone(UTC).isoformat(),
            "by": str(person_id),
            **({"made": True} if made else {}),
        }
        if on
        else None
    )
    was_made = marks.made_as_test(row.config)
    await marks.write(database, tenant_id, marks.TEST, mark)
    claimed = False
    if not on and was_made and creator is not None and creator.status == PersonStatus.ACTIVE.value:
        claimed = await trial.claim(
            database,
            person_id=creator.id,
            tenant_id=tenant_id,
            command_id=creator.creation_command_id,
            now=now,
        )
    real = 0
    if not on and people_real:
        real = await _people_are_real(database, tenant_id, person_id, session_id, now)
    await AuditRepository(database).append(
        tenant_id=tenant_id,
        actor_person_id=person_id,
        session_id=session_id,
        action=TEST_ACTION,
        resource_type="organisation",
        resource_id=str(tenant_id),
        payload={"test": on, "people_real": real, "trial": claimed},
        now=now,
    )
    return on


async def _still_tests(database: AsyncSession, tenant_id: UUID) -> bool:
    from ac_platform.lead_desk.practice_leads import people_in

    return bool(await people_in(database, [tenant_id]))


async def _people_are_real(
    database: AsyncSession,
    tenant_id: UUID,
    person_id: UUID,
    session_id: UUID | None,
    now: datetime,
) -> int:
    from ac_platform.lead_desk.practice_leads import make_real
    from ac_platform.lead_desk.store import LeadDesk, Viewer

    viewer = Viewer(
        person_id=person_id, tenant_id=tenant_id, role="owner", name="", session_id=session_id
    )
    return await make_real(LeadDesk(database, viewer, now=now))


__all__ = [
    "CLOSED_ACTION",
    "DAYS_BACK",
    "TAKEN_BACK_ACTION",
    "ClosedCompany",
    "Tenant",
    "ClosingError",
    "WhatGoes",
    "close",
    "closed_of",
    "is_owner",
    "one_tap",
    "same_name",
    "set_test",
    "settle_reopened",
    "take_back",
    "what_goes",
]
