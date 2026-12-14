"""Private submission queue snapshots through the real HTTP and lease paths."""

from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import Engine, delete, event, update

from ac_platform.conversation_intelligence import provider_lanes
from ac_platform.conversation_intelligence.broker_router import FixedProviderRouter, ProviderRoute
from ac_platform.conversation_intelligence.inference import INFERENCE_JOB
from ac_platform.conversation_intelligence.inference_worker import ConversationInferenceWorker
from ac_platform.conversation_intelligence.processing_plan import ProcessingPlanScheduler
from ac_platform.conversation_intelligence.provider_lanes import configure_provider_lanes
from ac_platform.conversation_intelligence.worker import OfflineConversationWorker
from ac_platform.outbox.models import Job
from tests.database.test_conversation_postgresql import postgres_harness as postgres_harness
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_conversation_processing_plan_postgresql import _make_due
from tests.database.test_conversation_reporting_pipeline_postgresql import ReportingBroker
from tests.database.test_conversation_submission_http_postgresql import (
    ORIGIN,
    _setup,
    _sign_in,
    _upload_for_read_test,
)
from tests.database.test_conversation_worker_postgresql import _reconcile, _wav_one_second_48k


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
        assert set(value) == {"ahead", "eta_seconds", "reason", "as_of"}
        assert datetime.fromisoformat(value["as_of"]).tzinfo is not None
        timestamps.append(value["as_of"])
        return {key: item for key, item in value.items() if key != "as_of"}

    assert await queue() == {"ahead": 0, "eta_seconds": None, "reason": None}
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

    def sample(index: int, duration: int) -> Job:
        finished = older + timedelta(minutes=index)
        return Job(
            id=uuid4(),
            tenant_id=other.tenant_id,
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

    historical = [sample(index, duration) for index, duration in enumerate((20, 40, 60, 80, 100))]
    async with setup.sessions.begin() as database:
        await configure_provider_lanes(database, provider_consumers=6, max_lanes_per_org=4)
        database.add_all([foreign_waiter, *leased, *historical[:4]])
    assert await queue() == {"ahead": 0, "eta_seconds": None, "reason": None}
    assert timestamps[-1] == timestamps[0]
    ticks += 5
    assert await queue() == {"ahead": 1, "eta_seconds": None, "reason": "lanes_busy"}
    async with setup.sessions.begin() as database:
        database.add(historical[4])
    ticks += 5
    assert await queue() == {"ahead": 1, "eta_seconds": 60, "reason": "lanes_busy"}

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
        assert await queue() == {"ahead": 1, "eta_seconds": 60, "reason": "org_cap"}
        ticks += 4
        assert await queue() == {"ahead": 1, "eta_seconds": 60, "reason": "org_cap"}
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
    assert await queue() == {"ahead": 3, "eta_seconds": 60, "reason": "org_cap"}

    recent = [sample(index, 3600 if index >= 14 else 100) for index in range(5, 25)]
    async with setup.sessions.begin() as database:
        database.add_all(recent)
    ticks += 5
    assert await queue() == {"ahead": 3, "eta_seconds": 1800, "reason": "org_cap"}

    # Remove the synthetic scheduling rows before the real work resumes.
    fixture_ids = [
        job.id for job in [foreign_waiter, *leased, *historical, *recent, *older_same_org]
    ]
    async with setup.sessions.begin() as database:
        await database.execute(delete(Job).where(Job.id.in_(fixture_ids)))


def test_submission_queue_reasons_eta_and_privacy(
    postgres_harness: Engine, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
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
                await _assert_submission_queue(setup, client, path, monkeypatch)

                broker = ReportingBroker(_wav_one_second_48k())
                router = FixedProviderRouter(
                    {
                        provider: ProviderRoute(provider, f"ref:credential:{provider}", broker)
                        for provider in ("elevenlabs", "gemini")
                    },
                    authority=setup.authority,
                )
                worker = ConversationInferenceWorker(
                    setup.sessions, setup.runtime.storage, router,
                    authority=setup.authority, org_lane_cap=4,
                )
                work = await worker.claim()
                assert work is not None
                assert (await client.get(path)).json()["queue"] is None
                await worker._dispatch(work)
                scheduler = ProcessingPlanScheduler(setup.sessions, setup.authority)
                for _ in range(8):
                    await worker.run_once()
                    await _make_due(setup, UUID(plan["id"]))
                    await scheduler.step()
                done = await client.get(path)
                assert done.status_code == 200, done.text
                assert done.json()["has_report"] is True
                assert done.json()["queue"] is None
                client.cookies.clear()
                client.cookies.set("ac_xray_guest", setup.stranger.token)
                assert (await client.get(path)).status_code == 404
        finally:
            await setup.engine.dispose()

    run(exercise())
