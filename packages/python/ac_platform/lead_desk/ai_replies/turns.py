"""What a chat shows about its turn: the line above the box, the answer that stands ready, the
follow-up they asked for or we promised, and what happened while the seller was away. All from
what is stored; no AI is asked here.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Final, Literal
from uuid import UUID, uuid5

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk import outreach
from ac_platform.lead_desk.ai_replies import (
    brain,
    closing,
    gate,
    intent,
    offers,
    plain_time,
    rules,
    service,
    when,
)
from ac_platform.lead_desk.chats.models import LeadChatRead
from ac_platform.lead_desk.models import (
    Lead,
    LeadAiReply,
    LeadDeskSettings,
    LeadEvent,
    LeadSocialMessage,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.store import DeskError, LeadDesk, owner_names
from ac_platform.lead_desk.vocabulary import CLOSED_STAGES
from ac_platform.lead_desk.whatsapp import counts
from ac_platform.lead_desk.whatsapp import inbox as whatsapp
from ac_platform.lead_desk.whatsapp.things_http import ThingView, thing_view

# A look this fresh is the one they are taking now.
THIS_LOOK: Final = timedelta(minutes=2)
LOOK_BACK: Final = timedelta(days=7)
ASKED_WITHIN: Final = timedelta(days=2)
# So many of our own last messages are read for a promise.
OURS_READ: Final = 60
# The history line that puts a promise away; its value is our message.
PUT_AWAY: Final = "promise_put_away"
# A follow-up this near is the one they asked for.
NEAR: Final = timedelta(minutes=30)
# So much of the message that waits goes with every chat of the list.
SAID: Final = 400
# Where a company set no work hours.
USUAL_HOURS: Final = work_hours.WorkHours(*outreach.DEFAULT_HOURS, pause_leads=False)


class _View(BaseModel):
    model_config = ConfigDict(populate_by_name=True)


class TurnView(_View):
    """Whose turn a chat is on one channel. ``who`` answers the next message, ``state`` says
    how things stand; ``name`` is the teammate who has it (None: you, or nobody known)."""

    who: Literal["ai", "person"]
    why: str | None = None
    name: str | None = None
    state: brain.State = "quiet"
    since: datetime | None = None
    back_at: datetime | None = Field(default=None, alias="backAt")
    keep: bool = False
    # A teammate who types in this chat now.
    writing: str | None = None
    waiting_since: datetime | None = Field(default=None, alias="waitingSince")
    newest_id: UUID | None = Field(default=None, alias="newestId")
    count: int = 0
    # The message that waits, as they wrote it, or what it is: ours may be the newer one.
    said: str | None = None
    kind: str | None = None
    # They may want no more messages: read it first. An answer, or one tap, lifts it.
    rests: bool = False
    # They wrote so inside a longer message: only their yes, or that tap, lifts it.
    firm: bool = False
    # Which one of these the screen shows: that tap names it.
    held: datetime | None = None
    # A teammate answered: it is lifted once their answer has arrived.
    answered: bool = False


class ReadyView(_View):
    """The answer that stands ready for the newest message; ``byAi`` False: a plain line."""

    message_id: UUID = Field(alias="messageId")
    text: str
    by_ai: bool = Field(alias="byAi")


class OfferButton(_View):
    title: str
    # The thing of the shelf it asks for; None: the words themselves are the answer.
    thing: str | None = None


class OfferView(ReadyView):
    """The same with what goes along: seen whole, then sent whole."""

    thing: ThingView | None = None
    buttons: list[OfferButton] = Field(default_factory=list)


def offer_view(message_id: UUID, text: str, by_ai: bool, shown: offers.Shown) -> OfferView:
    return OfferView(
        message_id=message_id,
        text=text,
        by_ai=by_ai,
        thing=thing_view(shown.thing) if shown.thing is not None else None,
        buttons=[OfferButton(title=one.title, thing=one.thing) for one in shown.buttons],
    )


class FollowUpView(_View):
    """ "Call me tomorrow at 5", one tap away. ``revision`` is the lead's, for the request."""

    at: datetime
    label: str
    revision: int
    # They named the time, or we told them that they hear from us and they haven't yet.
    why: Literal["asked", "promised"] = "asked"
    # The follow-up that stands now: this one would take its place. Never for a promise.
    replaces: datetime | None = None
    # Our message that promised it: with it the promise can be put away.
    message_id: UUID | None = Field(default=None, alias="messageId")


class OwedTask(_View):
    """The task to set for it, as ``POST /leads/{id}/tasks`` takes it."""

    command_id: UUID = Field(alias="commandId")
    kind: Literal["whatsapp", "other"]
    title: str


class OwedView(_View):
    """An answer we promised while a follow-up stands, or is asked for: that one stays, and this
    is a task beside it. A field of its own, so that no older page sets it as the follow-up."""

    message_id: UUID = Field(alias="messageId")
    at: datetime
    label: str
    keeps: datetime | None = None
    task: OwedTask


class EndedView(_View):
    """The AI looked at the newest message and wrote no draft; ``words`` say why."""

    message_id: UUID = Field(alias="messageId")
    status: Literal["handoff", "paused", "failed"]
    reason: str | None = None
    words: str


class MeanwhileView(_View):
    answered: int
    words: str


def view(turn: brain.Turn, names: Mapping[UUID, str], me: UUID) -> TurnView:
    def of(person: UUID | None) -> str | None:
        return names.get(person) if person is not None and person != me else None

    return TurnView(
        who=turn.who,
        why=turn.why,
        name=of(turn.by),
        state=turn.state,
        since=turn.since,
        back_at=turn.back_at if turn.state == "person" else None,
        keep=turn.keep,
        writing=of(turn.writing),
        waiting_since=turn.waiting_since,
        newest_id=turn.newest_id,
        count=turn.count,
        said=turn.said[:SAID] if turn.said else None,
        kind=turn.kind,
        rests=turn.rests,
        firm=turn.firm,
        held=turn.held,
        answered=turn.answered,
    )


async def views(
    db: AsyncSession, turns: Mapping[brain.Chat, brain.Turn], me: UUID
) -> dict[brain.Chat, TurnView]:
    people = {who for turn in turns.values() for who in (turn.by, turn.writing) if who}
    names = await owner_names(db, (who for who in people if who != me))
    return {chat: view(turn, names, me) for chat, turn in turns.items()}


def _table(channel: str) -> Any:
    return LeadWhatsAppMessage if channel == "whatsapp" else LeadSocialMessage


async def _mine(db: AsyncSession, lead: Lead, channel: str) -> list[Any]:
    if channel == "whatsapp":
        return [await whatsapp.lead_chat_filter(db, lead), LeadWhatsAppMessage.erased_at.is_(None)]
    return [
        LeadSocialMessage.tenant_id == lead.tenant_id,
        LeadSocialMessage.lead_id == lead.id,
        LeadSocialMessage.channel == channel,
        LeadSocialMessage.erased_at.is_(None),
    ]


@dataclass(frozen=True, slots=True)
class _Said:
    at: datetime
    text: str
    id: UUID


async def _heard(
    db: AsyncSession, lead: Lead, channel: str, since: datetime, most: int
) -> list[_Said]:
    """What they wrote since then, newest first."""
    table = _table(channel)
    at = func.coalesce(table.meta_time, table.created_at)
    rows = await db.execute(
        select(at, table.body, table.id)
        .where(
            *await _mine(db, lead, channel),
            table.direction == "in",
            table.kind.not_in(("reaction", "comment")),
            *([counts.message_asks()] if channel == "whatsapp" else []),
            table.body.is_not(None),
            at >= since,
        )
        .order_by(at.desc())
        .limit(most)
    )
    return [_Said(when_, str(body), message_id) for when_, body, message_id in rows.tuples()]


async def follow_ups(
    db: AsyncSession, lead: Lead, channel: str, now: datetime
) -> tuple[FollowUpView | None, OwedView | None]:
    """The time they asked for in their last words, and the answer we promised them. A promise
    never takes the place of a follow-up: where one stands, or is asked for, it is a task beside
    it."""
    if lead.stage in CLOSED_STAGES or lead.binned_at is not None:
        return None, None
    asked = await _asked_for(db, lead, channel, now)
    ours = await _held_off(db, lead, channel, now)
    if ours is None or await gate.standing(db, lead, channel) not in (None, "rests", "firm"):
        return asked, None
    row = await db.get(LeadDeskSettings, lead.tenant_id)
    hours = work_hours.parse((row.config if row else None) or {}) or USUAL_HOURS
    at = when.promised(ours.text, ours.at, hours, now)
    if await _settled(db, lead, ours, at + NEAR):
        return asked, None
    stands = lead.next_action_at
    ahead = stands if stands is not None and stands > now else None
    sooner = [one for one in (ahead, asked.at if asked else None) if one is not None]
    if any(one <= at + NEAR for one in sooner):
        return asked, None  # that one reminds them in time
    if stands is None and asked is None:
        return (
            FollowUpView(
                at=at,
                label=f"Follow up {when.words(at, now)}",
                revision=lead.revision,
                why="promised",
                message_id=ours.id,
            ),
            None,
        )
    whatsapp_too = channel == "whatsapp"
    place = "" if whatsapp_too else f" on {gate.CHANNEL_WORDS.get(channel, channel)}"
    return asked, OwedView(
        message_id=ours.id,
        at=at,
        label=f"Write back {when.words(at, now)}",
        keeps=ahead,
        task=OwedTask(
            command_id=_command(ours.id),
            kind="whatsapp" if whatsapp_too else "other",
            title=f"Write back{place}, as promised",
        ),
    )


def _time_in(said: _Said) -> when.Heard:
    """The time in this message. It is their wish when they ask for a call or a visit then, or
    when nothing else stands beside it: "Tomorrow at 3 looks bad" is for a person to read."""
    heard, text = when.hear(said.text, said.at), said.text or ""
    if heard.asked is None:
        return heard
    if closing.asks_if_we_come(text) or closing.two_wishes(text):
        return when.Heard(open=True, about=True)  # "Kal 11 baje aa rahe ho kya?"
    if when.wishes(text) or plain_time.settles([text], offered=True):
        return heard
    return when.Heard(open=True, about=True)


async def _asked_for(
    db: AsyncSession, lead: Lead, channel: str, now: datetime
) -> FollowUpView | None:
    stands = lead.next_action_at
    for said in await _heard(db, lead, channel, now - ASKED_WITHIN, 8):
        heard = _time_in(said)
        asked = heard.asked
        if asked is None:
            if heard.open:
                return None  # what they wished for before doesn't suit them any more
            continue
        if asked.at <= now + timedelta(minutes=2):
            return None
        if stands is not None and abs(stands - asked.at) <= NEAR:
            return None  # what they asked for stands: nothing takes its place
        if await _planned(db, lead, said.at):
            return None
        return FollowUpView(
            at=asked.at,
            label=f"Follow up {when.words(asked.at, now)}",
            revision=lead.revision,
            replaces=stands if stands is not None and stands > now else None,
        )
    return None


async def _planned(db: AsyncSession, lead: Lead, since: datetime) -> bool:
    found = await db.scalar(
        select(LeadEvent.id)
        .where(
            LeadEvent.tenant_id == lead.tenant_id,
            LeadEvent.lead_id == lead.id,
            LeadEvent.created_at > since,
            LeadEvent.kind == "scheduled",
        )
        .limit(1)
    )
    return found is not None


def _command(message_id: UUID) -> UUID:
    """One id for one promise: tapped twice, or on two phones, it is one task."""
    return uuid5(message_id, "write-back")


def _moment(value: Any) -> datetime | None:
    try:
        at = datetime.fromisoformat(str(value))
    except ValueError:
        return None
    return at if at.tzinfo is not None else None


async def _settled(db: AsyncSession, lead: Lead, ours: _Said, by: datetime) -> bool:
    """This promise was put away, or something set since reminds of it in time (``by``): a
    follow-up that wasn't moved again before its hour, a task, or what a call left behind."""
    rows = await db.execute(
        select(LeadEvent.kind, LeadEvent.data, LeadEvent.created_at, LeadEvent.command_id)
        .where(
            LeadEvent.tenant_id == lead.tenant_id,
            LeadEvent.lead_id == lead.id,
            LeadEvent.created_at > ours.at,
            or_(
                LeadEvent.kind.in_(("scheduled", "task")),
                LeadEvent.data["follow_up_at"].as_string().is_not(None),
                LeadEvent.data[PUT_AWAY].as_string() == str(ours.id),
            ),
        )
        .order_by(LeadEvent.created_at)
    )
    planned: list[tuple[datetime, datetime]] = []
    for kind, data, made, command in rows.tuples():
        if kind == "scheduled":
            if (at := _moment(data.get("follow_up_at"))) is not None:
                planned.append((made, at))
        elif kind == "task":
            due = _moment(data.get("due_at"))
            writes = data.get("kind") in ("whatsapp", "call_back")
            if command == _command(ours.id) or (
                data.get("action") == "created" and writes and due is not None and due <= by
            ):
                return True
        else:
            return True
    moved = [made for made, _ in planned[1:]]
    return any(
        at <= by and (place == len(moved) or moved[place] >= at)
        for place, (_, at) in enumerate(planned)
    )


async def _held_off(db: AsyncSession, lead: Lead, channel: str, now: datetime) -> _Said | None:
    """Our newest message that says they hear from us: a person's or the AI's. A fixed text or a
    campaign promises nothing here. Another answer behind it may be about something else: the
    promise stands until it is set, put away or too old."""
    table = _table(channel)
    # An answer counts from when it left, as in ``brain``.
    at = func.least(func.coalesce(table.meta_time, table.created_at), table.created_at)
    kept = [table.media["deleted"].as_string().is_(None)] if channel == "whatsapp" else []
    rows = await db.execute(
        select(table.id, at, table.body)
        .where(
            *await _mine(db, lead, channel),
            *kept,
            table.direction == "out",
            table.kind.not_in(("reaction", "comment")),
            or_(table.status != "failed", table.error_code == whatsapp.INTERRUPTED),
            or_(table.auto.is_(None), table.auto == "ai_reply"),
            table.body.is_not(None),
            at >= now - ASKED_WITHIN,
        )
        .order_by(at.desc(), table.created_at.desc())
        .limit(OURS_READ)
    )
    for message_id, sent, body in rows.tuples():
        if intent.comes_back(body):
            return _Said(sent, str(body), message_id)
    return None


async def put_away(desk: LeadDesk, lead: Lead, channel: str, message_id: UUID) -> None:
    """The small "x" on a promise of ours: a line of the lead's history, once, for everybody."""
    await gate.hold(desk, lead.id)
    table = _table(channel)
    ours = await desk.db.scalar(
        select(table.id).where(
            *await _mine(desk.db, lead, channel),
            table.id == message_id,
            table.direction == "out",
        )
    )
    if ours is None:
        raise DeskError(404, "That message isn't in this chat.")
    before = await desk.db.scalar(
        select(LeadEvent.id)
        .where(
            LeadEvent.tenant_id == lead.tenant_id,
            LeadEvent.lead_id == lead.id,
            LeadEvent.kind == brain.LINE,
            LeadEvent.data[PUT_AWAY].as_string() == str(message_id),
        )
        .limit(1)
    )
    if before is not None:
        return
    name = desk.viewer.name or "A teammate"
    place = gate.CHANNEL_WORDS.get(channel, channel)
    desk._event(
        lead,
        brain.LINE,
        {
            PUT_AWAY: str(message_id),
            "channel": channel,
            "note": f"{name} put away: write back as promised ({place})",
        },
        actor=desk.viewer.person_id,
    )
    await desk.db.flush()


AGREE: Final = "They want to agree on a time"


def _wants(said: Iterable[_Said], now: datetime) -> str | None:
    """What they are after, in three words, from their newest message that says so."""
    unsettled = False
    for one in said:
        topic = rules.for_a_person(one.text)
        if topic == "complaint":
            return "They are not happy"
        if topic == "human":
            return "They want to talk to a person"
        if topic == "payment":
            return "They wrote about a payment"
        heard = _time_in(one)
        if heard.unsuited is not None and heard.unsuited.at > now:
            return when.unsuited_words(heard.unsuited, now)
        if heard.asked is None and heard.about:
            return AGREE
        if heard.asked is None and heard.open:
            unsettled = True
            continue
        visit = intent.wants_visit(one.text)
        if visit or intent.wants_call(one.text):
            asked = heard.asked
            if unsettled and asked is not None:
                return AGREE  # they took it back since
            what = "a visit" if visit else "a call"
            if asked is None:
                return f"They want {what}"
            day = when.day(asked.at, now)
            on = "" if day in ("today", "tomorrow") else "on "
            hour = f", {when.clock(asked.at)}" if asked.exact else ""
            return f"They want {what} {on}{day}{hour}"
        if topic == "price":
            return "They ask about the price"
    return None


async def meanwhile(
    db: AsyncSession, lead: Lead, channel: str, person_id: UUID, now: datetime
) -> MeanwhileView | None:
    """What the AI did since this person was last here."""
    table = _table(channel)
    mine = await _mine(db, lead, channel)
    looked = await db.scalar(
        select(func.max(LeadChatRead.created_at)).where(
            LeadChatRead.tenant_id == lead.tenant_id,
            LeadChatRead.person_id == person_id,
            LeadChatRead.lead_id == lead.id,
            LeadChatRead.channel == channel,
            LeadChatRead.created_at < now - THIS_LOOK,
        )
    )
    wrote = await db.scalar(
        select(func.max(table.created_at)).where(
            *mine, table.direction == "out", table.auto.is_(None)
        )
    )
    since = max([at for at in (looked, wrote) if at is not None], default=now - LOOK_BACK)
    answered = await db.scalar(
        select(func.count())
        .select_from(table)
        .where(
            *mine,
            table.direction == "out",
            table.auto == "ai_reply",
            table.id.not_in(brain.told(lead.id)),
            or_(table.status != "failed", table.error_code == whatsapp.INTERRUPTED),
            table.created_at > since,
        )
    )
    if not answered:
        return None
    wants = _wants(await _heard(db, lead, channel, since, 12), now)
    return MeanwhileView(
        answered=answered,
        words=("AI sent 1 reply." if answered == 1 else f"AI sent {answered} replies.")
        + (f" {wants}." if wants else ""),
    )


async def stamp(db: AsyncSession, turn: brain.Turn, channel: str) -> str:
    """Changes whenever the line above the box, or the answer in it, has something new; also
    when the AI ended without a draft."""
    ended = await service.ended(db, channel, turn.newest_id)
    draft = (
        await db.scalar(
            select(LeadAiReply.id)
            .where(
                LeadAiReply.channel == channel,
                LeadAiReply.message_id == turn.newest_id,
                LeadAiReply.draft.is_not(None),
            )
            .order_by(LeadAiReply.created_at.desc())
            .limit(1)
        )
        if turn.newest_id is not None
        else None
    )
    back = turn.back_at.isoformat(timespec="seconds") if turn.back_at else ""
    parts = (
        *(turn.state, turn.why, turn.by, back, turn.newest_id, turn.writing, turn.keep, draft),
        f"rests:{turn.firm}:{turn.held}" if turn.rests else "",
        f"{ended.id}:{ended.outcome}" if ended is not None else "",
    )
    return "|".join(str(part or "") for part in parts)
