"""Private Ask Dipak rendered transcripts; additive, no backfill or canonical edits."""

import sqlalchemy as sa
from alembic import op

revision = "20261203_0169"
down_revision = "20261202_0168"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        "sales_xray_ask_dipak_conversations",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "tenant_id", sa.Uuid(), sa.ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False
        ),
        sa.Column(
            "person_id", sa.Uuid(), sa.ForeignKey("persons.id", ondelete="CASCADE"), nullable=False
        ),
        sa.Column("title", sa.String(160), nullable=False),
        sa.Column("messages", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "ix_sx_ad_chat_owner",
        "sales_xray_ask_dipak_conversations",
        ["tenant_id", "person_id", "updated_at"],
    )


def downgrade() -> None:
    # Empty-schema rehearsal can roll back. Once private history exists,
    # recovery is forward only; never discard rendered user data.
    op.execute(sa.text("LOCK TABLE sales_xray_ask_dipak_conversations IN ACCESS EXCLUSIVE MODE"))
    connection = op.get_bind()
    rows = sa.table("sales_xray_ask_dipak_conversations", sa.column("id"))
    if connection.scalar(sa.select(sa.exists().where(rows.c.id.is_not(None)))):
        raise RuntimeError("Ask Dipak chat history requires forward recovery.")
    op.drop_index("ix_sx_ad_chat_owner", table_name="sales_xray_ask_dipak_conversations")
    op.drop_table("sales_xray_ask_dipak_conversations")
