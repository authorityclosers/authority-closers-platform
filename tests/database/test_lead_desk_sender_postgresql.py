"""A change says whose it is (lead_desk/sender.py), over HTTP on PostgreSQL.

The web app keeps a seller's changes on the phone and sends each with the person and the
company it was made for. In a session of that person in that company it is saved as before; in
any other the desk answers 425 and writes nothing, so the app keeps it and the same command is
saved once, later, where it belongs. A client that names nobody is served as before.
Fictional rows only.
"""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from sqlalchemy import Engine, func, select

from ac_platform.lead_desk.models import LeadTask
from ac_platform.lead_desk.sender import HEADER
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import (
    BASE,
    ROOT,
    WRITE,
    World,
    later,
    world,
)


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def tasks(here: World) -> int:
    async with here.setup.sessions() as db:
        return int(
            await db.scalar(select(func.count()).where(LeadTask.tenant_id == here.tenant_id)) or 0
        )


def test_a_change_is_saved_only_for_the_person_and_company_it_names(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            me, company = here.seller.person_id, here.tenant_id
            lead = await here.add("Fictional Sender Lead (test)", "98760 65001")
            revision = (await here.detail(lead))["lead"]["revision"]
            own = {"command_id": str(uuid4()), "kind": "other", "starts_at": later(days=1)}
            # One on each of the desk's two sets of routes, and one with no lead at all.
            changes: tuple[tuple[str, dict[str, Any]], ...] = (
                ("/tasks", own),
                (
                    f"/leads/{lead}/notes",
                    {"command_id": str(uuid4()), "note": "Wants a visit"},
                ),
                (
                    f"/leads/{lead}/stage",
                    {
                        "commandId": str(uuid4()),
                        "expectedRevision": revision,
                        "step": "interested",
                        "via": "board",
                    },
                ),
            )
            others = (
                [(HEADER, f"{me}:{uuid4()}")],  # the same person's other company
                [(HEADER, f"{uuid4()}:{company}")],  # somebody else in this company
                [(HEADER, f"{me}:{company}"), (HEADER, f"{me}:{uuid4()}")],
                [(HEADER, "")],
            )
            for path, body in changes:
                for named in others:
                    kept = await here.client.post(
                        f"{BASE}{path}", json=body, headers=[*WRITE.items(), *named]
                    )
                    assert kept.status_code == 425, kept.text
                    assert kept.headers["cache-control"] == "private, no-store"
            assert await tasks(here) == 0
            after = await here.detail(lead)
            assert after["lead"]["revision"] == revision

            # Back in that company the same command is saved, and once however often it comes.
            mine = {**WRITE, HEADER: f"{me}:{company}"}
            for _ in range(2):
                saved = await here.client.post(f"{BASE}/tasks", json=own, headers=mine)
                assert saved.status_code == 200, saved.text
            assert await tasks(here) == 1
            note = await here.client.post(
                f"{BASE}{changes[1][0]}", json=changes[1][1], headers=mine
            )
            assert note.status_code == 200, note.text

            # Nobody named: the phone's own jobs and an older web app are served as before.
            plain = await here.client.post(
                f"{BASE}/tasks", json={**own, "command_id": str(uuid4())}, headers=WRITE
            )
            assert plain.status_code == 200, plain.text
            assert await tasks(here) == 2

    run(exercise())
