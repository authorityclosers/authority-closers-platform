"""Whole months for Growth: which months have anything to show, a month's own window, and the
leads that reached a stage and the calls made inside one, so a month's number opens the leads
or the calls it counts. All in India time; reads only."""

from __future__ import annotations

from collections.abc import Collection
from datetime import UTC, date, datetime, time, timedelta
from typing import TYPE_CHECKING, Any, Final, Literal
from uuid import UUID

from pydantic import Field
from sqlalchemy import Date, and_, cast, func, or_, select

from ac_platform.lead_desk import purposes
from ac_platform.lead_desk.contracts import SCHEMA, Model, Moved
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.history import worked
from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.journey import engine as journeys
from ac_platform.lead_desk.journey import transitions
from ac_platform.lead_desk.models import Lead, LeadEvent

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

# When a lead came in, as the person sent it (store.ARRIVED).
ARRIVED: Final = func.coalesce(Lead.received_at, Lead.created_at)
# As far back as the picker goes: three years, newest first.
SHOWN: Final = 36
# How many calls are read at a time to fill one page of a month's list.
READ: Final = 400


class MonthSeen(Model):
    # The month's first day.
    month: date
    # Leads that came in then, and calls written then: how full its mark is drawn.
    leads: int = 0
    calls: int = 0


class Months(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    months: tuple[MonthSeen, ...]


def first_of(text: str) -> date:
    """ "2026-10" as its first day."""
    try:
        month = date.fromisoformat(f"{text}-01")
    except ValueError:
        raise DeskError(422, "Pick a month.") from None
    if month.year < 2000:
        raise DeskError(422, "Pick a month.")
    return month


def after(month: date) -> date:
    """The first day of the month after."""
    return (month.replace(day=1) + timedelta(days=32)).replace(day=1)


def before(month: date) -> date:
    return (month.replace(day=1) - timedelta(days=1)).replace(day=1)


def window(month: date, today: date) -> tuple[date, date]:
    """The month's first and last day, the last one today in the month now running."""
    if month > today:
        raise DeskError(422, "That month has not begun.")
    return month, min(today, after(month) - timedelta(days=1))


def moments(month: date, now: datetime) -> tuple[datetime, datetime]:
    """When the month's calls begin and end: the month now running ends now, as the numbers
    of its Growth do (store.effort)."""
    first, last = window(month, now.astimezone(IST).date())
    begin = datetime.combine(first, time.min, tzinfo=IST).astimezone(UTC)
    until = datetime.combine(last + timedelta(days=1), time.min, tzinfo=IST).astimezone(UTC)
    return begin, min(until, now + timedelta(seconds=1))


async def calls(
    desk: LeadDesk,
    month: date,
    *,
    person: UUID | None,
    team: bool,
    connected: bool,
    before: datetime | None,
    limit: int,
) -> tuple[list[UUID], bool]:
    """One page of the calls a month's Growth counts, newest first, and whether there are
    more: the calls out on counted leads, or those that connected. Read from the very calls
    the number adds up (``_calls_page``), so the list is as long as the number. Calls at one
    moment stay on one page, as the page's cursor is a moment."""
    from ac_platform.lead_desk.store import call_answered, call_out

    begin, until = moments(month, desk.now)
    if before is not None:
        until = min(until, before)
    found: list[UUID] = []
    last: datetime | None = None
    older: tuple[datetime, UUID] | None = None
    while True:
        rows, older = await desk._calls_page(
            begin, until, person=person, team=team, counted=True, limit=READ, older=older
        )
        for row in rows:
            if row.actor is None or not call_out(row.data):
                continue
            if connected and not call_answered(row.data):
                continue
            if len(found) >= limit and row.at != last:
                return found, True
            found.append(row.event_id)
            last = row.at
        if older is None:
            return found, False


def compared(month: date, last: date) -> tuple[date, date]:
    """The month before, as many days in: a month still running is never set against a
    whole one."""
    start = before(month)
    if last == after(month) - timedelta(days=1):
        return start, month - timedelta(days=1)
    return start, min(month - timedelta(days=1), start + (last - month))


async def seen(desk: LeadDesk) -> Months:
    """The months with a lead that came in or a call: the team's for those who see the
    team, else the person's own."""
    team = desk.viewer.can_see_team
    me = desk.viewer.person_id

    def month_of(at: Any) -> Any:
        return cast(func.date_trunc("month", func.timezone(str(IST), at)), Date)

    found: dict[date, dict[str, int]] = {}
    came = month_of(ARRIVED)
    for month, count in (
        await desk.db.execute(
            select(came, func.count())
            .where(
                Lead.tenant_id == desk.tenant_id,
                worked(),
                *(() if team else (Lead.owner_person_id == me,)),
                *await desk._counted_leads(),
            )
            .group_by(came)
        )
    ).all():
        found.setdefault(month, {})["leads"] = int(count)
    made = month_of(LeadEvent.created_at)
    for month, count in (
        await desk.db.execute(
            select(made, func.count())
            .join(Lead, and_(Lead.id == LeadEvent.lead_id, Lead.tenant_id == LeadEvent.tenant_id))
            .where(
                LeadEvent.tenant_id == desk.tenant_id,
                LeadEvent.kind == "call",
                purposes.sales_events(desk.tenant_id),
                *(() if team else (LeadEvent.actor_person_id == me,)),
                *await desk._counted_leads(),
            )
            .group_by(made)
        )
    ).all():
        found.setdefault(month, {})["calls"] = int(count)
    now = desk._day_start().astimezone(IST).date().replace(day=1)
    found.setdefault(now, {})
    return Months(
        months=tuple(
            MonthSeen(month=month, **found[month])
            for month in sorted((month for month in found if month <= now), reverse=True)[:SHOWN]
        )
    )


async def held_steps(desk: LeadDesk) -> tuple[str, ...]:
    """The keys of the stages after the demo or meeting, in every pipeline."""
    return tuple(
        sorted(
            {
                stage.key
                for pipeline in await desk._pipeline_list()
                for stage in (await desk._labels(pipeline.key)).stages
                if stage.milestone == "appointment_done"
            }
        )
    )


def reaching(moved: Moved, held: Collection[str]) -> Any:
    """SQL for the history lines that count as reaching it, as Growth counts them."""
    wrote = LeadEvent.data
    moves = LeadEvent.kind.in_(("result", "stage"))
    if moved == "meetings":
        return and_(LeadEvent.kind == "meeting", wrote["action"].as_string() == "scheduled")
    if moved == "held":
        step = wrote["step"].as_string()
        return and_(
            moves,
            step.in_(list(held)),
            func.coalesce(wrote["from_step"].as_string(), "").is_distinct_from(step),
        )
    came = func.coalesce(wrote["from_stage"].as_string(), wrote["previous_stage"].as_string())
    return and_(moves, wrote["stage"].as_string() == moved, came.is_distinct_from(moved))


async def moved_leads(
    desk: LeadDesk,
    moved: Moved,
    since: date,
    until: date,
    *,
    person: UUID | None,
) -> tuple[Any, ...]:
    """SQL for the leads Growth counted as reaching ``moved`` between two days, both in, by
    ``person`` (None: by anyone), so its number opens exactly them."""
    begin, end = (
        datetime.combine(day, time.min, tzinfo=IST) for day in (since, until + timedelta(days=1))
    )
    return (
        # One list of leads, made once from the history. IS TRUE keeps it that: joined to the
        # leads instead, each lead was held against every line while the database didn't know
        # yet how many a new company has.
        Lead.id.in_(
            select(LeadEvent.lead_id).where(
                LeadEvent.tenant_id == desk.tenant_id,
                LeadEvent.created_at >= begin,
                LeadEvent.created_at < end,
                LeadEvent.actor_person_id.is_not(None)
                if person is None
                else LeadEvent.actor_person_id == person,
                reaching(moved, await held_steps(desk)),
                journeys.not_undone(),
                # A letter a program sent made nobody interested (interest.py).
                *(((await desk.interest()).line_counts,) if moved == "interested" else ()),
                or_(
                    LeadEvent.data["source"].as_string().is_(None),
                    LeadEvent.data["source"].as_string().not_in(transitions.BOOKKEEPING),
                ),
            )
        ).is_(True),
        Lead.binned_at.is_(None),
        *await desk._counted_leads(),
    )
