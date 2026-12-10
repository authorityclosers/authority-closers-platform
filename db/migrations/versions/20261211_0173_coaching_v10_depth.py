"""Allow the coaching-v10 (long-call depth) analysis setting without rewriting history.

coaching-v10 is coaching-v3 with its depth scaled to the call's length (owner, 11 Dec
2026). It is English only, like v3, so the language constraint is unchanged. Saved
settings rows stay as they are; new plans read the newest revision. No new tables.

Revision ID: 20261211_0173
Revises: 20261204_0172
"""

import sqlalchemy as sa
from alembic import op

revision = "20261211_0173"
down_revision = "20261204_0172"
branch_labels = None
depends_on = None

_NAME = "known_c5_prompt"
_TABLE = "conversation_analysis_settings"


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_constraint(_NAME, _TABLE, type_="check")
    op.create_check_constraint(
        _NAME,
        _TABLE,
        "c5_coaching_prompt_revision IN "
        "('coaching-v3','coaching-v4','coaching-v5','coaching-v6','coaching-v10')",
    )


def downgrade() -> None:
    # A saved coaching-v10 revision is append-only history: refuse before changing
    # anything. The way back is a new Admin revision selecting coaching-v3.
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute(f"LOCK TABLE {_TABLE} IN SHARE ROW EXCLUSIVE MODE")
    rows = sa.table(_TABLE, sa.column("c5_coaching_prompt_revision"))
    if op.get_bind().scalar(
        sa.select(sa.exists().where(rows.c.c5_coaching_prompt_revision == "coaching-v10"))
    ):
        raise RuntimeError(
            "Report engine history requires forward recovery; save coaching-v3 in Admin."
        )
    op.drop_constraint(_NAME, _TABLE, type_="check")
    op.create_check_constraint(
        _NAME,
        _TABLE,
        "c5_coaching_prompt_revision IN ('coaching-v3','coaching-v4','coaching-v5','coaching-v6')",
    )
