"""Two people saving different parts of a company's settings at once: both saves stay.

All of a company's settings stand in one row that every writer saves whole, so a writer has
to start from the row as it is once it holds the lock, not from what it read before.
"""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import select, update

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.connectors import meta, meta_capi
from ac_platform.lead_desk.connectors.http import install_connectors_http
from ac_platform.lead_desk.models import LeadDeskSettings, LeadSource
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_lead_desk_meta_callback_replay_postgresql import OnceGraph
from tests.database.test_lead_desk_meta_postgresql import ENV, META, WRITE
from tests.database.test_lead_desk_postgresql import _organisation


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


def _locked(tenant_id: UUID, way: str) -> Any:
    """The two ways the settings row is locked before a save."""

    async def by_key(db: Any) -> LeadDeskSettings:
        return cast(
            LeadDeskSettings, await db.get(LeadDeskSettings, tenant_id, with_for_update=True)
        )

    async def by_query(db: Any) -> LeadDeskSettings:
        rows = await db.scalars(
            select(LeadDeskSettings)
            .where(LeadDeskSettings.tenant_id == tenant_id)
            .with_for_update(skip_locked=True)
        )
        return cast(LeadDeskSettings, rows.one())

    return {"key": by_key, "query": by_query}[way]


async def _save(setup: Any, tenant_id: UUID, **changes: Any) -> None:
    """Another person's save, in a request of its own."""
    async with setup.sessions() as db, db.begin():
        row = await db.get(LeadDeskSettings, tenant_id, with_for_update=True)
        if row is None:
            row = LeadDeskSettings(
                tenant_id=tenant_id, revision=1, config={}, updated_at=datetime.now(UTC)
            )
            db.add(row)
        row.config = {**row.config, **changes}


async def _config(setup: Any, tenant_id: UUID) -> dict[str, Any]:
    async with setup.sessions() as db:
        row = await db.get(LeadDeskSettings, tenant_id)
        return dict(row.config)


@pytest.mark.parametrize("way", ["key", "query"])
def test_a_save_starts_from_the_row_as_it_is_once_locked(
    postgres_harness: Any, tmp_path: Path, way: str
) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            tenant_id = setup.state.tenant_id
            lock = _locked(tenant_id, way)
            await _save(setup, tenant_id, first="before")
            async with setup.sessions() as db, db.begin():
                seen = await db.get(LeadDeskSettings, tenant_id)
                assert "second" not in seen.config
                await _save(setup, tenant_id, second="someone else's")
                row = await lock(db)
                row.config = {**row.config, "first": "mine"}
                # Locked again by a helper further on: this request's own change stays.
                again = await lock(db)
                again.config = {**again.config, "third": "mine"}
            assert await _config(setup, tenant_id) == {
                "first": "mine",
                "second": "someone else's",
                "third": "mine",
            }
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_a_switch_saved_while_facebook_is_being_disconnected_stays(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)
    OnceGraph.spent, OnceGraph.swaps, OnceGraph.slow = set(), 0, 0.0
    monkeypatch.setattr(meta, "Graph", OnceGraph)

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            tenant_id = setup.state.tenant_id
            settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
            install_connectors_http(
                setup.app, RouteContext(settings, setup.require_actor, setup.sessions)
            )
            transport = httpx.ASGITransport(app=setup.app)
            async with httpx.AsyncClient(transport=transport, base_url=ORIGIN) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                sent = await client.get(f"{META}/connect")
                state = httpx.URL(sent.headers["location"]).params["state"]
                await client.get(f"{META}/callback", params={"code": "meta-code", "state": state})
                assert meta_capi.CONNECTION in await _config(setup, tenant_id)
                async with setup.sessions() as db, db.begin():
                    await db.execute(update(LeadSource).values(active=True))

                class SlowGraph(OnceGraph):
                    """While Meta answers, another admin turns a switch on and sees it saved."""

                    async def unsubscribe(self, page_id: str, page_token: str) -> None:
                        await _save(setup, tenant_id, auto_reassign=True)

                monkeypatch.setattr(meta, "Graph", SlowGraph)
                gone = await client.post(
                    f"{META}/disconnect", headers=WRITE, json={"confirm": True}
                )
                assert gone.status_code == 200, gone.text
            kept = await _config(setup, tenant_id)
            assert meta_capi.CONNECTION not in kept
            assert kept["auto_reassign"] is True
        finally:
            await setup.engine.dispose()

    run(exercise())
