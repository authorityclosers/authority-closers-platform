"""A Meta lead arrives with its campaign, ad set and ad (owner, 8 Dec 2026), on PostgreSQL.

Graph's lead names the ad and nothing more; the webhook names the ad too. The ad's own record
(read with the workspace's Continue with Meta token) gives the ad set and campaign, and the
lead is filed with them, so the Leads filter lists them. Meta is faked."""

import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import select

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.connectors import meta, meta_capi, meta_pull
from ac_platform.lead_desk.connectors.http import install_connectors_http
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadSource
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_lead_desk_meta_test_leads_postgresql import (
    ENV,
    PAGE_TOKEN,
    _signed,
    postgres_harness,  # noqa: F401 - the module's PostgreSQL fixture
)
from tests.database.test_lead_desk_postgresql import _organisation

ADS_TOKEN = "ads-token"  # noqa: S105 - a fake connection token
WEBHOOKED = "400000000000001"
PULLED = "400000000000002"


def _lead(lead_id: str, number: int) -> dict[str, Any]:
    return {
        "id": lead_id,
        "created_time": time.strftime("%Y-%m-%dT%H:%M:%S+0000", time.gmtime()),
        "form_id": "fa",
        "is_organic": False,
        "ad_id": "A1",  # Graph names the ad, and nothing above it
        "field_data": [
            {"name": "full_name", "values": [f"Fictional Buyer {number}"]},
            {"name": "phone_number", "values": [f"+91999900{number:04d}"]},
        ],
    }


class FakeGraph:
    reads: list[tuple[str, str]] = []

    def __init__(self, cfg: meta.MetaConfig, client: Any = None) -> None:
        self.cfg = cfg

    async def lead(self, leadgen_id: str, page_token: str) -> dict[str, Any]:
        return _lead(leadgen_id, 1)

    async def ad_lineage(self, ad_id: str, token: str) -> dict[str, str]:
        FakeGraph.reads.append((ad_id, token))
        return {
            "ad_name": "Clip",
            "adset_id": "S1",
            "adset_name": "Set one",
            "campaign_id": "C1",
            "campaign_name": "AI Video | 08 Dec",
        }

    async def forms(self, page_id: str, page_token: str) -> list[dict[str, str]]:
        return [{"id": "fa", "name": "1 Dec", "status": "ACTIVE"}]

    async def recent_leads(
        self, form_ids: list[str], page_token: str, *, since: int, limit: int = 1000
    ) -> list[dict[str, Any]]:
        return [_lead(PULLED, 2)]

    async def lead_subscribed(self, page_id: str, page_token: str) -> bool:
        return True


def test_the_webhook_and_the_pull_file_the_campaign_ad_set_and_ad(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(meta, "Graph", FakeGraph)
    FakeGraph.reads = []
    cfg = meta.config()
    assert cfg is not None

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
            install_connectors_http(
                setup.app, RouteContext(settings, setup.require_actor, setup.sessions)
            )
            tenant = setup.state.tenant_id
            async with setup.sessions() as db, db.begin():
                db.add(
                    LeadSource(
                        id=uuid4(),
                        tenant_id=tenant,
                        kind="meta",
                        label="Meta · Fictional Homes",
                        token_sha256=None,
                        config={
                            "page_id": "p1",
                            "page_name": "Fictional Homes",
                            "token": meta.seal(cfg.token_key, PAGE_TOKEN, page_id="p1"),
                            "forms": "all",
                            "last_pulled_at": int(time.time()),
                        },
                        active=True,
                        received=0,
                        created_by_person_id=setup.state.person_id,
                        created_at=datetime.now(UTC),
                        updated_at=datetime.now(UTC),
                    )
                )
                box = {
                    "token": meta.seal(
                        cfg.token_key, ADS_TOKEN, page_id=meta_capi.connection_bound(tenant)
                    )
                }
                row = await db.get(LeadDeskSettings, tenant)
                if row is None:
                    db.add(
                        LeadDeskSettings(
                            tenant_id=tenant,
                            revision=1,
                            config={meta_capi.CONNECTION: box},
                            updated_by_person_id=setup.state.person_id,
                            updated_at=datetime.now(UTC),
                        )
                    )
                else:
                    row.config = {**(row.config or {}), meta_capi.CONNECTION: box}
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                body, headers = _signed(
                    {
                        "object": "page",
                        "entry": [
                            {
                                "id": "p1",
                                "changes": [
                                    {
                                        "field": "leadgen",
                                        "value": {
                                            "leadgen_id": WEBHOOKED,
                                            "page_id": "p1",
                                            "form_id": "fa",
                                            "ad_id": "A1",
                                        },
                                    }
                                ],
                            }
                        ],
                    }
                )
                hooked = await client.post(
                    "/v1/lead-desk/meta/webhook", content=body, headers=headers
                )
                assert hooked.status_code == 200 and hooked.json()["filed"] == 1, hooked.text
                async with setup.sessions() as db, db.begin():
                    source = await db.scalar(select(LeadSource))
                    assert source is not None
                    source.config = {**source.config, "last_pulled_at": 1}
                assert (
                    await meta_pull.pull_due(
                        setup.sessions, cfg, FakeGraph(cfg), now=int(time.time())
                    )
                    == 1
                )
            async with setup.sessions() as db:
                payloads = {
                    ref: payload
                    for ref, payload in (
                        await db.execute(select(Lead.source_ref, Lead.payload))
                    ).all()
                }
            for ref in (WEBHOOKED, PULLED):
                assert payloads[ref]["meta"] | {"created_time": ""} == {
                    "created_time": "",
                    "form_id": "fa",
                    "is_organic": False,
                    "ad_id": "A1",
                    "ad_name": "Clip",
                    "adset_id": "S1",
                    "adset_name": "Set one",
                    "campaign_id": "C1",
                    "campaign_name": "AI Video | 08 Dec",
                }
            assert {token for _, token in FakeGraph.reads} == {ADS_TOKEN}
        finally:
            await setup.engine.dispose()

    run(exercise())
