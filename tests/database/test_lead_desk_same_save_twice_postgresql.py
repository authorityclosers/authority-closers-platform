"""One save that reaches the server twice at the same moment is saved once, and both answers
say it was saved."""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import Engine, select

from ac_platform.lead_desk.models import Lead
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def test_a_move_sent_twice_at_once_is_saved_once(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Twice", "98760 67092")
            revision = (await here.detail(lead))["lead"]["revision"]
            body = {
                "commandId": str(uuid4()),
                "expectedRevision": revision,
                "step": "lost",
                "reason": "price",
                "via": "board",
            }

            async def save(**other: Any) -> httpx.Response:
                return await here.client.post(
                    f"{BASE}/leads/{lead}/stage", json={**body, **other}, headers=WRITE
                )

            async with here.setup.sessions() as db, db.begin():
                await db.scalar(select(Lead.id).where(Lead.id == UUID(lead)).with_for_update())
                both = [asyncio.create_task(save()) for _ in range(2)]
                await asyncio.sleep(2)  # both have asked for the lead and wait for it
            first, second = await asyncio.gather(*both)
            assert (first.status_code, second.status_code) == (200, 200), first.text + second.text
            assert first.json() == second.json()
            saved = [
                event
                for event in await here.events(lead)
                if event.command_id == UUID(str(body["commandId"]))
            ]
            assert len(saved) == 1 and (await here.stored(lead)).stage == "lost"
            # Another save that has not seen this one is still asked to look first.
            assert (await save(commandId=str(uuid4()))).status_code == 409

    run(exercise())
