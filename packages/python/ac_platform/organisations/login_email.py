"""Notify a member when a company issues a login or changes its password."""

from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.audit.models import AuditEvent
from ac_platform.identity.models import Person
from ac_platform.kernel.events import EventCategory, EventEnvelope
from ac_platform.outbox.models import Job
from ac_platform.outbox.repository import OutboxJobRoute, OutboxRepository
from ac_platform.providers.ports import EmailMessage, PermanentProviderError
from ac_platform.tenancy.models import Tenant

LOGIN_EVENT = "organisation.login_changed.v1"
LOGIN_JOB = "email.organisation_login.v1"
_IDS = frozenset({"audit_event_id", "recipient_person_id"})
LOGIN_ROUTE = OutboxJobRoute(job_kind=LOGIN_JOB, required_payload_keys=_IDS, uuid_payload_keys=_IDS)
_ACTIONS = {
    "organisation.company_login_create": "created",
    "organisation.company_login_reset": "reset",
}


async def enqueue_login_email(database: AsyncSession, event: AuditEvent, person_id: UUID) -> None:
    recipient = await database.get(Person, person_id)
    if not recipient or not recipient.email or not recipient.email_verified_at:
        return
    await OutboxRepository(database).enqueue(
        EventEnvelope(
            name=LOGIN_EVENT,
            category=EventCategory.OPERATIONAL,
            aggregate_type="organisation",
            aggregate_id=event.tenant_id,
            tenant_id=event.tenant_id,
            payload={"audit_event_id": str(event.id), "recipient_person_id": str(person_id)},
        ),
        dedupe_key=f"organisation-login:{event.id}:{person_id.hex}",
    )


async def resolve_login_message(
    database: AsyncSession, settings: Any, job: Job, *, provider_key: str
) -> EmailMessage:
    if job.kind != LOGIN_JOB:
        raise PermanentProviderError("Login notice route is unavailable")
    payload = LOGIN_ROUTE.normalize_payload(job.payload)
    person_id = UUID(payload["recipient_person_id"])
    event = await database.get(AuditEvent, UUID(payload["audit_event_id"]))
    if (
        not event
        or event.tenant_id != job.tenant_id
        or event.action not in _ACTIONS
        or event.payload.get("person_id") != str(person_id)
    ):
        raise PermanentProviderError("Login notice is unavailable")
    person = await database.get(Person, person_id)
    tenant = await database.get(Tenant, job.tenant_id)
    if not person or not person.email or not person.email_verified_at or not tenant:
        raise PermanentProviderError("Login notice has no recipient")
    return EmailMessage(
        to=person.email,
        template="organisation-login",
        template_version=1,
        idempotency_key=provider_key,
        communication_class="verification_security",
        variables={
            "first_name": person.first_name or "there",
            "organisation_name": tenant.name,
            "change": _ACTIONS[event.action],
            "action_link": str(settings.sales_xray_app_url or settings.public_app_url).rstrip("/")
            + "/contact",
        },
    )
