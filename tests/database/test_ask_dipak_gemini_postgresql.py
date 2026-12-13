"""Migrated PostgreSQL, fictional provider IO: identity source, ledger and IST cap."""

from __future__ import annotations

import json
from dataclasses import asdict
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from sqlalchemy import func, insert, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from ac_platform.ai_spend import guard, ledger
from ac_platform.ai_spend.ask_dipak import ACTION, record_notice
from ac_platform.ask_dipak import library
from ac_platform.audit.models import AuditEvent
from ac_platform.conversation_intelligence.inference_broker import InfisicalLauncher
from ac_platform.integrations.models import IntegrationSecret
from ac_platform.provider_hub import features, mentor
from ac_platform.provider_hub import runtime as native_runtime
from ac_platform.provider_hub import server_identity as source
from ac_platform.provider_hub.adapters import Answer, Failure, Usage
from ac_platform.provider_hub.storage import ATTEMPTS, ROUTES
from tests.database.test_ai_release2_features_postgresql import configured
from tests.database.test_call_data_postgresql import _call
from tests.database.test_call_data_postgresql import postgres_harness as postgres_harness
from tests.database.test_conversation_postgresql import run


def runtime(engine: Any, tenant: Any) -> source.GeminiRuntime:
    instance = source.GeminiRuntime.__new__(source.GeminiRuntime)
    features.Runtime.__init__(
        instance,
        engine,
        tenant,
        "production",
        lambda: pytest.fail("parent must never open master/key"),
    )
    instance.path, instance.sha256 = Path("/nonexistent/synthetic-config"), "a" * 64
    return instance


def command(tenant: Any, person: Any) -> dict[str, Any]:
    return dict(
        tenant=tenant,
        person=person,
        question="And what about next week?",
        lessons={"PB03": library.bundled().lessons["PB03"]},
        version=library.bundled().version,
        history=[{"role": "user", "text": "This is a fictional buyer."}],
    )


@pytest.mark.parametrize("with_preview", [False, True])
def test_source_commits_reservation_before_child_and_settles_actual_without_panel_key(
    postgres_harness: Any,
    monkeypatch: Any,
    tmp_path: Path,
    with_preview: bool,
) -> None:
    seeded = _call(postgres_harness)
    tenant, person = seeded["owner"].tenant_id, seeded["owner"].person_id
    instance = runtime(postgres_harness, tenant)
    launcher = InfisicalLauncher(
        "/opt/infisical",
        "gemini",
        "fictional-project",
        "test",
        "/sales-xray-test/gemini",
        tmp_path / "synthetic-identity",
    )
    monkeypatch.setattr(instance, "launcher", lambda: launcher)
    seen = []

    async def child(argv: Any, payload: bytes, **options: Any) -> bytes:
        seen.append(json.loads(payload))
        assert argv[:3] == (source.sys.executable, "-m", source.MODULE)
        assert options["timeout_seconds"] == 60
        assert not {
            "AC_DATABASE_URL",
            "GEMINI_API_KEY",
            "INFISICAL_TOKEN",
            "AC_INTEGRATIONS_SEAL_KEY",
        }.intersection(options["environment"])
        assert set(seen[-1]) == ({"request", "preview"} if with_preview else {"request"})
        assert seen[-1]["request"]["model"] == source.MODEL
        with postgres_harness.begin() as db:
            row = db.execute(select(ATTEMPTS)).one()
            assert row.outcome == "started" and row.cost_usd is None and row.reserved_cost_usd > 0
            # The admission lock is released during provider latency.
            assert db.scalar(select(func.pg_try_advisory_xact_lock(725907, tenant.int % 2**31)))
        final = json.dumps(
            {"answer": asdict(Answer("Synthetic guidance", [], Usage(1000, 100)))}
        ).encode()
        if with_preview:
            line = b'{"preview":"Synthetic"}'
            options["on_first_line"](line)
            return line + b"\n" + final
        assert options["on_first_line"] is None
        return final

    monkeypatch.setattr(source, "_run_subprocess", child)
    with postgres_harness.begin() as db:
        prepared = mentor.prepare(instance, db, **command(tenant, person))
    assert prepared is not None
    excerpts: list[str] = []
    assert (
        mentor.reply(
            instance,
            **command(tenant, person),
            prepared=prepared,
            preview=excerpts.append if with_preview else None,
        )["answer"]
        == "Synthetic guidance"
    )
    assert excerpts == (["Synthetic"] if with_preview else [])
    assert len(seen) == 1
    # Replay of an accepted plan is fenced by the deterministic attempt id.
    with pytest.raises(Failure, match="route_dispatch_unavailable"):
        instance.execute(*prepared)
    assert len(seen) == 1
    with postgres_harness.connect() as db:
        row = db.execute(select(ATTEMPTS)).one()
        assert row.cost_usd == Decimal("0.00225") and row.outcome == "succeeded"
        reference = db.execute(select(IntegrationSecret.__table__)).one()
        assert reference.sealed == source.MARKER and reference.hint == "server"
        assert db.scalar(select(func.count()).select_from(ROUTES)) == 0
        assert ledger.totals(ledger.read(db, ledger.window_start(datetime.now(UTC), 1))).by_feature[
            "ask_dipak"
        ] == Decimal("0.225")
    # A content-free reference must not replace call analysis' native credential.
    monkeypatch.setattr(native_runtime, "database", lambda: postgres_harness)
    monkeypatch.setattr(native_runtime, "scope", lambda: (tenant, "production"))
    assert (
        native_runtime.saved_key("gemini", "fictional-existing-native-key")
        == "fictional-existing-native-key"
    )


def test_cap_uses_ist_midnight_and_counts_unresolved_reservations_and_actuals(
    postgres_harness: Any,
) -> None:
    seeded = _call(postgres_harness)
    tenant = seeded["owner"].tenant_id
    now = datetime(2026, 12, 3, 19, 0, tzinfo=UTC)  # 00:30 IST on Dec 4
    boundary = ledger.window_start(now, 1)
    with postgres_harness.begin() as db:
        identifier = configured(db, tenant, "ask_dipak", "openai")
        values = dict(
            tenant_id=tenant,
            environment="production",
            feature="ask_dipak",
            connection_id=identifier,
            model="synthetic",
            route_revision=1,
            outcome="started",
        )
        db.execute(
            insert(ATTEMPTS).values(
                id=uuid4(),
                started_at=boundary - timedelta(seconds=1),
                reserved_cost_usd=Decimal("5"),
                **values,
            )
        )
        current = uuid4()
        db.execute(
            insert(ATTEMPTS).values(
                id=current, started_at=boundary, reserved_cost_usd=Decimal("4.99"), **values
            )
        )
        assert (
            guard.check(
                db,
                "ask_dipak",
                environment="production",
                trigger="person",
                now=now,
                additional_inr=Decimal("1"),
            )
            is None
        )
        refusal = guard.check(
            db,
            "ask_dipak",
            environment="production",
            trigger="person",
            now=now,
            additional_inr=Decimal("1.01"),
        )
        assert (
            refusal is not None
            and refusal.code == "ai_spend_feature_cap"
            and refusal.spent_inr == 499
        )
        db.execute(
            update(ATTEMPTS)
            .where(ATTEMPTS.c.id == current)
            .values(cost_usd=Decimal("5"), finished_at=now, outcome="succeeded")
        )
        refusal = guard.check(db, "ask_dipak", environment="production", trigger="person", now=now)
        assert refusal is not None and refusal.spent_inr == 500


def test_eighty_percent_notice_is_a_deduplicated_operator_record_without_delivery(
    postgres_harness: Any,
) -> None:
    seeded = _call(postgres_harness)
    tenant = seeded["owner"].tenant_id
    with postgres_harness.begin() as db:
        identifier = configured(db, tenant, "ask_dipak", "openai")
        db.execute(
            insert(ATTEMPTS).values(
                id=uuid4(),
                tenant_id=tenant,
                environment="production",
                feature="ask_dipak",
                connection_id=identifier,
                model="synthetic",
                route_revision=1,
                outcome="started",
                started_at=datetime.now(UTC),
                reserved_cost_usd=Decimal("4"),
            )
        )

    async def exercise():
        engine = create_async_engine(postgres_harness.url)
        try:
            sessions = async_sessionmaker(engine, expire_on_commit=False)
            for _ in range(2):
                async with sessions() as db, db.begin():
                    await record_notice(db, tenant, "production")
        finally:
            await engine.dispose()

    run(exercise())
    with postgres_harness.connect() as db:
        rows = db.execute(select(AuditEvent.__table__).where(AuditEvent.action == ACTION)).all()
        assert len(rows) == 1 and rows[0].payload["level"] == 80
        assert rows[0].payload["cap_inr"] == 500
        assert rows[0].payload["window"] == "IST day"
