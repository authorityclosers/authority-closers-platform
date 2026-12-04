"""Append-only leave and availability; no changes to existing leads or preferences."""

import sqlalchemy as sa
from alembic import op

revision = "20261203_0171"
down_revision = "20261203_0170"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        "lead_desk_availability",
        sa.Column("tenant_id", sa.Uuid(), primary_key=True),
        sa.Column("person_id", sa.Uuid(), primary_key=True),
        sa.Column("revision", sa.Integer(), primary_key=True),
        sa.Column("command_id", sa.Uuid(), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("starts_on", sa.Date(), nullable=True),
        sa.Column("ends_on", sa.Date(), nullable=True),
        sa.Column("reason", sa.String(200), nullable=True),
        sa.Column("actor_person_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id", "person_id"],
            ["memberships.tenant_id", "memberships.person_id"],
            name="fk_lead_availability_member",
        ),
        sa.ForeignKeyConstraint(
            ["actor_person_id"],
            ["persons.id"],
            name="fk_lead_availability_actor",
        ),
        sa.UniqueConstraint("tenant_id", "command_id", name="uq_lead_availability_command"),
        sa.CheckConstraint(
            "revision >= 1", name=op.f("ck_lead_desk_availability_lead_availability_revision")
        ),
        sa.CheckConstraint(
            "(status = 'available' AND starts_on IS NULL AND ends_on IS NULL AND reason IS NULL) "
            "OR (status = 'on_leave' AND starts_on IS NOT NULL "
            "AND (ends_on IS NULL OR ends_on >= starts_on))",
            name=op.f("ck_lead_desk_availability_lead_availability_dates"),
        ),
    )


def downgrade() -> None:
    op.execute("LOCK TABLE lead_desk_availability IN ACCESS EXCLUSIVE MODE")
    rows = sa.table("lead_desk_availability", sa.column("revision"))
    if op.get_bind().scalar(sa.select(sa.exists().where(rows.c.revision.is_not(None)))):
        raise RuntimeError(
            "Leave history requires forward recovery; preserve availability decisions."
        )
    op.drop_table("lead_desk_availability")
