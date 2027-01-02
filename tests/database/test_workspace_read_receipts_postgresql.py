"""Read receipts in the selected workspace (PostgreSQL)."""

from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, select

from ac_platform.kernel.authz import ActorContext
from ac_platform.product_updates.models import Notification
from ac_platform.product_updates.reading import ProductUpdatesReading
from ac_platform.tenancy.models import Tenant
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import ROOT, World, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def line(here: World, tenant: UUID, kind: str, key: str, title: str) -> None:
    """One bell line for the seller, as its writer stores it."""
    async with here.setup.sessions() as db, db.begin():
        db.add(
            Notification(
                id=uuid4(),
                person_id=here.seller.person_id,
                tenant_id=tenant,
                kind=kind,
                dedupe_key=key,
                title=title,
                body="",
                href="/",
                urgent=False,
                created_at=datetime.now(UTC),
            )
        )


def test_read_all_follows_the_workspace_feed(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            other = uuid4()
            async with here.setup.sessions() as db, db.begin():
                db.add(Tenant(id=other, slug=other.hex, name="Other company"))
            await line(here, other, "lead_assigned", f"lead-assigned:{uuid4()}", "Lead there")
            await line(
                here, here.tenant_id, "lead_assigned", f"lead-assigned:{uuid4()}", "Lead here"
            )
            actor = ActorContext(here.seller.person_id, here.seller.session_id, here.tenant_id)
            async with here.setup.sessions() as db, db.begin():
                await ProductUpdatesReading(
                    db, actor, environment="test", tester_policy=None
                ).mark_all_read()
            async with here.setup.sessions() as db:
                unread = await db.scalars(
                    select(Notification.title).where(
                        Notification.person_id == here.seller.person_id,
                        Notification.read_at.is_(None),
                    )
                )
                assert unread.all() == ["Lead there"]

    run(exercise())
