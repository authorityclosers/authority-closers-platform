"""One light answer a minute: has anything on this person's leads changed (23 Dec 2026)?

An open app asks here each minute, and reads its desk, its sides' numbers and its list again
when ``mark`` has moved. The mark stands for all they are made of: the leads this person sees,
the lines in those leads' history, the stages' and tags' own names, the settings, and what time
alone changes (a follow-up falling due, a lead turning late, the day, the work hours).

It is opaque, and it covers a seller's own leads, or the team's for those who see the team:
nothing else ever moves it. The Leads badge comes along when the mark isn't the one the app
already has, and what is due within the hour comes with every answer. Reads only.
"""

from __future__ import annotations

import hashlib
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Literal

from pydantic import Field
from sqlalchemy import extract, func, select, true

from ac_platform.lead_desk import due_soon, response_ladder
from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk.contracts import SCHEMA, Badge, Model, SoonItem
from ac_platform.lead_desk.models import (
    Lead,
    LeadEvent,
    LeadJourneyVersion,
    LeadPipeline,
    LeadRep,
    LeadTag,
)
from ac_platform.product_updates.reading import lead_lines
from ac_platform.tenancy.models import Membership

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

# A line keeps the time of what it tells: a phone hands over last evening's calls in the
# morning, and a missed call asks for a call back for three days (store.CALL_BACK_DAYS).
LINES_BACK = timedelta(days=3)


class Pulse(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    # The same words again: nothing the person sees on Leads has changed.
    mark: str
    # The Leads badge; empty when the app asked with this very mark.
    badge: Badge | None = None
    # The soonest thing due within the hour (GET /soon's item).
    item: SoonItem | None = None
    generated_at: datetime


async def read(desk: LeadDesk, known: str | None = None) -> Pulse:
    """``known``: the mark the app has, so an answer that says "the same" stays small."""
    mark = await read_mark(desk)
    return Pulse(
        mark=mark,
        badge=None if mark == known else await desk.badge(),
        item=(await due_soon.soon(desk)).item,
        generated_at=desk.now,
    )


def _epoch(column: Any) -> Any:
    return extract("epoch", column)


async def read_mark(desk: LeadDesk) -> str:
    from ac_platform.lead_desk.store import overdue_filter

    revision, config = await desk.settings()
    work = work_hours.parse(config)
    ladder = response_ladder.read(config)
    parts: list[Any] = [
        # Whose leads: two workspaces have a mark each, before anything came in too.
        desk.tenant_id,
        desk.viewer.person_id,
        desk.viewer.role,
        desk._day_start(),
        revision,
        # New leads wait outside the work hours, and a row's response clock stops.
        work_hours.paused(work, desk.now),
        response_ladder.clock_state(work if ladder.working_hours_only else None, desk.now)[0],
        # That clock's own steps: saved beside the settings, whose revision stays.
        ladder.model_dump_json(),
        *await _names(desk),
        # The bell's lead lines come with the sides' numbers (sides.py).
        *(line["id"] for line in await lead_lines(desk.db, desk.viewer.person_id, desk.tenant_id)),
    ]
    # Every change to a lead writes its ``updated_at``. Their sum, not the newest alone: a
    # change saved a moment after a newer one moves it too.
    leads = (
        func.count(),
        func.sum(_epoch(Lead.updated_at)),
        func.count().filter(Lead.next_action_at <= desk.now),
        func.count().filter(overdue_filter(desk.now)),
    )
    if desk.viewer.can_see_team:
        parts += (await desk.db.execute(select(*leads).where(desk._seen()))).one()
        parts += await _team_lines(desk)
    else:
        lines = _lines(LeadEvent.tenant_id == Lead.tenant_id, LeadEvent.lead_id == Lead.id, desk)
        parts += (
            await desk.db.execute(
                select(*leads, func.sum(lines.c.lines), func.max(lines.c.newest))
                .select_from(Lead)
                .join(lines, true())
                .where(
                    Lead.tenant_id == desk.tenant_id,
                    Lead.owner_person_id == desk.viewer.person_id,
                )
            )
        ).one()
    said = "|".join("" if part is None else str(part) for part in parts)
    return hashlib.sha256(said.encode()).hexdigest()[:24]


async def _names(desk: LeadDesk) -> tuple[Any, ...]:
    """The workspace's own stages, pipelines and tags, as the rows name them, and whether
    new leads come to this person."""
    tenant = desk.tenant_id
    found = await desk.db.execute(
        select(
            select(LeadRep.updated_at)
            .where(LeadRep.tenant_id == tenant, LeadRep.person_id == desk.viewer.person_id)
            .scalar_subquery(),
            select(func.max(LeadJourneyVersion.version))
            .where(LeadJourneyVersion.tenant_id == tenant)
            .scalar_subquery(),
            select(func.max(LeadPipeline.updated_at))
            .where(LeadPipeline.tenant_id == tenant)
            .scalar_subquery(),
            select(func.count()).where(LeadPipeline.tenant_id == tenant).scalar_subquery(),
            select(func.sum(LeadTag.revision)).where(LeadTag.tenant_id == tenant).scalar_subquery(),
            select(func.count()).where(LeadTag.tenant_id == tenant).scalar_subquery(),
        )
    )
    return tuple(found.one())


def _lines(whose: Any, which: Any, desk: LeadDesk) -> Any:
    """The last days' history lines of one lead or one person: how many, and the newest."""
    return (
        select(func.count().label("lines"), func.max(LeadEvent.created_at).label("newest"))
        .where(whose, which, LeadEvent.created_at >= desk._day_start() - LINES_BACK)
        .lateral("lines")
    )


async def _team_lines(desk: LeadDesk) -> tuple[Any, ...]:
    """The team's lines, person by person (the history's own index), and the ones Sales XRay
    wrote by itself."""
    lines = _lines(
        LeadEvent.tenant_id == Membership.tenant_id,
        LeadEvent.actor_person_id == Membership.person_id,
        desk,
    )
    people = (
        await desk.db.execute(
            select(func.sum(lines.c.lines), func.sum(_epoch(lines.c.newest)))
            .select_from(Membership)
            .join(lines, true())
            .where(Membership.tenant_id == desk.tenant_id)
        )
    ).one()
    by_itself = (
        await desk.db.execute(
            select(func.count(), func.max(LeadEvent.created_at)).where(
                LeadEvent.tenant_id == desk.tenant_id,
                LeadEvent.actor_person_id.is_(None),
                LeadEvent.created_at >= desk._day_start() - LINES_BACK,
            )
        )
    ).one()
    return (*people, *by_itself)
