"""An API key or connected app works with the role its person holds right now (22 Dec 2026).

The role is read from the live membership on every request: an organisation's key or own app
reaches the whole organisation while its person runs it, acts as that person with any other
role, and stops when they leave. Fictional SQLite rows; the HTTP proof is
tests/database/test_integrations_role_of_today_postgresql.py.
"""

from __future__ import annotations

from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest

from ac_platform.integrations.api_http import ApiError, Caller, caller_for
from ac_platform.integrations.keys import KeyContext
from tests.unit.organisations import test_service
from tests.unit.organisations.test_service import create_org

# The SQLite organisation fixture of test_service, shared here.
state = test_service.state
KEY, APP = "sxk_test_abcd", "app sxc_company_fixture"


def _key(tenant_id: UUID, person_id: UUID, prefix: str) -> KeyContext:
    return KeyContext(
        key_id=uuid4(),
        tenant_id=tenant_id,
        scopes=frozenset({"leads:read", "leads:write"}),
        prefix=prefix,
        acting_person_id=person_id,
    )


async def _caller(state: SimpleNamespace, key: KeyContext, *, personal: bool = False) -> Caller:
    settings = SimpleNamespace(
        public_learner_tenant_id=state.public_id, operations_tenant_id=state.operations_id
    )
    return await caller_for(state.adapter, key, personal=personal, settings=settings)


@pytest.mark.asyncio
@pytest.mark.parametrize("prefix", [KEY, APP])
async def test_a_key_and_the_companys_app_follow_every_role_change(state, prefix):
    org = await create_org(state)
    key = _key(org.tenant_id, state.worker_id, prefix)
    await state.service.add_member(org.tenant_id, state.worker_id, "admin", uuid4())
    caller = await _caller(state, key)
    assert (caller.reach, caller.role, caller.desk_role) == ("organisation", "admin", "admin")
    assert caller.sees_team

    # Each role counts from the very next request, down and back up again.
    for role, team in (
        ("manager", True),
        ("member", False),
        ("viewer", True),
        ("finance", False),
    ):
        await state.service.change_member_role(
            org.tenant_id, state.worker_id, role, uuid4(), actor_person_id=state.owner_id
        )
        caller = await _caller(state, key)
        assert (caller.reach, caller.role, caller.desk_role) == ("person", role, role)
        assert caller.sees_team is team
    await state.service.change_member_role(
        org.tenant_id, state.worker_id, "admin", uuid4(), actor_person_id=state.owner_id
    )
    assert (await _caller(state, key)).reach == "organisation"

    # Ownership moves: the new owner's key is the owner's, the former owner's an admin's.
    await state.service.transfer_ownership(
        org.tenant_id, state.worker_id, uuid4(), actor_person_id=state.owner_id
    )
    assert (await _caller(state, key)).role == "owner"
    former = await _caller(state, _key(org.tenant_id, state.owner_id, prefix))
    assert (former.reach, former.role) == ("organisation", "admin")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("prefix", "words"), [(KEY, "Ask an owner or admin for a new key"), (APP, "connect it again")]
)
async def test_it_stops_when_its_person_leaves_and_follows_the_role_they_return_with(
    state, prefix, words
):
    org = await create_org(state)
    key = _key(org.tenant_id, state.worker_id, prefix)
    await state.service.add_member(org.tenant_id, state.worker_id, "admin", uuid4())
    await state.service.remove_member(
        org.tenant_id, state.worker_id, uuid4(), actor_person_id=state.owner_id
    )
    with pytest.raises(ApiError) as ended:
        await _caller(state, key)
    assert (ended.value.status, ended.value.code) == (403, "access_ended")
    assert words in ended.value.message
    await state.service.add_member(org.tenant_id, state.worker_id, "member", uuid4())
    caller = await _caller(state, key)
    assert (caller.reach, caller.role) == ("person", "member")


@pytest.mark.asyncio
async def test_a_platform_app_acts_as_its_person_whatever_their_role(state):
    org = await create_org(state)
    app = _key(org.tenant_id, state.owner_id, "app sxc_platform_fixture")
    caller = await _caller(state, app, personal=True)
    assert (caller.reach, caller.role) == ("person", "owner")
    personal = await _caller(
        state, _key(state.public_id, state.worker_id, "app sxc_platform_fixture"), personal=True
    )
    assert personal.personal_workspace and personal.role is None
    with pytest.raises(ApiError, match="access_ended"):
        await _caller(state, _key(org.tenant_id, state.worker_id, app.prefix), personal=True)
