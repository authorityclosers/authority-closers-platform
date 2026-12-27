"""Where a lead's memory is kept: one line of the lead's own history for each fact.

A line has ``KEY`` in its data and is shown on no list of what happened (``store``). So a
memory moves with its lead when two are merged, comes back when they are taken apart, and is
removed with the lead (``deletion``); there is nothing else to clean up.

- Every change is made under the lead's row lock: two answers at one moment, or an answer and
  a person, come one after the other (``keep``, ``correct``, ``forget``).
- What came from a message is only there while that message is, with those words in it: one
  they took back or changed takes its memory along (``load``, ``tidy``).
- Forgetting empties the line at once. What stays is that nothing about it from before that
  moment may come back.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import date, datetime
from typing import Any, Final
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk.ai_replies import brain, memory, prompt, when
from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.models import (
    Lead,
    LeadEvent,
    LeadSocialMessage,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.store import AI_MEMORY, DeskError, LeadDesk
from ac_platform.lead_desk.whatsapp import inbox as whatsapp_inbox

KEY: Final[str] = AI_MEMORY
GONE: Final[str] = "gone"
MOST_GONE: Final[int] = 20
CHANGED: Final[str] = "This changed a moment ago. Look at it again."
NOT_THERE: Final[str] = "This isn't there any more."
NOT_KEPT: Final[str] = "The AI doesn't keep this kind of detail. Leave it out."


def _at(value: Any) -> datetime | None:
    try:
        at = datetime.fromisoformat(str(value))
    except ValueError:
        return None
    return at if at.tzinfo is not None else None


def _id(value: Any) -> UUID | None:
    try:
        return UUID(str(value))
    except ValueError:
        return None


def _day(value: Any) -> date | None:
    try:
        return date.fromisoformat(str(value))
    except ValueError:
        return None


def dump(fact: memory.Fact) -> dict[str, Any]:
    data: dict[str, Any] = {
        KEY: fact.about,
        "v": 1,
        "value": fact.value,
        "words": fact.words,
        "said_at": fact.at.isoformat(),
        "channel": fact.channel,
        "message_id": str(fact.message_id) if fact.message_id else None,
        "due": fact.due.isoformat() if fact.due else None,
        "by": str(fact.by) if fact.by else None,
        "clash": fact.clash or None,
    }
    if fact.before is not None:
        data["before"] = {"value": fact.before.value, "at": fact.before.at.isoformat()}
    return {key: value for key, value in data.items() if value is not None}


def read(line_id: UUID, data: Mapping[str, Any]) -> memory.Fact | None:
    about, value, at = data.get(KEY), data.get("value"), _at(data.get("said_at"))
    if about not in memory.ABOUT or not isinstance(value, str) or not value or at is None:
        return None
    raw = data.get("before")
    was = raw if isinstance(raw, Mapping) else {}
    was_at = _at(was.get("at"))
    before = memory.Before(str(was.get("value") or ""), was_at) if was_at is not None else None
    return memory.Fact(
        about=str(about),
        value=value,
        words=str(data.get("words") or ""),
        at=at,
        channel=str(data.get("channel") or "whatsapp"),
        message_id=_id(data.get("message_id")),
        due=_day(data.get("due")),
        before=before,
        clash=data.get("clash") is True and before is not None,
        by=_id(data.get("by")),
        id=line_id,
    )


async def _rows(db: AsyncSession, lead: Lead) -> list[LeadEvent]:
    return list(
        (
            await db.scalars(
                select(LeadEvent)
                .where(
                    LeadEvent.tenant_id == lead.tenant_id,
                    LeadEvent.lead_id == lead.id,
                    LeadEvent.kind == brain.LINE,
                    LeadEvent.data[KEY].as_string().is_not(None),
                )
                .order_by(LeadEvent.created_at, LeadEvent.id)
                .execution_options(populate_existing=True)
            )
        ).all()
    )


async def _said_still(db: AsyncSession, lead: Lead, facts: Sequence[memory.Fact]) -> set[UUID]:
    """The lines whose message is still in this lead's chat, with these words in it."""
    out: set[UUID] = set()
    for table, ours in (
        (LeadWhatsAppMessage, [one for one in facts if one.channel == "whatsapp"]),
        (LeadSocialMessage, [one for one in facts if one.channel != "whatsapp"]),
    ):
        ids = {one.message_id for one in ours if one.message_id is not None}
        if not ids:
            continue
        model: Any = table
        query = select(model.id, model.body).where(model.id.in_(ids), model.erased_at.is_(None))
        if table is LeadWhatsAppMessage:
            query = query.where(
                await whatsapp_inbox.lead_chat_filter(db, lead),
                model.media["deleted"].as_string().is_(None),
            )
        else:
            query = query.where(model.tenant_id == lead.tenant_id, model.lead_id == lead.id)
        said = {row_id: body for row_id, body in (await db.execute(query)).tuples()}
        out |= {
            one.id
            for one in ours
            if one.id is not None
            and one.message_id in said
            and memory.plain(one.words) in memory.plain(said[one.message_id] or "")
        }
    return out


async def load(db: AsyncSession, lead: Lead) -> memory.Card:
    """What stands now. Two leads that were merged have one memory: the newest word wins."""
    return _card(await _standing(db, lead, await _rows(db, lead)))


async def _standing(
    db: AsyncSession, lead: Lead, rows: Sequence[LeadEvent]
) -> tuple[list[memory.Fact], list[memory.Gone]]:
    facts: list[memory.Fact] = []
    gone: list[memory.Gone] = []
    for row in rows:
        if row.data.get(KEY) == GONE:
            at = _at(row.data.get("said_at"))
            if at is not None:
                gone.append(memory.Gone(str(row.data.get("about")), at))
        elif (fact := read(row.id, row.data)) is not None:
            facts.append(fact)
    still = await _said_still(db, lead, [one for one in facts if one.by is None])
    return [one for one in facts if one.by is not None or one.id in still], gone


def _card(found: tuple[list[memory.Fact], list[memory.Gone]]) -> memory.Card:
    facts, gone = found
    return memory.Card(memory.join(memory.Card(), facts), tuple(gone))


async def _hold(db: AsyncSession, lead: Lead) -> bool:
    """Nobody else changes this lead's memory until this transaction ends. False: it left."""
    held = await db.scalar(
        select(Lead.id)
        .where(Lead.id == lead.id, Lead.tenant_id == lead.tenant_id)
        .with_for_update()
    )
    return held is not None


async def keep(
    db: AsyncSession,
    lead: Lead,
    heard: Sequence[Any],
    turns: Sequence[prompt.Turn],
    *,
    now: datetime,
) -> int:
    """Adds what the model heard in this chat, after every check; how many lines changed."""
    if not heard or not await _hold(db, lead):
        return 0
    rows = await _rows(db, lead)
    found = await _standing(db, lead, rows)
    card = _card(found)
    after = memory.join(card, memory.hear(heard, turns, card))
    if after == card.facts and len(found[0]) == len(after):
        return 0
    return await _write(db, lead, rows, after, now=now)


async def tidy(db: AsyncSession, lead: Lead) -> None:
    """They took a message back or changed it: what was remembered from its words is removed."""
    if not await _hold(db, lead):
        return
    rows = await _rows(db, lead)
    facts, _ = await _standing(db, lead, rows)
    kept = {one.id for one in facts}
    for row in rows:
        if row.data.get(KEY) != GONE and row.id not in kept:
            await db.delete(row)
    await db.flush()


async def _write(
    db: AsyncSession,
    lead: Lead,
    rows: Sequence[LeadEvent],
    facts: Sequence[memory.Fact],
    *,
    now: datetime,
) -> int:
    changed = 0
    lines = {row.id: row for row in rows if row.data.get(KEY) != GONE}
    for fact in facts:
        data, row = dump(fact), lines.pop(fact.id, None) if fact.id is not None else None
        if row is None:
            db.add(
                LeadEvent(
                    id=uuid4(),
                    tenant_id=lead.tenant_id,
                    lead_id=lead.id,
                    kind=brain.LINE,
                    actor_person_id=None,
                    command_id=None,
                    data=data,
                    created_at=now,
                )
            )
        elif row.data == data:
            continue
        else:
            row.data = data
        changed += 1
    for row in lines.values():  # what a newer word took the place of
        await db.delete(row)
        changed += 1
    gone = [row for row in rows if row.data.get(KEY) == GONE]
    for row in gone[:-MOST_GONE]:
        await db.delete(row)
    await db.flush()
    return changed


async def _line(desk: LeadDesk, lead: Lead, line_id: UUID, seen: str) -> LeadEvent:
    """The line a person looks at, held, while it says what they saw."""
    if not await _hold(desk.db, lead):
        raise DeskError(404, NOT_THERE)
    row = next((one for one in await _rows(desk.db, lead) if one.id == line_id), None)
    if row is None or row.data.get(KEY) == GONE:
        raise DeskError(404, NOT_THERE)
    if row.data.get("value") != seen:
        raise DeskError(409, CHANGED)
    return row


async def correct(desk: LeadDesk, lead: Lead, line_id: UUID, value: str, *, seen: str) -> None:
    """A person puts it right: their word stands until the lead writes something newer."""
    value = " ".join(value.split()).strip()
    if not value or len(value) > memory.VALUE:
        raise DeskError(422, f"Write it in 1 to {memory.VALUE} letters.")
    if not memory.allowed(value):
        raise DeskError(422, NOT_KEPT)
    row = await _line(desk, lead, line_id, seen)
    fact = read(row.id, row.data)
    if fact is None:
        raise DeskError(404, NOT_THERE)
    local = desk.now.astimezone(IST)
    row.data = dump(
        memory.Fact(
            about=fact.about,
            value=value,
            words="",
            at=desk.now,
            due=when.named(when.flat(value), local).day if fact.about in memory.DATED else None,
            channel=fact.channel,
            message_id=fact.message_id,
            by=desk.viewer.person_id,
        )
    )
    await desk.db.flush()


async def forget(desk: LeadDesk, lead: Lead, line_id: UUID, *, seen: str) -> None:
    """Deleted for good: the words leave the line, and no older message brings them back."""
    row = await _line(desk, lead, line_id, seen)
    about = str(row.data.get(KEY))
    for old in await _rows(desk.db, lead):
        if old.data.get(KEY) == GONE and old.data.get("about") == about:
            await desk.db.delete(old)  # this one goes further
    row.data = {
        KEY: GONE,
        "v": 1,
        "about": about,
        "said_at": desk.now.isoformat(),
    }
    await desk.db.flush()
