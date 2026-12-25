"""The AI replies loop inside the API, every 10 seconds, while Admin has them switched on.

The API never asks a model (it holds no model key). Each tick it:

1. claims each new message from a lead of an organisation in auto mode that nobody (and
   no other automation) has answered: one audit row per message. What the rules settle
   without a model is settled here (a stop, a hand-off); the rest is queued for the AI
   replies runner (``ai_replies.cli``), which asks the model Admin chose;
2. acts on what the runner decided for automatic replies: a draft is sent through the
   channel's own send (``auto="ai_reply"``) unless someone answered meanwhile or a newer
   message came, a hand-off alerts the lead's seller and tells the buyer in one fixed line
   that a person will write, a stop is recorded;
3. clears the drafts of leads that left Lead Desk.

One claimer at a time across API processes (advisory lock 1802/1270).
"""

from __future__ import annotations

import asyncio
import logging
import re
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager, suppress
from datetime import UTC, datetime, timedelta
from typing import Any, Final
from uuid import UUID, uuid4

import httpx
from fastapi import FastAPI
from sqlalchemy import select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.lead_desk import outbound
from ac_platform.lead_desk.ai_replies import (
    admin_settings,
    brain,
    gate,
    holding,
    intent,
    notices,
    rules,
    service,
)
from ac_platform.lead_desk.models import (
    Lead,
    LeadAiReply,
    LeadSocialAccount,
    LeadSocialMessage,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer

log = logging.getLogger(__name__)

_TICK = 10
_LOCK = (1802, 1270)  # one claimer across API processes and slots
SETTLE_BATCH: Final[int] = 20
SETTLE_LOOK: Final[int] = 300
# What ``settle`` acts on. Anything else is still with the runner, or done.
DECIDED: Final[tuple[str, ...]] = ("drafted", "handoff", "opted_out")
# Older than this, an automatic reply or a hand-off alert helps nobody (Meta's window
# is 24 hours): such a row is closed without acting.
LATE: Final[timedelta] = timedelta(days=1)


async def _locked(db: AsyncSession) -> bool:
    return bool(
        await db.scalar(
            text("SELECT pg_try_advisory_xact_lock(:a, :b)"), {"a": _LOCK[0], "b": _LOCK[1]}
        )
    )


async def claim(db: AsyncSession, *, now: datetime) -> int:
    """Waiting messages, each claimed by its audit row: settled by the rules, or queued."""
    claimed = 0
    late = await service.missed(db, now=now)
    for item in [*late, *await service.waiting(db, now=now)]:
        if await _fixed_text_answers(db, item, now=now):
            continue
        reply_id = uuid4()
        made = await db.execute(
            insert(LeadAiReply)
            .values(
                id=reply_id,
                tenant_id=item.tenant_id,
                lead_id=item.lead_id,
                channel=item.channel,
                message_id=item.message_id,
                mode="auto",
                outcome="queued",
                reason=None,
                created_at=now,
            )
            .on_conflict_do_nothing(
                index_elements=["channel", "message_id"],
                index_where=text("mode = 'auto' AND message_id IS NOT NULL"),
            )
            .returning(LeadAiReply.id)
        )
        if made.first() is None:
            continue
        claimed += 1
        row = await db.get(LeadAiReply, reply_id)
        lead = await db.get(Lead, item.lead_id)
        if row is None or lead is None:
            continue
        ready = await service.prepare(db, lead, item.channel, account_id=item.account_id, now=now)
        ready.auto = True
        settled = service.decide(ready)
        if ready.last_in_id != item.message_id:
            # They wrote again at once: what this message itself asks of a person still counts.
            settled = await _own_words(db, item) or settled
        if settled is None or not (ready.stopped or rules.opt_out(ready.last_in_text)):
            thanks = settled is not None and settled.reason == brain.THANKS
            why = await gate.closed(db, lead, item.channel, now)
            if why == "person_turn":
                # That person has the chat: nothing to alert, and AI stays silent. What only a
                # person may answer is kept with it: the chat then stays with people.
                only = settled.reason if settled is not None else None
                row.outcome, row.settled_at = "failed", now
                row.reason = only if only in brain.STAYS else why
                continue
            if thanks:
                pass  # nothing to answer, so nobody is called
            elif why is not None:
                settled = service.Outcome("handoff", why)
            elif item in late and (settled is None or settled.reason not in notices.BY_ITSELF):
                settled = service.Outcome("handoff", "late")
        if settled is not None:
            service.apply(row, ready, settled, now=now)
    return claimed


async def _own_words(db: AsyncSession, item: service.Waiting) -> service.Outcome | None:
    """A complaint, a wish for a person or a payment, with a newer message right behind it."""
    table: Any = LeadWhatsAppMessage if item.channel == "whatsapp" else LeadSocialMessage
    message = await db.get(table, item.message_id)
    why = rules.for_a_person(message.body if message is not None else None)
    return service.Outcome("handoff", why) if why is not None else None


async def _fixed_text_answers(db: AsyncSession, item: service.Waiting, *, now: datetime) -> bool:
    """Only a hello, which the first reply or the after-hours text answers (or did)."""
    table: Any = LeadWhatsAppMessage if item.channel == "whatsapp" else LeadSocialMessage
    message = await db.get(table, item.message_id)
    if message is None or not gate.greeting(message.body):
        return False
    if await gate.question_before(db, item.channel, message.id):
        return False
    if item.behind:
        return True
    lead = await db.get(Lead, item.lead_id)
    return lead is not None and await gate.fixed_has(db, lead, item.channel, message.id, now)


# Called with the message's id (WhatsApp; None on the other channels) before it leaves.
OnItsWay = Callable[[UUID | None], Awaitable[None]]


async def send_on_channel(
    db: AsyncSession,
    client: httpx.AsyncClient,
    lead: Lead,
    channel: str,
    account_id: UUID | None,
    words: str,
    *,
    now: datetime,
    before: OnItsWay,
) -> Any:
    """Send through the channel's own rules, marked as an AI reply. ``before`` is called with
    the message's id right before Meta is asked, to put it on record: a restart in that moment
    never sends it a second time."""
    if channel == "whatsapp":
        from ac_platform.lead_desk.whatsapp import cloud
        from ac_platform.lead_desk.whatsapp import inbox as wa_inbox

        cfg = cloud.config()
        rows = await wa_inbox.numbers(db, lead.tenant_id)
        if cfg is None or not rows:
            raise DeskError(409, "WhatsApp isn't connected.")
        desk = LeadDesk(
            db,
            Viewer(
                person_id=rows[0].connected_by_person_id,
                tenant_id=lead.tenant_id,
                role="system",
                name="AI replies",
            ),
            now=now,
        )
        return await wa_inbox.send(
            desk,
            cfg,
            cloud.Cloud(cfg, client, timeout=8),
            lead.id,
            command_id=uuid4(),
            number_id=None,
            body=words,
            template=None,
            language=None,
            values=[],
            auto="ai_reply",
            before=lambda message: before(message.id),
        )
    from ac_platform.lead_desk.social import graph
    from ac_platform.lead_desk.social import inbox as social_inbox

    social_cfg = graph.config()
    account = await db.get(LeadSocialAccount, account_id) if account_id else None
    if social_cfg is None or account is None or account.status != "active":
        raise DeskError(409, "That Page isn't connected.")
    desk = LeadDesk(
        db,
        Viewer(
            person_id=account.connected_by_person_id,
            tenant_id=lead.tenant_id,
            role="system",
            name="AI replies",
        ),
        now=now,
    )
    return await social_inbox.send(
        desk,
        social_cfg,
        graph.Graph(social_cfg, client, timeout=8),
        lead.id,
        command_id=uuid4(),
        channel=channel,
        account_id=account.id,
        body=words,
        auto="ai_reply",
        before=lambda: before(None),
    )


async def settle(
    sessions: async_sessionmaker[AsyncSession],
    client: httpx.AsyncClient,
    *,
    now: datetime,
) -> dict[str, int]:
    """Act on automatic replies the rules or the runner decided: send, alert or stop. One that
    waits for its time, or for somebody who types, never takes the place of those behind it."""
    out = {"sent": 0, "handoff": 0, "stopped": 0, "failed": 0}
    async with sessions() as db:
        pending = list(
            (
                await db.scalars(
                    select(LeadAiReply.id)
                    .where(
                        LeadAiReply.mode == "auto",
                        LeadAiReply.settled_at.is_(None),
                        LeadAiReply.outcome.in_(DECIDED),
                    )
                    .order_by(LeadAiReply.created_at)
                    .limit(SETTLE_LOOK)
                )
            ).all()
        )
    acted = 0
    for reply_id in pending:
        if acted >= SETTLE_BATCH:
            break
        # Not one transaction: what is sent is on record before it leaves (``_send``).
        async with sessions() as db:
            acted += await _settle_one(db, client, reply_id, out, now=now)
            await db.commit()
    return out


async def _settle_one(
    db: AsyncSession,
    client: httpx.AsyncClient,
    reply_id: UUID,
    out: dict[str, int],
    *,
    now: datetime,
) -> bool:
    """One decided reply; False: not its time yet, or somebody else had it. The caller
    commits."""
    row = await db.get(LeadAiReply, reply_id, with_for_update=True)
    if row is None or row.settled_at is not None or row.outcome not in DECIDED:
        return False  # asked again since it was listed: they changed their words
    lead = None
    if row.lead_id is not None:
        # Somebody's own message is on its way there (``gate.hold``): this one looks again.
        lead = await db.get(Lead, row.lead_id, with_for_update={"skip_locked": True})
        if lead is None and await db.scalar(select(Lead.id).where(Lead.id == row.lead_id)):
            return False
    if lead is not None and row.outcome == "drafted" and await _not_yet(db, lead, row, now):
        return False
    row.settled_at = now
    if row.created_at < now - LATE:
        if row.outcome == "drafted":
            row.outcome, row.reason, row.draft = "failed", "late", None
        out["failed"] += 1
        return True
    if lead is None:
        row.outcome, row.reason, row.draft = "failed", "lead_gone", None
        out["failed"] += 1
        return True
    if row.outcome == "drafted" and row.created_at < now - service.AUTO_WITHIN:
        # Too late to go by itself: a person has the draft.
        row.outcome, row.reason = "handoff", "late"
    if (row.outcome, row.reason) in service.TOO_LATE and await service.answered_since(db, row):
        # Somebody wrote to them while the answer waited: nobody is called.
        row.outcome, row.reason, row.draft = "failed", "answered", None
        out["failed"] += 1
        return True
    if row.outcome == "drafted":
        came = await _send(db, client, lead, row, now=now)
        out[came] += came != "handoff"  # a hand-over is counted just below
    if row.outcome == "sent" and row.reason == "time":
        # The phone hears it as the chat that still needs a person (chat_push).
        await notices.confirm_time(db, lead, row, now)
    elif row.outcome == "sent" and row.reason == "promise":
        await notices.promised(db, lead, row, now)
    elif row.outcome in ("sent", "failed") or row.reason == brain.THANKS:
        pass
    elif row.outcome == "handoff":
        # The phone hears it once, as the chat that needs a person (chat_push).
        await notices.handed_over(db, lead, row, now)
        await _tell_them(db, client, lead, row, now=now)
        out["handoff"] += 1
    else:
        await service.record_stop(service.system_desk(db, lead, now), lead, row.channel)
        out["stopped"] += 1
    return True


async def _not_yet(db: AsyncSession, lead: Lead, row: LeadAiReply, now: datetime) -> bool:
    """The answer is ready before its time: a person still has the chat for a moment, or types
    in it now. It is asked again at the next look, and never goes later than ten minutes."""
    if row.created_at < now - service.AUTO_WITHIN:
        return False
    turn = await gate.turn(db, lead, row.channel, now)
    if turn.newest_id != row.message_id:
        return False
    if turn.writing is not None:
        return True
    # Asked for ahead of its time (service.come_back), and nobody took the chat since.
    before = turn.since is None or turn.since < row.created_at
    return turn.state == "person" and turn.back_at is not None and before


async def _wants_time(db: AsyncSession, row: LeadAiReply) -> bool:
    """They asked for a call or a visit: the AI answered kindly, a person confirms the time."""
    table: Any = LeadWhatsAppMessage if row.channel == "whatsapp" else LeadSocialMessage
    message = await db.get(table, row.message_id) if row.message_id else None
    return message is not None and rules.wants_time(message.body)


async def _send(
    db: AsyncSession, client: httpx.AsyncClient, lead: Lead, row: LeadAiReply, *, now: datetime
) -> str:
    """Send one drafted automatic reply, unless it no longer fits the conversation."""
    ready = await service.prepare_row(db, row, now=now)
    late = "lead_gone" if ready is None else service.gone_by(row, ready)
    if late is None and ready is not None:
        if ready.settings.mode != "auto" or row.channel not in ready.settings.channels:
            # The company switched its automatic answers off since: a person has the draft.
            row.outcome, row.reason = "handoff", "switched"
            return "handoff"
        late = await gate.closed(db, lead, row.channel, now)
        if late not in (None, "person_turn"):
            # A stop, a no or the chat's day limit since it was written: a person answers.
            # What a person may still send stays as a draft.
            kept = row.draft if late in brain.ONLY_A_PERSON else None
            row.outcome, row.reason, row.draft = "handoff", late, kept
            return "handoff"
        if late is None and (await gate.turn(db, lead, row.channel, now)).newest_id is None:
            late = "answered"  # somebody marked it: no reply needed
    if late is not None or ready is None or not row.draft:
        row.outcome, row.reason, row.draft = "failed", late or "failed", None
        return "failed"
    # An answer that leaves something to a person says what.
    owes = (
        "time" if await _wants_time(db, row) else "promise" if intent.promises(row.draft) else None
    )

    async def on_its_way(message_id: UUID | None) -> None:
        row.outcome, row.reason, row.sent_message_id = "sent", owes, message_id
        await db.commit()

    try:
        words = await _signed(db, lead, ready, row.draft, now)
        message = await send_on_channel(
            db, client, lead, row.channel, ready.account_id, words, now=now, before=on_its_way
        )
    except DeskError as error:
        log.info("ai reply not sent: channel=%s status=%d", row.channel, error.status)
        row.outcome, row.reason, row.sent_message_id = "failed", "window", None
        return "failed"
    if getattr(message, "status", None) != "sent":
        row.outcome, row.reason, row.sent_message_id = "failed", "failed", None
        return "failed"
    row.outcome, row.reason, row.sent_message_id = "sent", owes, message.id
    return "sent"


# In one chat the AI says at most once in this time that a person will write.
TOLD_EVERY: Final[timedelta] = timedelta(hours=12)
# Who writes is said again in a chat the AI was silent in for this long.
SIGNED_EVERY: Final[timedelta] = timedelta(days=30)


async def _signed(
    db: AsyncSession, lead: Lead, ready: service.Prepared, words: str, now: datetime
) -> str:
    """The first message that goes out by itself in a chat says who writes, under its words."""
    if re.search(r"(?<!\w)AI(?!\w)", words):
        return words  # they asked, and it says so itself
    table: Any = LeadWhatsAppMessage if ready.channel == "whatsapp" else LeadSocialMessage
    said = await db.scalar(
        select(table.id)
        .where(
            table.tenant_id == lead.tenant_id,
            table.lead_id == lead.id,
            *([] if ready.channel == "whatsapp" else [table.channel == ready.channel]),
            table.auto == "ai_reply",
            table.status != "failed",
            table.created_at >= now - SIGNED_EVERY,
        )
        .limit(1)
    )
    if said is not None:
        return words
    return f"{words}\n\n{holding.i_am(ready.last_in_text, ready.settings.business_name)}"


async def _answered_by_text(db: AsyncSession, lead: Lead, row: LeadAiReply) -> bool:
    """The first reply or the after-hours text went out for this message already."""
    table: Any = LeadWhatsAppMessage if row.channel == "whatsapp" else LeadSocialMessage
    message = await db.get(table, row.message_id) if row.message_id else None
    return message is not None and bool(
        await db.scalar(
            select(table.id)
            .where(
                table.tenant_id == lead.tenant_id,
                table.lead_id == lead.id,
                *([] if row.channel == "whatsapp" else [table.channel == row.channel]),
                table.auto.in_(brain.FIXED),
                table.status != "failed",
                table.created_at >= message.created_at,
            )
            .limit(1)
        )
    )


async def _tell_them(
    db: AsyncSession, client: httpx.AsyncClient, lead: Lead, row: LeadAiReply, *, now: datetime
) -> None:
    """A hand-over is never silent for the buyer: one fixed line says that a person will write,
    under every check an automatic answer has. Nothing after a stop or a no, while a person has
    the chat or types in it, for an old message, or twice in half a day."""
    if row.created_at < now - service.AUTO_WITHIN:
        return
    ready = await service.prepare_row(db, row, now=now)
    if ready is None or service.gone_by(row, ready) is not None or not ready.window_open:
        return
    if ready.settings.mode != "auto" or row.channel not in ready.settings.channels:
        return
    words = holding.told(row.reason, ready.last_in_text, ready.settings.business_name)
    if words is None or await gate.standing(db, lead, row.channel) is not None:
        return
    if (await gate.turn(db, lead, row.channel, now)).writing is not None:
        return
    if await brain.with_a_person(db, lead, row.channel, now):
        return
    if await gate.full(db, lead, row.channel, now) or await _answered_by_text(db, lead, row):
        return
    before = await db.scalar(
        select(LeadAiReply.id)
        .where(
            LeadAiReply.lead_id == lead.id,
            LeadAiReply.channel == row.channel,
            LeadAiReply.outcome == "handoff",
            LeadAiReply.sent_message_id.is_not(None),
            LeadAiReply.created_at >= now - TOLD_EVERY,
        )
        .limit(1)
    )
    if before is not None:
        return

    async def on_its_way(message_id: UUID | None) -> None:
        row.sent_message_id = message_id
        await db.commit()

    try:
        message = await send_on_channel(
            db,
            client,
            lead,
            row.channel,
            ready.account_id,
            await _signed(db, lead, ready, words, now),
            now=now,
            before=on_its_way,
        )
    except DeskError as error:
        log.info("line to the buyer not sent: channel=%s status=%d", row.channel, error.status)
        row.sent_message_id = None
        return
    row.sent_message_id = message.id if getattr(message, "status", None) == "sent" else None


async def tick(
    sessions: async_sessionmaker[AsyncSession],
    client: httpx.AsyncClient,
    *,
    now: datetime,
) -> dict[str, int]:
    """One tick: nothing at all while Admin has AI replies switched off."""
    out = {"claimed": 0, "erased": 0}
    async with sessions() as db, db.begin():
        if not await _locked(db):
            return out
        config, _ = await admin_settings.read(db)
        if not config["enabled"]:
            return out
        await service.close_stale(db, now=now)
        out["claimed"] = await claim(db, now=now)
        await service.come_back(db, now=now)
        await service.prepare_drafts(db, config, now=now)
        for tenant_id in await service.without_profile(db, now=now):
            await notices.no_profile(db, tenant_id, now)
    out.update(await settle(sessions, client, now=now))
    async with sessions() as db, db.begin():
        await notices.failures(db, now)
        out["erased"] = await service.erasure_sweep(db, now)
    return out


async def run(
    sessions: async_sessionmaker[AsyncSession], stop: asyncio.Event, *, first_delay: int = _TICK
) -> None:
    with suppress(TimeoutError):
        await asyncio.wait_for(stop.wait(), timeout=first_delay)
    async with httpx.AsyncClient(timeout=15, verify=await outbound.trusted()) as client:
        while not stop.is_set():
            try:
                await tick(sessions, client, now=datetime.now(UTC))
            except Exception:  # noqa: BLE001 - the loop must survive a bad tick
                log.warning("ai replies tick failed", exc_info=True)
            with suppress(TimeoutError):
                await asyncio.wait_for(stop.wait(), timeout=_TICK)


def attach(
    application: FastAPI, sessions: async_sessionmaker[AsyncSession], environment: str
) -> None:
    """Run the loop for the API's lifetime by wrapping the app's own lifespan."""
    if environment in {"local", "test"}:
        return
    inner = application.router.lifespan_context

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[Any]:
        async with inner(app) as state:
            stop = asyncio.Event()
            task = asyncio.create_task(run(sessions, stop), name="lead-desk-ai-replies")
            try:
                yield state
            finally:
                stop.set()
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task

    application.router.lifespan_context = lifespan
