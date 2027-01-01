"""Company sign-in with existing account sessions and different login methods."""

import secrets
from datetime import UTC, datetime
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from ac_platform.application.settings import CompanyAppLoginPolicy
from ac_platform.identity.company import eligible_companies, provider_address
from ac_platform.identity.models import PasswordCredential, Person
from ac_platform.identity.password_auth import hash_password
from ac_platform.identity.services import CompanyScope, VerifiedProviderAssertion
from ac_platform.lead_desk.models import LeadDevice
from ac_platform.tenancy.models import Membership, OrganisationDomainSetting
from tests.unit.http.test_company_app import (  # noqa: F401
    MARK,
    ORIGIN,
    install_seller_routes,
    manage,
    phone,
    sign_in,
)
from tests.unit.http.test_company_app import state as company_state  # noqa: F401
from tests.unit.http.test_organisation import state as org_state  # noqa: F401
from tests.unit.http.test_workspaces import TOKEN, HttpDatabase, workspace_state  # noqa: F401


@pytest.fixture
def state(request):
    return request.getfixturevalue("company_state")


def own_domain(state, domain="example.test"):
    with Session(state.engine) as db, db.begin():
        db.add(
            OrganisationDomainSetting(
                tenant_id=state.tenant,
                version=1,
                verified_domains=[domain],
                proof={},
                auto_join=False,
                command_id=uuid4(),
            )
        )


async def test_strict_policy_needs_a_new_sign_in(state):
    state.settings.company_app_login_policy = CompanyAppLoginPolicy(android="company_only")
    async with phone(state) as client:
        client.cookies.set("ac_session", TOKEN)
        assert (await client.get("/v1/context")).status_code == 401
        client.headers["user-agent"] = "Android SalesXrayApp/1.0.218"
        assert (await client.get("/v1/context")).status_code == 200


async def test_android_session_does_not_become_an_iphone_session(state):
    own = secrets.token_urlsafe(18)
    with Session(state.engine) as db, db.begin():
        db.add(PasswordCredential(person_id=state.member, password_hash=hash_password(own)))
    own_domain(state)
    async with phone(state) as client:
        assert (await sign_in(client, "rep@example.test", own)).status_code == 200
        assert (await client.get("/v1/context")).status_code == 200
        client.headers["user-agent"] = "iPhone" + MARK
        assert (await client.get("/v1/context")).status_code == 401


async def test_somebody_elses_mail_opens_nothing(state):
    own_domain(state)
    with Session(state.engine) as db:
        for mail, count in (("rep@example.test", 1), ("stranger@example.test", 0), (None, 0)):
            found = await eligible_companies(
                HttpDatabase(db), state.member, CompanyScope("android", email=mail), state.settings
            )
            assert len(found) == count


@pytest.mark.parametrize(
    ("mail", "verified", "hosted", "expected"),
    [
        ("Rep@Example.test", True, "example.test", "rep@example.test"),
        ("rep@example.test", True, "other.test", None),
        ("rep@example.test", False, "example.test", None),
    ],
)
def test_provider_mail(mail, verified, hosted, expected):
    fields = VerifiedProviderAssertion.__dataclass_fields__
    values = {"email": mail, "email_verified": verified, "hosted_domain": hosted}
    for name in fields:
        values.setdefault(name, None)
    assertion = object.__new__(VerifiedProviderAssertion)
    for name, value in values.items():
        object.__setattr__(assertion, name, value)
    assert provider_address(assertion) == expected


async def test_phone_session_needs_an_issued_login_or_verified_email(state):
    from ac_platform.http.auth_company import issue_phone
    from ac_platform.identity.services import InvalidSessionTokenError

    with Session(state.engine) as db, pytest.raises(InvalidSessionTokenError):
        await issue_phone(
            HttpDatabase(db), None, None, state.settings, state.member, CompanyScope("android")
        )


async def test_company_login_is_scoped_to_work(state):
    from ac_platform.ask_dipak.chat_http import install_ask_dipak_chat_http
    from ac_platform.http.auth_company import allowed_route
    from ac_platform.http.routes import RouteContext

    install_ask_dipak_chat_http(
        state.app, RouteContext(state.settings, state.actor, state.sessions)
    )
    scope = CompanyScope("android", login_id=uuid4())
    for method, path in (
        ("GET", "/v1/me/coaching"),
        ("POST", "/v1/bug-reports"),
        ("GET", "/v1/updates"),
    ):
        assert allowed_route(path, method, scope, True)
        assert not allowed_route(path, method, scope, False)
    for path in (
        "/v1/me/sign-in-methods",
        "/v1/organisation/settings",
        "/v1/sales-xray/ask-dipak/conversations",
        "/v1/sales-xray/ask-dipak/conversations/" + str(uuid4()),
    ):
        assert not allowed_route(path, "GET", scope, True)

    given = (await manage(state, "create", person_id=str(state.member))).json()
    async with phone(state) as client:
        assert (
            await sign_in(
                client, given["login"], given["start_password"], secrets.token_urlsafe(18)
            )
        ).status_code == 200

        token = next(iter(client.cookies.jar)).value
        assert token.startswith("sxc_phone_")
        state.settings.learner_consent_version = "test-v1"
        handoff = await client.post(
            "/v1/auth/handoff/start", json={"target": "learner", "challenge": "a" * 43}
        )
        assert handoff.status_code == 400
        assert (await client.get("/v1/sales-xray/ask-dipak/conversations")).status_code == 403
        for method, path in (
            ("GET", "/v1/me/sign-in-methods"),
            ("GET", "/v1/sales-xray/ask-dipak/conversations"),
            ("POST", "/v1/sessions/" + str(uuid4()) + "/revoke"),
            ("GET", "/v1/organisation/settings"),
        ):
            r = await client.request(
                method, path, json={"reason": "probe"} if method == "POST" else None
            )
            assert r.status_code in (403, 404), (path, r.status_code)
        r = await client.post("/v1/sessions/" + str(uuid4()) + "/revoke", json={"reason": "probe"})
        assert r.status_code == 403


@pytest.mark.parametrize("device", ["Android", "iPhone"])
@pytest.mark.parametrize("only", [True, False])
async def test_existing_owner_session_after_update(state, device, only):
    state.settings.sales_xray_companies_only = only
    async with phone(state, device) as client:
        client.cookies.set("ac_session", TOKEN)
        assert (await client.get("/v1/context")).json()["tenant_id"] == str(state.tenant)
        assert (await client.get("/v1/me/company-access")).json()[
            "login"
        ] == "synthetic-owner@example.test"
        assert [
            r["tenant_id"] for r in (await client.get("/v1/me/workspaces")).json()["workspaces"]
        ] == [str(state.tenant)]
        assert (
            await client.post("/v1/context", json={"tenant_id": str(state.tenants["Beta"])})
        ).status_code == 403


@pytest.mark.parametrize("device", ["Android", "iPhone"])
@pytest.mark.parametrize("role", ["owner", "member"])
async def test_member_policy_accepts_existing_members_without_invites(state, device, role):
    who = state.person if role == "owner" else state.member
    own = secrets.token_urlsafe(18)
    with Session(state.engine) as db, db.begin():
        address = db.get(Person, who).email
        db.add(PasswordCredential(person_id=who, password_hash=hash_password(own)))
    async with phone(state, device) as client:
        assert (await sign_in(client, address, own)).status_code == 200
        assert (await client.get("/v1/context")).json()["tenant_id"] == str(state.tenant)
    if role == "owner":
        assert (await manage(state, "create", person_id=str(who))).status_code == 200


@pytest.mark.parametrize("action", ["reset", "block"])
async def test_login_change_unregisters_only_this_members_devices(state, action):
    assert (await manage(state, "create", person_id=str(state.member))).status_code == 200
    now = datetime.now(UTC)
    with Session(state.engine) as db, db.begin():
        db.add(Membership(tenant_id=state.tenants["Beta"], person_id=state.member, role="learner"))
        db.flush()
        for who, tenant in [
            (state.member, state.tenant),
            (state.person, state.tenant),
            (state.member, state.tenants["Beta"]),
        ]:
            db.add(
                LeadDevice(
                    id=uuid4(),
                    tenant_id=tenant,
                    person_id=who,
                    platform="android",
                    token=secrets.token_urlsafe(48),
                    token_sha256=secrets.token_hex(32),
                    created_at=now,
                    last_seen_at=now,
                )
            )
    assert (await manage(state, action, person_id=str(state.member))).status_code == 200
    with Session(state.engine) as db:
        assert {(r.person_id, r.tenant_id) for r in db.scalars(select(LeadDevice))} == {
            (state.person, state.tenant),
            (state.member, state.tenants["Beta"]),
        }


async def test_rollback_reopens_the_shared_workspace_after_consent(state):
    install_seller_routes(state)
    state.settings.learner_consent_version = "test-v1"
    own = secrets.token_urlsafe(18)
    who = uuid4()
    with Session(state.engine) as db, db.begin():
        db.add(
            Person(
                id=who,
                email="new@example.test",
                email_verified_at=datetime.now(UTC),
                consent_version="test-v1",
                consented_at=datetime.now(UTC),
            )
        )
        db.flush()
        db.add(PasswordCredential(person_id=who, password_hash=hash_password(own)))
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=state.app), base_url=ORIGIN, headers={"origin": ORIGIN}
    ) as web:
        for only in (True, False, True):
            state.settings.sales_xray_companies_only = only
            assert (await sign_in(web, "new@example.test", own)).status_code == 200
            listed = (await web.get("/v1/me/sales-xray-workspaces")).json()
            personal = [w for w in listed["workspaces"] if w["kind"] == "personal"]
            assert len(personal) == int(not only)
            if personal:
                assert (
                    await web.post("/v1/context", json={"tenant_id": personal[0]["tenant_id"]})
                ).status_code == 200


async def test_member_receives_a_notice_for_every_login_change(state):
    from ac_platform.organisations.login_email import LOGIN_EVENT, LOGIN_JOB, resolve_login_message
    from ac_platform.outbox.models import Job, OutboxEvent
    from ac_platform.providers.ports import PermanentProviderError
    from ac_platform.providers.resend_email import render_email
    from ac_platform.worker import OUTBOX_JOB_ROUTES

    assert OUTBOX_JOB_ROUTES[LOGIN_EVENT].job_kind == LOGIN_JOB
    for action in ("create", "reset", "reset", "block"):
        assert (await manage(state, action, person_id=str(state.member))).status_code == 200
    assert (await manage(state, "create", display_name="Seller")).status_code == 200
    with Session(state.engine) as db:
        events = db.scalars(select(OutboxEvent).where(OutboxEvent.event_type == LOGIN_EVENT)).all()
        assert len(events) == 3
        subjects = []
        for event in events:
            assert set(event.payload) == {"audit_event_id", "recipient_person_id"}
            job = Job(tenant_id=state.tenant, kind=LOGIN_JOB, payload=event.payload)
            email = await resolve_login_message(
                HttpDatabase(db), state.settings, job, provider_key=str(event.id)
            )
            assert email.to == "rep@example.test"
            message = render_email(email)
            subjects.append(message.subject)
            assert "contact your administrator" in message.text
            job.payload = {**event.payload, "recipient_person_id": str(state.other)}
            with pytest.raises(PermanentProviderError):
                await resolve_login_message(
                    HttpDatabase(db), state.settings, job, provider_key=str(event.id)
                )
        assert sorted(subjects) == [
            "Your company login was created",
            "Your company login was reset",
            "Your company login was reset",
        ]


@pytest.mark.parametrize("auto_join", [True, False])
@pytest.mark.parametrize("only", [False, True])
@pytest.mark.parametrize("device", ["Android", "iPhone", "browser"])
async def test_company_domain_choice_applies_at_sign_in(state, auto_join, only, device):
    state.settings.sales_xray_companies_only = only
    install_seller_routes(state)
    person_id = uuid4()
    own = secrets.token_urlsafe(18)
    with Session(state.engine) as db, db.begin():
        db.add(
            Person(id=person_id, email="joining@example.test", email_verified_at=datetime.now(UTC))
        )
        db.flush()
        db.add(PasswordCredential(person_id=person_id, password_hash=hash_password(own)))
        db.add(
            OrganisationDomainSetting(
                tenant_id=state.tenant,
                version=1,
                verified_domains=["example.test"],
                proof={},
                auto_join=auto_join,
                command_id=uuid4(),
            )
        )
    async with phone(state, device) as client:
        if device == "browser":
            client.headers["user-agent"] = "Mozilla/5.0"
        assert (await sign_in(client, "joining@example.test", own)).status_code == 200
        assert (await client.get("/v1/context")).json()["tenant_id"] == (
            str(state.tenant) if auto_join and device == "browser" else None
        )
        if device != "browser":
            for path in ("/v1/me/workspaces", "/v1/me/sales-xray-workspaces"):
                assert (await client.get(path)).json()["workspaces"] == []
            assert (await client.get("/v1/me/company-access")).json()[
                "login"
            ] == "joining@example.test"
            assert (await client.get("/v1/lead-desk/leads")).status_code == 403
            with Session(state.engine) as db:
                assert not db.scalars(
                    select(Membership).where(Membership.person_id == person_id)
                ).all()


def test_company_policy_supports_shared_and_platform_settings():
    from ac_platform.application.settings import Settings

    assert Settings.parse_company_policy("member") == {"android": "member", "ios": "member"}
    assert Settings.parse_company_policy(
        '{"android":"company_only","ios":"member"}'
    ) == CompanyAppLoginPolicy(android="company_only", ios="member")
    assert CompanyAppLoginPolicy().android == CompanyAppLoginPolicy().ios == "member"
    with pytest.raises(ValueError):
        Settings.parse_company_policy("unknown")


def test_installer_and_api_share_company_settings():
    from pathlib import Path

    infra = Path(__file__).resolve().parents[3] / "infra/application"
    install = (infra / "scripts/install-application-release.sh").read_text()
    api = (infra / "compose.yaml").read_text()
    for key, default in (
        ("AC_SALES_XRAY_COMPANIES_ONLY", "false"),
        ("AC_COMPANY_APP_LOGIN_POLICY", "member"),
    ):
        assert f"profile_allowed_keys[{key}]=1" in install
        assert f"-u {key} " in install
        assert key + ": ${" + key + ":-" + default + "}" in api


async def test_recording_access_follows_the_active_company_login(state):
    from uuid import UUID

    from ac_platform.conversation_intelligence.application import (
        ConversationApplication,
        ConversationDenied,
    )
    from ac_platform.identity.models import Session as LoginSession
    from ac_platform.kernel.authz import ActorContext

    given = (await manage(state, "create", display_name="Seller")).json()
    async with phone(state) as client:
        assert (
            await sign_in(
                client, given["login"], given["start_password"], secrets.token_urlsafe(18)
            )
        ).status_code == 200
        directory = (await client.get("/v1/me/workspaces")).json()
        actor = ActorContext(
            UUID(given["person_id"]),
            UUID(directory["session_id"]),
            state.tenant,
            company_login=True,
        )
        with Session(state.engine) as db, db.begin():
            service = ConversationApplication(HttpDatabase(db))
            await service.admit(actor)
            db.get(LoginSession, actor.session_id).revoked_at = datetime.now(UTC)
            db.flush()
            with pytest.raises(ConversationDenied):
                await service.admit(actor)


async def test_recording_access_rechecks_both_ends_of_the_company_choice(state):
    from ac_platform.conversation_intelligence.application import (
        ConversationApplication,
        ConversationDenied,
    )
    from ac_platform.identity.models import Session as LoginSession
    from ac_platform.kernel.authz import ActorContext

    before = state.tenants["Beta"]
    with Session(state.engine) as db, db.begin():
        stored = db.get(LoginSession, state.session)
        stored.selected_tenant_id = before
        db.flush()
        actor = ActorContext(
            state.person, state.session, state.tenant, company_projection=(before, state.tenant)
        )
        service = ConversationApplication(HttpDatabase(db))
        await service.admit(actor)
        stored.selected_tenant_id = None
        db.flush()
        with pytest.raises(ConversationDenied):
            await service.admit(actor)


@pytest.mark.parametrize("companies_only", [True, False])
@pytest.mark.parametrize("has_company", [True, False])
@pytest.mark.parametrize("device", ["Android", "iPhone", "browser"])
async def test_claim_after_sign_in(
    state, tmp_path, companies_only, has_company, monkeypatch, device
):
    from dataclasses import replace

    from ac_platform.conversation_intelligence.acquisition_sessions import AcquisitionSessions
    from ac_platform.http.conversation_acquisition_runtime import install_acquisition_runtime
    from ac_platform.identity.models import Session as IdentitySession
    from tests.unit.http.test_conversation_learner_acquisition import _runtime

    state.settings.sales_xray_companies_only = companies_only
    claims = []

    async def claim(service, visitor, actor):
        claims.append(actor.tenant_id)
        return uuid4()

    async def allowance(service, **kwargs):
        return {}

    monkeypatch.setattr(AcquisitionSessions, "claim", claim)
    monkeypatch.setattr(AcquisitionSessions, "allowance", allowance)
    public = state.settings.public_learner_tenant_id
    with Session(state.engine) as db, db.begin():
        db.get(IdentitySession, state.session).selected_tenant_id = public
        if db.get(Membership, (public, state.person)) is None:
            db.add(Membership(tenant_id=public, person_id=state.person, role="learner"))
        if not has_company:
            gone = db.get(Membership, (state.tenant, state.person))
            gone.status, gone.ended_at = "inactive", datetime.now(UTC)
    made = _runtime(tmp_path)
    policy = (
        made.intake.policy.model_copy(update={"tenant_ids": frozenset({public})})
        if hasattr(made.intake.policy, "model_copy")
        else replace(made.intake.policy, tenant_ids=frozenset({public}))
    )
    made = replace(made, intake=replace(made.intake, policy=policy))
    install_acquisition_runtime(
        state.app,
        settings=state.settings,
        sessions=state.sessions,
        require_actor=state.actor,
        runtime=made,
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=state.app),
        base_url=ORIGIN,
        headers={"origin": ORIGIN, "cookie": f"ac_session={TOKEN}; ac_xray_guest=" + "a" * 43},
    ) as web:
        if device != "browser":
            web.headers["user-agent"] = device + MARK
            assert (await web.get("/v1/me")).json()["selected_tenant_id"] == (
                str(state.tenant) if has_company else None
            )
            assert str(public) not in (await web.get("/v1/me/workspaces")).text
            assert (
                await web.post("/v1/context", json={"tenant_id": str(public)})
            ).status_code == 403
            if not has_company:
                assert (await web.get("/v1/me/workspaces")).json()["workspaces"] == []
            companies_only = True
        where = (await web.get("/v1/context")).json()["tenant_id"]

        expected = (str(state.tenant) if has_company else None) if companies_only else str(public)
        assert where == expected
        r = await web.post("/v1/conversation/acquisition/claim")
        assert r.status_code == ((409 if has_company else 403) if companies_only else 200)
        assert claims == ([] if companies_only else [public])


@pytest.mark.parametrize("only", [True, False])
async def test_company_seller_can_report_a_problem_in_their_company(state, monkeypatch, only):
    from types import SimpleNamespace

    from ac_platform.bug_reports.http import BugReportStore, IssueStore, install_bug_reports_http
    from ac_platform.http.routes import RouteContext

    state.settings.sales_xray_companies_only = only
    install_bug_reports_http(state.app, RouteContext(state.settings, state.actor, state.sessions))
    given = (await manage(state, "create", display_name="Seller")).json()
    recorded = []

    async def create(store, report, *, bug_id, **kwargs):
        recorded.append((str(report.person_id), report.tenant_id, report.route))
        return SimpleNamespace(id=bug_id)

    async def assign(store, report, *, now):
        assert report.id is not None

    # Capture the destination in memory before PostgreSQL issue numbering.
    monkeypatch.setattr(BugReportStore, "create", create)
    monkeypatch.setattr(IssueStore, "assign", assign)
    async with phone(state) as client:
        assert (
            await sign_in(
                client, given["login"], given["start_password"], secrets.token_urlsafe(18)
            )
        ).status_code == 200
        payload = {"command_id": str(uuid4()), "route": "/leads", "words": "Example report"}
        assert (await client.post("/v1/bug-reports", json=payload)).status_code == 201
        assert recorded == [(given["person_id"], state.tenant, "/leads")]
        await manage(state, "block", person_id=given["person_id"])
        assert (await client.post("/v1/bug-reports", json=payload)).status_code == 401
        assert len(recorded) == 1
