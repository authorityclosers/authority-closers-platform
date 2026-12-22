"""A new lead with a lead's email but another phone number stays a lead of its own until a
person decides (22 Dec 2026), on disposable PostgreSQL with fictional people.

The pair waits in the review queue, both numbers can be called, and nothing is closed. A new
lead with the same email and no other number (none, or the very same) is merged as before.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, cast

import pytest
from sqlalchemy import select

from ac_platform.lead_desk import duplicate_intake
from ac_platform.lead_desk.models import Lead, LeadDuplicatePair
from ac_platform.lead_desk.store import LeadDesk, Viewer
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import _setup
from tests.database.test_lead_desk_postgresql import _admin_sells, _organisation


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


def test_one_email_and_two_phone_numbers_are_two_leads_until_a_person_decides(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            await _admin_sells(setup)
            viewer = Viewer(
                person_id=setup.state.person_id,
                tenant_id=setup.state.tenant_id,
                role="system",
                name="Meta",
            )

            async def arrives(ref: str, **record: str) -> tuple[Lead, duplicate_intake.Checked]:
                async with setup.sessions() as db, db.begin():
                    desk = LeadDesk(db, viewer)
                    lead, outcome = await desk.ingest(
                        record, source="meta", source_ref=ref, actor=None, kind="meta"
                    )
                    assert lead is not None and outcome == "created"
                    return lead, await duplicate_intake.after_intake(desk, [lead.id])

            async def live() -> set[str | None]:
                async with setup.sessions() as db:
                    return set(
                        await db.scalars(
                            select(Lead.phone).where(
                                Lead.tenant_id == viewer.tenant_id, Lead.merged_into_id.is_(None)
                            )
                        )
                    )

            office = "office@example.test"
            first, _ = await arrives("1", name="Fictional One", phone="9800000601", email=office)
            second, done = await arrives(
                "2", name="Fictional Two", phone="9800000602", email=office
            )
            assert done == duplicate_intake.Checked(merged=0, queued=1)
            assert await live() == {"+919800000601", "+919800000602"}
            async with setup.sessions() as db:
                [pair] = (await db.scalars(select(LeadDuplicatePair))).all()
                assert {pair.first_lead_id, pair.second_lead_id} == {first.id, second.id}
                assert pair.band == "certain" and pair.against[0] == "different phones"

            # A lead that has only the email gets its number from the next one: one person.
            await arrives("3", name="Fictional Three", email="three@example.test")
            _, done = await arrives(
                "4", name="Fictional Three", phone="9800000603", email="three@example.test"
            )
            assert done == duplicate_intake.Checked(merged=1, queued=0)
            assert await live() == {"+919800000601", "+919800000602", "+919800000603"}
        finally:
            await setup.engine.dispose()

    run(exercise())
