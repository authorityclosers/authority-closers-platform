"""The app's one light question a minute, GET /v1/lead-desk/pulse, on PostgreSQL (23 Dec 2026):
its mark stays while nothing on the person's leads changes and moves with each thing Leads
shows; a seller's stands for their own leads; what comes along is what the badge and the
due-soon addresses say. Made-up people only."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, update

from ac_platform.lead_desk import pulse
from ac_platform.lead_desk.models import Lead
from ac_platform.lead_desk.store import LeadDesk, Viewer
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, World, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def ask(here: World, mark: str | None = None) -> dict[str, Any]:
    answer = await here.client.get(f"{BASE}/pulse", params={"mark": mark} if mark else {})
    assert answer.status_code == 200, answer.text
    body: dict[str, Any] = answer.json()
    return body


async def set_lead(here: World, lead: str, **values: Any) -> None:
    async with here.setup.sessions() as db, db.begin():
        await db.execute(update(Lead).where(Lead.id == UUID(lead)).values(**values))


def test_the_mark_moves_with_what_the_seller_sees(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional First Enquiry", "98760 73001")
            first = await ask(here)
            badge = (await here.client.get(f"{BASE}/badge")).json()
            assert first["badge"]["to_call"] == badge["to_call"] == 1
            assert first["badge"]["overdue"] == badge["overdue"] == 0
            assert first["item"] is None

            # Nothing changed: the same mark, and no badge to read again.
            same = await ask(here, first["mark"])
            assert same["mark"] == first["mark"] and same["badge"] is None
            # Another device with an older mark gets the badge.
            assert (await ask(here, "older"))["badge"]["to_call"] == 1

            marks = [first["mark"]]

            async def moved(what: str) -> dict[str, Any]:
                now = await ask(here, marks[-1])
                assert now["mark"] not in marks, what
                assert now["badge"] is not None, what
                marks.append(now["mark"])
                assert (await ask(here, now["mark"]))["badge"] is None, what
                return now

            other = await here.add("Fictional Second Enquiry", "98760 73002")
            assert (await moved("a new lead"))["badge"]["to_call"] == 2

            stepped = await here.move(other, "not_connected", ncReason="busy")
            assert stepped.status_code == 200, stepped.text
            await moved("a stage move")

            due = datetime.now(UTC) + timedelta(minutes=40)
            task = await here.client.post(
                f"{BASE}/leads/{lead}/tasks",
                json={
                    "command_id": str(uuid4()),
                    "kind": "whatsapp",
                    "starts_at": due.isoformat(),
                    "title": "Send the fictional brochure",
                },
                headers=WRITE,
            )
            assert task.status_code == 200, task.text
            now = await moved("a task")
            soon = (await here.client.get(f"{BASE}/soon")).json()["item"]
            assert soon is not None and now["item"]["words"] == soon["words"]
            assert now["item"]["lead_id"] == lead
            # What is due within the hour comes with an unchanged mark too.
            assert (await ask(here, now["mark"]))["item"]["lead_id"] == lead

            # Yesterday's missed call, handed over by the phone only now.
            missed = await here.client.post(
                f"{BASE}/phone-log",
                json={
                    "device_id": str(uuid4()),
                    "calls": [
                        {
                            "log_id": "log-" + str(uuid4()),
                            "number": "9876073002",
                            "started_at": (datetime.now(UTC) - timedelta(days=1)).isoformat(),
                            "duration_seconds": 0,
                            "direction": "missed",
                        }
                    ],
                },
                headers=WRITE,
            )
            assert missed.status_code == 200, missed.text
            await moved("a missed call from yesterday")

            here.as_admin()
            steps = await here.client.put(
                f"{BASE}/response-ladder", json={"on": True}, headers=WRITE
            )
            assert steps.status_code == 200, steps.text
            here.as_seller()
            await moved("the rows' response clock switched on")

            await set_lead(here, other, owner_person_id=here.setup.state.person_id)
            now = await moved("a lead given away")
            badge = (await here.client.get(f"{BASE}/badge")).json()
            assert now["badge"]["to_call"] == badge["to_call"] == 1

    run(exercise())


def test_a_sellers_mark_stands_for_their_own_leads(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await here.add("Fictional Own Lead", "98760 73011")
            theirs = await here.add("Fictional Colleague Lead", "98760 73012")
            await set_lead(here, theirs, owner_person_id=here.setup.state.person_id)
            seller = (await ask(here))["mark"]
            here.as_admin()
            admin = (await ask(here))["mark"]
            assert admin != seller

            changed = await here.move(theirs, "not_connected", ncReason="busy")
            assert changed.status_code == 200, changed.text
            assert (await ask(here))["mark"] != admin
            here.as_seller()
            assert (await ask(here))["mark"] == seller

            # Someone in two workspaces, neither with a lead yet: a mark each.
            async with here.setup.sessions() as db:
                empty = [
                    await pulse.read_mark(
                        LeadDesk(
                            db,
                            Viewer(here.seller.person_id, uuid4(), "member", "Fictional Seller"),
                        )
                    )
                    for _ in range(2)
                ]
            assert empty[0] != empty[1]

            # Only its own word is asked with.
            strange = await here.client.get(f"{BASE}/pulse", params={"since": "x"})
            assert strange.status_code == 422, strange.text

    run(exercise())


def test_time_alone_moves_the_mark(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Follow Up", "98760 73021")
            # Noon in India, so no step below crosses midnight.
            noon = datetime.now(UTC).replace(hour=6, minute=30, second=0, microsecond=0)
            due = noon + timedelta(minutes=30)
            await set_lead(
                here,
                lead,
                stage="follow_up",
                next_action_at=due,
                created_at=noon - timedelta(days=1),
            )
            viewer = Viewer(here.seller.person_id, here.tenant_id, "member", "Fictional Seller")

            async def at(moment: datetime) -> str:
                async with here.setup.sessions() as db:
                    return await pulse.read_mark(LeadDesk(db, viewer, now=moment))

            before = await at(noon)
            assert before == await at(noon + timedelta(minutes=29))
            on_time = await at(due + timedelta(minutes=1))
            assert on_time != before
            assert on_time == await at(due + timedelta(minutes=30))
            late = await at(due + timedelta(minutes=61))
            assert late not in {before, on_time}
            assert await at(noon + timedelta(days=1)) not in {before, on_time, late}

    run(exercise())
