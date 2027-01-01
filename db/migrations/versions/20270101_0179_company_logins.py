"""Company credentials and phone session scope, independent of website passwords.

Rollback before first use. Once issued, preserve credential and session history and
roll the application forward. Older applications cannot read scoped bearer tokens.
"""

import sqlalchemy as sa
from alembic import op

revision = "20270101_0179"
down_revision = "20261225_0178"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        "company_logins",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("person_id", sa.Uuid(), nullable=False),
        sa.Column("login", sa.String(64), nullable=False),
        sa.Column("password_hash", sa.String(512), nullable=False),
        sa.Column("start_expires_at", sa.DateTime(timezone=True)),
        sa.Column("blocked_at", sa.DateTime(timezone=True)),
        sa.ForeignKeyConstraint(
            ["tenant_id", "person_id"],
            ["memberships.tenant_id", "memberships.person_id"],
            name="fk_company_login_membership",
        ),
        sa.UniqueConstraint("tenant_id", "person_id", name="uq_company_login_member"),
        sa.UniqueConstraint("login", name="uq_company_login_name"),
    )
    op.add_column("sessions", sa.Column("company_platform", sa.String(8)))
    op.add_column("sessions", sa.Column("company_login_id", sa.Uuid()))
    op.add_column("sessions", sa.Column("company_email", sa.String(320)))


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute("LOCK TABLE sessions, company_logins IN ACCESS EXCLUSIVE MODE")
    sessions = sa.table("sessions", sa.column("company_platform"))
    logins = sa.table("company_logins", sa.column("id"))
    if op.get_bind().scalar(
        sa.select(
            sa.exists().where(sessions.c.company_platform.is_not(None))
            | sa.exists().where(logins.c.id.is_not(None))
        )
    ):
        raise RuntimeError("Company sign-in history requires forward recovery.")
    for column in ("company_email", "company_login_id", "company_platform"):
        op.drop_column("sessions", column)
    op.drop_table("company_logins")
