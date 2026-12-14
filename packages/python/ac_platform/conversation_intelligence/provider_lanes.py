"""Schedule provider claims and project the same queue from committed state."""

from __future__ import annotations

from collections import Counter, OrderedDict, defaultdict, deque
from datetime import UTC
from heapq import heapify, heappop, heappush
from math import ceil
from typing import Literal, TypedDict
from uuid import UUID

from sqlalchemy import (
    ColumnElement,
    DateTime,
    Integer,
    and_,
    extract,
    func,
    literal_column,
    or_,
    select,
    true,
)
from sqlalchemy.dialects.postgresql import aggregate_order_by, insert
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.conversation_intelligence.inference import INFERENCE_JOB
from ac_platform.conversation_intelligence.provider_lane_models import ProviderLaneState
from ac_platform.outbox.models import Job, OperationsRecoveryState, RecoveryStatus
from ac_platform.outbox.repository import job_available_for_claim
from ac_platform.outbox.tenant_turns import MAX_TENANT_TURNS, TenantTurns

# Fixed SQL literals let PostgreSQL use the partial indexes even with generic plans.
_PROVIDER = Job.kind == literal_column(f"'{INFERENCE_JOB}'")
_LEASED = and_(_PROVIDER, Job.status == literal_column("'leased'"))
_ACTIVE = and_(
    _PROVIDER,
    Job.status.in_(
        [literal_column(f"'{status}'") for status in ("queued", "retry_wait", "leased")]
    ),
)


class QueueProgress(TypedDict):
    ahead: int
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


def provider_turns(state: ProviderLaneState) -> TenantTurns:
    turns = TenantTurns()
    for tenant in state.recent_tenants:
        turns.served(UUID(tenant))
    return turns


def provider_tenant_has_capacity(cap: int) -> ColumnElement[bool]:
    # A visible expiry can race with an uncommitted lease renewal. Keep an
    # expired row in the count if another transaction still owns its row lock.
    # Lock the other expired rows through claim commit so a renewal can't
    # revive such a row after a fresh job has taken its slot. This predicate
    # runs after the repository's expiry sweep, with SKIP LOCKED on both scans.
    expired = (
        select(Job.id)
        .where(_LEASED, Job.leased_until <= func.now())
        .with_for_update(skip_locked=True)
        .cte("uncontended_expired_provider_leases")
    )
    capped = (
        select(Job.tenant_id)
        .where(
            _LEASED,
            Job.tenant_id.is_not(None),
            or_(Job.leased_until > func.now(), Job.id.not_in(select(expired.c.id))),
        )
        .group_by(Job.tenant_id)
        .having(func.count() >= cap)
    )
    return or_(Job.tenant_id.is_(None), Job.tenant_id.not_in(capped))


def _jobs_ahead(
    pending: list[UUID | None],
    target: int,
    recent_tenants: list[str],
    active: Counter[UUID | None],
    lanes: int,
    cap: int,
) -> int:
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
    ahead = 0
    while candidates or blocked:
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
        if position == target:
            return ahead

        ahead += 1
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
    raise ValueError("Provider queue snapshot is missing its target.")


async def read_provider_queue(
    database: AsyncSession, *, job_id: UUID, tenant_id: UUID
) -> QueueProgress | None:
    """Read only scheduling metadata for an already authorised provider job."""
    as_of = func.statement_timestamp(type_=DateTime(timezone=True))
    generation = (
        select(OperationsRecoveryState.generation)
        .where(
            OperationsRecoveryState.id == 1,
            OperationsRecoveryState.status == RecoveryStatus.READY.value,
        )
        .scalar_subquery()
    )
    claimable = and_(_ACTIVE, job_available_for_claim(as_of=as_of, recovery_generation=generation))
    target = (
        select(Job.id)
        .where(Job.id == job_id, Job.tenant_id == tenant_id, claimable, generation.is_not(None))
        .cte("target_provider_job")
    )
    order = (Job.available_at, Job.created_at, Job.id)
    waiting = (
        select(
            func.array_agg(aggregate_order_by(Job.tenant_id, *order)).label("tenants"),
            func.array_position(
                func.array_agg(aggregate_order_by(Job.id == target.c.id, *order)),
                true(),
                type_=Integer(),
            ).label("target_position"),
        )
        .select_from(Job)
        .join(target, true())
        .where(claimable)
        .subquery()
    )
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
                waiting.c.tenants,
                waiting.c.target_position,
                counts.c.tenants,
                counts.c.lanes,
                timing.c.samples,
                timing.c.median,
                as_of,
            )
            .select_from(target)
            .outerjoin(ProviderLaneState, ProviderLaneState.id == 1)
            .join(waiting, true())
            .join(counts, true())
            .join(timing, true())
        )
    ).one_or_none()
    if row is None:
        return None

    lanes, cap, recent, pending, position, tenants, leases, samples, median, timestamp = row
    lanes, cap = lanes or 1, cap or 1
    active = Counter(dict(zip(tenants or (), leases or (), strict=True)))
    ahead = _jobs_ahead(pending, position - 1, recent or [], active, lanes, cap)
    free = max(0, lanes - active.total())
    reason: Literal["lanes_busy", "org_cap"] | None = None
    if active[tenant_id] >= cap:
        reason = "org_cap"
    elif free == 0:
        reason = "lanes_busy"
    eta = None if samples < 5 else min(1800, ceil(ceil(ahead / (free or lanes)) * median))
    timestamp = timestamp.astimezone(UTC)
    return {"ahead": ahead, "eta_seconds": eta, "reason": reason, "as_of": timestamp.isoformat()}
