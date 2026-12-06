"""Mailbox credentials, single-use OAuth challenges and durable email records (#718).

Content lives in mutable, erasable domain rows, never in the immutable audit log.
All foreign references include the tenant; mailbox replacement increments a generation
so a callback/worker cannot resurrect a disconnected credential.
"""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column

from ac_platform.db.base import Base


class EmailOAuth(Base):
    __tablename__ = "lead_email_oauth"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "person_id"], ["memberships.tenant_id", "memberships.person_id"]
        ),
        CheckConstraint("provider IN ('microsoft', 'google')", name="provider"),
        CheckConstraint("expires_at > created_at", name="expiry"),
        Index("ix_lead_email_oauth_expiry", "expires_at"),
    )
    digest: Mapped[str] = mapped_column(String(64), primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    person_id: Mapped[UUID] = mapped_column(Uuid)
    session_id: Mapped[UUID] = mapped_column(Uuid)
    provider: Mapped[str] = mapped_column(String(16))
    verifier_box: Mapped[str] = mapped_column(Text)
    generation: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class EmailMailbox(Base):
    __tablename__ = "lead_email_mailboxes"
    __table_args__ = (
        UniqueConstraint("tenant_id", "id", name="uq_email_mailbox_tenant_id"),
        UniqueConstraint(
            "tenant_id", "person_id", "provider", name="uq_email_mailbox_person_provider"
        ),
        ForeignKeyConstraint(
            ["tenant_id", "person_id"], ["memberships.tenant_id", "memberships.person_id"]
        ),
        CheckConstraint("provider IN ('microsoft', 'google')", name="provider"),
        CheckConstraint("status IN ('disconnected', 'connected', 'reconnect')", name="status"),
        CheckConstraint("generation >= 1", name="generation"),
    )
    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    person_id: Mapped[UUID] = mapped_column(Uuid)
    provider: Mapped[str] = mapped_column(String(16))
    status: Mapped[str] = mapped_column(String(16))
    generation: Mapped[int] = mapped_column(Integer)
    address: Mapped[str | None] = mapped_column(String(254))
    access_box: Mapped[str | None] = mapped_column(Text)
    refresh_box: Mapped[str | None] = mapped_column(Text)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    sync_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    sync_cursor: Mapped[str | None] = mapped_column(Text)
    sync_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class EmailTemplate(Base):
    """Versions are inserted, never edited. Restore means inserting a new version."""

    __tablename__ = "lead_email_templates"
    __table_args__ = (
        ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        UniqueConstraint("tenant_id", "command_id"),
        CheckConstraint("version >= 1", name="version"),
    )
    tenant_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    version: Mapped[int] = mapped_column(Integer, primary_key=True)
    command_id: Mapped[UUID] = mapped_column(Uuid)
    name: Mapped[str] = mapped_column(String(120))
    subject: Mapped[str] = mapped_column(String(256))
    body: Mapped[str] = mapped_column(Text)
    archived: Mapped[bool] = mapped_column(Boolean)
    actor_id: Mapped[UUID] = mapped_column(Uuid)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class EmailCampaign(Base):
    __tablename__ = "lead_email_campaigns"
    __table_args__ = (
        UniqueConstraint("tenant_id", "id", name="uq_email_campaign_tenant_id"),
        ForeignKeyConstraint(
            ["tenant_id", "actor_id"], ["memberships.tenant_id", "memberships.person_id"]
        ),
        UniqueConstraint("tenant_id", "command_id", name="uq_email_campaign_command"),
        CheckConstraint("status IN ('running', 'paused', 'cancelled', 'complete')", name="status"),
        CheckConstraint("kind IN ('bulk', 'welcome')", name="kind"),
    )
    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    actor_id: Mapped[UUID] = mapped_column(Uuid)
    command_id: Mapped[UUID] = mapped_column(Uuid)
    request_hash: Mapped[str] = mapped_column(String(64))
    recovery_generation: Mapped[int | None] = mapped_column(Integer)
    name: Mapped[str] = mapped_column(String(120))
    status: Mapped[str] = mapped_column(String(16))
    kind: Mapped[str] = mapped_column(String(12))
    template_id: Mapped[UUID] = mapped_column(Uuid)
    template_version: Mapped[int] = mapped_column(Integer)
    reply_to: Mapped[str] = mapped_column(String(254))
    scanned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class EmailSubscription(Base):
    """Stable unsubscribe capability, independent of lead IDs and consent history."""

    __tablename__ = "lead_email_subscriptions"
    __table_args__ = (
        ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        UniqueConstraint("token"),
    )
    tenant_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    recipient_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    token: Mapped[str] = mapped_column(String(64))
    suppressed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class EmailMessage(Base):
    __tablename__ = "lead_email_messages"
    __table_args__ = (
        UniqueConstraint("tenant_id", "id", name="uq_email_message_tenant_id"),
        UniqueConstraint("tenant_id", "command_id", name="uq_email_message_command"),
        UniqueConstraint(
            "tenant_id", "mailbox_id", "provider_id", "direction", name="uq_email_message_provider"
        ),
        ForeignKeyConstraint(
            ["tenant_id", "lead_id"],
            ["lead_desk_leads.tenant_id", "lead_desk_leads.id"],
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "mailbox_id"],
            ["lead_email_mailboxes.tenant_id", "lead_email_mailboxes.id"],
        ),
        ForeignKeyConstraint(
            ["tenant_id", "campaign_id"],
            ["lead_email_campaigns.tenant_id", "lead_email_campaigns.id"],
        ),
        CheckConstraint("direction IN ('outbound', 'inbound')", name="direction"),
        CheckConstraint(
            "status IN ('queued', 'dispatching', 'accepted', 'uncertain', 'failed', "
            "'cancelled', 'received', 'delivered', 'bounced', 'replied', 'held')",
            name="status",
        ),
        CheckConstraint("(status = 'dispatching') = (lease_id IS NOT NULL)", name="lease"),
        Index("ix_lead_email_queue", "status", "created_at"),
        Index("ix_lead_email_history", "tenant_id", "lead_id", "created_at"),
    )
    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    lead_id: Mapped[UUID] = mapped_column(Uuid)
    actor_id: Mapped[UUID] = mapped_column(Uuid)
    command_id: Mapped[UUID] = mapped_column(Uuid)
    request_hash: Mapped[str] = mapped_column(String(64))
    recovery_generation: Mapped[int | None] = mapped_column(Integer)
    mailbox_id: Mapped[UUID | None] = mapped_column(Uuid)
    mailbox_generation: Mapped[int | None] = mapped_column(Integer)
    campaign_id: Mapped[UUID | None] = mapped_column(Uuid)
    direction: Mapped[str] = mapped_column(String(12))
    status: Mapped[str] = mapped_column(String(16))
    sender: Mapped[str] = mapped_column(String(254))
    recipient: Mapped[str] = mapped_column(String(254))
    subject: Mapped[str] = mapped_column(String(256))
    body: Mapped[str] = mapped_column(Text)
    text_body: Mapped[str] = mapped_column(Text)
    internet_id: Mapped[str] = mapped_column(String(250))
    provider_id: Mapped[str | None] = mapped_column(String(512))
    consent_event_id: Mapped[UUID | None] = mapped_column(Uuid)
    touch_id: Mapped[UUID | None] = mapped_column(Uuid)
    lease_id: Mapped[UUID | None] = mapped_column(Uuid)
    attempted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    error_code: Mapped[str | None] = mapped_column(String(32))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class EmailTransition(Base):
    __tablename__ = "lead_email_transitions"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "message_id"],
            ["lead_email_messages.tenant_id", "lead_email_messages.id"],
            ondelete="CASCADE",
        ),
        Index("ix_lead_email_transitions_message", "tenant_id", "message_id", "at"),
    )
    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    message_id: Mapped[UUID] = mapped_column(Uuid)
    status: Mapped[str] = mapped_column(String(16))
    reason: Mapped[str | None] = mapped_column(String(32))
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class EmailWebhook(Base):
    """Dedupe receipt only; never persist the provider payload or signature."""

    __tablename__ = "lead_email_webhooks"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "message_id"],
            ["lead_email_messages.tenant_id", "lead_email_messages.id"],
            ondelete="CASCADE",
        ),
    )
    digest: Mapped[str] = mapped_column(String(64), primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    message_id: Mapped[UUID] = mapped_column(Uuid)
    kind: Mapped[str] = mapped_column(String(32))
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
