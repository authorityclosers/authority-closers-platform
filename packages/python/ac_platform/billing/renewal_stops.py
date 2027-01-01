"""Renewal stops still owed to a customer, retried until the payment provider confirms.

When a plan ends here (its payment was refunded, or the account closed), its renewals must
end at the provider too. If the provider doesn't confirm that at once, the stop is written
down as owed on the subscription's append-only events: status ``cancelled``, cancel state
``requested`` and ``OWED`` as the detail. A pass every ten minutes inside the API asks the
provider again and closes it with cancel state ``confirmed`` once the provider itself says
the subscription is over. One owed for more than a day is told to staff once a day
(``renewal_stop_email``).

Nothing here grants, takes or refunds minutes: access follows the ledger alone.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5
from zoneinfo import ZoneInfo

import structlog
from fastapi import FastAPI
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import aliased
from sqlalchemy.sql.selectable import Subquery

from ac_platform.billing import renewal_stop_email
from ac_platform.billing.checkout import CheckoutService, one, recurring_provider
from ac_platform.billing.order_models import BillingSubscription, BillingSubscriptionEvent
from ac_platform.kernel.events import EventCategory, EventEnvelope
from ac_platform.outbox.repository import DuplicateIntentError, OutboxRepository
from ac_platform.payments.recurring import RecurringPaymentProvider, SubscriptionState
from ac_platform.payments.registry import UnknownPaymentProviderError
from ac_platform.providers.ports import ProviderError

events = structlog.get_logger(__name__)

OWED = "renewal stop owed"
CONFIRMED = "renewal stop confirmed by the provider"
TELL_STAFF_AFTER = timedelta(days=1)
_OVER = (SubscriptionState.CANCELLED, SubscriptionState.ENDED)
_FIRST_DELAY, _TICK = 60, 600
_LOCK = (1802, 1303)  # one pass across API processes and slots
_INDIA = ZoneInfo("Asia/Kolkata")


@dataclass(frozen=True, slots=True)
class OwedStop:
    subscription_id: UUID
    since: datetime


def pending_stops() -> Subquery:
    """One row per unresolved stop, shared by the retry loop and the staff page."""

    closed = aliased(BillingSubscriptionEvent)
    return (
        select(
            BillingSubscriptionEvent.subscription_id,
            func.min(BillingSubscriptionEvent.created_at).label("since"),
        )
        .where(
            BillingSubscriptionEvent.detail == OWED,
            ~select(closed.id)
            .where(
                closed.subscription_id == BillingSubscriptionEvent.subscription_id,
                closed.cancel_state == "confirmed",
                closed.created_at > BillingSubscriptionEvent.created_at,
            )
            .exists(),
        )
        .group_by(BillingSubscriptionEvent.subscription_id)
        .subquery()
    )


async def owed_stops(database: AsyncSession) -> list[OwedStop]:
    """Every stop owed and not confirmed since, the longest owed first."""

    pending = pending_stops()
    rows = await database.execute(
        select(pending.c.subscription_id, pending.c.since).order_by(
            pending.c.since, pending.c.subscription_id
        )
    )
    return [OwedStop(subscription_id, moment) for subscription_id, moment in rows]


async def latest_event(
    database: AsyncSession, subscription_id: UUID
) -> BillingSubscriptionEvent | None:
    """The subscription's current state: its newest event."""

    return await one(
        database,
        select(BillingSubscriptionEvent)
        .where(BillingSubscriptionEvent.subscription_id == subscription_id)
        .order_by(BillingSubscriptionEvent.created_at.desc(), BillingSubscriptionEvent.id.desc())
        .limit(1),
    )


async def _write(
    database: AsyncSession,
    subscription_id: UUID,
    cancel_state: str,
    detail: str,
    now: datetime,
) -> None:
    latest = await latest_event(database, subscription_id)
    if latest is not None:
        now = max(now, latest.created_at + timedelta(microseconds=1))
    database.add(
        BillingSubscriptionEvent(
            id=uuid4(),
            subscription_id=subscription_id,
            status="cancelled",
            cancel_state=cancel_state,
            cancel_reason=None,
            payment_event_id=None,
            detail=detail,
            actor_type="system",
            actor_person_id=None,
            created_at=now,
        )
    )
    await database.flush()


async def owe_stop(database: AsyncSession, subscription_id: UUID, now: datetime) -> None:
    """The plan has ended here and the provider hasn't confirmed it: keep that on record."""

    await _write(database, subscription_id, "requested", OWED, now)


async def _over_at_provider(provider: RecurringPaymentProvider, reference: str) -> bool:
    """End the subscription now, and say yes only when the provider says it is over.

    A provider refuses to end one that is over already, so a refusal is checked by reading.
    """

    try:
        snapshot = await provider.cancel_subscription(reference, at_period_end=False)
    except ProviderError:
        snapshot = await provider.fetch_subscription(reference)
    return (
        snapshot.provider == provider.name
        and snapshot.provider_subscription_ref == reference
        and snapshot.state in _OVER
    )


async def _settle(
    database: AsyncSession, service: CheckoutService, stop: OwedStop, now: datetime
) -> bool:
    subscription = await database.get(BillingSubscription, stop.subscription_id)
    if subscription is None or subscription.provider_subscription_ref is None:
        return False
    provider = recurring_provider(service.providers.get(subscription.provider))
    if provider is None or provider.mode.value != subscription.mode:
        return False
    if not await _over_at_provider(provider, subscription.provider_subscription_ref):
        return False
    await _write(database, subscription.id, "confirmed", CONFIRMED, now)
    return True


async def _locked(database: AsyncSession) -> bool:
    return bool(
        await database.scalar(
            text("SELECT pg_try_advisory_xact_lock(:a, :b)"), {"a": _LOCK[0], "b": _LOCK[1]}
        )
    )


async def _tell_staff(database: AsyncSession, late: list[OwedStop], now: datetime) -> None:
    day = now.astimezone(_INDIA).date()
    key = f"billing-renewal-stops:{day.isoformat()}"
    with suppress(DuplicateIntentError):
        await OutboxRepository(database).enqueue(
            EventEnvelope(
                name=renewal_stop_email.EVENT,
                category=EventCategory.OPERATIONAL,
                aggregate_type="billing_renewal_stops",
                aggregate_id=uuid5(NAMESPACE_URL, key),
                tenant_id=None,
                payload={
                    "day": day.isoformat(),
                    "waiting": len(late),
                    "since": late[0].since.astimezone(_INDIA).date().isoformat(),
                },
                occurred_at=now,
            ),
            dedupe_key=key,
        )


async def stops_pass(
    sessions: async_sessionmaker[AsyncSession],
    service: CheckoutService,
    *,
    now: datetime,
    tell_staff: bool = True,
) -> dict[str, int]:
    """Ask again for each stop owed; each is saved on its own, so one can't undo another."""

    out = {"owed": 0, "confirmed": 0, "late": 0}
    async with sessions() as lock, lock.begin():
        if not await _locked(lock):
            return out
        async with sessions() as database, database.begin():
            owed = await owed_stops(database)
        out["owed"] = len(owed)
        late: list[OwedStop] = []
        for stop in owed:
            confirmed = False
            try:
                async with sessions() as database, database.begin():
                    confirmed = await _settle(database, service, stop, now)
            except (ProviderError, UnknownPaymentProviderError) as error:
                events.warning(
                    "billing_renewal_stop_not_confirmed",
                    subscription_id=str(stop.subscription_id),
                    reason=type(error).__name__,
                )
            except Exception:  # noqa: BLE001 - one that fails must not hold up the others
                events.warning(
                    "billing_renewal_stop_failed",
                    subscription_id=str(stop.subscription_id),
                    exc_info=True,
                )
            if confirmed:
                out["confirmed"] += 1
            elif now - stop.since >= TELL_STAFF_AFTER:
                late.append(stop)
        out["late"] = len(late)
        if late:
            events.error("billing_renewal_stops_late", waiting=len(late))
            if tell_staff:
                async with sessions() as database, database.begin():
                    await _tell_staff(database, late, now)
    return out


async def run(
    sessions: async_sessionmaker[AsyncSession],
    service: CheckoutService,
    stop: asyncio.Event,
    *,
    tell_staff: bool,
) -> None:
    with suppress(TimeoutError):
        await asyncio.wait_for(stop.wait(), timeout=_FIRST_DELAY)
    while not stop.is_set():
        try:
            await stops_pass(sessions, service, now=datetime.now(UTC), tell_staff=tell_staff)
        except Exception:  # noqa: BLE001 - the loop must survive a bad tick
            events.warning("billing_renewal_stops_tick_failed", exc_info=True)
        with suppress(TimeoutError):
            await asyncio.wait_for(stop.wait(), timeout=_TICK)


def attach(
    application: FastAPI,
    sessions: async_sessionmaker[AsyncSession],
    environment: str,
    service: CheckoutService,
) -> None:
    """Run the pass for the API's lifetime. Only production mails staff."""

    if environment in {"local", "test"}:
        return
    inner = application.router.lifespan_context

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[Any]:
        async with inner(app) as state:
            stop = asyncio.Event()
            task = asyncio.create_task(
                run(sessions, service, stop, tell_staff=environment == "production"),
                name="billing-renewal-stops",
            )
            try:
                yield state
            finally:
                stop.set()
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task

    application.router.lifespan_context = lifespan


__all__ = [
    "CONFIRMED",
    "OWED",
    "OwedStop",
    "attach",
    "latest_event",
    "owe_stop",
    "owed_stops",
    "pending_stops",
    "stops_pass",
]
