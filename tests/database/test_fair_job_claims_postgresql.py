"""Real PostgreSQL proof that analysis claims take turns across organisations.

Organisation A bulk-imports 50 calls before organisation B uploads one. Claims
were first-in-first-out across all organisations, so B's call waited behind all
50. The claims keep A's FIFO order and give B the next turn. Provider leases
cap A's concurrency across independent workers and database connections.
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, func, insert, select, update
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from ac_platform.audit.service import AuditRepository
from ac_platform.conversation_intelligence.application import LOCAL_JOB
from ac_platform.conversation_intelligence.execution_control import ConversationExecutionPaused
from ac_platform.conversation_intelligence.inference import INFERENCE_JOB
from ac_platform.conversation_intelligence.inference_worker import ConversationInferenceWorker
from ac_platform.conversation_intelligence.provider_lane_models import ProviderLaneState
from ac_platform.conversation_intelligence.provider_lanes import (
    configure_provider_lanes,
    read_provider_queue,
)
from ac_platform.conversation_intelligence.storage import PrivateLocalRecordingStorage
from ac_platform.conversation_intelligence.worker import OfflineConversationWorker, Work
from ac_platform.outbox.models import Job, JobStatus
from ac_platform.outbox.repository import JobRepository, RecoveryStateRepository
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import ROOT, ActorFixture, run, seed

BULK = 50


@pytest.fixture
def postgres_harness() -> Iterator[Engine]:
    # Each test owns its queue: jobs left by another test would compete.
    yield from conversation_harness(ROOT)


async def _ready(sessions: async_sessionmaker[AsyncSession], state: ActorFixture) -> int:
    actor = replace(
        state.actor,
        permissions=frozenset({"recovery_reconcile", "global_recovery_reconcile"}),
    )
    async with sessions() as database, database.begin():
        recovery = await RecoveryStateRepository(database).reconcile(
            actor=actor,
            reason="Isolated fair-claim fixture reconciliation",
            audit=AuditRepository(database),
            operations_tenant_id=state.tenant_id,
        )
        return recovery.generation


async def _queue(
    sessions: async_sessionmaker[AsyncSession],
    *,
    kind: str,
    generation: int,
    bulk_tenant: UUID,
    single_tenant: UUID,
    bulk_count: int = BULK,
    single_count: int = 1,
) -> tuple[list[UUID], list[UUID]]:
    """A's jobs, then B's, each a second newer than the one before."""

    external = kind == INFERENCE_JOB
    bulk = [uuid4() for _ in range(bulk_count)]
    singles = [uuid4() for _ in range(single_count)]
    start = datetime.now(UTC) - timedelta(hours=1)
    rows = []
    for index, (job_id, tenant_id) in enumerate(
        [
            *((job_id, bulk_tenant) for job_id in bulk),
            *((job_id, single_tenant) for job_id in singles),
        ]
    ):
        created = start + timedelta(seconds=index)
        rows.append(
            {
                "id": job_id,
                "tenant_id": tenant_id,
                "kind": kind,
                "dedupe_key": f"fair-claims:{job_id}",
                "payload": {},
                "external_side_effect": external,
                "recovery_generation": generation if external else 0,
                "status": JobStatus.QUEUED.value,
                "attempt_count": 0,
                "max_attempts": 3,
                "available_at": created,
                "created_at": created,
                "updated_at": created,
            }
        )
    async with sessions() as database, database.begin():
        await database.execute(insert(Job), rows)
    return bulk, singles


async def _two_orgs(
    postgres_harness: Engine,
) -> tuple[AsyncEngine, ActorFixture, ActorFixture, int]:
    engine = create_async_engine(postgres_harness.url, pool_size=4, max_overflow=0)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    bulk_org, single_org = await seed(engine), await seed(engine)
    generation = await _ready(sessions, bulk_org)
    return engine, bulk_org, single_org, generation


def _local_worker(
    sessions: async_sessionmaker[AsyncSession], root: Path
) -> OfflineConversationWorker:
    return OfflineConversationWorker(
        sessions,
        storage=PrivateLocalRecordingStorage(root / "conversation-objects"),
        scratch=PrivateLocalRecordingStorage(root / "conversation-scratch"),
        environment="test",
    )


def _provider_worker(
    sessions: async_sessionmaker[AsyncSession], root: Path, *, cap: int | None = None
) -> ConversationInferenceWorker:
    broker: Any = object()  # claims never reach the broker; nothing is dispatched
    return ConversationInferenceWorker(
        sessions, PrivateLocalRecordingStorage(root / "provider-objects"), broker, org_lane_cap=cap
    )


def test_local_claims_take_turns_across_organisations(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def scenario() -> None:
        engine, bulk_org, single_org, generation = await _two_orgs(postgres_harness)
        try:
            sessions = async_sessionmaker(engine, expire_on_commit=False)
            bulk, (single,) = await _queue(
                sessions,
                kind=LOCAL_JOB,
                generation=generation,
                bulk_tenant=bulk_org.tenant_id,
                single_tenant=single_org.tenant_id,
            )
            worker = _local_worker(sessions, tmp_path)
            local_work = [await worker.claim() for _ in range(4)]
            claimed = [work.job_id for work in local_work if work is not None]

            assert single in claimed[:2]
            # A keeps its own queue order around B's turn.
            assert [job_id for job_id in claimed if job_id != single] == bulk[:3]
        finally:
            await engine.dispose()

    run(scenario())


def test_single_lane_preserves_tenant_turns_and_fifo(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def scenario() -> None:
        engine, bulk_org, single_org, generation = await _two_orgs(postgres_harness)
        try:
            sessions = async_sessionmaker(engine, expire_on_commit=False)
            bulk, (single,) = await _queue(
                sessions,
                kind=INFERENCE_JOB,
                generation=generation,
                bulk_tenant=bulk_org.tenant_id,
                single_tenant=single_org.tenant_id,
            )
            # Before: plain FIFO hands A's first two jobs out and B waits for all 50.
            async with sessions() as database:
                transaction = await database.begin()
                fifo = [
                    (await JobRepository(database).claim(kinds=(INFERENCE_JOB,), limit=1))[0].id
                    for _ in range(2)
                ]
                await transaction.rollback()
            assert fifo == bulk[:2]

            # One consumer finishes its claim before asking for another lane.
            worker = _provider_worker(sessions, tmp_path)
            claimed = []
            for _ in range(4):
                work = await worker.claim()
                assert work is not None
                claimed.append(work.job_id)
                async with sessions() as database, database.begin():
                    repo = JobRepository(database)
                    key = f"synthetic:{work.job_id}"
                    await repo.record_dispatch_started(
                        work.job_id,
                        work.lease_token,
                        provider_idempotency_key=key,
                        recovery_generation=work.recovery_generation,
                    )
                    await repo.record_receipt(
                        work.job_id, work.lease_token, {"idempotency_key": key}
                    )
                    await repo.complete(work.job_id, work.lease_token)
            assert claimed == [bulk[0], single, *bulk[1:3]]
        finally:
            await engine.dispose()

    run(scenario())


def test_single_lane_claims_with_live_orphan_and_forgets_turns_on_restart(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def scenario() -> None:
        engine, bulk_org, other_org, generation = await _two_orgs(postgres_harness)
        try:
            sessions = async_sessionmaker(engine, expire_on_commit=False)
            bulk, (other,) = await _queue(
                sessions,
                kind=INFERENCE_JOB,
                generation=generation,
                bulk_tenant=bulk_org.tenant_id,
                single_tenant=other_org.tenant_id,
                bulk_count=3,
            )
            async with sessions.begin() as database:
                await configure_provider_lanes(database, provider_consumers=1, max_lanes_per_org=1)
                # A stale persisted turn must have no effect on an inactive cap.
                await database.execute(
                    update(ProviderLaneState).values(recent_tenants=[str(bulk_org.tenant_id)])
                )
            worker = _provider_worker(sessions, tmp_path)
            orphan = await worker.claim()
            assert orphan is not None and orphan.job_id == bulk[0]

            # A restart forgets the turn and claims the next FIFO job even
            # while the previous worker's durable lease is still unexpired.
            restarted = _provider_worker(sessions, tmp_path)
            successor = await restarted.claim()
            assert successor is not None and successor.job_id == bulk[1]
            next_turn = await restarted.claim()
            assert next_turn is not None and next_turn.job_id == other
            async with sessions() as database:
                assert (
                    await database.scalar(
                        select(Job.leased_until > func.now()).where(Job.id == orphan.job_id)
                    )
                    is True
                )
                assert await database.scalar(select(ProviderLaneState.recent_tenants)) == [
                    str(bulk_org.tenant_id)
                ]
        finally:
            await engine.dispose()

    run(scenario())


@pytest.mark.parametrize("cap", [None, 4])
def test_pause_racing_claim_requeues_only_with_active_cap(
    postgres_harness: Engine, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, cap: int | None
) -> None:
    async def scenario() -> None:
        engine, bulk_org, other_org, generation = await _two_orgs(postgres_harness)
        try:
            sessions = async_sessionmaker(engine, expire_on_commit=False)
            (job_id,), _ = await _queue(
                sessions,
                kind=INFERENCE_JOB,
                generation=generation,
                bulk_tenant=bulk_org.tenant_id,
                single_tenant=other_org.tenant_id,
                bulk_count=1,
                single_count=0,
            )
            worker = _provider_worker(sessions, tmp_path, cap=cap)
            seen: list[Work] = []

            async def pause_after_claim(work: Work) -> None:
                seen.append(work)
                raise ConversationExecutionPaused

            monkeypatch.setattr(worker, "_dispatch", pause_after_claim)
            assert await worker.run_once()
            async with sessions() as database:
                job = await database.get(Job, job_id)
                assert job is not None
                assert job.dispatch_started_at is None
                if cap is None:
                    assert job.status == JobStatus.LEASED.value
                    assert job.lease_token == seen[0].lease_token
                    assert job.attempt_count == 1
                else:
                    assert job.status == JobStatus.QUEUED.value
                    assert job.lease_token is None
                    assert job.leased_until is None
                    assert job.attempt_count == 0
            if cap is not None:
                resumed = await worker.claim()
                assert resumed is not None and resumed.job_id == job_id
                assert resumed.lease_token != seen[0].lease_token
        finally:
            await engine.dispose()

    run(scenario())


@pytest.mark.parametrize("separate_workers", [False, True])
def test_six_lanes_cap_one_org_and_release_on_expiry(
    postgres_harness: Engine, tmp_path: Path, separate_workers: bool
) -> None:
    async def scenario() -> None:
        engine, bulk_org, other_org, generation = await _two_orgs(postgres_harness)
        second_engine = create_async_engine(postgres_harness.url)
        try:
            sessions = async_sessionmaker(engine, expire_on_commit=False)
            async with sessions.begin() as database:
                await configure_provider_lanes(database, provider_consumers=6, max_lanes_per_org=4)
            bulk, others = await _queue(
                sessions,
                kind=INFERENCE_JOB,
                generation=generation,
                bulk_tenant=bulk_org.tenant_id,
                single_tenant=other_org.tenant_id,
                bulk_count=8,
                single_count=2,
            )
            worker = _provider_worker(sessions, tmp_path, cap=4)
            peer = (
                _provider_worker(
                    async_sessionmaker(second_engine, expire_on_commit=False), tmp_path, cap=4
                )
                if separate_workers
                else worker
            )
            # Even with A's older backlog, the second available lane claims B.
            first = await worker.claim()
            assert first is not None and first.job_id == bulk[0]
            async with sessions() as database:
                # The next B job jumps A's older queue because A just took a turn.
                for job_id, tenant, ahead in [
                    (others[0], other_org.tenant_id, 0),
                    (bulk[1], bulk_org.tenant_id, 1),
                ]:
                    snapshot = await read_provider_queue(database, job_id=job_id, tenant_id=tenant)
                    assert snapshot is not None and snapshot["ahead"] == ahead
            second = await peer.claim()
            assert second is not None and second.job_id == others[0]

            concurrent = await asyncio.gather(
                worker.claim(), peer.claim(), worker.claim(), peer.claim()
            )
            claimed = [first, second, *(work for work in concurrent if work is not None)]
            assert len(claimed) == 6
            assert {work.job_id for work in claimed} == {*bulk[:4], *others}
            assert all(work is None for work in await asyncio.gather(worker.claim(), peer.claim()))

            # Let A's second lease expire. Its slot goes to the next FIFO job
            # (in this case the eligible expired job), once, under a fresh token.
            expired = next(work for work in claimed if work.job_id == bulk[1])
            async with sessions.begin() as database:
                await database.execute(
                    update(Job)
                    .where(Job.id == expired.job_id)
                    .values(leased_until=func.now() - timedelta(seconds=1))
                )
            again = await asyncio.gather(worker.claim(), peer.claim())
            reclaimed = [work for work in again if work is not None]
            assert len(reclaimed) == 1
            assert reclaimed[0].job_id == expired.job_id
            assert reclaimed[0].lease_token != expired.lease_token
            async with sessions() as database:
                rows = await database.execute(
                    select(Job.tenant_id, func.count())
                    .where(Job.kind == INFERENCE_JOB, Job.leased_until > func.now())
                    .group_by(Job.tenant_id)
                )
                by_org = {tenant: count for tenant, count in rows}
                assert by_org == {bulk_org.tenant_id: 4, other_org.tenant_id: 2}
        finally:
            await second_engine.dispose()
            await engine.dispose()

    run(scenario())


def test_uncommitted_renewal_cannot_free_an_org_slot(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def scenario() -> None:
        engine, bulk_org, other_org, generation = await _two_orgs(postgres_harness)
        try:
            sessions = async_sessionmaker(engine, expire_on_commit=False)
            await _queue(
                sessions,
                kind=INFERENCE_JOB,
                generation=generation,
                bulk_tenant=bulk_org.tenant_id,
                single_tenant=other_org.tenant_id,
                bulk_count=2,
                single_count=0,
            )
            worker = _provider_worker(sessions, tmp_path, cap=1)
            work = await worker.claim()
            assert work is not None
            async with sessions.begin() as database:
                await database.execute(
                    update(Job)
                    .where(Job.id == work.job_id)
                    .values(leased_until=func.now() - timedelta(seconds=1))
                )
            async with sessions.begin() as renewing:
                # Another connection sees expiry, while this transaction's
                # renewal is already written and still holds the job row lock.
                await renewing.execute(
                    update(Job)
                    .where(Job.id == work.job_id)
                    .values(leased_until=func.now() + timedelta(minutes=5))
                )
                # This transaction stays open until the claim returns, so a claim
                # that waited for the row would end in the harness's lock_timeout
                # error. Only waiting for a lock counts, not a slow machine.
                assert await worker.claim() is None
            assert await worker.claim() is None
        finally:
            await engine.dispose()

    run(scenario())


@pytest.mark.parametrize("phase", ["before_dispatch", "in_flight", "expired", "with_receipt"])
def test_idle_recovery_respects_dispatch_evidence(
    postgres_harness: Engine, tmp_path: Path, phase: str
) -> None:
    async def scenario() -> None:
        engine, bulk_org, other_org, generation = await _two_orgs(postgres_harness)
        try:
            sessions = async_sessionmaker(engine, expire_on_commit=False)
            bulk, _ = await _queue(
                sessions,
                kind=INFERENCE_JOB,
                generation=generation,
                bulk_tenant=bulk_org.tenant_id,
                single_tenant=other_org.tenant_id,
                bulk_count=5,
                single_count=0,
            )
            worker = _provider_worker(sessions, tmp_path, cap=4)
            claimed = [await worker.claim() for _ in range(4)]
            assert [work.job_id for work in claimed if work is not None] == bulk[:4]
            assert await worker.claim() is None
            async with sessions.begin() as database:
                stale_time = func.now() - timedelta(minutes=3)
                lease = update(Job).where(Job.id == bulk[0]).values(updated_at=stale_time)
                if phase != "before_dispatch":
                    lease = lease.values(
                        dispatch_started_at=stale_time,
                        provider_idempotency_key="synthetic-effect",
                    )
                if phase == "with_receipt":
                    lease = lease.values(
                        provider_receipt={"synthetic": True},
                        provider_receipt_digest="0" * 64,
                        receipt_recorded_at=stale_time,
                    )
                if phase == "expired":
                    lease = lease.values(leased_until=func.now() - timedelta(seconds=1))
                await database.execute(lease)

            peer = _provider_worker(sessions, tmp_path, cap=4)
            async with sessions() as dispatch:
                # The provider phase holds the job lock and a renewal can be
                # uncommitted. Roll back that phase to simulate losing the worker.
                await dispatch.execute(
                    update(Job).where(Job.id == bulk[0]).values(updated_at=func.now())
                )
                # Open until the claim returns, as above: a claim that waited for
                # the row would end in the harness's lock_timeout error.
                assert await peer.claim() is None
                await dispatch.rollback()

            if phase == "in_flight":
                assert await peer.claim() is None
                async with sessions() as database:
                    job = await database.get(Job, bulk[0])
                    first = claimed[0]
                    assert first is not None and job is not None
                    assert job.status == JobStatus.LEASED.value
                    assert job.lease_token == first.lease_token
                    assert job.leased_until is not None and job.leased_until > datetime.now(UTC)
                    assert job.delivery_ambiguous_at is None
                return

            successor = await peer.claim()
            assert successor is not None
            if phase == "expired":
                assert successor.job_id == bulk[4]
                async with sessions() as database:
                    dead = await database.get(Job, bulk[0])
                    assert dead is not None and dead.status == JobStatus.DEAD_LETTER.value
                    assert dead.delivery_ambiguous_at is not None
                    assert dead.provider_idempotency_key == "synthetic-effect"
            else:
                assert successor.job_id == bulk[0]
                first = claimed[0]
                assert first is not None and successor.lease_token != first.lease_token
                if phase == "with_receipt":
                    async with sessions() as database:
                        resumed = await database.get(Job, bulk[0])
                        assert resumed is not None
                        assert resumed.provider_receipt == {"synthetic": True}
        finally:
            await engine.dispose()

    run(scenario())


def test_each_claim_retires_at_most_eight_expired_provider_leases(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def scenario() -> None:
        engine, bulk_org, other_org, generation = await _two_orgs(postgres_harness)
        try:
            sessions = async_sessionmaker(engine, expire_on_commit=False)
            bulk, _ = await _queue(
                sessions,
                kind=INFERENCE_JOB,
                generation=generation,
                bulk_tenant=bulk_org.tenant_id,
                single_tenant=other_org.tenant_id,
                bulk_count=11,
                single_count=0,
            )
            async with sessions.begin() as database:
                await database.execute(
                    update(Job)
                    .where(Job.id.in_(bulk[:10]))
                    .values(
                        status=JobStatus.LEASED.value,
                        lease_token=uuid4(),
                        leased_until=func.now() - timedelta(seconds=1),
                        updated_at=Job.created_at,
                        attempt_count=1,
                    )
                )
            worker = _provider_worker(sessions, tmp_path, cap=4)
            first = await worker.claim()
            assert first is not None and first.job_id == bulk[0]
            async with sessions() as database:
                expired = await database.scalar(
                    select(func.count()).select_from(Job).where(Job.leased_until <= func.now())
                )
                assert expired == 2
            second = await worker.claim()
            assert second is not None and second.job_id == bulk[1]
            async with sessions() as database:
                assert not await database.scalar(
                    select(func.count()).select_from(Job).where(Job.leased_until <= func.now())
                )
        finally:
            await engine.dispose()

    run(scenario())
