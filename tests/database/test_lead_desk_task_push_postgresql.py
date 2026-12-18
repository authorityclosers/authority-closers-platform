"""Task reminders on the phone, on PostgreSQL (work-memory engine, acceptance 10 and 11;
docs/product/lead-desk/work-memory-engine.md): each due reminds once, a little before it
for a call back; the lead's own due alert does not push it again; a snooze reminds once
for its new due; a task done before its time never reminds; the alert names the task."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, func, select, update

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk import push, task_push
from ac_platform.lead_desk.models import Lead, LeadTaskReminder
from ac_platform.lead_desk.owner_alerts_http import install_owner_alerts_http
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_desk_tasks_postgresql import act, task
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, World, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def collect(here: World, at: datetime) -> list[push.Alert]:
    async with here.setup.sessions() as db, db.begin():
        return await push.collect(db, at)


async def ledger(here: World) -> int:
    async with here.setup.sessions() as db:
        return int(
            await db.scalar(
                select(func.count()).where(LeadTaskReminder.tenant_id == here.tenant_id)
            )
            or 0
        )


def test_at10_a_task_reminds_once_per_due_and_its_lead_does_not_push_it_again(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead_id = await here.add("Fictional Push One", "98760 61001")
            device = {"token": "fcm-token-" + "c" * 40, "app_version": "1.0.24"}
            saved = await here.client.post(f"{BASE}/devices", json=device, headers=WRITE)
            assert saved.status_code == 200, saved.text
            start = datetime.now(UTC)
            # The new lead's own alert goes first.
            await collect(here, start)

            # Two hours ahead: past the short-notice hour (v1.95 reminders), so the early
            # reminder stands.
            due = start + timedelta(hours=2)
            item = await task(here, lead_id, kind="call_back", starts_at=due.isoformat())
            assert await collect(here, due - timedelta(minutes=20)) == []
            # A call back reminds five minutes before: one alert for the lead.
            alerts = await collect(here, due - timedelta(minutes=5))
            assert [alert.leads for alert in alerts] == [[("due", UUID(lead_id))]]
            assert alerts[0].tokens == [device["token"]]
            assert await ledger(here) == 1
            # Not again: not a minute later, not at the due, not once it is overdue.
            for at in (due - timedelta(minutes=4), due, due + timedelta(minutes=2)):
                assert await collect(here, at) == [], at

            # The phone's words name the task.
            words = (await here.client.get(f"{BASE}/leads/{lead_id}/alert")).json()
            assert words["title"].startswith(f"{item['title']} at "), words

            # A snooze is a new due: it reminds once more, for that due only. An hour off
            # is the short-notice edge (v1.95 reminders): early or at the due, never both.
            moved = await act(here, item, "snooze", choice="1h")
            new_due = datetime.fromisoformat(moved["starts_at"])
            early = await collect(here, new_due - timedelta(minutes=5))
            at_due = await collect(here, new_due)
            assert len(early) + len(at_due) == 1, (early, at_due)
            assert await collect(here, new_due + timedelta(minutes=2)) == []
            assert await ledger(here) == 2

            # Done before its time: it never reminds.
            later_due = new_due + timedelta(hours=2)
            other = await task(here, lead_id, kind="whatsapp", starts_at=later_due.isoformat())
            await act(here, other, "done")
            await act(here, moved, "done")
            assert await collect(here, later_due) == []
            assert await ledger(here) == 2

    run(exercise())


def test_at11_a_seller_without_a_phone_gets_no_reminder_and_none_is_recorded(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead_id = await here.add("Fictional Push Two", "98760 61002")
            due = datetime.now(UTC) + timedelta(minutes=10)
            await task(here, lead_id, kind="email", starts_at=due.isoformat())
            assert await collect(here, due) == []
            # Recorded only when it goes: a phone added later still gets it.
            assert await ledger(here) == 0
            device = {"token": "fcm-token-" + "d" * 40, "app_version": "1.0.24"}
            saved = await here.client.post(f"{BASE}/devices", json=device, headers=WRITE)
            assert saved.status_code == 200, saved.text
            # One push for the lead: its new-lead alert and the task's go together.
            alerts = await collect(here, due + timedelta(minutes=1))
            assert [lead for alert in alerts for _, lead in alert.leads] == [UUID(lead_id)]
            assert await ledger(here) == 1

    run(exercise())


async def collect_personal(here: World, at: datetime) -> list[task_push.PersonalTaskAlert]:
    async with here.setup.sessions() as db, db.begin():
        return await task_push.collect_personal(db, at)


def test_a_task_of_your_own_reminds_once_with_no_lead_and_its_words_name_it(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """Dipak, 17 Dec 2026 (#12): a personal task never pushed (collect joined its lead)."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            # An owner (the test route is theirs, owner alerts) with a task of their own.
            settings = here.setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
            install_owner_alerts_http(
                here.setup.app,
                RouteContext(settings, here.setup.require_actor, here.setup.sessions),
            )
            here.as_admin()
            device = {"token": "fcm-token-" + "e" * 40, "app_version": "1.0.24"}
            saved = await here.client.post(f"{BASE}/devices", json=device, headers=WRITE)
            assert saved.status_code == 200, saved.text
            due = datetime.now(UTC) + timedelta(hours=2)
            made = await here.client.post(
                f"{BASE}/tasks",
                json={
                    "command_id": str(uuid4()),
                    "kind": "other",
                    "title": "Pay the office rent",
                    "starts_at": due.isoformat(),
                },
                headers=WRITE,
            )
            assert made.status_code == 200, made.text
            # Not before its time, and the lead pass never sees it.
            assert await collect_personal(here, due - timedelta(minutes=20)) == []
            alerts = await collect_personal(here, due)
            assert len(alerts) == 1 and alerts[0].tokens == [device["token"]]
            data = alerts[0].data()
            assert "lead" not in data and data["kind"] == "due" and data["reminder"] == "1"
            assert "rent" not in str(data).lower()
            assert await ledger(here) == 1
            # Once: not again at or after its due.
            for at in (due, due + timedelta(minutes=2)):
                assert await collect_personal(here, at) == [], at
                assert all(not alert.leads for alert in await collect(here, at))
            # The phone reads the words on the person's own session.
            words = (await here.client.get(f"{BASE}/alert")).json()
            assert words["title"].startswith("Pay the office rent at "), words
            assert words["url"] == "/leads?tab=tasks" and words["lead_id"] is None
            # A test sent after the reminder is the newer push: its words win. (The pass
            # above ran on a clock two hours ahead; the reminder went a minute ago here.)
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(LeadTaskReminder)
                    .where(LeadTaskReminder.tenant_id == here.tenant_id)
                    .values(sent_at=datetime.now(UTC) - timedelta(minutes=1))
                )
            words = (await here.client.get(f"{BASE}/alert")).json()
            assert words["title"].startswith("Pay the office rent at "), words
            # A seller's call that fell due went to the seller only: the owner's own task
            # keeps its words (Codex's review on release PR 848).
            here.as_seller()
            theirs = await here.add("Fictional Seller Due", "98760 61022")
            here.as_admin()
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(theirs))
                    .values(
                        alerted_assigned_at=None,
                        alerted_due_at=datetime.now(UTC) - timedelta(seconds=10),
                    )
                )
            words = (await here.client.get(f"{BASE}/alert")).json()
            assert words["title"].startswith("Pay the office rent at "), words
            # Reassigned after the reminder, not pushed again: its old marker is no newer
            # alert (Codex's review on release PR 848).
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(theirs))
                    .values(
                        alerted_due_at=None,
                        alerted_assigned_at=datetime.now(UTC) - timedelta(hours=2),
                        assigned_at=datetime.now(UTC) - timedelta(seconds=5),
                    )
                )
            words = (await here.client.get(f"{BASE}/alert")).json()
            assert words["title"].startswith("Pay the office rent at "), words
            # A new lead that arrives after the reminder is pushed by the lead pass: its
            # words are the newer ones (the grouped alert reads this same plain route).
            fresh = await here.add("Fictional After Reminder", "98760 61021")
            await collect(here, datetime.now(UTC))
            async with here.setup.sessions() as db:
                marked = await db.scalar(
                    select(Lead.alerted_assigned_at).where(Lead.id == UUID(fresh))
                )
            assert marked is not None
            words = (await here.client.get(f"{BASE}/alert")).json()
            assert not words["title"].startswith("Pay the office rent"), words
            tested = await here.client.post(f"{BASE}/notifications/test", headers=WRITE)
            assert tested.status_code == 200, tested.text
            words = (await here.client.get(f"{BASE}/alert")).json()
            assert words["title"] == "Test notification", words

    run(exercise())


async def own_task(here: World, title: str, due: datetime, **extra: Any) -> None:
    made = await here.client.post(
        f"{BASE}/tasks",
        json={
            "command_id": str(uuid4()),
            "kind": "other",
            "title": title,
            "starts_at": due.isoformat(),
            **extra,
        },
        headers=WRITE,
    )
    assert made.status_code == 200, made.text


def test_tasks_due_sooner_never_hold_back_a_reminder_due_now(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Codex's reviews on release PR 848: one batch in due order could be filled by tasks
    whose reminders are not ready (or already went), so a later task whose own lead time
    is up waited until its reminder was too old to send. The pass reads on, page by page."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            device = {"token": "fcm-token-" + "f" * 40, "app_version": "1.0.24"}
            saved = await here.client.post(f"{BASE}/devices", json=device, headers=WRITE)
            assert saved.status_code == 200, saved.text
            now = datetime.now(UTC)
            await own_task(here, "Renew the shop licence", now + timedelta(hours=3))
            await own_task(here, "Pay the electricity bill", now + timedelta(hours=3))
            # Due later, but reminds 200 minutes before: 40 minutes from now.
            await own_task(
                here,
                "Book the train to Pune",
                now + timedelta(hours=4),
                remind_before_minutes=200,
            )
            monkeypatch.setattr(task_push, "BATCH", 1)
            alerts = await collect_personal(here, now + timedelta(minutes=41))
            assert [len(alert.task_ids) for alert in alerts] == [1]
            assert await ledger(here) == 1
            # The two due sooner remind at their time, both in one pass.
            later = await collect_personal(here, now + timedelta(hours=3))
            assert [len(alert.task_ids) for alert in later] == [2]
            assert await ledger(here) == 3

    run(exercise())
