"""Company and existing account sessions through the analysis entry point."""

import secrets
from types import SimpleNamespace

import httpx
import pytest
from sqlalchemy.orm import Session

from ac_platform.conversation_intelligence.acquisition_sessions import AcquisitionSessions
from ac_platform.http.conversation_acquisition import install_acquisition_http
from ac_platform.identity.models import Session as IdentitySession
from ac_platform.tenancy.models import Membership
from tests.unit.http.test_company_app import ORIGIN, manage, phone, sign_in
from tests.unit.http.test_company_app import state as company_state  # noqa: F401
from tests.unit.http.test_conversation_learner_acquisition import _runtime
from tests.unit.http.test_organisation import state as org_state  # noqa: F401
from tests.unit.http.test_workspaces import TOKEN, workspace_state  # noqa: F401

SESSION = "/v1/conversation/acquisition/session"


@pytest.fixture
def intake(request, tmp_path, monkeypatch):
    state = request.getfixturevalue("company_state")
    state.settings.sales_xray_companies_only = True
    runtime = _runtime(tmp_path)

    # Only the billing projection is synthetic. Exercise the actual cookie,
    # membership lookup and acquisition owner admission in both journeys.
    async def projection(service, visitor_id, person_id, now, *, mirror):
        assert visitor_id is None and person_id is not None
        assert service.tenant_id == state.tenant and not mirror
        return SimpleNamespace(granted_seconds=60, committed_seconds=20, available_seconds=40)

    monkeypatch.setattr(AcquisitionSessions, "_project", projection)
    install_acquisition_http(
        state.app,
        settings=state.settings,
        sessions=state.sessions,
        require_actor=state.actor,
        challenge=runtime.challenge,
        factory=lambda db, tenant_id: AcquisitionSessions(
            db, tenant_id=tenant_id, policy_revision=runtime.policy_revision, trial_enabled=False
        ),
    )
    return state


async def check_entry(client, tenant):
    selected = await client.get("/v1/context")
    assert selected.status_code == 200
    assert selected.json()["tenant_id"] == str(tenant)
    response = await client.get(SESSION)
    assert response.status_code == 200, response.text
    assert response.json()["state"] == "account"
    assert response.json()["allowance"]["available_seconds"] == 40


async def test_issued_login_can_open_analysis_before_adding_an_email(intake):
    given = (await manage(intake, "create", display_name="Seller")).json()
    async with phone(intake) as client:
        result = await sign_in(
            client, given["login"], given["start_password"], secrets.token_urlsafe(18)
        )
        assert result.status_code == 200
        assert (await client.get("/v1/me")).json()["email_verified_at"] is None
        await check_entry(client, intake.tenant)


async def test_analysis_uses_the_only_company_without_moving_the_learner(intake):
    public = intake.settings.public_learner_tenant_id
    with Session(intake.engine) as db, db.begin():
        if db.get(Membership, (public, intake.person)) is None:
            db.add(Membership(tenant_id=public, person_id=intake.person, role="learner"))
        db.get(IdentitySession, intake.session).selected_tenant_id = public
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=intake.app),
        base_url=ORIGIN,
        cookies={"ac_session": TOKEN},
    ) as client:
        await check_entry(client, intake.tenant)
    with Session(intake.engine) as db:
        assert db.get(IdentitySession, intake.session).selected_tenant_id == public
        assert db.get(Membership, (public, intake.person)).status == "active"
