"""Our operator can add an owner and let one step down; an organisation's own key can't.
Fictional SQLite rows."""

from __future__ import annotations

from uuid import uuid4

import pytest

from ac_platform.admin_actions import REGISTRY, people
from ac_platform.admin_actions.core import ActionError, Caller
from ac_platform.admin_actions.runner import catalog
from ac_platform.integrations import scopes
from ac_platform.kernel.errors import DomainError
from ac_platform.tenancy.models import Membership
from tests.unit.admin_actions.test_people_invite import _admin, _ctx
from tests.unit.organisations import test_service
from tests.unit.organisations.test_service import create_org

# The SQLite organisation fixture of test_service, shared here.
state = test_service.state


def test_only_our_operator_has_the_owner_actions():
    for name in ("people.add_owner", "people.owner_step_down"):
        assert REGISTRY[name].tier == "operator"
    key = Caller(
        person_id=uuid4(),
        tier="org_admin",
        channel="api",
        tenant_id=uuid4(),
        scopes=frozenset({*scopes.SCOPES, *scopes.KEY_SCOPES}),
    )
    names = {row["name"] for row in catalog(key)}
    assert "people.set_role" in names
    assert not names & {"people.add_owner", "people.owner_step_down"}


@pytest.mark.asyncio
async def test_two_owners_then_one_never_none(state):
    tenant = (await create_org(state)).tenant_id
    admin = _admin(state)
    state.session.add(Membership(tenant_id=tenant, person_id=admin, role="admin"))
    state.session.flush()

    def ctx():
        return _ctx(state, tenant, state.worker_id, "operator")

    def role(person):
        return state.session.get(Membership, (tenant, person)).role

    await people.people_add_owner(ctx(), people.PersonInput(tenant_id=tenant, person_id=admin))
    assert role(admin) == role(state.owner_id) == "owner"
    await people.people_owner_step_down(
        ctx(), people.PersonInput(tenant_id=tenant, person_id=state.owner_id)
    )
    assert role(state.owner_id) == "admin"
    with pytest.raises((ActionError, DomainError)):
        await people.people_owner_step_down(
            ctx(), people.PersonInput(tenant_id=tenant, person_id=admin)
        )
    assert role(admin) == "owner"
