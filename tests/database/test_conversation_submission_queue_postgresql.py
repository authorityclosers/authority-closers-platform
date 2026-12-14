"""Private submission queue snapshots through the real HTTP and lease paths."""

from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import Engine, delete, event, insert, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.conversation_intelligence import acquisition_reports, provider_lanes
from ac_platform.conversation_intelligence.broker_router import FixedProviderRouter, ProviderRoute
from ac_platform.conversation_intelligence.checkpoints import Checkpoint
from ac_platform.conversation_intelligence.entitlements import Reservation
from ac_platform.conversation_intelligence.inference import INFERENCE_JOB
from ac_platform.conversation_intelligence.inference_broker import InferenceBrokerError
from ac_platform.conversation_intelligence.inference_worker import ConversationInferenceWorker
from ac_platform.conversation_intelligence.models import (
    ConversationCheckpoint,
    ConversationRecording,
)
from ac_platform.conversation_intelligence.processing_plan import ProcessingPlanScheduler
from ac_platform.conversation_intelligence.provider_call import in_provider_call
from ac_platform.conversation_intelligence.provider_lanes import (
    configure_provider_lanes,
    lock_provider_lanes,
    read_provider_queue,
)
from ac_platform.conversation_intelligence.providers import ProviderResult
from ac_platform.conversation_intelligence.reporting_pipeline import ReportingPipeline
from ac_platform.conversation_intelligence.worker import OfflineConversationWorker
from ac_platform.outbox.models import Job
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import ROOT, run, seed
from tests.database.test_conversation_processing_plan_postgresql import _make_due
from tests.database.test_conversation_reporting_pipeline_postgresql import ReportingBroker
from tests.database.test_conversation_submission_http_postgresql import (
    ORIGIN,
    _setup,
    _sign_in,
    _upload_for_read_test,
)
from tests.database.test_conversation_worker_postgresql import _reconcile, _wav_one_second_48k


@pytest.fixture
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def _duration_sample(tenant_id: UUID, start: datetime, index: int, duration: int) -> Job:
    finished = start + timedelta(minutes=index)
    return Job(
        id=uuid4(),
        tenant_id=tenant_id,
        kind=INFERENCE_JOB,
        dedupe_key=f"synthetic-duration:{index}",
        payload={},
        status="succeeded",
        provider_idempotency_key=f"synthetic-key:{index}",
        dispatch_started_at=finished - timedelta(seconds=duration),
        provider_receipt={"synthetic": True},
        provider_receipt_digest="0" * 64,
        receipt_recorded_at=finished,
    )


async def _assert_submission_queue(
    setup: SimpleNamespace, client: httpx.AsyncClient, path: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    ticks = 0.0
    timestamps: list[str] = []
    monkeypatch.setattr(provider_lanes, "monotonic", lambda: ticks)

    async def queue() -> dict[str, Any]:
        response = await client.get(path)
        assert response.status_code == 200, response.text
        value = response.json()["queue"]
        assert isinstance(value, dict)
        assert set(value) == {"ahead", "ahead_exact", "eta_seconds", "reason", "as_of"}
        assert datetime.fromisoformat(value["as_of"]).tzinfo is not None
        timestamps.append(value["as_of"])
        return {key: item for key, item in value.items() if key != "as_of"}

    assert await queue() == {"ahead": 0, "ahead_exact": True, "eta_seconds": None, "reason": None}
    other = await seed(setup.engine)
    third = await seed(setup.engine)
    now = datetime.now(UTC)
    older = now - timedelta(days=1)
    foreign_waiter = Job(
        id=uuid4(),
        tenant_id=other.tenant_id,
        kind=INFERENCE_JOB,
        dedupe_key="private-synthetic-queue-entry",
        payload={"foreign_details": "private-synthetic-job-payload"},
        available_at=older,
    )
    leased = [
        Job(
            id=uuid4(),
            tenant_id=other.tenant_id if index < 3 else third.tenant_id,
            kind=INFERENCE_JOB,
            dedupe_key=f"synthetic-active:{index}",
            payload={},
            status="leased",
            leased_until=now + timedelta(minutes=10),
            lease_token=uuid4(),
        )
        for index in range(6)
    ]

    historical = [
        _duration_sample(other.tenant_id, older, index, duration)
        for index, duration in enumerate((20, 40, 60, 80, 100))
    ]
    async with setup.sessions.begin() as database:
        await configure_provider_lanes(database, provider_consumers=6, max_lanes_per_org=4)
        database.add_all([foreign_waiter, *leased, *historical[:4]])
    assert await queue() == {"ahead": 0, "ahead_exact": True, "eta_seconds": None, "reason": None}
    assert timestamps[-1] == timestamps[0]
    ticks += 5
    assert await queue() == {
        "ahead": 1,
        "ahead_exact": True,
        "eta_seconds": None,
        "reason": "lanes_busy",
    }
    async with setup.sessions.begin() as database:
        database.add(historical[4])
    ticks += 5
    assert await queue() == {
        "ahead": 1,
        "ahead_exact": True,
        "eta_seconds": 60,
        "reason": "lanes_busy",
    }

    async with setup.sessions.begin() as database:
        await database.execute(
            update(Job)
            .where(Job.id.in_([job.id for job in leased[:4]]))
            .values(tenant_id=setup.state.tenant_id)
        )
        await database.execute(delete(Job).where(Job.id.in_([job.id for job in leased[4:]])))
        # B will start before this older A submission even with two idle lanes.
        await database.execute(
            update(Job).where(Job.id == foreign_waiter.id).values(available_at=now)
        )
    statements: list[str] = []

    def capture(_connection: Any, _cursor: Any, sql: str, *args: Any) -> None:
        if "provider_queue_waiting" in sql:
            statements.append(sql)

    ticks += 5
    event.listen(setup.engine.sync_engine, "before_cursor_execute", capture)
    try:
        assert await queue() == {
            "ahead": 1,
            "ahead_exact": True,
            "eta_seconds": 60,
            "reason": "org_cap",
        }
        ticks += 4
        assert await queue() == {
            "ahead": 1,
            "ahead_exact": True,
            "eta_seconds": 60,
            "reason": "org_cap",
        }
        assert timestamps[-1] == timestamps[-2]
    finally:
        event.remove(setup.engine.sync_engine, "before_cursor_execute", capture)
    assert len(statements) == 1
    assert "FOR UPDATE" not in statements[0]
    body = (await client.get(path)).text
    assert str(other.tenant_id) not in body
    assert str(third.tenant_id) not in body
    assert str(foreign_waiter.id) not in body
    assert "private-synthetic" not in body

    older_same_org = [
        Job(
            id=uuid4(),
            tenant_id=setup.state.tenant_id,
            kind=INFERENCE_JOB,
            dedupe_key=f"synthetic-older:{index}",
            payload={},
            available_at=older,
        )
        for index in range(2)
    ]
    async with setup.sessions.begin() as database:
        database.add_all(older_same_org)
    ticks += 5
    assert await queue() == {
        "ahead": 3,
        "ahead_exact": True,
        "eta_seconds": 60,
        "reason": "org_cap",
    }

    recent = [
        _duration_sample(other.tenant_id, older, index, 3600 if index >= 14 else 100)
        for index in range(5, 25)
    ]
    async with setup.sessions.begin() as database:
        database.add_all(recent)
    ticks += 5
    assert await queue() == {
        "ahead": 3,
        "ahead_exact": True,
        "eta_seconds": 1800,
        "reason": "org_cap",
    }

    # Remove the synthetic scheduling rows before the real work resumes.
    fixture_ids = [
        job.id for job in [foreign_waiter, *leased, *historical, *recent, *older_same_org]
    ]
    async with setup.sessions.begin() as database:
        await database.execute(delete(Job).where(Job.id.in_(fixture_ids)))


@asynccontextmanager
async def _queued_submission(
    postgres_harness: Engine, tmp_path: Path
) -> AsyncIterator[tuple[SimpleNamespace, httpx.AsyncClient, str, UUID]]:
    setup = await _setup(postgres_harness, tmp_path, gemini=True)
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
        ) as client:
            _sign_in(setup, client)
            path, _ = await _upload_for_read_test(setup, client)
            assert (await client.get(path)).json()["queue"] is None
            await _reconcile(setup.sessions, setup.state)
            local = OfflineConversationWorker(
                setup.sessions,
                storage=setup.runtime.storage,
                scratch=setup.runtime.scratch,
                environment="test",
            )
            assert await local.run_once()
            quote = await client.post(
                path + "/plan/quote",
                headers={"Origin": ORIGIN, "Idempotency-Key": "queue-plan-quote"},
            )
            assert quote.status_code == 201, quote.text
            plan = quote.json()
            accepted = await client.post(
                path + "/plan",
                json={
                    "plan_id": plan["id"],
                    "plan_fingerprint": plan["plan_fingerprint"],
                    "privacy_revision": plan["privacy_revision"],
                    "accepted": True,
                },
                headers={"Origin": ORIGIN, "Idempotency-Key": "queue-plan-accept"},
            )
            assert accepted.status_code == 202, accepted.text
            yield setup, client, path, UUID(plan["id"])
    finally:
        await setup.engine.dispose()


def _provider_worker(
    setup: SimpleNamespace, broker: ReportingBroker
) -> ConversationInferenceWorker:
    router = FixedProviderRouter(
        {
            provider: ProviderRoute(provider, f"ref:credential:{provider}", broker)
            for provider in ("elevenlabs", "gemini")
        },
        authority=setup.authority,
    )
    return ConversationInferenceWorker(
        setup.sessions,
        setup.runtime.storage,
        router,
        authority=setup.authority,
        org_lane_cap=4,
    )


def test_submission_queue_reasons_eta_and_privacy(
    postgres_harness: Engine, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with _queued_submission(postgres_harness, tmp_path) as (setup, client, path, plan_id):
            schema = setup.app.openapi()
            progress_path = path.rsplit("/", 1)[0] + "/{submission_id}"
            response = schema["paths"][progress_path]["get"]["responses"]["200"]
            components = schema["components"]["schemas"]
            progress_ref = response["content"]["application/json"]["schema"]["$ref"]
            progress = components[progress_ref.rsplit("/", 1)[-1]]
            queue_variants = progress["properties"]["queue"]["anyOf"]
            assert {"type": "null"} in queue_variants
            queue_ref = next(variant["$ref"] for variant in queue_variants if "$ref" in variant)
            queue_model = components[queue_ref.rsplit("/", 1)[-1]]
            assert {"ahead", "ahead_exact"} <= set(queue_model["required"])
            assert queue_model["properties"]["ahead"]["type"] == "integer"
            assert queue_model["properties"]["ahead_exact"]["type"] == "boolean"

            await _assert_submission_queue(setup, client, path, monkeypatch)

            broker = ReportingBroker(_wav_one_second_48k())
            worker = _provider_worker(setup, broker)
            work = await worker.claim()
            assert work is not None
            assert (await client.get(path)).json()["queue"] is None
            await worker._dispatch(work)
            scheduler = ProcessingPlanScheduler(setup.sessions, setup.authority)
            for _ in range(8):
                await worker.run_once()
                await _make_due(setup, plan_id)
                await scheduler.step()
            done = await client.get(path)
            assert done.status_code == 200, done.text
            assert done.json()["has_report"] is True
            assert done.json()["queue"] is None
            client.cookies.clear()
            client.cookies.set("ac_xray_guest", setup.stranger.token)
            assert (await client.get(path)).status_code == 404

    run(exercise())


async def _add_backlog(
    setup: SimpleNamespace, tenant_id: UUID, oldest: datetime, count: int
) -> list[UUID]:
    jobs = [uuid4() for _ in range(count)]
    async with setup.sessions.begin() as database:
        await database.execute(
            insert(Job),
            [
                {
                    "id": job_id,
                    "kind": INFERENCE_JOB,
                    "tenant_id": tenant_id,
                    "dedupe_key": f"synthetic-backlog:{index}",
                    "payload": {},
                    "status": "queued" if index % 2 == 0 else "retry_wait",
                    "available_at": oldest + timedelta(seconds=index),
                }
                for index, job_id in enumerate(jobs)
            ],
        )
    return jobs


@pytest.mark.parametrize(("sample_count", "eta"), [(4, None), (5, 1800)])
def test_submission_queue_reports_integer_past_org_horizon(
    postgres_harness: Engine, tmp_path: Path, sample_count: int, eta: int | None
) -> None:
    async def exercise() -> None:
        async with _queued_submission(postgres_harness, tmp_path) as (setup, client, path, _):
            horizon = 2000
            oldest = datetime.now(UTC) - timedelta(days=1)
            tenant_id = setup.state.tenant_id
            jobs = await _add_backlog(setup, tenant_id, oldest, horizon + 25)
            async with setup.sessions.begin() as database:
                database.add_all(
                    _duration_sample(tenant_id, oldest, index, 1) for index in range(sample_count)
                )

            response = await client.get(path)
            assert response.status_code == 200, response.text
            queue = response.json()["queue"]
            assert set(queue) == {"ahead", "ahead_exact", "eta_seconds", "reason", "as_of"}
            assert type(queue["ahead"]) is int and queue["ahead"] == horizon
            assert queue["ahead_exact"] is False
            assert queue["eta_seconds"] == eta

            async with setup.sessions() as database:
                boundary = await read_provider_queue(
                    database, job_id=jobs[horizon - 1], tenant_id=tenant_id
                )
                assert boundary is not None and boundary["ahead"] == horizon - 1
                assert boundary["ahead_exact"] is True
                assert boundary["eta_seconds"] == eta
                assert boundary["as_of"] == queue["as_of"]

    run(exercise())


def test_submission_queue_replays_org_heads_before_deep_backlog(
    postgres_harness: Engine, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with _queued_submission(postgres_harness, tmp_path) as (setup, client, path, _):
            horizon = 2000
            oldest = datetime.now(UTC) - timedelta(days=1)
            other = await seed(setup.engine)
            jobs = await _add_backlog(setup, other.tenant_id, oldest, horizon + 25)
            async with setup.sessions.begin() as database:
                await configure_provider_lanes(database, provider_consumers=2, max_lanes_per_org=1)
                state = await lock_provider_lanes(database)
                state.recent_tenants = [str(other.tenant_id)]
                database.add_all(
                    _duration_sample(other.tenant_id, oldest, index, 30) for index in range(5)
                )

            replay_sizes: list[int] = []
            original = provider_lanes._claim_order

            def track_replay(pending: list[UUID | None], *args: Any) -> Iterator[int]:
                replay_sizes.append(len(pending))
                return original(pending, *args)

            monkeypatch.setattr(provider_lanes, "_claim_order", track_replay)
            response = await client.get(path)
            assert response.status_code == 200, response.text
            queue = response.json()["queue"]
            assert queue["ahead"] == 0
            assert queue["ahead_exact"] is True
            assert queue["eta_seconds"] == 30

            async with setup.sessions() as database:
                boundary = await read_provider_queue(
                    database, job_id=jobs[horizon - 2], tenant_id=other.tenant_id
                )
                assert boundary is not None and boundary["ahead"] == horizon - 1
                assert boundary["ahead_exact"] is True
                overflow = await read_provider_queue(
                    database, job_id=jobs[horizon - 1], tenant_id=other.tenant_id
                )
                assert overflow is not None and overflow["ahead"] == horizon - 1
                assert overflow["ahead_exact"] is False
                assert overflow["as_of"] == boundary["as_of"] == queue["as_of"]
            assert replay_sizes == [horizon]

    run(exercise())


@pytest.mark.parametrize("failure", ["database", "replay"])
def test_submission_status_survives_queue_failure_and_recovers_on_next_poll(
    postgres_harness: Engine,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    failure: str,
) -> None:
    async def exercise() -> None:
        async with _queued_submission(postgres_harness, tmp_path) as (_, client, path, _):
            with monkeypatch.context() as patches:
                if failure == "database":

                    async def broken_query(database: AsyncSession, **_: Any) -> None:
                        await database.execute(text("SELECT 1 / 0"))

                    patches.setattr(acquisition_reports, "read_provider_queue", broken_query)
                else:

                    def broken_replay(*_: Any) -> Iterator[int]:
                        yield 0
                        raise KeyError("synthetic replay error")

                    patches.setattr(provider_lanes, "_claim_order", broken_replay)

                response = await client.get(path)
                assert response.status_code == 200, response.text
                status = response.json()
                assert status["queue"] is None
                assert status["submission_id"] == path.rsplit("/", 1)[-1]
                assert "Provider queue unavailable" in caplog.text
                assert "synthetic replay error" not in caplog.text

            recovered = await client.get(path)
            assert recovered.status_code == 200, recovered.text
            assert recovered.json()["queue"]["ahead"] == 0

    run(exercise())


def test_capped_broker_error_rolls_back_checkpoints_written_during_dispatch(
    postgres_harness: Engine, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with _queued_submission(postgres_harness, tmp_path) as (setup, _, _, plan_id):
            broker = ReportingBroker(_wav_one_second_48k())
            worker = _provider_worker(setup, broker)
            assert await worker.run_once()  # C2
            await _make_due(setup, plan_id)
            assert await ProcessingPlanScheduler(setup.sessions, setup.authority).step()
            work = await worker.claim()
            assert work is not None

            original_save = ReportingPipeline.save
            written: UUID | None = None

            async def save_with_new_alignment(
                pipeline: ReportingPipeline,
                recording: ConversationRecording,
                checkpoint: Checkpoint,
                payload: dict[str, Any],
            ) -> ConversationCheckpoint:
                nonlocal written
                if in_provider_call() and checkpoint.stage == "C3":
                    # Exercise the real insert/flush path with a fresh cache key.
                    fresh = replace(checkpoint, replicate="synthetic-effect-scope")
                    written = (await original_save(pipeline, recording, fresh, payload)).id
                return await original_save(pipeline, recording, checkpoint, payload)

            started_slot_timestamp: datetime | None = None

            async def broker_error(reservation: Reservation, _payload: bytes) -> ProviderResult:
                nonlocal started_slot_timestamp
                assert reservation.quote.provider_id == "gemini"
                assert written is not None
                async with setup.sessions() as database:
                    started_slot_timestamp = await database.scalar(
                        select(Job.updated_at).where(Job.id == work.job_id)
                    )
                raise InferenceBrokerError("broker_failed")

            monkeypatch.setattr(ReportingPipeline, "save", save_with_new_alignment)
            monkeypatch.setattr(broker, "execute", broker_error)
            with pytest.raises(InferenceBrokerError, match="broker_failed"):
                await worker._dispatch(work)

            async with setup.sessions() as database:
                assert written is not None
                assert await database.get(ConversationCheckpoint, written) is None
                job = await database.get(Job, work.job_id)
                assert job is not None and job.provider_receipt is None
                assert started_slot_timestamp is not None
                assert job.updated_at > started_slot_timestamp
                assert job.status == "leased" and job.lease_token == work.lease_token

    run(exercise())
