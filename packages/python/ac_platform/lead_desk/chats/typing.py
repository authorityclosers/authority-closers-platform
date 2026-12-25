""" "typing…" in the customer's WhatsApp while an answer is being written: by the AI that is
going to answer by itself (``by_ai``), or by a person at the keys of the open chat
(``by_person``).

Meta shows it until our message comes, or for 25 seconds, and marks their message read with it.
What Meta needs is read first and the database let go; Meta is asked afterwards, on its own:
a slow or failed call never delays, stops or holds anything. Never after a stop, never while
the number's sends are held, never for a chat whose 24 hours are over.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta
from typing import Any, Final
from uuid import UUID

import structlog
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.lead_desk.chats.ticks import Seen
from ac_platform.lead_desk.models import (
    Lead,
    LeadAiReply,
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
)
from ac_platform.lead_desk.whatsapp import cloud, dispatch

log = structlog.get_logger(__name__)

# Meta's own time is 25 seconds: while somebody keeps typing it is renewed before it ends. The
# page asks every 20 seconds; a little less here, for a request that comes early.
EVERY: Final[timedelta] = timedelta(seconds=18)
WINDOW: Final[timedelta] = timedelta(hours=24)
# Later than this it would come after the answer itself.
PATIENCE: Final[float] = 4.0


def due(before: datetime | None, now: datetime) -> bool:
    return before is None or now - before >= EVERY


async def _target(db: AsyncSession, lead: Lead, now: datetime, *, automatic: bool) -> Seen | None:
    """Their newest message, with what Meta needs; None where nothing may be shown."""
    cfg = cloud.config()
    if cfg is None:
        return None
    at = func.coalesce(LeadWhatsAppMessage.meta_time, LeadWhatsAppMessage.created_at)
    row = (
        await db.execute(
            select(LeadWhatsAppMessage.wamid, LeadWhatsAppMessage.wa_id, LeadWhatsAppNumber)
            .join(LeadWhatsAppNumber, LeadWhatsAppNumber.id == LeadWhatsAppMessage.number_id)
            .where(
                LeadWhatsAppMessage.tenant_id == lead.tenant_id,
                LeadWhatsAppMessage.lead_id == lead.id,
                LeadWhatsAppMessage.direction == "in",
                LeadWhatsAppMessage.kind != "reaction",
                LeadWhatsAppMessage.wamid.is_not(None),
                LeadWhatsAppMessage.erased_at.is_(None),
                LeadWhatsAppNumber.status == "active",
                at > now - WINDOW,
            )
            .order_by(at.desc(), LeadWhatsAppMessage.created_at.desc())
            .limit(1)
        )
    ).first()
    if row is None:
        return None
    wamid, wa_id, number = row
    try:
        dispatch.check(number.config, to=wa_id, automatic=automatic)
        token = cloud.unseal(
            cfg, number.token, phone_number_id=number.phone_number_id, what="token"
        )
    except cloud.WhatsAppError:
        return None
    return Seen(number.phone_number_id, token, str(wamid))


async def by_person(db: AsyncSession, lead: Lead, now: datetime) -> Seen | None:
    from ac_platform.lead_desk.ai_replies import gate

    if await gate.standing(db, lead, "whatsapp") == "stop":
        return None
    return await _target(db, lead, now, automatic=False)


async def by_ai(db: AsyncSession, reply_ids: list[UUID], now: datetime) -> list[Seen]:
    """The chats of these replies the model is being asked for now. One that the rules gave to
    a person or ended, or that waits for budget, shows nothing."""
    from ac_platform.lead_desk.ai_replies import admin_settings

    if not reply_ids:
        return []
    config, _ = await admin_settings.read(db)
    if not config["enabled"] or await admin_settings.capped(db, config, now):
        return []
    rows = await db.scalars(
        select(LeadAiReply).where(
            LeadAiReply.id.in_(reply_ids),
            LeadAiReply.mode == "auto",
            LeadAiReply.channel == "whatsapp",
            LeadAiReply.outcome == "queued",
        )
    )
    out: list[Seen] = []
    for row in rows.all():
        lead = await db.get(Lead, row.lead_id) if row.lead_id is not None else None
        if lead is None or await admin_settings.company_capped(db, config, now, row.tenant_id):
            continue
        seen = await _target(db, lead, now, automatic=True)
        if seen is not None:
            out.append(seen)
    return out


async def show(seen: Seen) -> None:
    cfg = cloud.config()
    if cfg is None:
        return
    try:
        async with asyncio.timeout(PATIENCE):
            await cloud.Cloud(cfg, timeout=PATIENCE).show_typing(
                seen.phone_number_id, seen.token, seen.wamid
            )
    except Exception:  # noqa: BLE001 - "typing…" that doesn't show stops nothing
        log.info("lead_desk_whatsapp_typing_failed")


_going: set[asyncio.Task[Any]] = set()


async def announce(
    sessions: async_sessionmaker[AsyncSession], reply_ids: list[UUID], now: datetime
) -> None:
    """Show it for these replies, without waiting for Meta."""
    if not reply_ids:
        return
    try:
        async with sessions() as db:
            found = await by_ai(db, reply_ids, now)
    except Exception:  # noqa: BLE001 - the answer itself goes on
        log.info("lead_desk_whatsapp_typing_failed")
        return
    for seen in found:
        task = asyncio.create_task(show(seen), name="lead-desk-typing")
        _going.add(task)
        task.add_done_callback(_going.discard)
