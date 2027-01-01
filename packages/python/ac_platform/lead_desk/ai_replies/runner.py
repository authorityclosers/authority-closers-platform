"""The AI replies loop inside the API, while Admin has them switched on: at once for a new
message and for an answer just written (``wake.py``), and every 10 seconds for everything.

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
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from contextlib import asynccontextmanager, suppress
from datetime import UTC, datetime, time, timedelta
from itertools import dropwhile, takewhile
from typing import Any, Final
from uuid import UUID, uuid4

import httpx
from fastapi import FastAPI
from sqlalchemy import and_, literal, or_, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.lead_desk import outbound
from ac_platform.lead_desk.ai_replies import (
    admin_settings,
    booking,
    brain,
    closing,
    from_calls,
    gate,
    holding,
    intent,
    knows,
    notices,
    offers,
    price,
    prompt,
    rules,
    service,
    wake,
)
from ac_platform.lead_desk.chats import typing
from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.models import (
    Lead,
    LeadAiReply,
    LeadDeskSettings,
    LeadSocialAccount,
    LeadSocialMessage,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.social import orders, shop
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer
from ac_platform.lead_desk.whatsapp import things
from ac_platform.lead_desk.whatsapp.media import MediaStore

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


async def claim(db: AsyncSession, *, now: datetime, asked: list[UUID] | None = None) -> int:
    """Waiting messages, each claimed by its audit row: settled by the rules, or queued.
    ``asked`` takes the replies the model is asked for."""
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
        mark = None
        if ready.last_in_id == item.message_id and item.channel == orders.IG:
            proposed = await orders.plan(db, lead, row, ready, now)
            if proposed is not None:
                decision, mark = proposed
                # The generic appointment path hands "send payment link" to staff
                # when there is no WhatsApp pay card. Here a precise request has
                # its own checkout. Never override complaints or a payment claim.
                if settled is None or (
                    settled.outcome != "opted_out"
                    and (
                        settled.reason
                        not in (*brain.ONLY_A_PERSON, *brain.DOUBTS, "discount", "not_interested")
                        or (settled.reason == brain.CLOSE and decision.reason == orders.ORDER)
                    )
                ):
                    settled = decision
        if ready.last_in_id != item.message_id:
            # They wrote again at once: what this message itself asks of a person still counts.
            settled = await _own_words(db, item) or settled
            if settled is not None and settled.outcome == "opted_out":
                # That stop is the other message's, and counts from when they wrote that one.
                desk = service.system_desk(db, lead, now)
                await gate.settle_stop(
                    desk, lead, item.channel, service.ASKED_TO_STOP, ready.last_in_id
                )
                row.outcome, row.reason, row.settled_at = "failed", "superseded", now
                continue
        if settled is None or settled.outcome != "opted_out":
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
                doubt = settled is not None and settled.reason in brain.DOUBTS
                if not doubt or why == "opt_out":  # else what they want of us is said there
                    settled = service.Outcome("handoff", why)
            elif item in late and (settled is None or settled.reason not in notices.BY_ITSELF):
                settled = service.Outcome("handoff", "late")
        if settled is not None:
            service.apply(row, ready, settled, now=now)
            if mark:
                row.sample = mark.model_dump_json()
        elif asked is not None:
            asked.append(row.id)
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
    offer: things.Ask | things.Built | None = None,
    store: Any = None,
    reply_to: LeadSocialMessage | None = None,
) -> Any:
    """Send through the channel's own rules, marked as an AI reply. ``before`` is called with
    the message's id right before Meta is asked, to put it on record: a restart in that moment
    never sends it a second time. ``offer``: what goes along; ``store`` holds its file."""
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
            offer=offer,
            store=store,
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
        reply_to=reply_to,
    )


async def settle(
    sessions: async_sessionmaker[AsyncSession],
    client: httpx.AsyncClient,
    *,
    now: datetime,
    store: Any = None,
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
        await _file_at_meta(sessions, client, reply_id, now=now, store=store)
        # Not one transaction: what is sent is on record before it leaves (``_send``).
        async with sessions() as db:
            acted += await _settle_one(db, client, reply_id, out, now=now, store=store)
            await db.commit()
    return out


async def _file_at_meta(
    sessions: async_sessionmaker[AsyncSession],
    client: httpx.AsyncClient,
    reply_id: UUID,
    *,
    now: datetime,
    store: Any,
) -> None:
    """Brings the file that goes along to Meta before anything else is looked at: that takes many
    seconds, and nobody who writes to them meanwhile waits for it or is passed over. What goes
    wrong here is found again, and told, when the answer is sent."""
    if store is None:
        return
    from ac_platform.lead_desk.whatsapp import cloud
    from ac_platform.lead_desk.whatsapp import inbox as wa_inbox

    try:
        async with sessions() as db:
            row = await db.get(LeadAiReply, reply_id)
            if row is None or row.channel != "whatsapp" or row.outcome != "drafted":
                return
            if (picked := offers.load(row.sample).thing) is None:
                return
            ready, cfg = await service.prepare_row(db, row, now=now), cloud.config()
            thing = ready.along.get(picked) if ready is not None and ready.along else None
            if cfg is None or thing is None or thing.media is None:
                return
            lead = await db.get(Lead, row.lead_id)
            if lead is not None:
                api = cloud.Cloud(cfg, client, timeout=8)
                await wa_inbox.file_ready(db, cfg, api, store, lead, thing.media, now=now)
                await db.commit()
    except (cloud.WhatsAppError, DeskError):
        log.info("ai reply: its file is not at Meta yet")


async def _settle_one(
    db: AsyncSession,
    client: httpx.AsyncClient,
    reply_id: UUID,
    out: dict[str, int],
    *,
    now: datetime,
    store: Any = None,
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
        if closing.books(row.sample):
            row.draft = None  # nothing was written down, so nobody may send that it was
    if (row.outcome, row.reason) in service.TOO_LATE and await service.answered_since(db, row):
        # Somebody wrote to them while the answer waited: nobody is called.
        row.outcome, row.reason, row.draft = "failed", "answered", None
        out["failed"] += 1
        return True
    if row.outcome == "drafted":
        came = await _send(db, client, lead, row, now=now, store=store)
        out[came] += came != "handoff"  # a hand-over is counted just below
    if row.outcome == "sent" and row.reason == "time":
        # The phone hears it as the chat that still needs a person (chat_push).
        await notices.confirm_time(db, lead, row, now)
    elif row.outcome == "sent" and row.reason == "promise":
        await notices.promised(db, lead, row, now)
    elif row.outcome in ("sent", "failed") or row.reason == brain.THANKS:
        pass
    elif row.outcome == "handoff" and await _over(db, lead, row, now):
        pass  # what they said against messages is lifted: nobody is called for it
    elif row.outcome == "handoff":
        # The phone hears it once, as the chat that needs a person (chat_push).
        short = await service.in_short(db, lead)
        await notices.handed_over(db, lead, row, now, short=short)
        if row.reason == brain.CLOSE:
            await _ready_to_close(db, lead, row, now)
        if not (
            row.channel == orders.IG and row.reason == "switched" and shop.Mark.read(row.sample)
        ):
            await _tell_them(db, client, lead, row, now=now)
        out["handoff"] += 1
    else:
        out["stopped"] += await _stopped(db, lead, row, now=now)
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


async def _taken_back(db: AsyncSession, row: LeadAiReply) -> bool:
    """It was written with what a call said or with an answer of the founder, and the company
    stopped that since, or changed the words."""
    settings = await db.get(LeadDeskSettings, row.tenant_id)
    config = (settings.config if settings else None) or {}
    if from_calls.MARK in (row.usage_ref or "") and not knows.uses(config, "calls"):
        return True
    return not await service.still_told(db, row.tenant_id, row.sample)


async def _send(
    db: AsyncSession,
    client: httpx.AsyncClient,
    lead: Lead,
    row: LeadAiReply,
    *,
    now: datetime,
    store: Any = None,
) -> str:
    """Send one drafted automatic reply, unless it no longer fits the conversation."""
    ready = await service.prepare_row(db, row, now=now)
    late = "lead_gone" if ready is None else service.gone_by(row, ready)
    if late is None and ready is not None:
        if ready.settings.mode != "auto" or row.channel not in ready.settings.channels:
            # The company switched its automatic answers off since: a person has the draft.
            row.outcome, row.reason = "handoff", "switched"
            if closing.books(row.sample):
                row.draft = None
            return "handoff"
        if await _taken_back(db, row):
            row.outcome, row.reason, row.draft = "handoff", "switched", None
            return "handoff"
        late = await gate.closed(db, lead, row.channel, now)
        if late not in (None, "person_turn"):
            # A stop, a no or the chat's day limit since it was written: a person answers.
            # What a person may still send stays as a draft.
            kept = row.draft if late in brain.ONLY_A_PERSON else None
            if closing.books(row.sample):
                kept = None
            row.outcome, row.reason, row.draft = "handoff", late, kept
            return "handoff"
        if late is None and (await gate.turn(db, lead, row.channel, now)).newest_id is None:
            late = "answered"  # somebody marked it: no reply needed
    if late is not None or ready is None or not row.draft:
        row.outcome, row.reason, row.draft = "failed", late or "failed", None
        return "failed"
    product = row.channel == orders.IG and row.reason in (orders.ORDER, orders.ANSWER)
    if row.channel == orders.IG and not await orders.valid(db, lead, row, ready, now):
        row.outcome, row.reason, row.draft = "handoff", "switched", None
        return "handoff"
    step = closing.load(row.sample)
    if step is not None:
        # Without a talk the company took the leading back since: a person agrees on the time.
        kept_step = (
            await _still_fits(db, lead, row, ready, ready.talk, step, now)
            if ready.talk is not None
            else None
        )
        if kept_step is None:
            row.outcome, row.reason, row.draft = "handoff", "time", None
            return "handoff"
        step = kept_step
    along = offers.shown(offers.load(row.sample), ready.along, ready.last_in_text)
    thing = along.thing if along is not None else None
    if along is None or (thing is not None and thing.media is not None and store is None):
        # What the words speak of was switched off or taken away since: a person answers.
        row.outcome, row.reason, row.draft = "handoff", "unsure", None
        return "handoff"
    # An answer that leaves something to a person says what.
    owes = owed(row.draft, step, ready.last_in_text, wants_time=await _wants_time(db, row))

    if product:
        owes = row.reason

    async def on_its_way(message_id: UUID | None) -> None:
        row.outcome, row.reason, row.sent_message_id = "sent", owes, message_id
        if step is not None and step.does == "offer":
            booking.offered(service.system_desk(db, lead, now), lead, row.channel, step)
        await db.commit()

    try:
        words = await _signed(db, lead, ready, row.draft, now, first=thing is not None or product)
        message = await send_on_channel(
            db,
            client,
            lead,
            row.channel,
            ready.account_id,
            words,
            now=now,
            before=on_its_way,
            reply_to=await db.get(LeadSocialMessage, row.message_id) if product else None,
            offer=None
            if row.channel != "whatsapp"
            else things.Ask(thing=thing.id, mark=thing.mark)
            if thing is not None
            else booking.buttons(step, words, service.voice(ready)),
            store=store,
        )
    except DeskError as error:
        log.info("ai reply not sent: channel=%s status=%d", row.channel, error.status)
        row.outcome, row.reason, row.sent_message_id = "failed", "window", None
        if step is not None and step.does == "book":
            await notices.time_unsaid(db, lead, row, step, now)
        return "failed"
    if getattr(message, "status", None) != "sent":
        row.outcome, row.reason, row.sent_message_id = "failed", "failed", None
        if step is not None and step.does == "book":
            await notices.time_unsaid(db, lead, row, step, now)
        return "failed"
    row.outcome, row.reason, row.sent_message_id = "sent", owes, message.id
    return "sent"


def owed(
    draft: str, step: closing.Step | None, asked: str | None, *, wants_time: bool
) -> str | None:
    """What an answer that leaves by itself still owes them: a time to confirm, or something a
    person has to write. What isn't written here is owed too, also when "a person will write" was
    said before and is not said again. The price, and what stands beside two offered times, is told
    on the call."""
    said = draft if step is None else closing.no_question(draft)
    if step is None and wants_time:
        return "time"
    if step is not None and step.does == "book":
        return None
    left = step is None and holding.left_open(said) and not price.asks(asked)
    return "promise" if intent.promises(said) or left else None


async def _still_fits(
    db: AsyncSession,
    lead: Lead,
    row: LeadAiReply,
    ready: service.Prepared,
    talk: closing.Talk,
    step: closing.Step,
    now: datetime,
) -> closing.Step | None:
    """The times are looked at once more, right before the words go: somebody may have taken one
    since. The time they picked is written on the lead here, with the message, and the seller
    hears of it. None: a person agrees on the time."""
    draft, said = row.draft or "", service.voice(ready)
    if closing.offer_words(step.what, step.times, said) not in draft:
        said = ready.last_in_text
    old = closing.offer_words(step.what, step.times, said)
    if not talk.may_offer:
        return None  # somebody planned something since, or nobody is there for it
    talk = await booking.held(db, lead, talk)
    if step.does == "book" and not service.still_plain(ready):
        return None  # their words read otherwise now: they changed them, or wrote more
    if step.does == "book":
        at = step.times[0]
        if at >= now and talk.free(at, step.what):
            try:
                async with db.begin_nested():
                    desk = service.system_desk(db, lead, now)
                    await booking.book(desk, lead, row.channel, step.what, at)
                    await db.flush()
            except DeskError as error:
                log.info("time not written: status=%d", error.status)
                return None
            await notices.time_set(db, lead, row, step, now)
            return step
        times = talk.times(step.what)
        if len(times) < 2:
            return None
        row.draft = closing.gone_words(step.what, times, service.voice(ready))
        return closing.Step("offer", step.what, times)
    if all(at >= now + closing.STILL and talk.free(at, step.what) for at in step.times):
        return step
    times = talk.times(step.what)
    if len(times) < 2 or old not in draft:
        return None
    row.draft = draft.replace(old, closing.offer_words(step.what, times, said))
    return closing.Step("offer", step.what, times)


async def _ready_to_close(db: AsyncSession, lead: Lead, row: LeadAiReply, now: datetime) -> None:
    """The card for the person who finishes the sale: what they said yes to, line by line."""
    ready = await service.prepare_row(db, row, now=now)
    lines = service.agreed(ready) if ready is not None else []
    why = "".join(f"\n- {line}" for line in lines)
    booking.keep(
        service.system_desk(db, lead, now),
        lead,
        row.channel,
        booking.CLOSE,
        f"Ready to close. They said yes to this:{why}" if why else "Ready to close. They said yes.",
    )


# In one chat the AI says at most once in this time that a person will write.
TOLD_EVERY: Final[timedelta] = timedelta(hours=12)
# Who writes is said again in a chat the AI was silent in for this long.
SIGNED_EVERY: Final[timedelta] = timedelta(days=30)


async def _signed(
    db: AsyncSession,
    lead: Lead,
    ready: service.Prepared,
    words: str,
    now: datetime,
    *,
    first: bool = False,
) -> str:
    """The first message that goes out by itself in a chat says who writes, in their tongue: under
    its words, or over them (``first``) where a link or a file stands below."""
    if holding.says_it_is_ai(words):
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
    if said is not None and not back_again(ready.turns):
        return words
    return signed(ready, words, first=first, again=said is not None)


def back_again(turns: Sequence[prompt.Turn]) -> bool:
    """A person of the company wrote in this chat, and this is the first automatic answer since:
    what comes now is not from that person, and it says so."""
    ours = [turn for turn in turns if turn.direction == "out"]
    return bool(ours) and ours[-1].person


def signed(ready: service.Prepared, words: str, *, first: bool = False, again: bool = False) -> str:
    """The words with who writes them. ``again``: they know already how to call a person."""
    theirs = [turn.text for turn in reversed(ready.turns) if turn.direction == "in"]
    told = holding.chat_tongue([ready.last_in_text, *theirs])
    tells = holding.SAMPLE[told] if told else holding.telling([words])
    who = holding.i_am(tells, ready.settings.business_name)
    if ready.talk is not None and not again and not holding.parts_with(words):
        who = f"{who} {closing.person_words(tells)}"
    return f"{who}\n\n{words}" if first else f"{words}\n\n{who}"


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


async def _may_tell(
    db: AsyncSession, lead: Lead, row: LeadAiReply, now: datetime
) -> service.Prepared | None:
    """Whether one fixed line of ours may go for this message, under every check an automatic
    answer has: not while a person has the chat or types in it, nor for an old message."""
    if row.created_at < now - service.AUTO_WITHIN:
        return None
    ready = await service.prepare_row(db, row, now=now)
    if ready is None or service.gone_by(row, ready) is not None or not ready.window_open:
        return None
    if ready.settings.mode != "auto" or row.channel not in ready.settings.channels:
        return None
    if (await gate.turn(db, lead, row.channel, now)).writing is not None:
        return None
    if await brain.with_a_person(db, lead, row.channel, now):
        return None
    return None if await gate.full(db, lead, row.channel, now) else ready


async def _say(
    db: AsyncSession,
    client: httpx.AsyncClient,
    lead: Lead,
    row: LeadAiReply,
    ready: service.Prepared,
    words: str,
    *,
    now: datetime,
) -> None:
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
            words,
            now=now,
            before=on_its_way,
        )
    except DeskError as error:
        log.info("line to the buyer not sent: channel=%s status=%d", row.channel, error.status)
        row.sent_message_id = None
        return
    row.sent_message_id = message.id if getattr(message, "status", None) == "sent" else None


async def _tell_them(
    db: AsyncSession, client: httpx.AsyncClient, lead: Lead, row: LeadAiReply, *, now: datetime
) -> None:
    """A hand-over is never silent for the buyer: one fixed line says that a person will write.
    Nothing after a stop or a no, or twice in half a day."""
    ready = await _may_tell(db, lead, row, now)
    if ready is None:
        return
    if row.channel == orders.IG:
        if (
            not orders.eligible(lead)
            or not ready.account_id
            or not await orders.connected(db, lead.tenant_id, ready.account_id)
        ):
            return
        mark = shop.Mark.read(row.sample)
        if mark:
            current = await orders.active(db, lead.tenant_id)
            if not current or current.version != mark.version:
                return
    words = holding.told(
        row.reason,
        ready.last_in_text,
        ready.settings.business_name,
        how=closing.tongue(service.voice(ready)) if ready.talk is not None else None,
    )
    if words is None or await gate.standing(db, lead, row.channel) is not None:
        return
    if await _answered_by_text(db, lead, row):
        return
    told = LeadAiReply.outcome == "handoff"
    if row.reason in ("unsure", "off_topic", "blocked_reply"):
        # The line says no more than an answer that already promised a person.
        told = or_(told, and_(LeadAiReply.outcome == "sent", LeadAiReply.reason == "promise"))
    before = await db.scalar(
        select(LeadAiReply.id)
        .where(
            LeadAiReply.lead_id == lead.id,
            LeadAiReply.channel == row.channel,
            told,
            LeadAiReply.sent_message_id.is_not(None),
            LeadAiReply.created_at >= now - TOLD_EVERY,
        )
        .limit(1)
    )
    if before is None:
        words = await _signed(db, lead, ready, words, now)
        await _say(db, client, lead, row, ready, words, now=now)


async def _over(db: AsyncSession, lead: Lead, row: LeadAiReply, now: datetime) -> bool:
    """This row calls a person because they may want no more messages, and that is over: they
    wrote on, or a teammate read it."""
    if row.reason not in (brain.MAY_STOP, "opt_out", "not_interested"):
        return False
    if await gate.standing(db, lead, row.channel) is not None:
        return False
    if (await gate.turn(db, lead, row.channel, now)).newest_id != row.message_id:
        row.outcome, row.reason = "failed", "superseded"
        return True
    return await gate.over(db, lead, row.channel, row.message_id)


async def _stopped(db: AsyncSession, lead: Lead, row: LeadAiReply, *, now: datetime) -> bool:
    """They want no more messages: kept on the lead, and nothing is sent, also no goodbye. Who
    wants a call instead gets a person, and so does a stop that is dated before a yes and came
    after it. False: it is no stop, or that one."""
    calls = row.reason == "call_only"
    stopped = await service.record_stop(db, lead, row, now)
    if calls or (row.outcome == "handoff" and not await _over(db, lead, row, now)):
        await notices.handed_over(db, lead, row, now)
    return stopped


# How long our question stands before the AI writes once more, and when it may.
QUIET_FOR: Final[timedelta] = timedelta(hours=2)
FROM_HOUR, TO_HOUR = 10, 19
_QUIET = """
    SELECT DISTINCT ON (r.lead_id, r.channel) r.id
    FROM lead_desk_ai_replies r
    WHERE r.tenant_id = :tenant AND r.mode = 'auto' AND r.lead_id IS NOT NULL
      AND r.message_id IS NOT NULL AND r.created_at >= :since
    ORDER BY r.lead_id, r.channel, r.created_at DESC, r.id DESC
"""


async def ask_once_more(
    sessions: async_sessionmaker[AsyncSession], client: httpx.AsyncClient, *, now: datetime
) -> int:
    """They read our question and went quiet: one more message, between ten and seven, and never
    a second one: the same day, or the next morning where two hours of silence were over only
    after seven. Only while the chat's 24 hours are open. Not after a no, a "later" or a
    complaint, nor when somebody wrote or phoned since (``_quiet``)."""
    local = now.astimezone(IST)
    if not FROM_HOUR <= local.hour < TO_HOUR:
        return 0
    asked = 0
    async with sessions() as db:
        found: list[UUID] = []
        for saved in (await db.scalars(select(LeadDeskSettings))).all():
            settings = rules.read(saved.config or {})
            if settings.mode == "auto" and settings.leads:
                values = {
                    "tenant": saved.tenant_id,
                    # Since yesterday: who fell silent in the evening is asked in the morning.
                    "since": _yesterday(now),
                }
                found += (await db.scalars(text(_QUIET), values)).all()
    for reply_id in found:
        async with sessions() as db:
            asked += await _ask_once_more(db, client, reply_id, now=now)
            await db.commit()
        if asked >= SETTLE_BATCH:
            break
    return asked


def _yesterday(now: datetime) -> datetime:
    start = datetime.combine(now.astimezone(IST).date() - timedelta(days=1), time(), tzinfo=IST)
    return start.astimezone(UTC)


def _its_time(row: LeadAiReply, now: datetime) -> bool:
    """The silence was long enough today, or last evening too late to write."""
    if row.settled_at is None:
        return False
    due = (row.settled_at + QUIET_FOR).astimezone(IST)
    return due.date() == now.astimezone(IST).date() or due.hour >= TO_HOUR


async def _ask_once_more(
    db: AsyncSession, client: httpx.AsyncClient, reply_id: UUID, *, now: datetime
) -> bool:
    row = await db.get(LeadAiReply, reply_id)
    if row is None or row.lead_id is None or row.outcome != "sent" or row.reason is not None:
        return False
    if row.settled_at is None or row.settled_at > now - QUIET_FOR or not _its_time(row, now):
        return False
    lead = await db.get(Lead, row.lead_id, with_for_update={"skip_locked": True})
    if lead is None or lead.binned_at is not None:
        return False
    ready = await service.prepare_row(db, row, now=now)
    if ready is None or ready.talk is None or not await _quiet(db, lead, row, ready, now):
        return False
    talk, last = ready.talk, ready.turns[-1].text
    said = service.voice(ready)
    stands = talk.offered[0] if closing.is_offer(last) and talk.offered else None
    if stands is not None and all(
        at >= now + closing.STILL and talk.free(at, stands.what) for at in stands.times
    ):
        step, words = closing.Step("offer", stands.what, stands.times), ""
        words = closing.still_words(stands.times, said)
    else:
        what = stands.what if stands is not None else talk.what
        times = talk.times(what)
        if not talk.may_offer or len(times) < 2:
            return False
        step, words = closing.Step("offer", what, times), closing.offer_words(what, times, said)

    async def on_its_way(_: UUID | None) -> None:
        desk = service.system_desk(db, lead, now)
        booking.keep(desk, lead, row.channel, booking.AGAIN, "They went quiet: AI asked once more.")
        booking.offered(desk, lead, row.channel, step)
        await db.commit()

    try:
        await send_on_channel(
            db,
            client,
            lead,
            row.channel,
            ready.account_id,
            words,
            now=now,
            before=on_its_way,
            offer=booking.buttons(step, words, said) if row.channel == "whatsapp" else None,
        )
    except DeskError as error:
        log.info("no second question: channel=%s status=%d", row.channel, error.status)
        return False
    return True


async def _quiet(
    db: AsyncSession, lead: Lead, row: LeadAiReply, ready: service.Prepared, now: datetime
) -> bool:
    """Our question is the last word in this chat, and nothing speaks against asking again."""
    if row.channel == orders.IG and await orders.managed(db, lead.tenant_id, ready.account_id):
        return False
    talk, said = ready.talk, ready.last_in_text
    if talk is None or not talk.may_offer or not ready.window_open or ready.stopped:
        return False
    if service.no_calls(ready):
        return False
    if ready.settings.mode != "auto" or row.channel not in ready.settings.channels:
        return False
    if ready.last_in_id != row.message_id or not ready.turns:
        return False
    last = ready.turns[-1]
    if last.direction != "out" or last.person or not closing.questions(last.text):
        return False
    behind = dropwhile(lambda turn: turn.direction == "out", reversed(ready.turns))
    theirs = [turn.text for turn in takewhile(lambda turn: turn.direction == "in", behind)]
    if closing.is_read_back(last.text) or service.later(theirs):
        return False
    if holding.asked_to_keep_writing(last.text):
        return False  # no answer to "shall we keep writing?" is no yes
    if rules.not_interested(said) or rules.for_a_person(said) is not None:
        return False
    table: Any = LeadWhatsAppMessage if row.channel == "whatsapp" else LeadSocialMessage
    sent = await db.get(table, row.sent_message_id) if row.sent_message_id else None
    if sent is None or sent.status == "failed" or sent.body != last.text:
        return False  # something else of ours went out since
    again = await booking.asked_again(db, lead, row.channel, now)
    today = admin_settings.period_start("daily", now)
    if again is not None and (again >= row.created_at or (today is not None and again >= today)):
        return False
    if await booking.touched_since(db, lead, sent.created_at):
        return False
    return await gate.closed(db, lead, row.channel, now) is None


async def order_follow_ups(
    sessions: async_sessionmaker[AsyncSession], client: httpx.AsyncClient, *, now: datetime
) -> None:
    """One check-in after two hours, or a verified thank-you. No Human Agent tag."""
    daytime = FROM_HOUR <= now.astimezone(IST).hour < TO_HOUR
    async with sessions() as db:
        tenants = (
            await db.scalars(
                select(LeadDeskSettings.tenant_id).where(
                    LeadDeskSettings.config[shop.KEY]["enabled"].as_string() == "true"
                )
            )
        ).all()
        if not tenants:
            return
        ids = (
            await db.scalars(
                select(LeadAiReply.id).where(
                    LeadAiReply.tenant_id.in_(tenants),
                    LeadAiReply.mode == "auto",
                    LeadAiReply.channel == orders.IG,
                    LeadAiReply.outcome == "sent",
                    or_(
                        LeadAiReply.reason == orders.PAID,
                        and_(
                            LeadAiReply.reason == orders.ORDER,
                            LeadAiReply.settled_at <= now - QUIET_FOR,
                            literal(daytime),
                        ),
                    ),
                    LeadAiReply.created_at > now - LATE,
                    LeadAiReply.erased_at.is_(None),
                    LeadAiReply.sent_message_id.is_not(None),
                )
            )
        ).all()
    sent = 0
    for order_id in ids:
        async with sessions() as db:
            row = await db.get(LeadAiReply, order_id, with_for_update={"skip_locked": True})
            if (
                not row
                or not row.lead_id
                or not row.settled_at
                or row.reason not in (orders.ORDER, orders.PAID)
            ):
                continue
            mark = shop.Mark.read(row.sample)
            if not mark or not mark.order or mark.thanked:
                continue
            if not mark.paid and (
                mark.reminded
                or now - row.settled_at < QUIET_FOR
                or not FROM_HOUR <= now.astimezone(IST).hour < TO_HOUR
            ):
                continue
            lead = await db.get(Lead, row.lead_id, with_for_update={"skip_locked": True})
            if not lead:
                continue
            incoming = await orders.due(db, row, lead, mark, now)
            if not incoming or await booking.touched_since(db, lead, row.settled_at):
                continue
            # Commit the attempt together with the queued message before contacting Meta.
            # An interrupted send is uncertain and must never be retried automatically.
            if mark.paid:
                row.reason = orders.CLOSED
                mark.thanked = True
            else:
                row.reason = orders.REMINDED
                mark.reminded = True
            row.sample = mark.model_dump_json()
            try:
                message = await send_on_channel(
                    db,
                    client,
                    lead,
                    orders.IG,
                    incoming.account_id,
                    shop.follow_up(mark.language, paid=mark.paid),
                    now=now,
                    before=lambda _: db.commit(),
                    reply_to=incoming,
                )
            except DeskError:
                continue
            if not mark.paid and message.status == "sent":
                # A receipt or first tap may have arrived during the network call.
                await db.refresh(row, with_for_update=True)
                updated = shop.Mark.read(row.sample)
                if updated is not None:
                    updated.reminder_id = message.id
                    row.sample = updated.model_dump_json()
            await db.commit()
            sent += 1
            if sent >= SETTLE_BATCH:
                return


async def claim_now(
    sessions: async_sessionmaker[AsyncSession], *, now: datetime
) -> list[UUID] | None:
    """The first step of a tick alone, for a message that was just filed. None: another process
    claims at this moment."""
    asked: list[UUID] = []
    async with sessions() as db, db.begin():
        if not await _locked(db):
            return None
        config, _ = await admin_settings.read(db)
        if not config["enabled"]:
            return []
        await claim(db, now=now, asked=asked)
    await typing.announce(sessions, asked, now)
    return asked


async def settle_now(
    sessions: async_sessionmaker[AsyncSession],
    client: httpx.AsyncClient,
    reply_id: UUID,
    *,
    now: datetime,
    store: Any = None,
) -> bool:
    """Act on one reply the moment it is decided, by the same rules as ``settle``."""
    async with sessions() as db:
        config, _ = await admin_settings.read(db)
    if not config["enabled"]:
        return False
    await _file_at_meta(sessions, client, reply_id, now=now, store=store)
    out = {"sent": 0, "handoff": 0, "stopped": 0, "failed": 0}
    async with sessions() as db:
        acted = await _settle_one(db, client, reply_id, out, now=now, store=store)
        await db.commit()
    return acted


async def tick(
    sessions: async_sessionmaker[AsyncSession],
    client: httpx.AsyncClient,
    *,
    now: datetime,
    store: Any = None,
) -> dict[str, int]:
    """One tick: nothing at all while Admin has AI replies switched off."""
    out = {"claimed": 0, "erased": 0}
    asked: list[UUID] = []
    async with sessions() as db, db.begin():
        if not await _locked(db):
            return out
        config, _ = await admin_settings.read(db)
        if not config["enabled"]:
            return out
        await service.close_stale(db, now=now)
        out["claimed"] = await claim(db, now=now, asked=asked)
        await service.come_back(db, now=now)
        await service.prepare_drafts(db, config, now=now)
        for tenant_id in await service.without_profile(db, now=now):
            await notices.no_profile(db, tenant_id, now)
    await typing.announce(sessions, asked, now)
    out.update(await settle(sessions, client, now=now, store=store))
    out["asked_again"] = await ask_once_more(sessions, client, now=now)
    await order_follow_ups(sessions, client, now=now)
    async with sessions() as db, db.begin():
        await notices.failures(db, now)
        out["erased"] = await service.erasure_sweep(db, now)
    return out


async def run(
    sessions: async_sessionmaker[AsyncSession],
    stop: asyncio.Event,
    *,
    first_delay: int = _TICK,
    store: Any = None,
) -> None:
    with suppress(TimeoutError):
        await asyncio.wait_for(stop.wait(), timeout=first_delay)
    async with httpx.AsyncClient(timeout=15, verify=await outbound.trusted()) as client:
        lane = wake.Lane(
            sessions,
            lambda now: claim_now(sessions, now=now),
            lambda reply_id, now: settle_now(sessions, client, reply_id, now=now, store=store),
        )
        wake._lanes.add(lane)
        quick = asyncio.create_task(lane.run(stop), name="lead-desk-ai-quick")
        try:
            while not stop.is_set():
                try:
                    await tick(sessions, client, now=datetime.now(UTC), store=store)
                    lane.ring(new=False)  # what the tick asked for is answered at once too
                except Exception:  # noqa: BLE001 - the loop must survive a bad tick
                    log.warning("ai replies tick failed", exc_info=True)
                with suppress(TimeoutError):
                    await asyncio.wait_for(stop.wait(), timeout=_TICK)
        finally:
            wake._lanes.discard(lane)
            quick.cancel()
            with suppress(asyncio.CancelledError):
                await quick
            await lane.close()


def attach(
    application: FastAPI,
    sessions: async_sessionmaker[AsyncSession],
    environment: str,
    *,
    storage_root: str | None = None,
) -> None:
    """Run the loop for the API's lifetime by wrapping the app's own lifespan. The company's files
    that may go along with an answer lie under ``storage_root``."""
    if environment in {"local", "test"}:
        return
    store = MediaStore(storage_root)
    inner = application.router.lifespan_context

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[Any]:
        async with inner(app) as state:
            stop = asyncio.Event()
            task = asyncio.create_task(
                run(sessions, stop, store=store), name="lead-desk-ai-replies"
            )
            try:
                yield state
            finally:
                stop.set()
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task

    application.router.lifespan_context = lifespan
