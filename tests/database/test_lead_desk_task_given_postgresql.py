"""A task a manager gives a seller reaches them at once (task_given): a bell line in their own
workspace, and one phone alert inside working hours, in words that say who gave it; none when
the line was read, the task is done or it is due at once; its own reminder still goes."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, func, select, update

from ac_platform.lead_desk import task_given, task_push
from ac_platform.lead_desk.models import LeadTask, LeadTaskReminder
from ac_platform.product_updates.models import Notification
from ac_platform.product_updates.reading import listed
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, World, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


# Noon and 11 at night in India, on a day to come.
NOON = datetime(2031, 3, 5, 6, 30, tzinfo=UTC)
NIGHT = datetime(2031, 3, 4, 17, 30, tzinfo=UTC)


async def phone(here: World) -> None:
    here.as_seller()
    saved = await here.client.post(
        f"{BASE}/devices",
        json={"token": "fcm-token-" + "g" * 40, "app_version": "1.0.24"},
        headers=WRITE,
    )
    assert saved.status_code == 200, saved.text


async def give(here: World, title: str, at: datetime, due: datetime) -> str:
    """A task the manager gives the seller, as if given at ``at``."""
    here.as_admin()
    body = {
        "command_id": str(uuid4()),
        "kind": "other",
        "title": title,
        "starts_at": (datetime.now(UTC) + timedelta(hours=3)).isoformat(),
        "owner_person_id": str(here.seller.person_id),
    }
    made = await here.client.post(f"{BASE}/tasks", json=body, headers=WRITE)
    assert made.status_code == 200, made.text
    # The same request again gives nothing twice.
    assert (await here.client.post(f"{BASE}/tasks", json=body, headers=WRITE)).status_code == 200
    task = str(made.json()["task_id"])
    async with here.setup.sessions() as db, db.begin():
        await db.execute(
            update(LeadTask)
            .where(LeadTask.id == UUID(task))
            .values(created_at=at, updated_at=at, starts_at=due)
        )
    here.as_seller()
    return task


async def collect(here: World, at: datetime) -> list[task_push.PersonalTaskAlert]:
    async with here.setup.sessions() as db, db.begin():
        return await task_given.collect(db, at)


async def lines(here: World, tenant: UUID | None = None) -> list[Notification]:
    async with here.setup.sessions() as db:
        return [
            line
            for line in await listed(db, here.seller.person_id, tenant or here.tenant_id)
            if line.dedupe_key.startswith(task_given.DEDUPE)
        ]


def test_a_given_task_is_told_at_once_and_once(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await phone(here)
            due = NOON + timedelta(days=1)
            task = await give(here, "Practise the opening", NOON, due)
            (line,) = await lines(here)
            assert line.title.endswith(" gave you a task") and line.read_at is None
            assert line.body.startswith("Practise the opening\n")
            assert line.href == "/leads?tab=tasks" and line.urgent
            # Only in the workspace it was given in.
            assert await lines(here, uuid4()) == []

            (alert,) = await collect(here, NOON + timedelta(minutes=1))
            assert (alert.tenant_id, alert.person_id) == (here.tenant_id, here.seller.person_id)
            assert [str(one) for one in alert.task_ids] == [task]
            assert len(alert.tokens) == 1
            assert "Practise" not in str(alert.data())
            assert await collect(here, NOON + timedelta(minutes=2)) == []

            # Its own reminder still goes when it is due.
            async with here.setup.sessions() as db, db.begin():
                (reminder,) = await task_push.collect_personal(db, due)
            assert [str(one) for one in reminder.task_ids] == [task]

            # Done: the line is read.
            listed_tasks = (
                await here.client.get(f"{BASE}/tasks", params={"view": "upcoming"})
            ).json()["tasks"]
            row = next(item for item in listed_tasks if item["task_id"] == task)
            assert row["created_by_name"]
            done = await here.client.post(
                f"{BASE}/tasks/{task}/done",
                json={"command_id": str(uuid4()), "expected_revision": row["revision"]},
                headers=WRITE,
            )
            assert done.status_code == 200, done.text
            (line,) = await lines(here)
            assert line.read_at is not None

    run(exercise())


def test_the_alerts_words_say_who_gave_it(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await phone(here)
            now = datetime.now(UTC)
            task = await give(here, "Call the late ones first", now, now + timedelta(hours=30))
            async with here.setup.sessions() as db, db.begin():
                db.add(
                    LeadTaskReminder(
                        id=uuid4(),
                        tenant_id=here.tenant_id,
                        task_id=UUID(task),
                        kind=task_given.LEDGER,
                        for_due_at=now,
                        send_at=now,
                        deferred=False,
                        claimed_at=now,
                        sent_at=now,
                    )
                )
            words = (await here.client.get(f"{BASE}/alert")).json()
            assert words["title"].endswith(" gave you a task")
            assert words["body"].startswith("Call the late ones first · ")
            assert words["url"] == "/leads?tab=tasks"

    run(exercise())


def test_no_alert_at_night_or_for_what_was_seen(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await phone(here)
            waits = await give(here, "Waits for the day", NIGHT, NOON + timedelta(days=1))
            assert await collect(here, NIGHT + timedelta(minutes=1)) == []
            seen = await give(here, "Seen already", NIGHT, NOON + timedelta(days=1))
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Notification)
                    .where(Notification.dedupe_key == f"{task_given.DEDUPE}{seen}")
                    .values(read_at=NIGHT)
                )
            soon = await give(here, "Due at once", NOON, NOON + timedelta(minutes=5))
            (alert,) = await collect(here, NOON)
            assert [str(one) for one in alert.task_ids] == [waits]
            assert soon not in alert.data().values()

            # A task of one's own is no news to its owner.
            own = await here.client.post(
                f"{BASE}/tasks",
                json={
                    "command_id": str(uuid4()),
                    "kind": "other",
                    "title": "My own",
                    "starts_at": (datetime.now(UTC) + timedelta(hours=3)).isoformat(),
                },
                headers=WRITE,
            )
            assert own.status_code == 200, own.text
            assert len(await lines(here)) == 3
            async with here.setup.sessions() as db:
                sent = select(func.count()).where(LeadTaskReminder.tenant_id == here.tenant_id)
                assert await db.scalar(sent) == 1

    run(exercise())


def test_no_news_after_its_own_reminder(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await phone(here)
            # Given at night, due at half past nine: its early reminder goes at half past
            # eight, before the day in which news of it may ring.
            opens = NIGHT.replace(hour=3, minute=30) + timedelta(days=1)
            task = await give(here, "Meet the family", NIGHT, opens + timedelta(minutes=30))
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(LeadTask)
                    .where(LeadTask.id == UUID(task))
                    .values(kind="meeting", remind_before_minutes=60)
                )
            async with here.setup.sessions() as db, db.begin():
                (reminder,) = await task_push.collect_personal(db, opens - timedelta(minutes=30))
            assert [str(one) for one in reminder.task_ids] == [task]
            assert await collect(here, opens) == []

    run(exercise())
