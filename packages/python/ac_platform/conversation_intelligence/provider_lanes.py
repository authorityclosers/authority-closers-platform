"""Schedule provider claims and project the same queue from committed state."""

from __future__ import annotations

from asyncio import Lock
from collections import Counter, OrderedDict, defaultdict, deque
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from heapq import heapify, heappop, heappush
from math import ceil
from time import monotonic
from typing import Literal
from uuid import UUID
from weakref import WeakKeyDictionary

from sqlalchemy import (
    ColumnElement,
    DateTime,
    and_,
    case,
    extract,
    func,
    literal_column,
    or_,
    select,
    true,
    update,
)
from sqlalchemy.dialects.postgresql import aggregate_order_by, insert
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession
from typing_extensions import TypedDict

from ac_platform.conversation_intelligence.inference import INFERENCE_JOB
from ac_platform.conversation_intelligence.provider_lane_models import ProviderLaneState
from ac_platform.outbox.models import Job, JobStatus, OperationsRecoveryState, RecoveryStatus
from ac_platform.outbox.repository import RecoveryStateRepository, job_available_for_claim
from ac_platform.outbox.tenant_turns import MAX_TENANT_TURNS, TenantTurns

# Fixed SQL literals let PostgreSQL use the partial indexes even with generic plans.
_PROVIDER = Job.kind == literal_column(f"'{INFERENCE_JOB}'")
_LEASED = and_(_PROVIDER, Job.status == literal_column("'leased'"))
_QUEUE_STATUSES = ("queued", "retry_wait", "leased")
_ACTIVE = and_(
    _PROVIDER, Job.status.in_([literal_column(f"'{status}'") for status in _QUEUE_STATUSES])
)

_IDLE_LEASE_WINDOW = timedelta(minutes=2)
_IDLE_LEASE_LIMIT = 8
_SNAPSHOT_TTL = 5
_MAX_ETA_SECONDS = 1800
_QUEUE_HORIZON = 2000


class QueueProgress(TypedDict):
    ahead: int
    ahead_exact: bool
    eta_seconds: int | None
    reason: Literal["lanes_busy", "org_cap"] | None
    as_of: str


async def lock_provider_lanes(database: AsyncSession) -> ProviderLaneState:
    """Take the queue singleton first, in a short claim or configuration transaction.

    Its lock orders claims across processes. Lease transitions and poll reads
    never need this lock. No provider execution crosses this transaction.
    """
    statement = select(ProviderLaneState).where(ProviderLaneState.id == 1).with_for_update()
    state = await database.scalar(statement)
    if state is not None:
        return state
    # The first worker initialises the new queue, including after a rollback.
    # A competing initializer either inserts first or reads that committed row.
    await database.execute(insert(ProviderLaneState).values(id=1).on_conflict_do_nothing())
    return (await database.scalars(statement)).one()


async def configure_provider_lanes(
    database: AsyncSession, *, provider_consumers: int, max_lanes_per_org: int
) -> None:
    state = await lock_provider_lanes(database)
    state.provider_consumers = provider_consumers
    state.max_lanes_per_org = max_lanes_per_org
    if max_lanes_per_org >= provider_consumers:
        state.recent_tenants = []


def provider_turns(state: ProviderLaneState) -> TenantTurns:
    turns = TenantTurns()
    for tenant in state.recent_tenants:
        turns.served(UUID(tenant))
    return turns


def _org_leases(generation: int) -> ColumnElement[bool]:
    return and_(
        _LEASED,
        Job.tenant_id.is_not(None),
        or_(Job.external_side_effect.is_(False), Job.recovery_generation == generation),
    )


async def retire_idle_provider_leases(
    database: AsyncSession, *, generation: int
) -> ColumnElement[bool]:
    """Free a bounded set of slots under the claim lock.

    An idle lease still has its durable token. Take the job lock before
    retiring it so a live dispatch or renewal always keeps its slot. A dispatch
    without a receipt keeps its lease until expiry, even after a rollback. Clear
    safe leases so skipped rows can be picked up on later claims. Return the
    scope for the ordinary expiry sweep so it only touches these provider
    leases and cannot wait on a provider lease we skipped.
    """
    dispatch_is_recoverable = or_(
        Job.dispatch_started_at.is_(None), Job.provider_receipt.is_not(None)
    )
    stale = (
        select(Job.id)
        .where(
            _org_leases(generation),
            or_(
                Job.leased_until <= func.now(),
                and_(
                    dispatch_is_recoverable,
                    Job.updated_at <= func.now() - _IDLE_LEASE_WINDOW,
                ),
            ),
        )
        .order_by(Job.updated_at, Job.id)
        .limit(_IDLE_LEASE_LIMIT)
        .with_for_update(skip_locked=True)
        .cte("idle_provider_leases")
    )
    safe_to_requeue = or_(Job.external_side_effect.is_(False), dispatch_is_recoverable)
    retired = (
        await database.scalars(
            update(Job)
            .where(Job.id.in_(select(stale.c.id)))
            .values(
                status=case((safe_to_requeue, JobStatus.QUEUED.value), else_=Job.status),
                lease_token=case((safe_to_requeue, None), else_=Job.lease_token),
                leased_until=case((safe_to_requeue, None), else_=func.now()),
                updated_at=func.now(),
            )
            .returning(Job.id)
        )
    ).all()
    return or_(~_org_leases(generation), Job.id.in_(retired))


def provider_tenant_has_capacity(cap: int, *, generation: int) -> ColumnElement[bool]:
    # Any leased row left by the bounded sweep still owns its slot. In
    # particular, a visible expiry under an uncommitted renewal can be stale.
    capped = (
        select(Job.tenant_id)
        .where(_org_leases(generation))
        .group_by(Job.tenant_id)
        .having(func.count() >= cap)
    )
    return or_(Job.tenant_id.is_(None), Job.tenant_id.not_in(capped))


async def release_paused_provider_lease(
    database: AsyncSession, *, job_id: UUID, lease_token: UUID, generation: int
) -> None:
    recovery = await RecoveryStateRepository(database).get(lock=True, shared_lock=True)
    if (
        recovery is None
        or recovery.status != RecoveryStatus.READY.value
        or recovery.generation != generation
    ):
        return
    await database.execute(
        update(Job)
        .where(
            _LEASED,
            Job.id == job_id,
            Job.lease_token == lease_token,
            Job.recovery_generation == generation,
            Job.leased_until > func.clock_timestamp(),
            Job.dispatch_started_at.is_(None),
            Job.attempt_count > 0,
        )
        .values(
            status=JobStatus.QUEUED.value,
            lease_token=None,
            leased_until=None,
            attempt_count=Job.attempt_count - 1,
            updated_at=func.now(),
        )
    )


def _claim_order(
    pending: list[UUID | None],
    recent_tenants: list[str],
    active: Counter[UUID | None],
    lanes: int,
    cap: int,
) -> Iterator[int]:
    """Replay claims in fair order, releasing occupied slots between batches.

    Future completion order is unknown. A batch starts in the currently free
    slots and the next batch starts when its predecessors have finished.
    """
    queued: dict[UUID | None, deque[int]] = defaultdict(deque)
    for position, tenant in enumerate(pending):
        queued[tenant].append(position)
    turns: OrderedDict[UUID | None, int] = OrderedDict(
        (UUID(tenant), turn) for turn, tenant in enumerate(recent_tenants, start=1)
    )
    turn = len(turns)
    candidates = [(turns.get(tenant, 0), jobs[0]) for tenant, jobs in queued.items()]
    heapify(candidates)
    blocked: set[UUID] = set()
    free = max(0, lanes - active.total())
    occupancy = active.copy()
    while queued:
        if len(queued) == 1:
            # Capacity can delay the final organisation but its FIFO order is fixed.
            yield from next(iter(queued.values()))
            return
        if free == 0 or not candidates:
            free = lanes
            occupancy.clear()
            for tenant in blocked:
                heappush(candidates, (turns.get(tenant, 0), queued[tenant][0]))
            blocked.clear()
        rank, position = heappop(candidates)
        tenant = pending[position]
        if rank != turns.get(tenant, 0):
            continue  # The tenant was evicted and reinserted at rank zero.
        if tenant is not None and occupancy[tenant] >= cap:
            blocked.add(tenant)
            continue
        yield position

        free -= 1
        occupancy[tenant] += 1
        queued[tenant].popleft()
        if tenant is not None:
            turn += 1
            turns[tenant] = turn
            turns.move_to_end(tenant)
            if len(turns) > MAX_TENANT_TURNS:
                evicted, _ = turns.popitem(last=False)
                if queued.get(evicted) and evicted not in blocked:
                    heappush(candidates, (0, queued[evicted][0]))
        if queued[tenant]:
            heappush(candidates, (turns.get(tenant, 0), queued[tenant][0]))
        else:
            del queued[tenant]


_QueueKey = tuple[datetime, datetime, UUID]


@dataclass
class _QueueSnapshot:
    ranks: dict[UUID, tuple[UUID | None, int]]
    org_boundaries: dict[UUID | None, tuple[_QueueKey, int | None]]
    org_head_limit: _QueueKey | None
    active: Counter[UUID | None]
    lanes: int
    cap: int
    median: float | None
    as_of: str

    def for_job(self, tenant_id: UUID, key: _QueueKey) -> QueueProgress | None:
        entry = self.ranks.get(key[2])
        ahead_exact = entry is not None
        if entry is not None:
            tenant, ahead = entry
            if tenant != tenant_id:
                return None
        elif (boundary := self.org_boundaries.get(tenant_id)) is not None:
            last_key, horizon = boundary
            if horizon is None or key <= last_key:
                return None
            ahead = horizon
        elif self.org_head_limit is not None and key > self.org_head_limit:
            # All slots went to first jobs. This organisation has no rows in the snapshot.
            ahead = 0
        else:
            return None
        eta = None
        if self.median is not None:
            eta = (
                min(_MAX_ETA_SECONDS, ceil((ahead // self.lanes + 1) * self.median))
                if ahead_exact
                else _MAX_ETA_SECONDS
            )
        reason: Literal["lanes_busy", "org_cap"] | None = None
        if self.cap < self.lanes and self.active[tenant_id] >= self.cap:
            reason = "org_cap"
        elif self.active.total() >= self.lanes:
            reason = "lanes_busy"
        return {
            "ahead": ahead,
            "ahead_exact": ahead_exact,
            "eta_seconds": eta,
            "reason": reason,
            "as_of": self.as_of,
        }


@dataclass
class _SnapshotCache:
    lock: Lock = field(default_factory=Lock)
    expires: float = 0
    snapshot: _QueueSnapshot | None = None


_queue_cache: WeakKeyDictionary[AsyncEngine, _SnapshotCache] = WeakKeyDictionary()


def _recovery_generation() -> ColumnElement[int]:
    return (
        select(OperationsRecoveryState.generation)
        .where(
            OperationsRecoveryState.id == 1,
            OperationsRecoveryState.status == RecoveryStatus.READY.value,
        )
        .scalar_subquery()
    )


async def _read_queue_snapshot(database: AsyncSession) -> _QueueSnapshot:
    as_of = func.statement_timestamp(type_=DateTime(timezone=True))
    generation = _recovery_generation()
    order = (Job.available_at, Job.created_at, Job.id)
    ranked = (
        select(
            Job.id,
            Job.tenant_id,
            Job.available_at,
            Job.created_at,
            func.row_number()
            .over(partition_by=Job.tenant_id, order_by=order)
            .label("org_position"),
            func.lead(Job.id).over(partition_by=Job.tenant_id, order_by=order).label("next_job"),
        )
        .where(
            _ACTIVE,
            generation.is_not(None),
            job_available_for_claim(as_of=as_of, recovery_generation=generation),
        )
        .subquery()
    )
    # Give each organisation its head before spending slots on deeper positions.
    # Replay the selected FIFO prefixes in actual turn and capacity order below.
    prefix = (
        select(ranked)
        .where(ranked.c.org_position <= _QUEUE_HORIZON)
        .order_by(ranked.c.org_position, ranked.c.available_at, ranked.c.created_at, ranked.c.id)
        .limit(_QUEUE_HORIZON)
        .subquery()
    )
    prefix_order = (prefix.c.available_at, prefix.c.created_at, prefix.c.id)
    waiting = select(
        func.array_agg(aggregate_order_by(prefix.c.id, *prefix_order)).label("jobs"),
        func.array_agg(aggregate_order_by(prefix.c.tenant_id, *prefix_order)).label("tenants"),
        func.array_agg(aggregate_order_by(prefix.c.available_at, *prefix_order)).label("available"),
        func.array_agg(aggregate_order_by(prefix.c.created_at, *prefix_order)).label("created"),
        func.array_agg(aggregate_order_by(prefix.c.org_position, *prefix_order)).label("positions"),
        func.array_agg(aggregate_order_by(prefix.c.next_job.is_not(None), *prefix_order)).label(
            "has_more"
        ),
    ).subquery("provider_queue_waiting")
    occupied = (
        select(Job.tenant_id, func.count().label("lanes"))
        .where(_LEASED, Job.leased_until > as_of)
        .group_by(Job.tenant_id)
        .subquery()
    )
    counts = select(
        func.array_agg(occupied.c.tenant_id).label("tenants"),
        func.array_agg(occupied.c.lanes).label("lanes"),
    ).subquery()
    durations = (
        select(extract("epoch", Job.receipt_recorded_at - Job.dispatch_started_at).label("seconds"))
        .where(
            _PROVIDER,
            Job.status == literal_column("'succeeded'"),
            Job.dispatch_started_at.is_not(None),
            Job.receipt_recorded_at >= Job.dispatch_started_at,
        )
        .order_by(Job.receipt_recorded_at.desc(), Job.id.desc())
        .limit(20)
        .subquery()
    )
    timing = select(
        func.count().label("samples"),
        func.percentile_cont(0.5).within_group(durations.c.seconds).label("median"),
    ).subquery()
    row = (
        await database.execute(
            select(
                ProviderLaneState.provider_consumers,
                ProviderLaneState.max_lanes_per_org,
                ProviderLaneState.recent_tenants,
                waiting.c.jobs,
                waiting.c.tenants,
                waiting.c.available,
                waiting.c.created,
                waiting.c.positions,
                waiting.c.has_more,
                counts.c.tenants,
                counts.c.lanes,
                timing.c.samples,
                timing.c.median,
                as_of,
            )
            .select_from(waiting)
            .outerjoin(ProviderLaneState, ProviderLaneState.id == 1)
            .join(counts, true())
            .join(timing, true())
        )
    ).one()
    (
        lanes,
        cap,
        recent,
        jobs,
        pending,
        available,
        created,
        positions,
        has_more,
        tenants,
        leases,
        samples,
        median,
        timestamp,
    ) = row
    lanes, cap = lanes or 1, cap or 1
    active = Counter(dict(zip(tenants or (), leases or (), strict=True)))
    cap_active = cap < lanes
    jobs, pending = jobs or [], pending or []
    schedule = _claim_order(
        pending,
        (recent or []) if cap_active else [],
        active,
        lanes,
        cap if cap_active else lanes,
    )
    # Finish replay before publishing the snapshot. A failed replay never
    # leaves a partially consumed iterator in the cache.
    ranks = {jobs[index]: (pending[index], ahead) for ahead, index in enumerate(schedule)}
    if len(ranks) != len(jobs):
        raise ValueError("Provider queue replay did not rank the entire snapshot")
    org_boundaries: dict[UUID | None, tuple[_QueueKey, int | None]] = {
        tenant: (
            (available[index], created[index], jobs[index]),
            positions[index] if has_more[index] else None,
        )
        for index, tenant in enumerate(pending)
    }
    org_head_limit = None
    if len(jobs) == _QUEUE_HORIZON and max(positions) == 1:
        org_head_limit = (available[-1], created[-1], jobs[-1])
    return _QueueSnapshot(
        ranks=ranks,
        org_boundaries=org_boundaries,
        org_head_limit=org_head_limit,
        active=active,
        lanes=lanes,
        cap=cap,
        median=median if samples >= 5 else None,
        as_of=timestamp.astimezone(UTC).isoformat(),
    )


async def read_provider_queue(
    database: AsyncSession, *, job_id: UUID, tenant_id: UUID
) -> QueueProgress | None:
    """Validate the target live, then project it from the shared polling snapshot."""
    as_of = func.statement_timestamp(type_=DateTime(timezone=True))
    generation = _recovery_generation()
    target = (
        await database.execute(
            select(Job.available_at, Job.created_at, Job.id).where(
                Job.id == job_id,
                Job.tenant_id == tenant_id,
                _ACTIVE,
                generation.is_not(None),
                job_available_for_claim(as_of=as_of, recovery_generation=generation),
            )
        )
    ).one_or_none()
    if target is None:
        return None
    key = (target.available_at, target.created_at, target.id)

    engine = database.bind
    if not isinstance(engine, AsyncEngine):
        return (await _read_queue_snapshot(database)).for_job(tenant_id, key)
    cache = _queue_cache.get(engine)
    if cache is None:
        cache = _queue_cache[engine] = _SnapshotCache()
    if cache.snapshot is not None and monotonic() < cache.expires:
        return cache.snapshot.for_job(tenant_id, key)
    async with cache.lock:
        now = monotonic()
        if cache.snapshot is None or now >= cache.expires:
            cache.snapshot = await _read_queue_snapshot(database)
            cache.expires = now + _SNAPSHOT_TTL
        snapshot = cache.snapshot
    return snapshot.for_job(tenant_id, key)
