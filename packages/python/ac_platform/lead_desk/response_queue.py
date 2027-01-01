"""Personal work queue, sharing lead visibility, tasks and row signals with the desk."""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING

from pydantic import Field
from sqlalchemy import select

from ac_platform.lead_desk.contracts import LeadRow, Model, TaskView
from ac_platform.lead_desk.models import Lead, LeadMeeting, LeadTask
from ac_platform.lead_desk.response_ladder import cycle, histories, stopped
from ac_platform.lead_desk.sides import on_side
from ac_platform.lead_desk.tasks import CALLING_KINDS
from ac_platform.lead_desk.tasks import views as task_views
from ac_platform.lead_desk.vocabulary import OPEN_STAGES

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk


class Visit(Model):
    lead: LeadRow
    starts_at: str
    location: str | None


class View(Model):
    fresh: tuple[LeadRow, ...]
    stale: tuple[LeadRow, ...]
    hot: tuple[LeadRow, ...]
    due: tuple[TaskView, ...]
    overdue: tuple[TaskView, ...]
    upcoming: tuple[TaskView, ...]
    visits: tuple[Visit, ...]
    counts: dict[str, int]
    generated_at: str
    older: int | None = Field(default=None, exclude_if=lambda v: v is None)


async def view(desk: LeadDesk, *, fresh_only: bool = False) -> View:
    # Always the signed-in person's queue. Team picker is P1-6.
    leads = (
        await desk.db.scalars(
            select(Lead)
            .where(
                desk._visible(),
                # Match Home and the desk work views, including the sandbox exception.
                *await desk._counted_leads(),
                Lead.owner_person_id == desk.viewer.person_id,
                on_side("inbound"),
                Lead.stage.in_(OPEN_STAGES),
            )
            .order_by(Lead.created_at.desc(), Lead.id)
        )
    ).all()
    rows = {r.lead_id: r for r in await desk._rows(leads)}
    # Keep tasks and booked visits on Home; the freshness rule only changes its lead lists.
    hidden = set()
    if fresh_only and leads:
        hidden = set(
            await desk.db.scalars(
                select(Lead.id).where(
                    Lead.tenant_id == desk.tenant_id,
                    Lead.id.in_(rows),
                    await desk.older_predicate(),
                )
            )
        )
    visible = [lead for lead in leads if lead.id not in hidden]
    # Whom nobody is asked to call waits in no list of calls (permission.py).
    no_call = await desk.not_to_ring([lead.id for lead in leads])
    events = await histories(desk.db, desk.tenant_id, visible)
    uncontacted = [
        lead
        for lead in visible
        if lead.stage == "new"
        and lead.id not in no_call
        and not any(
            stopped(e) and e.created_at >= cycle(lead, events[lead.id]) for e in events[lead.id]
        )
    ]
    fresh = tuple(
        rows[lead.id]
        for lead in uncontacted
        if cycle(lead, events[lead.id]) >= desk.now - timedelta(hours=24)
    )
    stale = tuple(
        rows[lead.id]
        for lead in reversed(uncontacted)
        if cycle(lead, events[lead.id]) < desk.now - timedelta(hours=24)
    )
    # Returning buyers are an explicit hot signal in the atlas. Buyer scoring is P1-1;
    # this slice does not invent a formula or assign a score to an unscored lead.
    hot = tuple(
        rows[lead.id]
        for lead in visible
        if rows[lead.id].re_enquiry_count > 0 and lead.id not in no_call
    )
    tasks = (
        await desk.db.scalars(
            select(LeadTask)
            .where(
                LeadTask.tenant_id == desk.tenant_id,
                LeadTask.owner_person_id == desk.viewer.person_id,
                LeadTask.status == "open",
                (LeadTask.lead_id.is_(None) | LeadTask.lead_id.in_(list(rows))),
            )
            .order_by(LeadTask.starts_at, LeadTask.id)
        )
    ).all()
    tasks = tuple(t for t in tasks if not (t.kind in CALLING_KINDS and t.lead_id in no_call))
    names = {t.id: rows[t.lead_id].name for t in tasks if t.lead_id in rows}
    shaped = await task_views(desk.db, tasks, None, desk.now, names)
    day_end = desk._day_start() + timedelta(days=1)
    due = tuple(t for t in shaped if desk._day_start() <= t.starts_at < day_end)
    overdue = tuple(t for t in shaped if t.starts_at < desk._day_start())
    upcoming = tuple(t for t in shaped if t.starts_at >= day_end)
    meetings = (
        await desk.db.scalars(
            select(LeadMeeting)
            .where(
                LeadMeeting.tenant_id == desk.tenant_id,
                LeadMeeting.lead_id.in_(list(rows)),
                LeadMeeting.status == "scheduled",
                LeadMeeting.mode == "in_person",
                LeadMeeting.starts_at >= desk._day_start(),
                LeadMeeting.starts_at < day_end + timedelta(days=1),
            )
            .order_by(LeadMeeting.starts_at, LeadMeeting.id)
        )
    ).all()
    visits = tuple(
        Visit(lead=rows[m.lead_id], starts_at=m.starts_at.isoformat(), location=m.location)
        for m in meetings
    )
    counts = {
        "fresh": len(fresh) + len(stale),
        "stale": len(stale),
        "hot": len(hot),
        "due": len(due),
        "overdue": len(overdue),
        "upcoming": len(upcoming),
        "visits": len(visits),
    }
    return View(
        fresh=fresh[:50],
        stale=stale[:50],
        hot=hot[:50],
        due=due[:50],
        overdue=overdue[:50],
        upcoming=upcoming[:50],
        visits=visits[:50],
        counts=counts,
        generated_at=desk.now.isoformat(),
        older=len(hidden) if fresh_only else None,
    )
