"""An import through the API keeps a lead's number (ai-writes.md, Guardrails: a phone change
from an app or a key waits for a person), on PostgreSQL. Fill blanks and Replace still
change the row's other details; the row says "Phone needs a person's review" instead of a
quiet "updated", and the lead's history names the key. Fictional leads only."""

from __future__ import annotations

from pathlib import Path
from typing import Any, cast
from uuid import UUID

import httpx
import pytest
from sqlalchemy import select

from ac_platform.http.routes import RouteContext
from ac_platform.integrations import lead_imports
from ac_platform.integrations.api_http import install_integrations_api
from ac_platform.integrations.http import install_integrations_http
from ac_platform.integrations.import_models import (
    IntegrationLeadImport,
    IntegrationLeadImportChunk,
)
from ac_platform.lead_desk.intake import PHONE_REVIEW
from ac_platform.lead_desk.models import Lead, LeadEvent
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_integrations_lead_imports_postgresql import _file_all, _key
from tests.database.test_lead_desk_postgresql import _organisation


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


async def _lead(setup: Any, ref: str) -> Lead:
    async with setup.sessions() as db:
        lead = await db.scalar(select(Lead).where(Lead.source_ref == f"ref:{ref}"))
        assert lead is not None
        return lead


async def _rows(app: httpx.AsyncClient, bearer: dict[str, str], job: str) -> list[Any]:
    rows = await app.get(f"/v1/api/leads/imports/{job}/rows", headers=bearer)
    assert rows.status_code == 200, rows.text
    return [(row["external_id"], row["outcome"], row["reason"]) for row in rows.json()["rows"]]


def test_an_import_by_a_key_or_an_app_keeps_a_lead_s_number_and_says_why(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            context = RouteContext(setup.settings, setup.require_actor, setup.sessions)
            install_integrations_http(setup.app, context)
            install_integrations_api(setup.app, context)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as page:
                page.cookies.set(setup.settings.session_cookie_name, setup.token)
                key, _ = await _key(page, "Nightly sync")
                async with httpx.AsyncClient(
                    transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
                ) as app:
                    bearer = {"Authorization": f"Bearer {key}"}
                    first = await app.post(
                        "/v1/api/leads/imports",
                        headers=bearer,
                        json={
                            "leads": [
                                {"name": "Asha Key", "external_id": "ext-a"},
                                {
                                    "name": "Ravi Key",
                                    "phone": "98760 75002",
                                    "external_id": "ext-b",
                                },
                            ]
                        },
                    )
                    assert first.status_code == 202, first.text
                    assert await _file_all(setup) == 1

                    second = await app.post(
                        "/v1/api/leads/imports",
                        headers=bearer,
                        json={
                            "duplicates": "replace",
                            "leads": [
                                {
                                    "name": "Asha Key",
                                    "phone": "98760 75001",
                                    "city": "Pune",
                                    "external_id": "ext-a",
                                },
                                {
                                    "name": "Ravi Key",
                                    "phone": "98760 75003",
                                    "external_id": "ext-b",
                                },
                            ],
                        },
                    )
                    assert second.status_code == 202, second.text
                    assert await _file_all(setup) == 1
                    job = second.json()["id"]
                    assert await _rows(app, bearer, job) == [
                        ("ext-a", "updated", PHONE_REVIEW),
                        ("ext-b", "skipped", PHONE_REVIEW),
                    ]
            asha = await _lead(setup, "ext-a")
            assert (asha.phone, asha.city) == (None, "Pune")
            assert (await _lead(setup, "ext-b")).phone == "+919876075002"
            async with setup.sessions() as db:
                line = await db.scalar(
                    select(LeadEvent).where(
                        LeadEvent.lead_id == asha.id, LeadEvent.kind == "edited"
                    )
                )
                assert line is not None
                assert line.data["changed"] == ["city"]
                assert line.data["by_app"]["label"].startswith("API key ")

            # An AI app's connection: the same, whatever it asks.
            async with setup.sessions() as db, db.begin():
                made = await db.get(IntegrationLeadImport, UUID(job))
                assert made is not None
                chunk = IntegrationLeadImportChunk
                part = chunk(
                    id=UUID(int=1),
                    import_id=made.id,
                    position=9,
                    first_row=0,
                    size=1,
                    state="pending",
                    rows=[{"fields": {"name": "Ravi Key", "phone": "98760 75004"}, "ref": "ext-b"}],
                    result=None,
                    attempts=0,
                    error=None,
                    created_at=made.created_at,
                )
                db.add(part)
                made.via, made.label = "connection", "Example App"
                filed = await lead_imports._file(db, made, part, ORIGIN, "owner")
                part.state, part.rows = "done", None
            assert [(row["outcome"], row["reason"]) for row in filed["rows"]] == [
                ("skipped", PHONE_REVIEW)
            ]
            assert (await _lead(setup, "ext-b")).phone == "+919876075002"
        finally:
            await setup.engine.dispose()

    run(exercise())
