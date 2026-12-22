"""Brain 4.0 shadow reads: admitted, spend-guarded, saved as a beta, erased with the call.

Disposable-loopback PostgreSQL with the real imported-report fixture (synthetic audio and
transcript). The provider is a local fake: no network, no key.
"""

from __future__ import annotations

import asyncio
import importlib.util
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import delete, func, inspect, select, text, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from ac_platform.ai_spend import ledger
from ac_platform.ai_spend import store as spend_store
from ac_platform.conversation_intelligence import (
    brain4,
    brain4_backfill,
    brain4_queue,
    brain4_shadow,
)
from ac_platform.conversation_intelligence.admin_pricing import tokens_inr
from ac_platform.conversation_intelligence.brain4_models import (
    ConversationBrain4Job,
    ConversationBrain4Review,
)
from ac_platform.conversation_intelligence.models import (
    ConversationPermission,
    ConversationRecording,
    ConversationReportDraft,
)
from ac_platform.conversation_intelligence.pointer_review import (
    erase_pointer_reviews_for_recording,
    latest_review,
    payload_sha256,
)
from ac_platform.conversation_intelligence.pointer_review_cli import _ProviderFailure, _segments
from ac_platform.conversation_intelligence.pointer_review_models import ConversationPointerReview
from ac_platform.db.models import model_metadata
from tests.database.test_conversation_postgresql import (
    postgres_harness as _postgres_harness,
)
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_reports_postgresql import ReportFixture, _build_fixture
from tests.database.test_pointer_review_admission_postgresql import _report

ROOT = Path(__file__).parents[2]


@pytest.fixture
def postgres_harness() -> Any:
    yield from _postgres_harness.__wrapped__()  # type: ignore[attr-defined]


@pytest.fixture
def report_fixture(
    postgres_harness: Any, tmp_path_factory: pytest.TempPathFactory
) -> ReportFixture:
    return run(_build_fixture(postgres_harness, tmp_path_factory.mktemp("brain4-shadow")))


def migration(filename: str = "20261021_0117_brain4_reviews.py") -> Any:
    path = ROOT / "db/migrations/versions" / filename
    spec = importlib.util.spec_from_file_location(path.stem, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_migration_is_additive_and_passes_the_schema_gate_rules() -> None:
    from scripts.ci.migration_schema_gate import check_operations
    from scripts.ops.migration_safety import classify_source

    module = migration()
    assert (module.revision, module.down_revision) == ("20261021_0117", "20261021_0116")
    path = Path(module.__file__)
    item = classify_source(path.read_text(), str(path))
    check_operations([item], set())
    assert item.verdict == "additive"
    queue_module = migration("20261214_0176_brain4_jobs.py")
    queue_path = Path(queue_module.__file__)
    queue_migration = classify_source(queue_path.read_text(), str(queue_path))
    check_operations(
        [queue_migration],
        {("public", "conversation_brain4_reviews"), ("public", "conversation_recordings")},
    )
    assert queue_migration.verdict != "destructive"


def test_empty_migration_downgrades_reupgrades_and_matches_the_models(
    postgres_harness: Any,
) -> None:
    module = migration()
    with postgres_harness.begin() as connection:
        assert "conversation_brain4_reviews" in inspect(connection).get_table_names()
        context = MigrationContext.configure(connection, opts={"target_metadata": model_metadata()})
        with Operations.context(context):
            queue_module = migration("20261214_0176_brain4_jobs.py")
            queue_module.downgrade()
            module.downgrade()
            assert "conversation_brain4_reviews" not in inspect(connection).get_table_names()
            module.upgrade()
            queue_module.upgrade()
        assert compare_metadata(MigrationContext.configure(connection), model_metadata()) == []


def answer(segment_ids: list[str]) -> dict[str, Any]:
    first = segment_ids[:1]
    return {
        "call_type": "inbound",
        "dimensions": [
            {
                "id": dimension,
                "applicability": "applicable",
                "rating": 3,
                "confidence": "medium",
                "evidence": first,
                "observed": "You asked what happens next.",
                "coaching": "On your next relevant call, ask why.",
                "ethics_gate": "PASS" if dimension == "D07" else None,
            }
            for dimension in brain4.DIMENSION_IDS
        ],
    }


def test_a_shadow_read_is_admitted_saved_counted_shown_and_erased(
    postgres_harness: Any, report_fixture: ReportFixture
) -> None:
    async def exercise() -> None:
        engine = create_async_engine(postgres_harness.url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            report = await _report(sessions, report_fixture)
            async with sessions() as session:
                segments = await session.run_sync(
                    lambda sync: _segments(sync.connection(), report["draft_id"])
                )
            ids = [str(segment["id"]) for segment in segments]
            bodies: list[dict[str, Any]] = []

            def provider(body: dict[str, Any]) -> dict[str, Any]:
                bodies.append(body)
                return {
                    "candidates": [{"content": {"parts": [{"text": json.dumps(answer(ids))}]}}],
                    "usageMetadata": {"promptTokenCount": 9_000, "candidatesTokenCount": 2_100},
                }

            key = (report["recording_id"], report["transcript_revision"])
            now = datetime.now(UTC) + brain4_queue.INITIAL_DELAY
            async with sessions() as session:
                job = await session.get(ConversationBrain4Job, key)
                assert job is not None and job.state == "queued" and job.trigger == "auto"
                queued_at = job.queued_at
                for minutes, status in [(0, "rating"), (10, "still_rating"), (20, "delayed")]:
                    assert await brain4_queue.rating_progress(
                        session, report, has_read=False, now=queued_at + timedelta(minutes=minutes)
                    ) == {"brain4_status": status, "brain4_started_at": queued_at.isoformat()}
            blocked = await brain4_shadow.run(
                sessions, environment="development", call_provider=provider, now=now
            )
            assert blocked[0]["stopped"] == "ai_spend_feature_cap"
            assert not bodies
            async with sessions() as session:
                job = await session.get(ConversationBrain4Job, key)
                assert job is not None and job.state == "retrying" and job.attempts == 0
            await _budget(sessions)
            now += brain4_queue.DEFER

            def provider_rejected(_body: dict[str, Any]) -> dict[str, Any]:
                raise _ProviderFailure("provider_http_429")

            rejected = await brain4_shadow.read_one(
                sessions,
                key,
                environment="development",
                call_provider=provider_rejected,
                now=now,
            )
            assert rejected["outcome"] == "provider_http_429"
            now += timedelta(minutes=2)
            lines = await asyncio.gather(
                *(
                    brain4_shadow.read_one(
                        sessions, key, environment="development", call_provider=provider, now=now
                    )
                    for _ in range(2)
                )
            )
            assert [line.get("outcome") for line in lines].count("saved") == 1
            assert len(bodies) == 1
            body = bodies[0]
            assert body["systemInstruction"]["parts"][0]["text"].startswith("BRAIN4_SHADOW")
            assert body["generationConfig"]["responseJsonSchema"] == brain4.response_schema()
            envelope = {
                "recording_id": report["recording_id"],
                "run_id": report["run_id"],
                "source_sha256": report["source_sha256"],
                "transcript_revision": report["transcript_revision"],
            }
            async with sessions() as session:
                read = await brain4_shadow.latest(session, envelope)
                spent = await session.run_sync(
                    lambda sync: ledger.totals(
                        ledger.read(sync.connection(), datetime.now(UTC) - timedelta(hours=1))
                    )
                )
            assert read is not None and read["status"] == "beta"
            assert [e["segment_id"] for e in read["dimensions"][0]["evidence"]] == ids[:1]
            assert spent.by_feature.get("brain4_shadow", 0) > 0
            # Saved standalone Brain 4.0 reaches the Report even without a pointer review.
            async with sessions() as session:
                shown = await latest_review(session, envelope)
                assert shown is not None and shown["brain4"]["version"] == brain4.VERSION
                assert await brain4_queue.rating_progress(session, envelope, has_read=True) == {
                    "brain4_status": "saved",
                    "brain4_started_at": queued_at.isoformat(),
                }
            again = await brain4_shadow.run(
                sessions, environment="development", call_provider=provider, now=now
            )
            assert again == []
            # The Report's review read carries the shadow read when the review has none.
            pointer = {"version": "pointer-review/1", "overall": {"score": 70}, "pointers": []}
            async with sessions() as session, session.begin():
                session.add(
                    ConversationPointerReview(
                        id=uuid4(),
                        tenant_id=report["tenant_id"],
                        recording_id=report["recording_id"],
                        run_id=report["run_id"],
                        report_draft_id=report["draft_id"],
                        source_sha256=report["source_sha256"],
                        transcript_revision=report["transcript_revision"],
                        version="pointer-review/1",
                        model_id="fictional-offline",
                        prompt_sha256="c" * 64,
                        payload=pointer,
                        payload_sha256=payload_sha256(pointer),
                        created_by="fictional-test",
                        created_at=datetime.now(UTC),
                    )
                )
            async with sessions() as session:
                shown = await latest_review(session, envelope)
            assert shown is not None and shown["brain4"]["version"] == brain4.VERSION

            # A revoked permission is refused before any provider call.
            async with sessions() as session, session.begin():
                await session.execute(
                    update(ConversationPermission)
                    .where(ConversationPermission.id == report_fixture.prepared.state.permission_id)
                    .values(revoked_at=datetime.now(UTC))
                )
            # Replaying the same intent cannot consume another provider request.
            async with sessions() as session, session.begin():
                assert not await session.run_sync(
                    lambda sync: brain4_queue.enqueue(sync.connection(), *key, now)
                )
            assert len(bodies) == 1 and spent.by_feature["brain4_shadow"] > 0

            async with sessions() as session, session.begin():
                await erase_pointer_reviews_for_recording(
                    session, report["recording_id"], datetime.now(UTC)
                )
            async with sessions() as session:
                rows = (
                    await session.scalars(
                        select(ConversationBrain4Review).where(
                            ConversationBrain4Review.recording_id == report["recording_id"]
                        )
                    )
                ).all()
                assert await brain4_shadow.latest(session, envelope) is None
            assert rows and all(row.payload is None and row.erased_at for row in rows)
            texts = [str(segment.get("text")) for segment in segments if segment.get("text")]
            kept = json.dumps([[row.reason_code, row.model_id, row.state] for row in rows])
            assert not any(text in kept for text in texts)
        finally:
            await engine.dispose()

    run(exercise())


async def _budget(sessions: Any, environment: str = "development") -> None:
    async with sessions() as session, session.begin():
        await spend_store.save(
            session,
            environment,
            {"feature_caps_inr": {"brain4_shadow": 100}},
            person_id=None,
            reason="fictional test",
            now=datetime.now(UTC),
        )


def test_failures_retry_with_backoff_then_park_and_log(
    postgres_harness: Any, report_fixture: ReportFixture
) -> None:
    async def exercise() -> None:
        engine = create_async_engine(postgres_harness.url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            report = await _report(sessions, report_fixture)
            key = (report["recording_id"], report["transcript_revision"])
            now = datetime.now(UTC) + brain4_queue.INITIAL_DELAY
            await _budget(sessions)

            def provider(_body: dict[str, Any]) -> dict[str, Any]:
                raw = json.dumps({"call_type": "cold", "dimensions": []})
                return {
                    "candidates": [{"content": {"parts": [{"text": raw}]}}],
                    "usageMetadata": {"promptTokenCount": 9_000, "candidatesTokenCount": 40},
                }

            async def dispatch(at: datetime) -> dict[str, Any]:
                return await brain4_shadow.read_one(
                    sessions, key, environment="development", call_provider=provider, now=at
                )

            for attempt in range(1, brain4_queue.MAX_ATTEMPTS + 1):
                line = await dispatch(now)
                assert line["outcome"] == "parse_failed"
                assert (await dispatch(now))["skipped"] == "not_due"
                now += timedelta(minutes=2**attempt)
            assert line["ops"] == "brain4_retry_exhausted"
            async with sessions() as session:
                job = await session.get(ConversationBrain4Job, key)
                assert job is not None and job.next_attempt_at is None
                assert job.attempts == brain4_queue.MAX_ATTEMPTS
                progress = await brain4_queue.rating_progress(session, report, has_read=False)
                assert progress["brain4_status"] == "not_rated"
                assert progress["brain4_started_at"] == job.queued_at.isoformat()
                assert await brain4_shadow.latest(session, report) is None
            assert (await dispatch(now + timedelta(days=2)))["skipped"] == "not_due"
        finally:
            await engine.dispose()

    run(exercise())


def test_a_busy_provider_is_asked_again_and_a_flex_answer_costs_half(
    postgres_harness: Any, report_fixture: ReportFixture
) -> None:
    async def exercise() -> None:
        engine = create_async_engine(postgres_harness.url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            report = await _report(sessions, report_fixture)
            key = (report["recording_id"], report["transcript_revision"])
            await _budget(sessions)
            async with sessions() as session:
                job = await session.get(ConversationBrain4Job, key)
                segments = await session.run_sync(
                    lambda sync: _segments(sync.connection(), report["draft_id"])
                )
                assert job is not None and job.next_attempt_at == job.queued_at  # no idle wait
                now = max(job.queued_at, datetime.now(UTC))

            def busy(_body: dict[str, Any]) -> dict[str, Any]:
                raise _ProviderFailure("provider_http_503")

            async def read(provider: Any) -> dict[str, Any]:
                lines = await brain4_shadow.run(
                    sessions, environment="development", call_provider=provider, now=now
                )
                assert len(lines) == 1
                return lines[0]

            for attempt in range(1, brain4_queue.MAX_ATTEMPTS + 3):
                line = await read(busy)
                assert line["outcome"] == "provider_http_503" and "ops" not in line
                now += timedelta(minutes=min(2**attempt, brain4_queue.REFUSED_WAIT_MINUTES))

            def flex(_body: dict[str, Any]) -> dict[str, Any]:
                raw = json.dumps(answer([str(segments[0]["id"])]))
                usage = {"promptTokenCount": 9_000, "candidatesTokenCount": 2_100}
                return {
                    "candidates": [{"content": {"parts": [{"text": raw}]}}],
                    "usageMetadata": {**usage, "serviceTierFlex": 1},
                }

            assert (await read(flex))["outcome"] == "saved"
            async with sessions() as session:
                rows = (
                    await session.scalars(
                        select(ConversationBrain4Review).order_by(
                            ConversationBrain4Review.created_at
                        )
                    )
                ).all()
                # A refused request read nothing and costs nothing.
                assert all(row.cost_inr is None for row in rows[:-1])
                assert rows[-1].model_id == "gemini-3.8-flash:flex"
                half = tokens_inr("gemini", rows[-1].model_id, 9_000, 2_100, at=now)
                full = tokens_inr("gemini", brain4_shadow.MODEL_ID, 9_000, 2_100, at=now)
                assert rows[-1].cost_inr == half < full
                assert await brain4_shadow.latest(session, report) is not None
        finally:
            await engine.dispose()

    run(exercise())


def test_ambiguous_transport_remains_visible_without_resubmitting(
    postgres_harness: Any, report_fixture: ReportFixture
) -> None:
    async def exercise() -> None:
        engine = create_async_engine(postgres_harness.url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            report = await _report(sessions, report_fixture)
            key = (report["recording_id"], report["transcript_revision"])
            await _budget(sessions)

            def uncertain(_body: dict[str, Any]) -> dict[str, Any]:
                raise _ProviderFailure("timeout")

            now = datetime.now(UTC) + brain4_queue.INITIAL_DELAY
            first = await brain4_shadow.read_one(
                sessions, key, environment="development", call_provider=uncertain, now=now
            )
            assert first["ops"] == "brain4_dispatch_unknown"
            assert (
                await brain4_shadow.run(
                    sessions,
                    environment="development",
                    call_provider=uncertain,
                    now=now + timedelta(days=1),
                )
                == []
            )
            async with sessions() as session:
                job = await session.get(ConversationBrain4Job, key)
                assert job is not None
                progress = await brain4_queue.rating_progress(session, report, has_read=False)
                assert progress["brain4_status"] == "not_rated"
                assert progress["brain4_started_at"] == job.queued_at.isoformat()
                assert (
                    await session.scalar(select(func.count()).select_from(ConversationBrain4Review))
                    == 1
                )
        finally:
            await engine.dispose()

    run(exercise())


def test_reuses_a_retained_one_pass_read_without_budget_or_a_provider_request(
    postgres_harness: Any,
    report_fixture: ReportFixture,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from ac_platform.one_pass import markers, plan_publish

    async def exercise() -> None:
        engine = create_async_engine(postgres_harness.url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            report = await _report(sessions, report_fixture)
            async with sessions() as session:
                segments = await session.run_sync(
                    lambda sync: _segments(sync.connection(), report["draft_id"])
                )
            monkeypatch.setattr(
                plan_publish,
                "c4_read",
                lambda _connection, _report: plan_publish.Read(
                    report["tenant_id"],
                    report["recording_id"],
                    report["run_id"],
                    "c" * 64,
                    "d" * 64,
                    "gemini",
                    "gemini-3.8-flash",
                    markers.RECIPE_V2,
                ),
            )
            monkeypatch.setattr(
                plan_publish,
                "answer",
                lambda _root, _read: {"brain4": answer([str(segments[0]["id"])])},
            )

            def unexpected(_body: dict[str, Any]) -> Any:
                pytest.fail("The retained C4 answer already contains a usable Brain 4.0 read.")

            lines = await brain4_shadow.run(
                sessions,
                environment="development",
                call_provider=unexpected,
                storage_root=ROOT,
                now=datetime.now(UTC) + brain4_queue.INITIAL_DELAY,
            )
            assert lines[0]["source"] == "one_pass"
            async with sessions() as session:
                saved = await brain4_shadow.latest(session, report)
                assert saved is not None and saved["rated"] == 18
        finally:
            await engine.dispose()

    run(exercise())


def test_backfill_dry_run_is_read_only_then_apply_enqueues_once(
    postgres_harness: Any, report_fixture: ReportFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        engine = create_async_engine(postgres_harness.url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            report = await _report(sessions, report_fixture)
            key = (report["recording_id"], report["transcript_revision"])
            async with sessions() as session, session.begin():
                # Model a recording registered before the rollout whose report is regenerated.
                await session.execute(delete(ConversationBrain4Job))
                await session.execute(
                    update(ConversationRecording)
                    .where(ConversationRecording.id == key[0])
                    .values(brain4_auto_eligible=None)
                )
                draft = await session.get(ConversationReportDraft, report["draft_id"])
                assert draft is not None
                await brain4_queue.schedule(session, draft)
                assert await session.get(ConversationBrain4Job, key) is None
                assert await brain4_queue.rating_progress(session, report, has_read=False) == {
                    "brain4_status": "not_rated",
                    "brain4_started_at": None,
                }

            def unexpected_provider(_body: dict[str, Any]) -> Any:
                pytest.fail("A historical report dispatched an automatic read")

            reads = await brain4_shadow.run(
                sessions,
                environment="production",
                call_provider=unexpected_provider,
                now=datetime.now(UTC) + brain4_queue.INITIAL_DELAY,
            )
            assert reads == []
            estimate = brain4_backfill.estimate

            def check_read_only(connection: Any, **options: Any) -> dict[str, Any]:
                assert connection.scalar(text("SHOW transaction_read_only")) == "on"
                return estimate(connection, **options)

            monkeypatch.setattr(brain4_backfill, "estimate", check_read_only)
            options = {"days": 30, "environment": "production"}
            dry = await brain4_backfill.execute(postgres_harness.url, **options)
            assert dry["missing_reads"] == 1 and float(dry["estimated_inr"]) > 0
            async with sessions() as session:
                assert await session.get(ConversationBrain4Job, key) is None
            apply = await brain4_backfill.execute(postgres_harness.url, apply=True, **options)
            assert apply["queued"] == 1
            replay = await brain4_backfill.execute(postgres_harness.url, apply=True, **options)
            assert replay["queued"] == 0
            async with sessions() as session:
                job = await session.get(ConversationBrain4Job, key)
                assert job is not None and job.trigger == "backfill" and job.attempts == 0
            await _budget(sessions, "production")
            denied = await brain4_shadow.run(
                sessions,
                environment="production",
                call_provider=unexpected_provider,
                now=datetime.now(UTC) + brain4_queue.INITIAL_DELAY,
            )
            assert denied[0]["stopped"] == "ai_spend_backfill_cap"
        finally:
            await engine.dispose()

    run(exercise())
