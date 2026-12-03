"""Immutable self-serve org trial eligibility; no backfill or capacity grants."""

import sqlalchemy as sa
from alembic import op

revision = "20261203_0170"
down_revision = "20261203_0169"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        "organisation_trial_claims",
        sa.Column(
            "creator_person_id",
            sa.Uuid(),
            sa.ForeignKey("persons.id", ondelete="RESTRICT"),
            primary_key=True,
        ),
        sa.Column(
            "tenant_id", sa.Uuid(), sa.ForeignKey("tenants.id", ondelete="RESTRICT"), nullable=False
        ),
        sa.Column("creation_command_id", sa.Uuid(), nullable=False),
        sa.Column("policy", sa.String(32), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("tenant_id"),
        sa.UniqueConstraint("creation_command_id"),
        sa.CheckConstraint(
            "policy = 'organisation-v1'", name=op.f("ck_organisation_trial_claims_policy_supported")
        ),
    )


def downgrade() -> None:
    op.execute("LOCK TABLE organisation_trial_claims IN ACCESS EXCLUSIVE MODE")
    claims = sa.table("organisation_trial_claims", sa.column("creator_person_id"))
    if op.get_bind().scalar(sa.select(sa.exists().where(claims.c.creator_person_id.is_not(None)))):
        raise RuntimeError(
            "Organisation trial history requires forward recovery; preserve abuse history."
        )
    op.drop_table("organisation_trial_claims")
