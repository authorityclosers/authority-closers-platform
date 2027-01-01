"""Welcome enrollment uses the same campaign snapshots, guard and outbox as bulk mail."""

from __future__ import annotations

from datetime import datetime
from uuid import uuid5

from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.lead_desk import purposes
from ac_platform.lead_desk.email import providers, recovery, service
from ac_platform.lead_desk.email.content import ContentError, Outgoing, render
from ac_platform.lead_desk.email.models import (
    EmailCampaign,
    EmailMailbox,
    EmailMessage,
    EmailTemplate,
)
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.models import Lead, LeadEvent
from ac_platform.lead_desk.store import LeadDesk, Viewer
from ac_platform.tenancy.models import Membership


async def enroll(
    sessions: async_sessionmaker[AsyncSession], *, now: datetime, limit: int = 50
) -> int:
    async with sessions() as db:
        ids = list(
            await db.scalars(
                select(EmailCampaign.id)
                .where(EmailCampaign.kind == "welcome", EmailCampaign.status == "running")
                .order_by(EmailCampaign.scanned_at.asc().nullsfirst(), EmailCampaign.id)
                .limit(20)
            )
        )
    added = 0
    for campaign_id in ids:
        async with sessions() as db, db.begin():
            job = await db.get(EmailCampaign, campaign_id)
            if job is None:
                continue
            role = await db.scalar(
                select(Membership.role).where(
                    Membership.tenant_id == job.tenant_id,
                    Membership.person_id == job.actor_id,
                    Membership.status == "active",
                    Membership.ended_at.is_(None),
                )
            )
            desk = LeadDesk(
                db, Viewer(job.actor_id, job.tenant_id, role or "", "Email welcome"), now=now
            )
            try:
                await service.allowed(desk, manager=True)
                generation = await recovery.generation(db, expected=job.recovery_generation or 0)
            except DeskError:
                job.scanned_at = now
                continue
            await service.lock(desk)
            await db.refresh(job, with_for_update=True)
            if job.status != "running":
                continue
            job.scanned_at = now
            cfg = providers.bulk_app()
            template = await db.get(
                EmailTemplate, (job.tenant_id, job.template_id, job.template_version)
            )
            mb = await db.scalar(
                select(EmailMailbox)
                .where(
                    EmailMailbox.tenant_id == job.tenant_id,
                    EmailMailbox.person_id == job.actor_id,
                    EmailMailbox.address == job.reply_to,
                    EmailMailbox.status == "connected",
                )
                .order_by(EmailMailbox.id)
                .limit(1)
            )
            if cfg is None or template is None or mb is None:
                continue
            seen = exists().where(
                EmailMessage.tenant_id == Lead.tenant_id,
                EmailMessage.campaign_id == job.id,
                EmailMessage.lead_id == Lead.id,
            )
            consented = exists().where(
                LeadEvent.tenant_id == Lead.tenant_id,
                LeadEvent.lead_id == Lead.id,
                LeadEvent.kind == "edited",
                LeadEvent.actor_person_id.is_not(None),
                LeadEvent.data["email_opt_in"].as_string() == "true",
                LeadEvent.data["evidence"].as_string().is_not(None),
            )
            leads = list(
                await db.scalars(
                    select(Lead)
                    .where(
                        Lead.tenant_id == job.tenant_id,
                        Lead.created_at >= job.created_at,
                        Lead.created_at <= now,
                        Lead.source.not_in(("csv", "sheet")),
                        Lead.test_data.is_(False),
                        Lead.email.is_not(None),
                        Lead.payload["email_opt_in"].as_string() == "true",
                        purposes.sales(job.tenant_id),
                        consented,
                        ~seen,
                    )
                    .order_by(Lead.created_at, Lead.id)
                    .limit(limit)
                    .with_for_update()
                )
            )
            for lead in leads:
                try:
                    safe = render(template.subject, template.body, service.values(lead))
                    out = Outgoing(uuid5(job.id, str(lead.id)), cfg.sender, lead.email or "", safe)
                except ContentError:
                    # Keep a terminal per-recipient result so malformed source data
                    # cannot occupy the oldest page forever and starve newer leads.
                    cancelled_id = uuid5(job.id, str(lead.id))
                    cancelled = EmailMessage(
                        id=cancelled_id,
                        tenant_id=job.tenant_id,
                        lead_id=lead.id,
                        actor_id=job.actor_id,
                        command_id=cancelled_id,
                        request_hash=job.request_hash,
                        recovery_generation=generation,
                        mailbox_id=mb.id,
                        mailbox_generation=mb.generation,
                        campaign_id=job.id,
                        direction="outbound",
                        status="cancelled",
                        sender=cfg.sender,
                        recipient=(lead.email or "")[:254],
                        subject="Email not queued",
                        body="",
                        text_body="",
                        internet_id=f"<{cancelled_id}@mail.salesxray.in>",
                        created_at=now,
                        updated_at=now,
                    )
                    db.add(cancelled)
                    await db.flush()
                    service.transition(desk, cancelled, "cancelled", "invalid_content")
                    added += 1
                    continue
                try:
                    proof = await service.consent_proof(desk, lead)
                except DeskError:
                    continue
                reason = None
                try:
                    await service.eligible(desk, lead, automated=True)
                except DeskError as error:
                    if not str(error).startswith("Held by the outreach limits:"):
                        reason = "enrollment_not_allowed"
                await service.subscription(desk, out.to)
                row = EmailMessage(
                    id=out.id,
                    tenant_id=job.tenant_id,
                    lead_id=lead.id,
                    actor_id=job.actor_id,
                    command_id=out.id,
                    request_hash=job.request_hash,
                    recovery_generation=generation,
                    mailbox_id=mb.id,
                    mailbox_generation=mb.generation,
                    campaign_id=job.id,
                    consent_event_id=proof,
                    direction="outbound",
                    status="cancelled" if reason else "queued",
                    sender=out.sender,
                    recipient=out.to,
                    subject=safe.subject,
                    body=safe.html,
                    text_body=safe.text,
                    internet_id=out.internet_message_id,
                    created_at=now,
                    updated_at=now,
                )
                db.add(row)
                await db.flush()
                service.transition(desk, row, row.status, reason)
                added += 1
    return added


async def finish_bulk(sessions: async_sessionmaker[AsyncSession]) -> None:
    async with sessions() as db, db.begin():
        waiting = exists().where(
            EmailMessage.campaign_id == EmailCampaign.id,
            EmailMessage.tenant_id == EmailCampaign.tenant_id,
            EmailMessage.status.in_(("queued", "dispatching")),
        )
        rows = list(
            await db.scalars(
                select(EmailCampaign)
                .where(EmailCampaign.kind == "bulk", EmailCampaign.status == "running", ~waiting)
                .with_for_update(skip_locked=True)
                .limit(100)
            )
        )
        for row in rows:
            row.status = "complete"
