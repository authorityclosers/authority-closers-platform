"""Test leads stay out of every number, on PostgreSQL (owner, 17 Nov 2026: "test leads
pollute karuu naye data ... data clean disaayalaa paahije"; QA calls under a real seller
filled her seller bar). A call on a lead marked as test data still lists in the seller's
feed, but Home's numbers, each seller's effort, Team, the calls report, Performance and the
activity summary count only the real lead's call. Made-up people only."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, update

from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.models import Lead
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_desk_honest_connected_postgresql import all_day, dial
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, World, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def mark_test(here: World, lead: str) -> None:
    async with here.setup.sessions() as db, db.begin():
        await db.execute(update(Lead).where(Lead.id == UUID(lead)).values(test_data=True))


def test_calls_on_test_leads_list_but_never_count(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            now = datetime.now(UTC)
            if (now - timedelta(minutes=10)).astimezone(IST).date() != now.astimezone(IST).date():
                pytest.skip("the calls would be yesterday's, just after midnight")
            await all_day(here)
            real = await here.add("Fictional Real Buyer", "98760 71001")
            fake = await here.add("Fictional QA Lead", "98760 71002")
            await mark_test(here, fake)
            await dial(here, real)
            await dial(here, fake)
            # Both answered: an answer adds no call of its own.
            for lead in (real, fake):
                answered = await here.dispose(lead, connected=False, reason="did_not_pick")
                assert answered.status_code == 200, answered.text

            # The seller's own feed still lists both calls.
            page = (
                await here.client.get(f"{BASE}/activity", params={"day": "today", "kind": "call"})
            ).json()
            assert {item["lead_id"] for item in page["items"]} == {real, fake}

            # Home's numbers count the real call only.
            numbers = (await here.client.get(BASE)).json()["numbers"]
            assert numbers["calls"] == 1, numbers

            # Each seller's effort (Home's seller rows, Performance's table).
            sides = (await here.client.get(f"{BASE}/performance/sellers?days=1")).json()
            attempted = sum(
                sides[side]["attempted"] for side in ("inbound", "cold") if side in sides
            )
            assert attempted == 1, sides

            summary = (await here.client.get(f"{BASE}/activity/summary?days=1")).json()
            counted_calls = summary["current"]["calls"]

            here.as_admin()
            team = (await here.client.get(f"{BASE}/team")).json()
            seller = next(
                rep for rep in team["reps"] if rep["person_id"] == str(here.seller.person_id)
            )
            assert seller["calls_today"] == 1, seller

            today = now.astimezone(IST).date().isoformat()
            report = (
                await here.client.get(
                    f"{BASE}/reports/calls", params={"start": today, "end": today}
                )
            ).json()
            row = next(
                item
                for item in report["sellers"]
                if item["person_id"] == str(here.seller.person_id)
            )
            assert row["calls"] == 1, row

            performance = (await here.client.get(f"{BASE}/reports/performance?days=1")).json()
            assert performance["current"]["calls"] == 1, performance["current"]

            # Unmarked again, the call counts again: the flag is the only switch.
            async with here.setup.sessions() as db, db.begin():
                await db.execute(update(Lead).where(Lead.id == UUID(fake)).values(test_data=False))
            again = (await here.client.get(f"{BASE}/reports/performance?days=1")).json()
            assert again["current"]["calls"] == 2, again["current"]
            here.as_seller()
            back = (await here.client.get(f"{BASE}/activity/summary?days=1")).json()
            assert back["current"]["calls"] == counted_calls + 1, (counted_calls, back["current"])

    run(exercise())


def test_a_list_without_test_leads_is_as_long_as_its_count(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """Home's money card: what it counts, the list it opens, a bulk change on that list and its
    file are the same leads. All Leads and Test data still show a test lead."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            real = await here.add("Fictional Real Buyer", "98760 72001")
            fake = await here.add("Fictional QA Lead", "98760 72002")
            tool = await here.add("Fictional Tool Lead", "98760 72003")
            await mark_test(here, fake)
            # From before leads carried a mark: Meta's testing tool only named them.
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(tool))
                    .values(name="<test lead: dummy data for full_name>")
                )
            here.as_admin()

            async def page(**asked: Any) -> dict[str, Any]:
                answer = await here.client.get(f"{BASE}/leads", params={"scope": "team", **asked})
                assert answer.status_code == 200, answer.text
                found: dict[str, Any] = answer.json()
                return found

            def ids(found: dict[str, Any]) -> set[str]:
                return {one["lead_id"] for one in found["leads"]}

            counted = await page(test="none", offset=100_000)
            opened = await page(test="none", view="all", stage="new")
            assert ids(opened) == {real} and opened["total"] == 1
            assert counted["stage_counts"]["new"] == 1
            everything = await page(view="all", stage="new")
            assert ids(everything) == {real, fake, tool}
            assert ids(await page(test="only")) == {fake, tool}
            unknown = await here.client.get(f"{BASE}/leads", params={"test": "some"})
            assert unknown.status_code == 422

            chosen = {"scope": "team", "view": "all", "stage": "new", "no_test": True}
            file = await here.client.post(
                f"{BASE}/leads/export",
                json={"filter": chosen, "format": "csv", "preset": "reimport"},
                headers=WRITE,
            )
            assert file.status_code == 200, file.text
            assert "Real Buyer" in file.text and "QA Lead" not in file.text
            view = await here.client.post(
                f"{BASE}/views",
                json={"command_id": str(uuid4()), "name": "New ones", "filter": chosen},
                headers=WRITE,
            )
            assert view.status_code == 201, view.text
            assert view.json()["filter"]["no_test"] is True
            views = await here.client.get(f"{BASE}/views", params={"counts": "1"})
            assert [one["count"] for one in views.json()["views"]] == [1]
            job = await here.client.post(
                f"{BASE}/leads/bulk-jobs",
                json={
                    "command_id": str(uuid4()),
                    "action": "assign",
                    "person_id": str(here.seller.person_id),
                    "filter": chosen,
                    "expected_total": 1,
                },
                headers=WRITE,
            )
            assert job.status_code == 200, job.text
            assert job.json()["selected"] == 1

            # Late ones: one number on Home's card and tile, over one list.
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id.in_([UUID(one) for one in (real, fake, tool)]))
                    .values(stage="follow_up", next_action_at=datetime.now(UTC) - timedelta(days=2))
                )
            late = await page(due="late", view="to_call", side="inbound")
            assert ids(late) == {real}
            assert late["stage_counts"] == {"follow_up": 1}
            assert late["view_counts"]["to_call"] == 1

    run(exercise())
