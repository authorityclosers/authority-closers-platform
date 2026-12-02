"""Unified AI hub: additive route revisions and attempt accounting.

Provider credentials reuse integration_secrets, with a provider-only envelope v2.
No key import or data backfill. No existing table mutation. Downgrade refuses
while records exist, preserving audit/usage history; forward recovery is required.
0167 is reserved by Ask Dipak's unmerged lane; this branch follows released 0166.
"""

import sqlalchemy as sa
from alembic import op

revision = "20261202_0168"
down_revision = "20261123_0166"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        "ai_feature_routes",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("tenant_id", sa.Uuid(), sa.ForeignKey("tenants.id"), nullable=False),
        sa.Column("environment", sa.String(32), nullable=False),
        sa.Column("feature", sa.String(64), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("targets", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("tenant_id", "environment", "feature", "revision"),
        sa.CheckConstraint("revision > 0", name="ai_route_revision"),
    )
    op.create_table(
        "ai_provider_attempts",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("tenant_id", sa.Uuid(), sa.ForeignKey("tenants.id"), nullable=False),
        sa.Column("environment", sa.String(32), nullable=False),
        sa.Column("feature", sa.String(64), nullable=False),
        sa.Column(
            "connection_id", sa.Uuid(), sa.ForeignKey("integration_secrets.id"), nullable=False
        ),
        sa.Column("model", sa.String(128), nullable=False),
        sa.Column("route_revision", sa.Integer(), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        sa.Column("outcome", sa.String(64), nullable=False),
        sa.Column("input_tokens", sa.BigInteger()),
        sa.Column("output_tokens", sa.BigInteger()),
        sa.Column("cached_tokens", sa.BigInteger()),
        sa.Column("cost_usd", sa.Numeric(20, 10)),
        sa.Column("reserved_cost_usd", sa.Numeric(20, 10)),
        sa.CheckConstraint("input_tokens IS NULL OR input_tokens >= 0", name="ai_attempt_input"),
        sa.CheckConstraint("output_tokens IS NULL OR output_tokens >= 0", name="ai_attempt_output"),
        sa.CheckConstraint("cost_usd IS NULL OR cost_usd >= 0", name="ai_attempt_cost"),
        sa.CheckConstraint(
            "reserved_cost_usd IS NULL OR reserved_cost_usd >= 0", name="ai_attempt_reserve"
        ),
        sa.Index("ix_ai_attempt_environment_started", "tenant_id", "environment", "started_at"),
    )


def downgrade() -> None:
    op.execute(sa.text("LOCK TABLE ai_provider_attempts IN ACCESS EXCLUSIVE MODE"))
    op.execute(sa.text("LOCK TABLE ai_feature_routes IN ACCESS EXCLUSIVE MODE"))
    connection = op.get_bind()
    for name in ("ai_provider_attempts", "ai_feature_routes"):
        rows = sa.table(name, sa.column("id"))
        if connection.scalar(sa.select(sa.exists().where(rows.c.id.is_not(None)))):
            raise RuntimeError("AI provider hub: that history requires forward recovery.")
    op.drop_index("ix_ai_attempt_environment_started", table_name="ai_provider_attempts")
    op.drop_table("ai_provider_attempts")
    op.drop_table("ai_feature_routes")
