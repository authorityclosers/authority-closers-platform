"""Dormant reveal schema; no import into held application/registry modules.

The core uses SQLAlchemy Core tables with separate metadata, as the audit and
outbox control schemas do. Draft migration 0175 will own creation. The eventual registry
adapter must copy these tables into its metadata after the shared-file hold.
No revealed values or bearer tokens belong in either table.
"""

from sqlalchemy import (
    CheckConstraint,
    Column,
    DateTime,
    ForeignKeyConstraint,
    Index,
    MetaData,
    String,
    Table,
    UniqueConstraint,
    Uuid,
    text,
)

from ac_platform.db.base import NAMING_CONVENTION
from ac_platform.identity.models import Session as AuthSession
from ac_platform.lead_desk.models import Lead
from ac_platform.tenancy.models import Membership

metadata = MetaData(naming_convention=NAMING_CONVENTION)

reveal_sessions = Table(
    "lead_pii_reveal_sessions",
    metadata,
    Column("id", Uuid, primary_key=True),
    Column("tenant_id", Uuid, nullable=False),
    Column("actor_person_id", Uuid, nullable=False),
    Column("session_id", Uuid, nullable=False),
    Column("lead_id", Uuid, nullable=False),
    Column("field_id", String(16), nullable=False),
    Column("reason_code", String(32), nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("expires_at", DateTime(timezone=True), nullable=False),
    UniqueConstraint("tenant_id", "id", name="uq_lead_pii_reveal_tenant"),
    ForeignKeyConstraint(
        ["tenant_id", "lead_id"],
        [Lead.__table__.c.tenant_id, Lead.__table__.c.id],
        name="fk_lead_pii_reveal_lead",
    ),
    ForeignKeyConstraint(
        ["tenant_id", "actor_person_id"],
        [Membership.__table__.c.tenant_id, Membership.__table__.c.person_id],
        name="fk_lead_pii_reveal_member",
    ),
    ForeignKeyConstraint(
        ["session_id"], [AuthSession.__table__.c.id], name="fk_lead_pii_reveal_session"
    ),
    CheckConstraint("field_id IN ('phone', 'email')", name="field_supported"),
    CheckConstraint(
        "reason_code IN ('CALL_FOLLOW_UP', 'CONTACT_CHECK', 'CUSTOMER_REQUEST')",
        name="reason_supported",
    ),
    CheckConstraint("expires_at > created_at", name="expiry_after_creation"),
    Index("ix_lead_pii_reveal_scope", "tenant_id", "session_id", "lead_id"),
)

reveal_receipts = Table(
    "lead_pii_reveal_receipts",
    metadata,
    Column("id", Uuid, primary_key=True),
    Column("tenant_id", Uuid, nullable=False),
    Column("reveal_id", Uuid, nullable=False),
    Column("action", String(16), nullable=False),
    Column("occurred_at", DateTime(timezone=True), nullable=False),
    ForeignKeyConstraint(
        ["tenant_id", "reveal_id"],
        [reveal_sessions.c.tenant_id, reveal_sessions.c.id],
        name="fk_lead_pii_reveal_receipt",
    ),
    CheckConstraint("action IN ('CREATED', 'USED', 'REVOKED')", name="action_supported"),
    Index("ix_lead_pii_reveal_receipts", "tenant_id", "reveal_id", "occurred_at"),
    Index(
        "uq_lead_pii_reveal_revoked",
        "reveal_id",
        unique=True,
        postgresql_where=text("action = 'REVOKED'"),
        sqlite_where=text("action = 'REVOKED'"),
    ),
)
