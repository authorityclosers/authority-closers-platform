"""One enrolled learner who also sells for a company, through both HTTP hosts."""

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
from tests.unit.http.test_company_app import ORIGIN
from tests.unit.http.test_company_app import state as company_state  # noqa: F401
from tests.unit.http.test_organisation import state as org_state  # noqa: F401
from tests.unit.http.test_workspaces import HttpDatabase, workspace_state  # noqa: F401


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
