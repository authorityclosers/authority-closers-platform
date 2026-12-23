"""The per-tenant admission lock shared by reservations and every capacity-lowering ledger write.

One short transaction-scoped advisory lock serialises first claims, concurrent
tabs and billing closings without relying on SELECT FOR UPDATE over rows that
do not exist yet (ADR 0052, section B "Locking").
"""

from __future__ import annotations

import hashlib
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.conversation_intelligence.models import (
    ConversationBudgetAccount,
    ConversationMinuteAccount,
)
from ac_platform.conversation_intelligence.processing_actor import ConversationActor


def admission_lock_key(tenant_id: UUID) -> int:
    return int.from_bytes(
        hashlib.sha256(b"acquisition:" + tenant_id.bytes).digest()[:8], "big", signed=True
    )


async def take_admission_lock(database: AsyncSession, tenant_id: UUID) -> None:
    """Take the tenant's admission lock for the rest of the transaction (PostgreSQL only)."""

    if database.get_bind().dialect.name != "postgresql":
        raise RuntimeError("Concurrent admission commands require PostgreSQL.")
    await database.execute(select(func.pg_advisory_xact_lock(admission_lock_key(tenant_id))))


async def take_shared_budget_lock(database: AsyncSession, scope_id: UUID) -> None:
    """Take the lock that comes before the shared project budget's row, for the transaction."""

    await database.execute(select(func.pg_advisory_xact_lock(scope_id.int % (2**63))))


async def take_accounts(database: AsyncSession, actor: ConversationActor, scope_id: UUID) -> None:
    """Lock a budget and the call's minutes for the transaction, before its next entry in the
    company's log: the order in which an AI step saves its answer."""

    budget, minutes = ConversationBudgetAccount, ConversationMinuteAccount
    await database.scalar(
        select(budget.scope_id).where(budget.scope_id == scope_id).with_for_update()
    )
    await database.scalar(
        select(minutes.person_id)
        .where(minutes.tenant_id == actor.tenant_id, minutes.person_id == actor.person_id)
        .with_for_update()
    )


__all__ = [
    "admission_lock_key",
    "take_accounts",
    "take_admission_lock",
    "take_shared_budget_lock",
]
