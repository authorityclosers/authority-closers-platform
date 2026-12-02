"""Append-only route revisions and content-free inference attempt ledger."""

from __future__ import annotations

import sqlalchemy as sa

from ac_platform.db.base import Base

ROUTES = sa.Table(
    "ai_feature_routes",
    Base.metadata,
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
ATTEMPTS = sa.Table(
    "ai_provider_attempts",
    Base.metadata,
    sa.Column("id", sa.Uuid(), primary_key=True),
    sa.Column("tenant_id", sa.Uuid(), sa.ForeignKey("tenants.id"), nullable=False),
    sa.Column("environment", sa.String(32), nullable=False),
    sa.Column("feature", sa.String(64), nullable=False),
    sa.Column("connection_id", sa.Uuid(), sa.ForeignKey("integration_secrets.id"), nullable=False),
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
