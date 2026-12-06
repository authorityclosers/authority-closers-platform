"""Durable lead email credentials, outbox, template versions and audiences (#718).

New tables only. DDL snapshot avoids importing mutable application models.
Populated history requires forward recovery, never destructive downgrade.
"""

import sqlalchemy as sa
from alembic import op

revision = "20261204_0172"
down_revision = "20261203_0171"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        "lead_email_subscriptions",
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("recipient_hash", sa.String(length=64), nullable=False),
        sa.Column("token", sa.String(length=64), nullable=False),
        sa.Column("suppressed_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_lead_email_subscriptions_tenant_id_tenants"),
        ),
        sa.PrimaryKeyConstraint(
            "tenant_id", "recipient_hash", name=op.f("pk_lead_email_subscriptions")
        ),
        sa.UniqueConstraint("token", name=op.f("uq_lead_email_subscriptions_token")),
    )
    op.create_table(
        "lead_email_templates",
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("command_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("subject", sa.String(length=256), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("archived", sa.Boolean(), nullable=False),
        sa.Column("actor_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("version >= 1", name=op.f("ck_lead_email_templates_version")),
        sa.ForeignKeyConstraint(
            ["tenant_id"], ["tenants.id"], name=op.f("fk_lead_email_templates_tenant_id_tenants")
        ),
        sa.PrimaryKeyConstraint("tenant_id", "id", "version", name=op.f("pk_lead_email_templates")),
        sa.UniqueConstraint(
            "tenant_id", "command_id", name=op.f("uq_lead_email_templates_tenant_id")
        ),
    )
    op.create_table(
        "lead_email_campaigns",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("actor_id", sa.Uuid(), nullable=False),
        sa.Column("command_id", sa.Uuid(), nullable=False),
        sa.Column("request_hash", sa.String(length=64), nullable=False),
        sa.Column("recovery_generation", sa.Integer(), nullable=True),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("kind", sa.String(length=12), nullable=False),
        sa.Column("template_id", sa.Uuid(), nullable=False),
        sa.Column("template_version", sa.Integer(), nullable=False),
        sa.Column("reply_to", sa.String(length=254), nullable=False),
        sa.Column("scanned_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "kind IN ('bulk', 'welcome')", name=op.f("ck_lead_email_campaigns_kind")
        ),
        sa.CheckConstraint(
            "status IN ('running', 'paused', 'cancelled', 'complete')",
            name=op.f("ck_lead_email_campaigns_status"),
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "actor_id"],
            ["memberships.tenant_id", "memberships.person_id"],
            name=op.f("fk_lead_email_campaigns_tenant_id_memberships"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_lead_email_campaigns")),
        sa.UniqueConstraint("tenant_id", "command_id", name="uq_email_campaign_command"),
        sa.UniqueConstraint("tenant_id", "id", name="uq_email_campaign_tenant_id"),
    )
    op.create_table(
        "lead_email_mailboxes",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("person_id", sa.Uuid(), nullable=False),
        sa.Column("provider", sa.String(length=16), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("generation", sa.Integer(), nullable=False),
        sa.Column("address", sa.String(length=254), nullable=True),
        sa.Column("access_box", sa.Text(), nullable=True),
        sa.Column("refresh_box", sa.Text(), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("sync_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("sync_cursor", sa.Text(), nullable=True),
        sa.Column("sync_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "provider IN ('microsoft', 'google')", name=op.f("ck_lead_email_mailboxes_provider")
        ),
        sa.CheckConstraint(
            "status IN ('disconnected', 'connected', 'reconnect')",
            name=op.f("ck_lead_email_mailboxes_status"),
        ),
        sa.CheckConstraint("generation >= 1", name=op.f("ck_lead_email_mailboxes_generation")),
        sa.ForeignKeyConstraint(
            ["tenant_id", "person_id"],
            ["memberships.tenant_id", "memberships.person_id"],
            name=op.f("fk_lead_email_mailboxes_tenant_id_memberships"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_lead_email_mailboxes")),
        sa.UniqueConstraint("tenant_id", "id", name="uq_email_mailbox_tenant_id"),
        sa.UniqueConstraint(
            "tenant_id", "person_id", "provider", name="uq_email_mailbox_person_provider"
        ),
    )
    op.create_table(
        "lead_email_oauth",
        sa.Column("digest", sa.String(length=64), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("person_id", sa.Uuid(), nullable=False),
        sa.Column("session_id", sa.Uuid(), nullable=False),
        sa.Column("provider", sa.String(length=16), nullable=False),
        sa.Column("verifier_box", sa.Text(), nullable=False),
        sa.Column("generation", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "provider IN ('microsoft', 'google')", name=op.f("ck_lead_email_oauth_provider")
        ),
        sa.CheckConstraint("expires_at > created_at", name=op.f("ck_lead_email_oauth_expiry")),
        sa.ForeignKeyConstraint(
            ["tenant_id", "person_id"],
            ["memberships.tenant_id", "memberships.person_id"],
            name=op.f("fk_lead_email_oauth_tenant_id_memberships"),
        ),
        sa.PrimaryKeyConstraint("digest", name=op.f("pk_lead_email_oauth")),
    )
    op.create_index("ix_lead_email_oauth_expiry", "lead_email_oauth", ["expires_at"], unique=False)
    op.create_table(
        "lead_email_messages",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("lead_id", sa.Uuid(), nullable=False),
        sa.Column("actor_id", sa.Uuid(), nullable=False),
        sa.Column("command_id", sa.Uuid(), nullable=False),
        sa.Column("request_hash", sa.String(length=64), nullable=False),
        sa.Column("recovery_generation", sa.Integer(), nullable=True),
        sa.Column("mailbox_id", sa.Uuid(), nullable=True),
        sa.Column("mailbox_generation", sa.Integer(), nullable=True),
        sa.Column("campaign_id", sa.Uuid(), nullable=True),
        sa.Column("direction", sa.String(length=12), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("sender", sa.String(length=254), nullable=False),
        sa.Column("recipient", sa.String(length=254), nullable=False),
        sa.Column("subject", sa.String(length=256), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("text_body", sa.Text(), nullable=False),
        sa.Column("internet_id", sa.String(length=250), nullable=False),
        sa.Column("provider_id", sa.String(length=512), nullable=True),
        sa.Column("consent_event_id", sa.Uuid(), nullable=True),
        sa.Column("touch_id", sa.Uuid(), nullable=True),
        sa.Column("lease_id", sa.Uuid(), nullable=True),
        sa.Column("attempted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("error_code", sa.String(length=32), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "(status = 'dispatching') = (lease_id IS NOT NULL)",
            name=op.f("ck_lead_email_messages_lease"),
        ),
        sa.CheckConstraint(
            "direction IN ('outbound', 'inbound')", name=op.f("ck_lead_email_messages_direction")
        ),
        sa.CheckConstraint(
            "status IN ('queued', 'dispatching', 'accepted', 'uncertain', 'failed', "
            "'cancelled', 'received', 'delivered', 'bounced', 'replied', 'held')",
            name=op.f("ck_lead_email_messages_status"),
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "campaign_id"],
            ["lead_email_campaigns.tenant_id", "lead_email_campaigns.id"],
            name=op.f("fk_lead_email_messages_tenant_id_lead_email_campaigns"),
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "lead_id"],
            ["lead_desk_leads.tenant_id", "lead_desk_leads.id"],
            name=op.f("fk_lead_email_messages_tenant_id_lead_desk_leads"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "mailbox_id"],
            ["lead_email_mailboxes.tenant_id", "lead_email_mailboxes.id"],
            name=op.f("fk_lead_email_messages_tenant_id_lead_email_mailboxes"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_lead_email_messages")),
        sa.UniqueConstraint("tenant_id", "command_id", name="uq_email_message_command"),
        sa.UniqueConstraint("tenant_id", "id", name="uq_email_message_tenant_id"),
        sa.UniqueConstraint(
            "tenant_id", "mailbox_id", "provider_id", "direction", name="uq_email_message_provider"
        ),
    )
    op.create_index(
        "ix_lead_email_history",
        "lead_email_messages",
        ["tenant_id", "lead_id", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_lead_email_queue", "lead_email_messages", ["status", "created_at"], unique=False
    )
    op.create_table(
        "lead_email_transitions",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("message_id", sa.Uuid(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("reason", sa.String(length=32), nullable=True),
        sa.Column("at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id", "message_id"],
            ["lead_email_messages.tenant_id", "lead_email_messages.id"],
            name=op.f("fk_lead_email_transitions_tenant_id_lead_email_messages"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_lead_email_transitions")),
    )
    op.create_index(
        "ix_lead_email_transitions_message",
        "lead_email_transitions",
        ["tenant_id", "message_id", "at"],
        unique=False,
    )
    op.create_table(
        "lead_email_webhooks",
        sa.Column("digest", sa.String(length=64), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("message_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(length=32), nullable=False),
        sa.Column("at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id", "message_id"],
            ["lead_email_messages.tenant_id", "lead_email_messages.id"],
            name=op.f("fk_lead_email_webhooks_tenant_id_lead_email_messages"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("digest", name=op.f("pk_lead_email_webhooks")),
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute("LOCK TABLE lead_email_subscriptions IN ACCESS EXCLUSIVE MODE")
    op.execute("LOCK TABLE lead_email_templates IN ACCESS EXCLUSIVE MODE")
    op.execute("LOCK TABLE lead_email_campaigns IN ACCESS EXCLUSIVE MODE")
    op.execute("LOCK TABLE lead_email_mailboxes IN ACCESS EXCLUSIVE MODE")
    op.execute("LOCK TABLE lead_email_oauth IN ACCESS EXCLUSIVE MODE")
    op.execute("LOCK TABLE lead_email_messages IN ACCESS EXCLUSIVE MODE")
    op.execute("LOCK TABLE lead_email_transitions IN ACCESS EXCLUSIVE MODE")
    op.execute("LOCK TABLE lead_email_webhooks IN ACCESS EXCLUSIVE MODE")
    if op.get_bind().scalar(sa.text("SELECT EXISTS(SELECT 1 FROM lead_email_subscriptions)")):
        raise RuntimeError("Email history requires forward recovery.")
    if op.get_bind().scalar(sa.text("SELECT EXISTS(SELECT 1 FROM lead_email_templates)")):
        raise RuntimeError("Email history requires forward recovery.")
    if op.get_bind().scalar(sa.text("SELECT EXISTS(SELECT 1 FROM lead_email_campaigns)")):
        raise RuntimeError("Email history requires forward recovery.")
    if op.get_bind().scalar(sa.text("SELECT EXISTS(SELECT 1 FROM lead_email_mailboxes)")):
        raise RuntimeError("Email history requires forward recovery.")
    if op.get_bind().scalar(sa.text("SELECT EXISTS(SELECT 1 FROM lead_email_oauth)")):
        raise RuntimeError("Email history requires forward recovery.")
    if op.get_bind().scalar(sa.text("SELECT EXISTS(SELECT 1 FROM lead_email_messages)")):
        raise RuntimeError("Email history requires forward recovery.")
    if op.get_bind().scalar(sa.text("SELECT EXISTS(SELECT 1 FROM lead_email_transitions)")):
        raise RuntimeError("Email history requires forward recovery.")
    if op.get_bind().scalar(sa.text("SELECT EXISTS(SELECT 1 FROM lead_email_webhooks)")):
        raise RuntimeError("Email history requires forward recovery.")
    op.drop_table("lead_email_webhooks")
    op.drop_table("lead_email_transitions")
    op.drop_table("lead_email_messages")
    op.drop_table("lead_email_oauth")
    op.drop_table("lead_email_mailboxes")
    op.drop_table("lead_email_campaigns")
    op.drop_table("lead_email_templates")
    op.drop_table("lead_email_subscriptions")
