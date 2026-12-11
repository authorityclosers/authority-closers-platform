from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from ac_platform.lead_desk.connectors import http, meta, meta_wizard
from ac_platform.lead_desk.models import Lead

NOW = datetime(2026, 12, 10, 12, tzinfo=UTC)


def viewer() -> SimpleNamespace:
    return SimpleNamespace(tenant_id=uuid4(), person_id=uuid4())


def test_only_live_pages_or_this_viewers_recent_grants_are_selectable() -> None:
    actor = viewer()
    desk: Any = SimpleNamespace(now=NOW, tenant_id=actor.tenant_id, viewer=actor)
    token = {"v": 1}
    candidate = {"by": str(actor.person_id), "until": int(NOW.timestamp()) + 1}

    def page(*, active: bool = True, **config: object) -> Any:
        return SimpleNamespace(active=active, tenant_id=actor.tenant_id, config=config)

    assert meta_wizard.visible(page(token=token), desk)
    assert not meta_wizard.visible(page(token=token, active=False), desk)
    assert not meta_wizard.visible(page(token=token, removed=True), desk)
    assert not meta_wizard.visible(page(), desk)
    assert meta_wizard.visible(page(token=token, active=False, wizard_candidate=candidate), desk)
    assert not meta_wizard.visible(
        page(token=token, active=False, wizard_candidate={**candidate, "by": str(uuid4())}),
        desk,
    )
    assert not meta_wizard.visible(
        page(token=token, active=False, wizard_candidate={**candidate, "until": 1}), desk
    )
    elsewhere = page(token=token)
    elsewhere.tenant_id = uuid4()
    assert not meta_wizard.visible(elsewhere, desk)


def test_login_pages_must_match_the_grants_for_both_page_and_lead_access() -> None:
    pages = [{"id": "1"}, {"id": "2"}, {"id": "3"}]
    token = {
        "is_valid": True,
        "granular_scopes": [
            {"scope": "leads_retrieval", "target_ids": ["1", "2"]},
            {"scope": "pages_manage_metadata", "target_ids": ["2", "3"]},
            {"scope": "pages_manage_ads", "target_ids": ["2"]},
        ],
    }
    assert meta_wizard.scope_grants(pages, token) == [{"id": "2"}]
    assert meta_wizard.scope_grants(pages, {"is_valid": True}) == []
    assert meta_wizard.scope_grants(pages[:1], {"is_valid": True}) == pages[:1]
    assert meta_wizard.scope_grants(pages, {**token, "is_valid": False}) == []


def test_recent_ad_and_created_signals_do_not_promote_test_forms() -> None:
    made = (NOW - timedelta(days=6)).isoformat()
    form = {"name": "Wakad Launch", "status": "ACTIVE", "created_time": made}
    hide_test = {**form, "name": "Test form"}
    active = meta_wizard.Rollup(ad_leads_30=2, ad_leads_90=2)
    no_ads = meta_wizard.Rollup(last_lead_at=NOW)
    assert meta_wizard.placement(form, active, page_running=False, now=NOW)[0] == "suggested"
    assert (
        meta_wizard.placement(form, meta_wizard.Rollup(), page_running=True, now=NOW)[0]
        == "suggested"
    )
    assert meta_wizard.placement(hide_test, no_ads, page_running=True, now=NOW)[0] == "old"
    assert meta_wizard.placement(form, no_ads, page_running=True, now=NOW)[0] == "old"
    assert (
        meta_wizard.placement({**form, "status": "ARCHIVED"}, active, page_running=True, now=NOW)[0]
        == "old"
    )


@pytest.mark.asyncio
async def test_rollup_counts_recent_real_submissions_by_form_and_workspace() -> None:
    actor = viewer()
    engine = create_engine("sqlite://")
    with engine.begin() as connection:
        connection.execute(
            text("""
            CREATE TABLE lead_desk_leads (
                id TEXT, tenant_id TEXT, source TEXT, test_data BOOLEAN, payload JSON,
                created_at TIMESTAMP, received_at TIMESTAMP
            )
        """)
        )
        for tenant, form, days, test, campaign in [
            (actor.tenant_id, "1", 1, False, "Current"),
            (actor.tenant_id, "1", 9, False, "Earlier"),
            (actor.tenant_id, "1", 45, False, "Last month"),
            (actor.tenant_id, "1", 0, True, "TEST"),
            (actor.tenant_id, "2", 0, False, "Other form"),
            (uuid4(), "1", 0, False, "Other workspace"),
        ]:
            connection.execute(
                text("""
                    INSERT INTO lead_desk_leads VALUES
                    (:id, :org, 'meta', :test, json_object('meta', json_object(
                        'form_id', :form, 'ad_id', '123', 'is_organic', 'false',
                        'campaign_name', :campaign)), :created, :received)
                """),
                {
                    "id": uuid4().hex,
                    "org": tenant.hex,
                    "test": test,
                    "form": form,
                    "campaign": campaign,
                    "created": NOW,
                    "received": NOW - timedelta(days=days),
                },
            )

        async def execute(statement: Any) -> Any:
            return connection.execute(statement)

        desk: Any = SimpleNamespace(
            db=SimpleNamespace(execute=execute), tenant_id=actor.tenant_id, now=NOW
        )
        stats = await meta_wizard.history(desk, {"1"})
        assert set(stats) == {"1"}
        assert (stats["1"].leads_7, stats["1"].leads_30, stats["1"].ad_leads_30) == (1, 2, 2)
        assert stats["1"].last_campaign == "Current"
        assert stats["1"].last_lead_at == NOW - timedelta(days=1)


def test_turn_on_retries_with_same_picks_subscribe_once(monkeypatch: pytest.MonkeyPatch) -> None:
    actor = viewer()
    page = SimpleNamespace(
        id=uuid4(),
        tenant_id=actor.tenant_id,
        label="Wakad",
        active=False,
        received=0,
        last_received_at=None,
        config={
            "page_id": "12345",
            "token": {"test": True},
            "forms": "all",
            "wizard_candidate": {"by": str(actor.person_id), "until": int(NOW.timestamp()) + 86400},
        },
    )
    calls: list[str] = []

    class Database:
        async def execute(self, query: Any) -> Any:
            return SimpleNamespace(first=lambda: ("owner", SimpleNamespace(display_name="Owner")))

        async def scalar(self, query: Any) -> Any:
            statement = str(query)
            if "organisations." in statement:
                return actor.tenant_id
            return None

        async def scalars(self, query: Any) -> Any:
            return SimpleNamespace(all=lambda: [page])

        async def refresh(self, source: Any, *, with_for_update: bool) -> None:
            assert source is page and with_for_update

        async def flush(self) -> None:
            pass

    class Graph:
        async def require_lead_access(self, *args: object) -> None:
            calls.append("access")

        async def forms(self, *args: object) -> list[dict[str, str]]:
            calls.append("forms")
            return [{"id": "11111", "name": "Sales", "status": "ACTIVE"}]

        async def subscribe(self, *args: object) -> None:
            calls.append("subscribe")

    @asynccontextmanager
    async def sessions() -> AsyncIterator[Database]:
        yield Database()

    async def require_actor(request: Any) -> AsyncIterator[SimpleNamespace]:
        yield SimpleNamespace(database=Database(), resolved=SimpleNamespace(actor=actor))

    settings = SimpleNamespace(
        environment="test",
        operations_tenant_id=None,
        public_learner_tenant_id=None,
        is_sales_xray_host=lambda _host: True,
    )
    ctx: Any = SimpleNamespace(require_actor=require_actor, settings=settings, sessions=sessions)
    monkeypatch.setattr(meta, "config", lambda: SimpleNamespace(token_key=b"test"))
    monkeypatch.setattr(meta, "unseal", lambda *args, **kwargs: "test")
    monkeypatch.setattr(meta, "Graph", lambda _cfg: Graph())
    monkeypatch.setattr(http, "require_safe_origin", lambda *_: None)
    monkeypatch.setattr(http.time, "time", lambda: NOW.timestamp())
    app = FastAPI()
    http.install_connectors_http(app, ctx)
    with TestClient(app) as client:
        uri = "/v1/lead-desk/meta/pages/12345"
        body = {"wizard": True, "forms": ["11111"]}
        result = client.post(uri, json=body)
        assert result.status_code == 200, result.json()
        assert client.post(uri, json=body).json() == result.json()
        assert client.post(uri, json={**body, "forms": ["22222"]}).status_code == 422
    assert calls == ["access", "forms", "subscribe", "access", "forms"]
    assert page.config["picked_by"] == str(actor.person_id)
    assert page.config["picked_at"] == int(NOW.timestamp())


def test_copy_evidence_requires_matching_name_and_questions() -> None:
    first = {
        "id": "1",
        "name": "Homes brochure",
        "created_time": "2026-11-10T06:30:00Z",
        "questions": [{"key": "budget", "type": "CUSTOM", "label": "Budget"}],
    }
    copy = {
        **first,
        "id": "2",
        "name": "Homes brochure – copy",
        "created_time": "2026-12-10T06:00:00Z",
    }
    different = {**copy, "id": "3", "questions": [{"key": "email", "type": "EMAIL"}]}
    assert meta_wizard.possible_copies([copy, first, different]) == {"2": "Homes brochure"}


def test_organic_test_form_has_a_specific_reason() -> None:
    stats = meta_wizard.Rollup(leads_30=2, organic_leads_30=2)
    form = {"id": "1", "name": "Test brochure", "status": "ACTIVE"}
    assert meta_wizard.placement(form, stats, page_running=True, now=NOW) == (
        "old",
        "Test form with organic leads only",
    )


def test_hidden_pages_only_show_the_count_from_this_admins_setup() -> None:
    saved = {"by": "admin", "hidden_pages": 4}
    assert meta_wizard.hidden_pages(saved, "admin") == 4
    assert meta_wizard.hidden_pages(saved, "other") == 0
    assert meta_wizard.hidden_pages(None, "admin") == 0


def test_pause_keeps_the_page_and_its_chosen_forms() -> None:
    config = {"forms": ["12345"], "wizard_paused": True}
    assert not meta.wants_page_form(config, "12345")
    assert not meta.wants_page_form({"forms": "all", "wizard_paused": True}, "54321")
    assert meta.wants_page_form({**config, "wizard_paused": False}, "12345")
    assert not meta.wants_page_form({**config, "wizard_paused": False}, "54321")


def test_waiting_review_only_finds_this_pages_real_unassigned_leads() -> None:
    engine = create_engine("sqlite://")
    tenant_id, page_id = uuid4(), "12345"
    waiting_id = uuid4()
    with engine.begin() as connection:
        connection.execute(
            text("""
            CREATE TABLE lead_desk_leads (
                id TEXT, tenant_id TEXT, source TEXT, payload JSON, owner_person_id TEXT,
                test_data INTEGER, archived_at TEXT, binned_at TEXT, merged_into_id TEXT
            )
        """)
        )
        for lead_id, tenant, page, marked, owner, is_test in [
            (waiting_id, tenant_id, page_id, "yes", None, False),
            (uuid4(), uuid4(), page_id, "yes", None, False),
            (uuid4(), tenant_id, "67890", "yes", None, False),
            (uuid4(), tenant_id, page_id, "yes", uuid4().hex, False),
            (uuid4(), tenant_id, page_id, "yes", None, True),
            (uuid4(), tenant_id, page_id, None, None, False),
        ]:
            connection.execute(
                text("""
                INSERT INTO lead_desk_leads VALUES (
                    :id, :tenant, 'meta', json_object('meta', json_object(
                        'page_id', :page, 'waiting_for_form_assignment', :marked
                    )), :owner, :is_test, NULL, NULL, NULL
                )
            """),
                {
                    "id": lead_id.hex,
                    "tenant": tenant.hex,
                    "page": page,
                    "marked": marked,
                    "owner": owner,
                    "is_test": is_test,
                },
            )
        assert connection.scalars(
            meta_wizard.waiting_leads(tenant_id, page_id).with_only_columns(Lead.id)
        ).all() == [waiting_id]
