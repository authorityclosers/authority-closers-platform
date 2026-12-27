"""Somebody changes a WhatsApp message, or takes it back, after it reached us.

- Only other words count: capitals, spaces and punctuation change nothing (``same``).
- No answer had gone yet: what was prepared for the old words, for this message or for one
  behind it, is taken back (``_take_back``) and written again from the newest words, or
  dropped when nothing is left to answer. Whoever has the chat keeps it: no model is asked.
- It was answered already: the message carries the mark ``counts.AGAIN`` and waits once more,
  for a person only (``brain``). One line in the bell says so; the phone follows its own rules
  (``chat_push``). The AI may prepare a draft for it and never sends one by itself.
"""

from __future__ import annotations

import unicodedata
from datetime import datetime, timedelta
from typing import Any, Final

from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk.ai_replies import brain, gate, memory_store, notices, rules
from ac_platform.lead_desk.models import Lead, LeadAiReply, LeadWhatsAppMessage
from ac_platform.lead_desk.whatsapp import counts

SUPERSEDED: Final = "superseded"
# Nobody has acted on these yet: with other words the same row is decided once more.
OPEN: Final[tuple[str, ...]] = ("queued", "drafted", "handoff", "waiting", "opted_out")


def _plain(text: str | None) -> str:
    """The words without what carries no meaning. A point between two digits does ("1.5"), and
    so does a per cent sign; a comma there only groups them ("1,50,000")."""
    said = unicodedata.normalize("NFKC", text or "").casefold()
    out = []
    for place, sign in enumerate(said):
        kind = unicodedata.category(sign)
        if kind[0] in "ZC" or sign == "\ufe0f":
            continue
        if kind[0] == "P" and sign != "%":
            between = said[place - 1 : place].isdigit() and said[place + 1 : place + 2].isdigit()
            if not between or sign == ",":
                continue
        out.append(sign)
    return "".join(out)


def same(before: str | None, after: str | None) -> bool:
    """Whether these are the same words, whatever their capitals, spaces and punctuation."""
    return _plain(before) == _plain(after)


async def hold(db: AsyncSession, lead: Lead, message: LeadWhatsAppMessage) -> list[LeadAiReply]:
    """What the AI prepared for this message or for one behind it, and hasn't sent. Read under
    the lock an answer leaves under: one on its way is on record first. Before anything is
    written to the lead, as the runner takes the two in this order."""
    rows = await db.scalars(
        select(LeadAiReply)
        .where(
            LeadAiReply.channel == "whatsapp",
            LeadAiReply.lead_id.in_({lead.id, message.lead_id}),
            LeadAiReply.requested_by_person_id.is_(None),
            or_(
                LeadAiReply.created_at >= message.created_at,
                # A look that began just before the message came gives its row that earlier time.
                LeadAiReply.message_id.in_(
                    select(LeadWhatsAppMessage.id).where(
                        LeadWhatsAppMessage.tenant_id == message.tenant_id,
                        LeadWhatsAppMessage.lead_id.in_({lead.id, message.lead_id}),
                        LeadWhatsAppMessage.created_at >= message.created_at,
                    )
                ),
                # Put aside for this message: it is asked for again when they take this one back.
                and_(
                    LeadAiReply.reason == SUPERSEDED,
                    LeadAiReply.created_at >= message.created_at - gate.AI_LOOK_BACK,
                ),
            ),
        )
        .order_by(LeadAiReply.created_at, LeadAiReply.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return [
        row
        for row in rows.all()
        # Paid for already: its answer is settled where it was asked.
        if row.outcome != "sent" and row.reason != "route_reserved"
    ]


async def heard(
    db: AsyncSession,
    lead: Lead,
    message: LeadWhatsAppMessage,
    before: str | None,
    rows: list[LeadAiReply],
    *,
    now: datetime,
) -> None:
    """Their changed words, or a message they took back (``rows``: from ``hold``)."""
    deleted = bool((message.media or {}).get("deleted"))
    if not deleted:
        if same(before, message.body):
            return
        await _mark(db, lead, message, before, now=now)
    await memory_store.tidy(db, lead)
    await _take_back(db, lead, rows, now=now)


async def _mark(
    db: AsyncSession, lead: Lead, message: LeadWhatsAppMessage, before: str | None, *, now: datetime
) -> None:
    facts, _ = await brain.collect(db, lead.tenant_id, [lead], now)
    found = facts.get((lead.id, "whatsapp"), brain.Facts())
    kept: dict[str, Any] = dict(message.media or {})
    waits = any(one.id == message.id for one in found.waiting)
    # The words that were answered, however often they changed them since.
    known = kept.pop(counts.AGAIN, None) if waits else None
    answered = known.get("of") if isinstance(known, dict) else before
    if waits and same(answered, message.body):
        message.media = kept
        await db.flush()
        return
    last = [hold[0] for hold in found.holds] + ([found.done_at] if found.done_at else [])
    at = max(now, *(one + timedelta(microseconds=1) for one in last)) if last else now
    message.media = {**kept, counts.AGAIN: {"at": at.isoformat(), "of": answered}}
    await db.flush()
    if rules.opt_out(message.body) or lead.binned_at is not None:
        return
    facts, _ = await brain.collect(db, lead.tenant_id, [lead], now)
    found = facts.get((lead.id, "whatsapp"), brain.Facts())
    if not any(one.id == message.id and one.changed for one in found.waiting):
        return
    why = rules.for_a_person(message.body)
    if why in brain.STAYS:
        gate.stays(db, lead, "whatsapp", why, now=now)
    await notices.changed(db, lead, "whatsapp", why, now=now)


async def _take_back(
    db: AsyncSession, lead: Lead, rows: list[LeadAiReply], *, now: datetime
) -> None:
    if not rows:
        return
    for row in rows:
        row.draft = None
        if row.mode == "suggest":
            # Another one is prepared for the new words (``service.prepare_drafts``). What went
            # along with this one, a thing or buttons, goes with it.
            row.sample = None
            row.outcome, row.reason, row.settled_at = "failed", SUPERSEDED, now
    await db.flush()
    newest = (await gate.turn(db, lead, "whatsapp", now)).newest_id
    for row in rows:
        if row.mode != "auto" or row.reason in brain.STAYS:
            continue  # what was a complaint stays with people
        undecided = row.settled_at is None and row.outcome in OPEN
        if row.message_id != newest:
            if undecided:
                row.outcome, row.reason, row.settled_at = "failed", SUPERSEDED, now
            continue
        # The older question is the newest one again, or a stop was no stop.
        if undecided or row.reason == SUPERSEDED or row.outcome == "opted_out":
            await _decide_again(db, lead, row, now=now)


async def _decide_again(db: AsyncSession, lead: Lead, row: LeadAiReply, *, now: datetime) -> None:
    asked = row.outcome in ("queued", "waiting")
    outcome, reason = (row.outcome, row.reason) if asked else ("queued", None)
    row.outcome, row.reason, row.settled_at = "queued", None, None
    await db.flush()
    message = await db.get(LeadWhatsAppMessage, row.message_id)
    if message is not None and rules.opt_out(message.body):
        row.outcome, row.reason = "opted_out", "opt_out"
        return
    why = await gate.closed(db, lead, "whatsapp", now)
    if why is None:
        row.outcome, row.reason = outcome, reason  # the model may be at it (``cli._changed``)
    elif why == "person_turn":
        # Asked for again when that person gives the chat back (``gate.ask_again``).
        row.outcome, row.reason, row.settled_at = "failed", why, now
    else:
        row.outcome, row.reason = "handoff", why
