"""Company routes for account, company and API sessions in both workspace modes (PostgreSQL)."""

from __future__ import annotations

from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import Engine, update

from ac_platform.identity.models import Person
from ac_platform.identity.models import Session as IdentitySession
from ac_platform.integrations import keys
from ac_platform.integrations.scopes import SCOPES
from ac_platform.organisations.service import OrganisationService
from ac_platform.tenancy.models import Membership, Organisation, Tenant
from tests.database.company_access_fixtures import (
    MARK,
    Asked,
    Known,
    fill_tables,
    install_sales_xray,
    no_network,
    rows_of,
)
from tests.database.conversation_harness import conversation_harness
from tests.database.test_coaching_postgresql import draft_for
from tests.database.test_conversation_account_library_postgresql import _session
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_conversation_submission_http_postgresql import (
    ORIGIN,
    PREFIX,
    _headers,
    _setup,
    _wav_one_second_48k,
)

ROOT = Path(__file__).resolve().parents[2]
MARKED_PHONE = "Android SalesXrayApp/2.0.0 SalesXrayCompany/1"
OLD_PHONE = "Android SalesXrayApp/1.0.218"
# These answer everybody the same for an id they don't know: nothing, zeros or "not shared".
NEUTRAL = {
    "GET /v1/api/calls/{call_id}/facts",
    "GET /v1/lead-desk/calling/leads/{lead_id}",
    "GET /v1/lead-desk/calls/{submission_id}/lead",
    "GET /v1/lead-desk/email/unsubscribe/{token}",
    "GET /v1/me/coaching/people/{person_id}",
    "GET /v1/organisation/invites/{invite_id}/membership",
    "GET /v1/organisation/members/{person_id}/activity",
}
SHARED = ("lead_", "call_", "conversation_", "integration_", "partner_", "sales_xray_", "bug_")
OTHERS = ("notifications", "coaching", "app_", "practice_", "organisation", "pulse", "companion_")


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def key() -> dict[str, str]:
    return {"Idempotency-Key": str(uuid4())}


@dataclass
class Companies:
    setup: Any
    inside: UUID
    outside: UUID
    people: dict[str, tuple[Any, str]]
    known: Known

    def client(
        self, who: str | None, *, agent: str = "Browser", staff: bool = False
    ) -> httpx.AsyncClient:
        base = str(self.setup.settings.admin_app_url).rstrip("/") if staff else ORIGIN
        name = self.setup.settings.session_cookie_name
        return httpx.AsyncClient(
            transport=httpx.ASGITransport(app=self.setup.app, raise_app_exceptions=False),
            base_url=base,
            headers={"Origin": base, "User-Agent": agent},
            cookies={name: self.people[who][1]} if who else None,
        )

    async def api_key(self, who: str, tenant: UUID) -> str:
        async with self.setup.sessions() as db, db.begin():
            made = await db.run_sync(
                lambda sync: keys.create(
                    sync.connection(),
                    tenant_id=tenant,
                    person_id=self.people[who][0].person_id,
                    name="Companies",
                    scopes=[scope for scope in SCOPES if scope != "calls:write"],
                    expires_days=None,
                    environment="test",
                    now=datetime.now(UTC),
                )
            )
        return made[0]

    async def company_login(self, who: str) -> None:
        """A login the outside company gives ``who``, signed in on a phone."""
        async with self.client("owner elsewhere") as owner:
            given = await owner.post(
                "/v1/organisation/company-logins",
                json={"action": "create", "person_id": str(self.people[who][0].person_id)},
                headers=key(),
            )
            assert given.status_code == 200, given.text
        async with self.client(None, agent=MARKED_PHONE) as phone:
            entered = await phone.post(
                "/v1/auth/password/login",
                json={
                    "email": given.json()["login"],
                    "password": given.json()["start_password"],
                    "new_password": "one-of-my-own-2027",
                },
            )
            assert entered.status_code == 200, entered.text
            token = next(iter(phone.cookies.jar)).value
        assert token
        self.people["company login"] = (self.people[who][0], token)

    async def rows(self) -> dict[str, list[dict[str, Any]]]:
        async with self.setup.sessions() as db:
            return await rows_of(db, self.inside)


@asynccontextmanager
async def companies(
    postgres: Any, tmp_path: Path, monkeypatch: Any, *, on: bool
) -> AsyncIterator[Companies]:
    monkeypatch.setenv("AC_NATIVE_API_ENABLED", "1")
    no_network(monkeypatch)
    # Seats are another test's business.
    monkeypatch.setattr(OrganisationService, "_ensure_seat_available", _a_seat)
    setup = await _setup(postgres, tmp_path, company_workspace=True, companies_only=on)
    try:
        install_sales_xray(setup)
        inside, outside, sample = UUID(str(setup.state.tenant_id)), uuid4(), uuid4()
        async with setup.sessions() as db, db.begin():
            for tenant in (outside, sample):
                db.add(Tenant(id=tenant, slug=tenant.hex, name="Another company"))
            await db.flush()
            for tenant in (inside, outside, sample):
                db.add(
                    Organisation(
                        tenant_id=tenant,
                        creation_command_id=uuid4(),
                        domain_verification_token=uuid4().hex * 2,
                    )
                )
            await db.execute(update(Tenant).where(Tenant.id == inside).values(name=MARK))
            await db.execute(
                update(Membership)
                .where(Membership.person_id == setup.state.person_id)
                .values(role="owner")
            )
        people = {"owner": (setup.state, setup.token)}
        for who, tenant, role in (
            ("seller", inside, "member"),
            ("membership change", inside, "admin"),
            ("owner elsewhere", outside, "owner"),
            ("seller elsewhere", outside, "member"),
            ("in both", outside, "admin"),
            ("sample administrator", sample, "admin"),
        ):
            person = await seed(setup.engine, tenant_id=tenant, role=role)
            people[who] = (person, await _session(setup, person))
        async with setup.sessions() as db, db.begin():
            for who in ("owner", "seller"):
                await db.execute(
                    update(Person)
                    .where(Person.id == people[who][0].person_id)
                    .values(display_name=f"{MARK} {who}")
                )
            db.add(
                Membership(
                    tenant_id=inside, person_id=people["in both"][0].person_id, role="member"
                )
            )
        here = Companies(setup, inside, outside, people, Known(people["seller"][0].person_id))
        await furnish(here)
        yield here
    finally:
        await setup.engine.dispose()


async def _a_seat(*_: Any, **__: Any) -> None:
    return None


async def furnish(here: Companies) -> None:
    """A lead, its work, a call with its report, then a row in every table that allows one."""
    async with here.client("seller") as seller:
        audio, submission = _wav_one_second_48k(), uuid4()
        sent = await seller.put(
            f"{PREFIX}/submissions/{submission}/source",
            content=audio,
            headers=await _headers(seller, audio),
        )
        assert sent.status_code == 202, sent.text
        await draft_for(here.setup, submission, line=f"{MARK}: the buyer asks about the price.")
        for number in (31, 32):
            lead = await seller.post(
                "/v1/lead-desk/leads",
                json={
                    "command_id": str(uuid4()),
                    "name": f"{MARK} lead",
                    "phone": f"+9198000000{number}",
                },
            )
            assert lead.status_code == 201, lead.text
        noted = await seller.post(
            f"/v1/lead-desk/leads/{lead.json()['lead']['lead_id']}/notes",
            json={"command_id": str(uuid4()), "note": f"{MARK} note"},
        )
        assert noted.status_code < 500
    await fill_tables(
        here.setup.sessions, here.inside, here.people["seller"][0].person_id, SHARED + OTHERS
    )
    here.known.learn(await here.rows())


def refused(codes: set[int]) -> bool:
    return bool(codes) and codes <= {401, 403, 404, 405, 415, 422, 425}


@pytest.mark.parametrize("on", [False, True], ids=["setting off", "setting on"])
@pytest.mark.parametrize(
    "who", ["owner elsewhere", "membership change", "in both", "company login"]
)
def test_company_routes_follow_the_selected_membership(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, who: str, on: bool
) -> None:
    async def exercise() -> None:
        async with companies(postgres_harness, tmp_path, monkeypatch, on=on) as here:
            agent = "Browser"
            if who == "membership change":
                secret = await here.api_key(who, here.inside)
                async with here.client("owner") as owner:
                    member_id = here.people[who][0].person_id
                    result = await owner.delete(
                        f"/v1/organisation/members/{member_id}", headers=key()
                    )
                    assert result.status_code == 204, result.text
            elif who == "company login":
                await here.company_login("in both")
                secret, agent = "", MARKED_PHONE
            else:
                secret = await here.api_key("owner elsewhere", here.outside)
                agent = OLD_PHONE if who == "in both" else agent
            before = await here.rows()
            names = {str(here.inside), *(str(here.people[p][0].person_id) for p in ("owner",))}
            asked = Asked(here.setup.app, here.known, names)
            for staff in (False, True):
                async with here.client(who, agent=agent, staff=staff) as client:
                    await asked.everything(client, staff=staff, api=False)
            if secret:
                async with here.client(None) as client:
                    client.headers["Authorization"] = f"Bearer {secret}"
                    await asked.everything(client, staff=False, api=True)
            expected = set()
            if who == "in both":
                # They may see that the company is theirs too, and how many leads wait there.
                expected = {
                    "GET /v1/me/workspaces -> 200",
                    "GET /v1/me/sales-xray-workspaces -> 200",
                    "GET /v1/me/sales-xray-workspaces/leads -> 200",
                    "GET /v1/organisation/invites/{invite_id}/membership -> 200",
                }
            assert set(asked.matches) <= expected
            assert set(asked.opened) <= NEUTRAL
            assert asked.entered == []
            assert await here.rows() == before
            # Cover the full route inventory.
            assert len(asked.codes) > 600

    run(exercise())


def test_company_routes_for_sellers_and_owners(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Confirm the same requests return the expected sample data for members."""

    async def exercise() -> None:
        async with companies(postgres_harness, tmp_path, monkeypatch, on=False) as here:
            opened, shown = set[str](), set[str]()
            outsider = Asked(here.setup.app, here.known, set())
            async with here.client("owner elsewhere") as client:
                await outsider.everything(client, staff=False, api=False)
            # Check the seller before the owner updates the team.
            for who in ("seller", "owner"):
                insider = Asked(here.setup.app, here.known, set())
                async with here.client(who) as client:
                    await insider.everything(client, staff=False, api=False)
                opened |= {
                    route
                    for route, codes in insider.codes.items()
                    if "{" in route and any(code < 300 or code == 409 for code in codes)
                }
                shown |= {*insider.matches, *insider.opened}
            proved = {route for route in opened if refused(outsider.codes.get(route, set()))}
            assert len(proved) > 55
            # Check the sample data on the main routes.
            assert {
                "GET /v1/lead-desk/leads -> 200",
                "GET /v1/lead-desk/leads/{lead_id} -> 200",
                "GET /v1/lead-desk/activity -> 200",
                "GET /v1/organisation/members -> 200",
                "GET /v1/organisation/activity -> 200",
                "GET /v1/conversation/acquisition/submissions -> 200",
                "GET /v1/conversation/acquisition/submissions/{submission_id}/report -> 200",
                "GET /v1/conversation/acquisition/submissions/{submission_id}/transcript",
                "GET /v1/conversation/acquisition/submissions/{submission_id}/source",
                "GET /v1/sales-xray/integrations -> 200",
            } <= shown
            assert outsider.matches == []

    run(exercise())


@pytest.mark.parametrize("on", [False, True], ids=["setting off", "setting on"])
def test_sample_administrator_opens_the_sample_company(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, on: bool
) -> None:
    async def exercise() -> None:
        async with companies(postgres_harness, tmp_path, monkeypatch, on=on) as here:
            person, _ = here.people["sample administrator"]
            async with here.client("sample administrator", agent=MARKED_PHONE) as phone:
                listed = (await phone.get("/v1/me/sales-xray-workspaces")).json()
                assert [item["name"] for item in listed["workspaces"]] == ["Another company"]
                for tenant in (here.inside, here.outside):
                    chosen = await phone.post("/v1/context", json={"tenant_id": str(tenant)})
                    assert chosen.status_code == 403
                before = await here.rows()
                asked = Asked(here.setup.app, here.known, {str(here.inside)})
                await asked.everything(phone, staff=False, api=False)
                assert asked.matches == [] and asked.entered == []
                assert set(asked.opened) <= NEUTRAL
                assert await here.rows() == before
            async with here.setup.sessions() as db:
                kept = await db.get(IdentitySession, person.session_id)
                assert kept is not None and kept.selected_tenant_id not in (
                    here.inside,
                    here.outside,
                )

    run(exercise())
