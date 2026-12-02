"""Add four explicit practice answers without rewriting old yes/no history.

Legacy rows stay NULL; their old boolean meaning is preserved. Old clients can keep appending
boolean rows. Rollback refuses to discard any explicit answer; forward recovery
preserves seller history. No call content, provider activation or production data edit.
"""

import sqlalchemy as sa
from alembic import op

revision = "20261202_0167"
down_revision = "20261123_0166"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(sa.text("SET LOCAL lock_timeout = '5s'"))
    op.add_column(
        "sales_xray_ask_dipak_call_checks", sa.Column("answer", sa.String(20), nullable=True)
    )
    op.create_check_constraint(
        "sx_adc_answer",
        "sales_xray_ask_dipak_call_checks",
        "answer IS NULL OR (answer IN ('yes', 'partly', 'not_yet', 'no_opportunity') "
        "AND done = (answer = 'yes'))",
    )


def downgrade() -> None:
    op.execute(sa.text("LOCK TABLE sales_xray_ask_dipak_call_checks IN ACCESS EXCLUSIVE MODE"))
    if op.get_bind().scalar(
        sa.text(
            "SELECT EXISTS (SELECT 1 FROM sales_xray_ask_dipak_call_checks "
            "WHERE answer IS NOT NULL)"
        )
    ):
        raise RuntimeError("Ask Dipak practice history requires forward recovery.")
    op.drop_constraint("sx_adc_answer", "sales_xray_ask_dipak_call_checks", type_="check")
    op.drop_column("sales_xray_ask_dipak_call_checks", "answer")
