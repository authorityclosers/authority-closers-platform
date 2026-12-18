"""The banner behind a person's own card on the You sheet (owner, 18 Dec 2026).

One new table; no existing table changes. ``person_banners`` holds one row per person who
chose a banner: the key of a ready-made one (or "none"), or their own picture as a file
under the Sales XRay store (``storage_key``; the bytes column where there is no store).
Choosing a ready-made banner clears the picture.

Rollback: allowed while nobody has chosen a banner; otherwise that history requires
forward recovery.
"""

import sqlalchemy as sa
from alembic import op

revision = "20261218_0177"
down_revision = "20261214_0176"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        "person_banners",
        sa.Column("person_id", sa.Uuid(), nullable=False),
        sa.Column("preset", sa.String(16), nullable=True),
        sa.Column("storage_key", sa.String(256), nullable=True),
        sa.Column("picture", sa.LargeBinary(), nullable=True),
        sa.Column("animated", sa.Boolean(), nullable=False),
        sa.Column("byte_size", sa.Integer(), nullable=True),
        sa.Column("sha256", sa.String(64), nullable=True),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("person_id"),
        sa.ForeignKeyConstraint(
            ["person_id"],
            ["persons.id"],
            name="fk_person_banners_person_id_persons",
            ondelete="CASCADE",
        ),
        sa.CheckConstraint("(preset IS NULL) = (sha256 IS NOT NULL)", name="person_banner_one"),
        sa.CheckConstraint(
            "(sha256 IS NOT NULL) = (picture IS NOT NULL OR storage_key IS NOT NULL)",
            name="person_banner_kept",
        ),
        sa.CheckConstraint(
            "preset IS NULL OR length(preset) BETWEEN 3 AND 16", name="person_banner_preset"
        ),
        sa.CheckConstraint(
            "byte_size IS NULL OR byte_size BETWEEN 1 AND 4194304", name="person_banner_size"
        ),
        sa.CheckConstraint("sha256 IS NULL OR length(sha256) = 64", name="person_banner_sha256"),
        sa.CheckConstraint("revision >= 1", name="person_banner_revision"),
    )


def downgrade() -> None:
    # Fence writes before the history check, then undo only what holds no history.
    op.execute(sa.text("LOCK TABLE person_banners IN ACCESS EXCLUSIVE MODE"))
    banners = sa.table("person_banners", sa.column("person_id"))
    if op.get_bind().scalar(sa.select(sa.exists().where(banners.c.person_id.is_not(None)))):
        raise RuntimeError("Banner history requires forward recovery.")
    op.drop_table("person_banners")
