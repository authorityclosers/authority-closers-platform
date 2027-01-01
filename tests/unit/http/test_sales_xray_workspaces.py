"""Fictional relational HTTP evidence; the directory never mutates identity."""

import json
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any, cast
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI
from pydantic import ValidationError
from sqlalchemy import event
from sqlalchemy.orm import Session

from ac_platform.conversation_intelligence.sales_xray_tenants import (
    sales_xray_served_tenant_ids,
    sales_xray_workspace_served,
)
from ac_platform.http.auth import install_identity_http
from ac_platform.http.problem import register_problem_handlers
from ac_platform.http.sales_xray_workspaces import (
    SalesXrayWorkspacesResponse,
    install_sales_xray_workspaces_http,
)
from ac_platform.identity.models import Session as IdentitySession
from ac_platform.tenancy.models import Membership, Organisation, Tenant
from tests.unit.http.test_workspaces import (  # noqa: F401
    OTHER_TOKEN,
    TOKEN,
    HttpDatabase,
    workspace_state,
)


@pytest.fixture
def state(request):
    state = request.getfixturevalue("workspace_state")
    state.configured = getattr(request, "param", True)
    state.settings = state.settings.model_copy(
        update={
            "sales_xray_companies_only": False,  # Exercise the rollback directory.
            "public_learner_tenant_id": state.tenants["Beta"],
            "operations_tenant_id": state.tenants["Other"],
        }
    )
    with Session(state.engine) as db, db.begin():
        for name in ("Alpha", "Other", "Suspended", "Deleted", "Inactive"):
            db.add(
                Organisation(
                    tenant_id=state.tenants[name],
                    creation_command_id=uuid4(),
                    domain_verification_token="f" * 43,
                )
            )
        db.add(Membership(tenant_id=state.tenants["Other"], person_id=state.person, role="owner"))
        db.get(Membership, (state.tenants["Alpha"], state.person)).role = "admin"

    @asynccontextmanager
    async def sessions():
        with Session(state.engine) as db:
            yield HttpDatabase(db)

    state.app = FastAPI()
    register_problem_handlers(state.app)
    actor = install_identity_http(state.app, settings=state.settings, sessions=cast(Any, sessions))
    state.actor = actor
    state.sessions = sessions
    tenant_ids = frozenset(state.tenants[name] for name in ("Alpha", "Other"))
    state.intake = SimpleNamespace(policy=SimpleNamespace(tenant_ids=tenant_ids))
    install_sales_xray_workspaces_http(
        state.app,
        settings=state.settings,
        require_actor=actor,
        intake=cast(Any, state.intake) if state.configured else None,
    )
    return state


async def get(state, token=TOKEN, query=""):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=state.app),
        base_url="https://learner.authorityclosers.test",
    ) as client:
        return await client.get(
            "/v1/me/sales-xray-workspaces" + query,
            headers={} if token is None else {"cookie": f"ac_session={token}"},
        )


@pytest.mark.parametrize("selected", [None, "Beta", "Alpha", "Other"])
@pytest.mark.parametrize("state", [True, False], indirect=True)
async def test_exact_directory_is_read_only_and_hides_operations(state, selected):
    selected_id = None if selected is None else state.tenants[selected]
    with Session(state.engine) as db, db.begin():
        db.get(IdentitySession, state.session).selected_tenant_id = selected_id
    writes = []

    @event.listens_for(state.engine, "before_cursor_execute")
    def capture(_connection, _cursor, statement, _parameters, _context, _many):
        if statement.split()[0].upper() in {"INSERT", "UPDATE", "DELETE"}:
            writes.append(statement)

    response = await get(state)
    assert response.status_code == 200
    assert response.json() == {
        "selected_tenant_id": str(selected_id) if selected in {"Beta", "Alpha"} else None,
        "workspaces": [
            {
                "tenant_id": str(state.tenants["Beta"]),
                "kind": "personal",
                "name": "Personal",
                "role": None,
                "sales_xray_enabled": True,
                "logo_url": None,
            },
            {
                "tenant_id": str(state.tenants["Alpha"]),
                "kind": "organisation",
                "name": "Alpha",
                "role": "admin",
                "sales_xray_enabled": True,
                "logo_url": None,
            },
        ],
    }
    assert "no-store" in response.headers["cache-control"]
    assert "set-cookie" not in response.headers and writes == []
    with Session(state.engine) as db:
        identity = db.get(IdentitySession, state.session)
        assert identity.selected_tenant_id == selected_id
        assert identity.last_seen_at is None and identity.revision == 0


@pytest.mark.parametrize(
    "role",
    ["owner", "admin", "manager", "member", "viewer", "finance", "learner", "support"],
)
async def test_role_mapping_for_organisation_without_an_explicit_policy(state, role):
    state.intake.policy.tenant_ids = frozenset({state.tenants["Other"]})
    with Session(state.engine) as db, db.begin():
        db.get(Membership, (state.tenants["Alpha"], state.person)).role = role
    choice = (await get(state)).json()["workspaces"][1]
    # Every organisation role is passed through as it is (team audit B11/B12, 8 Dec
    # 2026: Sales manager, Viewer and Finance read as Seller, and a manager's
    # teammate's call answered 404); only a role outside the organisation's reads Seller.
    org_roles = {"owner", "admin", "manager", "member", "viewer", "finance"}
    assert choice["role"] == (role if role in org_roles else "member")
    assert choice["sales_xray_enabled"] is True


@pytest.mark.parametrize("excluded", ["inactive", "ended", "processing", "unregistered", "tenant"])
async def test_ineligible_organisation_is_omitted(state, excluded):
    with Session(state.engine) as db, db.begin():
        membership = db.get(Membership, (state.tenants["Alpha"], state.person))
        if excluded in {"inactive", "ended"}:
            membership.status, membership.ended_at = "inactive", datetime.now(UTC)
        elif excluded == "processing":
            membership.role = "processing"
        elif excluded == "unregistered":
            db.delete(db.get(Organisation, state.tenants["Alpha"]))
        else:
            db.get(Tenant, state.tenants["Alpha"]).status = "suspended"
    response = await get(state)
    assert response.status_code == 200
    assert [w["kind"] for w in response.json()["workspaces"]] == ["personal"]


@pytest.mark.parametrize("token", [None, "bad"])
async def test_session_required(state, token):
    assert (await get(state, token)).status_code == 401


async def test_caller_cannot_supply_a_subject(state):
    assert (await get(state, query="?person_id=other")).status_code == 422


async def test_strict_response(state):
    body = (await get(state)).json()
    for target in (body, body["workspaces"][0]):
        target["extra"] = "forbidden"
        with pytest.raises(ValidationError):
            SalesXrayWorkspacesResponse.model_validate_json(json.dumps(body))
        del target["extra"]


async def test_live_registry_is_the_served_set_and_new_organisations_need_no_restart(state):
    with Session(state.engine) as db:
        served = await sales_xray_served_tenant_ids(state.settings, None, HttpDatabase(db))
        assert served == frozenset(state.tenants[n] for n in ("Beta", "Alpha", "Inactive"))
        for name in ("Other", "Suspended", "Deleted"):
            assert not await sales_xray_workspace_served(
                HttpDatabase(db), state.settings, state.tenants[name]
            )
    new_id = uuid4()
    with Session(state.engine) as db, db.begin():
        db.add(Tenant(id=new_id, name="Created after API startup", slug=new_id.hex))
        db.flush()
        db.add(
            Organisation(
                tenant_id=new_id, creation_command_id=uuid4(), domain_verification_token="f" * 43
            )
        )
        db.add(Membership(tenant_id=new_id, person_id=state.person, role="owner"))
    body = (await get(state)).json()
    assert (
        next(w for w in body["workspaces"] if w["tenant_id"] == str(new_id))["sales_xray_enabled"]
        is True
    )
    with Session(state.engine) as db, db.begin():
        db.get(Tenant, new_id).status = "suspended"
    assert str(new_id) not in {w["tenant_id"] for w in (await get(state)).json()["workspaces"]}


def test_legacy_two_argument_installation_remains_synchronous(state):
    assert sales_xray_served_tenant_ids(state.settings, state.intake) == frozenset(
        state.tenants[n] for n in ("Beta", "Alpha")
    )
    assert sales_xray_served_tenant_ids(state.settings, None) == frozenset({state.tenants["Beta"]})


async def test_directory_logos_are_member_scoped_and_do_not_select_workspace(state):
    from ac_platform.media.local_avatar_runtime import LocalAvatarRuntime
    from ac_platform.organisations.settings import logo_key

    logo, other_logo = uuid4(), uuid4()
    with Session(state.engine) as db, db.begin():
        db.get(Organisation, state.tenants["Alpha"]).logo_id = logo
        db.get(Organisation, state.tenants["Suspended"]).logo_id = other_logo
        db.get(IdentitySession, state.session).selected_tenant_id = state.tenants["Beta"]
    body = (await get(state)).json()
    assert body["workspaces"][0]["logo_url"] is None
    url = body["workspaces"][1]["logo_url"]
    assert url == f"/v1/me/sales-xray-workspaces/{state.tenants['Alpha']}/logo/{logo}"
    read = []
    # Only byte delivery is stubbed; canonical cookie auth and membership queries run.
    runtime = object.__new__(LocalAvatarRuntime)
    object.__setattr__(
        runtime, "storage", SimpleNamespace(read=lambda key: read.append(key) or b"webp")
    )
    state.app.state.organisation_avatar_runtime = runtime
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=state.app),
        base_url="https://learner.authorityclosers.test",
    ) as client:
        headers = {"cookie": f"ac_session={TOKEN}"}
        response = await client.get(url, headers=headers)
        assert response.status_code == 200 and response.content == b"webp"
        assert response.headers["content-type"] == "image/webp"
        assert "no-store" in response.headers["cache-control"]
        assert response.headers["vary"] == "Cookie"
        assert response.headers["cross-origin-resource-policy"] == "same-origin"
        assert (await client.get(url)).status_code == 401
        assert (
            await client.get(url, headers={"cookie": f"ac_session={OTHER_TOKEN}"})
        ).status_code == 404
        assert all(
            item["logo_url"] is None
            for item in (await get(state, token=OTHER_TOKEN)).json()["workspaces"]
        )
        other = f"/v1/me/sales-xray-workspaces/{state.tenants['Suspended']}/logo/{other_logo}"
        assert (await client.get(other, headers=headers)).status_code == 404
        assert (
            await client.get(url.replace(str(logo), str(uuid4())), headers=headers)
        ).status_code == 404
        with Session(state.engine) as db, db.begin():
            membership = db.get(Membership, (state.tenants["Alpha"], state.person))
            membership.status = "inactive"
            membership.ended_at = datetime.now(UTC)
        assert (await client.get(url, headers=headers)).status_code == 404
    assert read == [logo_key(state.tenants["Alpha"], logo)]
    with Session(state.engine) as db:
        assert db.get(IdentitySession, state.session).selected_tenant_id == state.tenants["Beta"]


@pytest.mark.parametrize("count", [0, 1, 2])
@pytest.mark.parametrize(
    "client_kind", ["Browser", "Android SalesXrayApp/1", "iPhone SalesXrayApp/1"]
)
async def test_company_only_existing_session(state, count, client_kind):
    """Read the old client's exact APIs using its existing selected learner cookie."""
    from pydantic import AnyHttpUrl

    origin = "https://sales.example.test"
    state.settings.sales_xray_app_url = AnyHttpUrl(origin)
    state.settings.sales_xray_companies_only = True
    public = state.tenants["Beta"]
    company = state.tenants["Alpha"]
    with Session(state.engine) as db, db.begin():
        db.get(IdentitySession, state.session).selected_tenant_id = public
        if count == 0:
            db.get(Membership, (company, state.person)).role = "processing"
        if count == 2:
            second = uuid4()
            db.add(Tenant(id=second, slug="second", name="Second"))
            db.flush()
            db.add(
                Organisation(
                    tenant_id=second,
                    creation_command_id=uuid4(),
                    domain_verification_token="g" * 43,
                )
            )
            db.add(Membership(tenant_id=second, person_id=state.person, role="member"))
    expected = str(company) if count == 1 else None
    headers = {"origin": origin, "user-agent": client_kind, "cookie": f"ac_session={TOKEN}"}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=state.app), base_url=origin, headers=headers
    ) as client:
        for route in ("/v1/me/workspaces", "/v1/me/sales-xray-workspaces"):
            response = await client.get(route)
            assert response.status_code == 200
            data = response.json()
            assert data["selected_tenant_id"] == expected
            assert len(data["workspaces"]) == count
            assert str(public) not in response.text
        assert (await client.get("/v1/context")).json()["tenant_id"] == expected
        old = await client.post("/v1/context", json={"tenant_id": str(public)})
        if client_kind == "Browser":
            assert old.status_code == 403
        else:
            assert old.status_code == 200
            assert old.json()["tenant_id"] == expected
        if count == 2:
            chosen = await client.post("/v1/context", json={"tenant_id": str(second)})
            assert chosen.status_code == 200
            assert (await client.get("/v1/me/workspaces")).json()["selected_tenant_id"] == str(
                second
            )
        with Session(state.engine) as db:
            assert db.get(Membership, (public, state.person)).status == "active"
            assert db.get(IdentitySession, state.session).selected_tenant_id == (
                second if count == 2 else public
            )


@pytest.mark.parametrize("enabled", [False, True])
async def test_learner_session_keeps_its_context_and_sales_rollback(state, enabled):
    from pydantic import AnyHttpUrl

    state.settings.sales_xray_companies_only = enabled
    state.settings.sales_xray_app_url = AnyHttpUrl("https://sales.example.test")
    public = state.tenants["Beta"]
    with Session(state.engine) as db, db.begin():
        db.get(IdentitySession, state.session).selected_tenant_id = public
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=state.app), headers={"cookie": f"ac_session={TOKEN}"}
    ) as client:
        learner = await client.get("https://learner.authorityclosers.test/v1/context")
        assert learner.json()["tenant_id"] == str(public)
        sales = await client.get("https://sales.example.test/v1/me/sales-xray-workspaces")
        assert (sales.headers.get("x-sx-companies-only") == "1") is enabled
        assert (str(public) in sales.text) is (not enabled)
        assert sales.json()["selected_tenant_id"] == str(
            state.tenants["Alpha"] if enabled else public
        )


@pytest.mark.parametrize("enabled", [True, False])
async def test_learner_courses_practice_and_certificate_keep_the_same_actor(
    state, monkeypatch, enabled
):
    from pydantic import AnyHttpUrl

    from ac_platform.http import certificates
    from ac_platform.http.course import install_course_http
    from ac_platform.http.practice import install_practice_http
    from tests.unit.http.test_certificate_routes import _CertificateStore, _seed

    state.settings.sales_xray_companies_only = enabled
    state.settings.sales_xray_app_url = AnyHttpUrl("https://sales.example.test")
    state.settings.practice_arcade_preview_enabled = True
    public = state.tenants["Beta"]
    with Session(state.engine) as db, db.begin():
        db.get(IdentitySession, state.session).selected_tenant_id = public
    cert, snapshot, event = _seed(tenant_id=public, person_id=state.person)
    store = _CertificateStore(cert, snapshot, event)
    monkeypatch.setattr(certificates, "SqlAlchemyCertificateRepository", lambda _db: store)

    async def run_sync(self, operation):
        return operation(self.database)

    monkeypatch.setattr(HttpDatabase, "run_sync", run_sync, raising=False)
    certificates.install_certificate_http(state.app, require_actor=state.actor)
    install_practice_http(state.app, settings=state.settings, require_actor=state.actor)
    install_course_http(
        state.app, settings=state.settings, sessions=state.sessions, require_actor=state.actor
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=state.app),
        base_url="https://learner.authorityclosers.test",
        headers={"cookie": f"ac_session={TOKEN}"},
    ) as client:
        assert (await client.get("/v1/programs")).json()["items"] == []
        assert (await client.get("/v1/practice/sets")).json()["items"]
        assert (await client.get(f"/v1/certificates/{cert.id}")).json()["status"] == "issued"
        assert (await client.get("/v1/context")).json()["tenant_id"] == str(public)
