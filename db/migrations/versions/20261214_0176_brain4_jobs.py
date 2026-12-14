"""Add the durable Brain 4.0 queue without changing report or scoring history."""

import sqlalchemy as sa
from alembic import op

revision = "20261214_0176"
down_revision = "20261214_0175"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    # Existing recordings and recordings inserted by the pre-release API stay manual.
    op.add_column(
        "conversation_recordings",
        sa.Column("brain4_auto_eligible", sa.Boolean(), nullable=True),
    )
    # Widen the existing provenance binding so independently recovered reports
    # can use the same attempt and spend ledger. Existing rows keep their draft.
    op.add_column("conversation_brain4_reviews", sa.Column("retained_report_id", sa.Uuid()))
    op.alter_column(
        "conversation_brain4_reviews", "report_draft_id", existing_type=sa.Uuid(), nullable=True
    )
    op.create_foreign_key(
        "fk_brain4_review_retained_report",
        "conversation_brain4_reviews",
        "conversation_retained_c5_versions",
        ["retained_report_id"],
        ["id"],
    )
    op.create_check_constraint(
        op.f("ck_conversation_brain4_reviews_brain4_review_one_report"),
        "conversation_brain4_reviews",
        "(report_draft_id IS NULL) <> (retained_report_id IS NULL)",
    )
    op.create_table(
        "conversation_brain4_jobs",
        sa.Column("recording_id", sa.Uuid(), nullable=False),
        sa.Column("transcript_revision", sa.String(128), nullable=False),
        sa.Column("trigger", sa.String(16), nullable=False),
        sa.Column("state", sa.String(16), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("queued_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("next_attempt_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("attempt_id", sa.Uuid(), nullable=True),
        sa.Column("reason", sa.String(64), nullable=True),
        sa.CheckConstraint(
            "state IN ('queued', 'running', 'retrying', 'saved', 'closed')",
            name=op.f("ck_conversation_brain4_jobs_brain4_job_state"),
        ),
        sa.CheckConstraint(
            "trigger IN ('auto', 'backfill')",
            name=op.f("ck_conversation_brain4_jobs_brain4_job_trigger"),
        ),
        sa.CheckConstraint(
            "attempts >= 0", name=op.f("ck_conversation_brain4_jobs_brain4_job_attempts")
        ),
        sa.ForeignKeyConstraint(
            ["recording_id"], ["conversation_recordings.id"], name="fk_brain4_job_recording"
        ),
        sa.ForeignKeyConstraint(
            ["attempt_id"], ["conversation_brain4_reviews.id"], name="fk_brain4_job_attempt"
        ),
        sa.PrimaryKeyConstraint(
            "recording_id", "transcript_revision", name="pk_conversation_brain4_jobs"
        ),
    )
    op.create_index("ix_brain4_job_due", "conversation_brain4_jobs", ["state", "next_attempt_at"])


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute(sa.text("LOCK TABLE conversation_brain4_jobs IN ACCESS EXCLUSIVE MODE"))
    op.execute(sa.text("LOCK TABLE conversation_brain4_reviews IN ACCESS EXCLUSIVE MODE"))
    reviews = sa.table("conversation_brain4_reviews", sa.column("retained_report_id"))
    jobs = sa.table("conversation_brain4_jobs", sa.column("recording_id"))
    if op.get_bind().scalar(
        sa.select(sa.exists().select_from(jobs).where(jobs.c.recording_id.is_not(None)))
    ):
        raise RuntimeError("Brain 4.0 jobs history requires forward recovery.")
    if op.get_bind().scalar(
        sa.select(sa.exists().select_from(reviews).where(reviews.c.retained_report_id.is_not(None)))
    ):
        raise RuntimeError("Brain 4.0 retained-report history requires forward recovery.")
    op.drop_index("ix_brain4_job_due", table_name="conversation_brain4_jobs")
    op.drop_table("conversation_brain4_jobs")
    op.drop_column("conversation_recordings", "brain4_auto_eligible")
    op.drop_constraint(
        op.f("ck_conversation_brain4_reviews_brain4_review_one_report"),
        "conversation_brain4_reviews",
        type_="check",
    )
    op.drop_constraint(
        "fk_brain4_review_retained_report", "conversation_brain4_reviews", type_="foreignkey"
    )
    op.alter_column(
        "conversation_brain4_reviews", "report_draft_id", existing_type=sa.Uuid(), nullable=False
    )
    op.drop_column("conversation_brain4_reviews", "retained_report_id")
