"""A task somebody else gives a seller reaches them at once, not only when it is due.

- A bell line as it is given ("Asha gave you a task"), read again once the task is done or
  taken off the list. It is stored under a kind the table knows and named by its dedupe key,
  like the Founders Brain's news (``ask_dipak.founders_brain_notice``); it shows only in its
  own workspace.
- One phone alert, inside the team's work hours (9 to 8 where none are set): a task given at
  night waits for the morning. None when the line was read by then, the task is done, its own
  reminder went first or it is due within ``SOON`` (that reminder says it), and none to who
  switched every alert off.

The alert goes once: the pass writes a row to the reminder ledger first, kept under the moment
the task was given, which no reminder uses (``task_push``). It carries ids only; the app reads
the words on the seller's own session (``task_push.words``).
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Final
from uuid import UUID, uuid4

from sqlalchemy import and_, exists, func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk import notify_prefs, task_push
from ac_platform.lead_desk.contracts import AlertText
from ac_platform.lead_desk.models import (
    LeadDeskSettings,
    LeadDevice,
    LeadTask,
    LeadTaskReminder,
)
from ac_platform.product_updates.models import Notification
from ac_platform.tenancy.models import Membership

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

KIND: Final = "task_given"
STORED_KIND: Final = "invite_received"
DEDUPE: Final = "task-given:"
# The ledger's kind for "it was given"; its due is the moment it was given.
LEDGER: Final = "before"
# Due sooner than this, its own reminder is the alert.
SOON: Final = timedelta(minutes=10)
# Later than this it is no news.
LATEST: Final = timedelta(days=4)
BATCH: Final = 200


def _title(giver: str, task: LeadTask) -> str:
    from ac_platform.ask_dipak.training import lesson_of  # it reaches the tasks

    return f"{giver} gave you a {'lesson' if lesson_of(task.note) else 'task'}"[:120]


def _where(task: LeadTask) -> str:
    """One of Dipak's lessons, given with a day, opens as that lesson; a task, the list."""
    from ac_platform.ask_dipak.training import lesson_url  # it reaches the tasks

    return lesson_url(task.note) or task_push.TASKS_URL


async def tell(desk: LeadDesk, task: LeadTask) -> None:
    """The bell line of a task just given to its owner."""
    from ac_platform.call_data.commitments import when_text  # it reaches the store

    if task.owner_person_id is None:
        return
    desk.db.add(
        Notification(
            id=uuid4(),
            person_id=task.owner_person_id,
            tenant_id=task.tenant_id,
            kind=STORED_KIND,
            dedupe_key=f"{DEDUPE}{task.id}",
            title=_title(desk.viewer.name, task),
            # A line stays in the bell: its day is a date, never "tomorrow".
            body=f"{task.title}\n{when_text(task.starts_at)}"[:1000],
            href=_where(task),
            urgent=True,
            created_at=desk.now,
        )
    )


async def settled(db: AsyncSession, task: LeadTask, now: datetime) -> None:
    """The task is done or off the list: its line is read."""
    if task.lead_id is not None or task.created_by_person_id in (None, task.owner_person_id):
        return
    await db.execute(
        update(Notification)
        .where(
            Notification.person_id == task.owner_person_id,
            Notification.dedupe_key == f"{DEDUPE}{task.id}",
            Notification.read_at.is_(None),
        )
        .values(read_at=now)
        .execution_options(synchronize_session=False)
    )


def _daytime(config: dict[str, object], now: datetime) -> bool:
    hours = work_hours.parse(config)
    if hours is not None:
        return work_hours.inside(hours, now)
    return 9 <= now.astimezone(work_hours.IST).hour < 20


async def collect(db: AsyncSession, now: datetime) -> list[task_push.PersonalTaskAlert]:
    """The tasks given and not told yet on a phone, each recorded in the ledger, one alert a
    person (the caller commits, then sends)."""
    waiting = (
        await db.execute(
            select(LeadTask, LeadDeskSettings.config)
            .join(
                Notification,
                and_(
                    Notification.person_id == LeadTask.owner_person_id,
                    Notification.dedupe_key == func.concat(DEDUPE, LeadTask.id),
                    Notification.read_at.is_(None),
                ),
            )
            .outerjoin(LeadDeskSettings, LeadDeskSettings.tenant_id == LeadTask.tenant_id)
            .where(
                LeadTask.lead_id.is_(None),
                LeadTask.status == "open",
                LeadTask.created_at > now - LATEST,
                LeadTask.starts_at > now + SOON,
                LeadTask.created_by_person_id.is_distinct_from(LeadTask.owner_person_id),
                exists().where(
                    LeadDevice.tenant_id == LeadTask.tenant_id,
                    LeadDevice.person_id == LeadTask.owner_person_id,
                ),
                exists().where(
                    Membership.tenant_id == LeadTask.tenant_id,
                    Membership.person_id == LeadTask.owner_person_id,
                    Membership.status == "active",
                    Membership.ended_at.is_(None),
                ),
                # Told before, or its own reminder already went (an early one, for a meeting).
                ~exists().where(
                    LeadTaskReminder.tenant_id == LeadTask.tenant_id,
                    LeadTaskReminder.task_id == LeadTask.id,
                ),
            )
            .order_by(LeadTask.created_at, LeadTask.id)
            .limit(BATCH)
            .with_for_update(of=LeadTask, skip_locked=True)
        )
    ).all()
    alerts: dict[tuple[UUID, UUID], task_push.PersonalTaskAlert] = {}
    for task, kept in waiting:
        config = kept or {}
        who = task.owner_person_id
        if not _daytime(config, now) or not any(notify_prefs.read(config, who).on.values()):
            continue
        claimed = await db.scalar(
            insert(LeadTaskReminder)
            .values(
                id=uuid4(),
                tenant_id=task.tenant_id,
                task_id=task.id,
                kind=LEDGER,
                for_due_at=task.created_at,
                send_at=task.created_at,
                deferred=False,
                claimed_at=now,
                sent_at=now,
            )
            .on_conflict_do_nothing(index_elements=["task_id", "kind", "for_due_at"])
            .returning(LeadTaskReminder.id)
        )
        if claimed is None:
            continue
        key = (task.tenant_id, who)
        alerts.setdefault(
            key, task_push.PersonalTaskAlert(tenant_id=key[0], person_id=key[1])
        ).task_ids.append(task.id)
    if not alerts:
        return []
    for tenant_id, person_id, token in (
        await db.execute(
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


async def words(desk: LeadDesk, task: LeadTask) -> AlertText:
    """The alert's words: who gave it, what it is and when it is due."""
    from ac_platform.call_data.commitments import day_text  # it reaches the store

    return AlertText(
        title=_title(await desk._name(task.created_by_person_id), task),
        body=f"{task.title} · {day_text(task.starts_at, desk.now)}"[:240],
        lead_id=None,
        url=_where(task),
    )
