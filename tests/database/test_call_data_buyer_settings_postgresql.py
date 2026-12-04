"""Actual Admin settings handlers retain/audit explicit tenant opt-in across cap changes."""

from collections.abc import Iterator
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI, Request
from sqlalchemy import Engine, select

from ac_platform.application.settings import Settings
from ac_platform.audit.models import AuditEvent
from ac_platform.call_data.admin_http import install_call_data_admin_http
from ac_platform.http.routes import RouteContext
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_authority_postgresql import _setup
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import ROOT


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def test_admin_revision_audit_and_cap_raise_preserve_buyer_selection(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            settings = Settings(
                _env_file=None,
                environment="test",
                operations_tenant_id=setup.actor.tenant_id,
                admin_app_url="https://admin.salesxray.in",
            )
            async with setup.sessions() as db, db.begin():
                auth = SimpleNamespace(database=db, resolved=SimpleNamespace(actor=setup.actor))

                async def actor(_request: Request):
                    yield auth

                app = FastAPI()
                install_call_data_admin_http(app, RouteContext(settings, actor, None))
                origin = str(settings.admin_app_url).rstrip("/")
                async with httpx.AsyncClient(
                    transport=httpx.ASGITransport(app=app),
                    base_url=origin,
                    headers={"Origin": origin},
                ) as client:
                    before = (await client.get("/v1/admin/call-data")).json()
                    assert before["revision"] is None
                    tenant = str(uuid4())
                    disabled_config = {
                        **before["config"],
                        **{
                            p: {**before["config"][p], "enabled": False, "daily_cap_inr": 50}
                            for p in ("fast", "deep")
                        },
                    }
                    disabled = await client.put(
                        "/v1/admin/call-data/settings",
                        json={"expected_revision": None, "config": disabled_config},
                    )
                    assert disabled.status_code == 200, disabled.text
                    config = {"buyer_requirements": {"tenant_ids": [tenant]}}
                    saved = await client.put(
                        "/v1/admin/call-data/settings",
                        json={"expected_revision": disabled.json()["revision"], "config": config},
                    )
                    assert saved.status_code == 200, saved.text
                    assert saved.json()["config"]["buyer_requirements"] == {"tenant_ids": [tenant]}
                    assert all(
                        saved.json()["config"][p] == disabled_config[p] for p in ("fast", "deep")
                    )
                    stale = await client.put(
                        "/v1/admin/call-data/settings",
                        json={"expected_revision": None, "config": before["config"]},
                    )
                    assert stale.status_code == 409
                    cap = await client.post(
                        "/v1/admin/call-data/raise",
                        json={
                            "expected_revision": saved.json()["revision"],
                            "pipeline": "fast",
                            "daily_cap_inr": 300,
                        },
                    )
                    assert cap.status_code == 200, cap.text
                    after = cap.json()["config"]
                    assert after["buyer_requirements"] == {"tenant_ids": [tenant]}
                    assert after["fast"]["enabled"] is False
                    assert after["deep"] == disabled_config["deep"]
                    view = (await client.get("/v1/admin/call-data")).json()
                    assert view["history"][0]["buyer_requirements"] == {"tenant_ids": [tenant]}
                    bad = await client.put(
                        "/v1/admin/call-data/settings",
                        json={
                            "expected_revision": cap.json()["revision"],
                            "config": {**after, "buyer_requirements": {"tenant_ids": ["*"]}},
                        },
                    )
                    assert bad.status_code == 422
                events = list(
                    await db.scalars(
                        select(AuditEvent).where(
                            AuditEvent.action.in_(
                                ["call_data.settings_saved", "call_data.cap_raised"]
                            )
                        )
                    )
                )
                assert len(events) == 3
                assert all(
                    event.payload["new"]["buyer_requirements"] == {"tenant_ids": [tenant]}
                    for event in events
                    if event.payload["revision"] != disabled.json()["revision"]
                )
        finally:
            await setup.engine.dispose()

    run(exercise())
