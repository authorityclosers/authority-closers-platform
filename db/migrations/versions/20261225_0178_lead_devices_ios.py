"""The table of phones that get alerts also takes an iPhone (owner, 25 Dec 2026).

One rule of ``lead_desk_devices`` is widened: ``platform`` may be ``ios`` beside
``android``. No row changes and no new table; the code before this one goes on working.

Rollback: allowed while no iPhone is there; otherwise that history requires forward
recovery (switch the alerts off with ``AC_APNS_ENABLED`` instead).
"""

import sqlalchemy as sa
from alembic import op

revision = "20261225_0178"
down_revision = "20261218_0177"
branch_labels = None
depends_on = None

_NAME = "lead_desk_device_platform"
_TABLE = "lead_desk_devices"


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_constraint(_NAME, _TABLE, type_="check")
    op.create_check_constraint(_NAME, _TABLE, "platform IN ('android', 'ios')")


def downgrade() -> None:
    # Fence writes before the look, then narrow the rule only while no iPhone is there.
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute(f"LOCK TABLE {_TABLE} IN SHARE ROW EXCLUSIVE MODE")
    phones = sa.table(_TABLE, sa.column("platform"))
    if op.get_bind().scalar(sa.select(sa.exists().where(phones.c.platform == "ios"))):
        raise RuntimeError("iPhones on record require forward recovery; switch alerts off instead.")
    op.drop_constraint(_NAME, _TABLE, type_="check")
    op.create_check_constraint(_NAME, _TABLE, "platform IN ('android')")
