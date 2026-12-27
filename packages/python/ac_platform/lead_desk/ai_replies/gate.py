"""One place that decides whether anything automatic may go to a person.

- ``standing``: they said STOP on any channel (written by them, noted by a seller, or told
  to an outside sender), or they plainly said no. Only their own later yes opens it again:
  written by them, or recorded by a seller with how they said it.
- A wish for no more messages has three strengths. "stop": the message is one plain command, and
  nobody writes to them. "firm": they said it inside a longer message; nothing automatic goes, on
  any channel, until their yes or a teammate's "Not a stop", and a person may answer. "rests": it
  may be one; what they write next, a teammate's answer or the same tap lifts it.
- ``turn``: whose chat it is, as ``brain`` says it for every screen. Once a person wrote in it
  (in the app, on the phone's own WhatsApp, or in Meta's inbox) AI stays silent until the
  buyer writes again and nobody takes it up for the company's own time, or until somebody
  gives the chat back; after a complaint or a wish for a person only the latter. "Take over",
  "Give to AI", "Keep it with me" and "No reply needed" are lines of the lead's history.
- ``full``: at most ``admin_settings.CHAT_DAY`` automatic messages in one chat a day.
- ``ai_has`` and ``fixed_has``: a message is answered by the AI or by a fixed text (the first
  reply, the after-hours text), never by both.

``heard`` reads each message as it comes in, whether or not AI replies are on.
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime, timedelta
from typing import Any, Final, Literal
from uuid import UUID, uuid4

from sqlalchemy import and_, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk import merging, outreach
from ac_platform.lead_desk.ai_replies import admin_settings, brain, rules
from ac_platform.lead_desk.ai_replies.brain import DONE, KEEP, LINE, TURN, WHY, Turn
from ac_platform.lead_desk.models import (
    Lead,
    LeadAiReply,
    LeadDeskSettings,
    LeadEvent,
    LeadSocialAccount,
    LeadSocialMessage,
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
)
from ac_platform.lead_desk.store import LeadDesk, Viewer
from ac_platform.lead_desk.whatsapp import counts
from ac_platform.lead_desk.whatsapp import inbox as whatsapp

Standing = Literal["stop", "firm", "rests", "not_interested"]
TALK: Final = brain.TALK  # "not_interested" or "open", on brain.LINE too
# With a rest or a firm stop: what stood before it; with a rest also when they wrote it.
_BEFORE, _WRITTEN = "before", "written_at"
_AT = "at"  # only while it is read: when the line was made
READ_FIRST: Final = "May want no more messages. Read it first."
# How a firm stop came, on its line of the history.
ASKED: Final = "They wrote of no more messages"
# The fixed texts look back this long; the AI answers for ten minutes (service.AUTO_WITHIN).
FIXED_LOOK_BACK: Final = timedelta(minutes=30)
AI_LOOK_BACK: Final = timedelta(minutes=10)
AFTER_HOURS_EVERY: Final = timedelta(hours=12)
CHANNEL_WORDS: Final = {
    "whatsapp": "WhatsApp",
    "messenger": "Messenger",
    "instagram": "Instagram",
}


def _desk(db: AsyncSession, lead: Lead, now: datetime) -> LeadDesk:
    return LeadDesk(
        db,
        Viewer(
            person_id=lead.owner_person_id or uuid4(),
            tenant_id=lead.tenant_id,
            role="system",
            name="Automatic messages",
        ),
        now=now,
    )


# ----- what they said ------------------------------------------------------------------------


async def _stands(
    db: AsyncSession, lead: Lead, channel: str | None = None
) -> tuple[Standing | None, Mapping[str, Any]]:
    whole = await merging.spoken_on(db, lead.id)
    lines = await db.execute(
        select(LeadEvent.data, LeadEvent.created_at)
        .where(
            LeadEvent.tenant_id == lead.tenant_id,
            LeadEvent.lead_id.in_(whole),
            LeadEvent.kind.in_(("edited", LINE)),
        )
        .order_by(LeadEvent.created_at.desc())
        .limit(2000)
    )
    said, data, at = brain.stands(lines.tuples().all(), channel)
    # A stop the AI heard before stops were lines of the history on every channel.
    heard_at = await db.scalar(
        select(func.max(LeadAiReply.created_at)).where(
            LeadAiReply.lead_id.in_(whole), LeadAiReply.outcome == "opted_out"
        )
    )
    if said == "stop" or (heard_at is not None and (at is None or heard_at > at)):
        return "stop", {_AT: at}
    return (None if said == "open" else said), {**data, _AT: at}


async def standing(db: AsyncSession, lead: Lead, channel: str | None = None) -> Standing | None:
    """Their newest word about being written to; None when nothing speaks against it."""
    return (await _stands(db, lead, channel))[0]


def _later(data: Mapping[str, Any], now: datetime) -> datetime:
    """Several messages may come in at one moment: each line stands behind the one before."""
    at = data.get(_AT)
    return max(now, at + timedelta(microseconds=1)) if isinstance(at, datetime) else now


async def behind(db: AsyncSession, lead: Lead, now: datetime) -> datetime:
    """The time for a new word of theirs: behind the one that stands."""
    return _later((await _stands(db, lead))[1], now)


async def rests(db: AsyncSession, lead: Lead) -> bool:
    """They may want no more messages: a campaign, a sequence, a reminder and every other
    automatic message leaves them alone. Asked right before each one goes."""
    return await standing(db, lead) in ("rests", "firm")


async def record_stop(
    desk: LeadDesk, lead: Lead, channel: str, how: str, *, firm: Mapping[str, Any] | None = None
) -> None:
    """Their stop, on the channel they said it and on WhatsApp, where templates and campaigns
    read it. ``firm``: see ``firmly``."""
    await outreach.record_opt_out(desk, lead, channel, how, firm=firm)
    if channel != "whatsapp":
        await outreach.record_opt_out(desk, lead, "whatsapp", how, firm=firm)


async def firmly(db: AsyncSession, lead: Lead, text: str | None) -> dict[str, Any]:
    """What a stop inside a longer message carries beside the words of every other stop. A server
    that doesn't know the mark reads a plain stop."""
    stands, data = await _stands(db, lead)
    before = data.get(_BEFORE) if stands in ("rests", "firm") else stands
    if rules.not_interested(text):
        before = "not_interested"
    return {
        outreach.FIRM: True,
        **({_BEFORE: before} if before == "not_interested" else {}),
    }


async def rest(
    db: AsyncSession,
    lead: Lead,
    channel: str,
    message_id: UUID | None,
    *,
    text: str | None = None,
    written: datetime | None = None,
    now: datetime,
) -> bool:
    """They may want no more messages. Nobody is kept from writing to them; only what is
    automatic rests, on every channel, until ``ease``. Never over a stop, plain or firm."""
    if {"stop", "firm"} & {await standing(db, lead), await standing(db, lead, channel)}:
        return False
    stands, data = await _stands(db, lead)
    if stands == "rests" and data.get(brain.RESTS) == str(message_id):
        return False
    before = data.get(_BEFORE) if stands == "rests" else stands
    if rules.not_interested(text):
        before = "not_interested"
    place = CHANNEL_WORDS.get(channel, channel)
    _desk(db, lead, _later(data, now))._event(
        lead,
        LINE,
        {
            TALK: "not_interested",
            brain.RESTS: str(message_id or "-"),
            _WRITTEN: (written or now).isoformat(),
            **({_BEFORE: before} if before else {}),
            "note": f"{READ_FIRST} Automatic messages rest ({place})",
        },
        actor=None,
    )
    await db.flush()
    return True


async def ease(
    db: AsyncSession,
    lead: Lead,
    how: str,
    *,
    by: UUID | None = None,
    written: datetime | None = None,
    now: datetime,
) -> bool:
    """What is automatic may go again: they wrote something else, or a person answered or said
    so. A plain no from before stands as it did, and no stop is lifted here, plain or firm.
    ``written``: when the message that lifts it was written; one from before the doubt lifts
    nothing."""
    stands, data = await _stands(db, lead)
    if stands != "rests":
        return False
    try:
        since = datetime.fromisoformat(str(data.get(_WRITTEN)))
    except ValueError:
        since = None
    if written is not None and since is not None and written < since:
        return False
    kept = "not_interested" if data.get(_BEFORE) == "not_interested" else "open"
    _desk(db, lead, _later(data, now))._event(lead, LINE, {TALK: kept, "note": how}, actor=by)
    await db.flush()
    return True


async def answered(
    db: AsyncSession,
    lead: Lead,
    *,
    by: UUID | None = None,
    name: str | None = None,
    written: datetime | None = None,
    now: datetime,
) -> bool:
    """A person of the company wrote to them: they have read it, so nothing rests any more."""
    how = f"{name or 'Somebody'} answered. Automatic messages may go again"
    return await ease(db, lead, how, by=by, written=written, now=now)


async def _read_it(desk: LeadDesk, lead: Lead) -> str:
    how = f"{desk.viewer.name or 'A teammate'} read it: automatic messages may go again"
    await ease(desk.db, lead, how, by=desk.viewer.person_id, now=desk.now)
    return how


async def go_on(desk: LeadDesk, lead: Lead) -> None:
    """One tap, "Not a stop": what is automatic may go again, on every channel. Never after a
    plain stop."""
    await _hold_still(desk, lead)
    how = await _read_it(desk, lead)
    stands, data = await _stands(desk.db, lead)
    said = await outreach.stops(desk.db, lead.tenant_id, lead.id)
    if stands == "stop" or not any(said.values()):
        return
    kept = "not_interested" if data.get(_BEFORE) == "not_interested" else "open"
    _desk(desk.db, lead, _later(data, desk.now))._event(
        lead,
        LINE,
        {TALK: kept, outreach.LIFTS: True, "note": how},
        actor=desk.viewer.person_id,
    )
    await desk.db.flush()


async def heard(
    db: AsyncSession,
    lead: Lead,
    channel: str,
    text: str | None,
    *,
    message_id: UUID | None = None,
    written: datetime | None = None,
    now: datetime,
) -> None:
    """One message as it comes in: a stop, what may be one, a plain no or their later yes is kept
    on the lead. A WhatsApp stop, plain or firm, is kept by the WhatsApp inbox itself."""
    place = CHANNEL_WORDS.get(channel, channel)
    if rules.opt_out(text) or rules.firm_stop(text):
        if channel != "whatsapp":
            firm = None if rules.opt_out(text) else await firmly(db, lead, text)
            how = f"{ASKED if firm else 'They asked to stop'} on {place}"
            desk = _desk(db, lead, await behind(db, lead, now))
            await record_stop(desk, lead, channel, how, firm=firm)
        return
    if rules.may_stop(text):
        await rest(db, lead, channel, message_id, text=text, written=written, now=now)
        return
    how = f"They wrote again ({place}). Automatic messages may go again"
    if await ease(db, lead, how, written=written, now=now):
        now += timedelta(milliseconds=1)  # what they say now stands behind that line
    no = rules.not_interested(text)
    if not no and not (
        rules.says_yes(text, after="stop") or rules.says_yes(text, after="not_interested")
    ):
        return
    stands, last = await _stands(db, lead, channel)
    desk = _desk(db, lead, _later(last, now))
    if no:
        if stands is None:
            desk._event(
                lead,
                LINE,
                {TALK: "not_interested", "note": f"They are not interested ({place})"},
                actor=None,
            )
    elif stands in ("stop", "firm") and rules.says_yes(text, after="stop"):
        how = f"They wrote on {place} that we may message them again"
        data: dict[str, Any] = (
            {outreach.WHATSAPP_OPT_IN: True, "how": how}
            if channel == "whatsapp"
            else {outreach.OPT_OUT: channel, "said": False, "how": how}
        )
        desk._event(lead, "edited", data, actor=None)
    elif stands == "not_interested":
        desk._event(
            lead, LINE, {TALK: "open", "note": f"They said yes again ({place})"}, actor=None
        )
    await db.flush()


# ----- whose chat it is ----------------------------------------------------------------------


async def turn(db: AsyncSession, lead: Lead, channel: str, now: datetime | None = None) -> Turn:
    """Whose chat this is on this channel (``brain``)."""
    return await brain.one(db, lead, channel, now)


async def hold(desk: LeadDesk, lead_id: UUID) -> None:
    """A person's message is on its way in this chat, a big file for many seconds: until it is
    on record the AI leaves the lead alone (``runner.settle`` passes it by)."""
    await desk.db.execute(
        select(Lead.id)
        .where(Lead.id == lead_id, Lead.tenant_id == desk.tenant_id)
        .with_for_update()
    )


async def _hold_still(desk: LeadDesk, lead: Lead) -> None:
    """The runner sends under the lead's lock: a tap waits for a message on its way."""
    await desk.db.execute(select(Lead.id).where(Lead.id == lead.id).with_for_update())


# Two taps on the same thing within this are one.
AGAIN: Final = timedelta(seconds=30)


def _line(
    desk: LeadDesk, lead: Lead, channel: str, who: str, words: str, *, keep: bool = False
) -> None:
    place = CHANNEL_WORDS.get(channel, channel)
    data: dict[str, Any] = {TURN: who, "channel": channel, "note": f"{words} ({place})"}
    if keep:
        data[KEEP] = True
    desk._event(lead, LINE, data, actor=desk.viewer.person_id)


def stays(db: AsyncSession, lead: Lead, channel: str, why: str, *, now: datetime) -> None:
    """An answered message became a complaint or a wish for a person: the chat stays with people
    until somebody gives it back, as after any other."""
    words = "They changed a message: a person answers here"
    data = {TURN: "person", WHY: why, "channel": channel}
    note = f"{words} ({CHANNEL_WORDS.get(channel, channel)})"
    _desk(db, lead, now)._event(lead, LINE, {**data, "note": note}, actor=None)


async def hand(
    desk: LeadDesk,
    lead: Lead,
    channel: str,
    who: Literal["ai", "person"],
    *,
    keep: bool = False,
) -> None:
    """ "Take over", "Keep it with me" and "Give back to AI", kept in the lead's history.
    Given back while a message waits, the AI answers that message."""
    await _hold_still(desk, lead)
    if who == "ai":
        # Whoever gives the chat to the AI has read what they wrote. A firm stop asks for its
        # own tap.
        await _read_it(desk, lead)
    now_is = await turn(desk.db, lead, channel, desk.now)
    keep = keep and who == "person"
    if now_is.who == who and (who == "ai" or not keep or now_is.keep):
        # Nothing new for the history; an answer put aside while it was theirs is asked for.
        if who == "ai":
            await ask_again(desk.db, lead, channel, desk.now)
        return
    name = desk.viewer.name or "A teammate"
    words = (
        f"{name} gave this chat to AI"
        if who == "ai"
        else f"{name} keeps this chat"
        if keep
        else f"{name} took over this chat from AI"
    )
    _line(desk, lead, channel, who, words, keep=keep)
    await desk.db.flush()
    if who == "ai":
        await ask_again(desk.db, lead, channel, desk.now)


async def ask_again(db: AsyncSession, lead: Lead, channel: str, now: datetime) -> bool:
    """The answer the AI had put aside while a person had the chat is asked for now, when its
    message is still the newest one and still waits."""
    stands = await turn(db, lead, channel, now)
    if stands.newest_id is None or stands.why in brain.ONLY_A_PERSON:
        return False
    row = await db.scalar(
        select(LeadAiReply)
        .where(
            LeadAiReply.channel == channel,
            LeadAiReply.message_id == stands.newest_id,
            LeadAiReply.mode == "auto",
        )
        .with_for_update()
    )
    aside = [("failed", "person_turn")]
    if not stands.rests:
        aside.append(("handoff", brain.MAY_STOP))
    if row is None or (row.outcome, row.reason) not in aside:
        return False
    # It is asked for only now: the ten minutes an answer may take start here.
    row.outcome, row.reason, row.settled_at, row.created_at = "queued", None, None, now
    await db.flush()
    return True


async def fresh(desk: LeadDesk, lead: Lead, channel: str) -> Turn:
    """This chat's turn once nothing is on its way in it any more, for a tap to act on."""
    await _hold_still(desk, lead)
    return await turn(desk.db, lead, channel, desk.now)


async def mine(desk: LeadDesk, lead: Lead, channel: str) -> None:
    """ "I'll answer": the chat is this person's, and the AI's time starts again."""
    stands = await turn(desk.db, lead, channel, desk.now)
    theirs = stands.who == "person" and stands.by == desk.viewer.person_id
    if theirs and stands.since is not None and desk.now - stands.since < AGAIN:
        return  # the same tap twice
    await _hold_still(desk, lead)
    _line(desk, lead, channel, "person", f"{desk.viewer.name or 'A teammate'} will answer")
    await desk.db.flush()


async def done(desk: LeadDesk, lead: Lead, channel: str) -> None:
    """ "No reply needed": what came in until now waits for nobody any more."""
    await _hold_still(desk, lead)
    if (await turn(desk.db, lead, channel, desk.now)).newest_id is None:
        return
    name = desk.viewer.name or "A teammate"
    place = CHANNEL_WORDS.get(channel, channel)
    desk._event(
        lead,
        LINE,
        {DONE: True, "channel": channel, "note": f"{name} marked: no reply needed ({place})"},
        actor=desk.viewer.person_id,
    )
    await desk.db.flush()


async def crossed(
    desk: LeadDesk,
    lead_id: UUID,
    channel: str,
    seen_id: UUID | None,
    *,
    command_id: UUID,
    ready: bool = False,
) -> str | None:
    """Somebody else answered while this person wrote: said once, before their words go too.
    ``seen_id`` is the newest message on their screen; ``ready`` is an answer sent as it stood:
    nobody needs it twice, and it fits only the words it was written for. The lead stays locked
    until the send is stored, so the AI and a person never answer in the same moment. None: it
    may go."""
    if seen_id is None:
        return None
    lead = await desk.db.get(Lead, lead_id)
    if lead is None or lead.tenant_id != desk.tenant_id:
        return None  # the send says it in its own words
    if not (desk.viewer.can_manage or lead.owner_person_id == desk.viewer.person_id):
        return None  # and so it does here
    await _hold_still(desk, lead)
    if await desk.db.scalar(
        select(
            exists().where(
                LeadEvent.tenant_id == desk.tenant_id, LeadEvent.command_id == command_id
            )
        )
    ):
        return None  # the same send once more
    table: Any = LeadWhatsAppMessage if channel == "whatsapp" else LeadSocialMessage
    seen = await desk.db.get(table, seen_id)
    if seen is None or seen.tenant_id != desk.tenant_id:
        return None
    chat = [
        table.tenant_id == desk.tenant_id,
        table.lead_id == lead.id,
        *([] if channel == "whatsapp" else [table.channel == channel]),
        table.kind.not_in(("reaction", "comment")),
    ]
    theirs = [counts.message_asks()] if channel == "whatsapp" else []
    if ready and await desk.db.scalar(
        select(
            exists().where(
                *chat, *theirs, table.direction == "in", table.created_at > seen.created_at
            )
        )
    ):
        return "They wrote again. Read it first."
    # Their own words just before these are no reason to ask; a ready answer goes only once.
    by_person = table.auto.is_(None)
    if not ready:
        by_person = and_(by_person, table.sent_by_person_id.is_distinct_from(desk.viewer.person_id))
    auto = await desk.db.execute(
        select(table.auto, table.sent_by_person_id)
        .where(
            *chat,
            table.direction == "out",
            or_(table.status != "failed", table.error_code == whatsapp.INTERRUPTED),
            table.created_at > seen.created_at,
            table.id != seen.id,
            table.id.not_in(brain.told(lead.id)),
            or_(table.auto == "ai_reply", by_person),
        )
        .order_by(table.created_at.desc())
        .limit(1)
    )
    found = auto.first()
    if found is None:
        return None
    if found[0] == "ai_reply":
        return "AI just answered them. Read it, then send yours if it's still needed."
    if found[1] is None:
        return "They were just answered from the phone. Read it, then send yours if needed."
    return "A teammate just answered them. Read it, then send yours if it's still needed."


# ----- how much ------------------------------------------------------------------------------


async def full(db: AsyncSession, lead: Lead, channel: str, now: datetime) -> bool:
    """This chat had its automatic messages for the day (India time)."""
    table: Any
    if channel == "whatsapp":
        table, mine = LeadWhatsAppMessage, [await whatsapp.lead_chat_filter(db, lead)]
    else:
        table = LeadSocialMessage
        mine = [
            LeadSocialMessage.tenant_id == lead.tenant_id,
            LeadSocialMessage.lead_id == lead.id,
            LeadSocialMessage.channel == channel,
        ]
    sent = await db.scalar(
        select(func.count())
        .select_from(table)
        .where(
            *mine,
            table.direction == "out",
            table.auto.is_not(None),
            or_(table.status != "failed", table.error_code == whatsapp.INTERRUPTED),
            table.created_at >= admin_settings.period_start("daily", now),
        )
    )
    return int(sent or 0) >= admin_settings.CHAT_DAY


async def closed(db: AsyncSession, lead: Lead, channel: str, now: datetime) -> str | None:
    """Why the AI may not write in this chat by itself, as a reply's reason (None: it may)."""
    stands, data = await _stands(db, lead, channel)
    if stands == "stop":
        return "opt_out"
    if stands == "not_interested":
        return "not_interested"
    if stands == "firm":
        return brain.MAY_STOP
    whose = await turn(db, lead, channel, now)
    if stands == "rests":
        # Where the AI leads, it reads that very message itself, twice where it must, and may ask
        # them once. Nothing else of it goes while the doubt stands.
        leads = (await brain.company(db, lead.tenant_id))[channel].leads
        if not leads or data.get(brain.RESTS) != str(whose.newest_id):
            return brain.MAY_STOP
    if whose.why in brain.ONLY_A_PERSON and whose.state == "waiting_for_person":
        return whose.why
    if whose.who == "person":
        return "person_turn"  # somebody who only types holds the sending (runner.settle)
    return "chat_cap" if await full(db, lead, channel, now) else None


async def may_send_fixed(
    db: AsyncSession, lead_id: UUID | None, channel: str, now: datetime
) -> bool:
    """Whether a fixed text (first reply, after hours, a comment's answer) may go."""
    lead = await db.get(Lead, lead_id) if lead_id is not None else None
    if lead is None:
        return lead_id is None
    return await standing(db, lead, channel) is None and not await full(db, lead, channel, now)


# ----- the AI or a fixed text, never both ----------------------------------------------------


def greeting(text: str | None) -> bool:
    """Only a hello, with nothing asked."""
    return rules.greeting_reply(text or "", names=()) is not None


async def question_before(db: AsyncSession, channel: str, message_id: UUID) -> bool:
    """They asked something just before this hello and nobody answered: the AI's to answer."""
    table: Any = LeadWhatsAppMessage if channel == "whatsapp" else LeadSocialMessage
    message = await db.get(table, message_id)
    if message is None:
        return False
    chat = (
        (table.number_id == message.number_id, table.wa_id == message.wa_id)
        if channel == "whatsapp"
        else (
            table.account_id == message.account_id,
            table.channel == message.channel,
            table.user_id == message.user_id,
        )
    )
    earlier = await db.scalars(
        select(table)
        .where(
            *chat,
            table.id != message.id,
            table.created_at <= message.created_at,
            table.created_at >= message.created_at - AI_LOOK_BACK,
            table.kind.not_in(("comment", "reaction")),
            *(
                [or_(table.direction == "out", counts.message_asks())]
                if channel == "whatsapp"
                else []
            ),
        )
        .order_by(table.created_at.desc())
        .limit(10)
    )
    for row in earlier.all():
        if row.direction == "out":
            return False
        if row.body and not greeting(row.body):
            return True
    return False


async def ai_on(db: AsyncSession, tenant_id: UUID, channel: str) -> bool:
    """The AI answers on this channel by itself for this company."""
    config, _ = await admin_settings.read(db)
    if not config["enabled"]:
        return False
    saved = await db.get(LeadDeskSettings, tenant_id)
    settings = rules.read((saved.config if saved else None) or {})
    return settings.mode == "auto" and settings.has_profile and channel in settings.channels


async def ai_has(
    db: AsyncSession,
    lead_id: UUID | None,
    channel: str,
    message_id: UUID,
    text: str | None,
    written: datetime,
    now: datetime,
) -> bool:
    """The AI answers this message by itself, or did: no fixed text for it."""
    if lead_id is None or not text:
        return False
    if greeting(text) and not await question_before(db, channel, message_id):
        return False
    row = await db.scalar(
        select(LeadAiReply).where(
            LeadAiReply.channel == channel,
            LeadAiReply.message_id == message_id,
            LeadAiReply.mode == "auto",
        )
    )
    if row is not None:
        return row.outcome in ("queued", "drafted", "sent") or row.sent_message_id is not None
    if written < now - AI_LOOK_BACK:
        return False
    lead = await db.get(Lead, lead_id)
    if lead is None or not await ai_on(db, lead.tenant_id, channel):
        return False
    return await closed(db, lead, channel, now) is None


async def fixed_has(
    db: AsyncSession,
    lead: Lead,
    channel: str,
    message_id: UUID,
    now: datetime,
) -> bool:
    """A fixed text is about to answer this hello: the AI leaves it alone."""
    if not await may_send_fixed(db, lead.id, channel, now):
        return False
    saved = await db.get(LeadDeskSettings, lead.tenant_id)
    hours = work_hours.parse((saved.config if saved else None) or {})
    outside = hours is not None and not work_hours.inside(hours, now)
    if channel == "whatsapp":
        message = await db.get(LeadWhatsAppMessage, message_id)
        number = await db.get(LeadWhatsAppNumber, message.number_id) if message else None
        if message is None or number is None or number.status != "active":
            return False
        rule = whatsapp.number_config(number)["out_of_hours"]
        if not (outside and rule["on"] and rule["text"]):
            return False
        said_lately = await db.scalar(
            select(
                exists().where(
                    LeadWhatsAppMessage.number_id == number.id,
                    LeadWhatsAppMessage.wa_id == message.wa_id,
                    LeadWhatsAppMessage.direction == "out",
                    LeadWhatsAppMessage.auto == "out_of_hours",
                    LeadWhatsAppMessage.created_at >= now - AFTER_HOURS_EVERY,
                )
            )
        )
        return not said_lately
    from ac_platform.lead_desk.social import inbox as social

    written = await db.get(LeadSocialMessage, message_id)
    page = await db.get(LeadSocialAccount, written.account_id) if written else None
    if written is None or page is None or page.status != "active":
        return False
    config = social.account_config(page)
    same = (
        LeadSocialMessage.account_id == page.id,
        LeadSocialMessage.channel == channel,
        LeadSocialMessage.user_id == written.user_id,
    )
    if config["first_reply"]["on"] and config["first_reply"]["text"]:
        earlier = await db.scalar(
            select(
                exists().where(
                    *same,
                    LeadSocialMessage.id != written.id,
                    LeadSocialMessage.kind != "comment",
                    LeadSocialMessage.created_at <= written.created_at,
                )
            )
        )
        if not earlier and written.created_at >= now - social.FIRST_REPLY_WITHIN:
            return True
    rule = config["out_of_hours"]
    if not (outside and rule["on"] and rule["text"]):
        return False
    return not await db.scalar(
        select(
            exists().where(
                *same,
                LeadSocialMessage.direction == "out",
                LeadSocialMessage.auto == "out_of_hours",
                LeadSocialMessage.created_at >= now - AFTER_HOURS_EVERY,
            )
        )
    )
