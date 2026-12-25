"""What a chat shows about its turn: the line above the box, the answer that stands ready, the
follow-up they asked for, and what happened while the seller was away. All from what is stored;
no AI is asked here.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Final, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk.ai_replies import brain, intent, rules, when
from ac_platform.lead_desk.chats.models import LeadChatRead
from ac_platform.lead_desk.models import (
    Lead,
    LeadAiReply,
    LeadEvent,
    LeadSocialMessage,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.store import owner_names
from ac_platform.lead_desk.vocabulary import CLOSED_STAGES
from ac_platform.lead_desk.whatsapp import counts
from ac_platform.lead_desk.whatsapp import inbox as whatsapp

# A look this fresh is the one they are taking now.
THIS_LOOK: Final = timedelta(minutes=2)
LOOK_BACK: Final = timedelta(days=7)
ASKED_WITHIN: Final = timedelta(days=2)
# A follow-up this near is the one they asked for.
NEAR: Final = timedelta(minutes=30)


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


class ReadyView(_View):
    """The answer that stands ready for the newest message; ``byAi`` False: a plain line."""

    message_id: UUID = Field(alias="messageId")
    text: str
    by_ai: bool = Field(alias="byAi")


class FollowUpView(_View):
    """ "Call me tomorrow at 5", one tap away. ``revision`` is the lead's, for the request."""

    at: datetime
    label: str
    revision: int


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


async def _heard(
    db: AsyncSession, lead: Lead, channel: str, since: datetime, most: int
) -> list[_Said]:
    """What they wrote since then, newest first."""
    table = _table(channel)
    at = func.coalesce(table.meta_time, table.created_at)
    rows = await db.execute(
        select(at, table.body)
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
    return [_Said(when_, str(body)) for when_, body in rows.tuples()]


async def follow_up(
    db: AsyncSession, lead: Lead, channel: str, now: datetime
) -> FollowUpView | None:
    """The time they asked for in their last words, unless a follow-up was set since."""
    if lead.stage in CLOSED_STAGES or lead.binned_at is not None:
        return None
    for said in await _heard(db, lead, channel, now - ASKED_WITHIN, 8):
        asked = when.asked(said.text, said.at)
        if asked is None:
            continue
        if asked.at <= now + timedelta(minutes=2):
            return None
        if lead.next_action_at is not None and abs(lead.next_action_at - asked.at) <= NEAR:
            return None
        planned = await db.scalar(
            select(LeadEvent.id)
            .where(
                LeadEvent.tenant_id == lead.tenant_id,
                LeadEvent.lead_id == lead.id,
                LeadEvent.kind == "scheduled",
                LeadEvent.created_at > said.at,
            )
            .limit(1)
        )
        if planned is not None:
            return None
        return FollowUpView(
            at=asked.at,
            label=f"Follow up {when.words(asked.at, now)}",
            revision=lead.revision,
        )
    return None


def _wants(said: Iterable[_Said], now: datetime) -> str | None:
    """What they are after, in three words, from their newest message that says so."""
    for one in said:
        topic = rules.for_a_person(one.text)
        if topic == "complaint":
            return "They are not happy"
        if topic == "human":
            return "They want to talk to a person"
        if topic == "payment":
            return "They wrote about a payment"
        visit = intent.wants_visit(one.text)
        if visit or intent.wants_call(one.text):
            asked = when.asked(one.text, one.at)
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
    """Changes whenever the line above the box, or the answer in it, has something new."""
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
    parts = (turn.state, turn.why, turn.by, back, turn.newest_id, turn.writing, turn.keep, draft)
    return "|".join(str(part or "") for part in parts)
