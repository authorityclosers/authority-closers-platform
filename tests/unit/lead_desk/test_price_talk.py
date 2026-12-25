"""A price that came up with a lead: what an answer may say, what stands, what never counts."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from pydantic import ValidationError

from ac_platform.lead_desk import price_talk
from ac_platform.lead_desk.contracts import (
    DEAL_AMOUNT_MAX,
    Disposition,
    LeadEventView,
    PriceCommand,
    PriceSaid,
    PriceView,
)
from ac_platform.lead_desk.journey.transitions import UNDONE_RESULT
from ac_platform.lead_desk.models import LeadEvent

AT = datetime(2026, 12, 24, 10, 0, tzinfo=UTC)


def event(kind: str, minute: int, **data: Any) -> LeadEvent:
    return LeadEvent(id=uuid4(), kind=kind, data=data, created_at=AT + timedelta(minutes=minute))


def test_an_answer_says_no_a_budget_or_a_quote() -> None:
    assert price_talk.stored(PriceSaid(said="none")) == {"said": "none"}
    assert price_talk.stored(PriceSaid(said="quoted", amount=250_000)) == {
        "said": "quoted",
        "amount": 250_000,
    }
    assert price_talk.stored(PriceSaid(said="budget", words=" 2 to 3 lakh ")) == {
        "said": "budget",
        "words": "2 to 3 lakh",
    }
    # They said a budget and the seller skipped the amount: still an answer.
    assert price_talk.stored(PriceSaid(said="budget")) == {"said": "budget"}


@pytest.mark.parametrize(
    "body",
    [
        {"said": "none", "amount": 5},
        {"said": "none", "words": "5 lakh"},
        {"said": "won", "amount": 5},
        {"said": "removed"},
        {"said": "quoted", "amount": 0},
        {"said": "quoted", "amount": -5},
        {"said": "quoted", "amount": DEAL_AMOUNT_MAX + 1},
        {"said": "quoted", "amount": 5, "words": "5"},
        {"said": "quoted", "words": "x" * 41},
        {"said": "quoted", "amount": 5, "currency": "USD"},
    ],
)
def test_an_answer_that_makes_no_sense_is_refused(body: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        PriceSaid.model_validate(body)


def test_a_later_change_needs_its_amount_and_a_removal_has_none() -> None:
    key = uuid4()
    PriceCommand(command_id=key, said="quoted", amount=5)
    PriceCommand(command_id=key, said="budget", words="around 5")
    PriceCommand(command_id=key, said="removed")
    for body in ({"said": "quoted"}, {"said": "removed", "amount": 5}, {"said": "none"}):
        with pytest.raises(ValidationError):
            PriceCommand.model_validate({"command_id": key, **body})


def test_the_answer_without_a_price_is_as_it_was() -> None:
    answer = Disposition(command_id=uuid4(), expected_revision=1, connected=True)
    assert answer.price is None


def test_the_newest_price_stands_past_no_and_past_an_undone_answer() -> None:
    quoted = event("result", 1, price={"said": "quoted", "amount": 200_000})
    assert price_talk.standing([quoted]) is quoted
    # No price in the next call: the quote still stands.
    said_no = event("result", 2, price={"said": "none"})
    assert price_talk.standing([said_no, quoted]) is quoted
    # They said a budget, its amount skipped: nothing new to show.
    skipped = event("result", 2, price={"said": "budget"})
    assert price_talk.standing([skipped, quoted]) is quoted
    assert price_talk.standing([skipped]) is None
    budget = event("result", 3, price={"said": "budget", "amount": 150_000})
    assert price_talk.standing([budget, said_no, quoted]) is budget
    undo = event("edited", 4, **{UNDONE_RESULT: str(budget.id)})
    assert price_talk.standing([undo, budget, said_no, quoted]) is quoted
    fixed = event("edited", 5, price={"said": "quoted", "amount": 180_000})
    assert price_talk.standing([fixed, undo, budget, said_no, quoted]) is fixed
    off = event("edited", 6, price={"said": "removed"})
    assert price_talk.standing([off, fixed, undo, budget, said_no, quoted]) is None
    # Quoted again after it was taken off.
    again = event("result", 7, price={"said": "quoted", "amount": 190_000})
    assert price_talk.standing([again, off, fixed]) is again
    assert price_talk.standing([]) is None


@pytest.mark.parametrize(
    "data",
    [
        {},
        None,
        {"price": "250000"},
        {"price": {"said": "won", "amount": 5}},
        {"price": {"amount": 5}},
    ],
)
def test_what_is_not_a_price_reads_as_none(data: Any) -> None:
    assert price_talk.read(data) is None


def test_an_amount_that_is_no_amount_is_left_out() -> None:
    for amount in (True, 0, "5", 2.5, DEAL_AMOUNT_MAX + 1):
        found = price_talk.read({"price": {"said": "quoted", "amount": amount}})
        assert found == PriceView(said="quoted")


def test_a_history_line_without_a_price_is_what_it_was() -> None:
    line = LeadEventView(kind="note", at=AT, actor_name=None).model_dump()
    assert "price" not in line
    priced = LeadEventView(
        kind="result", at=AT, actor_name=None, price=PriceView(said="quoted", amount=5)
    )
    assert priced.model_dump()["price"] == {"said": "quoted", "amount": 5, "words": None}


def test_no_count_of_money_reads_it() -> None:
    """Won revenue, targets and lost money come from their own amounts, never from talk."""
    desk = Path(price_talk.__file__).parent
    for name in ("revenue.py", "revenue_push.py", "reports.py", "leakage/read.py"):
        source = (desk / name).read_text(encoding="utf-8")
        assert "price_talk" not in source and '"price", "said"' not in source, name
