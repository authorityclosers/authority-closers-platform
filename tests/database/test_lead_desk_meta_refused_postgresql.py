"""Leads sent while Meta refused a Page come in once it answers again (23 Dec 2026).

A refused pull was kept as a pull: after a night of refusals the next good one read only
the last hour, and the people who had sent a form before that were never seen. On
PostgreSQL, through the scheduled pull (``meta_pull.pull_due``).
"""

import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from ac_platform.lead_desk.connectors import meta, meta_pull
from ac_platform.lead_desk.models import Lead, LeadSource
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import _setup
from tests.database.test_lead_desk_meta_postgresql import ENV, FakeGraph
from tests.database.test_lead_desk_postgresql import _organisation

HOUR = 3600


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


def _sent(number: int, at: int) -> dict[str, Any]:
    return {
        "id": f"4000000000000{number:02d}",
        "created_time": time.strftime("%Y-%m-%dT%H:%M:%S+0000", time.gmtime(at)),
        "form_id": "fa",
        "is_organic": False,
        "platform": "fb",
        "ad_id": "300000000000001",
        "field_data": [
            {"name": "full_name", "values": [f"Fictional Person {number}"]},
            {"name": "phone_number", "values": [f"+9199990001{number:02d}"]},
        ],
    }


class NightGraph(FakeGraph):
    """Meta's answer for one Page's form: refused while ``refuses``, else its leads."""

    refuses = False
    asked = 0
    rows: list[tuple[int, dict[str, Any]]] = []
    after_read: Any = None

    async def recent_leads(
        self, form_ids: list[str], page_token: str, *, since: int, limit: int = 1000
    ) -> list[dict[str, Any]]:
        NightGraph.asked += 1
        if NightGraph.refuses:
            raise meta.MetaError("Meta didn't answer. Try again in a minute.", "other")
        if NightGraph.after_read is not None:
            await NightGraph.after_read()
        return [row for at, row in NightGraph.rows if at > since][:limit]


async def _page(setup: Any, cfg: meta.MetaConfig, *, pulled: int) -> UUID:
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
                    "token": meta.seal(cfg.token_key, "page-token-1", page_id="p1"),
                    "forms": "all",
                    "connected_at": pulled - 30 * 24 * HOUR,
                    "last_pulled_at": pulled,
                },
                active=True,
                received=0,
                created_by_person_id=setup.state.person_id,
                created_at=datetime.now(UTC),
                updated_at=datetime.now(UTC),
            )
        )
    return source_id


def _meta(monkeypatch: pytest.MonkeyPatch) -> meta.MetaConfig:
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)
    FakeGraph.forms_listed = ["fa"]
    NightGraph.refuses, NightGraph.asked = False, 0
    NightGraph.rows, NightGraph.after_read = [], None
    cfg = meta.config()
    assert cfg is not None
    return cfg


def test_a_night_of_refusals_loses_no_lead(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _meta(monkeypatch)

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            morning = int(time.time())
            evening = morning - 8 * HOUR
            source_id = await _page(setup, cfg, pulled=evening)
            NightGraph.rows = [
                (evening + 2 * HOUR, _sent(1, evening + 2 * HOUR)),
                (morning - 600, _sent(2, morning - 600)),
            ]

            async def pull(at: int) -> int:
                return await meta_pull.pull_due(setup.sessions, cfg, NightGraph(cfg), now=at)

            # Refused all night: asked every ten minutes, not every minute.
            NightGraph.refuses = True
            for at in range(evening + 600, evening + 3600, 60):
                assert await pull(at) == 0
            assert NightGraph.asked == 5
            assert await pull(morning - 900) == 0
            async with setup.sessions() as db:
                source = await db.get(LeadSource, source_id)
                assert source is not None
                config = source.config or {}
                assert config["last_pulled_at"] == evening
                assert config["last_error"]["since"] == evening + 600
                assert config["last_error"]["at"] == morning - 900

            NightGraph.refuses = False
            assert await pull(morning) == 1
            async with setup.sessions() as db:
                names = set((await db.scalars(select(Lead.name))).all())
                source = await db.get(LeadSource, source_id)
                assert source is not None
                config = source.config or {}
            assert names == {"Fictional Person 1", "Fictional Person 2"}
            assert config["last_pulled_at"] == morning
            assert "last_error" not in config and meta_pull.TRIED not in config
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_many_leads_come_in_by_parts_and_a_page_switched_off_takes_no_more(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _meta(monkeypatch)
    monkeypatch.setattr(meta_pull, "PART", 2)

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            now = int(time.time())
            source_id = await _page(setup, cfg, pulled=now - 48 * HOUR)
            NightGraph.rows = [
                (now - (40 - n) * HOUR, _sent(n, now - (40 - n) * HOUR)) for n in range(1, 6)
            ]
            parts: list[tuple[int, bool]] = []
            filing = meta_pull.file

            async def seen(desk: Any, source: Any, fetched: Any, **how: Any) -> Any:
                counts = await filing(desk, source, fetched, **how)
                parts.append((counts.created, how["whole"]))
                config = source.config or {}
                # The time of the pull is written once everything is in.
                assert (config["last_pulled_at"] == now) is how["whole"]
                return counts

            monkeypatch.setattr(meta_pull, "file", seen)
            graph = NightGraph(cfg)
            assert await meta_pull.pull_due(setup.sessions, cfg, graph, now=now) == 1
            assert parts == [(2, False), (2, False), (1, True)]
            async with setup.sessions() as db:
                assert len((await db.scalars(select(Lead.id))).all()) == 5

            # Switched off after its first part: the rest stays out, and says so nowhere.
            later = now + 24 * HOUR
            NightGraph.rows = [
                (later - n * HOUR, _sent(20 + n, later - n * HOUR)) for n in range(1, 5)
            ]

            async def off_after_one(desk: Any, source: Any, fetched: Any, **how: Any) -> Any:
                counts = await filing(desk, source, fetched, **how)
                source.active = False
                return counts

            monkeypatch.setattr(meta_pull, "file", off_after_one)
            assert await meta_pull.pull_due(setup.sessions, cfg, graph, now=later) == 0
            async with setup.sessions() as db:
                assert len((await db.scalars(select(Lead.id))).all()) == 7
                source = await db.get(LeadSource, source_id)
                assert source is not None
                assert (source.config or {})["last_pulled_at"] == now
        finally:
            await setup.engine.dispose()

    run(exercise())
