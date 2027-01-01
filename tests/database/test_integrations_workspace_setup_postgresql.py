"""The MCP onboarding path with OAuth and a disposable PostgreSQL database."""

import asyncio
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import func, select, update

from ac_platform.audit.models import AuditEvent
from ac_platform.integrations import lead_imports, tiers
from ac_platform.integrations.scopes import WORKSPACE_SETUP
from ac_platform.lead_desk import sla
from ac_platform.lead_desk.models import LeadDeskSettings, LeadSource
from ac_platform.tenancy.models import Membership, Organisation, Tenant
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_integrations_platform_apps_postgresql import (
    HOST_RETURN,
    WRITE,
    _connect,
    _install,
    _personal_connection_unavailable,
    _pkce,
)
from tests.database.test_lead_desk_postgresql import _organisation


@pytest.fixture(scope="module")
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


async def _register(server: httpx.AsyncClient) -> dict[str, Any]:
    made = await server.post(
        "/v1/oauth/register",
        json={"client_name": "Test setup app", "redirect_uris": [HOST_RETURN]},
    )
    assert made.status_code == 201
    return made.json()


async def _mcp(
    server: httpx.AsyncClient, bearer: dict[str, str], method: str, **params: Any
) -> Any:
    result = await server.post(
        "/v1/mcp",
        headers=bearer,
        json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params},
    )
    assert result.status_code == 200
    return result.json()["result"]


async def _tool(
    server: httpx.AsyncClient, bearer: dict[str, str], tool: str, *, refused: str = "", **args: Any
) -> Any:
    result = await _mcp(server, bearer, "tools/call", name=tool, arguments=args)
    if refused:
        assert result["isError"] and refused in result["content"][0]["text"]
        return result
    assert not result["isError"], result
    return result["structuredContent"]


def _bearer(tokens: dict[str, Any]) -> dict[str, str]:
    return {"Authorization": f"Bearer {tokens['access_token']}"}


def test_owner_onboards_and_imports_with_audited_setup(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        tenant_id, person_id = setup.state.tenant_id, setup.state.person_id
        other_id = uuid4()
        try:
            await _organisation(setup)
            async with setup.sessions() as db, db.begin():
                await db.execute(
                    update(Membership)
                    .where(Membership.tenant_id == tenant_id, Membership.person_id == person_id)
                    .values(role="owner")
                )
                db.add(Tenant(id=other_id, slug=other_id.hex, name="Independent workspace"))
                await db.flush()
                db.add(
                    Organisation(
                        tenant_id=other_id,
                        creation_command_id=uuid4(),
                        domain_verification_token=uuid4().hex * 2,
                    )
                )
                db.add(
                    LeadSource(
                        id=uuid4(),
                        tenant_id=other_id,
                        kind="meta",
                        label="Other Page",
                        config={"page_id": "other", "token": {}, "forms": "all"},
                        active=True,
                        received=0,
                        created_by_person_id=person_id,
                        created_at=setup.state.now,
                        updated_at=setup.state.now,
                    )
                )
            _install(setup, setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()}))
            transport = httpx.ASGITransport(app=setup.app)
            async with (
                httpx.AsyncClient(transport=transport, base_url=ORIGIN) as person,
                httpx.AsyncClient(transport=transport, base_url=ORIGIN) as server,
            ):
                person.cookies.set(setup.settings.session_cookie_name, setup.token)
                discovery = await server.get("/.well-known/oauth-protected-resource/v1/mcp")
                assert WORKSPACE_SETUP in discovery.json()["scopes_supported"]
                client = await _register(server)
                _, old_tokens, _ = await _connect(person, server, client, HOST_RETURN, "leads:read")
                consent, tokens, _ = await _connect(
                    person, server, client, HOST_RETURN, f"leads:read leads:write {WORKSPACE_SETUP}"
                )
                assert {
                    "key": WORKSPACE_SETUP,
                    "label": "Set up your organisation's company details and lead rules",
                } in consent["scopes"]
                assert WORKSPACE_SETUP in tokens["scope"].split()
                bearer = _bearer(tokens)
                old_tools = (await _mcp(server, _bearer(old_tokens), "tools/list"))["tools"]
                assert {"get_setup", "setup_workspace"}.isdisjoint(t["name"] for t in old_tools)
                assert {"import_leads", "get_setup", "setup_workspace"} <= {
                    t["name"] for t in (await _mcp(server, bearer, "tools/list"))["tools"]
                }

                initial = await _tool(server, bearer, "get_setup")
                assert initial["workspace"]["id"] == str(tenant_id)
                assert initial["checklist"]["total"] == 5 and initial["checklist"]["done"] == 0
                assert initial["logo_upload_url"].endswith("/settings/organisation")
                payload = {
                    "request_id": "onboarding-001",
                    "name": "Fictional company",
                    "address": "1 Sample Street",
                    "industry": "Training",
                    "lead_sources": ["Meta Ads", "Expo"],
                    "lead_handling": "Call on arrival",
                    "first_call_minutes": 60,
                }
                preview = await _tool(server, bearer, "setup_workspace", preview=True, **payload)
                assert preview["preview"] and preview["after"]["first_call"]["minutes"] == 60
                assert await _tool(server, bearer, "get_setup") == initial
                async with setup.sessions() as db:
                    assert await db.get(LeadDeskSettings, tenant_id) is None
                    count = await db.scalar(
                        select(func.count())
                        .select_from(AuditEvent)
                        .where(
                            AuditEvent.tenant_id == tenant_id,
                            AuditEvent.action == "organisation.setup_changed",
                        )
                    )
                    assert count == 0
                saves = await asyncio.gather(
                    _tool(server, bearer, "setup_workspace", **payload),
                    _tool(server, bearer, "setup_workspace", **payload),
                )
                saved, retry = sorted(saves, key=lambda answer: answer.get("replayed", False))
                assert saved["can_undo"] and saved["after"] == preview["after"]
                assert retry == {**saved, "replayed": True}
                await _tool(
                    server,
                    bearer,
                    "setup_workspace",
                    refused="409",
                    **{**payload, "address": "Other address"},
                )
                await _tool(
                    server,
                    bearer,
                    "setup_workspace",
                    refused="422",
                    **{**payload, "tenant_id": str(other_id)},
                )
                current = await _tool(server, bearer, "get_setup")
                assert current["profile"]["name"] == payload["name"]
                assert current["profile"]["address"] == payload["address"]
                assert current["lead_sources"] == payload["lead_sources"]
                assert current["lead_handling"] == payload["lead_handling"]
                assert current["first_call_goal"] == {
                    "on": True,
                    "minutes": 60,
                    "alert_managers": False,
                }

                async with setup.sessions() as db:
                    row = await db.get(LeadDeskSettings, tenant_id)
                    assert sla.read(row.config) == sla.SlaSettings(True, 60, False)
                    assert (await db.get(Tenant, other_id)).name == "Independent workspace"
                    assert await db.get(LeadDeskSettings, other_id) is None
                    event = (
                        await db.scalars(
                            select(AuditEvent).where(
                                AuditEvent.tenant_id == tenant_id,
                                AuditEvent.action == "organisation.setup_changed",
                            )
                        )
                    ).one()
                    assert event.actor_person_id == person_id
                    assert event.payload["provenance"]["app"] == "Test setup app"
                    assert event.payload["after"] == saved["after"]

                job = await _tool(
                    server,
                    bearer,
                    "import_leads",
                    request_id="onboard-leads",
                    leads=[{"name": "Sample lead", "phone": "+919876500001"}],
                )
                assert await lead_imports.process_next(setup.sessions, app_url=ORIGIN)
                receipt = await _tool(server, bearer, "get_lead_import", import_id=job["id"])
                assert receipt["status"] == "done" and receipt["created"] == 1
                listing = await _tool(server, bearer, "list_leads")
                assert len(listing["leads"]) == 1

                # An undo is previewable, then restores the same fields atomically.
                undo = {"request_id": "undo-onboarding", "undo_request_id": payload["request_id"]}
                assert (await _tool(server, bearer, "setup_workspace", preview=True, **undo))[
                    "after"
                ] == saved["before"]
                await _tool(server, bearer, "setup_workspace", **undo)
                restored = await _tool(server, bearer, "get_setup")
                assert restored["profile"] == initial["profile"]
                assert restored["lead_sources"] == [] and restored["first_call_goal"] is None

                # A token keeps its scopes but loses setup as soon as the role changes.
                async with setup.sessions() as db, db.begin():
                    await db.execute(
                        update(Membership)
                        .where(Membership.tenant_id == tenant_id, Membership.person_id == person_id)
                        .values(role="member")
                    )
                for tool in ("get_setup", "setup_workspace"):
                    await _tool(server, bearer, tool, refused="Only owners and admins")
                seller_consent, seller_tokens, _ = await _connect(
                    person, server, client, HOST_RETURN, f"leads:read {WORKSPACE_SETUP}"
                )
                assert [item["key"] for item in seller_consent["scopes"]] == ["leads:read"]
                assert seller_tokens["scope"] == "leads:read"
        finally:
            tiers.forget_platform()
            await setup.engine.dispose()

    run(exercise())


@pytest.mark.parametrize("companies_only", [False, True])
def test_personal_connection_explains_where_to_import(
    postgres_harness: Any, tmp_path: Path, companies_only: bool
) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path, companies_only=companies_only)
        try:
            _install(setup, setup.settings)
            transport = httpx.ASGITransport(app=setup.app)
            async with (
                httpx.AsyncClient(transport=transport, base_url=ORIGIN) as person,
                httpx.AsyncClient(transport=transport, base_url=ORIGIN) as server,
            ):
                person.cookies.set(setup.settings.session_cookie_name, setup.token)
                client = await _register(server)
                _, challenge = _pkce()
                ask = {
                    "client_id": client["client_id"],
                    "redirect_uri": HOST_RETURN,
                    "scope": WORKSPACE_SETUP,
                    "code_challenge": challenge,
                    "code_challenge_method": "S256",
                    "response_type": "code",
                }
                for route in ("check", "decision"):
                    denied = await person.post(
                        f"/v1/oauth/authorize/{route}",
                        headers=WRITE,
                        json={**ask, **({"approve": True} if route == "decision" else {})},
                    )
                    assert denied.status_code == 403
                if companies_only:
                    await _personal_connection_unavailable(
                        person, client, HOST_RETURN, f"calls:read {WORKSPACE_SETUP}"
                    )
                    return
                _, tokens, _ = await _connect(
                    person, server, client, HOST_RETURN, f"calls:read {WORKSPACE_SETUP}"
                )
                assert tokens["scope"] == "calls:read"
                bearer = _bearer(tokens)
                response = await _tool(server, bearer, "get_setup")
                assert response["workspace"]["kind"] == "personal"
                assert "Create an organisation" in response["next_step"]
                assert "reconnect" in response["next_step"] and not response["can_import_leads"]
                await _tool(server, bearer, "setup_workspace", refused="Leads need an organisation")
        finally:
            tiers.forget_platform()
            await setup.engine.dispose()

    run(exercise())
