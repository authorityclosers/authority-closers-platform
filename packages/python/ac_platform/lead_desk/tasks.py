"""The task writer (work-memory engine, section 3; docs/product/lead-desk/work-memory-engine.md).

A task is what a seller must do for a lead: call back, WhatsApp, email, send a file, a
meeting, or something else. The row is the task as it stands; each change also writes
one ``task`` event on the lead, so the lead's history and My work show it.

- Every command carries the device's command id. The same command twice changes nothing
  the second time and answers the task as it is (a retry, a queued write sent again).
- A change made on an older revision is merged, not refused: the change made later on its
  device wins, and the other is kept in the history as superseded.
- The lead's next action is a projection: its earliest open call-back, so every reader and
  the phone alerts keep working; the other kinds are the Tasks list's work and keep the lead
  out of To Call (3 Nov 2026). A follow-up set the old way (no task) is left alone.
- A task follows its lead: reassigning the lead moves its open tasks to the new owner.
- A task may have no lead (migration 0147; owner order, 30 Oct 2026: "optional linked
  lead"): a task of your own, on your list. It keeps no lead history, so a retried or
  older change is told by its revision and answers the task as it is.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import TYPE_CHECKING, Any, Final, Literal
from uuid import UUID, uuid4

from sqlalchemy import and_, func, or_, select, update

from ac_platform.identity import person_photos
from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk import scheduler
from ac_platform.lead_desk.commitments import IST, TASK_KINDS, title_for
from ac_platform.lead_desk.contracts import (
    TaskAction,
    TaskBucket,
    TaskChange,
    TaskCommand,
    TaskList,
    TaskSnooze,
    TaskView,
)
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.history import HISTORY
from ac_platform.lead_desk.models import Lead, LeadTask

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

OPEN: Final = "open"
# How far ahead a due may be, and how far back (a note written late in the evening about
# this morning's promise).
LATEST: Final = timedelta(days=366)
EARLIEST: Final = timedelta(days=1)
LIST_LIMIT: Final = 200
# Tasks are the non-calling work (Dipak's handoff: Home item 5, "up to three due non-calling
# tasks"; the metrics table: "do not double-count follow-up tasks"): a call-back lives in
# Follow-ups and To Call. One rule for the Tasks page and Home, list and counts alike.
CALLING_KINDS: Final[tuple[str, ...]] = ("call_back",)
# A task of your own without words of its own is named by its kind.
OWN_TITLES: Final[Mapping[str, str]] = {
    "call_back": "Call back",
    "whatsapp": "WhatsApp",
    "email": "Email",
    "send_file": "Send a file",
    "meeting": "Meeting",
    "other": "To do",
}

Action = Literal[
    "created",
    "changed",
    "snoozed",
    "done",
    "undone",
    "cancelled",
    "reassigned",
    "rolled_over",
    "superseded",
]


def bucket(task: LeadTask, now: datetime) -> TaskBucket | None:
    """Overdue, today or upcoming, in the business's day (India time)."""
    if task.status != OPEN:
        return None
    if now >= task.starts_at + scheduler.OVERDUE_FROM:
        return "overdue"
    today_end = datetime.combine(
        now.astimezone(IST).date() + timedelta(days=1), time.min, tzinfo=IST
    )
    return "today" if task.starts_at < today_end else "upcoming"


def view(
    task: LeadTask,
    lead_name: str | None,
    now: datetime,
    photos: Mapping[UUID, str | None] | None = None,
    side: Literal["inbound", "cold"] | None = None,
    owner_name: str | None = None,
    created_by_name: str | None = None,
) -> TaskView:
    return TaskView(
        task_id=task.id,
        lead_id=task.lead_id,
        lead_name=lead_name,
        kind=task.kind,
        title=task.title,
        note=task.note,
        starts_at=task.starts_at,
        ends_at=task.ends_at,
        location=task.location,
        status=task.status,
        done_at=task.done_at,
        original_due_at=task.original_due_at,
        snoozes=task.snoozes,
        rollovers=task.rollovers,
        source=task.source,
        revision=task.revision,
        owner_person_id=task.owner_person_id,
        overdue=bucket(task, now) == "overdue",
        bucket=bucket(task, now),
        created_by_person_id=task.created_by_person_id,
        created_by_photo_url=(photos or {}).get(task.created_by_person_id)
        if task.created_by_person_id
        else None,
        lead_side=side,
        owner_name=owner_name,
        created_by_name=created_by_name,
    )


async def views(
    db: Any, tasks: Iterable[LeadTask], lead_name: str | None, now: datetime, names: Any = None
) -> tuple[TaskView, ...]:
    """Tasks with their writers' photos: one photo read for them all. ``names`` gives each
    task's lead name when they are on different leads."""
    listed = list(tasks)
    photos = await person_photos.photo_urls(db, (task.created_by_person_id for task in listed))
    owners = await _owner_names(
        db,
        (person for task in listed for person in (task.owner_person_id, task.created_by_person_id)),
    )
    # Each lead's side in one read: only "cold" is Cold (migration 0146).
    lead_ids = {task.lead_id for task in listed if task.lead_id is not None}
    sides: dict[UUID, Literal["inbound", "cold"]] = {}
    if lead_ids:
        for lead_id, pipeline in (
            await db.execute(select(Lead.id, Lead.pipeline).where(Lead.id.in_(lead_ids)))
        ).all():
            sides[lead_id] = "cold" if pipeline == "cold" else "inbound"
    return tuple(
        view(
            task,
            lead_name if lead_name is not None else (names or {}).get(task.id),
            now,
            photos,
            sides.get(task.lead_id) if task.lead_id is not None else None,
            owners.get(task.owner_person_id) if task.owner_person_id is not None else None,
            owners.get(task.created_by_person_id)
            if task.created_by_person_id not in (None, task.owner_person_id)
            else None,
        )
        for task in listed
    )


async def _owner_names(db: Any, people: Iterable[UUID | None]) -> dict[UUID, str]:
    """Whose each task is, in one read: "for Priya" on a row that isn't the viewer's."""
    from ac_platform.identity.models import Person
    from ac_platform.lead_desk.store import person_name

    wanted = {person for person in people if person is not None}
    if not wanted:
        return {}
    return {
        person.id: person_name(person)
        for person in (await db.scalars(select(Person).where(Person.id.in_(wanted)))).all()
    }


@dataclass(frozen=True, slots=True)
class _Change:
    task: LeadTask
    lead: Lead | None  # the task's lead, locked when the change goes ahead; else None
    go: bool  # False: nothing to change (a replay, or superseded)
    paying: bool = False  # it is about a day a merged customer promised to pay on


@dataclass(frozen=True, slots=True)
class _Closed:
    """A task as it was when it stopped being one the lead waits on: done, cancelled, or a
    call-back changed into another kind."""

    due: datetime
    kind: str
    title: str

    @classmethod
    def of(cls, task: LeadTask) -> _Closed:
        return cls(task.starts_at, task.kind, task.title)


class TaskBook:
    def __init__(self, desk: LeadDesk) -> None:
        self.desk = desk
        self.db = desk.db
        self.tenant_id = desk.tenant_id
        self.now = desk.now

    # ----- reading ------------------------------------------------------------------

    async def _hours(self) -> work_hours.WorkHours | None:
        return work_hours.parse((await self.desk.settings())[1])

    async def _task(self, task_id: UUID, *, lock: bool = False) -> LeadTask:
        query = select(LeadTask).where(LeadTask.tenant_id == self.tenant_id, LeadTask.id == task_id)
        if lock:
            query = query.with_for_update().execution_options(populate_existing=True)
        task = await self.db.scalar(query)
        if task is None:
            raise DeskError(404, "This task isn't on your desk.")
        if task.lead_id is None:
            # A task of your own: its owner's, and their managers'.
            viewer = self.desk.viewer
            if not (viewer.can_manage or task.owner_person_id == viewer.person_id):
                raise DeskError(404, "This task isn't on your desk.")
        else:
            # The lead must be on the viewer's desk too.
            await self.desk._lead(task.lead_id)
        return task

    async def open_for(self, lead_id: UUID) -> list[LeadTask]:
        return list(
            (
                await self.db.scalars(
                    select(LeadTask)
                    .where(
                        LeadTask.tenant_id == self.tenant_id,
                        LeadTask.lead_id == lead_id,
                        LeadTask.status == OPEN,
                    )
                    .order_by(LeadTask.starts_at, LeadTask.id)
                )
            ).all()
        )

    async def listing(self, which: TaskBucket, person: UUID | None = None) -> TaskList:
        """A seller's open tasks: overdue, today or upcoming, earliest first, and how many
        of each. Their own, and the ones they added on someone else's lead or on a lead with
        no owner yet (owner bugs 218-219, 15 Nov 2026: an owner who adds a task on a
        seller's lead looks for it on his own Home and Tasks, and it was only on the
        seller's); whose list a task is on stays the lead owner's."""
        who = person or self.desk.viewer.person_id
        if who != self.desk.viewer.person_id and not self.desk.viewer.can_manage:
            raise DeskError(403, "Only owners and admins see someone else's tasks.")
        # Listed and counted only while its lead is on the viewer's desk, or it has no lead
        # (a task of your own): a task a seller added on a lead since given to another
        # seller leaves their list and its counts (Codex's review on release PR 621,
        # 15 Nov 2026); owners and admins see every lead.
        shown = or_(
            LeadTask.lead_id.is_(None),
            LeadTask.lead_id.in_(select(Lead.id).where(self.desk._visible())),
        )
        mine = and_(
            LeadTask.tenant_id == self.tenant_id,
            or_(LeadTask.owner_person_id == who, LeadTask.created_by_person_id == who),
            LeadTask.status == OPEN,
            LeadTask.kind.not_in(CALLING_KINDS),
            shown,
        )
        late = self.now - scheduler.OVERDUE_FROM
        today_end = datetime.combine(
            self.now.astimezone(IST).date() + timedelta(days=1), time.min, tzinfo=IST
        )
        windows = {
            "overdue": LeadTask.starts_at <= late,
            "today": and_(LeadTask.starts_at > late, LeadTask.starts_at < today_end),
            "upcoming": LeadTask.starts_at >= today_end,
        }
        counts = {
            name: int(await self.db.scalar(select(func.count()).where(mine, rule)) or 0)
            for name, rule in windows.items()
        }
        rows = (
            await self.db.execute(
                select(LeadTask, Lead.name)
                .outerjoin(
                    Lead, and_(Lead.id == LeadTask.lead_id, Lead.tenant_id == LeadTask.tenant_id)
                )
                .where(mine, windows[which])
                .order_by(LeadTask.starts_at, LeadTask.id)
                .limit(LIST_LIMIT)
            )
        ).all()
        return TaskList(
            tasks=await views(
                self.db, (task for task, _ in rows), None, self.now, {t.id: n for t, n in rows}
            ),
            counts=counts,
        )

    # ----- writing ------------------------------------------------------------------

    def _event(
        self,
        lead: Lead,
        task: LeadTask,
        action: Action,
        command_id: UUID | None,
        client_at: datetime | None,
        *,
        actor: UUID | None | Literal["viewer"] = "viewer",
        **extra: Any,
    ) -> None:
        self.desk._event(
            lead,
            "task",
            {
                "v": 1,
                "action": action,
                "task_id": str(task.id),
                "kind": task.kind,
                "title": task.title,
                "due_at": task.starts_at.isoformat(),
                "status": task.status,
                "source": task.source,
                "client_at": client_at.isoformat() if client_at else None,
                **extra,
            },
            actor=self.desk.viewer.person_id if actor == "viewer" else actor,
            command_id=command_id,
        )

    def _may_write(self, lead: Lead) -> None:
        if not self.desk.works(lead):
            raise DeskError(403, "Only the lead's owner or a manager can change its tasks.")

    def _may_write_own(self, task: LeadTask) -> None:
        viewer = self.desk.viewer
        if not (viewer.can_manage or task.owner_person_id == viewer.person_id):
            raise DeskError(403, "Only the task's owner or a manager can change it.")

    def _when(self, moment: datetime) -> datetime:
        if not self.now - EARLIEST <= moment <= self.now + LATEST:
            raise DeskError(422, "Pick a time in the next year.")
        return moment

    async def project(self, lead: Lead, closed: _Closed | None = None) -> None:
        """The lead's next call is its earliest open call-back. A WhatsApp, an email, a file
        or a meeting is the Tasks list's work and leaves the lead's place in To Call and
        Follow-ups alone (phone QA, 3 Nov 2026: a WhatsApp task due in an hour put an
        Interested lead back in To Call over its call tomorrow, counted in both). When the
        last open call-back closes, a next action that was its due is cleared; so is one an
        older task of another kind set (its due and its title); one set the old way is left
        alone."""
        first = await self.db.scalar(
            select(LeadTask)
            .where(
                LeadTask.tenant_id == self.tenant_id,
                LeadTask.lead_id == lead.id,
                LeadTask.status == OPEN,
                LeadTask.kind.in_(CALLING_KINDS),
            )
            .order_by(LeadTask.starts_at, LeadTask.id)
            .limit(1)
        )
        if first is not None:
            lead.next_action_at = first.starts_at
            lead.next_action_note = first.title[:500]
        elif (
            closed is not None
            and lead.next_action_at == closed.due
            and (closed.kind in CALLING_KINDS or lead.next_action_note == closed.title[:500])
        ):
            lead.next_action_at = None
            lead.next_action_note = None
        lead.updated_at = self.now

    async def create(
        self,
        lead_id: UUID | None,
        command: TaskCommand,
        *,
        by_app: Mapping[str, Any] | None = None,
        marks: Mapping[str, Any] | None = None,
        by_system: bool = False,
        owner: UUID | None = None,
    ) -> TaskView:
        """A task on a lead, or of your own with no lead (``lead_id`` None); ``owner`` is
        the seller a manager gives a task on no lead to.

        ``marks``: more words for its history line (where it came from). ``by_system``:
        Sales XRay made it by itself (a call's commitment nobody answered in time): nobody
        is named as its maker."""
        same = await self.db.scalar(
            select(LeadTask).where(
                LeadTask.tenant_id == self.tenant_id, LeadTask.command_id == command.command_id
            )
        )
        if same is not None:
            if same.lead_id != lead_id:
                raise DeskError(409, "That request was already used for another lead.")
            if lead_id is None:
                await self._task(same.id)
                return (await views(self.db, [same], None, self.now))[0]
            lead = await self.desk._lead(lead_id)
            return (await views(self.db, [same], lead.name, self.now))[0]
        if lead_id is None:
            return await self._create_own(command, owner)
        lead = await self.desk._lead(lead_id, lock=True)
        self._may_write(lead)
        # Two phones in the same moment: the second one waited for the lead.
        twin = await self.db.scalar(
            select(LeadTask).where(
                LeadTask.tenant_id == self.tenant_id,
                LeadTask.lead_id == lead.id,
                LeadTask.command_id == command.command_id,
            )
        )
        if twin is not None:
            return (await views(self.db, [twin], lead.name, self.now))[0]
        if command.kind not in TASK_KINDS:
            raise DeskError(422, "Pick what kind of task this is.")
        starts_at = self._when(command.starts_at)
        if command.ends_at is not None and command.ends_at <= starts_at:
            raise DeskError(422, "End the meeting after it starts.")
        task = LeadTask(
            id=uuid4(),
            tenant_id=self.tenant_id,
            lead_id=lead.id,
            owner_person_id=lead.owner_person_id,
            created_by_person_id=None if by_system else self.desk.viewer.person_id,
            command_id=command.command_id,
            revision=1,
            kind=command.kind,
            title=(command.title or title_for(command.kind, lead.name))[:200],
            note=command.note,
            starts_at=starts_at,
            ends_at=command.ends_at,
            location=command.location,
            status=OPEN,
            original_due_at=starts_at,
            snoozes=0,
            rollovers=0,
            source=command.source,
            source_event_id=command.source_event_id,
            remind_before_minutes=command.remind_before_minutes,
            client_at=command.client_at,
            created_at=self.now,
            updated_at=self.now,
        )
        self.db.add(task)
        # by_app: the AI app or API key that sent it, and its change (ai-writes.md).
        self._event(
            lead,
            task,
            "created",
            command.command_id,
            command.client_at,
            actor=None if by_system else "viewer",
            **({"by_app": dict(by_app)} if by_app else {}),
            **dict(marks or {}),
        )
        await self.db.flush()
        await self.project(lead)
        await self.db.flush()
        return (await views(self.db, [task], lead.name, self.now))[0]

    async def _create_own(self, command: TaskCommand, owner: UUID | None = None) -> TaskView:
        """A task of your own (migration 0147): you own it, it is on your list and it
        reminds you; no lead, so no lead history and no next action. A manager may give one
        to a seller: it is the seller's, and says who gave it."""
        me = self.desk.viewer.person_id
        whose = owner or me
        if whose != me:
            if not self.desk.viewer.can_manage:
                raise DeskError(403, "Only owners and managers give a teammate a task.")
            await self.desk._require_seller(whose)
        if command.kind not in TASK_KINDS:
            raise DeskError(422, "Pick what kind of task this is.")
        starts_at = self._when(command.starts_at)
        if command.ends_at is not None and command.ends_at <= starts_at:
            raise DeskError(422, "End the meeting after it starts.")
        task = LeadTask(
            id=uuid4(),
            tenant_id=self.tenant_id,
            lead_id=None,
            owner_person_id=whose,
            created_by_person_id=me,
            command_id=command.command_id,
            revision=1,
            kind=command.kind,
            title=((command.title or "").strip() or OWN_TITLES[command.kind])[:200],
            note=command.note,
            starts_at=starts_at,
            ends_at=command.ends_at,
            location=command.location,
            status=OPEN,
            original_due_at=starts_at,
            snoozes=0,
            rollovers=0,
            source=command.source,
            source_event_id=command.source_event_id,
            remind_before_minutes=command.remind_before_minutes,
            client_at=command.client_at,
            created_at=self.now,
            updated_at=self.now,
        )
        self.db.add(task)
        await self.db.flush()
        if whose != me:
            from ac_platform.lead_desk import task_given

            await task_given.tell(self.desk, task)
            await self.db.flush()
        return (await views(self.db, [task], None, self.now))[0]

    async def _changing(self, task_id: UUID, command: TaskAction, action: Action) -> _Change:
        """The task, locked, and its lead when the change goes ahead. A replayed command
        answers the task as it is; a change older than the last one is kept in the
        history as superseded. A task of your own keeps no history: a retried or older
        change (another revision) answers it as it is."""
        seen = await self.desk._command_seen(command.command_id)
        task = await self._task(task_id)
        if seen is None:
            if task.lead_id is not None:
                # The lead before its task, as where a promise and its task change together.
                await self.desk._lead(task.lead_id, lock=True)
            task = await self._task(task_id, lock=True)
        if task.lead_id is None:
            self._may_write_own(task)
            return _Change(task, None, command.expected_revision == task.revision)
        if seen is not None:
            if str(seen.data.get("task_id")) != str(task_id):
                raise DeskError(409, "That request was already used for another task.")
            return _Change(task, None, False)
        lead = await self.desk._lead(task.lead_id, lock=True)
        self._may_write(lead)
        stale = (
            command.expected_revision != task.revision
            and command.client_at is not None
            and task.client_at is not None
            and command.client_at < task.client_at
        )
        if stale:
            self._event(
                lead,
                task,
                "superseded",
                command.command_id,
                command.client_at,
                tried=action,
            )
            await self.db.flush()
            return _Change(task, None, False)
        return _Change(task, lead, True, await self._paying(task, lead))

    async def _paying(self, task: LeadTask, lead: Lead) -> bool:
        """Whether this is the task of a promise to pay that came with a merged lead, which
        keeps the promise itself: ticking it off makes an old customer no lead again, as for
        one of their own (``promise_task``)."""
        if lead.pipeline != HISTORY:
            return False
        named = select(Lead.id).where(
            Lead.tenant_id == self.tenant_id,
            Lead.merged_into_id.is_not(None),
            Lead.payload[("_money", "promise", "task")].as_string() == str(task.id),
        )
        return await self.db.scalar(named.limit(1)) is not None

    def _touch(self, task: LeadTask, client_at: datetime | None) -> None:
        task.revision += 1
        task.updated_at = self.now
        task.client_at = min(client_at, self.now) if client_at else self.now

    async def _answer(self, change: _Change) -> TaskView:
        if change.task.lead_id is None:
            return (await views(self.db, [change.task], None, self.now))[0]
        lead = change.lead or await self.desk._lead(change.task.lead_id)
        return (await views(self.db, [change.task], lead.name, self.now))[0]

    def _log(self, change: _Change, action: Action, command: TaskAction, **extra: Any) -> None:
        """The change's line in its lead's history; a task of your own keeps none."""
        if change.lead is not None:
            revives = self.desk.revives
            self.desk.revives = revives and not change.paying
            self._event(
                change.lead, change.task, action, command.command_id, command.client_at, **extra
            )
            self.desk.revives = revives

    async def _settled(self, change: _Change, closed: _Closed | None = None) -> None:
        """Written; the lead's next call follows its call-backs (a task of your own has
        none). ``closed``: the task just done or cancelled."""
        await self.db.flush()
        if change.lead is not None:
            await self.project(change.lead, closed=closed)
            await self.db.flush()
        elif change.task.status != OPEN:
            from ac_platform.lead_desk import task_given

            await task_given.settled(self.db, change.task, self.now)

    async def done(self, task_id: UUID, command: TaskAction) -> TaskView:
        change = await self._changing(task_id, command, "done")
        task = change.task
        if change.go and task.status != "done":
            task.status = "done"
            task.done_at = self.now
            task.done_by_person_id = self.desk.viewer.person_id
            self._touch(task, command.client_at)
            self._log(change, "done", command)
            await self._settled(change, closed=_Closed.of(task))
        return await self._answer(change)

    async def undo(self, task_id: UUID, command: TaskAction) -> TaskView:
        change = await self._changing(task_id, command, "undone")
        task = change.task
        if change.go and task.status != OPEN:
            task.status = OPEN
            task.done_at = None
            task.done_by_person_id = None
            self._touch(task, command.client_at)
            self._log(change, "undone", command)
            await self._settled(change)
        return await self._answer(change)

    async def cancel(self, task_id: UUID, command: TaskAction) -> TaskView:
        change = await self._changing(task_id, command, "cancelled")
        task = change.task
        if change.go and task.status == OPEN:
            task.status = "cancelled"
            self._touch(task, command.client_at)
            self._log(change, "cancelled", command)
            await self._settled(change, closed=_Closed.of(task))
        return await self._answer(change)

    async def snooze(self, task_id: UUID, command: TaskSnooze) -> TaskView:
        change = await self._changing(task_id, command, "snoozed")
        task = change.task
        if change.go and task.status == OPEN:
            before = task.starts_at
            facts = scheduler.TaskFacts(str(task.id), task.kind, task.starts_at)  # type: ignore[arg-type]
            task.starts_at = scheduler.snoozed(facts, command.choice, self.now, await self._hours())
            if task.ends_at is not None:
                task.ends_at = task.starts_at + (task.ends_at - before)
            task.snoozes += 1
            self._touch(task, command.client_at)
            self._log(
                change,
                "snoozed",
                command,
                from_due_at=before.isoformat(),
                choice=command.choice,
            )
            await self._settled(change)
        return await self._answer(change)

    async def change(self, task_id: UUID, command: TaskChange) -> TaskView:
        change = await self._changing(task_id, command, "changed")
        task = change.task
        if change.go and task.status == OPEN:
            before = task.starts_at
            was = _Closed.of(task)
            if command.starts_at is not None:
                task.starts_at = self._when(command.starts_at)
            if command.ends_at is not None:
                task.ends_at = command.ends_at
            elif task.ends_at is not None:
                # The end goes with the start, as in snooze: a meeting keeps its length.
                task.ends_at = task.starts_at + (task.ends_at - before)
            if task.ends_at is not None and task.ends_at <= task.starts_at:
                raise DeskError(422, "End the meeting after it starts.")
            for name in ("kind", "location", "note", "title"):
                value = getattr(command, name)
                if value is not None:
                    setattr(task, name, value)
            self._touch(task, command.client_at)
            self._log(
                change,
                "changed",
                command,
                from_due_at=before.isoformat() if before != task.starts_at else None,
            )
            # A call-back made into another kind no longer holds the lead's next call.
            left = was.kind in CALLING_KINDS and task.kind not in CALLING_KINDS
            await self._settled(change, closed=was if left else None)
        return await self._answer(change)


async def follow_owner(desk: LeadDesk, lead: Lead, person_id: UUID | None) -> int:
    """A reassigned lead's open tasks go with it to its new owner, with one history line
    each. How many moved."""
    moved = (
        await desk.db.scalars(
            update(LeadTask)
            .where(
                LeadTask.tenant_id == desk.tenant_id,
                LeadTask.lead_id == lead.id,
                LeadTask.status == OPEN,
                LeadTask.owner_person_id.is_distinct_from(person_id),
            )
            .values(
                owner_person_id=person_id,
                revision=LeadTask.revision + 1,
                updated_at=desk.now,
            )
            .returning(LeadTask)
            .execution_options(synchronize_session=False)
        )
    ).all()
    for task in moved:
        desk._event(
            lead,
            "task",
            {
                "v": 1,
                "action": "reassigned",
                "task_id": str(task.id),
                "kind": task.kind,
                "title": task.title,
                "due_at": task.starts_at.isoformat(),
                "status": task.status,
                "source": task.source,
                "to": str(person_id) if person_id else None,
            },
            actor=desk.viewer.person_id,
        )
    return len(moved)


def day_of(moment: datetime) -> date:
    return moment.astimezone(IST).date()
