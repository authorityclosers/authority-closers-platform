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
    op.execute("""
CREATE TABLE lead_email_subscriptions (
    tenant_id UUID NOT NULL,
    recipient_hash VARCHAR(64) NOT NULL,
    token VARCHAR(64) NOT NULL,
    suppressed_at TIMESTAMP WITH TIME ZONE,
    CONSTRAINT pk_lead_email_subscriptions PRIMARY KEY (tenant_id, recipient_hash),
    CONSTRAINT fk_lead_email_subscriptions_tenant_id_tenants FOREIGN KEY(tenant_id)
REFERENCES tenants (id),
    CONSTRAINT uq_lead_email_subscriptions_token UNIQUE (token)
)
""")
    op.execute("""
CREATE TABLE lead_email_templates (
    tenant_id UUID NOT NULL,
    id UUID NOT NULL,
    version INTEGER NOT NULL,
    command_id UUID NOT NULL,
    name VARCHAR(120) NOT NULL,
    subject VARCHAR(256) NOT NULL,
    body TEXT NOT NULL,
    archived BOOLEAN NOT NULL,
    actor_id UUID NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL,
    CONSTRAINT pk_lead_email_templates PRIMARY KEY (tenant_id, id, version),
    CONSTRAINT fk_lead_email_templates_tenant_id_tenants FOREIGN KEY(tenant_id)
REFERENCES tenants (id),
    CONSTRAINT uq_lead_email_templates_tenant_id UNIQUE (tenant_id, command_id),
    CONSTRAINT ck_lead_email_templates_version CHECK (version >= 1)
)
""")
    op.execute("""
CREATE TABLE lead_email_campaigns (
    id UUID NOT NULL,
    tenant_id UUID NOT NULL,
    actor_id UUID NOT NULL,
    command_id UUID NOT NULL,
    request_hash VARCHAR(64) NOT NULL,
    name VARCHAR(120) NOT NULL,
    status VARCHAR(16) NOT NULL,
    kind VARCHAR(12) NOT NULL,
    template_id UUID NOT NULL,
    template_version INTEGER NOT NULL,
    reply_to VARCHAR(254) NOT NULL,
    scanned_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL,
    CONSTRAINT pk_lead_email_campaigns PRIMARY KEY (id),
    CONSTRAINT uq_email_campaign_tenant_id UNIQUE (tenant_id, id),
    CONSTRAINT fk_lead_email_campaigns_tenant_id_memberships FOREIGN KEY(tenant_id,
actor_id) REFERENCES memberships (tenant_id, person_id),
    CONSTRAINT uq_email_campaign_command UNIQUE (tenant_id, command_id),
    CONSTRAINT ck_lead_email_campaigns_status CHECK (status IN ('running', 'paused',
'cancelled', 'complete')),
    CONSTRAINT ck_lead_email_campaigns_kind CHECK (kind IN ('bulk', 'welcome'))
)
""")
    op.execute("""
CREATE TABLE lead_email_mailboxes (
    id UUID NOT NULL,
    tenant_id UUID NOT NULL,
    person_id UUID NOT NULL,
    provider VARCHAR(16) NOT NULL,
    status VARCHAR(16) NOT NULL,
    generation INTEGER NOT NULL,
    address VARCHAR(254),
    access_box TEXT,
    refresh_box TEXT,
    expires_at TIMESTAMP WITH TIME ZONE,
    sync_at TIMESTAMP WITH TIME ZONE,
    sync_cursor TEXT,
    sync_until TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL,
    CONSTRAINT pk_lead_email_mailboxes PRIMARY KEY (id),
    CONSTRAINT uq_email_mailbox_tenant_id UNIQUE (tenant_id, id),
    CONSTRAINT uq_email_mailbox_person_provider UNIQUE (tenant_id, person_id, provider),

    CONSTRAINT fk_lead_email_mailboxes_tenant_id_memberships FOREIGN KEY(tenant_id,
person_id) REFERENCES memberships (tenant_id, person_id),
    CONSTRAINT ck_lead_email_mailboxes_provider CHECK (provider IN ('microsoft',
'google')),
    CONSTRAINT ck_lead_email_mailboxes_status CHECK (status IN ('disconnected',
'connected', 'reconnect')),
    CONSTRAINT ck_lead_email_mailboxes_generation CHECK (generation >= 1)
)
""")
    op.execute("""
CREATE TABLE lead_email_oauth (
    digest VARCHAR(64) NOT NULL,
    tenant_id UUID NOT NULL,
    person_id UUID NOT NULL,
    session_id UUID NOT NULL,
    provider VARCHAR(16) NOT NULL,
    verifier_box TEXT NOT NULL,
    generation INTEGER NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    consumed_at TIMESTAMP WITH TIME ZONE,
    CONSTRAINT pk_lead_email_oauth PRIMARY KEY (digest),
    CONSTRAINT fk_lead_email_oauth_tenant_id_memberships FOREIGN KEY(tenant_id,
person_id) REFERENCES memberships (tenant_id, person_id),
    CONSTRAINT ck_lead_email_oauth_provider CHECK (provider IN ('microsoft', 'google')),

    CONSTRAINT ck_lead_email_oauth_expiry CHECK (expires_at > created_at)
)
""")
    op.execute("""
CREATE INDEX ix_lead_email_oauth_expiry ON lead_email_oauth (expires_at)
""")
    op.execute("""
CREATE TABLE lead_email_messages (
    id UUID NOT NULL,
    tenant_id UUID NOT NULL,
    lead_id UUID NOT NULL,
    actor_id UUID NOT NULL,
    command_id UUID NOT NULL,
    request_hash VARCHAR(64) NOT NULL,
    mailbox_id UUID,
    mailbox_generation INTEGER,
    campaign_id UUID,
    direction VARCHAR(12) NOT NULL,
    status VARCHAR(16) NOT NULL,
    sender VARCHAR(254) NOT NULL,
    recipient VARCHAR(254) NOT NULL,
    subject VARCHAR(256) NOT NULL,
    body TEXT NOT NULL,
    text_body TEXT NOT NULL,
    internet_id VARCHAR(250) NOT NULL,
    provider_id VARCHAR(512),
    consent_event_id UUID,
    touch_id UUID,
    lease_id UUID,
    attempted_at TIMESTAMP WITH TIME ZONE,
    error_code VARCHAR(32),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL,
    CONSTRAINT pk_lead_email_messages PRIMARY KEY (id),
    CONSTRAINT uq_email_message_tenant_id UNIQUE (tenant_id, id),
    CONSTRAINT uq_email_message_command UNIQUE (tenant_id, command_id),
    CONSTRAINT uq_email_message_provider UNIQUE (tenant_id, mailbox_id, provider_id,
direction),
    CONSTRAINT fk_lead_email_messages_tenant_id_lead_desk_leads FOREIGN KEY(tenant_id,
lead_id) REFERENCES lead_desk_leads (tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_lead_email_messages_tenant_id_lead_email_mailboxes FOREIGN
KEY(tenant_id, mailbox_id) REFERENCES lead_email_mailboxes (tenant_id, id),
    CONSTRAINT fk_lead_email_messages_tenant_id_lead_email_campaigns FOREIGN
KEY(tenant_id, campaign_id) REFERENCES lead_email_campaigns (tenant_id, id),
    CONSTRAINT ck_lead_email_messages_direction CHECK (direction IN ('outbound',
'inbound')),
    CONSTRAINT ck_lead_email_messages_status CHECK (status IN ('queued', 'dispatching',
'accepted', 'uncertain', 'failed', 'cancelled', 'received', 'delivered', 'bounced',
'replied')),
    CONSTRAINT ck_lead_email_messages_lease CHECK ((status = 'dispatching') = (lease_id
IS NOT NULL))
)
""")
    op.execute("""
CREATE INDEX ix_lead_email_history ON lead_email_messages (tenant_id, lead_id,
created_at)
""")
    op.execute("""
CREATE INDEX ix_lead_email_queue ON lead_email_messages (status, created_at)
""")
    op.execute("""
CREATE TABLE lead_email_transitions (
    id UUID NOT NULL,
    tenant_id UUID NOT NULL,
    message_id UUID NOT NULL,
    status VARCHAR(16) NOT NULL,
    reason VARCHAR(32),
    at TIMESTAMP WITH TIME ZONE NOT NULL,
    CONSTRAINT pk_lead_email_transitions PRIMARY KEY (id),
    CONSTRAINT fk_lead_email_transitions_tenant_id_lead_email_messages FOREIGN
KEY(tenant_id, message_id) REFERENCES lead_email_messages (tenant_id, id) ON DELETE
CASCADE
)
""")
    op.execute("""
CREATE INDEX ix_lead_email_transitions_message ON lead_email_transitions (tenant_id,
message_id, at)
""")
    op.execute("""
CREATE TABLE lead_email_webhooks (
    digest VARCHAR(64) NOT NULL,
    tenant_id UUID NOT NULL,
    message_id UUID NOT NULL,
    kind VARCHAR(32) NOT NULL,
    at TIMESTAMP WITH TIME ZONE NOT NULL,
    CONSTRAINT pk_lead_email_webhooks PRIMARY KEY (digest),
    CONSTRAINT fk_lead_email_webhooks_tenant_id_lead_email_messages FOREIGN
KEY(tenant_id, message_id) REFERENCES lead_email_messages (tenant_id, id) ON DELETE
CASCADE
)
""")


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
