"""Explicit industry choice and append-only custom field engine; no defaults/backfill."""

import sqlalchemy as sa
from alembic import op

revision = "20261204_0172"
down_revision = "20261203_0171"
branch_labels = None
depends_on = None

TABLES = ("lead_desk_pack_settings", "lead_desk_field_definitions", "lead_desk_field_values")


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        "lead_desk_pack_settings",
        sa.Column("tenant_id", sa.Uuid(), primary_key=True),
        sa.Column("config", sa.JSON(), nullable=False),
        sa.Column("revision", sa.Integer(), primary_key=True),
        sa.Column("command_id", sa.Uuid(), nullable=False),
        sa.Column("request_sha256", sa.String(64), nullable=False),
        sa.Column("actor_person_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id"], ["organisations.tenant_id"], name="fk_pack_settings_org"
        ),
        sa.ForeignKeyConstraint(["actor_person_id"], ["persons.id"], name="fk_pack_settings_actor"),
        sa.UniqueConstraint("tenant_id", "command_id", name="uq_pack_settings_command"),
        sa.CheckConstraint(
            "revision >= 1", name=op.f("ck_lead_desk_pack_settings_pack_settings_revision")
        ),
    )
    op.create_table(
        "lead_desk_field_definitions",
        sa.Column("tenant_id", sa.Uuid(), primary_key=True),
        sa.Column("key", sa.String(100), primary_key=True),
        sa.Column("definition", sa.JSON(), nullable=False),
        sa.Column("revision", sa.Integer(), primary_key=True),
        sa.Column("command_id", sa.Uuid(), nullable=False),
        sa.Column("request_sha256", sa.String(64), nullable=False),
        sa.Column("actor_person_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id"], ["organisations.tenant_id"], name="fk_field_definitions_org"
        ),
        sa.ForeignKeyConstraint(
            ["actor_person_id"], ["persons.id"], name="fk_field_definitions_actor"
        ),
        sa.UniqueConstraint("tenant_id", "command_id", name="uq_field_definitions_command"),
        sa.CheckConstraint(
            "revision >= 1", name=op.f("ck_lead_desk_field_definitions_field_definitions_revision")
        ),
    )
    op.create_table(
        "lead_desk_field_values",
        sa.Column("tenant_id", sa.Uuid(), primary_key=True),
        sa.Column("lead_id", sa.Uuid(), primary_key=True),
        sa.Column("values", sa.JSON(), nullable=False),
        sa.Column("definitions", sa.JSON(), nullable=False),
        sa.Column("revision", sa.Integer(), primary_key=True),
        sa.Column("command_id", sa.Uuid(), nullable=False),
        sa.Column("request_sha256", sa.String(64), nullable=False),
        sa.Column("actor_person_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id", "lead_id"],
            ["lead_desk_leads.tenant_id", "lead_desk_leads.id"],
            name="fk_field_values_lead",
        ),
        sa.ForeignKeyConstraint(["actor_person_id"], ["persons.id"], name="fk_field_values_actor"),
        sa.UniqueConstraint("tenant_id", "command_id", name="uq_field_values_command"),
        sa.CheckConstraint(
            "revision >= 1", name=op.f("ck_lead_desk_field_values_field_values_revision")
        ),
    )


def downgrade() -> None:
    # Lock all before inspection so a concurrent first write cannot be lost.
    op.execute("LOCK TABLE " + ", ".join(TABLES) + " IN ACCESS EXCLUSIVE MODE")
    for table in TABLES:
        rows = sa.table(table, sa.column("revision"))
        if op.get_bind().scalar(sa.select(sa.exists().where(rows.c.revision.is_not(None)))):
            raise RuntimeError(
                "Industry and field history requires forward recovery; preserve all values."
            )
    op.drop_table("lead_desk_field_values")
    op.drop_table("lead_desk_field_definitions")
    op.drop_table("lead_desk_pack_settings")
