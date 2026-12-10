"""The native Meta connection returns its saved result after a repeated hand-off."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import httpx
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.application.settings import Settings
from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.connectors import app_return, meta
from ac_platform.lead_desk.connectors.http import install_connectors_http
from tests.unit.lead_desk_connectors.test_meta import cfg


async def test_native_meta_replay_keeps_the_active_page_and_reuses_the_result(monkeypatch):
    config = cfg()
    tenant_id, person_id = uuid4(), uuid4()
    origin = "https://app.example.test"
    page = SimpleNamespace(
        active=True,
        config={"page_id": "111", "forms": ["F1"]},
    )
    session = MagicMock(spec=AsyncSession)
    session.get.return_value = SimpleNamespace(config={})
    session.execute.return_value = MagicMock(**{"first.return_value": ("admin", None)})
    session.scalar.side_effect = [tenant_id, None, 1, tenant_id, None, tenant_id, None]
    session.scalars.return_value = MagicMock(**{"all.return_value": [page]})

    async def actor(request):
        signed_in = SimpleNamespace(tenant_id=tenant_id, person_id=person_id)
        yield SimpleNamespace(
            database=session,
            resolved=SimpleNamespace(actor=signed_in),
        )

    graph = SimpleNamespace(
        user_token=AsyncMock(
            side_effect=[
                SimpleNamespace(token=uuid4().hex, expires_at=None),
                meta.MetaError("This single-use code was already redeemed."),
            ]
        ),
        pages=AsyncMock(return_value=[{"id": "111", "name": "Demo Page", "token": "synthetic"}]),
        me=AsyncMock(return_value={"id": "account"}),
    )
    monkeypatch.setattr(meta, "Graph", lambda config: graph)
    monkeypatch.setattr(meta, "config", lambda: config)
    app = FastAPI()
    install_connectors_http(
        app,
        RouteContext(Settings(_env_file=None, sales_xray_app_url=origin), actor, MagicMock()),
    )
    verifier = "v" * 48
    state = meta.make_state(
        config.app_secret,
        tenant_id=tenant_id,
        person_id=person_id,
        app_challenge=app_return.challenge_of(verifier),
    )
    handoff = app_return.seal(config.token_key, provider="meta", code="synthetic-code", state=state)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=origin) as client:
        path = "/v1/lead-desk/meta/app-complete"
        request = {"handoff": handoff, "verifier": verifier}
        headers = {"origin": origin}
        first = await client.post(path, json=request, headers=headers)
        replay = await client.post(path, json=request, headers=headers)
        refused = await client.post(path, json={**request, "verifier": "x" * 48}, headers=headers)

    assert first.status_code == replay.status_code == 200
    assert first.json() == replay.json() == {"result": "connected"}
    assert refused.status_code == 403
    graph.user_token.assert_awaited_once()
    assert page.active and page.config["forms"] == ["F1"]
