"""Lead email uses the existing database-authoritative restore generation fence.

A restored queue is never rebound automatically. Reconciliation can only close a
held message; sending again requires a new explicit command after investigation.
"""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import func, inspect, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk.email.models import EmailCampaign, EmailMessage
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.store import LeadDesk
from ac_platform.outbox.policy import ReconciliationRequiredError
from ac_platform.outbox.repository import RecoveryStateRepository


async def installed(db: AsyncSession) -> bool:
    # Restore tools must still work against backups preceding email's migration.
    return (
        await db.run_sync(
            lambda session: inspect(session.connection()).has_table("lead_email_messages")
        )
        is True
    )


async def generation(db: AsyncSession, *, expected: int | None = None) -> int:
    if expected is not None and expected < 1:
        raise DeskError(409, "Email needs a recovery review before sending.")
    try:
        state = await RecoveryStateRepository(db).require_ready(
            expected_generation=expected, shared_lock=True
        )
    except ReconciliationRequiredError:
        raise DeskError(409, "Email needs a recovery review before sending.") from None
    return state.generation


async def held_count(db: AsyncSession) -> int:
    if not await installed(db):
        return 0
    return int(
        await db.scalar(
            select(func.count()).select_from(EmailMessage).where(EmailMessage.status == "held")
        )
        or 0
    )


async def hold_for_restore(db: AsyncSession, *, now: datetime) -> None:
    if not await installed(db):
        return
    # The caller already holds the exclusive global recovery fence. Every
    # enqueuer/dispatcher retains its shared counterpart through commit/effect.
    await db.execute(
        update(EmailMessage)
        .where(
            EmailMessage.direction == "outbound",
            EmailMessage.status.in_(("queued", "dispatching", "uncertain")),
        )
        .values(status="held", lease_id=None, error_code="restore_review", updated_at=now)
    )
    await db.execute(
        update(EmailCampaign).where(EmailCampaign.status == "running").values(status="paused")
    )


async def close_held(desk: LeadDesk, message_id: UUID, *, reason: str) -> EmailMessage:
    from ac_platform.lead_desk.email import service

    await service.allowed(desk, manager=True)
    # Match dispatch order; permit reconciliation while the generation is held.
    await RecoveryStateRepository(desk.db).get(shared_lock=True)
    await service.lock(desk)
    reason = reason.strip()
    if not 1 <= len(reason) <= 500:
        raise DeskError(422, "Explain what you checked before closing this email.")
    row = await desk.db.scalar(
        select(EmailMessage)
        .where(EmailMessage.tenant_id == desk.tenant_id, EmailMessage.id == message_id)
        .with_for_update()
    )
    if row is None:
        raise DeskError(404, "This email isn't here.")
    if row.status != "held":
        raise DeskError(409, "This email is not waiting for a recovery review.")
    # Ambiguous attempts stay counted in outreach history. Closing never asserts
    # delivery and never authorizes a replay of a potentially completed effect.
    service.transition(desk, row, "cancelled", "recovery_closed")
    await service.audit(
        desk,
        "recovery_closed",
        row.id,
        {
            "reason": reason,
            "recovery_generation": row.recovery_generation,
            "attempted": row.attempted_at is not None,
        },
    )
    return row
