"""A new company from its name to its brain, tests kept apart, and deleting with a way back.

Over HTTP on PostgreSQL, one signed-in owner. Made-up company and people; the website is a
fixture and nothing leaves the machine.
"""

from __future__ import annotations

import asyncio
import secrets
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from hmac import digest
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import Engine, func, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from ac_platform.application.settings import Settings
from ac_platform.ask_dipak.founders_brain_http import install_founders_brain_http
from ac_platform.audit.models import AuditEvent
from ac_platform.billing.models import OrganisationTrialClaim
from ac_platform.http.auth import install_identity_http
from ac_platform.http.organisation import install_organisation_http
from ac_platform.http.problem import register_problem_handlers
from ac_platform.http.routes import RouteContext, lead_desk_tests, my_companies
from ac_platform.identity.models import Session as IdentitySession
from ac_platform.lead_desk import company_marks as marks
from ac_platform.lead_desk import website_check
from ac_platform.lead_desk.company_profile.http import install_company_profile_http
from ac_platform.lead_desk.company_start.http import install_company_start_http
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.http import install_lead_desk_http
from ac_platform.lead_desk.models import Lead, LeadDeskSettings
from ac_platform.organisations import closing
from ac_platform.organisations.workspace_kinds import classify_workspaces
from ac_platform.outbox.models import OutboxEvent
from ac_platform.tenancy.models import Membership, Organisation, Tenant
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import seed

ROOT = Path(__file__).resolve().parents[2]
ORIGIN = "https://salesxray.example.test"
START = "/v1/lead-desk/company-start"
TESTS = "/v1/lead-desk/tests"
MINE = "/v1/me/companies"
HOST = "neelmotihomes.in"
PAGE = """<title>Neelmoti Homes | Pune</title>
<meta name="description" content="We build flats in Baner and Wakad.">
<a href="tel:+919876084001">Call us</a> <a href="/contact">Contact</a>"""
CONTACT = """<title>Contact</title><script type="application/ld+json">{"@type":
"LocalBusiness", "name": "Neelmoti Homes", "address": "4 Baner Road, Pune 411045",
"openingHours": "Mo-Sa 10:00-19:00"}</script>"""


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


@pytest.fixture
def website(monkeypatch: pytest.MonkeyPatch) -> dict[str, str | None]:
    pages: dict[str, str | None] = {HOST: PAGE, f"https://{HOST}/contact": CONTACT}

    async def open_page(address: str, **_: Any) -> tuple[str, website_check.Page | None]:
        host = website_check.normalise_host(address)
        if host is None:
            raise DeskError(422, "Type the website's address, like yourbusiness.com.")
        html = pages.get(address, pages.get(host) if "/" not in address else None)
        return host, website_check.Page(html, ()) if html is not None else None

    monkeypatch.setattr(website_check, "open_page", open_page)
    return pages


@dataclass
class World:
    client: httpx.AsyncClient
    sessions: Any
    settings: Settings
    engine: Any
    person_id: UUID
    session_id: UUID
    token: str

    async def ask(
        self, method: str, path: str, body: Any = None, status: int = 200, **headers: str
    ) -> Any:
        said = await self.client.request(method, path, json=body, headers=headers)
        assert said.status_code == status, f"{method} {path}: {said.text}"
        return said.json()

    async def make(self, name: str, **extra: Any) -> UUID:
        made = await self.ask(
            "POST",
            "/v1/organisation",
            {"name": name, **extra},
            201,
            **{"Idempotency-Key": str(uuid4())},
        )
        await self.open(UUID(made["tenant_id"]))
        return UUID(made["tenant_id"])

    async def open(self, tenant: UUID, status: int = 200) -> None:
        await self.ask("POST", "/v1/context", {"tenant_id": str(tenant)}, status)

    async def add_member(self, tenant: UUID, role: str) -> tuple[UUID, str]:
        other = await seed(self.engine)
        async with self.sessions() as db, db.begin():
            db.add(
                Membership(tenant_id=tenant, person_id=other.person_id, role=role, status="active")
            )
            token = uuid4().hex + uuid4().hex[:11]
            await db.execute(
                update(IdentitySession)
                .where(IdentitySession.id == other.session_id)
                .values(token_hash=self.hashed(token))
            )
        return other.person_id, token

    def hashed(self, token: str) -> bytes:
        return digest(
            self.settings.session_token_pepper.get_secret_value().encode(), token.encode(), sha256
        )

    def be(self, token: str) -> None:
        self.client.headers["Cookie"] = f"{self.settings.session_cookie_name}={token}"


@asynccontextmanager
async def world(harness: Any) -> AsyncIterator[World]:
    engine = create_async_engine(harness.url)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    try:
        owner = await seed(engine)
        settings = Settings(
            _env_file=None,
            environment="test",
            public_learner_tenant_id=owner.tenant_id,
            operations_tenant_id=uuid4(),
            sales_xray_app_url=ORIGIN,
            public_app_url="https://learner.example.test",
        )
        app = FastAPI()
        register_problem_handlers(app)
        require_actor = install_identity_http(app, settings=settings, sessions=sessions)
        install_organisation_http(app, settings=settings, require_actor=require_actor)
        ctx = RouteContext(settings, require_actor, sessions)
        install_lead_desk_http(app, ctx)
        install_company_profile_http(app, ctx)
        install_company_start_http(app, ctx)
        install_founders_brain_http(app, ctx)
        lead_desk_tests.install(app, ctx)
        my_companies.install(app, ctx)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url=ORIGIN, headers={"Origin": ORIGIN}
        ) as client:
            here = World(
                client,
                sessions,
                settings,
                engine,
                owner.person_id,
                owner.session_id,
                secrets.token_hex(24),
            )
            async with sessions() as db, db.begin():
                await db.execute(
                    update(IdentitySession)
                    .where(IdentitySession.id == owner.session_id)
                    .values(token_hash=here.hashed(here.token), created_at=datetime.now(UTC))
                )
            here.be(here.token)
            yield here
    finally:
        await engine.dispose()


def test_one_way_from_a_website_to_the_brain(
    postgres_harness: Any, website: dict[str, str | None]
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness) as here:
            tenant = await here.make("Neelmoti")
            begun = await here.ask("GET", START)
            assert (begun["step"], begun["reached"], begun["facts"]) == ("found", None, [])
            card = await here.ask("GET", "/v1/lead-desk/company-profile/card")
            assert (card["show"], card["ask"]) == (True, "Finish setting up your company")

            found = await here.ask("POST", f"{START}/find", {"address": HOST})
            said = {one["id"]: one["value"] for one in found["facts"]}
            assert said["name"] == "Neelmoti Homes"
            assert said["phone"] == "+91 98760 84001"
            assert found["reached"] and found["more"] and not found["guessed"]
            await here.ask("PUT", f"{START}/facts/about", {"value": "We build flats in Baner"})
            await here.ask("PUT", f"{START}/facts/phone", {"kept": False})
            found = await here.ask("POST", f"{START}/find/more", {})
            said = {one["id"]: one for one in found["facts"]}
            # The second page adds; what the owner corrected or left out stays.
            assert said["address"]["value"] == "4 Baner Road, Pune 411045"
            assert said["about"]["value"] == "We build flats in Baner"
            assert said["about"]["source"] == "you"
            assert said["phone"]["kept"] is False
            assert found["more"] is False
            # Left and come back: the same page.
            assert await here.ask("GET", START) == found

            kept = await here.ask("POST", f"{START}/keep", {})
            assert kept["step"] == "brain" and kept["brain_on"]
            assert [one["id"] for one in kept["questions"]] == ["q023", "q047", "q004"]
            assert kept["knows"] == 3  # about, address, hours; the phone was left out
            again = await here.ask("POST", f"{START}/keep", {})
            assert again["knows"] == 3
            async with here.sessions() as db:
                company = await db.get(Tenant, tenant)
                details = (await db.get(Organisation, tenant)).details
                config = (await db.get(LeadDeskSettings, tenant)).config
            assert company.name == "Neelmoti Homes"
            assert (details["city"], details["website"]) == ("Pune", HOST)
            assert config["ai_training"]["website"]["found"]["description"].startswith("We build")
            profile = await here.ask("GET", "/v1/lead-desk/company-profile")
            assert profile["next"] != "sells"  # flats: property, said by the page itself

            brain = "/v1/sales-xray/founders-brain"
            await here.ask("PUT", f"{brain}/answers/q023", {"text": "Young families"})
            after = await here.ask("GET", START)
            assert [one["id"] for one in after["questions"]] == ["q047", "q004"]
            assert after["knows"] == 4
            assert (await here.ask("POST", f"{START}/step", {"step": "leads"}))["step"] == "leads"
            card = await here.ask("GET", "/v1/lead-desk/company-profile/card")
            assert card["ask"] != "Finish setting up your company"

            # A member reads and changes none of it.
            _, token = await here.add_member(tenant, "member")
            here.be(token)
            await here.open(tenant)
            await here.ask("GET", START, status=403)
            await here.ask("POST", f"{START}/find", {"address": HOST}, 403)

    asyncio.run(exercise())


def test_a_name_alone_a_guess_and_a_closed_website(
    postgres_harness: Any, website: dict[str, str | None]
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness) as here:
            await here.make("Tara Clinics")
            nothing = await here.ask("POST", f"{START}/find", {})
            assert (nothing["reached"], nothing["host"], nothing["facts"]) == (False, None, [])
            typed = await here.ask("PUT", f"{START}/facts/about", {"value": "Dental care"})
            assert typed["facts"][0]["source"] == "you"
            shut = await here.ask("POST", f"{START}/find", {"address": "tara.example.in"})
            assert (shut["host"], shut["reached"]) == ("tara.example.in", False)
            assert shut["facts"] == typed["facts"]
            await here.ask("POST", f"{START}/find", {"address": "not a site"}, 422)
            await here.ask("PUT", f"{START}/facts/name", {"value": "x"}, 422)
            await here.ask("PUT", f"{START}/facts/price", {"value": "x"}, 422)
            assert (await here.ask("POST", f"{START}/keep", {}))["step"] == "brain"

            await here.make("Neelmoti Homes")
            website["neelmotihomes.com"] = None
            guessed = await here.ask("POST", f"{START}/find", {})
            assert guessed["guessed"] and guessed["host"] == HOST
            no = await here.ask("POST", f"{START}/not-ours", {})
            assert (no["facts"], no["host"], no["guessed"]) == ([], None, False)
            await here.ask("POST", f"{START}/find", {})
            assert (await here.ask("POST", f"{START}/ours", {}))["guessed"] is False

    asyncio.run(exercise())


def test_tests_are_kept_apart_and_come_back(postgres_harness: Any) -> None:
    async def exercise() -> None:
        async with world(postgres_harness) as here:
            trial = await here.make("Sagar Solar trial run", test=True)
            real = await here.make("Sagar Solar")
            async with here.sessions() as db:
                claim = await db.get(OrganisationTrialClaim, here.person_id)
                kinds = await classify_workspaces(
                    db, operations_tenant_id=None, personal_tenant_id=None, tenant_ids=[trial, real]
                )
            assert claim is not None and claim.tenant_id == real  # the test used no trial
            assert (kinds[trial].kind, kinds[real].kind) == ("sandbox", "customer")
            listed = await here.ask("GET", MINE)
            assert {one["name"]: one["test"] for one in listed["companies"]} == {
                "Sagar Solar trial run": True,
                "Sagar Solar": False,
            }

            async def add(name: str) -> dict[str, Any]:
                body = {"command_id": str(uuid4()), "name": name, "phone": "98760 84001"}
                found: dict[str, Any] = await here.ask("POST", "/v1/lead-desk/leads", body, 201)
                return found

            await add("Fictional Real")
            made = {"command_id": str(uuid4())}
            assert (await here.ask("POST", f"{TESTS}/leads", made))["total"] == 3
            assert (await here.ask("POST", f"{TESTS}/leads", made))["total"] == 3
            view = await here.ask("GET", TESTS)
            assert view["company_is_test"] is False and view["cleared"] == 0
            async with here.sessions() as db:
                rows = (await db.scalars(select(Lead).where(Lead.tenant_id == real))).all()
            tests = [lead for lead in rows if lead.test_data]
            assert len(rows) == 4 and len(tests) == 3
            assert all(lead.phone is None and lead.email is None for lead in tests)
            one = view["leads"][0]["id"]
            body = {"command_id": str(uuid4()), "test": False}
            assert await here.ask("PUT", f"{TESTS}/leads/{one}", body) == {"test": False}
            assert (await here.ask("GET", TESTS))["total"] == 2
            await here.ask(
                "PUT", f"{TESTS}/leads/{one}", {"command_id": str(uuid4()), "test": True}
            )
            cleared = await here.ask("POST", f"{TESTS}/clear", {"command_id": str(uuid4())})
            assert (cleared["total"], cleared["cleared"]) == (0, 3)
            back = await here.ask("POST", f"{TESTS}/back", {"command_id": str(uuid4())})
            assert (back["total"], back["cleared"]) == (3, 0)

            # Every lead that comes into a test company is a test.
            await here.open(trial)
            await add("Fictional Try")
            assert (await here.ask("GET", TESTS))["company_is_test"] is True
            async with here.sessions() as db:
                lead = await db.scalar(select(Lead).where(Lead.tenant_id == trial))
                assert lead is not None and lead.test_data
            await here.ask(
                "PUT", f"{TESTS}/leads/{lead.id}", {"command_id": str(uuid4()), "test": False}, 409
            )
            # One tap: the test company goes, the real one stays; and it comes back.
            after = await here.ask("POST", f"{MINE}/clear-tests")
            assert [one["name"] for one in after["companies"]] == ["Sagar Solar"]
            assert [(one["name"], one["via"]) for one in after["closed"]] == [
                ("Sagar Solar trial run", "tests")
            ]
            await here.ask("GET", TESTS, status=403)  # it was the open one
            again = await here.ask("POST", f"{MINE}/{trial}/return")
            assert again["closed"] == [] and len(again["companies"]) == 2
            await here.open(trial)

            _, token = await here.add_member(real, "member")
            here.be(token)
            await here.open(real)
            await here.ask("GET", TESTS, status=403)
            await here.ask("PUT", f"{MINE}/{real}/test", {"test": True}, 403)

    asyncio.run(exercise())


def test_lost_ownership_cannot_turn_test_leads_real(
    postgres_harness: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness) as here:
            tenant = await here.make("Fictional Studio", test=True)
            await here.add_member(tenant, "owner")
            await here.make("Another Studio")
            is_open = marks.is_open

            async def transferred(db: Any, company: UUID) -> bool:
                if company == tenant:
                    await db.execute(
                        update(Membership)
                        .where(
                            Membership.tenant_id == tenant,
                            Membership.person_id == here.person_id,
                        )
                        .values(role="admin")
                    )
                return await is_open(db, company)

            monkeypatch.setattr(marks, "is_open", transferred)
            body = {"test": False, "people_real": True}
            await here.ask("PUT", f"{MINE}/{tenant}/test", body, 403)
            async with here.sessions() as db:
                assert await marks.is_test_company(db, tenant)

    asyncio.run(exercise())


@pytest.mark.parametrize("action", ["close", "return", "rename"])
def test_company_checks_the_owner_and_name_after_waiting(
    postgres_harness: Any, monkeypatch: pytest.MonkeyPatch, action: str
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness) as here:
            tenant = await here.make("Fictional Studio")
            await here.add_member(tenant, "owner")
            body = {"confirm": "Fictional Studio"}
            if action == "return":
                await here.ask("POST", f"{MINE}/{tenant}/close", body)
            locked = closing._locked

            async def changed(db: Any, company: UUID) -> Tenant:
                # Simulate a change between the initial check and acquiring the lock.
                if action == "rename":
                    await db.execute(
                        update(Tenant).where(Tenant.id == company).values(name="New Studio")
                    )
                else:
                    await db.execute(
                        update(Membership)
                        .where(
                            Membership.tenant_id == company, Membership.person_id == here.person_id
                        )
                        .values(role="admin")
                    )
                return await locked(db, company)

            monkeypatch.setattr(closing, "_locked", changed)
            if action == "return":
                await here.ask("POST", f"{MINE}/{tenant}/return", status=404)
            else:
                status = 422 if action == "rename" else 403
                await here.ask("POST", f"{MINE}/{tenant}/close", body, status)

    asyncio.run(exercise())


def test_a_company_is_deleted_and_taken_back(postgres_harness: Any) -> None:
    async def exercise() -> None:
        async with world(postgres_harness) as here:
            tenant = await here.make("Kaveri  Classes")
            other, other_token = await here.add_member(tenant, "owner")
            _, member_token = await here.add_member(tenant, "admin")
            goes = await here.ask("GET", f"{MINE}/{tenant}/closing")
            assert (goes["people"], goes["leads"], goes["days_back"]) == (3, 0, 30)
            assert goes["fresh_sign_in"] is True and goes["plan_renews"] is False
            assert len(goes["other_owners"]) == 1
            wrong = await here.ask("POST", f"{MINE}/{tenant}/close", {"confirm": "Kaveri"}, 422)
            assert "confirm" in str(wrong)
            here.be(member_token)
            await here.ask("GET", f"{MINE}/{tenant}/closing", status=403)
            await here.ask("POST", f"{MINE}/{tenant}/close", {"confirm": "Kaveri Classes"}, 403)
            here.be(here.token)

            # An old session signs in again first.
            async with here.sessions() as db, db.begin():
                await db.execute(
                    update(IdentitySession)
                    .where(IdentitySession.id == here.session_id)
                    .values(created_at=datetime.now(UTC) - timedelta(minutes=11))
                )
            await here.ask("POST", f"{MINE}/{tenant}/close", {"confirm": "Kaveri Classes"}, 403)
            async with here.sessions() as db, db.begin():
                await db.execute(
                    update(IdentitySession)
                    .where(IdentitySession.id == here.session_id)
                    .values(created_at=datetime.now(UTC))
                )
            done = await here.ask("POST", f"{MINE}/{tenant}/close", {"confirm": " kaveri classes "})
            assert done["companies"] == [] and done["closed"][0]["id"] == str(tenant)
            await here.ask("POST", "/v1/context", {"tenant_id": str(tenant)}, 403)
            async with here.sessions() as db:
                assert await marks.open_ones(db, {tenant}) == set()
                events = (
                    await db.scalars(
                        select(AuditEvent).where(
                            AuditEvent.tenant_id == tenant,
                            AuditEvent.action == "organisation.closed",
                        )
                    )
                ).all()
                mails = await db.scalar(
                    select(func.count())
                    .select_from(OutboxEvent)
                    .where(OutboxEvent.tenant_id == tenant)
                )
                people = await db.scalar(
                    select(func.count())
                    .select_from(Membership)
                    .where(Membership.tenant_id == tenant, Membership.status == "active")
                )
            assert len(events) == 1 and people == 3
            assert set(events[0].payload["owners_told"][str(tenant)]) == {
                str(here.person_id),
                str(other),
            }
            assert mails == 2

            # The other owner takes it back; an admin can't.
            here.be(member_token)
            await here.ask("POST", f"{MINE}/{tenant}/return", status=404)
            here.be(other_token)
            assert (await here.ask("POST", f"{MINE}/{tenant}/return"))["closed"] == []
            here.be(here.token)
            await here.open(tenant)

            # After the days are over nobody opens it here.
            await here.ask("POST", f"{MINE}/{tenant}/close", {"confirm": "Kaveri Classes"})
            async with here.sessions() as db, db.begin():
                row = await marks.settings_row(db, tenant)
                past = (datetime.now(UTC) - timedelta(days=1)).isoformat()
                row.config = {
                    **row.config,
                    marks.CLOSED: {**row.config[marks.CLOSED], "until": past},
                }
            assert (await here.ask("GET", MINE))["closed"] == []
            await here.ask("POST", f"{MINE}/{tenant}/return", status=409)

    asyncio.run(exercise())


def test_nobody_else_deletes_or_brings_back_a_company(postgres_harness: Any) -> None:
    """Whoever is not an owner of this very company changes nothing of it, and nothing in it
    is removed by deleting it."""

    async def exercise() -> None:
        async with world(postgres_harness) as here:
            tenant = await here.make("Tara Clinics")
            body = {"command_id": str(uuid4()), "name": "Fictional Real", "phone": "98760 84002"}
            await here.ask("POST", "/v1/lead-desk/leads", body, 201)
            _, seller = await here.add_member(tenant, "member")
            _, admin = await here.add_member(tenant, "admin")
            gone_id, gone = await here.add_member(tenant, "owner")
            async with here.sessions() as db, db.begin():
                await db.execute(
                    update(Membership)
                    .where(Membership.tenant_id == tenant, Membership.person_id == gone_id)
                    .values(status="inactive", ended_at=datetime.now(UTC))
                )

            async def held() -> tuple[str, int, int, int, Any]:
                async with here.sessions() as db:
                    company = await db.get(Tenant, tenant)
                    assert company is not None
                    row = await db.get(LeadDeskSettings, tenant)
                    counts = [
                        int(
                            await db.scalar(
                                select(func.count())
                                .select_from(table)
                                .where(table.tenant_id == tenant)
                            )
                            or 0
                        )
                        for table in (Lead, Membership, AuditEvent)
                    ]
                    mark = (row.config or {}).get(marks.CLOSED) if row else None
                    return company.status, counts[0], counts[1], counts[2], mark

            name = {"confirm": "Tara Clinics"}

            # An owner of another company, a seller, an admin, a former owner, and nobody at all.
            stranger = await seed(here.engine)
            other = uuid4().hex + uuid4().hex[:11]
            async with here.sessions() as db, db.begin():
                await db.execute(
                    update(IdentitySession)
                    .where(IdentitySession.id == stranger.session_id)
                    .values(token_hash=here.hashed(other))
                )
            here.be(other)
            theirs = await here.make("Aarav Finance", test=True)
            before = await held()
            for token in (other, seller, admin, gone):
                here.be(token)
                await here.ask("GET", f"{MINE}/{tenant}/closing", status=403)
                await here.ask("POST", f"{MINE}/{tenant}/close", name, 403)
                await here.ask("PUT", f"{MINE}/{tenant}/test", {"test": True}, 403)
                await here.ask("POST", f"{MINE}/{tenant}/return", status=404)
                listed = await here.ask("POST", f"{MINE}/clear-tests")
                assert str(tenant) not in [one["id"] for one in listed["closed"]]
            here.be("nobody")
            for method, way in (("GET", "closing"), ("POST", "close"), ("POST", "return")):
                await here.ask(method, f"{MINE}/{tenant}/{way}", name, 401)
            assert await held() == before and before[0] == "active" and before[4] is None

            # From another website the owner's own session closes nothing.
            here.be(here.token)
            await here.ask(
                "POST", f"{MINE}/{tenant}/close", name, 403, Origin="https://elsewhere.example"
            )
            assert await held() == before

            # Its owner deletes it: everything in it stays, and only an owner brings it back.
            await here.ask("POST", f"{MINE}/{tenant}/close", name)
            closed = await held()
            assert closed[0] == "suspended" and closed[1:3] == before[1:3]
            for token in (other, seller, admin, gone):
                here.be(token)
                assert str(tenant) not in str(await here.ask("GET", MINE))
                await here.ask("POST", f"{MINE}/{tenant}/return", status=404)
            assert (await held())[0] == "suspended"
            here.be(other)
            # The stranger's own test company went with their own clearing, not this one.
            back = await here.ask("POST", f"{MINE}/{theirs}/return")
            assert [one["name"] for one in back["companies"]] == ["Aarav Finance"]
            here.be(here.token)
            await here.ask("POST", f"{MINE}/{tenant}/return")
            after = await held()
            assert after[0] == "active" and after[1:3] == before[1:3] and after[4] is None

    asyncio.run(exercise())


def test_a_test_company_with_real_leads_goes_by_its_name_only(postgres_harness: Any) -> None:
    async def exercise() -> None:
        async with world(postgres_harness) as here:
            real = await here.make("Zeal Interiors")
            body = {"command_id": str(uuid4()), "name": "Fictional Real", "phone": "98760 84003"}
            await here.ask("POST", "/v1/lead-desk/leads", body, 201)
            trial = await here.make("Zeal trial run", test=True)
            marked = await here.ask("PUT", f"{MINE}/{real}/test", {"test": True})
            assert {one["name"]: (one["test"], one["clears"]) for one in marked["companies"]} == {
                "Zeal Interiors": (True, False),
                "Zeal trial run": (True, True),
            }
            after = await here.ask("POST", f"{MINE}/clear-tests")
            assert [one["id"] for one in after["companies"]] == [str(real)]
            assert [one["id"] for one in after["closed"]] == [str(trial)]
            done = await here.ask("POST", f"{MINE}/{real}/close", {"confirm": "Zeal Interiors"})
            assert done["companies"] == []

    asyncio.run(exercise())
