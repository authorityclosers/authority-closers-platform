"""SX-AFTERCALL part 3 (19 Dec 2026): "Interested in" after a call. The company's own most
used values, picked with the after-call Save, undone with it, and a Leads filter for it that
bulk changes, exports and saved views follow. Made-up names and courses only."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from sqlalchemy import Engine

from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, World, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def add(here: World, name: str, phone: str, interest: str | None) -> str:
    here.as_admin()
    added = await here.client.post(
        f"{BASE}/leads",
        json={
            "command_id": str(uuid4()),
            "name": name,
            "phone": phone,
            **({"interest": interest} if interest else {}),
        },
        headers=WRITE,
    )
    assert added.status_code == 201, added.text
    here.as_seller()
    return str(added.json()["lead"]["lead_id"])


async def team(here: World, query: str) -> list[str]:
    here.as_admin()
    found = await here.client.get(f"{BASE}/leads?scope=team&view=all&{query}")
    here.as_seller()
    assert found.status_code == 200, found.text
    return sorted(row["name"] for row in found.json()["leads"])


def test_interest_is_picked_after_a_call_undone_with_it_and_filtered(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            first = await add(here, "Fictional Asha Interest", "98760 73001", "Fictional Course A")
            await add(here, "Fictional Ravi Interest", "98760 73002", "fictional-course  a")
            await add(here, "Fictional Meera Interest", "98760 73003", "Fictional Course B")
            open_one = await add(here, "Fictional Karan Interest", "98760 73004", None)

            # The company's values, most used first, one per spelling; a seller reads them.
            values = await here.client.get(f"{BASE}/leads/interests")
            assert values.status_code == 200, values.text
            assert values.json()["values"] == ["Fictional Course A", "Fictional Course B"]

            # Picked with the after-call Save, in the same request.
            follow = (datetime.now(UTC) + timedelta(days=1)).isoformat()
            saved = await here.dispose(
                open_one,
                connected=True,
                step="interested",
                follow_up_at=follow,
                interest="  Fictional Course B ",
            )
            assert saved.status_code == 200, saved.text
            assert saved.json()["lead"]["interest"] == "Fictional Course B"
            assert saved.json()["lead"]["step"] == "interested"

            # Left out, it stays as it is.
            again = await here.dispose(first, connected=False, reason="did_not_pick")
            assert again.status_code == 200, again.text
            assert again.json()["lead"]["interest"] == "Fictional Course A"

            # The Leads filter reads it as matching does: case, hyphens and spaces aside.
            assert await team(here, "interest=fictional+course+b") == [
                "Fictional Karan Interest",
                "Fictional Meera Interest",
            ]
            assert await team(here, "interest=Fictional-Course-A") == [
                "Fictional Asha Interest",
                "Fictional Ravi Interest",
            ]
            here.as_admin()
            options = (await here.client.get(f"{BASE}/leads/source-options")).json()
            assert [item["value"] for item in options["interest"]] == [
                "Fictional Course A",
                "Fictional Course B",
            ]
            # An export of the filtered list holds the same leads.
            exported = await here.client.post(
                f"{BASE}/leads/export",
                headers=WRITE,
                json={"filter": {"scope": "team", "interest": "Fictional Course B"}},
            )
            assert exported.status_code == 200, exported.text
            assert len(exported.text.strip().splitlines()) == 3, exported.text  # head + 2
            # A saved view keeps it.
            view = await here.client.post(
                f"{BASE}/views",
                headers=WRITE,
                json={
                    "command_id": str(uuid4()),
                    "name": "Course B",
                    "filter": {"scope": "team", "interest": "Fictional Course B"},
                },
            )
            assert view.status_code == 201, view.text
            assert view.json()["filter"]["interest"] == "Fictional Course B"
            here.as_seller()

            # The answer's Undo puts the old value back.
            offer = saved.json()["undo_result"]
            assert offer is not None
            undone = await here.client.post(
                f"{BASE}/leads/{open_one}/results/{offer['event_id']}/undo",
                json={
                    "command_id": str(uuid4()),
                    "expected_revision": saved.json()["lead"]["revision"],
                },
                headers=WRITE,
            )
            assert undone.status_code == 200, undone.text
            assert undone.json()["lead"]["interest"] is None

    run(exercise())
