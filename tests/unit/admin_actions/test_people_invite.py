"""An organisation's key invites the way its Team page does: the person gets the invitation
e-mail and says yes first. A platform operator still adds a verified account at once.
Fictional SQLite rows."""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from ac_platform.admin_actions import people
from ac_platform.admin_actions.core import ActionError, Caller, Ctx
from ac_platform.identity.models import Person
from ac_platform.outbox.models import OutboxEvent
from ac_platform.tenancy.models import Membership, OrganisationInvite
from tests.unit.organisations import test_service
from tests.unit.organisations.test_service import create_org

# The SQLite organisation fixture of test_service, shared here.
state = test_service.state


def _ctx(state: SimpleNamespace, tenant: UUID, person: UUID, tier: str) -> Ctx:
    return Ctx(
        db=cast(Any, state.adapter),
        caller=Caller(person_id=person, tier=cast(Any, tier), channel="api", tenant_id=tenant),
        tenant_id=tenant,
        settings=SimpleNamespace(
            operations_tenant_id=state.operations_id, public_learner_tenant_id=state.public_id
        ),
        apply=True,
        command_id=uuid4(),
        reason="ADM-1 fictional support request",
    )


def _admin(state: SimpleNamespace) -> UUID:
    person = uuid4()
    state.session.add(
        Person(id=person, email="admin@example.test", email_verified_at=datetime.now(UTC))
    )
    state.session.flush()
    return person


def _invites(state: SimpleNamespace, tenant: UUID) -> list[tuple[str, str]]:
    return sorted(
        state.session.execute(
            select(OrganisationInvite.role, OrganisationInvite.status).where(
                OrganisationInvite.tenant_id == tenant,
                OrganisationInvite.email_normalized == "worker@example.test",
            )
        )
        .tuples()
        .all()
    )


@pytest.mark.asyncio
async def test_a_registered_person_invited_with_a_company_key_answers_first(state):
    tenant = (await create_org(state)).tenant_id
    key = _ctx(state, tenant, state.owner_id, "org_admin")
    sent = await people.people_invite(
        key, people.InviteInput(tenant_id=tenant, email="worker@example.test", role="member")
    )
    assert sent.after["status"] == "invited"
    assert state.session.get(Membership, (tenant, state.worker_id)) is None
    assert _invites(state, tenant) == [("member", "pending")]
    # The invitation e-mail is on its way, and sending it again sends a fresh one.
    mails = select(OutboxEvent.payload)
    assert len(state.session.scalars(mails).all()) == 1
    invite_id = state.session.scalar(
        select(OrganisationInvite.id).where(OrganisationInvite.tenant_id == tenant)
    )
    await people.people_resend_invite(
        _ctx(state, tenant, state.owner_id, "org_admin"),
        people.InviteIdInput(tenant_id=tenant, invite_id=invite_id),
    )
    assert state.session.get(Membership, (tenant, state.worker_id)) is None
    assert _invites(state, tenant) == [("member", "pending"), ("member", "revoked")]
    assert len(state.session.scalars(mails).all()) == 2


@pytest.mark.asyncio
async def test_a_waiting_finance_invitation_stays_when_an_admins_key_invites(state):
    tenant = (await create_org(state)).tenant_id
    admin = _admin(state)
    await state.service.add_member(tenant, admin, "admin", uuid4())
    await state.service.request_member(
        tenant,
        "worker@example.test",
        "finance",
        uuid4(),
        actor_person_id=state.owner_id,
        require_acceptance=True,
    )
    with pytest.raises(ActionError) as refused:
        await people.people_invite(
            _ctx(state, tenant, admin, "org_admin"),
            people.InviteInput(tenant_id=tenant, email="worker@example.test", role="member"),
        )
    assert refused.value.code == "conflict"
    assert state.session.get(Membership, (tenant, state.worker_id)) is None
    assert _invites(state, tenant) == [("finance", "pending")]


@pytest.mark.asyncio
async def test_an_operator_adds_a_verified_account_at_once(state):
    tenant = (await create_org(state)).tenant_id
    added = await people.people_invite(
        _ctx(state, tenant, state.owner_id, "superadmin"),
        people.InviteInput(tenant_id=tenant, email="worker@example.test", role="manager"),
    )
    assert added.after["status"] == "active"
    assert state.session.get(Membership, (tenant, state.worker_id)).role == "manager"


@pytest.mark.asyncio
async def test_removing_a_member_says_what_undo_does(state):
    """With a company's key Undo invites again; an operator's Undo has them back at once."""
    tenant = (await create_org(state)).tenant_id
    for tier, said in (("org_admin", "sends an invitation"), ("superadmin", "")):
        await state.service.add_member(tenant, state.worker_id, "member", uuid4())
        removed = await people.people_remove(
            _ctx(state, tenant, state.owner_id, tier),
            people.PersonInput(tenant_id=tenant, person_id=state.worker_id),
        )
        assert removed.undo is not None and removed.undo["action"] == "people.invite"
        assert (said in removed.undo_note) and bool(said) == bool(removed.undo_note)
