"""Real feature starts with an exact hub row; only synthetic data and models."""

from __future__ import annotations

import json
import os
from argparse import Namespace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, insert, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from ac_platform.conversation_intelligence import brain4_queue, brain4_shadow, pointer_review_cli
from ac_platform.conversation_intelligence.pointer_review import MODEL_ID
from ac_platform.db.models import model_metadata
from ac_platform.integrations.models import IntegrationSecret
from ac_platform.lead_desk.ai_replies import admin_settings
from ac_platform.lead_desk.ai_replies import cli as replies_cli
from ac_platform.one_pass import settings as choices
from ac_platform.provider_hub import workers
from ac_platform.provider_hub.adapters import BASES, Failure
from ac_platform.tenancy.models import Tenant
from tests.database.test_brain4_shadow_postgresql import _budget as brain_budget
from tests.database.test_brain4_shadow_postgresql import answer as brain_answer
from tests.database.test_call_data_deep_postgresql import DeepModel, _deep
from tests.database.test_call_data_postgresql import FakeModel, _call, _process
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_reports_postgresql import _build_fixture
from tests.database.test_lead_desk_ai_replies_postgresql import (
    test_ai_replies_answer_hand_off_stop_and_wait_for_budget as exercise_lead_replies,
)
from tests.database.test_one_pass_postgresql import FakeGemini, _pass, _settings
from tests.database.test_partner_events_postgresql import (
    Clock,
    _draft,
    _register,
    _submission,
)
from tests.database.test_partner_events_postgresql import _process as partner_process
from tests.database.test_partner_events_postgresql import (
    answer as partner_answer,
)
from tests.database.test_pointer_review_admission_postgresql import _provider_answer, _report

MODELS = [MODEL_ID, choices.TRANSCRIPTION_MODEL, choices.ANALYSIS_MODEL]


@pytest.fixture
def postgres_harness() -> Any:
    # Feature fixtures seed globally unique identities; each case needs its own schema.
    yield from _postgres_harness.__wrapped__()  # type: ignore[attr-defined]


def install(
    engine: Any, monkeypatch: pytest.MonkeyPatch, module: str, retired: bool = False
) -> UUID:
    tenant, identifier = uuid4(), uuid4()
    with engine.begin() as database:
        database.execute(
            insert(Tenant).values(id=tenant, slug="hub-ops", name="Synthetic hub operations")
        )
        database.execute(
            insert(IntegrationSecret).values(
                id=identifier,
                tenant_id=tenant,
                purpose="provider_key",
                sealed="never-opened-at-admission",
                seal_key_id="0" * 16,
                hint="fake",
                created_by_person_id=None,
                created_at=datetime.now(UTC),
                retired_at=datetime.now(UTC) if retired else None,
                retired_by="synthetic" if retired else None,
                meta={
                    "provider": "gemini",
                    "kind": "gemini",
                    "base_url": BASES["gemini"],
                    "tested": True,
                    "models": MODELS,
                },
            )
        )
    monkeypatch.setenv(
        workers.BINDING,
        json.dumps(
            {
                "reference": "ref:ai-hub/" + str(identifier),
                "tenant": str(tenant),
                "environment": "staging",
                "module": module,
                "config_sha256": "a" * 64,
                "database_file": "/fictional/db",
            }
        ),
    )
    return identifier


@pytest.mark.parametrize("pipeline", ["fast", "deep", "one_pass"])
@pytest.mark.parametrize("retired", [False, True])
def test_call_workers_check_hub_before_committing_paid_start(
    postgres_harness: Any,
    monkeypatch: pytest.MonkeyPatch,
    pipeline: str,
    retired: bool,
) -> None:
    seeded = _call(postgres_harness, lead_name=None)
    if pipeline == "deep":
        assert _process(postgres_harness, seeded, FakeModel())["outcome"] == "succeeded"
    module = (
        "ac_platform.one_pass.runner" if pipeline == "one_pass" else "ac_platform.call_data.runner"
    )
    install(postgres_harness, monkeypatch, module, retired)
    client = (
        FakeGemini()
        if pipeline == "one_pass"
        else DeepModel()
        if pipeline == "deep"
        else FakeModel()
    )
    if pipeline == "one_pass":
        _settings(postgres_harness)
    table = "one_pass_runs" if pipeline == "one_pass" else "call_data_runs"
    with postgres_harness.connect() as database:
        before = database.scalar(select(func.count()).select_from(model_metadata().tables[table]))

    def execute() -> Any:
        if pipeline == "one_pass":
            return _pass(postgres_harness, seeded, client)[0]
        if pipeline == "deep":
            return _deep(postgres_harness, seeded, client)
        return _process(postgres_harness, seeded, client)

    if retired:
        with pytest.raises(Failure, match="worker_hub_connection_unavailable"):
            execute()
        with postgres_harness.connect() as database:
            assert (
                database.scalar(select(func.count()).select_from(model_metadata().tables[table]))
                == before
            )
        assert not client.calls
    else:
        assert execute()["outcome"] == "succeeded"
        assert client.calls


@pytest.mark.parametrize("feature", ["pointer_review", "brain4_shadow", "partner_quote_facts"])
@pytest.mark.parametrize("retired", [False, True])
def test_async_report_workers_admit_before_paid_attempt(
    postgres_harness: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    feature: str,
    retired: bool,
) -> None:
    fixture = run(_build_fixture(postgres_harness, tmp_path))
    module = (
        "ac_platform.partner_events.cli"
        if feature == "partner_quote_facts"
        else "ac_platform.conversation_intelligence.pointer_review_cli"
    )
    install(postgres_harness, monkeypatch, module, retired)

    async def exercise() -> None:
        engine = create_async_engine(postgres_harness.url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        calls: list[dict[str, Any]] = []
        try:
            if feature == "partner_quote_facts":
                draft = await _draft(sessions, fixture)
                await _submission(sessions, fixture, draft)
                await _register(sessions, draft.tenant_id, draft.created_at - timedelta(minutes=1))

                def provider(body: dict[str, Any]) -> Any:
                    calls.append(body)
                    return partner_answer(body)

                async def execute() -> Any:
                    return (await partner_process(sessions, Clock(), provider))[0]
            else:
                report = await _report(sessions, fixture)
                if feature == "brain4_shadow":
                    await brain_budget(sessions, "staging")
                async with sessions() as database:
                    segments = await database.run_sync(
                        lambda sync: pointer_review_cli._segments(
                            sync.connection(), report["draft_id"]
                        )
                    )

                def provider(body: dict[str, Any]) -> Any:
                    calls.append(body)
                    if feature == "pointer_review":
                        return _provider_answer(body)
                    return {
                        "candidates": [
                            {
                                "content": {
                                    "parts": [
                                        {
                                            "text": json.dumps(
                                                brain_answer([str(s["id"]) for s in segments])
                                            )
                                        }
                                    ]
                                }
                            }
                        ],
                        "usageMetadata": {"promptTokenCount": 9000, "candidatesTokenCount": 2100},
                    }

                async def execute() -> Any:
                    if feature == "brain4_shadow":
                        lines = await brain4_shadow.run(
                            sessions,
                            environment="staging",
                            call_provider=provider,
                            now=datetime.now(UTC) + brain4_queue.INITIAL_DELAY,
                        )
                        assert len(lines) == 1
                        return lines[0]
                    return await pointer_review_cli._review_one(
                        sessions,
                        report,
                        Namespace(apply=True, force=False, daily_cap=50),
                        mode="operator",
                        created_by=pointer_review_cli.OPERATOR,
                        call_provider=provider,
                    )

            async def counts() -> tuple[int, ...]:
                async with sessions() as database:
                    values = []
                    for table in (
                        "audit_events",
                        "conversation_pointer_reviews",
                        "conversation_brain4_reviews",
                        "partner_quote_facts",
                    ):
                        values.append(
                            int(
                                await database.scalar(
                                    select(func.count()).select_from(model_metadata().tables[table])
                                )
                                or 0
                            )
                        )
                    return tuple(values)

            before = await counts()
            if retired:
                if feature == "brain4_shadow":
                    result = await execute()
                    assert result.get("skipped") == "worker_hub_connection_unavailable", result
                else:
                    with pytest.raises(Failure, match="worker_hub_connection_unavailable"):
                        await execute()
                assert await counts() == before
                assert not calls
            else:
                result = await execute()
                assert result.get("outcome", result.get("facts_outcome")) == "saved", result
                assert len(calls) == 1
        finally:
            await engine.dispose()

    run(exercise())


def test_lead_reply_journey_keeps_model_usage_cost_and_budget_with_hub_admission(
    postgres_harness: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    install(postgres_harness, monkeypatch, "ac_platform.lead_desk.ai_replies.cli")
    exercise_lead_replies(postgres_harness, tmp_path, monkeypatch)


def test_retired_lead_connection_refuses_before_claiming_queue(
    postgres_harness: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    install(postgres_harness, monkeypatch, "ac_platform.lead_desk.ai_replies.cli", retired=True)

    async def exercise() -> None:
        engine = create_async_engine(postgres_harness.url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as database, database.begin():
                await admin_settings.save(
                    database, {"enabled": True}, person_id=None, now=datetime.now(UTC)
                )
            with pytest.raises(Failure, match="worker_hub_connection_unavailable"):
                await replies_cli.thinking_pass(
                    sessions,
                    lambda config: pytest.fail("must not construct model"),
                    now=datetime.now(UTC),
                )
        finally:
            await engine.dispose()

    run(exercise())


@pytest.mark.parametrize("change", ["tenant", "reference", "model", "tested", "destination"])
def test_database_scope_and_model_are_exact_not_latest(
    postgres_harness: Any,
    monkeypatch: pytest.MonkeyPatch,
    change: str,
) -> None:
    identifier = install(postgres_harness, monkeypatch, "ac_platform.call_data.runner")
    document = json.loads(os.environ[workers.BINDING])
    model = MODEL_ID
    if change in {"tenant", "reference"}:
        document[change] = str(uuid4()) if change == "tenant" else "ref:ai-hub/" + str(uuid4())
        monkeypatch.setenv(workers.BINDING, json.dumps(document))
    elif change == "model":
        model = "unapproved-model"
    else:
        with postgres_harness.begin() as database:
            row = database.execute(
                select(IntegrationSecret.meta).where(IntegrationSecret.id == identifier)
            ).scalar_one()
            row["tested" if change == "tested" else "base_url"] = (
                False if change == "tested" else "https://wrong.example/v1"
            )
            database.execute(
                update(IntegrationSecret).where(IntegrationSecret.id == identifier).values(meta=row)
            )
    with (
        postgres_harness.connect() as database,
        pytest.raises(Failure, match="worker_hub_connection_unavailable"),
    ):
        workers.admit(database, "call_data.fast", model)
