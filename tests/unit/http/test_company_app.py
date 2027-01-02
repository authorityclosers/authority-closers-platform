"""Phone access through real cookie, directory and membership transactions."""

import secrets
from datetime import UTC, datetime, timedelta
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
from tests.unit.http.test_workspaces import TOKEN, workspace_state  # noqa: F401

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
    state.settings.company_app_login_policy = CompanyAppLoginPolicy(
        android="company_only", ios="invited_any"
    )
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
        assert (await client.get("/v1/me/company-access")).json()["needs_company_login"] is True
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
    state.settings.company_app_login_policy = CompanyAppLoginPolicy(
        android="company_only", ios="invited_any"
    )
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


def install_seller_routes(state):
    from ac_platform.http.routes import RouteContext
    from ac_platform.http.sales_xray_profile import install_sales_xray_profile_http
    from ac_platform.http.sales_xray_workspaces import install_sales_xray_workspaces_http
    from ac_platform.lead_desk.http import install_lead_desk_http

    install_lead_desk_http(state.app, RouteContext(state.settings, state.actor, state.sessions))
    install_sales_xray_profile_http(state.app, settings=state.settings, require_actor=state.actor)
    install_sales_xray_workspaces_http(
        state.app, settings=state.settings, require_actor=state.actor, intake=None
    )


async def test_existing_seller_keeps_their_website_login_leads_calls_and_report(state):
    from time import monotonic

    from ac_platform.conversation_intelligence.models import ConversationReportDraft
    from tests.unit.http.test_organisation_activity import seed_call
    from tests.unit.http.test_sales_xray_home import _lead

    install_seller_routes(state)
    website_password = secrets.token_urlsafe(18)
    now = datetime.now(UTC)
    with Session(state.engine) as db, db.begin():
        db.add(
            PasswordCredential(
                person_id=state.member, password_hash=hash_password(website_password)
            )
        )
        lead = _lead(state.tenant, state.member, now)
        lead.stage = "interested"
        db.add(lead)
        db.add(_lead(state.tenant, state.other, now))
        submission = seed_call(db, state.tenant, state.member, created_at=now, report=True)
        report = db.scalar(select(ConversationReportDraft.id))
        assert report
        expected = str(lead.id)

    async def same(client):
        identity = (await client.get("/v1/context")).json()
        assert identity["person_id"] == str(state.member)
        assert identity["tenant_id"] == str(state.tenant)
        desk = await client.get("/v1/lead-desk/leads?scope=mine")
        assert desk.status_code == 200
        assert [row["lead_id"] for row in desk.json()["leads"]] == [expected]
        home = await client.get(f"/v1/me/sales-xray-workspaces/call/{submission}")
        assert home.json() == {"tenant_id": str(state.tenant)}
        with Session(state.engine) as db:
            assert db.scalar(select(ConversationReportDraft.id)) == report

    async with (
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=state.app),
            base_url=ORIGIN,
            headers={"origin": ORIGIN},
        ) as web,
        phone(state) as app,
    ):
        assert (await sign_in(web, "rep@example.test", website_password)).status_code == 200
        await same(web)
        given = (await manage(state, "create", person_id=str(state.member))).json()
        own = secrets.token_urlsafe(18)
        start = monotonic()
        assert (await sign_in(app, given["login"], given["start_password"])).status_code == 409
        assert (await app.get("/v1/lead-desk/leads?scope=mine")).status_code == 401
        assert (await sign_in(app, given["login"], given["start_password"], own)).status_code == 200
        await same(app)
        elapsed = monotonic() - start
        print(f"Seller API time {elapsed:.3f} seconds")
        assert elapsed < 60
        assert (await app.post("/v1/auth/logout")).status_code == 204
        assert (await app.get("/v1/context")).status_code == 401
        assert (await sign_in(web, "rep@example.test", website_password)).status_code == 200
        await same(web)


async def test_new_seller_reads_own_profile_and_leads_without_a_verified_address(state):
    install_seller_routes(state)
    given = (await manage(state, "create", display_name="Seller")).json()
    async with phone(state) as client:
        assert (
            await sign_in(
                client, given["login"], given["start_password"], secrets.token_urlsafe(18)
            )
        ).status_code == 200
        assert (await client.get("/v1/me/company-access")).json() == {
            "login": given["login"],
            "issued": True,
        }
        me = (await client.get("/v1/me")).json()
        assert me["email"] == "" and me["email_verified_at"] is None
        assert (await client.get("/v1/me/sales-xray-profile")).json()["name"] == "Seller"
        assert (await client.get("/v1/me/sales-xray-profile/write-eligibility")).status_code == 204
        changed = await client.put(
            "/v1/me/sales-xray-profile",
            json={"full_name": "Team member", "phone_number_e164": None, "expected_revision": 0},
        )
        assert changed.status_code == 200
        assert (
            changed.json()["name"] == "Team member" and changed.json()["profile_complete"] is True
        )
        assert (await client.get("/v1/lead-desk/leads?scope=mine")).json()["leads"] == []


async def test_ended_company_access_keeps_the_choice_but_opens_help(state, monkeypatch):
    from datetime import timedelta

    from ac_platform.http import sales_xray_workspaces
    from ac_platform.http.auth_company import allowed_route
    from ac_platform.identity.services import CompanyScope

    install_seller_routes(state)
    state.settings.billing_enabled = True
    given = (await manage(state, "create", person_id=str(state.member))).json()
    async with phone(state) as client:
        assert (
            await sign_in(
                client, given["login"], given["start_password"], secrets.token_urlsafe(18)
            )
        ).status_code == 200
        path = "/v1/me/sales-xray-workspaces"
        current = (await client.get(path)).json()
        assert current["workspaces"][0]["sales_xray_enabled"] is True

        class Later(datetime):
            @classmethod
            def now(cls, tz=None):
                return datetime.now(tz) + timedelta(days=400)

        monkeypatch.setattr(sales_xray_workspaces, "datetime", Later)
        ended = (await client.get(path)).json()
        assert ended["selected_tenant_id"] == str(state.tenant)
        assert ended["workspaces"][0]["sales_xray_enabled"] is False
        assert "price" not in str(ended)
        state.settings.billing_enabled = False
        assert (await client.get(path)).json() == current
    scope = CompanyScope("ios", email="invited@example.test")
    for root in (
        "checkout",
        "subscriptions",
        "orders",
        "invoices",
        "credit-notes",
        "payments",
        "me/usage",
        "organisation/usage",
        "me/analysis-time",
        "organisation/seats",
        "me/plan",
    ):
        assert not allowed_route("/v1/" + root, "GET", scope, True)
        assert not allowed_route("/v1/" + root + "/current", "POST", scope, True)


async def test_first_use_expires_and_reissue_replaces_the_start_password(state):
    args = {"person_id": str(state.member)}
    created = (await manage(state, "create", **args)).json()
    login, first = created["login"], created["start_password"]
    with Session(state.engine) as db, db.begin():
        row = db.scalar(select(CompanyLogin).where(CompanyLogin.login == login))
        assert row is not None and row.start_expires_at
        remaining = row.start_expires_at.replace(tzinfo=UTC) - datetime.now(UTC)
        assert timedelta(hours=23, minutes=59) < remaining <= timedelta(hours=24)
        row.start_expires_at = datetime.now(UTC) - timedelta(seconds=1)
    async with phone(state) as client:
        own = secrets.token_urlsafe(18)
        assert (await sign_in(client, login, first, own)).status_code == 401
        second = (await manage(state, "reset", **args)).json()["start_password"]
        third = (await manage(state, "reset", **args)).json()["start_password"]
        assert (await sign_in(client, login, second, own)).status_code == 401
        assert (await sign_in(client, login, third, third)).status_code == 422
        assert (await sign_in(client, login, third)).status_code == 409
        assert not client.cookies
        assert (await client.get("/v1/context")).status_code == 401
        assert (await sign_in(client, login, third, own)).status_code == 200


async def test_admin_command_checks_the_workspace_and_never_replays_a_password(state):
    key = uuid4()
    body = {"action": "create", "person_id": str(state.member)}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=state.app),
        base_url="https://learner.authorityclosers.test",
        cookies={"ac_session": TOKEN},
        headers={"origin": "https://learner.authorityclosers.test", "Idempotency-Key": str(key)},
    ) as client:
        path = "/v1/organisation/company-logins"
        stale = await client.post(path, json=body, headers={"X-SX-Company": str(uuid4())})
        assert stale.status_code == 403
        created = await client.post(path, json=body, headers={"X-SX-Company": str(state.tenant)})
        assert created.status_code == 200
        replay = await client.post(path, json=body)
        assert replay.status_code == 409
        assert "start_password" not in replay.text


async def test_prepared_seller_can_sign_in_on_a_new_phone_and_open_their_lead(state):
    from tests.unit.http.test_sales_xray_home import _lead

    install_seller_routes(state)
    given = (await manage(state, "create", display_name="Seller")).json()
    with Session(state.engine) as db, db.begin():
        lead = _lead(state.tenant, UUID(given["person_id"]), datetime.now(UTC))
        lead.stage = "interested"
        db.add(lead)
        expected = str(lead.id)
    ongoing = secrets.token_urlsafe(18)
    async with phone(state) as setup:
        assert (
            await sign_in(setup, given["login"], given["start_password"], ongoing)
        ).status_code == 200
        assert (await setup.post("/v1/auth/logout")).status_code == 204
    async with phone(state) as fresh:
        assert not fresh.cookies
        assert (await sign_in(fresh, given["login"], ongoing)).status_code == 200
        result = await fresh.get("/v1/lead-desk/leads?scope=mine")
        assert [row["lead_id"] for row in result.json()["leads"]] == [expected]


@pytest.mark.parametrize("linked", [True, False])
@pytest.mark.parametrize("only", [True, False])
async def test_company_account_deletion_is_limited_to_the_dedicated_account(state, linked, only):
    state.settings.sales_xray_companies_only = only
    from ac_platform.http.routes import RouteContext, account_deletion
    from ac_platform.identity.models import DeletionRequest

    account_deletion.install(state.app, RouteContext(state.settings, state.actor, state.sessions))
    target = {"person_id": str(state.member)} if linked else {"display_name": "Seller"}
    given = (await manage(state, "create", **target)).json()
    path = "/v1/me/account-deletion"
    own = secrets.token_urlsafe(18)
    async with phone(state) as client:
        assert (
            await sign_in(client, given["login"], given["start_password"], own)
        ).status_code == 200
        preview = await client.get(path)
        if linked:
            assert preview.status_code == 403
            assert (await client.post(path, json={"confirm": "DELETE"})).status_code == 403
            assert (await client.get("/v1/context")).status_code == 200
        else:
            assert preview.status_code == 200
            assert preview.json()["fresh_sign_in"]
            assert (await client.post(path, json={"confirm": "no"})).status_code == 422
            assert (await client.post(path, json={"confirm": "DELETE"})).status_code == 200
            assert (await client.get("/v1/context")).status_code == 401
            assert (await sign_in(client, given["login"], own)).status_code in {401, 403, 409}
    with Session(state.engine) as db:
        rows = db.scalars(select(DeletionRequest.person_id)).all()
        assert rows == ([] if linked else [UUID(given["person_id"])])


async def test_company_screens_expand_only_on_server_selection(state):
    given = (await manage(state, "create", display_name="Seller")).json()
    async with phone(state) as client:
        response = await sign_in(
            client, given["login"], given["start_password"], secrets.token_urlsafe(18)
        )
        assert response.status_code == 200
        url = "/v1/me/company-access"
        assert "expanded_areas" not in (await client.get(url)).json()
        state.settings.company_app_areas = "expanded"
        assert (await client.get(url)).json()["expanded_areas"] is True
        state.settings.company_app_areas = "calls"
        assert "expanded_areas" not in (await client.get(url)).json()
