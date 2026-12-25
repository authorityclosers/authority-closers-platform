"""Which chats wait, and for whom: one read for the whole list, from the one place that knows
(``ai_replies/brain.py``). Only chats where something came in after the last real answer, or
where somebody still owes them something, are looked at closely, so a long list costs little
more than a short one."""

from __future__ import annotations

from collections.abc import Collection
from datetime import timedelta
from typing import Any, Final
from uuid import UUID

from sqlalchemy import select, text

from ac_platform.lead_desk.ai_replies import brain
from ac_platform.lead_desk.ai_replies import turns as shown
from ac_platform.lead_desk.models import Lead
from ac_platform.lead_desk.store import LeadDesk
from ac_platform.lead_desk.whatsapp import counts

# A person should answer these; "ai" is answered by itself.
NEEDS_A_PERSON: Final = ("waiting_for_person", "person")

_OPEN = """
    SELECT m.lead_id FROM {table} m
    WHERE m.tenant_id = :tenant AND m.lead_id = ANY(:leads) AND m.erased_at IS NULL
      AND m.created_at >= :since AND m.kind NOT IN ('reaction', 'comment'){only}
    GROUP BY m.lead_id{channel}
    HAVING MAX({came}) FILTER (WHERE m.direction = 'in') > COALESCE(
      MAX(LEAST(m.created_at, m.meta_time)) FILTER (WHERE m.direction = 'out'
        AND (m.status <> 'failed' OR m.error_code = 'interrupted')
        AND COALESCE(m.auto, '') NOT IN ('first_reply', 'out_of_hours', 'comment_reply',
          'drip', 'broadcast')),
      '-infinity'::timestamptz)
"""
# The AI told them that a person will write, or do something.
_OWED = """
    SELECT DISTINCT lead_id FROM lead_desk_ai_replies
    WHERE tenant_id = :tenant AND lead_id = ANY(:leads) AND mode = 'auto'
      AND created_at >= :since
      AND ((outcome = 'handoff' AND sent_message_id IS NOT NULL)
        OR (outcome = 'sent' AND reason IN ('time', 'promise')))
"""
_WHATSAPP = _OPEN.format(
    table="lead_desk_whatsapp_messages",
    channel="",
    only=f" AND (m.direction = 'out' OR {counts.asks('m')})",
    came=counts.last_came("m"),
)
_SOCIAL = _OPEN.format(
    table="lead_desk_social_messages", channel=", m.channel", only="", came="m.created_at"
)


async def turns(
    desk: LeadDesk, chats: Collection[tuple[UUID | None, str]], *, days: int
) -> dict[brain.Chat, shown.TurnView]:
    """The turn of every one of these chats in which something waits."""
    params: dict[str, Any] = {
        "tenant": desk.tenant_id,
        "since": desk.now - timedelta(days=days),
    }
    open_: set[UUID] = set()
    for query, whatsapp in ((_WHATSAPP, True), (_SOCIAL, False)):
        leads = [lead for lead, channel in chats if lead and (channel == "whatsapp") is whatsapp]
        if leads:
            rows = await desk.db.scalars(text(query), {**params, "leads": leads})
            open_.update(rows.all())
    every = [lead for lead, _ in chats if lead]
    if every:
        since = {**params, "since": max(params["since"], desk.now - brain.OWED_FOR)}
        open_.update((await desk.db.scalars(text(_OWED), {**since, "leads": every})).all())
    if not open_:
        return {}
    found = await desk.db.scalars(
        select(Lead).where(Lead.tenant_id == desk.tenant_id, Lead.id.in_(open_))
    )
    _, config = await desk.settings()
    read = await brain.read(desk.db, desk.tenant_id, found.all(), desk.now, config=config)
    waits = {chat: turn for chat, turn in read.items() if turn.newest_id and chat in chats}
    return await shown.views(desk.db, waits, desk.viewer.person_id)


def order(row: Any) -> tuple[int, float]:
    """People who wait for a person, then what the AI is answering, then the newest."""
    state = row.turn.state if row.turn is not None else None
    place = 0 if row.waiting else 1 if state == "ai" else 2
    return place, -row.last_at.timestamp()
