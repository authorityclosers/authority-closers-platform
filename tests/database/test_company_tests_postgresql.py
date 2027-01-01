"""Tests of a company, told apart from what is real in it (organisations/closing.py,
lead_desk/practice_leads.py). Over HTTP on PostgreSQL; made-up companies and people.
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, select, update

from ac_platform.ask_dipak import founders_brain
from ac_platform.billing.models import OrganisationTrialClaim
from ac_platform.identity.models import Session as IdentitySession
from ac_platform.lead_desk import digest_push, leave, load
from ac_platform.lead_desk.models import Lead, LeadSite
from ac_platform.lead_desk.store import LeadDesk, Viewer
from ac_platform.tenancy.models import Organisation, OrganisationInvite, Tenant
from tests.database.conversation_harness import conversation_harness
from tests.database.test_new_company_postgresql import (
    HOST,
    MINE,
    START,
    TESTS,
    World,
    world,
)
from tests.database.test_new_company_postgresql import website as website  # noqa: PLC0414

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def once(**more: Any) -> dict[str, Any]:
    return {"command_id": str(uuid4()), **more}


async def add(here: World, name: str, phone: str) -> None:
    await here.ask("POST", "/v1/lead-desk/leads", once(name=name, phone=phone), 201)


async def leads_of(here: World, tenant: UUID) -> dict[str, Lead]:
    async with here.sessions() as db:
        rows = await db.scalars(select(Lead).where(Lead.tenant_id == tenant))
        return {lead.name: lead for lead in rows}


async def change(here: World, tenant: UUID, name: str, **values: Any) -> None:
    async with here.sessions() as db, db.begin():
        await db.execute(
            update(Lead).where(Lead.tenant_id == tenant, Lead.name == name).values(**values)
        )


async def one(here: World, tenant: UUID) -> dict[str, Any]:
    listed = await here.ask("GET", MINE)
    found: dict[str, Any] = next(row for row in listed["companies"] if row["id"] == str(tenant))
    return found


def test_a_test_that_becomes_real_asks_once_about_its_people(postgres_harness: Any) -> None:
    async def exercise() -> None:
        async with world(postgres_harness) as here:
            tenant = await here.make("Zeal Interiors", test=True)
            await add(here, "Fictional One", "98760 84011")
            await add(here, "Fictional Two", "98760 84012")
            await add(here, "Fictional Three", "98760 84013")
            await here.ask("POST", f"{TESTS}/leads", once())
            await change(here, tenant, "Fictional Two", archived_at=datetime.now(UTC))
            await change(here, tenant, "Fictional Three", binned_at=datetime.now(UTC))
            assert (await one(here, tenant))["people"] == 2  # not the Bin's, nor the made-up
            async with here.sessions() as db:
                assert await db.get(OrganisationTrialClaim, here.person_id) is None

            body = {"test": False, "people_real": True}
            now = await here.ask("PUT", f"{MINE}/{tenant}/test", body)
            assert now["companies"][0]["test"] is False
            leads = await leads_of(here, tenant)
            assert {name for name, lead in leads.items() if not lead.test_data} == {
                "Fictional One",
                "Fictional Two",
                "Fictional Three",
            }
            assert leads["Fictional Two"].archived_at and leads["Fictional Three"].binned_at
            assert leads["Fictional One"].revision > 1
            view = await here.ask("GET", TESTS)
            assert (view["total"], view["others"]) == (3, 0)
            # It is a new real company now, so it has a new company's trial, once.
            async with here.sessions() as db:
                claim = await db.get(OrganisationTrialClaim, here.person_id)
                assert claim is not None and claim.tenant_id == tenant
            await here.ask("PUT", f"{MINE}/{tenant}/test", {"test": True})
            await here.ask("PUT", f"{MINE}/{tenant}/test", {"test": False})

            second = await here.make("Zeal Studio", test=True)
            await here.ask("PUT", f"{MINE}/{second}/test", {"test": False})
            async with here.sessions() as db:
                claim = await db.get(OrganisationTrialClaim, here.person_id)
                assert claim is not None and claim.tenant_id == tenant

    asyncio.run(exercise())


def test_a_second_owners_other_answer_is_not_lost_without_a_word(postgres_harness: Any) -> None:
    async def exercise() -> None:
        async with world(postgres_harness) as here:
            tenant = await here.make("Zeal Interiors", test=True)
            await add(here, "Fictional One", "98760 84011")
            await here.ask("PUT", f"{MINE}/{tenant}/test", {"test": False})
            late = await here.client.put(
                f"{MINE}/{tenant}/test", json={"test": False, "people_real": True}
            )
            assert late.status_code == 409 and "before you" in late.text
            assert (await leads_of(here, tenant))["Fictional One"].test_data

            # The same Yes twice is one Yes.
            second = await here.make("Zeal Studio", test=True)
            await add(here, "Fictional Two", "98760 84012")
            for _ in range(2):
                yes = {"test": False, "people_real": True}
                await here.ask("PUT", f"{MINE}/{second}/test", yes)
            assert not (await leads_of(here, second))["Fictional Two"].test_data

    asyncio.run(exercise())


def test_people_go_with_the_tests_only_after_they_were_shown(postgres_harness: Any) -> None:
    async def exercise() -> None:
        async with world(postgres_harness) as here:
            tenant = await here.make("Zeal Interiors", test=True)
            await add(here, "Fictional One", "98760 84011")
            await add(here, "Fictional Two", "98760 84012")
            await change(here, tenant, "Fictional Two", source="meta")
            await here.ask("POST", f"{TESTS}/leads", once())
            await here.ask("PUT", f"{MINE}/{tenant}/test", {"test": False})
            view = await here.ask("GET", TESTS)
            assert (view["total"], view["others"]) == (5, 2)
            assert {(kind["label"], kind["count"]) for kind in view["kinds"]} == {
                ("Added by hand", 1),
                ("Meta lead form", 1),
            }

            # Without a word about them only the made-up ones go.
            left = await here.ask("POST", f"{TESTS}/clear", once())
            assert (left["total"], left["others"], left["cleared"]) == (2, 2, 3)
            await here.ask("POST", f"{TESTS}/clear", once(others=1), 409)
            everything = once(others=2)
            gone = await here.ask("POST", f"{TESTS}/clear", everything)
            assert (gone["total"], gone["cleared"]) == (0, 5)
            # The same tap again changes nothing and is no error.
            assert await here.ask("POST", f"{TESTS}/clear", everything) == gone

            # One of them turns out to be a person: it still comes back with the rest.
            lead = (await leads_of(here, tenant))["Fictional One"]
            path = f"{TESTS}/leads/{lead.id}"
            assert await here.ask("PUT", path, once(test=False)) == {"test": False}
            await here.ask("POST", f"{TESTS}/back", once())
            leads = await leads_of(here, tenant)
            assert all(lead.archived_at is None for lead in leads.values())
            assert leads["Fictional One"].test_data is False

            # Tests says which company it means: from another one nothing is changed.
            other = await here.make("Zeal Studio")
            mine = {"x-lead-desk-sender": f"{here.person_id}:{tenant}"}
            await here.ask("POST", f"{TESTS}/leads", once(), 425, **mine)
            await here.ask("POST", f"{TESTS}/clear", once(others=5), 425, **mine)
            assert await leads_of(here, other) == {}

    asyncio.run(exercise())


async def _stale(here: World) -> None:
    async with here.sessions() as db, db.begin():
        await db.execute(
            update(IdentitySession)
            .where(IdentitySession.id == here.session_id)
            .values(created_at=datetime.now(UTC) - timedelta(hours=5))
        )


async def _marked_later(here: World) -> UUID:
    tenant = await here.make("Kaveri Classes")
    await here.ask("PUT", f"{MINE}/{tenant}/test", {"test": True})
    return tenant


async def _real_lead_in_the_bin(here: World) -> UUID:
    tenant = await here.make("Kaveri Classes", test=True)
    await add(here, "Fictional One", "98760 84011")
    await change(here, tenant, "Fictional One", test_data=False, binned_at=datetime.now(UTC))
    return tenant


async def _somebody_from_an_advert(here: World) -> UUID:
    tenant = await here.make("Kaveri Classes", test=True)
    await add(here, "Fictional One", "98760 84011")
    await change(here, tenant, "Fictional One", source="meta")
    return tenant


async def _another_person(here: World) -> UUID:
    tenant = await here.make("Kaveri Classes", test=True)
    await here.add_member(tenant, "member")
    return tenant


async def _an_invitation(here: World) -> UUID:
    tenant = await here.make("Kaveri Classes", test=True)
    async with here.sessions() as db, db.begin():
        db.add(
            OrganisationInvite(
                tenant_id=tenant,
                email_normalized="asha@example.test",
                role="member",
                status="pending",
                invited_by_person_id=here.person_id,
                command_id=uuid4(),
            )
        )
    return tenant


async def _a_website(here: World) -> UUID:
    tenant = await here.make("Kaveri Classes", test=True)
    async with here.sessions() as db, db.begin():
        now = datetime.now(UTC)
        db.add(
            LeadSite(
                id=uuid4(),
                tenant_id=tenant,
                host="kaveri.example",
                label="Kaveri",
                status="removed",
                added="person",
                leads=0,
                created_at=now,
                updated_at=now,
            )
        )
    return tenant


@pytest.mark.parametrize(
    "holds",
    [
        _marked_later,
        _real_lead_in_the_bin,
        _somebody_from_an_advert,
        _another_person,
        _an_invitation,
        _a_website,
    ],
)
def test_every_company_but_an_empty_test_goes_by_its_name(
    postgres_harness: Any, holds: Any
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness) as here:
            tenant = await holds(here)
            assert (await one(here, tenant))["clears"] is False
            await _stale(here)
            after = await here.ask("POST", f"{MINE}/clear-tests")
            assert after["closed"] == []
            await here.ask("POST", f"{MINE}/{tenant}/close", {"confirm": "Kaveri Classes"}, 403)

    asyncio.run(exercise())


def test_nothing_of_a_guessed_page_is_kept_before_the_answer(
    postgres_harness: Any, website: dict[str, str | None]
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness) as here:
            tenant = await here.make("neelmoti homes")
            website["neelmotihomes.com"] = None
            assert (await here.ask("POST", f"{START}/find", {}))["guessed"]

            async def held() -> tuple[str, Any, int]:
                async with here.sessions() as db:
                    company = await db.get(Tenant, tenant)
                    organisation = await db.get(Organisation, tenant)
                    own = await founders_brain.own(db, tenant, private=True)
                    assert company is not None and organisation is not None
                    return company.name, organisation.details, len(own)

            before = await held()
            await here.ask("POST", f"{START}/keep", {}, 409)
            assert await held() == before and before[0] == "neelmoti homes" and before[2] == 0
            assert (await here.ask("GET", START))["step"] == "found"
            await here.ask("POST", f"{START}/ours", {})
            assert (await here.ask("POST", f"{START}/keep", {}))["step"] == "brain"
            assert (await held())[1]["website"] == HOST

    asyncio.run(exercise())


def test_test_leads_are_nobodys_load(postgres_harness: Any) -> None:
    async def exercise() -> None:
        async with world(postgres_harness) as here:
            tenant = await here.make("Tara Clinics")
            await add(here, "Fictional One", "98760 84011")

            async def numbers() -> Any:
                async with here.sessions() as db:
                    viewer = Viewer(
                        person_id=here.person_id, tenant_id=tenant, role="owner", name="Asha"
                    )
                    desk = LeadDesk(db, viewer)
                    home = await desk.desk()
                    return (
                        await digest_push.counts(desk),
                        (await load.seller_loads(desk)).model_dump(exclude={"generated_at"}),
                        [rep.state.open_leads for rep in await desk._reps()],
                        (await desk.alert_summary()).title,
                        home.team_pool,
                        [row.model_dump(exclude={"generated_at"}) for row in await _leave(desk)],
                    )

            before = await numbers()
            await here.ask("POST", f"{TESTS}/leads", once())
            assert len(await leads_of(here, tenant)) == 4
            assert await numbers() == before

    asyncio.run(exercise())


async def _leave(desk: LeadDesk) -> list[Any]:
    found = await leave.read(desk)
    return list(found.people)
