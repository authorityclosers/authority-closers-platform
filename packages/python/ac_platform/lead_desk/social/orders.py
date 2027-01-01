"""Instagram orders reuse the unique per-inbound AI reply and its erasure policy."""

from __future__ import annotations

from datetime import datetime, timedelta
from html import escape
from typing import Any, Literal
from uuid import UUID, uuid4

from pydantic import Field, ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from ac_platform.audit.service import AuditRepository
from ac_platform.lead_desk.ai_replies import gate, rules, service
from ac_platform.lead_desk.models import (
    Lead,
    LeadAiReply,
    LeadDeskSettings,
    LeadSocialAccount,
    LeadSocialMessage,
)
from ac_platform.lead_desk.social import graph, inbox, shop
from ac_platform.lead_desk.store import DeskError, LeadDesk

IG = "instagram"
ORDER = "ig_order"
REMINDED = "ig_reminded"
PAID = "ig_paid"
CLOSED = "ig_closed"
ORDER_STATES = (ORDER, REMINDED, PAID, CLOSED)
ANSWER = "ig_answer"
SENT = ("sent", "delivered", "read")
Message = LeadSocialMessage


def owner(desk: LeadDesk) -> None:
    if not desk.viewer.can_delete:
        raise DeskError(403, "Only an owner or admin can manage the shop.")


def read(config: dict[str, Any]) -> shop.Shop | None:
    if not config.get(shop.KEY):
        return None
    try:
        return shop.Shop.model_validate(config[shop.KEY])
    except ValidationError:
        return None


async def save(desk: LeadDesk, command: shop.Setup, origin: str) -> None:
    owner(desk)
    row = await desk.settings_for_edit()
    fresh = not row.config and command.revision == 0 and row.revision == 1
    if not fresh and row.revision != command.revision:
        raise DeskError(409, "Reload the shop before changing it.")
    if command.enabled:
        for account_id in {item.account for item in command.items}:
            account = await inbox.account(desk.db, desk.tenant_id, account_id)
            if not inbox.account_config(account)[IG]:
                raise DeskError(409, "Connect Instagram first.")
    saved = shop.Shop.model_validate(
        {
            **command.model_dump(exclude={"revision"}),
            "origin": origin,
            "since": desk.now,
            "version": uuid4(),
        }
    )
    row.config = {**(row.config or {}), shop.KEY: saved.model_dump(mode="json")}
    row.revision += 1
    row.updated_at, row.updated_by_person_id = desk.now, desk.viewer.person_id
    await AuditRepository(desk.db).append(
        tenant_id=desk.tenant_id,
        actor_person_id=desk.viewer.person_id,
        actor_type="person",
        action="lead_desk.instagram.shop_saved",
        resource_type="lead_desk_settings",
        resource_id=desk.tenant_id,
        payload={"enabled": saved.enabled, "revision": row.revision},
        now=desk.now,
    )
    await desk.db.flush()


async def active(db: AsyncSession, tenant: UUID) -> shop.Shop | None:
    settings = await db.get(LeadDeskSettings, tenant)
    saved = read(settings.config or {}) if settings else None
    return saved if saved and saved.enabled else None


async def managed(db: AsyncSession, tenant: UUID, account: UUID | None) -> bool:
    saved = await active(db, tenant)
    return bool(saved and any(i.account == account for i in saved.items))


def eligible(lead: Lead) -> bool:
    return not (lead.test_data or lead.binned_at or lead.archived_at or lead.merged_into_id)


async def connected(db: AsyncSession, tenant: UUID, account_id: UUID) -> bool:
    page = await db.get(LeadSocialAccount, account_id)
    return bool(
        page
        and page.tenant_id == tenant
        and page.status == "active"
        and inbox.account_config(page)[IG]
    )


async def source(db: AsyncSession, incoming: Message, since: datetime) -> Message | None:
    """Follow Meta's private-reply recipient, which can differ from the commenter.
    Never guess between reels, even if only one has a configured product."""
    reply = aliased(Message)
    comments = (
        await db.scalars(
            select(Message)
            .join(reply, reply.comment_id == Message.comment_id)
            .where(
                Message.tenant_id == incoming.tenant_id,
                Message.account_id == incoming.account_id,
                Message.lead_id == incoming.lead_id,
                Message.channel == IG,
                Message.kind == "comment",
                Message.reply_state == "replied",
                Message.erased_at.is_(None),
                Message.created_at >= since,
                reply.tenant_id == incoming.tenant_id,
                reply.account_id == incoming.account_id,
                reply.channel == IG,
                reply.lead_id == incoming.lead_id,
                reply.auto == "comment_reply",
                reply.user_id == incoming.user_id,
                reply.status.in_(SENT),
                reply.erased_at.is_(None),
                reply.created_at < incoming.created_at,
                reply.created_at <= incoming.meta_time,
                reply.created_at >= incoming.created_at - timedelta(days=7),
            )
            .order_by(reply.created_at.desc())
            .limit(2)
        )
    ).all()
    if len(comments) != 1:
        return None
    return comments[0]


async def plan(
    db: AsyncSession, lead: Lead, row: LeadAiReply, ready: service.Prepared, now: datetime
) -> tuple[service.Outcome, shop.Mark | None] | None:
    """None means the existing assistant owns this channel. Fail closed inside a shop."""
    if row.channel != IG or not row.message_id or not ready.account_id:
        return None
    saved = await active(db, lead.tenant_id)
    if not saved or not any(i.account == ready.account_id for i in saved.items):
        return None
    hand = service.Outcome("handoff", "unsure")
    incoming = await db.get(Message, row.message_id)
    if (
        not eligible(lead)
        or not incoming
        or incoming.tenant_id != lead.tenant_id
        or incoming.lead_id != lead.id
        or incoming.channel != IG
        or incoming.account_id != ready.account_id
        or incoming.direction != "in"
        or incoming.kind != "text"
        or incoming.erased_at
        or not incoming.meta_time
        or incoming.meta_time > now
        or not graph.window_open(incoming.meta_time, now)
        or not await connected(db, lead.tenant_id, ready.account_id)
    ):
        return hand, None
    comment = await source(db, incoming, saved.since)
    item = saved.find(ready.account_id, comment.post_id) if comment else None
    if not comment or not item:
        return hand, None
    said = incoming.body or ""
    answer = shop.answer(item, said, saved.link(row.id), ready.settings)
    # A bare yes accepts only our immediately preceding offer of this exact link.
    previous = await db.scalar(
        select(Message)
        .where(
            Message.tenant_id == lead.tenant_id,
            Message.lead_id == lead.id,
            Message.channel == IG,
            Message.account_id == incoming.account_id,
            Message.kind != "comment",
            Message.created_at < incoming.created_at,
        )
        .order_by(Message.created_at.desc())
        .limit(1)
    )
    if previous and previous.user_id != incoming.user_id:
        return hand, None
    if (
        previous
        and previous.auto == "ai_reply"
        and said.casefold().strip(" ?!.।") in {"yes", "yes please", "haan", "ji", "हो", "हो पाठवा"}
    ):
        prior = await db.scalar(
            select(LeadAiReply).where(
                LeadAiReply.tenant_id == lead.tenant_id,
                LeadAiReply.lead_id == lead.id,
                LeadAiReply.sent_message_id == previous.id,
                LeadAiReply.outcome == "sent",
                LeadAiReply.reason == ANSWER,
            )
        )
        mark = shop.Mark.read(prior.sample) if prior else None
        if mark and prior and mark.ig == comment.id and mark.version == saved.version:
            if (prior.draft or "").endswith(shop.LINK_ASK):
                request = {"hi": "link bhejo", "mr": "लिंक पाठवा", "en": "send link"}
                answer = shop.answer(
                    item, request[mark.language], saved.link(row.id), ready.settings
                )
            elif (prior.draft or "").endswith(shop.PERSON_ASK):
                answer = shop.Answer(handoff="human")
            else:
                answer = shop.Answer(handoff="unsure")
    mark = shop.Mark(
        ig=comment.id,
        version=saved.version,
        language=answer.language,
        order=answer.order,
        rupees=item.rupees,
    )
    if answer.stop:
        return service.Outcome("opted_out", "opt_out"), mark
    if answer.handoff:
        return service.Outcome("handoff", answer.handoff), mark
    # Don't miss the first half of a burst ("not that book" then "link").
    if previous and previous.direction == "in":
        return hand, mark
    if answer.order and await db.scalar(
        select(LeadAiReply.id)
        .where(
            LeadAiReply.tenant_id == lead.tenant_id,
            LeadAiReply.lead_id == lead.id,
            LeadAiReply.channel == IG,
            LeadAiReply.reason.in_(ORDER_STATES),
            LeadAiReply.id != row.id,
            LeadAiReply.created_at >= now - timedelta(days=7),
            LeadAiReply.outcome.in_(("drafted", "sent")),
        )
        .limit(1)
    ):
        return hand, None
    return service.Outcome("drafted", ORDER if answer.order else ANSWER, answer.words), mark


async def valid(
    db: AsyncSession, lead: Lead, row: LeadAiReply, ready: service.Prepared, now: datetime
) -> bool:
    if row.reason not in (ORDER, ANSWER):
        # Older drafts and AI comeback turns may predate shop activation.
        return not await managed(db, lead.tenant_id, ready.account_id)
    proposed = await plan(db, lead, row, ready, now)
    if proposed is None:
        return False
    outcome, mark = proposed
    return (
        outcome.outcome == "drafted"
        and outcome.draft == row.draft
        and mark is not None
        and mark == shop.Mark.read(row.sample)
    )


class Receipt(shop.Form):
    amount_rupees: int = Field(strict=True, ge=1)
    verified: Literal[True]


async def confirm(desk: LeadDesk, order: UUID, receipt: Receipt) -> None:
    """An authorised person's reconciliation, never a buyer's claim or a GET."""
    owner(desk)
    row = await desk.db.scalar(
        select(LeadAiReply)
        .where(
            LeadAiReply.id == order,
            LeadAiReply.tenant_id == desk.tenant_id,
            LeadAiReply.reason.in_(ORDER_STATES),
            LeadAiReply.outcome == "sent",
            LeadAiReply.channel == IG,
            LeadAiReply.erased_at.is_(None),
        )
        .with_for_update()
    )
    mark = shop.Mark.read(row.sample) if row else None
    if not row or not mark or not mark.order or not row.sent_message_id or not mark.tapped:
        raise DeskError(404, "No matching checkout here.")
    if receipt.amount_rupees != mark.rupees:
        raise DeskError(409, "The receipt amount differs from this order.")
    if mark.paid:
        return
    row.reason = PAID
    mark.paid = True
    row.sample = mark.model_dump_json()
    await AuditRepository(desk.db).append(
        tenant_id=desk.tenant_id,
        actor_person_id=desk.viewer.person_id,
        actor_type="person",
        action="lead_desk.instagram.payment_verified",
        resource_type="lead_desk_ai_reply",
        resource_id=row.id,
        payload={"amount_rupees": mark.rupees},
        now=desk.now,
    )


async def checkout(db: AsyncSession, order: UUID, now: datetime, *, tap: bool) -> shop.Item | None:
    row = await db.get(LeadAiReply, order, with_for_update=tap)
    if (
        not row
        or row.channel != IG
        or row.mode != "auto"
        or row.reason not in (ORDER, REMINDED)
        or row.erased_at
        or row.outcome != "sent"
        or not row.sent_message_id
        or not row.lead_id
        or row.created_at < now - timedelta(days=7)
    ):
        return None
    mark = shop.Mark.read(row.sample)
    saved = await active(db, row.tenant_id)
    if not mark or not mark.order or mark.paid or not saved or saved.version != mark.version:
        return None
    comment = await db.get(Message, mark.ig)
    lead = await db.get(Lead, row.lead_id)
    if (
        not comment
        or comment.tenant_id != row.tenant_id
        or comment.lead_id != row.lead_id
        or comment.erased_at
        or not lead
        or not eligible(lead)
        or lead.tenant_id != row.tenant_id
        or not await connected(db, row.tenant_id, comment.account_id)
    ):
        return None
    item = saved.find(comment.account_id, comment.post_id)
    if not item or item.rupees != mark.rupees:
        return None
    if tap and not mark.tapped:
        mark.tapped = True
        row.sample = mark.model_dump_json()
    return item


def page(item: shop.Item) -> str:
    """Preview crawlers don't count as buyers. No cookies, scripts or customer data."""
    return f"""<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Check your order</title>
<style>
:root {{color-scheme:light dark;font:112%/1.5 system-ui}}
body {{margin:auto;max-width:26rem;padding:0 1.2rem;overflow-wrap:anywhere}}
main {{display:flex;flex-direction:column;min-height:92svh}}
h1 {{font-size:1.65rem;line-height:1.22;margin:0}}
form {{margin-top:auto;padding:2rem 0 1rem}}
button {{font:inherit;font-weight:650;background:#096445;color:white;width:100%;
border:0;border-radius:.7rem;padding:1rem}}
</style><main><p>Check your order</p><h1>{escape(item.name)}</h1>
<p><strong>₹{item.rupees:,}</strong><br>{escape(item.delivery)}</p>
<form method="post"><p>You’ll finish your order at <b>{escape(item.checkout.host or "")}</b>.</p>
<button>Open shop checkout →</button></form></main></html>"""


class Funnel(shop.Form):
    account: UUID
    reel: str
    asked: int = 0
    opened: int = 0
    answered: int = 0
    tapped: int = 0
    paid: int = 0


async def report(desk: LeadDesk, days: int) -> list[Funnel]:
    """One source comment per count. A read receipt is never inferred from a DM."""
    owner(desk)
    since = desk.now - timedelta(days=days)
    reply = aliased(Message)
    rows = await desk.db.execute(
        select(Message.id, Message.account_id, Message.post_id, reply.status)
        .outerjoin(
            reply,
            (reply.comment_id == Message.comment_id)
            & (reply.account_id == Message.account_id)
            & (reply.tenant_id == desk.tenant_id)
            & (reply.channel == IG)
            & (reply.auto == "comment_reply"),
        )
        .where(
            Message.tenant_id == desk.tenant_id,
            Message.kind == "comment",
            Message.channel == IG,
            Message.created_at >= since,
            Message.erased_at.is_(None),
            Message.post_id.is_not(None),
        )
    )
    counts: dict[tuple[UUID, str], Funnel] = {}
    by_comment: dict[UUID, Funnel] = {}
    for source_id, account_id, reel, status in rows:
        total = counts.setdefault((account_id, reel), Funnel(account=account_id, reel=reel))
        by_comment[source_id] = total
        total.asked += 1
        total.opened += status == "read"
    seen: set[UUID] = set()
    for sample in await desk.db.scalars(
        select(LeadAiReply.sample).where(
            LeadAiReply.tenant_id == desk.tenant_id,
            LeadAiReply.channel == IG,
            LeadAiReply.mode == "auto",
            LeadAiReply.created_at >= since,
            LeadAiReply.erased_at.is_(None),
            LeadAiReply.sample.is_not(None),
        )
    ):
        mark = shop.Mark.read(sample)
        if mark and mark.ig in by_comment:
            total = by_comment[mark.ig]
            total.answered += mark.ig not in seen
            seen.add(mark.ig)
            total.tapped += mark.tapped
            total.paid += mark.paid
    return list(counts.values())


async def due(
    db: AsyncSession, row: LeadAiReply, lead: Lead, mark: shop.Mark, now: datetime
) -> Message | None:
    """Recheck the buyer, their clock, the item and the latest turn under locks."""
    if not row.message_id or not row.sent_message_id or not eligible(lead):
        return None
    current = await db.get(LeadDeskSettings, row.tenant_id)
    config = current.config if current else {}
    saved = read(config)
    policy = rules.read(config)
    if (
        not saved
        or not saved.enabled
        or saved.version != mark.version
        or policy.mode != "auto"
        or IG not in policy.channels
        or not policy.has_profile
        or not policy.quote_prices
        or lead.tenant_id != row.tenant_id
    ):
        return None
    incoming = await db.get(Message, row.message_id)
    sent = await db.get(Message, row.sent_message_id)
    if (
        not incoming
        or not sent
        or sent.status not in SENT
        or not incoming.meta_time
        or incoming.meta_time > now
        or not graph.window_open(incoming.meta_time, now)
        or sent.user_id != incoming.user_id
        or sent.account_id != incoming.account_id
        or any(
            m.erased_at or m.lead_id != lead.id or m.tenant_id != lead.tenant_id or m.channel != IG
            for m in (incoming, sent)
        )
        or not await connected(db, row.tenant_id, incoming.account_id)
    ):
        return None
    latest = await db.scalar(
        select(Message)
        .where(
            Message.tenant_id == row.tenant_id,
            Message.lead_id == lead.id,
            Message.channel == IG,
        )
        .order_by(Message.created_at.desc())
        .limit(1)
    )
    if not latest or latest.id != (mark.reminder_id or row.sent_message_id):
        return None
    if not (await gate.turn(db, lead, IG, now)).ai_may:
        return None
    if await gate.closed(db, lead, IG, now) or await gate.standing(db, lead, IG):
        return None
    return incoming
