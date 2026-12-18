"""Founders Brain news on PostgreSQL (Dipak's ask, 18 Dec 2026): one sitting is one bell line
and one push for everyone but the founder who wrote, only while the brain is on. Made-up
people and answers only."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from sqlalchemy import Engine, select

from ac_platform.ask_dipak import founders_brain, founders_brain_notice
from ac_platform.ask_dipak.founders_brain_http import install_founders_brain_http
from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.models import LeadDeskSettings
from ac_platform.product_updates.models import Notification
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, World, world

BRAIN = "/v1/sales-xray/founders-brain"


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def test_the_summary_is_two_lines() -> None:
    one = founders_brain_notice.summary(["Fictional Founder"], ["q001"])
    part = founders_brain.BY_ID["q001"].part
    assert one == f"Fictional Founder answered 1 question\n{part}"
    every = [question.id for question in founders_brain.QUESTIONS]
    many = founders_brain_notice.summary(["Fictional Founder", "Fictional Admin"], every)
    first, second = many.split("\n")
    assert first == f"Fictional Founder and 1 more answered {len(every)} questions"
    assert second.endswith(" more") and second.count(" · ") == 2


async def passed(here: World, now: datetime) -> list[founders_brain_notice.BrainAlert]:
    async with here.setup.sessions() as db, db.begin():
        alerts = await founders_brain_notice.collect(db, now)
    return [alert for alert in alerts if alert.tenant_id == here.tenant_id]


async def lines(here: World) -> list[Notification]:
    async with here.setup.sessions() as db:
        return list(
            await db.scalars(
                select(Notification).where(
                    Notification.tenant_id == here.tenant_id,
                    Notification.dedupe_key.startswith(founders_brain_notice.DEDUPE),
                )
            )
        )


def test_one_sitting_is_one_notice_for_everyone_else(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            ctx = RouteContext(here.setup.settings, here.setup.require_actor, here.setup.sessions)
            install_founders_brain_http(here.setup.app, ctx)
            here.as_seller()
            registered = await here.client.post(
                f"{BASE}/devices",
                json={"token": "fictional-seller-phone-" + uuid4().hex},
                headers=WRITE,
            )
            assert registered.status_code == 200, registered.text
            async with here.setup.sessions() as db, db.begin():
                await founders_brain.set_enabled(db, here.tenant_id, True, None)
            here.as_admin()

            async def say(question: str, text: str) -> None:
                saved = await here.client.put(
                    f"{BRAIN}/answers/{question}", json={"text": text}, headers=WRITE
                )
                assert saved.status_code == 200, saved.text

            async def settings() -> tuple[int, dict[str, Any]]:
                async with here.setup.sessions() as db:
                    row = await db.get(LeadDeskSettings, here.tenant_id)
                    assert row is not None
                    return row.revision, dict(row.config.get(founders_brain_notice.KEY) or {})

            revision, _ = await settings()
            await say("q001", "A fictional secret answer")
            await say("q118", "Another fictional answer")
            await say("q001", "A fictional secret answer, edited")
            kept = (await settings())[1]["pending"]
            assert kept["questions"] == ["q001", "q118"]
            assert "fictional" not in str(kept).lower()

            # Still answering: nothing goes yet. Quiet for a while: one notice.
            now = datetime.now(UTC)
            assert await passed(here, now + timedelta(minutes=5)) == []
            assert await lines(here) == []
            sent = await passed(here, now + founders_brain_notice.QUIET + timedelta(minutes=1))
            assert [alert.person_id for alert in sent] == [here.seller.person_id]
            assert sent[0].data() == {
                "type": "lead_desk",
                "kind": "brain",
                "tenant": str(here.tenant_id),
                "count": "1",
            }
            told = await lines(here)
            writer = here.setup.state.person_id
            assert here.seller.person_id in {line.person_id for line in told}
            assert writer not in {line.person_id for line in told}
            assert len({line.person_id for line in told}) == len(told)
            assert all(line.title == "Founders Brain updated" for line in told)
            assert all("answered 2 questions\n" in line.body for line in told)
            assert all("secret" not in line.body for line in told)
            assert all(line.href == "/ask-dipak?view=brain" for line in told)

            # Once only, and the settings' revision never moved.
            later = now + timedelta(hours=3)
            assert await passed(here, later) == []
            assert (await settings())[0] == revision

            # The same words again are no news.
            await say("q118", "Another fictional answer")
            assert "pending" not in (await settings())[1]

            # The phone reads the words while the notice is fresh.
            await say("q002", "A third fictional answer")
            async with here.setup.sessions() as db, db.begin():
                row = await db.get(LeadDeskSettings, here.tenant_id, with_for_update=True)
                assert row is not None
                state = dict(row.config[founders_brain_notice.KEY])
                early = (datetime.now(UTC) - timedelta(minutes=11)).isoformat()
                state["pending"] = {**state["pending"], "since": early, "last": early}
                row.config = {**row.config, founders_brain_notice.KEY: state}
            assert len(await passed(here, datetime.now(UTC))) == 1
            here.as_seller()
            words = (await here.client.get(f"{BASE}/alert")).json()
            assert words["title"] == "Founders Brain updated", words
            assert "answered 1 question\n" in words["body"]
            here.as_admin()
            words = (await here.client.get(f"{BASE}/alert")).json()
            assert words["title"] != "Founders Brain updated"

            # Turned off while a sitting waits: it is dropped, not sent.
            before = len(await lines(here))
            await say("q003", "A fourth fictional answer")
            async with here.setup.sessions() as db, db.begin():
                await founders_brain.set_enabled(db, here.tenant_id, False, None)
            assert await passed(here, datetime.now(UTC) + timedelta(hours=2)) == []
            assert len(await lines(here)) == before
            assert "pending" not in (await settings())[1]

    run(exercise())
