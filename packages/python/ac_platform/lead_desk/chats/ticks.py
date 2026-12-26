"""Blue ticks: the customer sees that a person read their WhatsApp message.

Told to Meta once somebody opened the chat in Chats (their read mark moved forward), never
while the number's sends are held. An answer being written marks it too: Meta shows
"typing…" only together with the ticks (``typing.py``). Best effort: a chat that Meta
doesn't mark stays read here.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Final
from uuid import UUID

import structlog
from sqlalchemy import func, select

from ac_platform.lead_desk.models import LeadWhatsAppMessage, LeadWhatsAppNumber
from ac_platform.lead_desk.store import LeadDesk
from ac_platform.lead_desk.whatsapp import cloud, dispatch

log = structlog.get_logger(__name__)

# Meta marks only recent messages.
WITHIN: Final[timedelta] = timedelta(days=30)


@dataclass(frozen=True, slots=True)
class Seen:
    phone_number_id: str
    token: str
    wamid: str


async def newest(desk: LeadDesk, lead_id: UUID, read_to: datetime) -> Seen | None:
    """Their newest message this person has read, with what Meta needs to mark it (Meta
    marks the earlier ones with it)."""
    cfg = cloud.config()
    if cfg is None:
        return None
    at = func.coalesce(LeadWhatsAppMessage.meta_time, LeadWhatsAppMessage.created_at)
    row = (
        await desk.db.execute(
            select(LeadWhatsAppMessage.wamid, LeadWhatsAppMessage.wa_id, LeadWhatsAppNumber)
            .join(LeadWhatsAppNumber, LeadWhatsAppNumber.id == LeadWhatsAppMessage.number_id)
            .where(
                LeadWhatsAppMessage.tenant_id == desk.tenant_id,
                LeadWhatsAppMessage.lead_id == lead_id,
                LeadWhatsAppMessage.direction == "in",
                LeadWhatsAppMessage.kind != "reaction",
                LeadWhatsAppMessage.wamid.is_not(None),
                LeadWhatsAppNumber.status == "active",
                at <= read_to,
                at > desk.now - WITHIN,
            )
            .order_by(at.desc())
            .limit(1)
        )
    ).first()
    if row is None:
        return None
    wamid, wa_id, number = row
    try:
        dispatch.check(number.config, to=wa_id, automatic=False)
        token = cloud.unseal(
            cfg, number.token, phone_number_id=number.phone_number_id, what="token"
        )
    except cloud.WhatsAppError:
        return None
    return Seen(number.phone_number_id, token, str(wamid))


async def show(seen: Seen) -> None:
    cfg = cloud.config()
    if cfg is None:
        return
    try:
        await cloud.Cloud(cfg, timeout=8).mark_read(seen.phone_number_id, seen.token, seen.wamid)
    except Exception:  # noqa: BLE001 - a tick that doesn't turn blue stops nothing
        log.info("lead_desk_whatsapp_read_mark_failed")
