"""A new lead with a lead's email but another phone number stays a lead of its own until a
person decides (22 Dec 2026), on disposable PostgreSQL with fictional people.

The pair waits in the review queue, both numbers can be called, and nothing is closed. A new
lead with the same email and no other number (none, or the very same) is merged as before.
Two Meta forms with one email read in the same pull are two leads as well. So are two people
with one email and names that aren't alike, when one of them has no number yet.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from ac_platform.lead_desk import duplicate_intake
from ac_platform.lead_desk.connectors import meta_backfill
from ac_platform.lead_desk.models import Lead, LeadDuplicatePair, LeadSource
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

            # The same email under another name: another person, who waits for a decision too.
            await arrives("5", name="Fictional Meera", email="home@example.test")
            _, done = await arrives(
                "6", name="Suresh Demo", phone="9800000604", email="home@example.test"
            )
            assert done == duplicate_intake.Checked(merged=0, queued=1)
            assert None in await live() and "+919800000604" in await live()
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_two_forms_with_one_email_in_one_pull_are_two_leads(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            await _admin_sells(setup)
            tenant_id = setup.state.tenant_id
            sent = datetime.now(UTC) - timedelta(hours=2)

            def form(ref: str, name: str, phone: str | None, email: str) -> dict[str, Any]:
                fields = {"full_name": name, "phone_number": phone, "email": email}
                return {
                    "id": ref,
                    "created_time": sent.strftime("%Y-%m-%dT%H:%M:%S+0000"),
                    "form_id": "f1",
                    "field_data": [
                        {"name": field, "values": [value]}
                        for field, value in fields.items()
                        if value
                    ],
                }

            async def pulled(*forms: dict[str, Any]) -> list[str]:
                async with setup.sessions() as db, db.begin():
                    source = await db.scalar(
                        select(LeadSource).where(LeadSource.tenant_id == tenant_id)
                    )
                    if source is None:
                        source = LeadSource(
                            id=uuid4(),
                            tenant_id=tenant_id,
                            kind="meta",
                            label="Meta · Fictional Page",
                            active=True,
                            config={"page_id": "p1", "forms": "all"},
                            received=0,
                            created_by_person_id=setup.state.person_id,
                            created_at=sent,
                            updated_at=sent,
                        )
                        db.add(source)
                        await db.flush()
                    desk = LeadDesk(
                        db,
                        Viewer(
                            person_id=setup.state.person_id,
                            tenant_id=tenant_id,
                            role="system",
                            name="Meta",
                        ),
                    )
                    made: list[UUID] = []
                    outcomes = [
                        await meta_backfill.file_lead(
                            desk, source, item, page_name="Fictional Page", made=made
                        )
                        for item in forms
                    ]
                    await duplicate_intake.after_intake(desk, made)
                    return outcomes

            async def people() -> dict[str, str | None]:
                async with setup.sessions() as db:
                    rows = await db.execute(
                        select(Lead.name, Lead.phone).where(
                            Lead.tenant_id == tenant_id, Lead.merged_into_id.is_(None)
                        )
                    )
                    return {name: phone for name, phone in rows.tuples()}

            office = "office@example.test"
            forms = (
                form("m1", "Fictional One", "+919800000611", office),
                form("m2", "Fictional Two", "+919800000612", office),
            )
            assert await pulled(*forms) == ["created", "created"]
            both = {"Fictional One": "+919800000611", "Fictional Two": "+919800000612"}
            assert await people() == both
            async with setup.sessions() as db:
                assert len((await db.scalars(select(LeadDuplicatePair))).all()) == 1
            # The next pull reads them again: the same two leads.
            assert await pulled(*forms) == ["known", "known"]
            assert await people() == both

            # A lead with only the email gets the number of a form sent before it was made.
            assert await pulled(form("m3", "Fictional Three", None, "three@example.test")) == [
                "created"
            ]
            late = form("m4", "Fictional Three", "+919800000613", "three@example.test")
            assert await pulled(late) == ["linked"]
            assert await pulled(late) == ["known"]
            assert await people() == {**both, "Fictional Three": "+919800000613"}

            # Under another name it is another person: a lead of its own, with its own number.
            assert await pulled(form("m5", "Fictional Meera", None, "home@example.test")) == [
                "created"
            ]
            family = form("m6", "Suresh Demo", "+919800000614", "home@example.test")
            assert await pulled(family) == ["created"]
            assert await pulled(family) == ["known"]
            now = await people()
            assert now["Fictional Meera"] is None and now["Suresh Demo"] == "+919800000614"
        finally:
            await setup.engine.dispose()

    run(exercise())
