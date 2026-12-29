"""PostgreSQL proof: the paid plans of a person whose account closes stop renewing. Their own
plan and the plan of an organisation that closes with the account end with it and are
stopped at the provider; a plan they cancelled before, an organisation other owners keep and
another person's plan are left alone. Fictional rows only."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import Session

from ac_platform.billing.catalogue import StaticCatalogue
from ac_platform.billing.checkout import CheckoutService
from ac_platform.billing.models import BillingAccount
from ac_platform.billing.order_models import BillingSubscription, BillingSubscriptionEvent
from ac_platform.billing.renewal_stops import OWED, stops_pass
from ac_platform.payments.fake import FakePaymentProvider
from ac_platform.payments.recurring import SubscriptionState
from ac_platform.payments.registry import PaymentProviderRegistry
from ac_platform.tenancy.models import Membership, MembershipRole, MembershipStatus
from tests.integration.test_password_identity_http_postgresql import _Harness, _run_async
from tests.integration.test_password_identity_http_postgresql import (
    postgres_harness as _postgres_harness,
)
from tests.integration.test_sales_xray_account_deletion_postgresql import (
    _call,
    _organisation,
    _seed,
    _state,
)


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[_Harness]:
    yield from _postgres_harness.__wrapped__()


def _plan(
    harness: _Harness,
    tenant_id: UUID,
    person_id: UUID | None,
    name: str,
    *,
    status: str = "active",
    cancel_state: str = "none",
) -> UUID:
    """A plan of a person, or of the organisation when nobody is named."""
    now = datetime.now(UTC)
    subscription_id = uuid4()
    with Session(harness.engine) as database, database.begin():
        account_id = uuid4()
        database.add(
            BillingAccount(
                id=account_id,
                tenant_id=tenant_id,
                person_id=person_id,
                kind="organisation" if person_id is None else "personal",
                created_at=now,
            )
        )
        database.flush()
        database.add(
            BillingSubscription(
                id=subscription_id,
                account_id=account_id,
                mode="test",
                provider="fake",
                provider_subscription_ref=f"fake_sub_{subscription_id.hex}",
                provider_plan_ref=None,
                plan_key=name.lower(),
                plan_name=name,
                plan_revision=1,
                interval="month",
                seats=1,
                included_minutes=30,
                amount_minor=249_900,
                currency="INR",
                gst_inclusive=True,
                renewal_needs_customer_approval=False,
                created_by_person_id=person_id,
                created_at=now,
            )
        )
        database.flush()
        database.add(
            BillingSubscriptionEvent(
                id=uuid4(),
                subscription_id=subscription_id,
                status=status,
                cancel_state=cancel_state,
                cancel_reason=None,
                payment_event_id=None,
                detail="fictional",
                actor_type="system",
                actor_person_id=None,
                created_at=now,
            )
        )
    return subscription_id


def _latest(harness: _Harness, subscription_id: UUID) -> tuple[str, str, str | None]:
    with Session(harness.engine) as database:
        row = database.scalars(
            select(BillingSubscriptionEvent)
            .where(BillingSubscriptionEvent.subscription_id == subscription_id)
            .order_by(BillingSubscriptionEvent.created_at.desc())
        ).first()
        assert row is not None
        return row.status, row.cancel_state, row.detail


def _stop_owed(harness: _Harness) -> tuple[dict[str, int], FakePaymentProvider]:
    fake = FakePaymentProvider(signing_key="fictional-signing-key")

    async def ask() -> dict[str, int]:
        engine = create_async_engine(harness.schema_url)
        try:
            service = CheckoutService(
                catalogue=StaticCatalogue(()),
                providers=PaymentProviderRegistry([fake]),
                public_learner_tenant_id=uuid4(),
                operations_tenant_id=uuid4(),
                return_url_base="https://salesxray.example.test",
                clock=lambda: datetime.now(UTC),
            )
            sessions = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
            return await stops_pass(sessions, service, now=datetime.now(UTC))
        finally:
            await engine.dispose()

    return _run_async(ask()), fake


def test_plans_end_with_the_account_and_stop_at_the_provider(postgres_harness: _Harness) -> None:
    personal, person_id = _seed(postgres_harness)
    _, other_id = _seed(postgres_harness)
    solo = _organisation(postgres_harness, person_id, "Solo Desk", members=0)
    shared = _organisation(postgres_harness, person_id, "Shared Desk", members=0)
    with Session(postgres_harness.engine) as database, database.begin():
        database.add(
            Membership(
                tenant_id=shared,
                person_id=other_id,
                role=MembershipRole.OWNER.value,
                status=MembershipStatus.ACTIVE.value,
            )
        )
    mine = _plan(postgres_harness, personal, person_id, "Personal")
    solo_plan = _plan(postgres_harness, solo, None, "Team", status="past_due")
    elsewhere, _ = _seed(postgres_harness)
    unfinished = _plan(
        postgres_harness, elsewhere, person_id, "Personal", status="pending_authorisation"
    )
    third, _ = _seed(postgres_harness)
    cancelled = _plan(postgres_harness, third, person_id, "Personal", cancel_state="requested")
    shared_plan = _plan(postgres_harness, shared, None, "Team")
    theirs = _plan(postgres_harness, personal, other_id, "Personal")
    left_alone = {
        plan: _latest(postgres_harness, plan) for plan in (cancelled, shared_plan, theirs)
    }

    preview = _run_async(
        _call(postgres_harness, tenant_id=personal, person_id=person_id, method="GET")
    )
    assert preview.json()["plans_ending"] == [
        {"id": str(mine), "name": "Personal", "organisation": None},
        {"id": str(solo_plan), "name": "Team", "organisation": "Solo Desk"},
    ]
    # Looking changes nothing.
    assert _latest(postgres_harness, mine) == ("active", "none", "fictional")

    response = _run_async(
        _call(
            postgres_harness,
            tenant_id=personal,
            person_id=person_id,
            method="POST",
            body={"confirm": "DELETE"},
        )
    )
    assert response.status_code == 200, response.text
    ended = [mine, solo_plan, unfinished]
    for plan in ended:
        assert _latest(postgres_harness, plan) == ("cancelled", "requested", OWED)
    [event] = _state(postgres_harness, person_id)["events"]
    assert event.payload["renewals_ending"] == [str(plan) for plan in ended]

    asked, fake = _stop_owed(postgres_harness)
    assert asked == {"owed": 3, "confirmed": 3, "late": 0}
    assert {reference: snapshot.state for reference, snapshot in fake.subscriptions.items()} == {
        f"fake_sub_{plan.hex}": SubscriptionState.CANCELLED for plan in ended
    }
    for plan in ended:
        assert _latest(postgres_harness, plan)[:2] == ("cancelled", "confirmed")
    assert {plan: _latest(postgres_harness, plan) for plan in left_alone} == left_alone


def test_a_closing_without_a_plan_records_none(postgres_harness: _Harness) -> None:
    personal, person_id = _seed(postgres_harness)
    call = {"tenant_id": personal, "person_id": person_id}
    preview = _run_async(_call(postgres_harness, method="GET", **call))
    assert "plans_ending" not in preview.json()
    response = _run_async(
        _call(postgres_harness, method="POST", body={"confirm": "DELETE"}, **call)
    )
    assert response.status_code == 200, response.text
    [event] = _state(postgres_harness, person_id)["events"]
    assert "renewals_ending" not in event.payload
