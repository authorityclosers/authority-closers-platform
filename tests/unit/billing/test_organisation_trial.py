"""Organisation eligibility consumes only the canonical FIFO trial allocations."""

from uuid import uuid4

import pytest

from ac_platform.billing.ledger import BillingLedger
from ac_platform.billing.models import OrganisationTrialClaim
from tests.unit.billing.test_ledger import T0, day, usage, write_lot
from tests.unit.billing.test_ledger import state as state  # noqa: F401


@pytest.mark.parametrize("charged,consumed", [(None, True), (0, False), (60, True)])
async def test_pending_success_and_no_work_trial_consumption(state, charged, consumed):
    claim = OrganisationTrialClaim(
        creator_person_id=state.person,
        tenant_id=state.tenant,
        creation_command_id=uuid4(),
        policy="organisation-v1",
        created_at=T0,
    )
    state.db.add(claim)
    state.db.flush()
    usage(state, 60, at=T0, charged=charged)
    ledger = BillingLedger(state.async_db, trial_enabled=False)
    assert await ledger.consumed_organisation_trial(person_id=state.person, now=day(1)) is consumed
    view = await ledger.project_organisation(tenant_id=state.tenant, now=day(1))
    assert view.available_seconds == 10800 - (60 if consumed else 0)
    assert await ledger.consumed_organisation_trial(person_id=uuid4(), now=day(1)) is False


async def test_paid_only_use_does_not_disqualify_and_trace_matches_first_out(state):
    claim = OrganisationTrialClaim(
        creator_person_id=state.person,
        tenant_id=state.tenant,
        creation_command_id=uuid4(),
        policy="organisation-v1",
        created_at=T0,
    )
    state.db.add(claim)
    account = await state.ledger.organisation_account(tenant_id=state.tenant, create=True)
    # Earlier-expiring paid lot is consumed before the 15-day trial.
    await write_lot(
        state,
        account=account,
        kind="period_grant",
        seconds=300,
        valid_from=T0,
        expires_at=day(2),
        source_ref="test:paid-first",
        actor_type="system",
        plan_key="organisation",
    )
    first = usage(state, 300, at=T0, charged=300)
    ledger = BillingLedger(state.async_db, trial_enabled=False)
    assert not await ledger.consumed_organisation_trial(person_id=state.person, now=day(1))
    view = await ledger.project_organisation(tenant_id=state.tenant, now=day(1))
    assert all(a.lot_id != "trial" for a in view.projection.allocations if a.use_id == str(first))
    usage(state, 1, at=day(1), charged=1)
    assert await ledger.consumed_organisation_trial(person_id=state.person, now=day(1))


@pytest.mark.parametrize("action", ["update", "delete"])
async def test_runtime_orm_cannot_reset_creator_eligibility(state, action):
    from ac_platform.billing.models import OrganisationTrialHistoryError

    claim = OrganisationTrialClaim(
        creator_person_id=state.person,
        tenant_id=state.tenant,
        creation_command_id=uuid4(),
        policy="organisation-v1",
        created_at=T0,
    )
    state.db.add(claim)
    state.db.flush()
    with pytest.raises(OrganisationTrialHistoryError, match="immutable"), state.db.begin_nested():
        if action == "update":
            claim.created_at = day(1)
        else:
            state.db.delete(claim)
        state.db.flush()
    assert state.db.get(OrganisationTrialClaim, state.person).tenant_id == state.tenant
