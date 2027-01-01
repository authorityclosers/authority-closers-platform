"""The database part of leading a chat to the next step (``closing`` has the rules and words).

What was offered and what was set is kept as lines of the lead's history (``brain.LINE`` with
``STEP``), so nothing new is stored anywhere. A visit or a demo is written with the same
function a seller's own booking uses (``LeadDesk.schedule_meeting``), a call as a call-back task
(``TaskBook``): it shows, reminds and moves like every other one.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import replace
from datetime import datetime, time, timedelta
from typing import Any, Final
from uuid import uuid4

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk import leave, outreach, permission
from ac_platform.lead_desk.ai_replies import brain, closing, rules
from ac_platform.lead_desk.company_profile import told
from ac_platform.lead_desk.contracts import (
    MeetingCommand,
    MeetingInput,
    TaskCommand,
)
from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.models import Lead, LeadEvent, LeadMeeting, LeadTask, LeadTouch
from ac_platform.lead_desk.store import LeadDesk
from ac_platform.lead_desk.vocabulary import CLOSED_STAGES
from ac_platform.lead_desk.whatsapp import things

STEP: Final = "ai_step"  # "offered", "set", "asked_again" or "close", with the line's "channel"
OFFERED: Final = "offered"
SET: Final = "set"
AGAIN: Final = "asked_again"
CLOSE: Final = "close"
KEPT_FOR: Final = timedelta(days=14)
_LOOK: Final = timedelta(days=closing.DAYS + 30)
_USUAL: Final = work_hours.WorkHours(*outreach.DEFAULT_HOURS, pause_leads=False)
_AROUND: Final = timedelta(minutes=30)  # the way to a visit and back


def company(config: Mapping[str, Any], now: datetime) -> closing.Talk:
    """What holds for every chat of the company: its trade, its finish line and its hours.
    The finish line is the one it chose, else its trade's own."""
    trade, _ = told.trade_of(config)
    return closing.Talk(
        now=now,
        hours=work_hours.parse(config) or _USUAL,
        what=rules.read(config).next_step or closing.finish_line(trade),
        trade=trade.id if trade is not None else None,
    )


async def talk(
    db: AsyncSession,
    lead: Lead,
    channel: str,
    config: Mapping[str, Any],
    *,
    choice: Any,
    now: datetime,
) -> closing.Talk:
    """What the program knows about this chat beside its words."""
    base = company(config, now)
    owner = lead.owner_person_id
    lines = await _lines(db, lead, channel, now)
    planned = await _planned(db, lead, lines, now)
    return closing.Talk(
        now=now,
        hours=base.hours,
        what=base.what,
        trade=base.trade,
        busy=await _busy(db, lead, now) if owner is not None else (),
        host=owner is not None
        and lead.stage not in CLOSED_STAGES
        and not await permission.refuses_calls(db, config, lead.tenant_id, lead)
        and owner not in await leave.away(db, lead.tenant_id, now),
        offered=tuple(
            closing.Offered(step.what, step.times)
            for data, _ in lines
            if data.get(STEP) == OFFERED
            and (step := closing.load({**data, "does": "offer"})) is not None
        ),
        planned=planned,
        # Of a lead from Meta's lead ads nothing is said about where it stands.
        stage=None if lead.source == "meta" else _stage(lead),
        tapped=closing.time_of(choice),
    )


def _stage(lead: Lead) -> str:
    if lead.stage == "won":
        return "a customer already"
    return "just wrote for the first time" if lead.stage == "new" else "in talks"


async def _lines(
    db: AsyncSession, lead: Lead, channel: str, now: datetime
) -> list[tuple[Mapping[str, Any], datetime]]:
    rows = await db.execute(
        select(LeadEvent.data, LeadEvent.created_at)
        .where(
            LeadEvent.tenant_id == lead.tenant_id,
            LeadEvent.lead_id == lead.id,
            LeadEvent.kind == brain.LINE,
            LeadEvent.data[STEP].as_string().is_not(None),
            LeadEvent.data["channel"].as_string() == channel,
            LeadEvent.created_at >= now - KEPT_FOR,
        )
        .order_by(LeadEvent.created_at.desc())
        .limit(40)
    )
    return [(data, at) for data, at in rows.tuples()]


async def asked_again(db: AsyncSession, lead: Lead, channel: str, now: datetime) -> datetime | None:
    """When the AI last wrote after a silence in this chat."""
    lines = await _lines(db, lead, channel, now)
    return next((at for data, at in lines if data.get(STEP) == AGAIN), None)


async def touched_since(db: AsyncSession, lead: Lead, at: datetime) -> bool:
    """Somebody phoned, wrote, or worked on this lead since then, on whatever road."""
    line = select(LeadEvent.id).where(
        LeadEvent.tenant_id == lead.tenant_id,
        LeadEvent.lead_id == lead.id,
        LeadEvent.created_at > at,
        or_(LeadEvent.actor_person_id.is_not(None), LeadEvent.kind.in_(("call", "result"))),
    )
    touch = select(LeadTouch.id).where(
        LeadTouch.tenant_id == lead.tenant_id,
        LeadTouch.lead_id == lead.id,
        LeadTouch.created_at > at,
        LeadTouch.sender_type == "person",
    )
    return bool(await db.scalar(select(or_(line.exists(), touch.exists()))))


async def _planned(
    db: AsyncSession,
    lead: Lead,
    lines: list[tuple[Mapping[str, Any], datetime]],
    now: datetime,
) -> tuple[closing.What, datetime] | None:
    """A visit or a demo that stands in the app, whoever booked it; or a call the AI set."""
    row = await db.scalar(
        select(LeadMeeting)
        .where(
            LeadMeeting.tenant_id == lead.tenant_id,
            LeadMeeting.lead_id == lead.id,
            LeadMeeting.status == "scheduled",
            LeadMeeting.starts_at > now,
        )
        .limit(1)
    )
    if row is not None:
        what: closing.What = {"in_person": "visit", "phone": "call"}.get(row.mode, "demo")  # type: ignore[assignment]
        return what, row.starts_at
    for data, _ in lines:
        step = closing.load({**data, "does": "book"}) if data.get(STEP) == SET else None
        if step is None or step.what != "call" or step.times[0] <= now:
            continue
        stands = await db.scalar(
            select(LeadTask.starts_at)
            .where(
                LeadTask.tenant_id == lead.tenant_id,
                LeadTask.lead_id == lead.id,
                LeadTask.kind == "call_back",
                LeadTask.status == "open",
                LeadTask.starts_at > now,
            )
            .order_by(LeadTask.starts_at)
            .limit(1)
        )
        return ("call", stands) if stands is not None else None
    return None


async def held(db: AsyncSession, lead: Lead, talk: closing.Talk) -> closing.Talk:
    """The same with that seller's plan read again, while no other chat may take a time of
    theirs: until this transaction ends."""
    if lead.owner_person_id is None:
        return talk
    await db.execute(
        select(
            func.pg_advisory_xact_lock(
                func.hashtextextended(f"ac.ai-time:{lead.tenant_id}:{lead.owner_person_id}", 0)
            )
        )
    )
    return replace(talk, busy=await _busy(db, lead, talk.now))


async def _busy(
    db: AsyncSession, lead: Lead, now: datetime
) -> tuple[tuple[datetime, datetime], ...]:
    """Everything planned for that seller: visits, calls and the next step of their leads."""
    owner, start, end = lead.owner_person_id, now - timedelta(hours=8), now + _LOOK
    meetings = await db.execute(
        select(LeadMeeting.starts_at, LeadMeeting.duration_minutes).where(
            LeadMeeting.tenant_id == lead.tenant_id,
            LeadMeeting.host_person_id == owner,
            LeadMeeting.status == "scheduled",
            LeadMeeting.starts_at.between(start, end),
        )
    )
    out = [
        (at - _AROUND, at + timedelta(minutes=minutes) + _AROUND)
        for at, minutes in meetings.tuples()
    ]
    tasks = await db.execute(
        select(LeadTask.starts_at, LeadTask.ends_at).where(
            LeadTask.tenant_id == lead.tenant_id,
            LeadTask.owner_person_id == owner,
            LeadTask.status == "open",
            LeadTask.kind.in_(("call_back", "meeting")),
            LeadTask.starts_at.between(start, end),
        )
    )
    out += [(at, max(until or at, at + _AROUND)) for at, until in tasks.tuples()]
    others = await db.scalars(
        select(Lead.next_action_at).where(
            Lead.tenant_id == lead.tenant_id,
            Lead.owner_person_id == owner,
            Lead.id != lead.id,
            Lead.binned_at.is_(None),
            Lead.next_action_at.between(start, end),
        )
    )
    out += [(at, at + _AROUND) for at in others if at is not None]
    row = (await leave.current(db, lead.tenant_id)).get(owner) if owner is not None else None
    if row is not None and row.status != "available" and row.starts_on is not None:
        # The days they are away, the last one too.
        first = datetime.combine(row.starts_on, time(), tzinfo=IST)
        last = datetime.combine(row.ends_on, time(), tzinfo=IST) if row.ends_on else end
        out.append((first, max(last + timedelta(days=1), first)))
    return tuple(out)


_NAMES: Final[dict[closing.What, str]] = {
    "visit": "Visit",
    "survey": "Visit at their place",
    "demo": "Demo",
    "call": "Call",
}


async def book(desk: LeadDesk, lead: Lead, channel: str, what: closing.What, at: datetime) -> None:
    """The time they picked, written on the lead as a seller would. ``DeskError``: it can't be."""
    from ac_platform.lead_desk.tasks import TaskBook

    note = "They picked this time in the chat with the AI."
    if what == "call":
        book_ = TaskBook(desk)
        kept = lead.next_action_at
        if kept is not None and kept > desk.now and not await book_.open_for(lead.id):
            # A follow-up from before has no task of its own: with one it stays in sight.
            await book_.create(
                lead.id,
                TaskCommand(
                    command_id=uuid4(),
                    kind="call_back",
                    starts_at=kept,
                    note=lead.next_action_note,
                    source="rule",
                ),
                by_system=True,
            )
        await book_.create(
            lead.id,
            TaskCommand(
                command_id=uuid4(), kind="call_back", starts_at=at, note=note, source="rule"
            ),
            by_system=True,
        )
        await permission.asked_for_a_call(desk, lead, "Picked a time for a call in the chat")
    else:
        await desk.schedule_meeting(
            lead.id,
            MeetingCommand(
                command_id=uuid4(),
                expected_revision=lead.revision,
                meeting=MeetingInput(
                    starts_at=at,
                    duration_minutes=int(closing.LONG[what].total_seconds() // 60),
                    mode="in_person" if what in ("visit", "survey") else "other",
                    agenda=note,
                ),
            ),
        )
    keep(
        desk,
        lead,
        channel,
        SET,
        f"{_NAMES[what]} on {closing.spoken(at, 'en')}: they picked it in the chat, and AI wrote "
        "it down.",
        closing.Step("book", what, (at,)),
    )


def keep(
    desk: LeadDesk,
    lead: Lead,
    channel: str,
    step: str,
    note: str,
    said: closing.Step | None = None,
) -> None:
    """A line in the lead's history: what the AI offered, set or found."""
    data: dict[str, Any] = {STEP: step, "channel": channel, "note": note}
    if said is not None:
        data |= {"what": said.what, "times": [at.isoformat() for at in said.times]}
    desk._event(lead, brain.LINE, data, actor=None)


def offered(desk: LeadDesk, lead: Lead, channel: str, step: closing.Step) -> None:
    times = " or ".join(closing.spoken(at, "en") for at in step.times)
    keep(desk, lead, channel, OFFERED, f"AI offered a {step.what}: {times}.", step)


def buttons(step: closing.Step | None, words: str, said: str | None) -> things.Built | None:
    """The offer with its times to tap; None where it goes as words alone."""
    if step is None or step.does != "offer" or len(words) > things.BODY_LIMIT:
        return None
    how = closing.tongue(said)
    items = [{"id": closing.time_id(at), "title": closing.button(at, how)} for at in step.times]
    if any(things.letters(one["title"]) > things.NAME_LIMIT for one in items):
        return None
    return things.Built("interactive", words, options={"open": None, "items": items})
