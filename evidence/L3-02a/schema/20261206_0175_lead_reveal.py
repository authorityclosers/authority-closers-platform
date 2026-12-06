"""Add dormant exact-field reveal leases and value-free receipts only."""

import sqlalchemy as sa
from alembic import op

revision = "20261206_0175"
down_revision = "20261203_0171"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        "lead_pii_reveal_sessions",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("actor_person_id", sa.Uuid(), nullable=False),
        sa.Column("session_id", sa.Uuid(), nullable=False),
        sa.Column("lead_id", sa.Uuid(), nullable=False),
        sa.Column("field_id", sa.String(16), nullable=False),
        sa.Column("reason_code", sa.String(32), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("tenant_id", "id", name="uq_lead_pii_reveal_tenant"),
        sa.ForeignKeyConstraint(
            ["tenant_id", "lead_id"],
            ["lead_desk_leads.tenant_id", "lead_desk_leads.id"],
            name="fk_lead_pii_reveal_lead",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "actor_person_id"],
            ["memberships.tenant_id", "memberships.person_id"],
            name="fk_lead_pii_reveal_member",
        ),
        sa.ForeignKeyConstraint(
            ["session_id"],
            ["sessions.id"],
            name="fk_lead_pii_reveal_session",
        ),
        sa.CheckConstraint(
            "field_id IN ('phone', 'email')",
            name=op.f("ck_lead_pii_reveal_sessions_field_supported"),
        ),
        sa.CheckConstraint(
            "reason_code IN ('CALL_FOLLOW_UP', 'CONTACT_CHECK', 'CUSTOMER_REQUEST')",
            name=op.f("ck_lead_pii_reveal_sessions_reason_supported"),
        ),
        sa.CheckConstraint(
            "expires_at > created_at",
            name=op.f("ck_lead_pii_reveal_sessions_expiry_after_creation"),
        ),
    )
    op.create_index(
        "ix_lead_pii_reveal_scope",
        "lead_pii_reveal_sessions",
        ["tenant_id", "session_id", "lead_id"],
    )
    op.create_table(
        "lead_pii_reveal_receipts",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("reveal_id", sa.Uuid(), nullable=False),
        sa.Column("action", sa.String(16), nullable=False),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id", "reveal_id"],
            ["lead_pii_reveal_sessions.tenant_id", "lead_pii_reveal_sessions.id"],
            name="fk_lead_pii_reveal_receipt",
        ),
        sa.CheckConstraint(
            "action IN ('CREATED', 'USED', 'REVOKED')",
            name=op.f("ck_lead_pii_reveal_receipts_action_supported"),
        ),
    )
    op.create_index(
        "ix_lead_pii_reveal_receipts",
        "lead_pii_reveal_receipts",
        ["tenant_id", "reveal_id", "occurred_at"],
    )
    op.create_index(
        "uq_lead_pii_reveal_revoked",
        "lead_pii_reveal_receipts",
        ["reveal_id"],
        unique=True,
        postgresql_where=sa.text("action = 'REVOKED'"),
    )


def downgrade() -> None:
    op.execute("LOCK TABLE lead_pii_reveal_sessions IN ACCESS EXCLUSIVE MODE")
    op.execute("LOCK TABLE lead_pii_reveal_receipts IN ACCESS EXCLUSIVE MODE")
    leases = sa.table("lead_pii_reveal_sessions", sa.column("id"))
    if op.get_bind().scalar(sa.select(sa.exists().where(leases.c.id.is_not(None)))):
        raise RuntimeError("Reveal history requires forward recovery; preserve access receipts.")
    op.drop_table("lead_pii_reveal_receipts")
    op.drop_table("lead_pii_reveal_sessions")
