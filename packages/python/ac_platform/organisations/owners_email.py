"""The emails when a company's owners change: one made owner, one stepping down, ownership
moving on, or an owner's account closing.

As the transfer's own two emails (ownership_email.py), a message is resolved when it is
sent. The outbox carries ids only: the audit event, the company, and who is told. That
person must be on the list the event itself recorded, so a stray job writes to nobody.
"""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.audit.models import AuditEvent
from ac_platform.identity.models import Person
from ac_platform.kernel.events import EventCategory, EventEnvelope
from ac_platform.organisations.owners import (
    OWNER_ADDED_ACTION,
    OWNER_STEPPED_DOWN_ACTION,
    OWNERSHIP_TRANSFERRED_ACTION,
)
from ac_platform.organisations.ownership_email import MEMBERS_PATH, SUPPORT_EMAIL, person_name
from ac_platform.outbox.models import Job
from ac_platform.outbox.repository import OutboxJobRoute, OutboxRepository
from ac_platform.providers.ports import EmailMessage, PermanentProviderError
from ac_platform.tenancy.models import Tenant, TenantStatus

OWNERS_EVENT = "organisation.owners_changed.v1"
OWNERS_JOB = "email.organisation_owners.v1"
_IDS = frozenset({"audit_event_id", "organisation_id", "recipient_person_id"})
OWNERS_ROUTE = OutboxJobRoute(
    job_kind=OWNERS_JOB, required_payload_keys=_IDS, uuid_payload_keys=_IDS
)
# identity/account_deletion.py ACCOUNT_CLOSED_ACTION; that module queues these emails too.
_ACCOUNT_CLOSED = "identity.account_closed_for_deletion.v1"
DELETE_PATH = "/settings/delete"
CHANGES = {
    OWNER_ADDED_ACTION: "added",
    OWNER_STEPPED_DOWN_ACTION: "stepped_down",
    OWNERSHIP_TRANSFERRED_ACTION: "transferred",
    _ACCOUNT_CLOSED: "account_closed",
    # closing.py: a company was deleted by an owner, or taken back.
    "organisation.closed": "closed",
    "organisation.taken_back": "taken_back",
}


async def enqueue_owners_emails(
    database: AsyncSession, event: AuditEvent, tenant_id: UUID, recipients: Iterable[UUID]
) -> None:
    """Queue one email per person, in the same transaction as the change."""

    if event.action not in CHANGES:
        raise ValueError("only a change of owners has these emails")
    for person_id in sorted(set(recipients), key=str):
        await OutboxRepository(database).enqueue(
            EventEnvelope(
                name=OWNERS_EVENT,
                category=EventCategory.OPERATIONAL,
                aggregate_type="organisation",
                aggregate_id=tenant_id,
                tenant_id=tenant_id,
                payload={
                    "audit_event_id": str(event.id),
                    "organisation_id": str(tenant_id),
                    "recipient_person_id": str(person_id),
                },
            ),
            dedupe_key=f"organisation-owners:{event.id}:{tenant_id.hex}:{person_id.hex}",
        )


def _told(event: AuditEvent, tenant_id: str) -> set[str]:
    """Who the event itself says is told about this company."""
    facts = event.payload if isinstance(event.payload, dict) else {}
    told = facts.get("owners_told")
    listed = told.get(tenant_id) if isinstance(told, dict) else None
    return {str(person) for person in listed} if isinstance(listed, list) else set()


def _uuid(value: object) -> UUID | None:
    try:
        return UUID(str(value))
    except ValueError:
        return None


async def resolve_owners_message(
    database: AsyncSession, settings: Any, job: Job, *, provider_key: str
) -> EmailMessage:
    if job.kind != OWNERS_JOB:
        raise PermanentProviderError("owners notice route is unavailable")
    payload = OWNERS_ROUTE.normalize_payload(job.payload)
    tenant_id = UUID(payload["organisation_id"])
    recipient_id = UUID(payload["recipient_person_id"])
    event = await database.get(AuditEvent, UUID(payload["audit_event_id"]))
    change = None if event is None else CHANGES.get(event.action)
    if (
        event is None
        or change is None
        or job.tenant_id != tenant_id
        or (change != "account_closed" and event.tenant_id != tenant_id)
        or str(recipient_id) not in _told(event, str(tenant_id))
    ):
        raise PermanentProviderError("owners notice is unavailable")
    subject_id = event.actor_person_id if change == "account_closed" else _uuid(event.resource_id)
    recipient = await database.get(Person, recipient_id)
    subject = None if subject_id is None else await database.get(Person, subject_id)
    # Our own operator is named as such, never as a colleague.
    actor = (
        await database.get(Person, event.actor_person_id)
        if event.actor_person_id is not None and event.reason is None
        else None
    )
    tenant = await database.get(Tenant, tenant_id)
    if recipient is None or not recipient.email or tenant is None or subject is None:
        raise PermanentProviderError("owners notice has no recipient")
    origin = settings.sales_xray_app_url or settings.public_app_url
    # A closed company has no team page: what is left to do stands under Delete.
    shut = change == "closed" or tenant.status != TenantStatus.ACTIVE.value
    path = DELETE_PATH if shut else MEMBERS_PATH
    return EmailMessage(
        to=recipient.email,
        template="organisation-owners",
        template_version=1,
        idempotency_key=provider_key,
        communication_class="verification_security",
        variables={
            "first_name": recipient.first_name or "there",
            "organisation_name": tenant.name,
            "change": change,
            "side": (
                "subject"
                if subject_id == recipient_id
                else "actor"
                if event.actor_person_id == recipient_id and event.reason is None
                else "owner"
            ),
            "person_name": person_name(subject),
            "actor_name": "Sales XRay support" if actor is None else person_name(actor),
            "changed_at": event.occurred_at.isoformat(),
            "support_email": SUPPORT_EMAIL,
            "action_link": f"{str(origin).rstrip('/')}{path}",
        },
    )


__all__ = [
    "OWNERS_EVENT",
    "OWNERS_JOB",
    "OWNERS_ROUTE",
    "enqueue_owners_emails",
    "resolve_owners_message",
]
