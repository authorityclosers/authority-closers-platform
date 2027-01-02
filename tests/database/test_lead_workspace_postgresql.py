"""Read the same company through the directory and Lead Desk, with a learner seat too."""

import httpx
import pytest

from ac_platform.http.sales_xray_workspaces import install_sales_xray_workspaces_http
from ac_platform.tenancy.models import Membership, Tenant
from tests.database.test_conversation_account_library_postgresql import _session
from tests.database.test_conversation_postgresql import postgres_harness, seed  # noqa: F401
from tests.database.test_lead_os_acceptance_postgresql import world
from tests.unit.http.test_sales_xray_home import _lead


@pytest.fixture
async def company_team(request, tmp_path):
    async with world(request.getfixturevalue("postgres_harness"), tmp_path) as team:
        setup = team.setup
        public = setup.settings.public_learner_tenant_id
        assert setup.settings.sales_xray_companies_only and public != team.tenant_id
        owner = await seed(setup.engine, tenant_id=team.tenant_id, role="owner")
        peer = await seed(setup.engine, tenant_id=team.tenant_id, role="member")
        async with setup.sessions() as db, db.begin():
            assert await db.get(Tenant, public) is not None
            db.add(Membership(tenant_id=public, person_id=owner.person_id, role="learner"))
            for seller in (peer, team.seller):
                db.add(_lead(team.tenant_id, seller.person_id, setup.state.now))
        install_sales_xray_workspaces_http(
            setup.app,
            settings=setup.settings,
            require_actor=setup.require_actor,
            intake=setup.runtime,
        )
        yield team, await _session(setup, owner), await _session(setup, peer)


async def test_team_lead_totals_follow_membership(company_team):
    team, owner, peer = company_team
    path = "/v1/me/sales-xray-workspaces"
    for token, role, leads in (
        (owner, "owner", 2),
        (team.setup.token, "admin", 2),
        (team.seller_token, "member", 1),
        (peer, "member", 1),
    ):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=team.setup.app),
            base_url=str(team.setup.settings.sales_xray_app_url),
            cookies={team.setup.settings.session_cookie_name: token},
        ) as client:
            response = await client.get(path)
            assert response.headers["x-sx-companies-only"] == "1"
            assert response.json()["selected_tenant_id"] == str(team.tenant_id)
            assert [(item["kind"], item["role"]) for item in response.json()["workspaces"]] == [
                ("organisation", role)
            ]
            totals = await client.get(path + "/leads")
            assert totals.json()["workspaces"] == [
                {"tenant_id": str(team.tenant_id), "leads": leads}
            ]
