"""One Meta return delivered twice never shows a 502 page (owner, 8 Dec 2026).

Chrome sent every Meta connect and callback twice (the service worker: see
apps/sales-xray-web/public/sw.js). Meta's code works once, so the second callback's
token swap failed and the person saw a 502 right after a good connect. The callback now
answers a replay with the first one's result and turns a Meta refusal into a redirect.
"""

import asyncio
from pathlib import Path
from typing import Any, cast
from urllib.parse import parse_qs, urlparse
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import select

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.connectors import meta
from ac_platform.lead_desk.connectors.http import install_connectors_http
from ac_platform.lead_desk.models import LeadSource
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_lead_desk_meta_postgresql import ENV as META_ENV
from tests.database.test_lead_desk_meta_postgresql import META, FakeGraph
from tests.database.test_lead_desk_postgresql import _organisation


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


class OnceGraph(FakeGraph):
    """Meta's real rule: an authorization code is good for one swap."""

    spent: set[str] = set()
    swaps = 0
    slow = 0.0

    async def user_token(self, *, code: str, redirect_uri: str) -> Any:
        OnceGraph.swaps += 1
        if OnceGraph.slow:
            await asyncio.sleep(OnceGraph.slow)
        if code in OnceGraph.spent:
            raise meta.MetaError("This login code has been used.", "token")
        OnceGraph.spent.add(code)
        return await super().user_token(code=code, redirect_uri=redirect_uri)


async def _sources(setup: Any) -> list[LeadSource]:
    async with setup.sessions() as db:
        rows = await db.scalars(select(LeadSource).where(LeadSource.kind == "meta"))
        return list(rows.all())


def test_a_replayed_meta_return_lands_on_sources_never_a_502(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name, value in META_ENV.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(meta, "Graph", OnceGraph)
    OnceGraph.spent, OnceGraph.swaps, OnceGraph.slow = set(), 0, 0.0
    cfg = meta.config()
    assert cfg is not None

    async def start(app: httpx.AsyncClient, **params: str) -> str:
        sent = await app.get(f"{META}/connect", params=params)
        assert sent.status_code == 303
        return parse_qs(urlparse(sent.headers["location"]).query)["state"][0]

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
            install_connectors_http(
                setup.app, RouteContext(settings, setup.require_actor, setup.sessions)
            )
            transport = httpx.ASGITransport(app=setup.app)
            async with httpx.AsyncClient(transport=transport, base_url=ORIGIN) as app:
                app.cookies.set(setup.settings.session_cookie_name, setup.token)
                card = {"return_to": "/settings/apps", "card": "meta_leads"}

                # 1. A Meta refusal with nothing connected yet: back to the page, "failed".
                nothing = await start(app)
                OnceGraph.spent.add("spent-code")
                refused = await app.get(
                    f"{META}/callback", params={"code": "spent-code", "state": nothing}
                )
                assert refused.status_code == 303, refused.text
                assert refused.headers["location"].endswith("/leads?tab=sources&meta=failed")
                assert await _sources(setup) == []

                # 2. The same return twice, one after the other: one swap, same answer.
                state = await start(app, **card)
                first = await app.get(
                    f"{META}/callback", params={"code": "meta-code", "state": state}
                )
                swaps = OnceGraph.swaps
                again = await app.get(
                    f"{META}/callback", params={"code": "meta-code", "state": state}
                )
                assert first.status_code == again.status_code == 303
                assert first.headers["location"].endswith("/settings/apps?connected=meta_leads")
                assert again.headers["location"] == first.headers["location"]
                assert OnceGraph.swaps == swaps  # the replay never reached Meta
                assert len(await _sources(setup)) == 1

                # 3. Both at once (the real incident: ~1 s apart while the first swaps).
                OnceGraph.slow = 0.3
                OnceGraph.spent.discard("meta-code")  # a new login, a new code
                racing = await start(app, **card)
                one, two = await asyncio.gather(
                    app.get(f"{META}/callback", params={"code": "meta-code", "state": racing}),
                    app.get(f"{META}/callback", params={"code": "meta-code", "state": racing}),
                )
                assert one.status_code == two.status_code == 303
                assert one.headers["location"] == two.headers["location"]
                assert one.headers["location"].endswith("/settings/apps?connected=meta_leads")
                OnceGraph.slow = 0.0

                # 4. A spent code on a fresh state, workspace already connected: success view.
                OnceGraph.spent.add("old-code")
                later = await start(app)
                seen = await app.get(
                    f"{META}/callback", params={"code": "old-code", "state": later}
                )
                assert seen.status_code == 303
                assert seen.headers["location"].endswith("/leads?tab=sources&meta=connected")

                # 5. A state that is not ours or has expired: a redirect too, not a 502.
                junk = await app.get(f"{META}/callback", params={"code": "x", "state": "junk"})
                assert junk.status_code == 303
                assert junk.headers["location"].endswith("/leads?tab=sources&meta=failed")
        finally:
            await setup.engine.dispose()

    run(exercise())
