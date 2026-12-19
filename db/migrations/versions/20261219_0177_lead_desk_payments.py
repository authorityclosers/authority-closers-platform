"""Confirmed payments on the Lead Desk: a workspace's Razorpay account (heard through its
signed webhook only; no Razorpay key is kept) and each payment, confirmed or waiting.

Two new tables; nothing existing changes. The rows are money records: an empty pair can be
dropped, a used one needs forward recovery.
"""

import sqlalchemy as sa
from alembic import op

revision = "20261219_0177"
down_revision = "20261214_0176"
branch_labels = None
depends_on = None

ACCOUNTS = "lead_desk_payment_accounts"
PAYMENTS = "lead_desk_payments"


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        ACCOUNTS,
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("provider", sa.String(16), nullable=False),
        sa.Column("mode", sa.String(8), nullable=False),
        sa.Column("secret", sa.JSON(), nullable=False),
        sa.Column("provider_account", sa.String(40), nullable=True),
        sa.Column("created_by_person_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_event_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("provider IN ('razorpay')", name=op.f(f"ck_{ACCOUNTS}_provider")),
        sa.CheckConstraint("mode IN ('live', 'test')", name=op.f(f"ck_{ACCOUNTS}_mode")),
        sa.ForeignKeyConstraint(
            ["tenant_id"], ["tenants.id"], name="fk_lead_desk_payment_account_tenant"
        ),
        sa.ForeignKeyConstraint(
            ["created_by_person_id"], ["persons.id"], name="fk_lead_desk_payment_account_person"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f(f"pk_{ACCOUNTS}")),
    )
    op.create_index(
        "uq_lead_desk_payment_account_on",
        ACCOUNTS,
        ["tenant_id", "provider", "mode"],
        unique=True,
        postgresql_where=sa.text("revoked_at IS NULL"),
    )
    op.create_table(
        PAYMENTS,
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("lead_id", sa.Uuid(), nullable=True),
        sa.Column("account_id", sa.Uuid(), nullable=True),
        sa.Column("provider", sa.String(16), nullable=False),
        sa.Column("test", sa.Boolean(), nullable=False),
        sa.Column("status", sa.String(12), nullable=False),
        sa.Column("provider_payment_id", sa.String(60), nullable=True),
        sa.Column("reference", sa.String(60), nullable=True),
        sa.Column("method", sa.String(16), nullable=False),
        sa.Column("currency", sa.String(3), nullable=False),
        sa.Column("amount_minor", sa.BigInteger(), nullable=False),
        sa.Column("refunded_minor", sa.BigInteger(), nullable=False),
        sa.Column("paid_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("payer_phone", sa.String(20), nullable=True),
        sa.Column("payer_email", sa.String(320), nullable=True),
        sa.Column("matched_by", sa.String(12), nullable=True),
        sa.Column("note", sa.String(500), nullable=True),
        sa.Column("reported_by_person_id", sa.Uuid(), nullable=True),
        sa.Column("reported_by_app", sa.String(80), nullable=True),
        sa.Column("reported_by_door", sa.Uuid(), nullable=True),
        sa.Column("decided_by_person_id", sa.Uuid(), nullable=True),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("command_id", sa.Uuid(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "provider IN ('razorpay', 'person')", name=op.f(f"ck_{PAYMENTS}_provider")
        ),
        sa.CheckConstraint(
            "status IN ('waiting', 'confirmed', 'rejected')", name=op.f(f"ck_{PAYMENTS}_status")
        ),
        sa.CheckConstraint(
            "amount_minor BETWEEN 1 AND 100000000000000", name=op.f(f"ck_{PAYMENTS}_amount")
        ),
        sa.CheckConstraint(
            "refunded_minor BETWEEN 0 AND amount_minor", name=op.f(f"ck_{PAYMENTS}_refunded")
        ),
        sa.CheckConstraint(
            "length(currency) = 3 AND currency = upper(currency)",
            name=op.f(f"ck_{PAYMENTS}_currency"),
        ),
        sa.CheckConstraint(
            "(provider = 'razorpay') = (provider_payment_id IS NOT NULL)",
            name=op.f(f"ck_{PAYMENTS}_provider_id"),
        ),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"], name="fk_lead_desk_payment_tenant"),
        sa.ForeignKeyConstraint(
            ["tenant_id", "lead_id"],
            ["lead_desk_leads.tenant_id", "lead_desk_leads.id"],
            name="fk_lead_desk_payment_lead",
        ),
        sa.ForeignKeyConstraint(
            ["account_id"], [f"{ACCOUNTS}.id"], name="fk_lead_desk_payment_account"
        ),
        sa.ForeignKeyConstraint(
            ["reported_by_person_id"], ["persons.id"], name="fk_lead_desk_payment_reporter"
        ),
        sa.ForeignKeyConstraint(
            ["decided_by_person_id"], ["persons.id"], name="fk_lead_desk_payment_decider"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f(f"pk_{PAYMENTS}")),
    )
    op.create_index(
        "uq_lead_desk_payment_provider",
        PAYMENTS,
        ["tenant_id", "provider_payment_id"],
        unique=True,
        postgresql_where=sa.text("provider_payment_id IS NOT NULL"),
    )
    op.create_index(
        "uq_lead_desk_payment_reference",
        PAYMENTS,
        ["tenant_id", "reference"],
        unique=True,
        postgresql_where=sa.text("reference IS NOT NULL AND status <> 'rejected'"),
    )
    op.create_index(
        "uq_lead_desk_payment_command",
        PAYMENTS,
        ["tenant_id", "command_id"],
        unique=True,
        postgresql_where=sa.text("command_id IS NOT NULL"),
    )
    op.create_index("ix_lead_desk_payment_lead", PAYMENTS, ["tenant_id", "lead_id"])
    op.create_index("ix_lead_desk_payment_recent", PAYMENTS, ["tenant_id", "paid_at"])


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    for name in (PAYMENTS, ACCOUNTS):
        op.execute(sa.text(f"LOCK TABLE {name} IN ACCESS EXCLUSIVE MODE"))
        rows = sa.table(name, sa.column("id"))
        if op.get_bind().scalar(
            sa.select(sa.exists().select_from(rows).where(rows.c.id.is_not(None)))
        ):
            raise RuntimeError(f"{name} holds money records; recover forward instead")
    op.drop_table(PAYMENTS)
    op.drop_table(ACCOUNTS)
