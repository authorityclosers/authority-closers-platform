"""Called by mistake, on PostgreSQL (owner and Dipak, 19 Dec 2026: a seller dialled a lead,
cut it at once to look at the lead first, and the after-call question had only wrong answers).
One tap: the call leaves the tries, counts and rates, the lead stays as it was, its line stays
on the history for everyone, and the Calls report counts it for its seller. Made-up people."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, select

from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.models import Lead
from ac_platform.lead_desk.reassign_guard import not_contacted
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_desk_honest_connected_postgresql import all_day
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def same_day(now: datetime) -> None:
    if (now - timedelta(minutes=5)).astimezone(IST).date() != now.astimezone(IST).date():
        pytest.skip("the call would be yesterday's, just after midnight")


async def mistakes(here: Any, now: datetime) -> tuple[int, int]:
    """The Calls report's calls and mistakes today, over every seller."""
    day = now.astimezone(IST).date().isoformat()
    here.as_admin()  # Only those who see the team read it.
    report = await here.client.get(f"{BASE}/reports/calls", params={"start": day, "end": day})
    here.as_seller()
    assert report.status_code == 200, report.text
    sellers = report.json()["sellers"]
    return sum(row["calls"] for row in sellers), sum(row["mistakes"] for row in sellers)


def test_a_call_made_by_mistake_counts_nowhere(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            now = datetime.now(UTC)
            same_day(now)
            await all_day(here)
            lead = await here.add("Fictional Cut At Once", "98760 69301")
            before = (await here.client.get(f"{BASE}/leads/{lead}")).json()["lead"]

            # The phone app placed and timed it: cut after a second, nobody reached.
            call, began = str(uuid4()), now - timedelta(minutes=1)
            log = {
                "device_id": str(uuid4()),
                "calls": [
                    {
                        "log_id": "901",
                        "number": "9876069301",
                        "started_at": began.isoformat(),
                        "duration_seconds": 0,
                        "direction": "outgoing",
                        "in_app": True,
                        "app_call_id": call,
                        "lead_id": lead,
                    }
                ],
            }
            sent = await here.client.post(f"{BASE}/phone-log", json=log, headers=WRITE)
            assert sent.status_code == 200, sent.text
            called = (await here.client.get(f"{BASE}/leads/{lead}")).json()["lead"]
            assert called["calls"] == 1
            assert called["last_contact_at"] is not None
            assert await mistakes(here, now) == (1, 0)

            say = {
                "command_id": str(uuid4()),
                "app_call_id": call,
                "started_at": began.isoformat(),
            }
            for _ in range(2):  # The same tap sent again changes nothing.
                said = await here.client.post(
                    f"{BASE}/leads/{lead}/calls/mistake", json=say, headers=WRITE
                )
                assert said.status_code == 200, said.text
                after = said.json()
                assert after["lead"]["calls"] == 0
            # The lead is as it was: stage, follow-up, owner, tries and contact.
            for name in ("stage", "step", "next_action_at", "owner_name", "attempts"):
                assert after["lead"].get(name) == before.get(name), name
            assert after["lead"]["last_contact_at"] is None
            [line] = [event for event in after["events"] if event["kind"] == "call"]
            assert line["mistake"] is True
            assert line["private"] is False
            assert line["connected"] is None
            assert line["actor_name"]

            # Nowhere in the day's numbers, lists or unanswered calls.
            desk = (await here.client.get(BASE)).json()
            assert desk["numbers"]["calls"] == 0
            assert not [row for row in desk["unanswered"] if row["lead_id"] == lead]
            page = (
                await here.client.get(f"{BASE}/activity", params={"day": "today", "kind": "call"})
            ).json()
            assert not [item for item in page["items"] if item["lead_id"] == lead]
            assert page["today_counts"].get("call", 0) == 0
            assert await mistakes(here, now) == (0, 1)

            # The phone's report again, late: still a mistake, still not counted.
            assert (
                await here.client.post(f"{BASE}/phone-log", json=log, headers=WRITE)
            ).status_code == 200
            assert await mistakes(here, now) == (0, 1)

            # It can't be tucked away as a private call.
            event_id = line["event_id"]
            hide = await here.client.post(
                f"{BASE}/calls/{event_id}/private",
                json={"command_id": str(uuid4()), "private": True},
                headers=WRITE,
            )
            assert hide.status_code == 409, hide.text

            # Undo: the call it was, counted and waiting for its answer.
            undone = await here.client.post(
                f"{BASE}/calls/{event_id}/private",
                json={"command_id": str(uuid4()), "private": False, "reason": "mistake"},
                headers=WRITE,
            )
            assert undone.status_code == 200, undone.text
            assert undone.json()["lead"]["calls"] == 1
            assert undone.json()["lead"]["last_contact_at"] == called["last_contact_at"]
            assert "mistake" not in next(
                event for event in undone.json()["events"] if event["kind"] == "call"
            )
            assert await mistakes(here, now) == (1, 0)

    run(exercise())


def test_the_phone_has_not_reported_the_call_yet(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            now = datetime.now(UTC)
            same_day(now)
            await all_day(here)

            # The tap arrives first: the call is logged and marked in one go, and the
            # phone's own report of the same call then adds nothing.
            lead = await here.add("Fictional Tap First", "98760 69302")
            call, began = str(uuid4()), now - timedelta(seconds=30)
            said = await here.client.post(
                f"{BASE}/leads/{lead}/calls/mistake",
                json={
                    "command_id": str(uuid4()),
                    "app_call_id": call,
                    "started_at": began.isoformat(),
                },
                headers=WRITE,
            )
            assert said.status_code == 200, said.text
            late = await here.client.post(
                f"{BASE}/leads/{lead}/calls/phone",
                json={
                    "command_id": call,
                    "duration_seconds": 0,
                    "tracked_started_at": began.isoformat(),
                },
                headers=WRITE,
            )
            assert late.status_code == 200, late.text
            assert late.json()["lead"]["calls"] == 0
            assert await mistakes(here, now) == (0, 1)

            # A dial from a browser, with no phone id: the newest one is meant, and an
            # earlier answered try stays.
            other = await here.add("Fictional Second Try", "98760 69303")
            tried = await here.client.post(
                f"{BASE}/leads/{other}/calls/phone",
                json={"command_id": str(uuid4()), "duration_seconds": 9},
                headers=WRITE,
            )
            assert tried.status_code == 200, tried.text
            first_contact = tried.json()["lead"].get("last_contact_at")
            again = await here.client.post(
                f"{BASE}/leads/{other}/calls/phone",
                json={"command_id": str(uuid4()), "duration_seconds": 2},
                headers=WRITE,
            )
            assert again.json()["lead"]["calls"] == 2
            said = await here.client.post(
                f"{BASE}/leads/{other}/calls/mistake",
                json={"command_id": str(uuid4())},
                headers=WRITE,
            )
            assert said.status_code == 200, said.text
            assert said.json()["lead"]["calls"] == 1
            assert said.json()["lead"].get("last_contact_at") == first_contact
            assert [
                event.get("mistake", False)
                for event in said.json()["events"]
                if event["kind"] == "call"
            ] == [True, False]

    run(exercise())


def test_the_right_call_and_every_other_number(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            now = datetime.now(UTC)
            same_day(now)
            await all_day(here)
            device = str(uuid4())

            async def logged(lead: str, number: str, *calls: tuple[str, int, str, int]) -> None:
                sent = await here.client.post(
                    f"{BASE}/phone-log",
                    json={
                        "device_id": device,
                        "calls": [
                            {
                                "log_id": log_id,
                                "number": number,
                                "started_at": (now - timedelta(seconds=ago)).isoformat(),
                                "duration_seconds": seconds,
                                "direction": direction,
                                "lead_id": lead,
                            }
                            for log_id, ago, direction, seconds in calls
                        ],
                    },
                    headers=WRITE,
                )
                assert sent.status_code == 200, sent.text

            async def slip(lead: str, ago: int) -> dict[str, Any]:
                said = await here.client.post(
                    f"{BASE}/leads/{lead}/calls/mistake",
                    json={
                        "command_id": str(uuid4()),
                        "started_at": (now - timedelta(seconds=ago)).isoformat(),
                    },
                    headers=WRITE,
                )
                assert said.status_code == 200, said.text
                detail: dict[str, Any] = said.json()
                return detail

            # They rang and nobody took it; the call back was a mistake, picked up for a
            # moment. Nobody has reached them, so their missed call still waits.
            rang = await here.add("Fictional Rang First", "98760 69304")
            await logged(rang, "9876069304", ("911", 200, "missed", 0), ("912", 100, "outgoing", 2))
            after = await slip(rang, 100)
            assert after["lead"]["calls"] == 0
            assert after["lead"]["last_contact_at"] is None
            async with here.setup.sessions() as db:
                lead = await db.get(Lead, UUID(rang))
                assert lead is not None
                assert lead.first_contact_at is None
                untouched = await db.scalar(
                    select(Lead.id).where(Lead.id == UUID(rang), not_contacted())
                )
                assert untouched == UUID(rang)

            # Two calls with no phone id: a tap that waited for the internet means its own
            # call, not the one made since.
            twice = await here.add("Fictional Waited Tap", "98760 69305")
            await logged(
                twice, "9876069305", ("921", 180, "outgoing", 0), ("922", 30, "outgoing", 40)
            )
            after = await slip(twice, 180)
            lines = [event for event in after["events"] if event["kind"] == "call"]
            assert [(line["duration_seconds"], line.get("mistake", False)) for line in lines] == [
                (40, False),
                (0, True),
            ]
            # First contact is the real call now, not the mistake before it.
            async with here.setup.sessions() as db:
                lead = await db.get(Lead, UUID(twice))
                assert lead is not None and lead.first_contact_at is not None
                assert lead.first_contact_at > now - timedelta(seconds=60)

            # The seller's own activity says one call, as the owner's view of them does.
            summary = (await here.client.get(f"{BASE}/activity/summary", params={"days": 1})).json()
            assert summary["current"]["calls"] == 1

            # Taken back, it is work again.
            slipped = next(line for line in lines if line.get("mistake"))
            undone = await here.client.post(
                f"{BASE}/calls/{slipped['event_id']}/private",
                json={"command_id": str(uuid4()), "private": False, "reason": "mistake"},
                headers=WRITE,
            )
            assert undone.status_code == 200, undone.text
            summary = (await here.client.get(f"{BASE}/activity/summary", params={"days": 1})).json()
            assert summary["current"]["calls"] == 2

    run(exercise())
