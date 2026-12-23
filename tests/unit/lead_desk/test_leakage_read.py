"""Reading a thousand leads' histories for the leakage report: what one bad line may cost."""

from __future__ import annotations

import json
import logging
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest

from ac_platform.lead_desk.leakage import read
from ac_platform.lead_desk.leakage.story import Beside, LeadRow

ASKED = datetime(2026, 12, 1, 5, 0, tzinfo=UTC)
SELLER = UUID(int=7)


def lead(number: int) -> LeadRow:
    return LeadRow(
        id=UUID(int=number),
        stage="new",
        owner_person_id=SELLER,
        source="webhook",
        source_label="Website · main form",
        created_at=ASKED,
        received_at=None,
        stage_at=None,
        updated_at=ASKED,
        assigned_at=ASKED,
        outcome_reason=None,
        interest=None,
        last_submission_id=None,
    )


def lines(*told: tuple[str, str, dict[str, Any]]) -> str:
    return json.dumps(
        [
            [str(uuid4()), kind, str(SELLER), at, data]
            for kind, at, data in (("captured", ASKED.isoformat(), {"source": "webhook"}), *told)
        ]
    )


def test_a_line_nobody_can_read_leaves_only_its_own_lead_out(
    caplog: pytest.LogCaptureFixture,
) -> None:
    called = (ASKED + timedelta(minutes=20)).isoformat()
    talk = {"via": "phone", "direction": "outgoing", "duration_seconds": 90, "connected": True}
    good = lines(("call", called, talk))
    with caplog.at_level(logging.ERROR):
        told = read._tell(
            [lead(1), lead(2), lead(3)],
            [
                (UUID(int=1), good),
                (UUID(int=2), lines(("call", "last Tuesday", talk))),
                (UUID(int=3), good),
            ],
            Beside(),
        )
    assert [path.lead_id for path in told.paths] == [UUID(int=1), UUID(int=3)]
    assert all(len(path.calls) == 1 for path in told.paths)
    # Which one it was is in the log, its words are not.
    assert [getattr(line, "lead", None) for line in caplog.records] == [UUID(int=2)]
    assert str(UUID(int=2)) in caplog.records[0].getMessage()
    assert "last Tuesday" not in caplog.text


@pytest.mark.parametrize(
    ("said", "price"),
    [
        ({"upper": 40_000, "lower": 35_000}, 40_000),
        ({"upper": None, "lower": "35000.50"}, 35_000),
        ({"upper": 40_000, "currency_code": "USD"}, None),
        ({"upper": "about forty"}, None),
        ({"upper": 0}, None),
        ({"upper": "1e400", "lower": 35_000}, 35_000),
        ({"upper": "Infinity"}, None),
        ({"upper": "NaN"}, None),
    ],
)
def test_a_price_is_whole_rupees_somebody_could_ask(
    said: dict[str, Any], price: int | None
) -> None:
    assert read.rupees(said) == price
