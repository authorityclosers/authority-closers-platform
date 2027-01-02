"""One enrolled learner who also sells for a company, through both HTTP hosts."""

from datetime import UTC, datetime

import httpx
import pytest
from sqlalchemy.orm import Session

from ac_platform.http import certificates
from ac_platform.http.learning import install_learning_http
from ac_platform.http.practice import install_practice_http
from ac_platform.identity.application import AsyncIdentityApplication
from ac_platform.identity.models import Session as IdentitySession
from ac_platform.tenancy.models import Membership
from tests.integration.test_learning_http_postgresql import _seed as enroll
from tests.unit.http.test_certificate_routes import _CertificateStore
from tests.unit.http.test_certificate_routes import _seed as issue
from tests.unit.http.test_company_app import ORIGIN, install_seller_routes, phone
from tests.unit.http.test_company_app import state as company_state  # noqa: F401
from tests.unit.http.test_organisation import state as org_state  # noqa: F401
from tests.unit.http.test_organisation_activity import seed_call
from tests.unit.http.test_sales_xray_home import _lead
from tests.unit.http.test_workspaces import TOKEN, HttpDatabase, workspace_state  # noqa: F401


@pytest.fixture
def seller(request):
    return request.getfixturevalue("company_state")


@pytest.mark.parametrize("companies_only", [False, True])
async def test_enrolled_seller_keeps_the_learner_session(seller, monkeypatch, companies_only):
    state = seller
    course = enroll(state.engine)
    settings = state.settings
    settings.sales_xray_companies_only = companies_only
    settings.public_learner_tenant_id = course.tenant_id
    settings.practice_arcade_preview_enabled = True
    with Session(state.engine) as db, db.begin():
        db.add(Membership(tenant_id=state.tenant, person_id=course.learner_id, role="member"))
    async with state.sessions() as db, db.begin():
        identity = AsyncIdentityApplication(
            db, token_pepper=settings.session_token_pepper.get_secret_value()
        )
        session = await identity.issue_authenticated_session(course.learner_id)
        actor = await identity.select_tenant(session.token, course.tenant_id)

    async def run_sync(self, operation):
        return operation(self.database)

    monkeypatch.setattr(HttpDatabase, "run_sync", run_sync, raising=False)
    store = _CertificateStore(*issue(tenant_id=course.tenant_id, person_id=course.learner_id))
    monkeypatch.setattr(certificates, "SqlAlchemyCertificateRepository", lambda db: store)
    install_learning_http(state.app, settings=settings, require_actor=state.actor)
    install_practice_http(state.app, settings=settings, require_actor=state.actor)
    certificates.install_certificate_http(state.app, require_actor=state.actor)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=state.app),
        base_url=str(settings.public_app_url),
        cookies={settings.session_cookie_name: session.token},
    ) as client:
        sales = await client.get(ORIGIN + "/v1/context")
        assert sales.json()["tenant_id"] == str(
            state.tenant if companies_only else course.tenant_id
        )
        learner = await client.get("/v1/context")
        assert learner.json()["tenant_id"] == str(course.tenant_id)
        assert learner.json()["membership_role"] == "learner"
        courses = await client.get("/v1/learning")
        assert courses.status_code == 200
        assert [item["program_id"] for item in courses.json()["items"]] == [str(course.program_id)]
        practice = await client.get("/v1/practice/sets")
        assert practice.status_code == 200 and practice.json()["items"]
        receipt = await client.get(f"/v1/certificates/{store.certificate.id}")
        assert receipt.status_code == 200 and receipt.json()["status"] == "issued"
    with Session(state.engine) as db:
        saved = db.get(IdentitySession, actor.actor.session_id)
        assert saved.selected_tenant_id == course.tenant_id


@pytest.mark.parametrize("device", ["Android", "iPhone"])
@pytest.mark.parametrize("member", [True, False])
async def test_phone_and_web_share_an_account_with_separate_workspace_choices(
    seller, device, member
):
    state = seller
    install_seller_routes(state)
    state.settings.sales_xray_companies_only = False
    public = state.settings.public_learner_tenant_id
    directory = "/v1/me/sales-xray-workspaces"
    now = datetime.now(UTC)
    with Session(state.engine) as db, db.begin():
        db.get(IdentitySession, state.session).selected_tenant_id = public
        if not member:
            seat = db.get(Membership, (state.tenant, state.person))
            seat.status, seat.ended_at = "inactive", now
        db.add(_lead(public, state.person, now))
        db.add(_lead(state.tenant, state.person, now))
        saved = seed_call(db, public, state.person, created_at=now)
    async with phone(state, device) as client:
        client.cookies.set(state.settings.session_cookie_name, TOKEN)
        listed = await client.get(directory)
        assert listed.status_code == 200
        expected = str(state.tenant) if member else None
        assert listed.json()["selected_tenant_id"] == expected
        choices = listed.json()["workspaces"]
        assert [item["tenant_id"] for item in choices] == ([expected] if member else [])
        assert all(item["kind"] == "organisation" for item in choices)
        assert (await client.get("/v1/context")).json()["tenant_id"] == expected
        counts = await client.get(directory + "/leads")
        link = await client.get(f"{directory}/call/{saved}")
        if member:
            assert counts.json()["workspaces"] == [{"tenant_id": expected, "leads": 1}]
            assert link.status_code == 404
        else:
            assert counts.status_code == link.status_code == 403
        assert str(public) not in counts.text + link.text
        choose = await client.post("/v1/context", json={"tenant_id": str(public)})
        assert choose.status_code == 403
        client.headers["user-agent"] = "Browser"
        web = (await client.get(directory)).json()
        assert web["selected_tenant_id"] == str(public)
        assert any(item["kind"] == "personal" for item in web["workspaces"])
        assert (await client.get(f"{directory}/call/{saved}")).json()["tenant_id"] == str(public)
