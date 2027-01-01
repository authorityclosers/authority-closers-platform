"""A renewal stop the provider didn't confirm stays on record and is retried until it is.

Fictional accounts only, disposable PostgreSQL and the in-process fake provider.
"""

from __future__ import annotations

from dataclasses import replace
from datetime import timedelta
from uuid import UUID

from sqlalchemy import select

from ac_platform.billing import renewal_stop_email
from ac_platform.billing.renewal_stops import OWED, owed_stops, stops_pass
from ac_platform.outbox.models import OutboxEvent
from ac_platform.payments.fake import FakePaymentProvider
from ac_platform.payments.ports import PaymentEventKind, PaymentMode
from ac_platform.payments.recurring import SubscriptionState
from ac_platform.providers.ports import PermanentProviderError, TransientProviderError
from tests.database.test_billing_settlement_postgresql import Lab, PaidSubscription, scenario
from tests.database.test_billing_settlement_postgresql import _clock_at_t0 as _clock_at_t0
from tests.database.test_billing_settlement_postgresql import postgres_harness as postgres_harness
from tests.database.test_billing_settlement_postgresql import world as world


def fail_cancel(monkeypatch, error: Exception) -> list[bool]:
    """Every cancel fails with ``error``; returns the ``at_period_end`` of each one asked."""
    asked: list[bool] = []

    async def cancel(self, reference: str, *, at_period_end: bool):
        asked.append(at_period_end)
        raise error

    monkeypatch.setattr(FakePaymentProvider, "cancel_subscription", cancel)
    return asked


async def refunded_without_a_confirmed_stop(lab: Lab, monkeypatch) -> PaidSubscription:
    learner = await lab.learner()
    paid = await lab.subscribe_and_pay(learner)
    with monkeypatch.context() as patched:
        fail_cancel(patched, TransientProviderError("no answer in time"))
        await lab.refund(learner, paid.payment_ref, key="refund")
        assert (await lab.read_order(learner, paid.order_id)).refund.state == "refunded"
        view = await lab.read_subscription(learner, paid.subscription_id)
        assert (view.status, view.cancel_state, view.renews_at) == ("cancelled", "requested", None)
    return paid


async def owed(lab: Lab) -> list[UUID]:
    async with lab.sessions() as database:
        return [stop.subscription_id for stop in await owed_stops(database)]


async def ask_again(lab: Lab, **options) -> dict[str, int]:
    lab.tick()
    return await stops_pass(lab.sessions, lab.app.service, now=lab.now, **options)


def test_a_stop_is_owed_until_the_provider_confirms_it(postgres_harness, world, monkeypatch):
    async def exercise(lab: Lab) -> None:
        paid = await refunded_without_a_confirmed_stop(lab, monkeypatch)
        assert await owed(lab) == [paid.subscription_id]
        with monkeypatch.context() as patched:
            asked = fail_cancel(patched, TransientProviderError("no answer in time"))
            assert await ask_again(lab) == {"owed": 1, "confirmed": 0, "late": 0}
            assert asked == [False]
        assert await owed(lab) == [paid.subscription_id]

        assert await ask_again(lab) == {"owed": 1, "confirmed": 1, "late": 0}
        at_provider = await lab.fake.fetch_subscription(paid.provider_subscription_ref)
        assert at_provider.state is SubscriptionState.CANCELLED
        latest = (await lab.subscription_events(paid.subscription_id))[-1]
        assert (latest.status, latest.cancel_state, latest.actor_type) == (
            "cancelled",
            "confirmed",
            "system",
        )
        assert await ask_again(lab) == {"owed": 0, "confirmed": 0, "late": 0}

    scenario(postgres_harness, world, exercise)


def test_a_refused_stop_is_checked_by_reading(postgres_harness, world, monkeypatch):
    async def exercise(lab: Lab) -> None:
        paid = await refunded_without_a_confirmed_stop(lab, monkeypatch)
        # Refused while it still runs: owed. Refused because it is over: confirmed.
        with monkeypatch.context() as patched:
            fail_cancel(patched, PermanentProviderError("refused"))
            assert (await ask_again(lab))["confirmed"] == 0
        await lab.fake.cancel_subscription(paid.provider_subscription_ref, at_period_end=False)
        with monkeypatch.context() as patched:
            fail_cancel(patched, PermanentProviderError("refused"))
            assert (await ask_again(lab))["confirmed"] == 1
        assert await owed(lab) == []

    scenario(postgres_harness, world, exercise)


def test_an_answer_that_it_still_runs_does_not_confirm(postgres_harness, world, monkeypatch):
    async def exercise(lab: Lab) -> None:
        paid = await refunded_without_a_confirmed_stop(lab, monkeypatch)
        running = lab.fake.subscriptions[paid.provider_subscription_ref]

        async def still_active(self, reference: str, *, at_period_end: bool):
            return running

        with monkeypatch.context() as patched:
            patched.setattr(FakePaymentProvider, "cancel_subscription", still_active)
            assert (await ask_again(lab))["confirmed"] == 0
        assert (await ask_again(lab))["confirmed"] == 1

    scenario(postgres_harness, world, exercise)


def test_a_later_status_change_does_not_lose_it(postgres_harness, world, monkeypatch):
    """A provider callback on its way moves the status; the stop stays owed."""

    async def exercise(lab: Lab) -> None:
        paid = await refunded_without_a_confirmed_stop(lab, monkeypatch)
        await lab.webhook(
            *lab.state_event(PaymentEventKind.SUBSCRIPTION_PAST_DUE, paid, "late-callback")
        )
        assert await owed(lab) == [paid.subscription_id]
        latest = (await lab.subscription_events(paid.subscription_id))[-1]
        assert (latest.status, latest.cancel_state) == ("cancelled", "requested")
        # The provider's own word that it is over closes it.
        await lab.webhook(
            *lab.state_event(PaymentEventKind.SUBSCRIPTION_CANCELLED, paid, "over-callback")
        )
        assert await owed(lab) == []

    scenario(postgres_harness, world, exercise)


def test_staff_hear_once_a_day_after_a_day(postgres_harness, world, monkeypatch):
    async def exercise(lab: Lab) -> None:
        paid = await refunded_without_a_confirmed_stop(lab, monkeypatch)

        async def told() -> list[dict[str, object]]:
            async with lab.sessions() as database:
                rows = await database.scalars(
                    select(OutboxEvent)
                    .where(OutboxEvent.event_type == renewal_stop_email.EVENT)
                    .order_by(OutboxEvent.created_at)
                )
                return [dict(row.payload) for row in rows]

        with monkeypatch.context() as patched:
            fail_cancel(patched, TransientProviderError("no answer in time"))
            world.clock.now += timedelta(hours=23)
            assert (await ask_again(lab))["late"] == 0
            assert await told() == []
            world.clock.now += timedelta(hours=1)
            assert (await ask_again(lab, tell_staff=False))["late"] == 1
            assert await told() == []
            assert (await ask_again(lab))["late"] == 1
            assert (await ask_again(lab))["late"] == 1
            (first,) = await told()
            assert first == {"day": "2026-10-02", "waiting": 1, "since": "2026-10-01"}
            assert renewal_stop_email.ROUTE.normalize_payload(first) == first
            world.clock.now += timedelta(days=1)
            await ask_again(lab)
            assert [item["day"] for item in await told()] == ["2026-10-02", "2026-10-03"]
        assert (await ask_again(lab))["confirmed"] == 1
        events = await lab.subscription_events(paid.subscription_id)
        assert [event.detail for event in events].count(OWED) == 1

    scenario(postgres_harness, world, exercise)


def test_a_confirmed_stop_owes_nothing(postgres_harness, world):
    async def exercise(lab: Lab) -> None:
        learner = await lab.learner()
        paid = await lab.subscribe_and_pay(learner)
        await lab.refund(learner, paid.payment_ref, key="refund")
        view = await lab.read_subscription(learner, paid.subscription_id)
        assert (view.status, view.cancel_state) == ("cancelled", "none")
        assert await owed(lab) == []

    scenario(postgres_harness, world, exercise)


def test_a_different_subscription_cannot_confirm_a_stop(postgres_harness, world, monkeypatch):
    async def exercise(lab: Lab) -> None:
        learner = await lab.learner()
        paid = await lab.subscribe_and_pay(learner)
        running = lab.fake.subscriptions[paid.provider_subscription_ref]

        async def wrong_plan(self, reference: str, *, at_period_end: bool):
            return replace(
                running, provider_subscription_ref="other", state=SubscriptionState.CANCELLED
            )

        with monkeypatch.context() as patched:
            patched.setattr(FakePaymentProvider, "cancel_subscription", wrong_plan)
            await lab.refund(learner, paid.payment_ref, key="refund")
            assert await owed(lab) == [paid.subscription_id]
            assert (await ask_again(lab))["confirmed"] == 0
        assert (await ask_again(lab))["confirmed"] == 1

    scenario(postgres_harness, world, exercise)


def test_a_stop_never_crosses_payment_modes(postgres_harness, world, monkeypatch):
    async def exercise(lab: Lab) -> None:
        paid = await refunded_without_a_confirmed_stop(lab, monkeypatch)
        with monkeypatch.context() as patched:
            patched.setattr(FakePaymentProvider, "mode", property(lambda self: PaymentMode.LIVE))
            asked = fail_cancel(patched, PermanentProviderError("wrong mode"))
            assert (await ask_again(lab))["confirmed"] == 0
            assert asked == []
        assert await owed(lab) == [paid.subscription_id]
        assert (await ask_again(lab))["confirmed"] == 1

    scenario(postgres_harness, world, exercise)


def test_admin_can_find_an_older_stop_beyond_the_newest_page(postgres_harness, world, monkeypatch):
    from ac_platform.staff_billing import read

    async def exercise(lab: Lab) -> None:
        older = await refunded_without_a_confirmed_stop(lab, monkeypatch)
        newer = await lab.subscribe_and_pay(await lab.learner())
        monkeypatch.setattr(read, "PAGE_LIMIT", 1)

        async def first_id() -> UUID:
            async with lab.sessions() as database:
                overview = await read.billing_overview(database, now=lab.now)
                (row,) = overview.subscriptions
                return row.subscription_id

        assert await first_id() == older.subscription_id
        assert (await ask_again(lab))["confirmed"] == 1
        assert await first_id() == newer.subscription_id

    scenario(postgres_harness, world, exercise)
