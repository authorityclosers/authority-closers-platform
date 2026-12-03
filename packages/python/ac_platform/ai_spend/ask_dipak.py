"""Content-free operator notice records; the existing Admin AI spend alerts display them.

No outbox, email, push or Telegram delivery. Admission is serialized by mentor's
725907 lock; notice deduplication takes that same lock and uses the audit chain.
"""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import func, select

from ac_platform.ai_spend import guard, ledger
from ac_platform.audit.models import AuditEvent
from ac_platform.audit.service import AuditRepository

ACTION = "ai_spend.ask_dipak.threshold_reached"


async def record_notice(database: Any, tenant: UUID, environment: str) -> None:
    now = datetime.now(UTC)
    await database.execute(select(func.pg_advisory_xact_lock(725907, tenant.int % 2**31)))
    config, _ = await database.run_sync(
        lambda db: guard.read_settings(db.connection(), environment)
    )
    cap = config["feature_caps_inr"]["ask_dipak"]
    rows = await ledger.read_async(database, ledger.window_start(now, 1))
    spent = ledger.totals(rows).by_feature.get("ask_dipak", Decimal(0))
    level = 100 if spent >= cap else 80 if spent >= Decimal(cap) * Decimal("0.8") else None
    if level is None or spent == 0:
        return
    resource = f"{environment}:{now.astimezone(ledger.INDIA).date()}:{level}"
    if await database.scalar(
        select(AuditEvent.id)
        .where(
            AuditEvent.tenant_id == tenant,
            AuditEvent.action == ACTION,
            AuditEvent.resource_id == resource,
        )
        .limit(1)
    ):
        return
    await AuditRepository(database).append(
        tenant_id=tenant,
        actor_person_id=None,
        actor_type="system",
        action=ACTION,
        resource_type="ai_spend",
        resource_id=resource,
        payload={
            "feature": "ask_dipak",
            "level": level,
            "spent_inr": str(spent),
            "cap_inr": cap,
            "window": "IST day",
        },
        now=now,
    )
