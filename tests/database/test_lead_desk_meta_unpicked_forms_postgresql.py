"""A Page set to picked forms keeps every other form's leads, parked, on PostgreSQL.

9 Dec 2026: a Page connected for "picked forms" silently dropped the leads of every
form it was not set to take (webhook and pull alike). Now such a lead is stored on
Cold, given to nobody, and counted per form on the Page, by webhook and by the pull;
the Page's pick list is not changed.
"""

import base64
import hashlib
import hmac
import json
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import select

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.connectors import meta, meta_pull
from ac_platform.lead_desk.connectors.http import install_connectors_http
from ac_platform.lead_desk.models import Lead, LeadSource
from ac_platform.lead_desk.sides import COLD
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_lead_desk_postgresql import _organisation

KEY = base64.urlsafe_b64encode(b"k" * 32).decode()
ENV = {
    "AC_META_APP_ID": "1234567890",
    "AC_META_APP_SECRET": "app-secret",
    "AC_META_LOGIN_CONFIG_ID": "987654321",
    "AC_META_WEBHOOK_VERIFY_TOKEN": "verify-me",
    "AC_LEAD_DESK_TOKEN_KEY": KEY,
}
PAGE_TOKEN = "page-token-1"  # noqa: S105 - a fake Page's token


PERSON = {
    "id": "200000000000002",
    "created_time": time.strftime("%Y-%m-%dT%H:%M:%S+0000", time.gmtime()),
    "form_id": "fb",
    "is_organic": False,
    "platform": "fb",
    "ad_id": "300000000000001",
    "field_data": [
        {"name": "full_name", "values": ["Fictional Person"]},
        {"name": "phone_number", "values": ["+919999000001"]},
    ],
}


class FakeGraph:
    """Meta's Graph API for one Page with two forms: fa (picked) and fb (not picked)."""

    def __init__(self, cfg: meta.MetaConfig, client: Any = None) -> None:
        self.cfg = cfg

    async def lead(self, leadgen_id: str, page_token: str) -> dict[str, Any]:
        assert page_token == PAGE_TOKEN
        return {PERSON["id"]: PERSON}[leadgen_id]

    async def forms(self, page_id: str, page_token: str) -> list[dict[str, str]]:
        return [
            {"id": "fa", "name": "Enquiry", "status": "ACTIVE"},
            {"id": "fb", "name": "Backup form", "status": "ACTIVE"},
        ]

    async def recent_leads(
        self, form_ids: list[str], page_token: str, *, since: int, limit: int = 1000
    ) -> list[dict[str, Any]]:
        return [PULLED] if "fb" in form_ids else []

    async def lead_subscribed(self, page_id: str, page_token: str) -> bool:
        return True

    async def subscribe(self, page_id: str, page_token: str) -> None:
        raise AssertionError("a Page that kept its webhook is not subscribed again")


PULLED = {
    **PERSON,
    "id": "200000000000009",
    "field_data": [
        {"name": "full_name", "values": ["Fictional Second"]},
        {"name": "phone_number", "values": ["+919999000002"]},
    ],
}


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


def _signed(payload: dict[str, Any]) -> tuple[bytes, dict[str, str]]:
    body = json.dumps(payload).encode()
    digest = hmac.new(ENV["AC_META_APP_SECRET"].encode(), body, hashlib.sha256).hexdigest()
    return body, {"content-type": "application/json", "x-hub-signature-256": f"sha256={digest}"}


def test_a_picked_forms_page_parks_other_forms_leads(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(meta, "Graph", FakeGraph)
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
            source_id = uuid4()
            async with setup.sessions() as db, db.begin():
                db.add(
                    LeadSource(
                        id=source_id,
                        tenant_id=setup.state.tenant_id,
                        kind="meta",
                        label="Meta · Fictional Homes",
                        token_sha256=None,
                        config={
                            "page_id": "p1",
                            "page_name": "Fictional Homes",
                            "token": meta.seal(cfg.token_key, PAGE_TOKEN, page_id="p1"),
                            "forms": ["fa"],
                            "last_pulled_at": int(time.time()),
                        },
                        active=True,
                        received=0,
                        created_by_person_id=setup.state.person_id,
                        created_at=datetime.now(UTC),
                        updated_at=datetime.now(UTC),
                    )
                )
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
                                            "leadgen_id": PERSON["id"],
                                            "page_id": "p1",
                                            "form_id": "fb",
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
                assert hooked.status_code == 200, hooked.text
                assert hooked.json() == {"received": 1, "filed": 1}

                # The scheduled pull reads the other form too and parks its lead.
                async with setup.sessions() as db, db.begin():
                    source = await db.get(LeadSource, source_id)
                    assert source is not None
                    source.config = {**source.config, "last_pulled_at": 1}
                assert (
                    await meta_pull.pull_due(
                        setup.sessions, cfg, FakeGraph(cfg), now=int(time.time())
                    )
                    == 1
                )

                async with setup.sessions() as db:
                    rows = (
                        await db.execute(
                            select(Lead.source_ref, Lead.owner_person_id, Lead.pipeline)
                        )
                    ).all()
                    source = await db.get(LeadSource, source_id)
                assert source is not None
                assert {ref: (owner, pipe) for ref, owner, pipe in rows} == {
                    PERSON["id"]: (None, COLD),
                    PULLED["id"]: (None, COLD),
                }
                config = source.config or {}
                assert config["forms"] == ["fa"]  # the pick list is never changed
                assert config["unpicked"]["fb"]["waiting"] == 2
                assert config["unpicked"]["fb"]["name"] == "Backup form"
                assert [form["id"] for form in config["form_list"]] == ["fa", "fb"]
        finally:
            await setup.engine.dispose()

    run(exercise())
