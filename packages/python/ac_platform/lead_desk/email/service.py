"""Transactional email operations. Callers own commit boundaries; no send occurs here."""

from __future__ import annotations

import hashlib
import json
import secrets
from dataclasses import dataclass, field, replace
from datetime import timedelta
from typing import Any, Literal, cast
from uuid import UUID, uuid4

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select, text

from ac_platform.audit.service import AuditRepository
from ac_platform.identity.models import Person
from ac_platform.lead_desk import outreach
from ac_platform.lead_desk.contracts import OutreachGuard
from ac_platform.lead_desk.email import providers, recovery
from ac_platform.lead_desk.email.content import VARIABLES, Outgoing, address, render
from ac_platform.lead_desk.email.models import (
    EmailCampaign,
    EmailMailbox,
    EmailMessage,
    EmailOAuth,
    EmailSubscription,
    EmailTemplate,
    EmailTransition,
)
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.models import Lead, LeadEvent
from ac_platform.lead_desk.store import SELLER_ROLES, LeadDesk
from ac_platform.lead_desk.vocabulary import STAGE_LABELS
from ac_platform.tenancy.models import Membership, Tenant


class Command(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Send(Command):
    command_id: UUID
    mailbox_id: UUID
    subject: str = Field(min_length=1, max_length=256)
    body: str = Field(min_length=1, max_length=100_000)


class TemplateCommand(Command):
    command_id: UUID
    expected_version: int = Field(ge=0, strict=True)
    name: str = Field(min_length=1, max_length=120)
    subject: str = Field(min_length=1, max_length=256)
    body: str = Field(min_length=1, max_length=100_000)
    archived: bool = False


class CampaignCommand(Command):
    command_id: UUID
    name: str = Field(min_length=1, max_length=120)
    template_id: UUID
    template_version: int = Field(ge=1, strict=True)
    lead_ids: list[UUID] = Field(default_factory=list, max_length=2000)
    kind: Literal["bulk", "welcome"] = "bulk"
    reply_to: str = Field(max_length=254)


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def fingerprint(command: BaseModel) -> str:
    return digest(json.dumps(command.model_dump(mode="json"), sort_keys=True))


async def lock(desk: LeadDesk, purpose: str = "email") -> None:
    # A stable transaction lock protects absent-row creation and command replay.
    key = int.from_bytes(
        hashlib.sha256(f"{purpose}:{desk.tenant_id}".encode()).digest()[:8], "big", signed=True
    )
    await desk.db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": key})


async def audit(desk: LeadDesk, action: str, resource: UUID, payload: dict[str, Any]) -> None:
    await AuditRepository(desk.db).append(
        tenant_id=desk.tenant_id,
        actor_person_id=desk.viewer.person_id,
        session_id=desk.viewer.session_id,
        action="lead_desk.email." + action,
        resource_type="lead_desk.email",
        resource_id=str(resource),
        payload=payload,
        reason="Email in Lead Desk",
        now=desk.now,
    )


async def allowed(desk: LeadDesk, *, manager: bool = False) -> None:
    # Match authentication's Person -> Tenant -> Membership order. Shared
    # fences retain revocation protection without upgrading concurrent readers.
    person = await desk.db.scalar(
        select(Person).where(Person.id == desk.viewer.person_id).with_for_update(read=True)
    )
    tenant = await desk.db.scalar(
        select(Tenant).where(Tenant.id == desk.tenant_id).with_for_update(read=True)
    )
    role = await desk.db.scalar(
        select(Membership.role)
        .where(
            Membership.tenant_id == desk.tenant_id,
            Membership.person_id == desk.viewer.person_id,
            Membership.status == "active",
            Membership.ended_at.is_(None),
        )
        .with_for_update(read=True)
    )
    if (
        person is None
        or person.status != "active"
        or tenant is None
        or tenant.status != "active"
        or role != desk.viewer.role
        or role not in SELLER_ROLES
        or (manager and not desk.viewer.can_manage)
    ):
        raise DeskError(
            403,
            "Only active sales team members can send email. "
            "Campaigns and templates need a manager.",
        )


async def mailbox(desk: LeadDesk, mailbox_id: UUID, *, connected: bool = True) -> EmailMailbox:
    row = await desk.db.scalar(
        select(EmailMailbox)
        .where(
            EmailMailbox.tenant_id == desk.tenant_id,
            EmailMailbox.person_id == desk.viewer.person_id,
            EmailMailbox.id == mailbox_id,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if row is None:
        raise DeskError(404, "This mailbox isn't yours.")
    if connected and (row.status != "connected" or not row.address or not row.refresh_box):
        raise DeskError(409, "Connect this mailbox again before sending.")
    return row


async def start_connect(desk: LeadDesk, cfg: providers.App, origin: str) -> str:
    await allowed(desk)
    if desk.viewer.session_id is None:
        raise DeskError(401, "Sign in again to connect email.")
    redirect = providers.callback_url(origin, cfg.provider)
    await lock(desk)
    row = await desk.db.scalar(
        select(EmailMailbox)
        .where(
            EmailMailbox.tenant_id == desk.tenant_id,
            EmailMailbox.person_id == desk.viewer.person_id,
            EmailMailbox.provider == cfg.provider,
        )
        .with_for_update()
    )
    if row is None:
        row = EmailMailbox(
            id=uuid4(),
            tenant_id=desk.tenant_id,
            person_id=desk.viewer.person_id,
            provider=cfg.provider,
            generation=1,
            status="disconnected",
            created_at=desk.now,
            updated_at=desk.now,
        )
        desk.db.add(row)
    # Starting a second connection invalidates previous challenges without deleting history.
    row.generation += 1
    row.updated_at = desk.now
    auth = providers.authorization()
    desk.db.add(
        EmailOAuth(
            digest=auth.digest,
            tenant_id=desk.tenant_id,
            person_id=desk.viewer.person_id,
            session_id=desk.viewer.session_id,
            provider=cfg.provider,
            generation=row.generation,
            verifier_box=providers.seal(
                cfg,
                auth.verifier,
                tenant_id=desk.tenant_id,
                person_id=desk.viewer.person_id,
                kind="pkce",
            ),
            created_at=desk.now,
            expires_at=desk.now + timedelta(minutes=10),
        )
    )
    await desk.db.flush()
    return providers.authorize_url(cfg, redirect, auth)


@dataclass(frozen=True)
class Challenge:
    mailbox_id: UUID
    generation: int
    verifier: str = field(repr=False)


async def consume_connect(desk: LeadDesk, cfg: providers.App, state: str) -> Challenge:
    """Commit this operation BEFORE token exchange; even a provider error consumes state."""
    await allowed(desk)
    if not 43 <= len(state) <= 128 or not state.isascii():
        raise providers.ProviderError("invalid_state")
    await lock(desk)
    row = await desk.db.scalar(
        select(EmailOAuth)
        .where(
            EmailOAuth.digest == digest(state),
            EmailOAuth.tenant_id == desk.tenant_id,
            EmailOAuth.person_id == desk.viewer.person_id,
            EmailOAuth.session_id == desk.viewer.session_id,
            EmailOAuth.provider == cfg.provider,
        )
        .with_for_update()
    )
    if row is None or row.consumed_at is not None or row.expires_at <= desk.now:
        raise providers.ProviderError("invalid_state")
    box = row.verifier_box
    row.consumed_at, row.verifier_box = desk.now, ""
    mb = await desk.db.scalar(
        select(EmailMailbox)
        .where(
            EmailMailbox.tenant_id == desk.tenant_id,
            EmailMailbox.person_id == desk.viewer.person_id,
            EmailMailbox.provider == cfg.provider,
        )
        .with_for_update()
    )
    if mb is None or mb.generation != row.generation:
        raise providers.ProviderError("invalid_state")
    return Challenge(
        mb.id,
        row.generation,
        providers.unseal(
            cfg, box, tenant_id=desk.tenant_id, person_id=desk.viewer.person_id, kind="pkce"
        ),
    )


async def finish_connect(
    desk: LeadDesk, cfg: providers.App, challenge: Challenge, tokens: providers.Tokens, sender: str
) -> None:
    await allowed(desk)
    await lock(desk)
    mb = await mailbox(desk, challenge.mailbox_id, connected=False)
    if mb.generation != challenge.generation or not tokens.refresh:
        raise providers.ProviderError("invalid_state")
    mb.address = address(sender)
    mb.access_box = providers.seal(
        cfg, tokens.access, tenant_id=desk.tenant_id, person_id=desk.viewer.person_id, kind="access"
    )
    mb.refresh_box = providers.seal(
        cfg,
        tokens.refresh,
        tenant_id=desk.tenant_id,
        person_id=desk.viewer.person_id,
        kind="refresh",
    )
    mb.expires_at = desk.now + timedelta(seconds=tokens.expires_in)
    mb.status, mb.updated_at = "connected", desk.now
    await audit(desk, "connected", mb.id, {"provider": cfg.provider, "generation": mb.generation})


async def disconnect(desk: LeadDesk, mailbox_id: UUID) -> None:
    await allowed(desk)
    await lock(desk)
    mb = await mailbox(desk, mailbox_id, connected=False)
    mb.generation += 1
    mb.status, mb.updated_at = "disconnected", desk.now
    mb.access_box = mb.refresh_box = None
    mb.expires_at = None
    # Removal is immediate locally. The UI also links to provider account permissions
    # for revocation of Microsoft's app-wide consent (no per-refresh-token revoke API).
    await audit(desk, "disconnected", mb.id, {"provider": mb.provider, "generation": mb.generation})


def values(lead: Lead) -> dict[str, str]:
    name = (lead.name or "").split(maxsplit=1)
    return {
        "fullName": lead.name or "",
        "firstName": name[0] if name else "",
        "lastName": name[1] if len(name) > 1 else "",
        "email": lead.email or "",
        "phone": lead.phone or "",
        "source": lead.source_label or lead.source,
        "status": STAGE_LABELS.get(lead.stage, lead.stage),
        "campaign": str((lead.payload or {}).get("campaign_name", "")),
        "project": str((lead.payload or {}).get("project", "")),
        "createdAt": lead.created_at.date().isoformat(),
    }


def transition(desk: LeadDesk, row: EmailMessage, status: str, reason: str | None = None) -> None:
    row.status, row.error_code, row.updated_at = status, reason, desk.now
    if status != "dispatching":
        row.lease_id = None
    desk.db.add(
        EmailTransition(
            id=uuid4(),
            tenant_id=desk.tenant_id,
            message_id=row.id,
            status=status,
            reason=reason,
            at=desk.now,
        )
    )


async def guard_email(desk: LeadDesk, lead: Lead, *, automated: bool) -> OutreachGuard:
    # Reuse the existing guard, adding authenticated email replies through this new-file seam.
    _, config = await desk.settings()
    rules = outreach.parse_rules(config)
    facts = await outreach.facts(
        desk.db, desk.tenant_id, lead, "email", desk.now, rules=rules, config=config
    )
    inbound = await desk.db.scalar(
        select(func.max(EmailMessage.created_at)).where(
            EmailMessage.tenant_id == desk.tenant_id,
            EmailMessage.lead_id == lead.id,
            EmailMessage.direction == "inbound",
        )
    )
    if inbound is not None:
        facts = replace(
            facts,
            last_inbound={
                **facts.last_inbound,
                "email": max(inbound, facts.last_inbound.get("email", inbound)),
            },
        )
    result = outreach.guard(
        facts,
        channel="email",
        sender="automation" if automated else "person",
        rules=rules,
        window=outreach.window_for(rules, config),
        now=desk.now,
    )
    if result.verdict == "block" or (automated and result.verdict == "warn"):
        reason = next(
            (r.words for r in result.reasons if r.level == result.verdict), "Outreach limit"
        )
        raise DeskError(409, "Held by the outreach limits: " + reason + ".")
    return result


async def consent_proof(desk: LeadDesk, lead: Lead) -> UUID:
    event = await desk.db.scalar(
        select(LeadEvent)
        .where(
            LeadEvent.tenant_id == desk.tenant_id,
            LeadEvent.lead_id == lead.id,
            LeadEvent.kind == "edited",
            LeadEvent.data["email_opt_in"].as_string().in_(("true", "false")),
        )
        .order_by(LeadEvent.created_at.desc(), LeadEvent.id.desc())
        .limit(1)
    )
    if (
        (lead.payload or {}).get("email_opt_in") is not True
        or event is None
        or event.data.get("email_opt_in") is not True
        or not event.data.get("evidence")
        or event.actor_person_id is None
    ):
        raise DeskError(
            409, "Record this lead's email consent and its source before automated sending."
        )
    return event.id


async def eligible(desk: LeadDesk, lead: Lead, *, automated: bool) -> None:
    if not lead.email:
        raise DeskError(422, "Add the lead's email address first.")
    if lead.merged_into_id or lead.binned_at or lead.archived_at or lead.pipeline == "history":
        raise DeskError(409, "Email is for active leads.")
    recipient = address(lead.email)
    suppressed = await desk.db.get(
        EmailSubscription, (desk.tenant_id, digest(recipient.casefold()))
    )
    if suppressed is not None and suppressed.suppressed_at is not None:
        raise DeskError(409, "This email address has unsubscribed.")
    if "email" in await outreach.opt_outs(desk.db, desk.tenant_id, lead.id):
        raise DeskError(409, "This lead asked not to receive email.")
    if automated:
        from ac_platform.lead_desk.ai_replies import gate

        if await gate.standing(desk.db, lead) is not None:
            raise DeskError(409, "This lead asked for no more messages.")
        await consent_proof(desk, lead)
    await guard_email(desk, lead, automated=automated)


async def queue(desk: LeadDesk, lead_id: UUID, command: Send) -> EmailMessage:
    await allowed(desk)
    generation = await recovery.generation(desk.db)
    await lock(desk)
    lead = await desk._lead(lead_id, lock=True)
    old = await desk.db.scalar(
        select(EmailMessage).where(
            EmailMessage.tenant_id == desk.tenant_id, EmailMessage.command_id == command.command_id
        )
    )
    if old is not None:
        if (
            old.lead_id != lead_id
            or old.actor_id != desk.viewer.person_id
            or old.request_hash != fingerprint(command)
        ):
            raise DeskError(409, "This send reference has already been used for another email.")
        return old
    mb = await mailbox(desk, command.mailbox_id)
    if providers.app(cast(providers.Provider, mb.provider)) is None:
        raise providers.ProviderError("unavailable")
    await eligible(desk, lead, automated=False)
    safe = render(command.subject, command.body, values(lead))
    out = Outgoing(uuid4(), mb.address or "", lead.email or "", safe)
    row = EmailMessage(
        id=out.id,
        tenant_id=desk.tenant_id,
        lead_id=lead.id,
        actor_id=desk.viewer.person_id,
        command_id=command.command_id,
        request_hash=fingerprint(command),
        recovery_generation=generation,
        mailbox_id=mb.id,
        mailbox_generation=mb.generation,
        direction="outbound",
        status="queued",
        sender=out.sender,
        recipient=address(out.to),
        subject=safe.subject,
        body=safe.html,
        text_body=safe.text,
        internet_id=out.internet_message_id,
        created_at=desk.now,
        updated_at=desk.now,
    )
    desk.db.add(row)
    await desk.db.flush()
    transition(desk, row, "queued")
    await audit(desk, "queued", row.id, {"lead_id": str(lead.id), "mailbox_id": str(mb.id)})
    return row


async def save_template(
    desk: LeadDesk, template_id: UUID, command: TemplateCommand
) -> EmailTemplate:
    await allowed(desk, manager=True)
    await lock(desk)
    old = await desk.db.scalar(
        select(EmailTemplate).where(
            EmailTemplate.tenant_id == desk.tenant_id,
            EmailTemplate.command_id == command.command_id,
        )
    )
    if old is not None:
        if old.id != template_id or (
            old.name,
            old.subject,
            old.body,
            old.archived,
            old.version,
        ) != (
            command.name.strip(),
            command.subject,
            command.body,
            command.archived,
            command.expected_version + 1,
        ):
            raise DeskError(409, "This template reference has already been used.")
        return old
    current = (
        await desk.db.scalar(
            select(func.max(EmailTemplate.version)).where(
                EmailTemplate.tenant_id == desk.tenant_id, EmailTemplate.id == template_id
            )
        )
        or 0
    )
    if current != command.expected_version:
        raise DeskError(409, "This template changed. Reload before saving.")
    render(command.subject, command.body, {key: key for key in VARIABLES})
    row = EmailTemplate(
        tenant_id=desk.tenant_id,
        id=template_id,
        version=current + 1,
        command_id=command.command_id,
        name=command.name.strip(),
        subject=command.subject,
        body=command.body,
        archived=command.archived,
        actor_id=desk.viewer.person_id,
        created_at=desk.now,
    )
    if not row.name:
        raise DeskError(422, "Name this template.")
    desk.db.add(row)
    await audit(
        desk, "template_version", template_id, {"version": row.version, "archived": row.archived}
    )
    return row


async def subscription(desk: LeadDesk, recipient: str) -> EmailSubscription:
    await lock(desk)
    key = digest(address(recipient).casefold())
    row = await desk.db.get(EmailSubscription, (desk.tenant_id, key))
    if row is None:
        row = EmailSubscription(
            tenant_id=desk.tenant_id, recipient_hash=key, token=secrets.token_urlsafe(32)
        )
        desk.db.add(row)
        await desk.db.flush()
    return row


async def create_campaign(desk: LeadDesk, command: CampaignCommand) -> EmailCampaign:
    await allowed(desk, manager=True)
    generation = await recovery.generation(desk.db)
    await lock(desk)
    old = await desk.db.scalar(
        select(EmailCampaign).where(
            EmailCampaign.tenant_id == desk.tenant_id,
            EmailCampaign.command_id == command.command_id,
        )
    )
    if old is not None:
        if old.request_hash != fingerprint(command) or old.actor_id != desk.viewer.person_id:
            raise DeskError(409, "This campaign reference has already been used.")
        return old
    cfg = providers.bulk_app()
    if cfg is None:
        raise providers.ProviderError("unavailable")
    reply_mailbox = await desk.db.scalar(
        select(EmailMailbox)
        .where(
            EmailMailbox.tenant_id == desk.tenant_id,
            EmailMailbox.person_id == desk.viewer.person_id,
            EmailMailbox.address == address(command.reply_to),
            EmailMailbox.status == "connected",
        )
        .order_by(EmailMailbox.id)
        .limit(1)
        .with_for_update()
    )
    if reply_mailbox is None:
        raise DeskError(409, "Choose one of your connected mailboxes for replies.")
    template = await desk.db.get(
        EmailTemplate, (desk.tenant_id, command.template_id, command.template_version)
    )
    latest_version = await desk.db.scalar(
        select(func.max(EmailTemplate.version)).where(
            EmailTemplate.tenant_id == desk.tenant_id, EmailTemplate.id == command.template_id
        )
    )
    if template is None or template.archived or latest_version != command.template_version:
        raise DeskError(
            409, "This template changed or was archived. Reload before creating the campaign."
        )
    if command.kind == "bulk" and not command.lead_ids:
        raise DeskError(422, "Choose at least one lead.")
    if command.kind == "welcome":
        if command.lead_ids:
            raise DeskError(422, "A welcome rule applies to future leads only.")
        existing = await desk.db.scalar(
            select(EmailCampaign.id).where(
                EmailCampaign.tenant_id == desk.tenant_id,
                EmailCampaign.kind == "welcome",
                EmailCampaign.status.in_(("running", "paused")),
            )
        )
        if existing is not None:
            raise DeskError(409, "End the current welcome rule before creating another.")
    leads = list(
        await desk.db.scalars(
            select(Lead)
            .where(desk._visible(), Lead.id.in_(command.lead_ids))
            .order_by(Lead.id)
            .with_for_update()
        )
    )
    if len(leads) != len(set(command.lead_ids)):
        raise DeskError(404, "Some selected leads aren't on your desk.")
    # Validate the whole frozen audience before inserting or sending anything.
    recipients: set[str] = set()
    for lead in leads:
        await eligible(desk, lead, automated=True)
        recipient = address(lead.email or "").casefold()
        if recipient in recipients:
            raise DeskError(422, "Two selected leads share an email address. Choose one.")
        recipients.add(recipient)
    row = EmailCampaign(
        id=uuid4(),
        tenant_id=desk.tenant_id,
        actor_id=desk.viewer.person_id,
        command_id=command.command_id,
        request_hash=fingerprint(command),
        recovery_generation=generation,
        name=command.name.strip(),
        status="running",
        kind=command.kind,
        template_id=template.id,
        template_version=template.version,
        reply_to=address(command.reply_to),
        created_at=desk.now,
    )
    desk.db.add(row)
    await desk.db.flush()
    for lead in leads:
        safe = render(template.subject, template.body, values(lead))
        out = Outgoing(uuid4(), cfg.sender, lead.email or "", safe)
        await subscription(desk, out.to)
        msg = EmailMessage(
            id=out.id,
            tenant_id=desk.tenant_id,
            lead_id=lead.id,
            actor_id=desk.viewer.person_id,
            command_id=uuid4(),
            request_hash=row.request_hash,
            recovery_generation=generation,
            campaign_id=row.id,
            consent_event_id=await consent_proof(desk, lead),
            mailbox_id=reply_mailbox.id,
            mailbox_generation=reply_mailbox.generation,
            direction="outbound",
            status="queued",
            sender=out.sender,
            recipient=address(out.to),
            subject=safe.subject,
            body=safe.html,
            text_body=safe.text,
            internet_id=out.internet_message_id,
            created_at=desk.now,
            updated_at=desk.now,
        )
        desk.db.add(msg)
        await desk.db.flush()
        transition(desk, msg, "queued")
    await audit(
        desk,
        "campaign_created",
        row.id,
        {"selected": len(leads), "template_id": str(template.id), "version": template.version},
    )
    return row
