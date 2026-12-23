"""Pages and the billing ledger read a minute account's seconds straight from its record,
and get exactly what the whole account counts. Made-up records only."""

import json
from copy import deepcopy
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import UUID

import pytest

from ac_platform.billing.ledger import BillingLedger
from ac_platform.conversation_intelligence.acquisition_usage import existing_account_usage
from ac_platform.conversation_intelligence.entitlements import (
    MinuteAccount,
    MinuteGrant,
    NoChargeReceipt,
    Reservation,
    SettlementReceipt,
    read_minutes,
)
from tests.unit.conversation_intelligence.test_customer_terminal_receipt import receipt, uid
from tests.unit.conversation_intelligence.test_customer_terminal_snapshot import STATES
from tests.unit.conversation_intelligence.test_entitlements import permission, quote

PERSON = uid(9)


def step(index: int) -> Reservation:
    """One made-up step: every state in turn, every fifth one a call that failed."""
    state = STATES[index % len(STATES)]
    source, seconds = receipt().source, 60 + index * 37 % 5_000
    quoted = quote(
        quote_id=f"quote-{index}",
        source=source,
        account_id=PERSON,
        entitlement_seconds=seconds,
        created_at_epoch=1_790_000_000 + index,
        expires_at_epoch=1_800_000_000 + index,
    )
    identity = (f"step-{index}", quoted.fingerprint, "fixture", f"attempt-{index}")
    facts = {} if state in {"reserved", "released_before_dispatch"} else {"attempt_id": identity[3]}
    if state == "uncertain":
        facts["uncertainty_ref"] = "seen"
    elif state.startswith("released"):
        facts["release_reason_ref"] = "not-needed"
        if state == "released_after_dispatch":
            outcome = "confirmed_not_executed_or_charged"
            facts["no_charge_receipt"] = NoChargeReceipt(*identity, "confirmation", outcome)
    elif state in {"settled", "reconciliation_required"}:
        # An amount over the quote stays held, with more seconds than quoted or with fewer.
        over = state == "reconciliation_required"
        actual = seconds + index % 90 - 45 if over else max(0, seconds - index % 50)
        facts["settlement"] = SettlementReceipt(*identity, actual, 2_501 if over else 9, "usage")
    if index % 5 == 0:
        facts["customer_terminal_failure"] = receipt()
    return Reservation(
        identity[0],
        quoted,
        permission(quoted),
        "released" if "released" in state else state,
        **facts,
    )


def record(count: int) -> dict:
    tenant = receipt().source.tenant_id
    grants = (MinuteGrant(tenant, PERSON, "grant-a", 9_000, "explicit-grant", "admin", "pilot"),)
    account = MinuteAccount(
        tenant, PERSON, grants=grants, reservations=tuple(map(step, range(count)))
    )
    return json.loads(json.dumps(account.as_dict()))


def counted(snapshot: dict) -> list[tuple[str, int, int, str]]:
    return [
        (item.reservation_id, item.quote.created_at_epoch, item.committed_seconds, item.state)
        for item in MinuteAccount.from_dict(snapshot).reservations
    ]


@pytest.fixture
def no_steps_built(monkeypatch):
    """From here on, building a step out of the record fails the test."""

    def arm() -> None:
        def refuse(_value):
            raise AssertionError("a step was built")

        monkeypatch.setattr(Reservation, "from_dict", refuse)

    return arm


def test_ten_thousand_steps_read_the_same_seconds_as_the_whole_account(no_steps_built) -> None:
    snapshot = record(10_000)
    whole, expected = MinuteAccount.from_dict(snapshot), counted(snapshot)
    assert {state for *_, state in expected} == {
        "reserved",
        "in_flight",
        "uncertain",
        "settled",
        "released",
        "reconciliation_required",
    }
    no_steps_built()
    reading = read_minutes(snapshot)
    assert list(reading.uses) == expected
    assert sum(use.seconds for use in reading.uses) == sum(seconds for *_, seconds, _ in expected)
    assert sum(use.seconds for use in reading.uses) == 9_000 - whole.available_seconds
    assert (reading.tenant_id, reading.account_id, reading.grants) == (
        whole.tenant_id,
        whole.account_id,
        whole.grants,
    )


@pytest.mark.asyncio
async def test_a_persons_calls_and_minutes_come_straight_from_the_record(no_steps_built) -> None:
    snapshot = record(70)
    expected = counted(snapshot)
    owner = {"tenant_id": UUID(snapshot["tenant_id"]), "person_id": UUID(PERSON)}

    class Database:
        async def scalar(self, _statement):
            return SimpleNamespace(snapshot=snapshot)

        async def execute(self, _statement):
            return []

    no_steps_built()
    ledger = BillingLedger(Database(), operations_tenant_id=UUID(uid(99)))
    uses = await ledger.person_uses(**owner)
    assert [(use.use_id, use.at, use.seconds, use.pending) for use in uses] == [
        (
            f"legacy:{identifier}",
            datetime.fromtimestamp(created, UTC),
            seconds,
            state in {"reserved", "in_flight", "uncertain"},
        )
        for identifier, created, seconds, state in expected
    ]
    assert await ledger.legacy_grants(**owner) == []
    usage = await existing_account_usage(Database(), **owner, operations_tenant_id=None)
    assert usage == (sum(seconds for *_, seconds, _ in expected), 0)


def _set(path: str, value):
    def change(snapshot: dict) -> None:
        *parents, last = path.split(".")
        target = snapshot
        for name in parents:
            target = target[int(name) if name.isdigit() else name]
        target[last] = value

    return change


@pytest.mark.parametrize(
    "change",
    [
        _set("reservations.0.quote.entitlement_seconds", 60.0),
        _set("reservations.0.quote.entitlement_seconds", -1),
        _set("reservations.0.state", "paused"),
        _set("reservations.0.quote.account_id", uid(8)),
        _set("reservations.0.quote.source.tenant_id", uid(8)),
        _set("reservations.0.reservation_id", ""),
        _set("reservations.1.reservation_id", "step-0"),
        _set("reservations.3.settlement", None),
        _set("reservations.3.settlement.actual_seconds", "60"),
        _set("reservations", {}),
        _set("grants", None),
        _set("schema", "another/1"),
    ],
)
def test_a_record_that_is_not_whole_is_refused_as_before(change) -> None:
    snapshot = record(len(STATES))
    assert list(read_minutes(deepcopy(snapshot)).uses) == counted(snapshot)
    change(snapshot)
    with pytest.raises(ValueError):
        MinuteAccount.from_dict(snapshot)
    with pytest.raises(ValueError):
        read_minutes(snapshot)
