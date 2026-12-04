from datetime import UTC, date, datetime
from uuid import uuid4

import pytest
from pydantic import ValidationError

from ac_platform.lead_desk import allocation, distribute, leave, routing
from ac_platform.lead_desk.models import LeadAvailability


@pytest.mark.parametrize(
    ("start", "end", "at", "expected"),
    [
        ("2026-12-04", None, "2026-12-03T18:29:59+00:00", "scheduled"),
        ("2026-12-04", None, "2026-12-03T18:30:00+00:00", "on_leave"),
        ("2026-12-04", "2026-12-04", "2026-12-04T18:29:59+00:00", "on_leave"),
        ("2026-12-04", "2026-12-04", "2026-12-04T18:30:00+00:00", "ended"),
        ("2026-12-04", None, "2028-02-29T12:00:00+00:00", "on_leave"),
    ],
)
def test_leave_uses_inclusive_india_dates(
    start: str, end: str | None, at: str, expected: str
) -> None:
    row = LeadAvailability(
        status="on_leave",
        starts_on=date.fromisoformat(start),
        ends_on=date.fromisoformat(end) if end else None,
    )
    assert leave.state(row, datetime.fromisoformat(at)) == expected
    assert leave.state(None, datetime.now(UTC)) == "available"
    row.status = "available"
    assert leave.state(row, datetime.fromisoformat(at)) == "available"


@pytest.mark.parametrize(
    "changes",
    [
        {"starts_on": None},
        {"ends_on": "2026-12-02"},
        {"starts_on": "2026-02-30"},
        {"reason": "x" * 201},
        {"status": "holiday"},
        {"unexpected": True},
        {"status": "available"},
        {"expected_revision": -1},
    ],
)
def test_invalid_leave_is_rejected(changes: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        leave.AvailabilityCommand.model_validate(
            {
                "command_id": str(uuid4()),
                "expected_revision": 0,
                "status": "on_leave",
                "starts_on": "2026-12-04",
                **changes,
            }
        )


def test_routing_allocation_and_every_distribution_rule_skip_leave() -> None:
    away, ready = uuid4(), uuid4()
    reps = [
        allocation.RepState(away, "Away", False, None, 0),
        allocation.RepState(ready, "Ready", True, None, 9),
    ]
    assert allocation.allocate(allocation.LeadFacts(previous_owner=away), reps).person_id == ready
    assert (
        routing.decide(
            routing.LeadFacts(),
            [routing.Rule((), (away, ready), every=True)],
            [
                routing.Seat(away, "Away", False, 0, None),
                routing.Seat(ready, "Ready", True, 9, None),
            ],
        ).person_id
        == ready
    )
    for rule in distribute.RULES:
        plan = distribute.distribute(
            [distribute.LeadSpot(uuid4(), "new", source="Portal", city="Pune")],
            [distribute.Seller(away, 0, None, available=False), distribute.Seller(ready, 9, None)],
            rule,
            groups={"Portal": [away, ready], "Pune": [away, ready]},
        )
        assert [move.to for move in plan.moves] == [ready]
    none = distribute.distribute(
        [distribute.LeadSpot(uuid4(), "new")],
        [distribute.Seller(away, 0, None, available=False)],
        "even",
    )
    assert none.moves == () and none.left == {"everyone_away": 1}
