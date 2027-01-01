"""Task reminders on the seller's phone (work-memory engine, section 5;
docs/product/lead-desk/work-memory-engine.md).

Each due of an open task reminds once: a little before it for a call back or a meeting,
else when it is due (``scheduler.plan``). The sender writes the reminder's key to the
ledger (``lead_desk_task_reminders``) before it sends, so a reminder goes once, a snoozed
task reminds once for its new due, and two senders never both send.

It runs inside the lead alerts' pass (``push.collect``), under the same lock: its leads
join that pass's alerts, so a seller still gets one push per pass. A task that is its
lead's next action also marks that lead's due alert as sent, so the same due never
pushes twice (orchestrator, 24 Oct 2026: "a promise at 5:30 makes a reminder at 5:25,
overdue at 5:31, one notification only").
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Final, cast
from uuid import UUID, uuid4

from sqlalchemy import and_, exists, func, or_, select, true, tuple_
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk import scheduler
from ac_platform.lead_desk.contracts import AlertText
from ac_platform.lead_desk.models import Lead, LeadDevice, LeadTask, LeadTaskReminder

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

BATCH: Final = 200
# The longest a reminder goes before its due: a task's own lead time is at most a day.
LOOK_AHEAD: Final = timedelta(days=1)
# Pages of BATCH a pass reads for personal tasks (collect_personal).
PAGES: Final = 20
# The phone reads a personal task's words this soon after its push (one push a pass),
# like the other alerts with no lead; a test, milestone or owner alert that went after it
# within this long wins (http.alert_summary).
WORDS_NOW: Final = timedelta(minutes=3)
NEWER_WITHIN: Final = WORDS_NOW
# Where a personal task opens: the Tasks tab (the app opens only /leads paths).
TASKS_URL: Final = "/leads?tab=tasks"


def facts(task: LeadTask) -> scheduler.TaskFacts:
    """What the planner needs of a stored task."""
    place = (task.location or "").strip().lower()
    return scheduler.TaskFacts(
        task_id=str(task.id),
        kind=task.kind,  # type: ignore[arg-type]
        starts_at=task.starts_at,
        status=task.status,  # type: ignore[arg-type]
        remind_before=(
            None
            if task.remind_before_minutes is None
            else timedelta(minutes=task.remind_before_minutes)
        ),
        # A meeting at a place, not a link: the drive needs more time.
        in_person=task.kind == "meeting" and bool(place) and not place.startswith("http"),
        # A due set for soon reminds at its time (scheduler.SHORT_NOTICE).
        set_at=task.updated_at or task.created_at,
    )


async def collect(database: AsyncSession, now: datetime) -> list[Lead]:
    """The leads whose task reminds now, each reminder recorded in the ledger (the caller
    commits, then sends)."""
    has_device = exists().where(
        LeadDevice.tenant_id == LeadTask.tenant_id,
        LeadDevice.person_id == LeadTask.owner_person_id,
    )
    rows = (
        await database.execute(
            select(LeadTask, Lead)
            .join(Lead, and_(Lead.tenant_id == LeadTask.tenant_id, Lead.id == LeadTask.lead_id))
            .where(
                LeadTask.status == "open",
                LeadTask.owner_person_id.is_not(None),
                LeadTask.starts_at > now - scheduler.STALE,
                LeadTask.starts_at <= now + LOOK_AHEAD,
                has_device,
            )
            .order_by(LeadTask.starts_at, LeadTask.id)
            .limit(BATCH)
            .with_for_update(of=LeadTask, skip_locked=True)
        )
    ).all()
    if not rows:
        return []
    tasks = {str(task.id): (task, lead) for task, lead in rows}
    sent = {
        (str(task_id), cast(scheduler.ReminderKind, kind), for_due_at)
        for task_id, kind, for_due_at in (
            await database.execute(
                select(
                    LeadTaskReminder.task_id, LeadTaskReminder.kind, LeadTaskReminder.for_due_at
                ).where(LeadTaskReminder.task_id.in_([task.id for task, _ in rows]))
            )
        ).tuples()
    }
    leads: list[Lead] = []
    for reminder in scheduler.due_now((facts(task) for task, _ in rows), sent, now):
        task, lead = tasks[reminder.task_id]
        claimed = await database.scalar(
            insert(LeadTaskReminder)
            .values(
                id=uuid4(),
                tenant_id=task.tenant_id,
                task_id=task.id,
                kind=reminder.kind,
                for_due_at=reminder.for_due_at,
                send_at=reminder.send_at,
                deferred=reminder.deferred,
                claimed_at=now,
                sent_at=now,
            )
            .on_conflict_do_nothing(index_elements=["task_id", "kind", "for_due_at"])
            .returning(LeadTaskReminder.id)
        )
        if claimed is None:
            continue
        # The lead's own due alert is this same promise: it is sent now.
        if lead.next_action_at == task.starts_at:
            lead.alerted_due_at = lead.next_action_at
        if lead.owner_person_id == task.owner_person_id and not await _call_is_off(
            database, task, lead, now
        ):
            leads.append(lead)
    return leads


async def _call_is_off(database: AsyncSession, task: LeadTask, lead: Lead, now: datetime) -> bool:
    """A task to call somebody who said no or stop to calls since, or of a seller whose calls
    aren't open: it stays in the list and rings nobody."""
    from ac_platform.lead_desk.store import LeadDesk, Viewer
    from ac_platform.lead_desk.tasks import CALLING_KINDS

    if task.kind not in CALLING_KINDS or task.owner_person_id is None:
        return False
    viewer = Viewer(task.owner_person_id, task.tenant_id, "member", "")
    return bool(await LeadDesk(database, viewer, now=now).not_to_ring([lead.id]))


# ----- a task of your own (no lead) ---------------------------------------------------------
# Dipak, 17 Dec 2026 (#12): "personal tasks" exist in the app but never reminded: collect()
# above joins each task's lead, so a task with no lead was never picked. Same ledger, same
# once-only claim; the push carries ids only and the app reads the words from
# GET /v1/lead-desk/alert on the person's own session, like the other lead-less alerts.


@dataclass(slots=True)
class PersonalTaskAlert:
    tenant_id: UUID
    person_id: UUID
    task_ids: list[UUID] = field(default_factory=list)
    tokens: list[str] = field(default_factory=list)

    def data(self) -> dict[str, str]:
        """The FCM data: no lead, so the app asks for this person's words; never the title."""
        return {
            "type": "lead_desk",
            "kind": "due",
            "tenant": str(self.tenant_id),
            "alerts": str(len(self.task_ids)),
            "count": "0",
            # A task that is due: the phone's Reminders channel (owner, 22 Nov 2026).
            "reminder": "1",
        }


async def collect_personal(database: AsyncSession, now: datetime) -> list[PersonalTaskAlert]:
    """Personal tasks (no lead) whose reminder is due now, each recorded in the ledger,
    grouped one alert per person (the caller commits, then sends).

    Read in pages of BATCH in due order (up to PAGES), not one batch: a reminder goes at
    its own lead time, so tasks due sooner whose reminders are not ready, or already went,
    never hold back a later task whose reminder is due now (Codex's reviews on release PR
    848)."""
    has_device = exists().where(
        LeadDevice.tenant_id == LeadTask.tenant_id,
        LeadDevice.person_id == LeadTask.owner_person_id,
    )
    alerts: dict[tuple[UUID, UUID], PersonalTaskAlert] = {}
    after: tuple[datetime, UUID] | None = None
    for _ in range(PAGES):
        tasks = (
            await database.scalars(
                select(LeadTask)
                .where(
                    LeadTask.lead_id.is_(None),
                    LeadTask.status == "open",
                    LeadTask.owner_person_id.is_not(None),
                    LeadTask.starts_at > now - scheduler.STALE,
                    LeadTask.starts_at <= now + LOOK_AHEAD,
                    has_device,
                    true() if after is None else tuple_(LeadTask.starts_at, LeadTask.id) > after,
                )
                .order_by(LeadTask.starts_at, LeadTask.id)
                .limit(BATCH)
                .with_for_update(skip_locked=True)
            )
        ).all()
        if not tasks:
            break
        await _claim(database, tasks, now, alerts)
        if len(tasks) < BATCH:
            break
        after = (tasks[-1].starts_at, tasks[-1].id)
    if not alerts:
        return []
    for tenant_id, person_id, token in (
        await database.execute(
            select(LeadDevice.tenant_id, LeadDevice.person_id, LeadDevice.token).where(
                or_(
                    *(
                        and_(LeadDevice.tenant_id == tenant, LeadDevice.person_id == person)
                        for tenant, person in alerts
                    )
                )
            )
        )
    ).tuples():
        alerts[(tenant_id, person_id)].tokens.append(token)
    return [alert for alert in alerts.values() if alert.tokens]


async def _claim(
    database: AsyncSession,
    tasks: Sequence[LeadTask],
    now: datetime,
    alerts: dict[tuple[UUID, UUID], PersonalTaskAlert],
) -> None:
    """Record each due reminder of these tasks once (the ledger's unique key) and add the
    ones this pass claimed to their owner's alert."""
    by_id = {str(task.id): task for task in tasks}
    sent = {
        (str(task_id), cast(scheduler.ReminderKind, kind), for_due_at)
        for task_id, kind, for_due_at in (
            await database.execute(
                select(
                    LeadTaskReminder.task_id, LeadTaskReminder.kind, LeadTaskReminder.for_due_at
                ).where(LeadTaskReminder.task_id.in_([task.id for task in tasks]))
            )
        ).tuples()
    }
    for reminder in scheduler.due_now((facts(task) for task in tasks), sent, now):
        task = by_id[reminder.task_id]
        claimed = await database.scalar(
            insert(LeadTaskReminder)
            .values(
                id=uuid4(),
                tenant_id=task.tenant_id,
                task_id=task.id,
                kind=reminder.kind,
                for_due_at=reminder.for_due_at,
                send_at=reminder.send_at,
                deferred=reminder.deferred,
                claimed_at=now,
                sent_at=now,
            )
            .on_conflict_do_nothing(index_elements=["task_id", "kind", "for_due_at"])
            .returning(LeadTaskReminder.id)
        )
        if claimed is None or task.owner_person_id is None:
            continue
        key = (task.tenant_id, task.owner_person_id)
        alert = alerts.setdefault(key, PersonalTaskAlert(tenant_id=key[0], person_id=key[1]))
        if task.id not in alert.task_ids:
            alert.task_ids.append(task.id)


async def newer_lead(desk: LeadDesk, sent_at: datetime) -> bool:
    """Whether a lead alert went to this person after ``sent_at``."""
    # A lead alert that went to this person after the reminder reads these same plain words
    # (a group of new leads, calls due): it keeps its own (Codex's reviews on release PR
    # 848). The pass marks a lead it pushed (alerted_assigned_at, alerted_due_at): a new
    # lead goes to those who see it (owners and admins see every lead), a call due only to
    # the lead's owner.
    found = await desk.db.scalar(
        select(
            exists().where(
                desk._visible(),
                or_(
                    # The marker is the assignment it alerted (push.collect): a lead given
                    # to someone since, and not pushed again, has an older one.
                    and_(
                        Lead.alerted_assigned_at
                        == func.coalesce(Lead.assigned_at, Lead.created_at),
                        Lead.alerted_assigned_at > sent_at,
                    ),
                    and_(
                        Lead.owner_person_id == desk.viewer.person_id,
                        Lead.alerted_due_at.is_not(None),
                        Lead.alerted_due_at > sent_at,
                        Lead.alerted_due_at <= desk.now,
                    ),
                ),
            )
        )
    )
    return bool(found)


def reminder(task: LeadTask) -> AlertText:
    """What a personal task says when it is due. One of Dipak's lessons, given with a day,
    opens as that lesson, and its note, which only names it for the app, is not said."""
    from ac_platform.ask_dipak.training import lesson_url  # it reaches the tasks
    from ac_platform.lead_desk.store import clock_text

    lesson = lesson_url(task.note)
    given = task.created_by_person_id not in (None, task.owner_person_id)
    whose = "From your manager" if given else "Your own task"
    note = None if lesson else task.note
    return AlertText(
        title=f"{task.title} at {clock_text(task.starts_at)}"[:120],
        body=" · ".join(part for part in (note, task.location, whose) if part)[:240],
        lead_id=None,
        url=lesson or TASKS_URL,
    )


async def words(desk: LeadDesk) -> tuple[AlertText, datetime] | None:
    """The words of the personal task just reminded to this person ("Pay the office rent
    at 5:30 PM", its note and place) and when that reminder went. None when none is that
    fresh, so the usual words answer."""
    found = (
        await desk.db.execute(
            select(LeadTask, LeadTaskReminder.sent_at, LeadTaskReminder.for_due_at)
            .join(LeadTaskReminder, LeadTaskReminder.task_id == LeadTask.id)
            .where(
                LeadTask.tenant_id == desk.tenant_id,
                LeadTask.lead_id.is_(None),
                LeadTask.owner_person_id == desk.viewer.person_id,
                LeadTask.status == "open",
                LeadTaskReminder.tenant_id == desk.tenant_id,
                LeadTaskReminder.sent_at > desk.now - WORDS_NOW,
            )
            .order_by(LeadTaskReminder.sent_at.desc(), LeadTask.starts_at)
            .limit(1)
        )
    ).first()
    if found is None or found[1] is None:
        return None
    task, sent_at, for_due_at = found
    if await newer_lead(desk, sent_at):
        return None
    if for_due_at == task.created_at:
        from ac_platform.lead_desk import task_given

        # Just given to them, not due yet (task_given.collect).
        return await task_given.words(desk, task), sent_at
    return reminder(task), sent_at
