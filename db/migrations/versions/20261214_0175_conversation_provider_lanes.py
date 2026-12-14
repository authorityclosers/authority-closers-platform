"""Share provider scheduling state and index the active queue and recent durations."""

import sqlalchemy as sa
from alembic import op

revision = "20261214_0175"
down_revision = "20261212_0174"
branch_labels = None
depends_on = None

_QUEUE_INDEX = "ix_jobs_conversation_provider_queue"
_DURATION_INDEX = "ix_jobs_conversation_provider_durations"


def upgrade() -> None:
    # The jobs table can keep accepting work during both index builds. A
    # failed concurrent build can leave an invalid index, so retry from clean.
    with op.get_context().autocommit_block():
        for index in (_QUEUE_INDEX, _DURATION_INDEX):
            op.drop_index(index, table_name="jobs", postgresql_concurrently=True, if_exists=True)
        op.create_index(
            _QUEUE_INDEX,
            "jobs",
            ["status", "available_at", "created_at", "id"],
            postgresql_concurrently=True,
            postgresql_where=sa.text(
                "kind = 'conversation.infer_provider.v1' "
                "AND status IN ('queued','retry_wait','leased')"
            ),
        )
        op.create_index(
            _DURATION_INDEX,
            "jobs",
            [sa.text("receipt_recorded_at DESC"), sa.text("id DESC")],
            postgresql_concurrently=True,
            postgresql_where=sa.text(
                "kind = 'conversation.infer_provider.v1' AND status = 'succeeded' "
                "AND dispatch_started_at IS NOT NULL AND receipt_recorded_at >= dispatch_started_at"
            ),
        )

    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        "conversation_provider_lane_state",
        sa.Column("id", sa.Integer(), nullable=False, autoincrement=False),
        sa.Column("provider_consumers", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("max_lanes_per_org", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("recent_tenants", sa.JSON(), nullable=False, server_default="[]"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_conversation_provider_lane_state")),
        sa.CheckConstraint("id = 1", name=op.f("ck_conversation_provider_lane_state_singleton")),
        sa.CheckConstraint(
            "provider_consumers BETWEEN 1 AND 8",
            name=op.f("ck_conversation_provider_lane_state_consumer_bounds"),
        ),
        sa.CheckConstraint(
            "max_lanes_per_org BETWEEN 1 AND 8",
            name=op.f("ck_conversation_provider_lane_state_org_cap_bounds"),
        ),
    )


def downgrade() -> None:
    # Keep the write fence until the schema changes commit together.
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute(sa.text("LOCK TABLE conversation_provider_lane_state IN ACCESS EXCLUSIVE MODE"))
    lane_state = sa.table("conversation_provider_lane_state")
    if op.get_bind().scalar(sa.select(sa.exists().select_from(lane_state))):
        raise RuntimeError("Provider lane state history requires forward recovery.")
    for index in (_DURATION_INDEX, _QUEUE_INDEX):
        op.drop_index(index, table_name="jobs", if_exists=True)
    op.drop_table("conversation_provider_lane_state")
