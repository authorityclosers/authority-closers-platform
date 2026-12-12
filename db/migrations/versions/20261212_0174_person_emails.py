"""One account, several sign-ins: extra email addresses and merged persons (owner, 12 Dec
2026: "like Vitals OS, let one account have multiple sign-ins"; Ankita's Gmail and her
hr@estateautopilots.com were two Sales X-Ray people).

- ``person_emails``: an email address, besides ``persons.email``, that signs this person in
  with an email code and that invitations and operator adds match. A row a person adds in
  Settings is pending (its email code lives in ``email_login_codes``) until the mailbox
  proves it (``verified_at``); only a
  verified row, or one an audited operator merge or link vouched for (``source`` merge or
  operator), signs in. One address belongs to one person: the case-insensitive unique
  index covers every row, and the application refuses an address that is another person's
  ``persons.email``.
- ``person_merges``: one row per person an audited merge folded into another
  (that person is suspended); cleared again by the merge's undo.

Rollback: allowed while no row holds this history; once one does, it requires forward
recovery.

Chain: after 20261211_0173 (coaching-v10 setting).
"""

import sqlalchemy as sa
from alembic import op

revision = "20261212_0174"
down_revision = "20261211_0173"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        "person_emails",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("person_id", sa.Uuid(), nullable=False),
        sa.Column("email", sa.String(length=320), nullable=False),
        sa.Column("source", sa.String(length=16), nullable=False),
        sa.Column("verified_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("code_sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("code_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revision", sa.Integer(), nullable=False, server_default="0"),
        sa.CheckConstraint(
            "length(trim(email)) > 3 AND email = lower(email) AND email LIKE '%_@_%'",
            name=op.f("ck_person_emails_email_shape"),
        ),
        sa.CheckConstraint(
            "source IN ('added', 'merge', 'operator')", name=op.f("ck_person_emails_source")
        ),
        sa.CheckConstraint("revision >= 0", name=op.f("ck_person_emails_revision")),
        sa.ForeignKeyConstraint(
            ["person_id"], ["persons.id"], name="fk_person_emails_person_id_persons"
        ),
        sa.PrimaryKeyConstraint("id", name="pk_person_emails"),
    )
    op.create_index("uq_person_emails_email", "person_emails", ["email"], unique=True)
    op.create_index("ix_person_emails_person_id", "person_emails", ["person_id"])
    op.create_table(
        "person_merges",
        sa.Column("merged_person_id", sa.Uuid(), nullable=False),
        sa.Column("into_person_id", sa.Uuid(), nullable=False),
        sa.Column("merged_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "merged_person_id <> into_person_id", name=op.f("ck_person_merges_not_self")
        ),
        sa.ForeignKeyConstraint(
            ["merged_person_id"], ["persons.id"], name="fk_person_merges_merged_person_id_persons"
        ),
        sa.ForeignKeyConstraint(
            ["into_person_id"], ["persons.id"], name="fk_person_merges_into_person_id_persons"
        ),
        sa.PrimaryKeyConstraint("merged_person_id", name="pk_person_merges"),
    )
    op.create_index("ix_person_merges_into_person_id", "person_merges", ["into_person_id"])


def downgrade() -> None:
    # Fence writes before the history check, then undo only what holds no history.
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute(sa.text("LOCK TABLE person_emails IN ACCESS EXCLUSIVE MODE"))
    op.execute(sa.text("LOCK TABLE person_merges IN ACCESS EXCLUSIVE MODE"))
    emails = sa.table("person_emails", sa.column("id"))
    merges = sa.table("person_merges", sa.column("merged_person_id"))
    bind = op.get_bind()
    if bind.scalar(sa.select(sa.exists().select_from(emails))) or bind.scalar(
        sa.select(sa.exists().select_from(merges))
    ):
        raise RuntimeError("Linked email and merged-person history requires forward recovery.")
    op.drop_index("ix_person_merges_into_person_id", table_name="person_merges")
    op.drop_table("person_merges")
    op.drop_index("ix_person_emails_person_id", table_name="person_emails")
    op.drop_index("uq_person_emails_email", table_name="person_emails")
    op.drop_table("person_emails")
