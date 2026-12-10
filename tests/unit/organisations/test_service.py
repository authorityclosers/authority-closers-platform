from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast
from uuid import uuid4

import pytest
from sqlalchemy import create_engine, event, func, select
from sqlalchemy.orm import Session

from ac_platform.audit.models import AuditEvent
from ac_platform.billing.models import BillingAccount, BillingLedgerEntry
from ac_platform.billing.order_models import BillingPaymentEvent, BillingPeriod, BillingSubscription
from ac_platform.db.models import model_metadata
from ac_platform.identity.models import Person, PersonStatus
from ac_platform.organisations.service import (
    OrganisationCommandConflict,
    OrganisationCommandError,
    OrganisationSeatsFull,
    OrganisationService,
)
from ac_platform.tenancy.models import (
    Membership,
    Organisation,
    OrganisationDomainSetting,
    OrganisationInvite,
    Tenant,
)


class AsyncSessionAdapter:
    """Run the async service against real SQLite expressions and transactions."""

    def __init__(self, session: Session) -> None:
        self.session = session

    def get_bind(self) -> Any:
        return self.session.get_bind()

    def add(self, row: Any) -> None:
        self.session.add(row)

    def add_all(self, rows: Any) -> None:
        self.session.add_all(rows)

    async def get(self, model: Any, key: Any) -> Any:
        return self.session.get(model, key)

    async def scalar(self, statement: Any) -> Any:
        return self.session.scalar(statement)

    async def scalars(self, statement: Any) -> Any:
        return self.session.scalars(statement)

    async def execute(self, statement: Any) -> Any:
        return self.session.execute(statement)

    async def flush(self) -> None:
        self.session.flush()


@pytest.fixture
def state() -> Iterator[SimpleNamespace]:
    engine = create_engine("sqlite:///:memory:")

    @event.listens_for(engine, "connect")
    def enable_foreign_keys(connection: Any, _record: Any) -> None:
        connection.execute("PRAGMA foreign_keys=ON")

    model_metadata().create_all(engine)
    with Session(engine, expire_on_commit=False) as session, session.begin():
        operations_id, public_id = uuid4(), uuid4()
        owner_id, worker_id, unverified_id, inactive_id = (uuid4() for _ in range(4))
        session.add_all(
            [
                Tenant(id=operations_id, slug="ops-test", name="Operations"),
                Tenant(id=public_id, slug="public-test", name="Public"),
                Person(
                    id=owner_id,
                    email="owner@example.test",
                    status=PersonStatus.ACTIVE.value,
                    email_verified_at=datetime.now(UTC),
                ),
                Person(
                    id=worker_id,
                    email="worker@example.test",
                    status=PersonStatus.ACTIVE.value,
                    email_verified_at=datetime.now(UTC),
                ),
                Person(
                    id=unverified_id,
                    email="unverified@example.test",
                    status=PersonStatus.ACTIVE.value,
                ),
                Person(
                    id=inactive_id,
                    email="inactive@example.test",
                    status=PersonStatus.SUSPENDED.value,
                    email_verified_at=datetime.now(UTC),
                ),
            ]
        )
        session.flush()
        adapter = cast(Any, AsyncSessionAdapter(session))
        service = OrganisationService(
            cast(Any, adapter),
            operations_tenant_id=operations_id,
            public_learner_tenant_id=public_id,
        )
        yield SimpleNamespace(
            session=session,
            service=service,
            operations_id=operations_id,
            public_id=public_id,
            owner_id=owner_id,
            worker_id=worker_id,
            unverified_id=unverified_id,
            inactive_id=inactive_id,
            adapter=adapter,
        )
    engine.dispose()


async def seed_paid_seats(database, tenant_id, owner_id, *, seats=100, at=None):
    """Fictional paid-period rows for existing membership tests; no provider call."""
    now = at or datetime.now(UTC) - timedelta(seconds=1)
    account_id, subscription_id, payment_id, period_id = (uuid4() for _ in range(4))
    database.add(
        BillingAccount(
            id=account_id,
            tenant_id=tenant_id,
            person_id=None,
            kind="organisation",
            created_at=now,
        )
    )
    await database.flush()
    database.add(
        BillingSubscription(
            id=subscription_id,
            account_id=account_id,
            mode="test",
            provider="fake",
            provider_subscription_ref=f"fake_{subscription_id.hex}",
            provider_plan_ref="fixture_plan",
            plan_key="organisation",
            plan_name="Fictional Organisation",
            plan_revision=1,
            interval="month",
            seats=seats,
            included_minutes=1000,
            amount_minor=100 * seats,
            currency="INR",
            gst_inclusive=False,
            renewal_needs_customer_approval=False,
            created_by_person_id=owner_id,
            created_at=now,
        )
    )
    await database.flush()
    database.add(
        BillingPaymentEvent(
            id=payment_id,
            provider="fake",
            provider_event_id=f"fixture_{payment_id}",
            kind="subscription.charged",
            source="webhook",
            subscription_id=subscription_id,
            payment_ref=f"fake_pay_{payment_id.hex}",
            amount_minor=100 * seats,
            currency="INR",
            period_start=now,
            period_end=now + timedelta(days=30),
            payload_sha256="a" * 64,
            received_at=now,
            verified_at=now,
            created_at=now,
        )
    )
    await database.flush()
    database.add(
        BillingPeriod(
            id=period_id,
            subscription_id=subscription_id,
            payment_event_id=payment_id,
            period_start=now,
            period_end=now + timedelta(days=30),
            created_at=now,
        )
    )
    database.add(
        BillingLedgerEntry(
            id=uuid4(),
            account_id=account_id,
            kind="period_grant",
            seconds=seats * 1000 * 60,
            valid_from=now,
            expires_at=now + timedelta(days=60),
            plan_key="organisation",
            source_ref=f"period:{period_id}",
            actor_type="provider",
            created_at=now,
        )
    )
    await database.flush()
    return account_id


async def create_org(state: SimpleNamespace, *, name: str = "Example Group"):
    organisation = await state.service.create(
        name, state.owner_id, uuid4(), "AUT-438", reason="reviewed setup"
    )
    await seed_paid_seats(state.adapter, organisation.tenant_id, state.owner_id)
    return organisation


@pytest.mark.asyncio
async def test_unpaid_organisation_refuses_invites_and_direct_adds_without_writes(state):
    org = await state.service.create("Unpaid fixture", state.owner_id, uuid4(), "AUT-881")
    with pytest.raises(OrganisationSeatsFull):
        await state.service.add_member(org.tenant_id, state.worker_id, "member", uuid4())
    with pytest.raises(OrganisationSeatsFull):
        await state.service.request_member(
            org.tenant_id,
            "new@example.test",
            "member",
            uuid4(),
            actor_person_id=state.owner_id,
        )
    assert state.session.scalar(select(func.count()).select_from(OrganisationInvite)) == 0
    assert state.session.scalar(select(func.count()).select_from(AuditEvent)) == 1


@pytest.mark.asyncio
async def test_seat_predicate_is_optional_tenant_bound_and_rechecked(state):
    exempt = await state.service.create("Exempt fixture", state.owner_id, uuid4(), "AUT-1080")
    ordinary = await state.service.create("Ordinary fixture", state.owner_id, uuid4(), "AUT-1080")
    enabled = True
    service = OrganisationService(
        state.adapter,
        operations_tenant_id=state.operations_id,
        public_learner_tenant_id=state.public_id,
        seat_exempt=lambda tenant_id: enabled and tenant_id == exempt.tenant_id,
    )
    added = await service.add_member(exempt.tenant_id, state.worker_id, "admin", uuid4())
    assert added.status == "active"
    with pytest.raises(OrganisationSeatsFull):
        await service.add_member(ordinary.tenant_id, state.worker_id, "member", uuid4())
    enabled = False
    with pytest.raises(OrganisationSeatsFull):
        await service.request_member(
            exempt.tenant_id,
            "revoked@example.test",
            "member",
            uuid4(),
            actor_person_id=state.owner_id,
        )
    assert state.session.scalar(select(func.count()).select_from(BillingAccount)) == 0
    assert state.session.scalar(select(func.count()).select_from(BillingLedgerEntry)) == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["direct", "request"])
async def test_operator_provisions_unpaid_org_but_self_service_still_needs_seats(state, method):
    org = await state.service.create("Operator fixture", state.owner_id, uuid4(), "AUT-881")
    reference = "AUT-881 fictional operator provisioning"
    key = uuid4()
    if method == "direct":
        added = await state.service.add_member(
            org.tenant_id,
            state.worker_id,
            "member",
            key,
            actor_person_id=state.owner_id,
            operator_reference=reference,
        )
        assert added.status == "active"
    else:
        added = await state.service.request_member(
            org.tenant_id,
            "worker@example.test",
            "member",
            key,
            actor_person_id=state.owner_id,
            operator_reference=reference,
        )
        assert added["status"] == "active"
    audit = state.session.scalar(select(AuditEvent).where(AuditEvent.request_id == str(key)))
    assert audit.actor_person_id == state.owner_id
    assert audit.payload["intent"]["operator_reference"] == reference
    invited = await state.service.request_member(
        org.tenant_id,
        "staff-invite@example.test",
        "member",
        uuid4(),
        actor_person_id=state.owner_id,
        operator_reference=reference,
    )
    assert invited["status"] == "invited"
    with pytest.raises(OrganisationSeatsFull):
        await state.service.request_member(
            org.tenant_id,
            "self-service@example.test",
            "member",
            uuid4(),
            actor_person_id=state.owner_id,
        )
    # Operator-created pending invites occupy seats when self-service later becomes paid.
    await seed_paid_seats(state.adapter, org.tenant_id, state.owner_id, seats=3)
    with pytest.raises(OrganisationSeatsFull):
        await state.service.request_member(
            org.tenant_id,
            "self-service@example.test",
            "member",
            uuid4(),
            actor_person_id=state.owner_id,
        )
    assert state.session.scalar(select(func.count()).select_from(AuditEvent)) == 3


@pytest.mark.asyncio
async def test_processing_identity_does_not_consume_paid_seat_or_bypass_invite_limit(state):
    from ac_platform.organisations.usage import organisation_seats

    org = await state.service.create("Paid seat fixture", state.owner_id, uuid4(), "AUT-1177")
    await seed_paid_seats(state.adapter, org.tenant_id, state.owner_id, seats=3)
    processing_id = uuid4()
    state.session.add(Person(id=processing_id, email="processing@example.test"))
    state.session.flush()
    state.session.add(
        Membership(tenant_id=org.tenant_id, person_id=processing_id, role="processing")
    )
    state.session.flush()
    assert await organisation_seats(state.adapter, org.tenant_id) == {
        "paid_seats": 3,
        "complimentary_seats": 0,
        "trial_seats": 0,
        "total_seats": 3,
        "active_members": 1,
        "pending_invites": 0,
        "seats_available": 2,
    }

    added = await state.service.request_member(
        org.tenant_id, "worker@example.test", "admin", uuid4(), actor_person_id=state.owner_id
    )
    assert added["status"] == "active"
    invited = await state.service.request_member(
        org.tenant_id, "last-seat@example.test", "member", uuid4(), actor_person_id=state.owner_id
    )
    assert invited["status"] == "invited"
    assert await organisation_seats(state.adapter, org.tenant_id) == {
        "paid_seats": 3,
        "complimentary_seats": 0,
        "trial_seats": 0,
        "total_seats": 3,
        "active_members": 2,
        "pending_invites": 1,
        "seats_available": 0,
    }
    with pytest.raises(OrganisationSeatsFull):
        await state.service.request_member(
            org.tenant_id,
            "over-limit@example.test",
            "member",
            uuid4(),
            actor_person_id=state.owner_id,
        )

    # Accepting the last invite replaces its reserved seat with the real member.
    member_id = uuid4()
    state.session.add(
        Person(
            id=member_id,
            email="last-seat@example.test",
            email_verified_at=datetime.now(UTC),
        )
    )
    state.session.flush()
    accepted = await state.service.request_member(
        org.tenant_id, "last-seat@example.test", "member", uuid4(), actor_person_id=state.owner_id
    )
    assert accepted["status"] == "active"
    assert await organisation_seats(state.adapter, org.tenant_id) == {
        "paid_seats": 3,
        "complimentary_seats": 0,
        "trial_seats": 0,
        "total_seats": 3,
        "active_members": 3,
        "pending_invites": 0,
        "seats_available": 0,
    }
    with pytest.raises(OrganisationSeatsFull):
        await state.service.request_member(
            org.tenant_id,
            "over-limit@example.test",
            "member",
            uuid4(),
            actor_person_id=state.owner_id,
        )
    members = list(
        state.session.scalars(select(Membership).where(Membership.tenant_id == org.tenant_id))
    )
    assert {member.role for member in members} == {"owner", "admin", "member", "processing"}
    assert all(member.status == "active" and member.ended_at is None for member in members)
    assert (
        state.session.scalar(
            select(func.count())
            .select_from(OrganisationInvite)
            .where(OrganisationInvite.status == "pending")
        )
        == 0
    )


@pytest.mark.asyncio
async def test_current_period_seats_are_not_extended_by_rollover_or_refunded_grants(state):
    from ac_platform.organisations.usage import paid_seats

    org = await state.service.create("Paid fixture", state.owner_id, uuid4(), "AUT-881")
    now = datetime.now(UTC) - timedelta(seconds=1)
    account_id = await seed_paid_seats(
        state.adapter, org.tenant_id, state.owner_id, seats=2, at=now
    )
    assert await paid_seats(state.adapter, org.tenant_id, now) == 2
    assert await paid_seats(state.adapter, org.tenant_id, now + timedelta(days=30)) == 0
    lot = state.session.scalar(
        select(BillingLedgerEntry).where(
            BillingLedgerEntry.account_id == account_id,
        )
    )
    state.session.add(
        BillingLedgerEntry(
            id=uuid4(),
            account_id=account_id,
            kind="refund",
            seconds=-lot.seconds,
            lot_id=lot.id,
            valid_from=now,
            plan_key="organisation",
            source_ref=f"fixture-refund:{uuid4()}",
            actor_type="provider",
            created_at=now,
        )
    )
    state.session.flush()
    assert await paid_seats(state.adapter, org.tenant_id, now) == 0
    with pytest.raises(OrganisationSeatsFull):
        await state.service.add_member(org.tenant_id, state.worker_id, "member", uuid4())


@pytest.mark.asyncio
async def test_create_replay_returns_same_organisation_and_rejects_changed_intent(
    state: SimpleNamespace,
) -> None:
    command_id = uuid4()
    first = await state.service.create(
        "Authority Closers Team", state.owner_id, command_id, "AUT-438", reason="reviewed setup"
    )
    replay = await state.service.create(
        "Authority Closers Team", state.owner_id, command_id, "AUT-438", reason="reviewed setup"
    )
    assert replay.replayed is True
    assert replay.tenant_id == first.tenant_id
    assert replay.slug == first.slug
    organisation = state.session.get(Organisation, first.tenant_id)
    assert organisation is not None
    assert len(organisation.domain_verification_token) >= 43
    assert all(char.isalnum() or char in "_-" for char in organisation.domain_verification_token)
    with pytest.raises(OrganisationCommandConflict, match="different create intent"):
        await state.service.create(
            "Changed Group Name", state.owner_id, command_id, "AUT-438", reason="changed"
        )
    owners = state.session.scalars(
        select(Membership).where(
            Membership.tenant_id == first.tenant_id,
            Membership.role == "owner",
            Membership.status == "active",
        )
    ).all()
    assert len(owners) == 1
    assert (
        state.session.scalar(
            select(func.count(AuditEvent.id)).where(
                AuditEvent.tenant_id == first.tenant_id,
                AuditEvent.request_id == str(command_id),
            )
        )
        == 1
    )


@pytest.mark.asyncio
async def test_add_member_is_idempotent_verified_and_reactivates_explicitly(
    state: SimpleNamespace,
) -> None:
    organisation = await create_org(state)
    command_id = uuid4()
    added = await state.service.add_member(
        organisation.tenant_id,
        state.worker_id,
        "member",
        command_id,
        operator_reference="AUT-438",
        reason="approved member add",
    )
    replay = await state.service.add_member(
        organisation.tenant_id,
        state.worker_id,
        "member",
        command_id,
        operator_reference="AUT-438",
        reason="approved member add",
    )
    assert added.role == "member" and replay.replayed is True
    with pytest.raises(OrganisationCommandConflict, match="different member intent"):
        await state.service.add_member(
            organisation.tenant_id,
            state.worker_id,
            "admin",
            command_id,
            operator_reference="AUT-438",
        )
    with pytest.raises(OrganisationCommandError, match="verified email"):
        await state.service.add_member(
            organisation.tenant_id, state.unverified_id, "member", uuid4()
        )
    with pytest.raises(OrganisationCommandError, match="active and have a verified email"):
        await state.service.add_member(organisation.tenant_id, state.inactive_id, "member", uuid4())
    with pytest.raises(
        OrganisationCommandError, match="role must be admin, manager, member, viewer or finance"
    ):
        await state.service.add_member(organisation.tenant_id, state.worker_id, "owner", uuid4())
    removed = state.session.get(Membership, (organisation.tenant_id, state.worker_id))
    assert removed is not None
    removed.status = "inactive"
    removed.ended_at = datetime.now(UTC)
    await state.adapter.flush()
    reactivated = await state.service.add_member(
        organisation.tenant_id, state.worker_id, "admin", uuid4()
    )
    assert reactivated.status == "active" and reactivated.role == "admin"
    assert (
        state.session.scalar(
            select(func.count(AuditEvent.id)).where(
                AuditEvent.tenant_id == organisation.tenant_id,
                AuditEvent.request_id == str(command_id),
            )
        )
        == 1
    )


@pytest.mark.asyncio
async def test_domain_settings_are_versioned_audited_and_replay_exactly(
    state: SimpleNamespace,
) -> None:
    organisation = await create_org(state)
    command_id = uuid4()
    first = await state.service.set_domains_attested(
        organisation.tenant_id,
        ["Example.Test", "example.test"],
        True,
        "AUT-438",
        command_id,
        reason="domain attested",
    )
    replay = await state.service.set_domains_attested(
        organisation.tenant_id,
        ["example.test"],
        True,
        "AUT-438",
        command_id,
        reason="domain attested",
    )
    assert first.version == replay.version == 1
    assert replay.replayed is True
    assert first.verified_domains == ("example.test",)
    assert first.proof["example.test"]["method"] == "operator_attested"
    assert (
        state.session.scalar(
            select(func.count(AuditEvent.id)).where(
                AuditEvent.tenant_id == organisation.tenant_id,
                AuditEvent.request_id == str(command_id),
            )
        )
        == 1
    )
    with pytest.raises(OrganisationCommandConflict, match="different domain intent"):
        await state.service.set_domains_attested(
            organisation.tenant_id, ["example.test"], False, "AUT-438", command_id
        )
    with pytest.raises(OrganisationCommandError, match="freemail"):
        await state.service.set_domains_attested(
            organisation.tenant_id, ["gmail.com"], True, "AUT-438", uuid4()
        )
    latest = await state.service.set_domains_attested(
        organisation.tenant_id, ["example.test"], False, "AUT-438", uuid4()
    )
    assert latest.version == 2 and latest.auto_join is False
    with pytest.raises(RuntimeError, match="append-only"), state.session.begin_nested():
        setting = (
            state.session.query(OrganisationDomainSetting)
            .filter_by(tenant_id=organisation.tenant_id, version=1)
            .one()
        )
        setting.auto_join = False
        state.session.flush()


@pytest.mark.asyncio
async def test_command_id_cannot_be_reused_across_command_kinds(state: SimpleNamespace) -> None:
    organisation = await create_org(state)

    create_command_id = uuid4()
    await state.service.create("Another Group", state.owner_id, create_command_id, "AUT-438")
    with pytest.raises(OrganisationCommandConflict, match="already records a command"):
        await state.service.add_member(
            organisation.tenant_id, state.worker_id, "member", create_command_id
        )

    member_command_id = uuid4()
    await state.service.add_member(
        organisation.tenant_id, state.worker_id, "member", member_command_id
    )
    with pytest.raises(OrganisationCommandConflict, match="already records a command"):
        await state.service.set_domains_attested(
            organisation.tenant_id,
            ["authority.example"],
            True,
            "AUT-438",
            member_command_id,
        )

    assert (
        state.session.scalar(
            select(func.count(AuditEvent.id)).where(
                AuditEvent.request_id.in_([str(create_command_id), str(member_command_id)])
            )
        )
        == 2
    )


@pytest.mark.asyncio
async def test_domains_cannot_be_claimed_by_another_organisation_and_protected_tenants_refuse(
    state: SimpleNamespace,
) -> None:
    first = await create_org(state, name="First Group")
    second = await create_org(state, name="Second Group")
    await state.service.set_domains_attested(
        first.tenant_id, ["company.example"], False, "AUT-438", uuid4()
    )
    with pytest.raises(OrganisationCommandError, match="another organisation"):
        await state.service.set_domains_attested(
            second.tenant_id, ["company.example"], False, "AUT-438", uuid4()
        )
    for protected_id in (state.operations_id, state.public_id):
        with pytest.raises(OrganisationCommandError, match="cannot be managed"):
            await state.service.list_members(protected_id)
        with pytest.raises(OrganisationCommandError, match="protected"):
            await state.service.set_domains_attested(protected_id, [], False, "AUT-438", uuid4())
