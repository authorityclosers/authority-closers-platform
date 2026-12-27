"""Who practises what, who needs help, and one lesson given to one person with a day.

A given lesson is a task on no lead (lead_desk/tasks.py): it is on the seller's own list, says
who gave it, rings the bell and, in work hours, the phone, and is done, moved or taken back as
any task is. Its note names the lesson; nothing new is stored.

A team reader (``team.view``) sees results: the weekly test, how often somebody practised, the
lessons given. Never a role play's words, and never an answer to a single question by name.
"""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Mapping, Sequence
from datetime import date, datetime, time, timedelta
from typing import TYPE_CHECKING, Any, Final
from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.ask_dipak import (
    catalogue,
    coaching,
    practice_store,
    store,
    team,
    weekly_test,
)
from ac_platform.ask_dipak.practice_store import IST, ROLE_PLAY, WEEKLY_TEST, week_of
from ac_platform.identity import person_photos
from ac_platform.identity.models import Person
from ac_platform.lead_desk.models import LeadTask
from ac_platform.practice.models import PracticeAttempt, PracticeResponse
from ac_platform.tenancy.models import Membership
from ac_platform.tenancy.roles import can

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

#: Lessons waiting for one person at a time: more is a pile, not training.
MOST_GIVEN: Final = 3
#: The hour a given lesson is due on its day.
DUE: Final = time(18, 0)
AHEAD: Final = timedelta(days=60)
RECENT: Final = timedelta(days=28)
QUIET: Final = timedelta(days=14)
#: Who practises: everybody who sells, and a person in a workspace of their own.
PRACTISES: Final = frozenset({"learner", *team.SELLING_ROLES})
#: Two or fewer of five: this week's test says the lesson has not landed yet.
LOW: Final = 2
_NOTE: Final = re.compile(r"^Dipak's lesson ([A-Z]{2}[0-9]{2}|NEW-[0-9]{3})$")


class CannotGive(ValueError):
    def __init__(self, status: int, words: str) -> None:
        super().__init__(words)
        self.status = status


def note_for(code: str) -> str:
    return f"Dipak's lesson {code}"


def lesson_of(note: str | None) -> str | None:
    """The lesson a task gives, or None for any other task."""
    match = _NOTE.match((note or "").strip())
    code = match.group(1) if match else None
    return code if code in catalogue.LESSON_IDS else None


def lesson_url(note: str | None) -> str | None:
    """Where a given lesson opens, for its bell line."""
    code = lesson_of(note)
    return None if code is None else f"/ask-dipak?lesson={code}"


def _given(task: LeadTask, code: str, now: datetime, by: str) -> dict[str, Any]:
    found = catalogue.question(code)
    return {
        "task_id": str(task.id),
        "lesson_id": code,
        "title": found.label if found else code,
        "by": by,
        "day": task.starts_at.astimezone(IST).date().isoformat(),
        "state": "done" if task.status == "done" else "open",
        "late": task.status == "open"
        and task.starts_at.astimezone(IST).date() < now.astimezone(IST).date(),
        "done_at": task.done_at.isoformat() if task.done_at else None,
    }


async def given(
    db: AsyncSession, *, tenant_id: UUID, people: Sequence[UUID], now: datetime
) -> dict[UUID, list[dict[str, Any]]]:
    """Each person's given lessons: every open one, and those done in the last four weeks."""
    out: dict[UUID, list[dict[str, Any]]] = {person: [] for person in people}
    if not people:
        return out
    from ac_platform.lead_desk.store import person_name

    rows = await db.execute(
        select(LeadTask, Person)
        .outerjoin(Person, Person.id == LeadTask.created_by_person_id)
        .where(
            LeadTask.tenant_id == tenant_id,
            LeadTask.owner_person_id.in_(people),
            LeadTask.lead_id.is_(None),
            LeadTask.note.like("Dipak's lesson %"),
            or_(
                LeadTask.status == "open",
                (LeadTask.status == "done") & (LeadTask.done_at >= now - RECENT),
            ),
        )
        .order_by(LeadTask.status.desc(), LeadTask.starts_at, LeadTask.id)
    )
    for task, giver in rows.tuples():
        code = lesson_of(task.note)
        if code is not None and task.owner_person_id is not None:
            out[task.owner_person_id].append(_given(task, code, now, person_name(giver)))
    return out


async def give(
    desk: LeadDesk, *, person_id: UUID, lesson_id: str, day: date, command_id: UUID
) -> dict[str, Any]:
    """Give one lesson to one person for a day. The same request twice gives it once."""
    from ac_platform.lead_desk.contracts import TaskCommand
    from ac_platform.lead_desk.tasks import TaskBook

    if not desk.viewer.can_manage:
        raise CannotGive(403, "Only owners, admins and managers give a lesson.")
    found = catalogue.question(lesson_id)
    if found is None or lesson_id not in catalogue.LESSON_IDS:
        raise CannotGive(404, "No such lesson.")
    now = desk.now
    today = now.astimezone(IST).date()
    due = datetime.combine(day, DUE, tzinfo=IST)
    if day < today or day > today + AHEAD:
        raise CannotGive(422, "Pick a day in the next two months.")
    if due <= now:
        # Given late today: it is still today's lesson, due before the day ends.
        due = min(now + timedelta(hours=1), datetime.combine(day, time(23, 59), tzinfo=IST))
    await practice_store.hold(desk.db, person_id)
    known = await desk.db.scalar(
        select(LeadTask.id).where(
            LeadTask.tenant_id == desk.tenant_id, LeadTask.command_id == command_id
        )
    )
    if known is None:
        waiting = [
            row
            for row in (
                await given(desk.db, tenant_id=desk.tenant_id, people=[person_id], now=now)
            )[person_id]
            if row["state"] == "open"
        ]
        if any(row["lesson_id"] == lesson_id for row in waiting):
            raise CannotGive(409, "This lesson is already waiting for them.")
        if len(waiting) >= MOST_GIVEN:
            raise CannotGive(
                409, f"{MOST_GIVEN} lessons are already waiting for them. Let them finish one."
            )
    view = await TaskBook(desk).create(
        None,
        TaskCommand(
            command_id=command_id,
            kind="other",
            starts_at=due,
            title=f"Lesson: {found.label}"[:200],
            note=note_for(lesson_id),
        ),
        owner=person_id,
    )
    task = await desk.db.get(LeadTask, view.task_id)
    if task is None or lesson_of(task.note) != lesson_id or task.owner_person_id != person_id:
        raise CannotGive(409, "That request was already used for something else.")
    return _given(task, lesson_id, now, desk.viewer.name)


async def close(desk: LeadDesk, *, task_id: UUID, command_id: UUID, take_back: bool) -> None:
    """The seller finished a given lesson, or a manager takes it back."""
    from ac_platform.lead_desk.contracts import TaskAction
    from ac_platform.lead_desk.tasks import TaskBook

    task = await desk.db.scalar(
        select(LeadTask).where(LeadTask.tenant_id == desk.tenant_id, LeadTask.id == task_id)
    )
    mine = task is not None and task.owner_person_id == desk.viewer.person_id
    if (
        task is None
        or lesson_of(task.note) is None
        or not (desk.viewer.can_manage if take_back else mine)
    ):
        raise CannotGive(404, "No such lesson here.")
    book = TaskBook(desk)
    command = TaskAction(command_id=command_id, expected_revision=task.revision)
    await (book.cancel if take_back else book.done)(task_id, command)


# ---------- What a person did ----------


def _test(
    attempt: PracticeAttempt, snapshot: Mapping[str, Any], rows: Sequence[PracticeResponse]
) -> dict[str, Any]:
    return {
        "week": snapshot.get("week"),
        "done": attempt.state == "completed",
        "right": weekly_test.right_count(rows),
        "answered": len(rows),
        "total": len(snapshot.get("lessons") or []),
    }


async def _done(
    db: AsyncSession, *, tenant_id: UUID, people: Sequence[UUID], now: datetime
) -> dict[UUID, dict[str, Any]]:
    """Tests and role plays of the last four weeks, per person, newest first."""
    out: dict[UUID, dict[str, Any]] = {
        person: {"tests": [], "role_plays": [], "missed": [], "last": None} for person in people
    }
    since = now - RECENT
    tests = await practice_store.results(
        db, tenant_id=tenant_id, people=people, family=WEEKLY_TEST, since=since
    )
    plays = await practice_store.results(
        db, tenant_id=tenant_id, people=people, family=ROLE_PLAY, since=since
    )
    rows = await practice_store.answers(db, [attempt.id for attempt, _ in [*tests, *plays]])
    for attempt, snapshot in tests:
        mine, answered = out[attempt.person_id], rows.get(attempt.id, [])
        mine["tests"].append(_test(attempt, snapshot, answered))
        if snapshot.get("week") == week_of(now).isoformat():
            mine["missed"] = [
                row.item_id
                for row in answered
                if int(row.selections[0]) != int(row.feedback["right"])
            ]
        mine["last"] = max(filter(None, (mine["last"], attempt.updated_at)))
    for attempt, snapshot in plays:
        mine, marks = out[attempt.person_id], rows.get(attempt.id, [])
        mine["role_plays"].append(
            {
                "at": attempt.issued_at.isoformat(),
                "buyer": snapshot.get("buyer"),
                "right": sum(int(row.selections[0]) for row in marks),
                "total": 2 * len(marks),
            }
        )
        mine["last"] = max(filter(None, (mine["last"], attempt.updated_at)))
    return out


def why_help(
    *,
    test: Mapping[str, Any] | None,
    late: int,
    last: datetime | None,
    joined: datetime | None,
    now: datetime,
) -> str | None:
    """One reason to help somebody first, or None. It is about the training, never the person."""
    if late:
        return "A given lesson is late" if late == 1 else f"{late} given lessons are late"
    if test is not None and test["done"] and test["right"] <= LOW:
        return f"{test['right']} of {test['total']} in this week’s test"
    if last is None or last < now - QUIET:
        # Somebody new gets their first two weeks before this is said.
        if joined is not None and joined > now - QUIET:
            return None
        return "No practice for two weeks" if last else "No practice yet"
    return None


async def team_training(
    db: AsyncSession, *, tenant_id: UUID, viewer_id: UUID, now: datetime
) -> dict[str, Any]:
    """Everybody who sells here: who needs help first, then the rest by name. A manager who
    sells too has their own page (``mine``) and is not on this one."""
    role = await team.role_in(db, tenant_id=tenant_id, person_id=viewer_id)
    if not can(role, "team.view"):
        raise team.NotTeamViewer(str(viewer_id))
    counted = await team.workspace_counts(db, tenant_id=tenant_id)
    people = [
        row
        for row in counted["people"]
        if row["role"] in ("manager", "member") and row["person_id"] != str(viewer_id)
    ]
    ids = [UUID(row["person_id"]) for row in people]
    done = await _done(db, tenant_id=tenant_id, people=ids, now=now)
    lessons = await given(db, tenant_id=tenant_id, people=ids, now=now)
    joined = await _joined(db, tenant_id=tenant_id, people=ids)
    photos = await person_photos.photo_urls(db, ids)
    week = week_of(now).isoformat()
    missed: Counter[str] = Counter()
    out = []
    for row, person in zip(people, ids, strict=True):
        mine = done[person]
        test = next((item for item in mine["tests"] if item["week"] == week), None)
        if test is not None and test["done"]:
            missed.update(mine["missed"])
        late = sum(item["late"] for item in lessons[person])
        out.append(
            {
                "person_id": row["person_id"],
                "name": row["name"],
                "photo_url": photos.get(person),
                "role": row["role"],
                "pinned": [coaching.mission_public(code)["title"] for code in row["active"]],
                "test": test,
                "role_plays": len(mine["role_plays"]),
                "given_open": sum(item["state"] == "open" for item in lessons[person]),
                "given_late": late,
                "help": why_help(
                    test=test,
                    late=late,
                    last=mine["last"],
                    joined=joined.get(person),
                    now=now,
                ),
            }
        )
    out.sort(key=lambda item: (item["help"] is None, str(item["name"] or "").casefold()))
    top = missed.most_common(1)
    return {
        "week": week,
        "can_give": can(role, "leads.manage"),
        "people": out,
        # One lesson, only where two or more people missed it: one person is not a pattern.
        "missed_most": (
            {
                "lesson_id": top[0][0],
                "title": coaching.mission_public(top[0][0])["title"],
                "people": top[0][1],
            }
            if top and top[0][1] >= 2
            else None
        ),
    }


async def _joined(
    db: AsyncSession, *, tenant_id: UUID, people: Sequence[UUID]
) -> dict[UUID, datetime]:
    rows = await db.execute(
        select(Membership.person_id, Membership.created_at).where(
            Membership.tenant_id == tenant_id, Membership.person_id.in_(people)
        )
    )
    return {person: at for person, at in rows.tuples()}


async def person_training(
    db: AsyncSession, *, tenant_id: UUID, viewer_id: UUID, person_id: UUID, now: datetime
) -> dict[str, Any] | None:
    """One person's page for a team reader; None for nobody here by that ID."""
    role = await team.role_in(db, tenant_id=tenant_id, person_id=viewer_id)
    if not can(role, "team.view"):
        raise team.NotTeamViewer(str(viewer_id))
    whole = await team_training(db, tenant_id=tenant_id, viewer_id=viewer_id, now=now)
    row = next((item for item in whole["people"] if item["person_id"] == str(person_id)), None)
    if row is None:
        return None
    done = (await _done(db, tenant_id=tenant_id, people=[person_id], now=now))[person_id]
    return {
        **row,
        "can_give": whole["can_give"],
        # Owners and admins open a teammate's calls; a manager sees the practice only.
        "can_hear": role in ("owner", "admin"),
        "tests": done["tests"][:4],
        "role_play_marks": done["role_plays"][:4],
        "given": (await given(db, tenant_id=tenant_id, people=[person_id], now=now))[person_id],
    }


async def practises(db: AsyncSession, *, tenant_id: UUID, person_id: UUID) -> bool:
    return await team.role_in(db, tenant_id=tenant_id, person_id=person_id) in PRACTISES


async def test_sources(
    db: AsyncSession, *, tenant_id: UUID, person_id: UUID, now: datetime
) -> list[list[str]]:
    """The seller's own lessons for the weekly test: pinned, given, practised, then saved."""
    progress = await store.progress_for(db, person_id)
    lessons = (await given(db, tenant_id=tenant_id, people=[person_id], now=now))[person_id]
    return [
        list(await coaching.active_missions(db, person_id)),
        [item["lesson_id"] for item in lessons],
        list(progress.missions),
        list(progress.saved),
    ]


async def mine(
    db: AsyncSession, *, tenant_id: UUID, person_id: UUID, now: datetime
) -> dict[str, Any]:
    """My own practice: what waits, this week's test, my last role play."""
    done = (await _done(db, tenant_id=tenant_id, people=[person_id], now=now))[person_id]
    pinned = await coaching.active_missions(db, person_id)
    week = week_of(now).isoformat()
    return {
        "week": week,
        "pinned": [
            {"lesson_id": code, "title": coaching.mission_public(code)["title"]} for code in pinned
        ],
        "test": next((item for item in done["tests"] if item["week"] == week), None),
        "last_test": next((item for item in done["tests"] if item["week"] != week), None),
        "role_play": done["role_plays"][0] if done["role_plays"] else None,
        "role_plays": len(done["role_plays"]),
        "given": (await given(db, tenant_id=tenant_id, people=[person_id], now=now))[person_id],
    }
