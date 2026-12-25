"""Somebody in the company hears it, once, when an automatic answer can't go or a person must
take over: a line in the app's bell.

The lead's seller is told, or, for a lead without one (or whose seller left), everybody who
manages the leads. One line a day for each lead, channel and sort of news, in plain words and
never with an amount. The lines are stored under a kind the table knows and named by their
dedupe key (as ``task_given``); they show only in their own workspace.
"""

from __future__ import annotations

from collections.abc import Collection
from datetime import datetime, timedelta
from typing import Final
from uuid import UUID, uuid4

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk import bell
from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk.models import Lead, LeadAiReply
from ac_platform.product_updates.models import Notification
from ac_platform.tenancy.models import Membership

KIND: Final = "ai_reply"
STORED_KIND: Final = "invite_received"
DEDUPE: Final = "ai-reply:"
SETTINGS_URL: Final = "/settings/ai-replies"
LOOK_BACK: Final = timedelta(hours=1)
# Nothing went wrong for these: somebody answered, a newer message came, the lead left.
# "complaint" and "human" fail only where a person already has the chat (runner.claim).
QUIET: Final[tuple[str, ...]] = (
    "answered",
    "superseded",
    "lead_gone",
    "person_turn",
    "complaint",
    "human",
)

WORDS: Final[dict[str, str]] = {
    "human": "They asked for a person.",
    "complaint": "It sounds like a complaint. AI stays silent until you give the chat back.",
    "payment": "They wrote about a payment. Please check it and answer.",
    "price": "They asked about price. Ask for the AI's draft, check it and send it.",
    "discount": "They want a better price.",
    "opt_out": "They asked to stop messages and wrote again. Only you can answer.",
    "not_interested": "They said they don't need this. Nothing automatic goes to them now.",
    "not_text": "They sent something other than words.",
    "repeated": "They sent the same words three times. Please have a look.",
    "budget": "AI has reached its limit for now. Please answer them yourself.",
    "chat_cap": "AI wrote enough in this chat today. Please go on yourself.",
    "late": "Their message waited too long for AI. Please answer them yourself.",
    "child": "They may be under eighteen. Please answer them yourself.",
    "private": "They wrote about health or the law. Please answer them yourself.",
    "papers": "They wrote about ID papers. Please answer them yourself.",
    "switched": "AI answers were switched off while they waited. The draft is in the chat.",
    "order": "They sent an order. Please answer them yourself.",
    "form": "They filled in a form. Please answer them yourself.",
    "no_number": "WhatsApp hides this number. Add their phone number to reply.",
}
# Told even when another line about this lead went out today.
BY_ITSELF: Final[tuple[str, ...]] = ("complaint", "human", "payment")
UNSURE: Final = "AI wasn't sure of the answer. Please answer them yourself."
NOT_SENT: Final = "The AI's answer didn't go. Please answer them yourself."
CONFIRM: Final = "They asked for a time. AI answered; please confirm the time with them."
PROMISED: Final = "AI told them somebody will do something for them. Read it and do it."
NO_PROFILE: Final = "Your business profile is empty. Add it, and AI can answer your leads."


async def _people(db: AsyncSession, tenant_id: UUID, owner: UUID | None) -> Collection[UUID]:
    there = (
        await db.execute(
            select(Membership.person_id, Membership.role).where(
                Membership.tenant_id == tenant_id,
                Membership.status == "active",
                Membership.ended_at.is_(None),
            )
        )
    ).tuples()
    roles = dict(there.all())
    if owner is not None and owner in roles:
        return [owner]
    return [person for person, role in roles.items() if role in bell.WAITING_HEAR]


async def _add(
    db: AsyncSession,
    people: Collection[UUID],
    tenant_id: UUID,
    *,
    key: str,
    title: str,
    body: str,
    href: str,
    now: datetime,
) -> int:
    if not people:
        return 0
    added = await db.execute(
        insert(Notification)
        .values(
            [
                {
                    "id": uuid4(),
                    "person_id": person,
                    "tenant_id": tenant_id,
                    "kind": STORED_KIND,
                    "dedupe_key": key[:128],
                    "title": title[:200],
                    "body": body,
                    "href": href,
                    "urgent": True,
                    "created_at": now,
                }
                for person in people
            ]
        )
        .on_conflict_do_nothing(index_elements=["person_id", "dedupe_key"])
        .returning(Notification.id)
    )
    return len(added.all())


async def tell(
    db: AsyncSession, lead: Lead, row: LeadAiReply, *, sort: str, body: str, now: datetime
) -> int:
    """One line about this lead for its seller, or for the people who manage the leads."""
    day = row.created_at.astimezone(work_hours.IST).date().isoformat()
    return await _add(
        db,
        await _people(db, lead.tenant_id, lead.owner_person_id),
        lead.tenant_id,
        key=f"{DEDUPE}{lead.id}:{row.channel}:{sort}:{day}",
        title=f"{lead.name[:120]} needs you",
        body=body,
        href=bell.link(lead.id),
        now=now,
    )


async def handed_over(db: AsyncSession, lead: Lead, row: LeadAiReply, now: datetime) -> int:
    why = row.reason or ""
    sort = why if why in BY_ITSELF else "handoff"
    return await tell(db, lead, row, sort=sort, body=WORDS.get(why, UNSURE), now=now)


async def confirm_time(db: AsyncSession, lead: Lead, row: LeadAiReply, now: datetime) -> int:
    return await tell(db, lead, row, sort="time", body=CONFIRM, now=now)


async def promised(db: AsyncSession, lead: Lead, row: LeadAiReply, now: datetime) -> int:
    return await tell(db, lead, row, sort="promise", body=PROMISED, now=now)


async def failures(db: AsyncSession, now: datetime) -> int:
    """Automatic answers that didn't go in the last hour, whatever stopped them."""
    told = 0
    rows = (
        await db.scalars(
            select(LeadAiReply)
            .where(
                LeadAiReply.mode == "auto",
                LeadAiReply.outcome.in_(("failed", "paused")),
                func.coalesce(LeadAiReply.reason, "").not_in(QUIET),
                LeadAiReply.created_at >= now - LOOK_BACK,
                LeadAiReply.lead_id.is_not(None),
            )
            .order_by(LeadAiReply.created_at)
            .limit(200)
        )
    ).all()
    for row in rows:
        lead = await db.get(Lead, row.lead_id)
        if lead is not None:
            told += await tell(db, lead, row, sort="failed", body=NOT_SENT, now=now)
    return told


async def no_profile(db: AsyncSession, tenant_id: UUID, now: datetime) -> int:
    """AI answers are on and leads wait, but the company wrote nothing about itself: said
    once a week."""
    year, week, _ = now.astimezone(work_hours.IST).isocalendar()
    return await _add(
        db,
        await _people(db, tenant_id, None),
        tenant_id,
        key=f"{DEDUPE}profile:{tenant_id}:{year}-{week:02d}",
        title="AI can't answer your leads yet",
        body=NO_PROFILE,
        href=SETTINGS_URL,
        now=now,
    )
