"""Team management fixes (Sales XRay bugs B05, B06, B15; team audit 8 Dec 2026).

- An Admin changes roles and removes people among the roles below their own (Sales
  manager, Seller, Viewer); Admin and Finance stay the owner's to give or take.
- Removing someone revokes the API keys they made there and ends every app connection
  they gave there; nothing of another organisation changes.

Fictional SQLite rows; the PostgreSQL proofs (leads, trial seats, resend) live in
tests/database/test_organisation_team_postgresql.py.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from ac_platform.audit.models import AuditEvent
from ac_platform.identity.models import Person, PersonStatus
from ac_platform.integrations.models import (
    IntegrationApiKey,
    IntegrationOAuthClient,
    IntegrationOAuthGrant,
    IntegrationOAuthToken,
)
from ac_platform.kernel.errors import AuthorizationDenied
from ac_platform.tenancy.models import Membership, OrganisationInvite
from tests.unit.organisations import test_service
from tests.unit.organisations.test_service import create_org

# The SQLite organisation fixture of test_service, shared here.
state = test_service.state


def _person(state: SimpleNamespace, label: str) -> UUID:
    person_id = uuid4()
    state.session.add(
        Person(
            id=person_id,
            email=f"{label}-{person_id.hex[:8]}@example.test",
            status=PersonStatus.ACTIVE.value,
            email_verified_at=datetime.now(UTC),
        )
    )
    state.session.flush()
    return person_id


async def _team(state: SimpleNamespace) -> SimpleNamespace:
    org = await create_org(state)
    team = SimpleNamespace(tenant_id=org.tenant_id)
    for role in ("admin", "manager", "member", "viewer", "finance"):
        person_id = _person(state, role)
        await state.service.add_member(org.tenant_id, person_id, role, uuid4())
        setattr(team, role, person_id)
    team.admin2 = _person(state, "admin2")
    await state.service.add_member(org.tenant_id, team.admin2, "admin", uuid4())
    return team


def _role(state: SimpleNamespace, tenant_id: UUID, person_id: UUID) -> tuple[str, str]:
    row = state.session.get(Membership, (tenant_id, person_id))
    state.session.refresh(row)
    return row.role, row.status


@pytest.mark.asyncio
async def test_admin_changes_roles_below_their_own_and_never_admin_or_finance(state):
    team = await _team(state)
    change = state.service.change_member_role
    # Ketan's case (B05): an Admin makes a Seller a Sales manager, and back again.
    await change(team.tenant_id, team.member, "manager", uuid4(), actor_person_id=team.admin)
    assert _role(state, team.tenant_id, team.member) == ("manager", "active")
    await change(team.tenant_id, team.manager, "member", uuid4(), actor_person_id=team.admin)
    assert _role(state, team.tenant_id, team.manager) == ("member", "active")
    await change(team.tenant_id, team.viewer, "member", uuid4(), actor_person_id=team.admin)
    assert _role(state, team.tenant_id, team.viewer) == ("member", "active")
    # Kept as before (owner decisions): Admin and Finance are given and taken by the owner.
    for target, role in (
        (team.member, "admin"),
        (team.member, "finance"),
        (team.admin2, "member"),
        (team.finance, "member"),
        (team.admin, "manager"),  # their own role
    ):
        with pytest.raises(AuthorizationDenied):
            await change(team.tenant_id, target, role, uuid4(), actor_person_id=team.admin)
    # A Sales manager manages nobody.
    with pytest.raises(AuthorizationDenied):
        await change(team.tenant_id, team.viewer, "manager", uuid4(), actor_person_id=team.member)
    # The owner still gives any role but owner.
    await change(team.tenant_id, team.member, "admin", uuid4(), actor_person_id=state.owner_id)
    assert _role(state, team.tenant_id, team.member) == ("admin", "active")


@pytest.mark.asyncio
async def test_admin_removes_managers_sellers_and_viewers_but_not_admins_or_finance(state):
    team = await _team(state)
    remove = state.service.remove_member
    for target in (team.manager, team.member, team.viewer):
        await remove(team.tenant_id, target, uuid4(), actor_person_id=team.admin)
        assert _role(state, team.tenant_id, target)[1] == "inactive"
    for target in (team.admin2, team.finance, state.owner_id):
        with pytest.raises(Exception) as refused:
            await remove(team.tenant_id, target, uuid4(), actor_person_id=team.admin)
        assert refused.type.__name__ in {"AuthorizationDenied", "ResourceConflict"}
        assert _role(state, team.tenant_id, target)[1] == "active"


@pytest.mark.asyncio
async def test_admin_invites_sales_managers_and_viewers_but_not_admins_or_finance(state):
    team = await _team(state)
    invite = state.service.request_member
    for role in ("manager", "member", "viewer"):
        result = await invite(
            team.tenant_id, f"new-{role}@example.test", role, uuid4(), actor_person_id=team.admin
        )
        assert result["status"] == "invited" and result["role"] == role
    for role in ("admin", "finance"):
        with pytest.raises(AuthorizationDenied, match="Only the owner"):
            await invite(
                team.tenant_id,
                f"new-{role}@example.test",
                role,
                uuid4(),
                actor_person_id=team.admin,
            )
    roles = state.session.scalars(
        select(OrganisationInvite.role).where(
            OrganisationInvite.tenant_id == team.tenant_id, OrganisationInvite.status == "pending"
        )
    ).all()
    assert sorted(roles) == ["manager", "member", "viewer"]


@pytest.mark.asyncio
async def test_an_invite_is_taken_back_by_whoever_may_give_its_role(state):
    team = await _team(state)
    sent = {}
    for role in ("admin", "finance", "manager", "member", "viewer"):
        result = await state.service.request_member(
            team.tenant_id,
            f"new-{role}@example.test",
            role,
            uuid4(),
            actor_person_id=state.owner_id,
        )
        sent[role] = UUID(str(result["invite_id"]))

    async def take_back(role, person):
        await state.service.revoke_invite(
            team.tenant_id, sent[role], uuid4(), actor_person_id=person
        )

    def waiting():
        return sorted(
            state.session.scalars(
                select(OrganisationInvite.role).where(
                    OrganisationInvite.tenant_id == team.tenant_id,
                    OrganisationInvite.status == "pending",
                )
            )
        )

    for role in ("manager", "member", "viewer"):
        await take_back(role, team.admin)
    for role in ("admin", "finance"):
        with pytest.raises(AuthorizationDenied, match="Only the owner"):
            await take_back(role, team.admin)
    assert waiting() == ["admin", "finance"]
    for role in ("admin", "finance"):
        await take_back(role, state.owner_id)
    assert waiting() == []


@pytest.mark.asyncio
async def test_an_admin_adds_nobody_over_an_invitation_only_the_owner_gives(state):
    """Adding a person answers the invitation waiting for them, so its role counts too."""
    team = await _team(state)
    email = "worker@example.test"
    add = state.service.request_member
    sent = await add(
        team.tenant_id,
        email,
        "finance",
        uuid4(),
        actor_person_id=state.owner_id,
        require_acceptance=True,
    )
    with pytest.raises(AuthorizationDenied, match="Only the owner"):
        await add(team.tenant_id, email, "member", uuid4(), actor_person_id=team.admin)
    invite = state.session.get(OrganisationInvite, UUID(str(sent["invite_id"])))
    state.session.refresh(invite)
    assert (invite.role, invite.status) == ("finance", "pending")
    assert state.session.get(Membership, (team.tenant_id, state.worker_id)) is None
    # A Seller's invitation is one an Admin may answer for them.
    await state.service.revoke_invite(
        team.tenant_id, invite.id, uuid4(), actor_person_id=state.owner_id
    )
    await add(
        team.tenant_id,
        email,
        "member",
        uuid4(),
        actor_person_id=state.owner_id,
        require_acceptance=True,
    )
    await add(team.tenant_id, email, "viewer", uuid4(), actor_person_id=team.admin)
    assert _role(state, team.tenant_id, state.worker_id) == ("viewer", "active")


@pytest.mark.asyncio
async def test_removal_revokes_their_keys_and_app_connections_only_here(state):
    team = await _team(state)
    other = await create_org(state, name="Another Example")
    now = datetime.now(UTC) - timedelta(minutes=1)

    def key(tenant_id: UUID, person_id: UUID) -> UUID:
        key_id = uuid4()
        state.session.add(
            IntegrationApiKey(
                id=key_id,
                tenant_id=tenant_id,
                name="Fixture key",
                prefix="sxk_test_abcd",
                key_sha256=key_id.hex * 2,
                scopes=["leads:read"],
                created_by_person_id=person_id,
                created_at=now,
            )
        )
        return key_id

    theirs, kept_here, kept_there = (
        key(team.tenant_id, team.member),
        key(team.tenant_id, team.admin),
        key(other.tenant_id, team.member),
    )
    platform, registered = "sxc_platform_fixture", "sxc_registered_fixture"
    state.session.add_all(
        [
            IntegrationOAuthClient(
                id=uuid4(),
                client_id=platform,
                tenant_id=None,
                name="Platform app",
                redirect_uris=["https://app.example.test/cb"],
                created_at=now,
            ),
            IntegrationOAuthClient(
                id=uuid4(),
                client_id=registered,
                tenant_id=team.tenant_id,
                name="Company's own app",
                redirect_uris=["https://own.example.test/cb"],
                created_at=now,
            ),
        ]
    )
    state.session.flush()
    personal_grant, company_grant = uuid4(), uuid4()
    for grant_id, client in ((personal_grant, platform), (company_grant, registered)):
        state.session.add(
            IntegrationOAuthGrant(
                id=grant_id,
                client_id=client,
                tenant_id=team.tenant_id,
                person_id=team.member,
                scopes=["leads:read"],
                created_at=now,
            )
        )
    state.session.flush()
    token = uuid4()
    state.session.add(
        IntegrationOAuthToken(
            id=token,
            grant_id=personal_grant,
            kind="access",
            token_sha256=token.hex * 2,
            created_at=now,
            expires_at=now + timedelta(hours=1),
        )
    )
    state.session.flush()

    command = uuid4()
    await state.service.remove_member(
        team.tenant_id, team.member, command, actor_person_id=team.admin
    )

    def fresh(model, key_id):
        row = state.session.get(model, key_id)
        state.session.refresh(row)
        return row

    revoked = fresh(IntegrationApiKey, theirs)
    assert revoked.revoked_at is not None and revoked.revoked_by_person_id == team.admin
    assert fresh(IntegrationApiKey, kept_here).revoked_at is None
    assert fresh(IntegrationApiKey, kept_there).revoked_at is None
    assert fresh(IntegrationOAuthGrant, personal_grant).revoked_by == "member_removed"
    assert fresh(IntegrationOAuthToken, token).revoked_at is not None
    # The company's own app works with the role of who connected it, so it ends with them too
    # (22 Dec 2026); an owner or admin connects it again.
    assert fresh(IntegrationOAuthGrant, company_grant).revoked_by == "member_removed"
    audit = state.session.scalar(
        select(AuditEvent).where(
            AuditEvent.request_id == str(command),
            AuditEvent.action == "organisation.member_removed",
        )
    )
    released = audit.payload["released"]
    assert released["api_keys_revoked"] == [str(theirs)]
    assert sorted(released["app_connections_ended"]) == sorted(
        [str(personal_grant), str(company_grant)]
    )
    assert released["open_leads_unassigned"] == 0
