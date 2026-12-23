"""A persisted, deduplicated in-app nudge without FCM or a new notification kind.

Since 31 Oct 2026 (orchestrator, persona QA reports): counted from Home's own calls, in the
bell only (never urgent, so never a pop-up), and named by its own day, older rows too.
"""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import Engine, select

from ac_platform.call_ai.missing_recordings import calls_today
from ac_platform.http.product_updates import install_product_updates_http
from ac_platform.lead_desk import capture_guard_nudges as nudges
from ac_platform.lead_desk.capture_guard_nudges import collect
from ac_platform.lead_desk.capture_reminder import BODY, calls_href, reminder_key, words
from ac_platform.lead_desk.models import LeadEvent
from ac_platform.product_updates.models import Notification
from ac_platform.tenancy.models import Tenant
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN
from tests.database.test_lead_os_acceptance_postgresql import ROOT, WRITE, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def test_daily_capture_nudge_persists_once_and_excludes_private_and_simulated(
    postgres_harness: Any,
    tmp_path: Path,
):
    async def exercise():
        async with world(postgres_harness, tmp_path) as here:
            lead = UUID(await here.add("Alex Example", "+12025550123"))
            due = datetime.now(UTC).replace(hour=13, minute=30, second=0, microsecond=0)
            private = uuid4()
            async with here.setup.sessions() as db, db.begin():
                for eid, kind, data in [
                    (uuid4(), "call", {"via": "phone", "duration_seconds": 40}),
                    (uuid4(), "call", {"via": "phone", "duration_seconds": 20}),
                    (private, "call", {"via": "phone"}),
                    (uuid4(), "edited", {"private_call": str(private), "private": True}),
                    (uuid4(), "call", {"simulated": True}),
                ]:
                    db.add(
                        LeadEvent(
                            id=eid,
                            tenant_id=here.tenant_id,
                            lead_id=lead,
                            kind=kind,
                            actor_person_id=here.seller.person_id,
                            command_id=uuid4(),
                            data=data,
                            created_at=due
                            - timedelta(hours=1)
                            + (timedelta(seconds=1) if kind == "edited" else timedelta(0)),
                        )
                    )
                await db.flush()
                assert await collect(db, due - timedelta(seconds=1)) == 0
                assert await collect(db, due) == 1
            # New transaction / another worker: the ledger still suppresses a duplicate.
            async with here.setup.sessions() as db, db.begin():
                assert await collect(db, due + timedelta(minutes=1)) == 0
                notes = list(
                    (
                        await db.scalars(
                            select(Notification).where(
                                Notification.person_id == here.seller.person_id,
                                Notification.dedupe_key.like("capture-missing:%"),
                            )
                        )
                    ).all()
                )
                assert len(notes) == 1
                day = due.astimezone(ZoneInfo("Asia/Kolkata")).date()
                assert notes[0].title == words(2, day)[0]
                assert notes[0].kind == "analysis_paused" and not notes[0].urgent
                # See why opens that day's calls without a recording (ph1-27).
                assert notes[0].href == calls_href(day)
                assert notes[0].read_at is None
                # Yesterday's reminder, written before the rule: urgent and "today".
                older_id = uuid4()
                older = Notification(
                    id=older_id,
                    person_id=here.seller.person_id,
                    tenant_id=here.tenant_id,
                    kind="analysis_paused",
                    dedupe_key=reminder_key(here.tenant_id, day - timedelta(days=1)),
                    title="5 calls today have no recording: fix",
                    body=notes[0].body,
                    href="/settings/privacy#calls-setup",
                    urgent=True,
                    created_at=due - timedelta(days=1),
                )
                db.add(older)
                # The same day's reminder from another workspace the seller is in: the bell
                # shows one card per day, this workspace's (ph1-27: 2 and 4 for 30 Oct).
                elsewhere = uuid4()
                db.add(Tenant(id=elsewhere, slug=f"other-{elsewhere.hex[:10]}", name="Other"))
                await db.flush()
                other_id = uuid4()
                db.add(
                    Notification(
                        id=other_id,
                        person_id=here.seller.person_id,
                        tenant_id=elsewhere,
                        kind="analysis_paused",
                        dedupe_key=reminder_key(elsewhere, day),
                        title=words(4, day)[0],
                        body=notes[0].body,
                        href=calls_href(day),
                        urgent=False,
                        created_at=due,
                    )
                )
            # Mount the real notification routes before this separate app starts.
            bell_app = FastAPI()
            install_product_updates_http(
                bell_app, settings=here.setup.settings, require_actor=here.setup.require_actor
            )
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=bell_app),
                base_url=ORIGIN,
                cookies={here.setup.settings.session_cookie_name: here.seller_token},
            ) as client:
                bell = await client.get("/v1/notifications")
                assert bell.status_code == 200, bell.text
                entry = next(
                    note for note in bell.json()["notifications"] if note["id"] == str(notes[0].id)
                )
                # The card says that day's count now, as the Calls line it opens counts it
                # (phone personas ph1-53: the card said 4, the calls it opened none).
                async with here.setup.sessions() as db:
                    line = {
                        when: (
                            await calls_today(
                                db,
                                tenant_id=here.tenant_id,
                                person_id=here.seller.person_id,
                                role="member",
                                now=datetime.now(UTC),
                                day=when,
                            )
                        ).missing.total
                        for when in (day, day - timedelta(days=1))
                    }
                assert entry["title"] == words(line[day], day)[0]
                # Honest about 7 pm (ph1-53: no card for today's calls).
                assert entry["body"] == BODY
                assert entry["href"] == calls_href(day)
                assert not entry["urgent"] and entry["read"] is False
                ids = [note["id"] for note in bell.json()["notifications"]]
                assert str(other_id) not in ids
                # The older row reads as not urgent, named by its day; nothing stored changes.
                before = next(
                    note for note in bell.json()["notifications"] if note["id"] == str(older_id)
                )
                yesterday = day - timedelta(days=1)
                assert before["title"] == words(line[yesterday], yesterday)[0]
                assert not before["urgent"]
                assert before["href"] == calls_href(yesterday)
                unread = bell.json()["unread_count"]
                acknowledged = await client.post(
                    "/v1/notifications/read", json={"ids": [entry["id"]]}, headers=WRITE
                )
                assert acknowledged.status_code == 200, acknowledged.text
                assert acknowledged.json()["unread_count"] == unread - 1
                refreshed = (await client.get("/v1/notifications")).json()
                assert next(
                    note for note in refreshed["notifications"] if note["id"] == entry["id"]
                )["read"]
            async with here.setup.sessions() as db, db.begin():
                assert await collect(db, due + timedelta(minutes=2)) == 0
                stored = await db.get(Notification, older_id)
                assert stored is not None and stored.urgent
                assert stored.title == "5 calls today have no recording: fix"
                assert stored.href == "/settings/privacy#calls-setup"

    run(exercise())


def test_no_reminder_when_every_call_has_its_recording(postgres_harness: Any, tmp_path: Path):
    """Nothing missing, nothing sent: the bell never says "0 calls"."""

    async def exercise():
        async with world(postgres_harness, tmp_path) as here:
            lead = UUID(await here.add("Alex Example", "+12025550123"))
            due = datetime.now(UTC).replace(hour=13, minute=30, second=0, microsecond=0)
            call = uuid4()
            async with here.setup.sessions() as db, db.begin():
                for eid, data in [
                    (call, {"via": "phone", "duration_seconds": 40}),
                    (uuid4(), {"for_call": str(call), "recording": True}),
                ]:
                    db.add(
                        LeadEvent(
                            id=eid,
                            tenant_id=here.tenant_id,
                            lead_id=lead,
                            kind="call",
                            actor_person_id=here.seller.person_id,
                            command_id=uuid4(),
                            data=data,
                            created_at=due - timedelta(hours=1),
                        )
                    )
                await db.flush()
                assert await collect(db, due) == 0
                assert not (
                    await db.scalars(
                        select(Notification).where(
                            Notification.person_id == here.seller.person_id,
                            Notification.dedupe_key.like("capture-missing:%"),
                        )
                    )
                ).all()

    run(exercise())


def test_one_process_does_the_evening_and_another_takes_over_when_it_stops(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """Each API process runs the loop; the reminders' work is done by one of them at a time."""
    passes: list[str] = []
    another = asyncio.Event()

    async def collected(*_: Any) -> int:
        task = asyncio.current_task()
        passes.append(task.get_name() if task else "")
        another.set()
        return 0

    monkeypatch.setattr(nudges, "collect", collected)
    # Always evening here, and ten minutes are a moment.
    monkeypatch.setattr(nudges, "slot", lambda now: now)
    monkeypatch.setattr(nudges, "pause", lambda _: 0.02)

    async def until(name: str, times: int) -> None:
        async with asyncio.timeout(20):
            while passes.count(name) < times:
                another.clear()
                await another.wait()

    async def exercise():
        async with world(postgres_harness, tmp_path) as here:
            first, second = asyncio.Event(), asyncio.Event()
            one = asyncio.create_task(nudges.run(here.setup.sessions, first), name="one")
            await until("one", 1)
            two = asyncio.create_task(nudges.run(here.setup.sessions, second), name="two")
            await until("one", 12)
            assert set(passes) == {"one"}
            first.set()
            await one
            await until("two", 2)
            second.set()
            await two

    run(exercise())
