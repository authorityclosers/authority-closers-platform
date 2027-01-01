"""Two-phase email dispatch. A committed attempt always precedes the provider effect.

A crashed/expired attempt becomes uncertain and is never automatically resent.
Locks on mailbox, lead and campaign serialize disconnect, suppression and pause
against execution. Recovery fences stale acknowledgements by an immutable lease ID.
"""

from __future__ import annotations

import os
from datetime import UTC, datetime, timedelta
from typing import cast
from uuid import UUID, uuid4

import httpx
from sqlalchemy import exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.lead_desk import outreach
from ac_platform.lead_desk.company_marks import open_ones
from ac_platform.lead_desk.email import providers, recovery, service
from ac_platform.lead_desk.email.content import Outgoing, address, render
from ac_platform.lead_desk.email.models import EmailCampaign, EmailMailbox, EmailMessage
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.models import Lead, LeadTouch
from ac_platform.lead_desk.store import LeadDesk, Viewer
from ac_platform.tenancy.models import Membership

ATTEMPT_TTL = timedelta(minutes=2)


def recipient_allowed(recipient: str, environment: str) -> bool:
    recipient = address(recipient).casefold()
    if environment == "production":
        return True
    # Exact, operator-provisioned test identities only; no domain-wide allowlist.
    configured = {
        v.strip().casefold()
        for v in os.environ.get("AC_EMAIL_TEST_RECIPIENTS", "").split(",")
        if v.strip()
    }
    return recipient in configured or recipient.rsplit("@", 1)[1] in {
        "example.test",
        "example.invalid",
        "example.com",
        "example.org",
        "example.net",
    }


async def desk_for(db: AsyncSession, row: EmailMessage, now: datetime) -> LeadDesk:
    role = await db.scalar(
        select(Membership.role).where(
            Membership.tenant_id == row.tenant_id,
            Membership.person_id == row.actor_id,
            Membership.status == "active",
            Membership.ended_at.is_(None),
        )
    )
    desk = LeadDesk(db, Viewer(row.actor_id, row.tenant_id, role or "", "Email sender"), now=now)
    await service.allowed(desk, manager=row.campaign_id is not None)
    return desk


async def campaign(desk: LeadDesk, row: EmailMessage) -> EmailCampaign | None:
    if row.campaign_id is None:
        return None
    result = await desk.db.scalar(
        select(EmailCampaign)
        .where(
            EmailCampaign.tenant_id == row.tenant_id,
            EmailCampaign.id == row.campaign_id,
        )
        .with_for_update()
    )
    if result is None or result.status != "running":
        raise DeskError(409, "This email campaign is paused or ended.")
    return result


async def validate(
    desk: LeadDesk, row: EmailMessage, environment: str
) -> tuple[Lead, EmailMailbox | None]:
    await campaign(desk, row)
    if not await open_ones(desk.db, {row.tenant_id}):
        raise DeskError(409, "The company was deleted.")
    lead = await desk._lead(row.lead_id, lock=True)
    if address(lead.email or "").casefold() != row.recipient.casefold():
        raise DeskError(409, "The lead's email address changed. Compose a new email.")
    if not recipient_allowed(row.recipient, environment):
        raise DeskError(409, "Use a configured test recipient in this environment.")
    # Exclude this attempt's reservation from its own outreach check.
    touch = await desk.db.get(LeadTouch, row.touch_id) if row.touch_id else None
    counted = touch.counted if touch is not None else False
    if touch is not None:
        touch.counted = False
        await desk.db.flush()
    try:
        await service.eligible(desk, lead, automated=row.campaign_id is not None)
    finally:
        if touch is not None:
            touch.counted = counted
            await desk.db.flush()
    mb = None
    if row.mailbox_id is not None:
        mb = await service.mailbox(desk, row.mailbox_id)
        if mb.generation != row.mailbox_generation or (
            row.campaign_id is None and mb.address != row.sender
        ):
            raise DeskError(409, "The mailbox connection changed. Compose a new email.")
        if providers.app(cast(providers.Provider, mb.provider)) is None:
            raise providers.ProviderError("unavailable")
    if row.campaign_id is not None and providers.bulk_app() is None:
        raise providers.ProviderError("unavailable")
    return lead, mb


async def _touch(desk: LeadDesk, row: EmailMessage, *, sent: bool) -> None:
    touch = await desk.db.get(LeadTouch, row.touch_id) if row.touch_id else None
    if touch is None:
        return
    touch.status = "sent" if sent else "failed"
    touch.expires_at = None
    touch.status_at = desk.now
    touch.updated_at = desk.now
    if not sent:
        touch.counted = False
    # Uncertain effects remain counted, protecting the lead from accidental duplicates.
    touch.error_code = row.error_code
    if sent and touch.event_id is None:
        lead = await desk._lead(row.lead_id, lock=True)
        event = desk._event(
            lead,
            "email",
            {
                "channel": "email",
                "email_id": str(row.id),
                "touch_id": str(touch.id),
                "status": row.status,
            },
            actor=row.actor_id,
        )
        touch.event_id = event.id
    if sent:
        lead = await desk._lead(row.lead_id, lock=True)
        await outreach._after_write(desk, lead, touch, sender=None)
    await desk.db.flush()


async def recover(db: AsyncSession, now: datetime, *, limit: int = 100) -> int:
    rows = list(
        await db.scalars(
            select(EmailMessage)
            .where(
                EmailMessage.status == "dispatching",
                EmailMessage.attempted_at < now - ATTEMPT_TTL,
            )
            .order_by(EmailMessage.id)
            .limit(limit)
            .with_for_update(skip_locked=True)
        )
    )
    for row in rows:
        # Recovery must work even after the actor lost workspace access.
        desk = LeadDesk(db, Viewer(row.actor_id, row.tenant_id, "", "Email recovery"), now=now)
        service.transition(desk, row, "uncertain", "interrupted")
        touch = await db.get(LeadTouch, row.touch_id) if row.touch_id else None
        if touch is not None:
            touch.status, touch.expires_at = "sent", None
            touch.error_code, touch.updated_at = "email_unconfirmed", now
            lead = await db.scalar(
                select(Lead)
                .where(Lead.id == row.lead_id, Lead.tenant_id == row.tenant_id)
                .with_for_update()
            )
            if lead is not None:
                if touch.event_id is None:
                    event = desk._event(
                        lead,
                        "email",
                        {"email_id": str(row.id), "touch_id": str(touch.id), "status": "uncertain"},
                        actor=None,
                    )
                    touch.event_id = event.id
                await outreach._after_write(desk, lead, touch, sender=None)
    return len(rows)


async def claim(
    sessions: async_sessionmaker[AsyncSession],
    message_id: UUID,
    *,
    now: datetime,
    environment: str,
    external_side_effects_hold: bool = True,
) -> UUID | None:
    if external_side_effects_hold:
        return None
    async with sessions() as db, db.begin():
        initial = await db.get(EmailMessage, message_id)
        if initial is None:
            return None
        # Identity fences always precede tenant serialization, as in HTTP auth.
        authorized = True
        try:
            desk = await desk_for(db, initial, now)
        except DeskError:
            authorized = False
            desk = LeadDesk(
                db, Viewer(initial.actor_id, initial.tenant_id, "", "Email hold"), now=now
            )
        try:
            await recovery.generation(db, expected=initial.recovery_generation or 0)
        except DeskError:
            return None
        await service.lock(desk)
        row = await db.scalar(
            select(EmailMessage)
            .where(EmailMessage.id == message_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if row is None or row.status != "queued":
            return None
        if not authorized:
            service.transition(desk, row, "cancelled", "execution_not_allowed")
            return None
        try:
            # All per-tenant commands follow the same ordering, preventing quota races.
            await service.lock(desk)
            if row.campaign_id is not None:
                job = await db.scalar(
                    select(EmailCampaign)
                    .where(
                        EmailCampaign.id == row.campaign_id,
                        EmailCampaign.tenant_id == row.tenant_id,
                    )
                    .with_for_update()
                )
                if job is not None and job.status == "paused":
                    return None
            lead, _ = await validate(desk, row, environment)
            day = now.replace(hour=0, minute=0, second=0, microsecond=0)
            count = (
                await db.scalar(
                    select(func.count())
                    .select_from(EmailMessage)
                    .where(
                        EmailMessage.tenant_id == row.tenant_id,
                        EmailMessage.attempted_at >= day,
                        EmailMessage.status.in_(
                            (
                                "dispatching",
                                "accepted",
                                "uncertain",
                                "delivered",
                                "replied",
                                "bounced",
                                "failed",
                            )
                        ),
                    )
                )
                or 0
            )
            if count >= 1000:
                row.updated_at = now
                # A safety ceiling, not a purchased provider allowance. Hold until tomorrow.
                return None
            result = await service.guard_email(desk, lead, automated=row.campaign_id is not None)
            touch = await outreach.record_touch(
                desk,
                lead,
                channel="email",
                content_kind="text",
                via="cloud",
                sender_type="automation" if row.campaign_id else "person",
                person_id=row.actor_id,
                automation="email_campaign" if row.campaign_id else None,
                provider="other",
                command_id=row.command_id,
                result=result,
                reserve=True,
            )
            row.touch_id = touch.id
            row.attempted_at, row.lease_id = now, uuid4()
            service.transition(desk, row, "dispatching")
            return row.lease_id
        except (DeskError, providers.ProviderError, ValueError) as error:
            if isinstance(error, DeskError) and str(error).startswith(
                "Held by the outreach limits:"
            ):
                row.updated_at = now
                return None
            desk = LeadDesk(db, Viewer(row.actor_id, row.tenant_id, "", "Email hold"), now=now)
            service.transition(desk, row, "cancelled", "execution_not_allowed")
            return None


async def access(desk: LeadDesk, mb: EmailMailbox, adapter: providers.Mailbox) -> str:
    if (
        mb.expires_at is not None
        and mb.expires_at > desk.now + timedelta(minutes=1)
        and mb.access_box
    ):
        return providers.unseal(
            adapter.cfg,
            mb.access_box,
            tenant_id=desk.tenant_id,
            person_id=mb.person_id,
            kind="access",
        )
    if not mb.refresh_box:
        raise providers.ProviderError("reconnect")
    refresh = providers.unseal(
        adapter.cfg,
        mb.refresh_box,
        tenant_id=desk.tenant_id,
        person_id=mb.person_id,
        kind="refresh",
    )
    tokens = await adapter.refresh(refresh)
    mb.access_box = providers.seal(
        adapter.cfg, tokens.access, tenant_id=desk.tenant_id, person_id=mb.person_id, kind="access"
    )
    if tokens.refresh is not None:
        mb.refresh_box = providers.seal(
            adapter.cfg,
            tokens.refresh,
            tenant_id=desk.tenant_id,
            person_id=mb.person_id,
            kind="refresh",
        )
    mb.expires_at, mb.updated_at = desk.now + timedelta(seconds=tokens.expires_in), desk.now
    return tokens.access


async def deliver(
    sessions: async_sessionmaker[AsyncSession],
    message_id: UUID,
    lease_id: UUID,
    client: httpx.AsyncClient,
    *,
    now: datetime,
    environment: str,
    origin: str,
    external_side_effects_hold: bool = True,
) -> str | None:
    """Acknowledge only the exact committed attempt. Never retry a send in this function."""
    if external_side_effects_hold:
        return None
    async with sessions() as db, db.begin():
        initial = await db.get(EmailMessage, message_id)
        if initial is None:
            return None
        # Identity fences always precede tenant serialization, as in HTTP auth.
        authorized = True
        try:
            desk = await desk_for(db, initial, now)
        except DeskError:
            authorized = False
            desk = LeadDesk(
                db, Viewer(initial.actor_id, initial.tenant_id, "", "Email hold"), now=now
            )
        try:
            await recovery.generation(db, expected=initial.recovery_generation or 0)
        except DeskError:
            return None
        await service.lock(desk)
        row = await db.scalar(
            select(EmailMessage)
            .where(EmailMessage.id == message_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if row is None or row.status != "dispatching" or row.lease_id != lease_id:
            return None
        if not authorized:
            service.transition(desk, row, "cancelled", "execution_not_allowed")
            await _touch(desk, row, sent=False)
            return row.status
        started = False
        mb = None
        try:
            await service.lock(desk)
            if row.attempted_at is None or now >= row.attempted_at + ATTEMPT_TTL:
                raise providers.DeliveryUncertain()
            _, mb = await validate(desk, row, environment)
            out = Outgoing(row.id, row.sender, row.recipient, render(row.subject, row.body, {}))
            if mb is not None and row.campaign_id is None:
                cfg = providers.app(cast(providers.Provider, mb.provider))
                if cfg is None:
                    raise providers.ProviderError("unavailable")
                adapter = providers.Mailbox(cfg, client)
                token = await access(desk, mb, adapter)
                started = True
                accepted = await adapter.send(token, out, at=row.created_at)
            else:
                cfg_bulk = providers.bulk_app()
                job = await campaign(desk, row)
                if cfg_bulk is None or job is None:
                    raise providers.ProviderError("unavailable")
                sub = await service.subscription(desk, row.recipient)
                if sub.suppressed_at:
                    raise DeskError(409, "This recipient unsubscribed.")
                started = True
                accepted = await providers.send_bulk(
                    cfg_bulk,
                    client,
                    out,
                    reply_to=job.reply_to,
                    unsubscribe_url=origin.rstrip("/")
                    + "/v1/lead-desk/email/unsubscribe/"
                    + sub.token,
                    tenant_id=row.tenant_id,
                )
            row.provider_id = accepted.provider_id
            service.transition(desk, row, "accepted")
            await _touch(desk, row, sent=True)
            await service.audit(desk, "accepted", row.id, {"lead_id": str(row.lead_id)})
        except providers.DeliveryUncertain:
            service.transition(desk, row, "uncertain", "delivery_unconfirmed")
            await _touch(desk, row, sent=True)
        except providers.ProviderError as error:
            if mb is not None and error.code == "reconnect":
                mb.status = "reconnect"
            service.transition(desk, row, "failed", error.code)
            await _touch(desk, row, sent=False)
        except (DeskError, ValueError):
            service.transition(
                desk, row, "uncertain" if started else "cancelled", "execution_changed"
            )
            await _touch(desk, row, sent=started)
        # Unexpected exceptions roll back acknowledgement, leaving a durable attempt
        # for recovery. No generic exception handler turns a possible send into retry.
        return row.status


async def run_pass(
    sessions: async_sessionmaker[AsyncSession],
    client: httpx.AsyncClient,
    *,
    environment: str,
    origin: str,
    limit: int = 20,
    external_side_effects_hold: bool = True,
) -> int:
    if external_side_effects_hold:
        return 0
    now = datetime.now(UTC)
    async with sessions() as db, db.begin():
        try:
            await recovery.generation(db)
        except DeskError:
            return 0
        await recover(db, now)
        ids = list(
            await db.scalars(
                select(EmailMessage.id)
                .where(
                    EmailMessage.status == "queued",
                    or_(
                        EmailMessage.campaign_id.is_(None),
                        exists().where(
                            EmailCampaign.tenant_id == EmailMessage.tenant_id,
                            EmailCampaign.id == EmailMessage.campaign_id,
                            EmailCampaign.status != "paused",
                        ),
                    ),
                )
                .order_by(EmailMessage.updated_at, EmailMessage.id)
                .limit(limit)
            )
        )
    count = 0
    for message_id in ids:
        lease = await claim(
            sessions,
            message_id,
            now=datetime.now(UTC),
            environment=environment,
            external_side_effects_hold=external_side_effects_hold,
        )
        if lease is not None:
            await deliver(
                sessions,
                message_id,
                lease,
                client,
                now=datetime.now(UTC),
                environment=environment,
                origin=origin,
                external_side_effects_hold=external_side_effects_hold,
            )
            count += 1
    return count
