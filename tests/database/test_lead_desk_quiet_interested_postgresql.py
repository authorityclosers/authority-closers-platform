"""Leads nobody touched for a month, on the lists that leave them out (fresh=1), on PostgreSQL:
every tab says the count of its own list whichever tab is open, an interested lead whose
follow-up is long past is late, and the Interested tab saves as a view."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, update

from ac_platform.lead_desk.models import Lead
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def test_quiet_interested_leads_count_as_their_lists_show(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            now = datetime.now(UTC)
            long_ago, month_ago = now - timedelta(days=60), now - timedelta(days=40)
            ahead = now + timedelta(days=3)
            added = [
                UUID(await here.add(f"Fictional Quiet {n}", f"98760 6815{n}")) for n in range(1, 6)
            ]
            async with here.setup.sessions() as db, db.begin():
                for lead, stage, planned, touched in (
                    # Quiet, promised a call 40 days ago; quiet with nothing planned.
                    (added[0], "interested", month_ago, long_ago),
                    (added[1], "interested", None, long_ago),
                    # In talks and quiet: out of the way everywhere.
                    (added[2], "follow_up", month_ago, long_ago),
                    # Still on time, and late since an hour.
                    (added[3], "interested", ahead, now),
                    (added[4], "follow_up", now - timedelta(hours=1), now),
                ):
                    await db.execute(
                        update(Lead)
                        .where(Lead.id == lead)
                        .values(
                            stage=stage,
                            step=None,
                            next_action_at=planned,
                            created_at=touched,
                            received_at=touched,
                            stage_at=touched,
                            assigned_at=touched,
                            last_contact_at=touched,
                            first_contact_at=touched,
                        )
                    )
            here.as_admin()

            async def read(**query: str) -> dict[str, Any]:
                asked = {"scope": "team", "side": "inbound", "fresh": "1", **query}
                answer = await here.client.get(f"{BASE}/leads", params=asked)
                assert answer.status_code == 200, answer.text
                body: dict[str, Any] = answer.json()
                return body

            tabs = ("to_call", "follow_ups", "interested", "all")
            lists = {tab: await read(view=tab) for tab in tabs}
            totals = {tab: page["total"] for tab, page in lists.items()}
            assert totals["interested"] == 3
            for tab, page in lists.items():
                assert page["view_counts"] == totals, tab

            # Home's money: every interested lead is late or can still come, never both.
            late = await read(view="to_call", due="late")
            assert {row["lead_id"] for row in late["leads"]} == {str(added[0]), str(added[4])}
            assert late["stage_counts"] == {"interested": 1, "follow_up": 1}
            assert late["view_counts"]["to_call"] == late["total"]

            saved = await here.client.post(
                f"{BASE}/views",
                json={
                    "command_id": str(uuid4()),
                    "name": "Keen",
                    "filter": {"side": "inbound", "view": "interested"},
                },
                headers=WRITE,
            )
            assert saved.status_code == 201, saved.text
            assert saved.json()["filter"]["view"] == "interested"
            old = await here.client.get(f"{BASE}/performance/sellers?of=0001-01")
            assert old.status_code == 422

    run(exercise())
