"""What was given back by hand beside what Razorpay told, over one sale: what is surely the same
money, what a person is asked about, and how much counts until then. Rupees in, no database."""

from __future__ import annotations

from datetime import UTC, datetime

import pytest

from ac_platform.lead_desk.money.amounts import PAISE
from ac_platform.lead_desk.razorpay import twice
from ac_platform.lead_desk.razorpay.twice import CameBack, Told

AT = datetime(2026, 12, 26, 20, 0, tzinfo=UTC)

Said = tuple[float, bool | None]  # rupees, and what a person said of it


def laid(
    hands: list[tuple[int, set[int]]], told: list[Said]
) -> tuple[list[tuple[float, bool]], list[float]]:
    """``hands``: rupees, and which of the told ones came before it. Of each told one: how much
    of it was written by hand, and whether that is sure; then those a person is asked about."""
    lines = [
        twice._Line(str(at), rupees * PAISE, rupees * PAISE, frozenset(str(one) for one in known))
        for at, (rupees, known) in enumerate(hands)
    ]
    refunds = [
        twice._Refund(str(at), {}, round(rupees * PAISE), f"{at:04d}", same)
        for at, (rupees, same) in enumerate(told)
    ]
    twice.reckon(refunds, lines)
    parts = [(one.part / PAISE, one.sure) for one in refunds]
    return parts, [one.amount / PAISE for one in refunds if one.of]


def test_parts_that_make_it_up_are_the_same_money() -> None:
    none: set[int] = set()
    assert laid([(6000, none)], [(4975, None)]) == ([(4975, False)], [4975])
    assert laid([(6000, none)], [(4975, None), (1025, None)]) == ([(4975, True), (1025, True)], [])
    # Rupees by hand, paise by Razorpay.
    assert laid([(3000, none)], [(1500.4, None), (1499.7, None)])[1] == []
    # Two by hand, paid out as one.
    assert laid([(1000, none), (500, none)], [(1500, None)]) == ([(1500, True)], [])
    # What is over after that is other money, and nobody is asked.
    assert laid([(1000, none)], [(1000, None), (300, None)]) == ([(1000, True), (0, False)], [])


def test_what_nobody_can_know_is_asked_and_the_smaller_sum_counts() -> None:
    none: set[int] = set()
    hands = [(333, none), (1435, none)]
    assert laid(hands, [(742, None)]) == ([(742, False)], [742])
    assert laid(hands, [(742, False)]) == ([(0, False)], [])
    assert laid(hands, [(742, True)]) == ([(742, True)], [])
    # Both are told as well: the first one can only be a third.
    parts, asks = laid(hands, [(742, None), (333, None), (1435, None)])
    assert (parts, asks) == ([(0, False), (333, True), (1435, True)], [])
    # More than was written: only what is over counts.
    assert laid([(1000, none)], [(2500, None)]) == ([(1000, False)], [2500])


def test_what_was_told_before_is_other_money() -> None:
    assert laid([(1000, {0})], [(1000, None)]) == ([(0, False)], [])
    assert laid([(1000, {0})], [(1000, None), (1000, None)]) == ([(0, False), (1000, True)], [])


def test_the_question_names_each_amount() -> None:
    three = [Told("rfnd_1", 1000, None), Told("rfnd_2", 742.5, None), Told("rfnd_3", 500, AT)]
    assert str(CameBack(three)) == (
        "₹1,000, ₹742.50 and ₹500 already came back through Razorpay, last on 27 Dec. "
        "Is this another one?"
    )


@pytest.mark.parametrize("run", ["now", "before"])
def test_a_question_goes_with_its_sale(run: str) -> None:
    pay = {
        "refunds": {"rfnd_1": 74_250},
        "told": {"rfnd_1": AT.isoformat()},
        "asks": {"rfnd_1": {"of": 176_800, "run": "now"}},
    }
    lead = {"_links": [{"id": "plink_1", "amount": 4975, "pays": {"pay_1": pay}}]}
    asked = twice.questions((lead,), run)
    assert [(one.amount, one.written) for one in asked] == ([(742.5, 1768)] if run == "now" else [])


def test_no_more_goes_back_than_the_payment_brought() -> None:
    pay = {
        "in": 4975 * PAISE,
        "refunds": {"b": 3975 * PAISE, "a": 1000 * PAISE, "c": 3975 * PAISE, "d": 0},
        "told": {"a": "1", "b": "2", "c": "3", "d": "4"},
    }
    assert list(twice._went(pay)) == [("a", 1000 * PAISE, "1"), ("b", 3975 * PAISE, "2")]
    twice.heard(pay, {"e": 500 * PAISE}, AT)
    assert pay["back"] == pay["counted"] == 4975 * PAISE
