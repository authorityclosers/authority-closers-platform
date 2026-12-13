"""Index live report drafts and processing plans by recording for the Calls library."""

import sqlalchemy as sa
from alembic import op

revision = "20261213_0175"
down_revision = "20261212_0174"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.get_context().autocommit_block():
        op.create_index(
            "ix_conversation_report_drafts_live_recording",
            "conversation_report_drafts",
            ["recording_id", sa.text("created_at DESC"), sa.text("id DESC")],
            postgresql_where=sa.text("erased_at IS NULL"),
            postgresql_concurrently=True,
        )
        op.create_index(
            "ix_conversation_processing_plans_live_recording",
            "conversation_processing_plans",
            [
                "recording_id",
                "processing_lease_id",
                "generation",
                sa.text("created_at DESC"),
                sa.text("id DESC"),
            ],
            postgresql_where=sa.text("erased_at IS NULL"),
            postgresql_concurrently=True,
        )


def downgrade() -> None:
    with op.get_context().autocommit_block():
        op.drop_index(
            "ix_conversation_processing_plans_live_recording",
            table_name="conversation_processing_plans",
            postgresql_concurrently=True,
        )
        op.drop_index(
            "ix_conversation_report_drafts_live_recording",
            table_name="conversation_report_drafts",
            postgresql_concurrently=True,
        )
