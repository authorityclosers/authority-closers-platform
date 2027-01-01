"""A login one company gave shows only that company's bell lines (PostgreSQL)."""

from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine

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


def test_company_login_notifications_and_unread_count(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            other = uuid4()
            async with here.setup.sessions() as db, db.begin():
                db.add(Tenant(id=other, slug=other.hex, name="Other company"))
            # As telephony/pipeline.py and bug_reports/issues.py write them.
            await line(here, other, "report_ready", f"company-call:{uuid4()}:ready", "Other call")
            await line(here, other, "bug_solved", f"bug-solved:{uuid4()}", "Other report")
            own = f"company-call:{uuid4()}:ready"
            await line(here, here.tenant_id, "report_ready", own, "Call here")

            async def bell(company_login: bool) -> tuple[set[str], int]:
                async with here.setup.sessions() as db:
                    actor = ActorContext(
                        here.seller.person_id,
                        here.seller.session_id,
                        here.tenant_id,
                        company_login=company_login,
                    )
                    shown = await ProductUpdatesReading(
                        db, actor, environment="test", tester_policy=None
                    ).notifications()
                titles = {n["title"] for n in shown["notifications"] if n["kind"] != "updates"}
                return titles, int(shown["unread_count"])

            titles, unread = await bell(True)
            assert titles == {"Call here"}
            # The person's own sign-in keeps the lines that follow them everywhere.
            titles, unread_everywhere = await bell(False)
            assert titles == {"Call here", "Other call", "Other report"}
            assert unread_everywhere == unread + 2

    run(exercise())
