"""Settings -> Security -> Delete account (Google Play, 23 Oct 2026).

Play requires apps with sign-up to let people start account deletion inside the app.
One step, in one transaction (http/routes/account_deletion.py):

- the account's one open deletion request (identity ``deletion_requests``);
- the account closes: every session is revoked and no sign-in opens it while the
  request is open (``AsyncIdentityApplication.close_account``);
- ``identity.account_closed_for_deletion.v1``: account, request, time, client address;
- an email to the person (the account is closed, what happens next) and one to the
  deletion inbox, admin@authorityclosers.com, where deletion requests have always gone.

Nothing is deleted here. The account details, recordings, reports and leads go through
the owner-approved deletion process (AGENTS.md, OWNER-APPROVED DELETIONS) within the
2 days /data-deletion promises; audit history stays. docs/product/identity/account-deletion.md.

Refused before anything changes:
- platform staff (support, admin or owner outside customer organisations): the owner
  closes those accounts;
- the only usable owner of an organisation that has other active members: they make one
  of them an owner first (Organisation -> Members), so the team keeps its workspace. An
  owner who already closed their account does not count (organisations/owners.py).
- the last usable owner of an organisation that is closed but can still come back
  (organisations/closing.py): they take it back and hand it over, or say that nobody will
  be able to take it back. It is then named in the request and in the email to the inbox.
An organisation whose owner is its only member closes with the account. Where other
owners remain, also of a closed one, each of them is told by email.

The outbox carries only the audit event id; addresses are read when the email is sent.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from ac_platform.audit.models import AuditEvent
from ac_platform.identity.models import Person
from ac_platform.kernel.events import EventCategory, EventEnvelope
from ac_platform.outbox.models import Job
from ac_platform.outbox.repository import OutboxJobRoute, OutboxRepository
from ac_platform.providers.ports import EmailMessage, PermanentProviderError
from ac_platform.tenancy.models import (
    Membership,
    MembershipRole,
    MembershipStatus,
    Organisation,
    Tenant,
    TenantStatus,
)

# What the person types to confirm (the button stays off until it matches).
CONFIRM_WORD = "DELETE"
# ``deletion_requests.reason``.
REASON_LENGTH = 500
# Where deletion requests are handled, and the support address in every message.
DELETION_INBOX = "admin@authorityclosers.com"
# The page that explains what is deleted and kept (policy-content.tsx, "data-deletion").
DATA_DELETION_PATH = "/data-deletion"

ACCOUNT_CLOSED_ACTION = "identity.account_closed_for_deletion.v1"
ACCOUNT_CLOSED_EVENT = "identity.account_closed.v1"
ACCOUNT_CLOSED_JOB = "email.identity_account_closed.v1"
ACCOUNT_CLOSED_ROUTE = OutboxJobRoute(
    job_kind=ACCOUNT_CLOSED_JOB,
    required_payload_keys=frozenset({"audit_event_id"}),
    uuid_payload_keys=frozenset({"audit_event_id"}),
)
DELETION_REQUESTED_EVENT = "identity.account_deletion_requested.v1"
DELETION_REQUESTED_JOB = "email.identity_account_deletion_requested.v1"
DELETION_REQUESTED_ROUTE = OutboxJobRoute(
    job_kind=DELETION_REQUESTED_JOB,
    required_payload_keys=frozenset({"audit_event_id"}),
    uuid_payload_keys=frozenset({"audit_event_id"}),
)
_TEMPLATES = {
    ACCOUNT_CLOSED_JOB: (ACCOUNT_CLOSED_EVENT, "identity-account-closed"),
    DELETION_REQUESTED_JOB: (DELETION_REQUESTED_EVENT, "identity-account-deletion-requested"),
}
_ROUTES = {
    ACCOUNT_CLOSED_JOB: ACCOUNT_CLOSED_ROUTE,
    DELETION_REQUESTED_JOB: DELETION_REQUESTED_ROUTE,
}


@dataclass(frozen=True, slots=True)
class OwnedOrganisation:
    tenant_id: UUID
    name: str
    other_members: int


@dataclass(frozen=True, slots=True)
class ClosedOrganisation:
    """Closed, and until this moment its last owner can still take it back."""

    tenant_id: UUID
    name: str
    other_members: int
    until: datetime


@dataclass(frozen=True, slots=True)
class DeletionCheck:
    """What deleting this account would do, and what stops it today."""

    staff: bool
    # Organisations this person alone owns that have other active members.
    transfer_first: tuple[OwnedOrganisation, ...]
    # Organisations this person alone owns and alone uses: they close with the account.
    closes_with_account: tuple[OwnedOrganisation, ...]
    # The owners who remain in each organisation this person owns with others.
    remaining_owners: tuple[tuple[UUID, tuple[UUID, ...]], ...] = ()
    # Closed ones that nobody but this person can take back, for as long as they can.
    closed: tuple[ClosedOrganisation, ...] = ()

    @property
    def blocked(self) -> bool:
        return self.staff or bool(self.transfer_first)


async def deletion_check(
    database: AsyncSession, person_id: UUID, *, lock: bool = False
) -> DeletionCheck:
    """``lock``: closing for real. The person's organisations are locked first, so two
    owners closing (or stepping down) in the same second can't both pass."""
    # Here, not at the top: the email worker imports this module's routes.
    from ac_platform.identity.application import has_platform_staff_membership
    from ac_platform.lead_desk.company_marks import closed_mark
    from ac_platform.lead_desk.models import LeadDeskSettings
    from ac_platform.organisations.owners import lock_organisations_of, usable_owners

    if lock:
        await lock_organisations_of(database, person_id)

    owner = aliased(Membership)
    other = aliased(Membership)
    rows = (
        await database.execute(
            select(
                Tenant.id,
                Tenant.name,
                Tenant.status,
                func.count(other.person_id),
            )
            .join(Organisation, Organisation.tenant_id == Tenant.id)
            .join(
                owner,
                and_(
                    owner.tenant_id == Tenant.id,
                    owner.person_id == person_id,
                    owner.role == MembershipRole.OWNER.value,
                    owner.status == MembershipStatus.ACTIVE.value,
                    owner.ended_at.is_(None),
                ),
            )
            .outerjoin(
                other,
                and_(
                    other.tenant_id == Tenant.id,
                    other.person_id != person_id,
                    other.status == MembershipStatus.ACTIVE.value,
                    other.ended_at.is_(None),
                ),
            )
            .where(Tenant.status.in_((TenantStatus.ACTIVE.value, TenantStatus.SUSPENDED.value)))
            .group_by(Tenant.id, Tenant.name, Tenant.status)
            .order_by(Tenant.name, Tenant.id)
        )
    ).all()
    transfer: list[OwnedOrganisation] = []
    closes: list[OwnedOrganisation] = []
    closed: list[ClosedOrganisation] = []
    remaining: list[tuple[UUID, tuple[UUID, ...]]] = []
    for tenant_id, name, status, others in rows:
        until = None
        if status != TenantStatus.ACTIVE.value:
            settings = await database.get(LeadDeskSettings, tenant_id, populate_existing=True)
            mark = closed_mark(settings.config if settings is not None else None)
            until = datetime.fromisoformat(mark["until"]) if mark is not None else None
            if until is None or until < datetime.now(UTC):
                continue  # no owner's to take back any more
        owners = tuple(
            owner_id
            for owner_id in await usable_owners(database, tenant_id)
            if owner_id != person_id
        )
        if owners:
            remaining.append((tenant_id, owners))
            continue  # someone else still owns it and can act
        if until is not None:
            closed.append(ClosedOrganisation(tenant_id, name, int(others), until))
            continue
        organisation = OwnedOrganisation(tenant_id, name, int(others))
        (transfer if others else closes).append(organisation)
    return DeletionCheck(
        staff=await has_platform_staff_membership(database, person_id),
        transfer_first=tuple(transfer),
        closes_with_account=tuple(closes),
        remaining_owners=tuple(remaining),
        closed=tuple(closed),
    )


def named(organisations: Any) -> str:
    """The closed organisations of an audit event, by name and last day, for people."""
    found = []
    for item in organisations if isinstance(organisations, list) else ():
        if not isinstance(item, Mapping) or not item.get("name"):
            continue
        until = datetime.fromisoformat(str(item["until"])).astimezone(UTC).strftime("%d %b %Y")
        found.append(f"{item['name']} (until {until})")
    return ", ".join(found)


def request_reason(reason: str | None, closed: str) -> str | None:
    """The person's own words, whole, and the closed organisations behind them as far as the
    request has room; the audit event has them all."""
    if not closed:
        return reason
    note = f"Closed, and nobody can take back: {closed}"
    room = REASON_LENGTH - (len(reason) + 1 if reason else 0)
    if len(note) > room:
        note = f"{note[: room - 3]}..." if room > 60 else ""
    return "\n".join(part for part in (reason, note) if part)


async def enqueue_account_closed_emails(database: AsyncSession, event: AuditEvent) -> None:
    """Queue both emails in the same transaction as the request and its audit event."""

    if event.action != ACCOUNT_CLOSED_ACTION or event.actor_person_id is None:
        raise ValueError("only an account-closed audit event has these emails")
    outbox = OutboxRepository(database)
    for name, template in _TEMPLATES.values():
        await outbox.enqueue(
            EventEnvelope(
                name=name,
                category=EventCategory.OPERATIONAL,
                aggregate_type="person",
                aggregate_id=event.actor_person_id,
                tenant_id=event.tenant_id,
                payload={"audit_event_id": str(event.id)},
            ),
            dedupe_key=f"{template}:{event.id}",
        )


async def resolve_account_deletion_message(
    database: AsyncSession, settings: Any, job: Job, *, provider_key: str
) -> EmailMessage:
    template = _TEMPLATES.get(job.kind)
    if template is None:
        raise PermanentProviderError("account deletion email route is unavailable")
    payload = _ROUTES[job.kind].normalize_payload(job.payload)
    event = await database.get(AuditEvent, UUID(payload["audit_event_id"]))
    if event is None or event.action != ACCOUNT_CLOSED_ACTION or event.actor_person_id is None:
        raise PermanentProviderError("account deletion email is unavailable")
    person = await database.get(Person, event.actor_person_id)
    if person is None or not person.email:
        raise PermanentProviderError("account deletion email has no account address")
    facts = event.payload if isinstance(event.payload, dict) else {}
    origin = str(settings.sales_xray_app_url or settings.public_app_url).rstrip("/")
    if job.kind == ACCOUNT_CLOSED_JOB:
        return EmailMessage(
            to=person.email,
            template=template[1],
            template_version=1,
            idempotency_key=provider_key,
            communication_class="verification_security",
            variables={
                "first_name": person.first_name or "there",
                "closed_at": event.occurred_at.isoformat(),
                "support_email": DELETION_INBOX,
                "action_link": f"{origin}{DATA_DELETION_PATH}",
            },
        )
    closing = facts.get("organisations_closing")
    return EmailMessage(
        to=DELETION_INBOX,
        template=template[1],
        template_version=1,
        idempotency_key=provider_key,
        communication_class="verification_security",
        variables={
            "first_name": "team",
            "account_email": person.email,
            "person_id": str(person.id),
            "request_id": str(facts.get("deletion_request_id") or ""),
            "closed_at": event.occurred_at.isoformat(),
            "organisations_closing": str(len(closing) if isinstance(closing, list) else 0),
            "organisations_closed": named(facts.get("organisations_closed")),
            "action_link": f"{origin}{DATA_DELETION_PATH}",
        },
    )


__all__ = [
    "ACCOUNT_CLOSED_ACTION",
    "ACCOUNT_CLOSED_EVENT",
    "ACCOUNT_CLOSED_JOB",
    "ACCOUNT_CLOSED_ROUTE",
    "CONFIRM_WORD",
    "DATA_DELETION_PATH",
    "DELETION_INBOX",
    "DELETION_REQUESTED_EVENT",
    "DELETION_REQUESTED_JOB",
    "DELETION_REQUESTED_ROUTE",
    "ClosedOrganisation",
    "DeletionCheck",
    "OwnedOrganisation",
    "deletion_check",
    "enqueue_account_closed_emails",
    "named",
    "request_reason",
    "resolve_account_deletion_message",
]
