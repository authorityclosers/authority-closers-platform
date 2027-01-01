"""Phone access through real cookie, directory and membership transactions."""

import secrets
from datetime import UTC, datetime
from uuid import UUID, uuid4

import httpx
import pytest
from pydantic import AnyHttpUrl, ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from ac_platform.application.settings import CompanyAppLoginPolicy
from ac_platform.identity.company import company_platform, login_name
from ac_platform.identity.models import CompanyLogin, PasswordCredential, Person
from ac_platform.identity.password_auth import hash_password
from ac_platform.tenancy.models import Membership, Organisation, OrganisationDomainSetting, Tenant
from tests.unit.http.test_organisation import call
from tests.unit.http.test_organisation import state as org_state  # noqa: F401
from tests.unit.http.test_workspaces import workspace_state  # noqa: F401

ORIGIN = "https://salesxray.example.test"
MARK = " SalesXrayApp/2.0 SalesXrayCompany/1"


@pytest.fixture
def state(request):
    data = request.getfixturevalue("org_state")
    data.settings.sales_xray_app_url = AnyHttpUrl(ORIGIN)
    return data


def phone(state, device="Android"):
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=state.app),
        base_url=ORIGIN,
        headers={"origin": ORIGIN, "user-agent": device + MARK},
    )


async def manage(state, action, **body):
    return await call(
        state, "POST", "/company-logins", key=uuid4(), body={"action": action, **body}
    )


async def sign_in(client, login, password, new=None):
    data = {"email": login, "password": password}
    if new:
        data["new_password"] = new
    return await client.post("/v1/auth/password/login", json=data)


def test_platform_and_names():
    assert company_platform("Android" + MARK) == "android"
    assert company_platform("iPhone" + MARK) == "ios"
    assert company_platform("iPhone SalesXrayApp/1") is None
    assert company_platform("Android" + MARK + "0") is None
    assert login_name("  SALES.07  ") == "sales.07"
    for name in ("sa les", "sаles", "ｓales", "a..b", "sa\nles", "ßales", "sale@team"):
        with pytest.raises(ValueError):
            login_name(name)
    with pytest.raises(ValidationError):
        CompanyAppLoginPolicy.model_validate({"ios": "any"})


async def test_login_stays_in_one_company_and_is_revocable(state):
    member = str(state.member)
    second = uuid4()
    with Session(state.engine) as db, db.begin():
        db.add(Tenant(id=second, name="Second", slug="second"))
        db.flush()
        db.add(
            Organisation(
                tenant_id=second,
                creation_command_id=uuid4(),
                domain_verification_token=secrets.token_urlsafe(32),
            )
        )
        db.add(Membership(person_id=state.member, tenant_id=second, role="owner"))
    created = await manage(state, "create", person_id=member, login="Sales.07")
    assert created.status_code == 200
    assert "no-store" in created.headers["cache-control"]
    assert created.json()["person_id"] == member
    start = created.json()["start_password"]
    own = secrets.token_urlsafe(18)
    assert (await manage(state, "create", person_id=member)).status_code == 409
    assert "start_password" not in (await call(state, path="/company-logins")).text
    async with phone(state) as client:
        assert (await sign_in(client, " SALES.07 ", start)).status_code == 409
        assert not client.cookies
        assert (await sign_in(client, "sales.07", start, own)).status_code == 200
        assert (await sign_in(client, "sales.07", start)).status_code == 401
        client.headers["user-agent"] = "Browser"
        directory = (await client.get("/v1/me/workspaces")).json()
        assert directory["selected_tenant_id"] == str(state.tenant)
        assert [w["tenant_id"] for w in directory["workspaces"]] == [str(state.tenant)]
        assert (
            await client.post("/v1/context", json={"tenant_id": str(second)})
        ).status_code == 403
        assert (await client.get("/v1/organisation/company-logins")).status_code == 403
        assert (await client.get("/v1/organisation/billing")).status_code == 403
        reset = await manage(state, "reset", person_id=member)
        assert reset.status_code == 200
        assert (await client.get("/v1/context")).status_code == 401
        client.headers["user-agent"] = "Android" + MARK
        assert (await sign_in(client, "sales.07", own)).status_code == 401
        assert (
            await sign_in(client, "sales.07", reset.json()["start_password"], own)
        ).status_code == 200
        assert (await manage(state, "block", person_id=member)).status_code == 200
        assert (await client.get("/v1/context")).status_code == 401
        assert (await sign_in(client, "sales.07", own)).status_code == 401


async def test_new_seller_and_removal(state):
    issued = await manage(state, "create", display_name="Seller")
    assert issued.status_code == 200
    data = issued.json()
    own = secrets.token_urlsafe(18)
    async with phone(state) as client:
        assert (
            await sign_in(client, data["login"], data["start_password"], own)
        ).status_code == 200
        assert (await client.get("/v1/context")).status_code == 200
        result = await call(state, "DELETE", f"/members/{data['person_id']}", key=uuid4())
        assert result.status_code == 204
        assert (await client.get("/v1/context")).status_code == 401
    with Session(state.engine) as db:
        assert db.get(Person, UUID(data["person_id"])).email is None
        assert db.scalar(select(CompanyLogin)).blocked_at is not None


async def test_invitation_is_person_bound_and_opens_only_once(state):
    own = secrets.token_urlsafe(18)
    address = "invited@example.test"
    with Session(state.engine) as db, db.begin():
        person = Person(id=uuid4(), email=address, email_verified_at=datetime.now(UTC))
        db.add(person)
        db.flush()
        for who in (person.id, state.member):
            db.add(PasswordCredential(person_id=who, password_hash=hash_password(own)))
    reply = await call(
        state, "POST", "/members", key=uuid4(), body={"email": address, "role": "member"}
    )
    path = "/v1/organisation/invites/" + reply.json()["invite_id"] + "/accept"
    async with phone(state, "iPhone") as client:

        async def accept():
            return await client.post(path, headers={"Idempotency-Key": str(uuid4())})

        assert (await sign_in(client, "rep@example.test", own)).status_code == 200
        assert (await accept()).status_code == 404
        assert (await sign_in(client, address, own)).status_code == 200
        assert (await accept()).status_code == 200
        assert (await accept()).status_code == 404
        assert (
            await client.post("/v1/context", json={"tenant_id": str(state.tenant)})
        ).status_code == 200
    async with phone(state) as client:
        assert (await sign_in(client, address, own)).status_code == 200
        assert not (await client.get("/v1/me/workspaces")).json()["workspaces"]
        with Session(state.engine) as db, db.begin():
            db.add(
                OrganisationDomainSetting(
                    tenant_id=state.tenant,
                    version=1,
                    verified_domains=["example.test"],
                    proof={},
                    auto_join=False,
                    command_id=uuid4(),
                )
            )
        assert (await sign_in(client, address, own)).status_code == 200
        assert (await client.get("/v1/context")).json()["tenant_id"] == str(state.tenant)


async def test_company_choice_and_latest_domain_proof(state):
    other = uuid4()
    own = secrets.token_urlsafe(18)
    with Session(state.engine) as db, db.begin():
        db.add(Tenant(id=other, name="Second", slug="second"))
        db.flush()
        db.add(
            Organisation(
                tenant_id=other,
                creation_command_id=uuid4(),
                domain_verification_token=secrets.token_urlsafe(32),
            )
        )
        db.add(Membership(person_id=state.member, tenant_id=other, role="member"))
        db.add(PasswordCredential(person_id=state.member, password_hash=hash_password(own)))
        db.flush()
        for tenant in (other, state.tenant):
            db.add(
                OrganisationDomainSetting(
                    tenant_id=tenant,
                    version=1,
                    verified_domains=["example.test"],
                    proof={},
                    auto_join=False,
                    command_id=uuid4(),
                )
            )
    async with phone(state) as client:
        assert (await sign_in(client, "rep@example.test", own)).status_code == 200
        directory = (await client.get("/v1/me/workspaces")).json()
        assert len(directory["workspaces"]) == 2 and directory["selected_tenant_id"] is None
        assert (await client.post("/v1/context", json={"tenant_id": str(other)})).status_code == 200
        assert (await client.post("/v1/auth/logout")).status_code == 204
        assert (await sign_in(client, "rep@example.test", own)).status_code == 200
        assert (await client.get("/v1/context")).json()["tenant_id"] == str(other)
        with Session(state.engine) as db, db.begin():
            db.add(
                OrganisationDomainSetting(
                    tenant_id=other,
                    version=2,
                    verified_domains=[],
                    proof={},
                    auto_join=False,
                    command_id=uuid4(),
                )
            )
        assert (await client.get("/v1/context")).status_code == 401


async def test_login_lockout_and_admin_role(state):
    from ac_platform.http.auth import PASSWORD_TRIES
    from tests.unit.http.test_workspaces import OTHER_TOKEN

    denied = await call(
        state,
        "POST",
        "/company-logins",
        token=OTHER_TOKEN,
        key=uuid4(),
        body={"action": "create", "person_id": str(state.person)},
    )
    assert denied.status_code == 403
    async with phone(state) as client:
        for _ in range(PASSWORD_TRIES):
            assert (await sign_in(client, "sales.07", secrets.token_urlsafe())).status_code == 401
        assert (await sign_in(client, " SALES.07 ", secrets.token_urlsafe())).status_code == 429


async def test_platform_policy_can_be_reversed(state):
    from ac_platform.identity.company import domain_allowed
    from tests.unit.http.test_workspaces import HttpDatabase

    state.settings.company_app_login_policy = CompanyAppLoginPolicy(
        android="invited_any", ios="company_only"
    )
    with Session(state.engine) as db:
        assert await domain_allowed(
            HttpDatabase(db), state.tenant, "a@example.test", "android", state.settings
        )
        assert not await domain_allowed(
            HttpDatabase(db), state.tenant, "a@example.test", "ios", state.settings
        )
