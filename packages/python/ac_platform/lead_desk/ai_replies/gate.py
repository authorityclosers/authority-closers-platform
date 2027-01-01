"""One place that decides whether anything automatic may go to a person.

- ``standing``: they said STOP on any channel (written by them, noted by a seller, or told
  to an outside sender), or they plainly said no. Only their own later yes opens it again:
  written by them, or recorded by a seller with how they said it.
- A wish for no more messages has three strengths. "stop": the message is one plain command, and
  nobody writes to them. "firm": they said it inside a longer message; nothing automatic goes, on
  any channel, until their yes or a teammate's "Not a stop", and a person may answer. "rests": it
  may be one; what they write next, a teammate's answer or the same tap lifts it.
- A message counts from when it was written, and never from later than when it reached us. One
  that is settled late says nothing against a yes that was written after it and came after it, nor
  against a teammate who had read it (``Wrote``). A stop that comes after a yes and says that it is
  from before it is never passed over, for a clock may be wrong: what is automatic rests as after a
  firm one, and a person reads it.
- A tap or an answer lifts only what was on that person's screen.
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
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Final, Literal
from uuid import UUID, uuid4

from sqlalchemy import and_, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk import merging, outreach, permission, purposes
from ac_platform.lead_desk.ai_replies import admin_settings, brain, rules
from ac_platform.lead_desk.ai_replies.brain import DONE, KEEP, LINE, TURN, WHY, Turn
from ac_platform.lead_desk.errors import DeskError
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
# On a line that a message of theirs made: which one (with ``_WRITTEN``).
MESSAGE: Final = "ai_message"
# On the line of a teammate's "Not a stop": the newest message they had read.
READ: Final = "ai_read"
# On the line of a teammate's answer that is on its way (``brain.ANSWER``: its message): the
# newest message of theirs that was on the screen.
SEEN: Final = "ai_seen"
WROTE_AGAIN: Final = "They wrote again. Read it first."
READ_FIRST: Final = "May want no more messages. Read it first."
# How a firm stop came, on its line of the history.
ASKED: Final = "They wrote of no more messages"
# The fixed texts look back this long; the AI answers for ten minutes (service.AUTO_WITHIN).
FIXED_LOOK_BACK: Final = timedelta(minutes=30)
AI_LOOK_BACK: Final = timedelta(minutes=10)
AFTER_HOURS_EVERY: Final = timedelta(hours=12)
TOLD_AGAIN: Final = timedelta(days=8)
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


async def _by_lines(
    db: AsyncSession, lead: Lead, channel: str | None = None
) -> tuple[brain.Word | None, Mapping[str, Any], datetime | None]:
    """What the history of the lead says about writing to them, and since when."""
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
    return brain.stands(lines.tuples().all(), channel)


async def _stands(
    db: AsyncSession, lead: Lead, channel: str | None = None
) -> tuple[Standing | None, Mapping[str, Any]]:
    whole = await merging.spoken_on(db, lead.id)
    said, data, at = await _by_lines(db, lead, channel)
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


async def no_at(db: AsyncSession, lead: Lead) -> datetime | None:
    """When the line was made that speaks against writing to them, a doubt or a plain no too."""
    word, data = await _stands(db, lead)
    at = data.get(_AT)
    return at if word is not None and isinstance(at, datetime) else None


async def rests(db: AsyncSession, lead: Lead) -> bool:
    """They may want no more messages: a campaign, a sequence, a reminder and every other
    automatic message leaves them alone. Asked right before each one goes."""
    return await standing(db, lead) in ("rests", "firm")


@dataclass(frozen=True, slots=True)
class Wrote:
    """A message of theirs that is read now: when they wrote it, and when it reached us. Nobody
    wrote it later than that, whatever its clock says."""

    id: UUID | None
    written: datetime
    arrived: datetime
    changed: bool = False  # its words are others than the ones that came first

    def __post_init__(self) -> None:
        object.__setattr__(self, "written", min(self.written, self.arrived))

    def mark(self) -> dict[str, Any]:
        named = {MESSAGE: str(self.id)} if self.id is not None else {}
        return {**named, _WRITTEN: self.written.isoformat()}


def _table(channel: str) -> Any:
    return LeadWhatsAppMessage if channel == "whatsapp" else LeadSocialMessage


def _changed_at(channel: str, message: Any) -> datetime | None:
    """When they wrote other words for it (WhatsApp only)."""
    if channel != "whatsapp":
        return None
    return _moment((message.media or {}).get(whatsapp.EDITED))


def _moment(raw: Any) -> datetime | None:
    try:
        return datetime.fromisoformat(str(raw)) if raw else None
    except ValueError:
        return None


async def _wrote(
    db: AsyncSession, lead: Lead, channel: str, message_id: UUID | None
) -> Wrote | None:
    message = await db.get(_table(channel), message_id) if message_id is not None else None
    if message is None or message.tenant_id != lead.tenant_id:
        return None
    changed = _changed_at(channel, message)
    came = _moment((message.media or {}).get(whatsapp.EDIT_CAME)) if changed is not None else None
    return Wrote(
        message.id,
        changed or message.meta_time or message.created_at,
        came or changed or message.created_at,
        changed is not None,
    )


async def arrival(
    db: AsyncSession, lead: Lead, channel: str, message_id: UUID | None, now: datetime
) -> datetime:
    """When what comes in now reached us, read under the lead's lock: not before any word about
    writing to them, or any message of theirs, that is on record by now, whoever read a clock
    first. A yes that was kept in the same moment is then none that came after it."""
    await db.execute(select(Lead.id).where(Lead.id == lead.id).with_for_update())
    table = _table(channel)
    others = await db.scalar(
        select(func.max(table.created_at)).where(
            table.tenant_id == lead.tenant_id,
            table.lead_id.in_(await merging.spoken_on(db, lead.id)),
            table.direction == "in",
            table.id != (message_id or uuid4()),
            table.created_at > now,
        )
    )
    lines = [at for data, at in await _said_since(db, lead, now) if brain.spoken(data) is not None]
    return max(now, others or now, *lines)


async def _said_since(db: AsyncSession, lead: Lead, since: datetime) -> list[brain.Said]:
    """The lines of the history from here on, the newest first. Meta's clock is not ours, so a
    minute more."""
    lines = await db.execute(
        select(LeadEvent.data, LeadEvent.created_at)
        .where(
            LeadEvent.tenant_id == lead.tenant_id,
            LeadEvent.lead_id.in_(await merging.spoken_on(db, lead.id)),
            LeadEvent.kind.in_(("edited", LINE)),
            LeadEvent.created_at >= since - timedelta(minutes=1),
        )
        .order_by(LeadEvent.created_at.desc())
        .limit(2000)
    )
    return [(data or {}, at) for data, at in lines.tuples()]


def _agrees_on(data: Mapping[str, Any], channel: str) -> bool:
    if channel == "whatsapp":
        return data.get(outreach.WHATSAPP_OPT_IN) is True
    return data.get(outreach.OPT_OUT) == channel and data.get("said", True) is False


def _second(at: datetime) -> datetime:
    return at.replace(microsecond=0)


async def _yes_lines(
    db: AsyncSession, lead: Lead, channel: str, said: Wrote
) -> list[tuple[datetime, bool]]:
    """The lines of a yes on this channel that is dated after this message, and whether it came
    after it too. Meta tells whole seconds, so of two in one second the one that came last is the
    later one."""
    found = []
    for data, at in await _said_since(db, lead, said.written):
        if _agrees_on(data, channel):
            written = min(_moment(data.get(_WRITTEN)) or at, at)
            later = at > said.arrived
            if written > said.written and (later or _second(written) > said.written):
                found.append((at, later))
    return found


async def yes_to(
    db: AsyncSession, lead: Lead, channel: str, said: Wrote, *, after: str = "stop"
) -> Literal["since", "unsure"] | None:
    """Whether they said yes on this channel after they wrote this message. "since": it was
    written after it and reached us after it, so an older stop never wins over it. "unsure": it
    was here already when the message came, which only says that it is older. When in doubt the
    stop counts, also in one and the same moment."""
    lines = await _yes_lines(db, lead, channel, said)
    if any(later for _, later in lines):
        return "since"
    # A yes makes no line while nothing stands against it: then the message itself says it.
    table = _table(channel)
    at = func.least(func.coalesce(table.meta_time, table.created_at), table.created_at)
    later = await db.execute(
        select(table.body, table.created_at, at)
        .where(
            table.id != (said.id or uuid4()),
            table.tenant_id == lead.tenant_id,
            table.lead_id.in_(await merging.spoken_on(db, lead.id)),
            *([] if channel == "whatsapp" else [table.channel == channel]),
            table.direction == "in",
            table.kind.not_in(("reaction", "comment")),
            table.body.is_not(None),
            at > said.written,
        )
        .order_by(at.desc())
        .limit(200)
    )
    here = [
        (came, written)
        for body, came, written in later.tuples()
        if rules.says_yes(body, after=after)
    ]
    if any(came > said.arrived for came, _ in here):
        return "since"
    before = lines or any(_second(written) > said.written for _, written in here)
    return "unsure" if before else None


async def _found_no_stop(db: AsyncSession, lead: Lead, channel: str, said: Wrote) -> bool:
    """A teammate who had this message on the screen said that it was no stop."""
    if said.changed:
        return False  # when its new words came is not known
    return any(
        data.get(READ) and data.get("channel") == channel and at >= said.arrived
        for data, at in await _said_since(db, lead, said.arrived)
    )


async def over(db: AsyncSession, lead: Lead, channel: str, message_id: UUID | None) -> bool:
    """What this message said against writing to them no longer counts: they said yes since, or a
    teammate read it and it was no stop."""
    said = await _wrote(db, lead, channel, message_id)
    return said is not None and await _is_over(db, lead, channel, said)


async def _is_over(db: AsyncSession, lead: Lead, channel: str, said: Wrote) -> bool:
    return await yes_to(db, lead, channel, said) == "since" or await _found_no_stop(
        db, lead, channel, said
    )


async def known(db: AsyncSession, lead: Lead, said: Wrote) -> bool:
    """A stop of this very message is a line of the history already."""
    return any(
        data.get(MESSAGE) == str(said.id) for data, _ in await _said_since(db, lead, said.written)
    )


async def strength(
    db: AsyncSession, lead: Lead, channel: str, text: str | None, said: Wrote
) -> dict[str, Any] | None:
    """How a stop is kept that has just come in, with the lead locked: None for a plain one,
    else what a firm one carries (``firmly``). One that is dated before a yes we have is firm at
    most, so that a person reads it; it is never nothing."""
    plain = rules.opt_out(text) and await yes_to(db, lead, channel, said) is None
    return None if plain else await firmly(db, lead, text)


async def record_stop(
    desk: LeadDesk,
    lead: Lead,
    channel: str,
    how: str,
    *,
    firm: Mapping[str, Any] | None = None,
    said: Wrote | None = None,
) -> None:
    """Their stop, on the channel they said it and on WhatsApp, where templates and campaigns
    read it. ``firm``: see ``firmly``."""
    mark = said.mark() if said is not None else None
    await outreach.record_opt_out(desk, lead, channel, how, firm=firm, mark=mark)
    if channel != "whatsapp":
        await outreach.record_opt_out(desk, lead, "whatsapp", how, firm=firm, mark=mark)


async def settle_stop(
    desk: LeadDesk, lead: Lead, channel: str, how: str, message_id: UUID | None
) -> bool:
    """A stop that was read in this message, now or minutes after it came. False, and nothing is
    recorded: they said yes since, a teammate read it and it was none, or it was recorded when it
    came and is over. False too for one that is dated before a yes and came after it: it holds
    what is automatic, and a person reads it."""
    said = await _wrote(desk.db, lead, channel, message_id)
    if said is None:
        await record_stop(desk, lead, channel, how)
        return True
    if await _is_over(desk.db, lead, channel, said):
        return False
    # By the history alone: the row that is settled here says a stop already.
    stands = (await _by_lines(desk.db, lead, channel))[0]
    heard_it = await known(desk.db, lead, said)
    if heard_it and stands not in ("stop", "firm"):
        return False
    if stands != "stop" and await yes_to(desk.db, lead, channel, said) == "unsure":
        if not heard_it:
            late = _desk(desk.db, lead, await behind(desk.db, lead, desk.now))
            firm = {outreach.FIRM: True}
            how = f"{ASKED} on {CHANNEL_WORDS.get(channel, channel)}"
            await record_stop(late, lead, channel, how, firm=firm, said=said)
        return False  # what is automatic rests, and the caller asks for a person
    elsewhere = None
    if channel != "whatsapp":
        lines = await _yes_lines(desk.db, lead, "whatsapp", said)
        elsewhere = next((at for at, later in lines if later), None)
    if elsewhere is not None:
        # Their later yes on WhatsApp stands there; here the stop does, from before it.
        before = _desk(desk.db, lead, elsewhere - timedelta(microseconds=1))
        await outreach.record_opt_out(before, lead, channel, how, mark=said.mark())
        return True
    late = _desk(desk.db, lead, await behind(desk.db, lead, desk.now))
    await record_stop(late, lead, channel, how, said=said)
    return True


async def holds(db: AsyncSession, lead: Lead, message_id: UUID | None) -> bool:
    """The firm stop that stands came with this very message, however old it says it is."""
    word, data = await _stands(db, lead)
    return word == "firm" and message_id is not None and data.get(MESSAGE) == str(message_id)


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
    automatic rests, on every channel, until ``ease``. Never over a stop, plain or firm.
    ``written``: it came in just now, so it counts whatever its clock says; without it, it is read
    again minutes later."""
    if {"stop", "firm"} & {await standing(db, lead), await standing(db, lead, channel)}:
        return False
    if written is None and await over(db, lead, channel, message_id):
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
            _WRITTEN: min(written or now, now).isoformat(),
            **({_BEFORE: before} if before else {}),
            "note": f"{READ_FIRST} Automatic messages rest ({place})",
        },
        actor=None,
    )
    await db.flush()
    return True


async def ring(
    db: AsyncSession, lead: Lead, channel: str, now: datetime, *, always: bool = False
) -> None:
    """What may be a stop waits for a person. Where the AI answers by itself its runner calls one
    (``notices.handed_over``); with the AI off nobody else would."""
    from ac_platform.lead_desk.ai_replies import notices

    if always or not await ai_on(db, lead.tenant_id, channel):
        await notices.may_stop(db, lead, channel, now)


async def told(db: AsyncSession, lead: Lead, how: str, at: datetime, now: datetime) -> bool:
    """This stop, which came with no message of theirs, is a line of the history already: the
    same words with the same moment. Meta tells a thing again for some days; one that is dated
    further back is never taken for it, so that no stop is lost to a wrong clock."""
    if not timedelta(0) <= now - at <= TOLD_AGAIN:
        return False
    return any(
        data.get("how") == how and not data.get(MESSAGE) and _moment(data.get(_WRITTEN)) == at
        for data, _ in await _said_since(db, lead, at)
    )


async def ease(
    db: AsyncSession,
    lead: Lead,
    how: str,
    *,
    by: UUID | None = None,
    written: datetime | None = None,
    read: Mapping[str, Any] | None = None,
    now: datetime,
) -> bool:
    """What is automatic may go again: they wrote something else, or a person answered or said
    so. A plain no from before stands as it did, and no stop is lifted here, plain or firm.
    ``written``: when the message that lifts it was written; one from before the doubt lifts
    nothing. ``read``: what stood on the screen of the teammate who says that it was none."""
    stands, data = await _stands(db, lead)
    if stands != "rests":
        return False
    since = _moment(data.get(_WRITTEN))
    if written is not None and since is not None and written < since:
        return False
    kept = "not_interested" if data.get(_BEFORE) == "not_interested" else "open"
    _desk(db, lead, _later(data, now))._event(
        lead, LINE, {TALK: kept, **(read or {}), "note": how}, actor=by
    )
    await db.flush()
    return True


async def _saw(db: AsyncSession, lead: Lead, channel: str, seen_id: UUID | None) -> bool:
    """Whether the message that nobody is sure of was on a screen whose newest message was
    ``seen_id``. One they changed since it came may have shown its old words there."""
    stands, data = await _stands(db, lead)
    if stands != "rests" or seen_id is None:
        return False
    table = _table(channel)
    seen = await db.get(table, seen_id)
    if seen is None or seen.tenant_id != lead.tenant_id:
        return False
    try:
        doubt = await db.get(table, UUID(str(data.get(brain.RESTS))))
    except ValueError:
        doubt = None
    if doubt is None or _changed_at(channel, doubt) is not None:
        return False  # it came on another channel, or its words are new
    if channel != "whatsapp" and (doubt.channel, seen.channel) != (channel, channel):
        return False  # Messenger and Instagram are two chats, side by side in one table
    return bool(doubt.created_at <= seen.created_at)


async def answered(
    db: AsyncSession,
    lead: Lead,
    channel: str,
    seen_id: UUID | None,
    *,
    by: UUID | None = None,
    name: str | None = None,
    now: datetime,
) -> bool:
    """A person of the company wrote to them. Whoever had their words on the screen has read them
    (``seen_id``: the newest message there), so nothing rests any more; who wrote without them
    lifts nothing."""
    if not await _saw(db, lead, channel, seen_id):
        return False
    how = f"{name or 'Somebody'} answered. Automatic messages may go again"
    return await ease(db, lead, how, by=by, now=now)


async def answers(
    desk: LeadDesk, lead: Lead, channel: str, message_id: UUID, seen_id: UUID | None
) -> None:
    """A teammate's answer is on its way. What rests goes on resting until it reached them
    (``reached``); kept until then is which message of theirs the teammate had read."""
    if not await _saw(desk.db, lead, channel, seen_id):
        return
    name, place = desk.viewer.name or "Somebody", CHANNEL_WORDS.get(channel, channel)
    note = f"{name} answered. Automatic messages may go again once it reaches them ({place})"
    desk._event(
        lead,
        LINE,
        {brain.ANSWER: str(message_id), SEEN: str(seen_id), "channel": channel, "note": note},
        actor=desk.viewer.person_id,
    )
    await desk.db.flush()


async def reached(
    db: AsyncSession, lead: Lead, message_id: UUID, sent: datetime, *, now: datetime
) -> bool:
    """A teammate's answer reached them: nothing rests any more, unless they wrote something
    since that nobody is sure of. Told twice it changes nothing more."""
    kept = (
        await db.execute(
            select(LeadEvent.data, LeadEvent.actor_person_id)
            .where(
                LeadEvent.tenant_id == lead.tenant_id,
                LeadEvent.lead_id.in_(await merging.spoken_on(db, lead.id)),
                LeadEvent.kind == LINE,
                LeadEvent.data[brain.ANSWER].as_string() == str(message_id),
                LeadEvent.created_at >= sent - timedelta(minutes=1),
            )
            .limit(1)
        )
    ).first()
    if kept is None:
        return False
    data, by = kept
    # What they write meanwhile is kept under the same lock, so it is seen here.
    await db.execute(select(Lead.id).where(Lead.id == lead.id).with_for_update())
    if not await _saw(db, lead, str(data.get("channel")), UUID(str(data.get(SEEN)))):
        return False
    how = "The answer reached them. Automatic messages may go again"
    return await ease(db, lead, how, by=by, now=now)


def _read_words(desk: LeadDesk) -> str:
    return f"{desk.viewer.name or 'A teammate'} read it: automatic messages may go again"


async def go_on(
    desk: LeadDesk,
    lead: Lead,
    channel: str,
    *,
    message_id: UUID | None,
    held: datetime | None,
) -> None:
    """One tap, "Not a stop": what is automatic may go again, on every channel. Never after a
    plain stop. ``message_id`` and ``held``: the newest message and the hold on that screen; with
    another one here by now nothing is lifted."""
    now_is = await fresh(desk, lead, channel)
    if now_is.newest_id != message_id:
        raise DeskError(
            409, WROTE_AGAIN if now_is.newest_id is not None else "Somebody answered them already."
        )
    if not now_is.rests:
        return
    if held != now_is.held:
        raise DeskError(409, WROTE_AGAIN)
    stands, data = await _stands(desk.db, lead)
    read, how = {READ: str(message_id or "-"), "channel": channel}, _read_words(desk)
    if not await ease(desk.db, lead, how, by=desk.viewer.person_id, read=read, now=desk.now):
        said = await outreach.stops(desk.db, lead.tenant_id, lead.id)
        if stands == "stop" or not any(said.values()):
            return
        kept = "not_interested" if data.get(_BEFORE) == "not_interested" else "open"
        _desk(desk.db, lead, _later(data, desk.now))._event(
            lead,
            LINE,
            {TALK: kept, outreach.LIFTS: True, **read, "note": how},
            actor=desk.viewer.person_id,
        )
        await desk.db.flush()
    await _unread_elsewhere(desk, lead, channel, data.get(brain.RESTS))


async def _unread_elsewhere(desk: LeadDesk, lead: Lead, channel: str, doubt: Any) -> None:
    """What they wrote on another channel, and nobody has read there, holds on."""
    db = desk.db
    facts, _ = await brain.collect(db, lead.tenant_id, [lead], desk.now)
    for (_, other), found in facts.items():
        for one in found.waiting if other != channel else []:
            said = await _wrote(db, lead, other, one.id)
            if said is None or await _is_over(db, lead, other, said):
                continue
            if rules.opt_out(one.text) or rules.firm_stop(one.text):
                how = f"{ASKED} on {CHANNEL_WORDS.get(other, other)}"
                firm = await firmly(db, lead, one.text)
                late = _desk(db, lead, await behind(db, lead, desk.now))
                await record_stop(late, lead, other, how, firm=firm, said=said)
            elif rules.may_stop(one.text) or str(one.id) == doubt:
                at = said.written
                await rest(db, lead, other, one.id, text=one.text, written=at, now=desk.now)


async def _no_since(db: AsyncSession, lead: Lead, channel: str, said: Wrote) -> bool:
    """The no that stands here was written after this message of theirs. One that names no
    moment (an outside tool's, or a teammate's) counts from when it was kept, to the second as
    Meta tells it."""
    for data, at in await _said_since(db, lead, said.written):
        word = brain.spoken(data)
        written = _moment(data.get(_WRITTEN)) or _second(at)
        if word not in ("stop", "firm", "not_interested"):
            continue
        here = data.get(outreach.OPT_OUT, "whatsapp") if word != "not_interested" else channel
        if here == channel and written > said.written:
            return True
    return False


async def heard(
    db: AsyncSession,
    lead: Lead,
    channel: str,
    text: str | None,
    *,
    message_id: UUID | None = None,
    written: datetime | None = None,
    now: datetime,
    phone: str | None = None,
) -> None:
    """One message as it comes in: a stop, what may be one, a plain no or their later yes is kept
    on the lead. A WhatsApp stop, plain or firm, is kept by the WhatsApp inbox itself. ``phone``:
    the WhatsApp number it came from."""
    place = CHANNEL_WORDS.get(channel, channel)
    said = Wrote(message_id, written or now, now)
    if rules.opt_out(text) or rules.firm_stop(text):
        if channel != "whatsapp":
            firm = await strength(db, lead, channel, text, said)
            how = f"{ASKED if firm else 'They asked to stop'} on {place}"
            desk = _desk(db, lead, await behind(db, lead, now))
            await record_stop(desk, lead, channel, how, firm=firm, said=said)
            if firm:
                await ring(db, lead, channel, now)
        return
    if rules.may_stop(text):
        if await rest(db, lead, channel, message_id, text=text, written=said.written, now=now):
            await ring(db, lead, channel, now)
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
        if stands is None and await yes_to(db, lead, channel, said, after="not_interested"):
            # Dated before a yes that was here already: a person reads which of them counts.
            if await rest(db, lead, channel, message_id, written=said.written, now=now):
                await ring(db, lead, channel, now)
        elif stands is None:
            desk._event(
                lead,
                LINE,
                {
                    TALK: "not_interested",
                    **said.mark(),
                    "note": f"They are not interested ({place})",
                },
                actor=None,
            )
        await db.flush()
        return
    if await _no_since(db, lead, channel, said):
        return  # Meta brought this yes late, and they wrote their no after it
    data: dict[str, Any] | None = None
    if rules.says_yes(text, after="stop"):
        how = f"They wrote on {place} that we may message them again"
        came_from = await permission.merged_from(desk, lead, phone)
        if came_from is not None:
            # Where people are asked first, a merged lead's number lifts its own stop only.
            data = await permission.start(desk, lead, came_from, how)
        elif stands in ("stop", "firm"):
            data = (
                {outreach.WHATSAPP_OPT_IN: True, "how": how}
                if channel == "whatsapp"
                else {outreach.OPT_OUT: channel, "said": False, "how": how}
            )
    if data is not None:
        desk._event(lead, "edited", {**data, **said.mark()}, actor=None)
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
    seen_id: UUID | None = None,
) -> None:
    """ "Take over", "Keep it with me" and "Give back to AI", kept in the lead's history.
    Given back while a message waits, the AI answers that message. ``seen_id``: the newest
    message on the screen of whoever gives it back."""
    now_is = await fresh(desk, lead, channel)
    if who == "ai" and now_is.rests and seen_id is not None and now_is.newest_id != seen_id:
        raise DeskError(409, WROTE_AGAIN)
    if who == "ai" and await _saw(desk.db, lead, channel, seen_id):
        # Whoever read it and gives the chat to the AI says that it was no stop. A firm one asks
        # for its own tap.
        await ease(desk.db, lead, _read_words(desk), by=desk.viewer.person_id, now=desk.now)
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
        return WROTE_AGAIN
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


async def buys(db: AsyncSession, lead: Lead) -> bool:
    """The company sells to them: the AI writes as its seller, so to nobody else."""
    saved = await db.get(LeadDeskSettings, lead.tenant_id)
    return purposes.buys(saved.config if saved else None, lead)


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
    if whose.who == "person" or not await buys(db, lead):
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
