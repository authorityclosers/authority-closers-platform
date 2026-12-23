"""A seller hears once that their phone stopped recording, on PostgreSQL: the bell line, the
push and its words, in the day, never for a permission given back at once. Made-up data."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from sqlalchemy import Engine, select

from ac_platform.call_ai import capture_stopped
from ac_platform.lead_desk import hours
from ac_platform.lead_desk.models import LeadDeskSettings
from ac_platform.lead_desk.store import LeadDesk, Viewer
from ac_platform.product_updates.models import Notification
from ac_platform.product_updates.reading import listed
from tests.database.conversation_harness import conversation_harness
from tests.database.test_capture_health_postgresql import PATH, install
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def test_a_phone_that_loses_a_permission_tells_its_seller_once(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            here.as_seller()
            seller = here.seller.person_id
            registered = await here.client.post(
                f"{BASE}/devices",
                json={"token": "fictional-seller-phone-" + uuid4().hex},
                headers=WRITE,
            )
            assert registered.status_code == 200, registered.text
            device = str(uuid4())

            async def report(state: str, cause: str) -> None:
                sent = await here.client.post(
                    PATH + "/state",
                    json={
                        "device": device,
                        "state": state,
                        "cause": cause,
                        "consecutive_misses": 0,
                    },
                    headers=WRITE | {"X-Auto-Capture-Identity": f"{here.tenant_id}:{seller}"},
                )
                assert sent.status_code == 200, sent.text

            async def passed(now: datetime) -> list[capture_stopped.StoppedAlert]:
                async with here.setup.sessions() as db, db.begin():
                    alerts = await capture_stopped.collect(db, now)
                return [alert for alert in alerts if alert.tenant_id == here.tenant_id]

            async def kept() -> tuple[int, Any]:
                async with here.setup.sessions() as db:
                    row = await db.get(LeadDeskSettings, here.tenant_id)
                    assert row is not None
                    return row.revision, row.config.get(capture_stopped.KEY)

            async def lines() -> list[Notification]:
                async with here.setup.sessions() as db:
                    return list(
                        await db.scalars(
                            select(Notification).where(
                                Notification.tenant_id == here.tenant_id,
                                Notification.dedupe_key.startswith(capture_stopped.DEDUPE),
                            )
                        )
                    )

            async with here.setup.sessions() as db, db.begin():
                row = await db.get(LeadDeskSettings, here.tenant_id, with_for_update=True)
                if row is not None:
                    row.config = {k: v for k, v in row.config.items() if k != hours.KEY}
            real = datetime.now(UTC)
            tomorrow = real.astimezone(hours.IST) + timedelta(days=1)
            noon = tomorrow.replace(hour=12, minute=0, second=0, microsecond=0).astimezone(UTC)
            night = noon + timedelta(hours=11)

            # Being set up is no news; given back before it is told is none either.
            await report("needs_folder", "needs_folder")
            await report("permission_lost", "folder_access_lost")
            assert (await kept())[1] is None
            await report("ready", "recording_found")
            await report("permission_lost", "folder_access_lost")
            assert (await kept())[1] is not None
            await report("ready", "recording_found")
            assert await passed(noon) == []
            assert await lines() == []

            # Lost and still lost: one line and one push, in the day.
            await report("permission_lost", "folder_access_lost")
            revision, _ = await kept()
            assert await passed(night) == []
            assert await lines() == []
            sent = await passed(noon)
            assert [alert.person_id for alert in sent] == [seller]
            assert sent[0].data() == {
                "type": "lead_desk",
                "kind": "capture",
                "tenant": str(here.tenant_id),
                "count": "1",
            }
            assert len(sent[0].tokens) == 1
            told = await lines()
            assert [(line.person_id, line.href) for line in told] == [
                (seller, "/leads#fix-recording")
            ]
            assert "recordings folder" in told[0].body
            assert (await kept())[0] == revision
            # The bell shows it in this workspace, never in another one of the same person's.
            async with here.setup.sessions() as db:
                for tenant, shown in ((here.tenant_id, 1), (uuid4(), 0)):
                    bell = await listed(db, seller, tenant)
                    assert len([line for line in bell if line.id == told[0].id]) == shown

            # The phone reads its words while they are fresh, and only that seller.
            async def words(now: datetime, viewer: Viewer) -> Any:
                async with here.setup.sessions() as db:
                    desk = LeadDesk(db, viewer, now=now)
                    return await capture_stopped.words(desk)

            mine = await words(noon + timedelta(minutes=1), here.seller)
            assert mine is not None
            assert (mine[0].title, mine[0].url) == (capture_stopped.TITLE, capture_stopped.HREF)
            assert await words(noon + timedelta(minutes=5), here.seller) is None

            # It says so every quarter of an hour, and comes and goes: nothing more is sent.
            await report("permission_lost", "folder_access_lost")
            assert await passed(noon + timedelta(minutes=20)) == []
            await report("ready", "recording_found")
            await report("permission_lost", "call_permission_lost")
            assert await passed(noon + timedelta(hours=2)) == []
            assert len(await lines()) == 1

            # The app asks for the words of an alert with no lead, as for the others.
            async with here.setup.sessions() as db, db.begin():
                row = await db.get(LeadDeskSettings, here.tenant_id, with_for_update=True)
                assert row is not None
                told_now = {"at": datetime.now(UTC).isoformat(), "cause": "folder_access_lost"}
                row.config = {
                    **row.config,
                    capture_stopped.KEY: {"told": {str(seller): told_now}},
                }
            read = await here.client.get(f"{BASE}/alert")
            assert read.status_code == 200, read.text
            assert read.json()["title"] == capture_stopped.TITLE
            assert read.json()["url"] == "/leads#fix-recording"

    run(exercise())
