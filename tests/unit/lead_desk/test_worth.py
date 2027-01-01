"""What one open lead may bring: one rule, and the first thing that is known counts."""

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest

from ac_platform.lead_desk import worth, worths
from ac_platform.lead_desk.one_sale import OneSale, one_sale
from ac_platform.lead_desk.worth import Book, Facts, Kind, Line, Worth

NOW = datetime(2026, 12, 1, 9, tzinfo=UTC)
PRICES = (Line(1, 300), Line(25, 240), Line(100, 200))
ONE = one_sale((40_000,) * 6, None, earns="all")
APART = one_sale((300,) * 9 + (4_900, 20_000), None, earns="all")
NOT_KNOWN = OneSale(None, None, 0, True)
EVERYTHING = Facts(quoted=9_000, quoted_at=NOW, filed=7_000, pieces=50, asked=30)
KIND = Kind("notebook", "main", "inbound")


@pytest.mark.parametrize(
    ("pieces", "each"), [(1, 300), (24, 300), (25, 240), (99, 240), (100, 200), (5_000, 200)]
)
def test_the_price_for_so_many(pieces: int, each: int) -> None:
    assert worth.each_of(PRICES, pieces) == each


def test_a_list_that_begins_later_counts_from_its_first_line() -> None:
    assert worth.each_of((Line(10, 90), Line(50, 70)), 3) == 90


def test_the_first_thing_that_is_known_counts() -> None:
    book = Book(APART, PRICES, "all", {("product", "notebook"): 1_200})
    assert book.worth(Facts(put=500, put_at=NOW, asked=30)) == Worth(500, "set")
    assert book.worth(EVERYTHING) == Worth(9_000, "quoted")
    assert book.worth(Facts(filed=7_000, pieces=50)) == Worth(7_000, "file")
    assert book.worth(Facts(pieces=50, asked=30)) == Worth(12_000, "pieces", 50, "person", 240)
    assert book.worth(Facts(asked=30), KIND) == Worth(7_200, "pieces", 30, "form", 240)
    assert book.worth(worth.NOTHING, KIND) == Worth(1_200, "kind")
    assert book.worth(worth.NOTHING) == Worth(300, "usual")
    assert Book(NOT_KNOWN).worth(worth.NOTHING, KIND) == Worth(None, None)


def test_the_newer_of_an_amount_put_on_it_and_a_quote_counts() -> None:
    book = Book(APART, PRICES, "all")
    later = NOW + timedelta(hours=1)
    assert book.worth(Facts(put=500, put_at=NOW, quoted=900, quoted_at=later)).amount == 900
    assert book.worth(Facts(put=500, put_at=later, quoted=900, quoted_at=NOW)).amount == 500


@pytest.mark.parametrize("usual", [ONE, one_sale((), 45_000, earns=None)])
def test_where_one_price_is_enough_nothing_else_is_read(usual: OneSale) -> None:
    book = Book(usual, (), "all")
    assert book.one_price
    assert book.own(EVERYTHING) is None
    assert book.worth(EVERYTHING, KIND) == Worth(usual.amount, "usual")
    # Only an amount somebody put on the lead to say so.
    assert book.worth(Facts(put=500, put_at=NOW, quoted=9_000, quoted_at=NOW)).amount == 500


def test_a_number_a_person_says_after_a_quote_counts() -> None:
    book = Book(APART, PRICES, "all")
    later = NOW + timedelta(hours=1)
    asked = Facts(quoted=9_000, quoted_at=NOW, stated=4_500, pieces=30, pieces_at=later)
    assert book.worth(asked) == Worth(7_200, "pieces", 30, "person", 240)
    assert book.worth(Facts(stated=4_500, pieces=30, pieces_at=NOW)).by == "pieces"
    before = Facts(quoted=9_000, quoted_at=later, pieces=30, pieces_at=NOW)
    assert book.worth(before) == Worth(9_000, "quoted")


def test_a_quote_is_never_what_a_broker_earns() -> None:
    book = Book(one_sale((), 160_000, earns="part"), PRICES, "part")
    assert book.worth(Facts(quoted=8_000_000, quoted_at=NOW, filed=8_000_000)).amount == 160_000


def test_a_form_far_past_the_list_waits_for_a_person() -> None:
    book = Book(APART, PRICES, "all")
    assert book.worth(Facts(asked=1_000)).amount == 200_000
    assert book.worth(Facts(asked=98_765)) == Worth(300, "usual")
    assert book.worth(Facts(pieces=98_765)).amount == 98_765 * 200


def test_a_kind_of_sale_counts_from_five_and_by_its_nearest_name() -> None:
    cold = Kind(None, "main", "cold")
    kinds = worth.kinds_of([(KIND, 1_000)] * 5 + [(cold, 9_000)] * 4)
    assert kinds == {
        ("product", "notebook"): 1_000,
        ("side", "inbound"): 1_000,
    }
    # One list, one side, one product: the usual sale says it.
    assert worth.kinds_of([(KIND, 1_000)] * 9) == {}
    assert not worth.reads_kinds(ONE)
    assert worth.reads_kinds(APART)
    assert not worth.reads_kinds(one_sale((300, 20_000) * 6, 1_500, earns=None))


@pytest.mark.parametrize(
    ("payload", "pieces"),
    [
        ({"Quantity": "50"}, 50),
        ({"Qty needed": 25}, 25),
        ({"How many copies do you want?": "50 copies"}, 50),
        ({"how_many_do_you_need": "25 to 50"}, 25),
        ({"No. of pieces": "1,000+"}, 1_000),
        ({"field_data": [{"name": "quantity", "values": ["100"]}]}, 100),
        ({"Quantity": "₹500"}, None),
        ({"Quantity": "2 lakh"}, None),
        ({"Quantity": "25-30"}, 25),
        ({"Quantity": "30 to 25"}, 25),
        ({"Quantity": 50.0}, 50),
        ({"Quantity": "-5"}, None),
        ({"Quantity": "2 dozen"}, None),
        ({"Quantity": "3 hundred"}, None),
        ({"Quantity": "5k"}, None),
        ({"Quantity": "500rs"}, None),
        ({"Quantity": "1000000"}, 1_000_000),
        ({"Quantity": "10000000"}, None),
        ({"Quantity": "not sure"}, None),
        ({"Quantity": 0}, None),
        ({"Minimum quantity": 10}, None),
        ({"How many employees do you want to train?": "40"}, None),
        ({"How many days do you need it for?": "3"}, None),
        ({"Budget": "50000", "Phone": "9000000001"}, None),
        (None, None),
    ],
)
def test_how_many_a_form_says(payload: Any, pieces: int | None) -> None:
    assert worth.pieces_of(payload) == pieces


@pytest.mark.parametrize(
    ("payload", "amount"),
    [
        ({"Expected amount": "12,500"}, 12_500),
        ({"Deal value": "₹1.5 lakh"}, 150_000),
        ({"Order Value": 4_975}, 4_975),
        ({"Deal value": "50,000 to 1 lakh"}, None),
        ({"Deal value": "above 50,000"}, None),
        ({"Budget": "50000"}, None),
        ({"Deal value": "$500"}, None),
        ({"Deal value": "500 USD"}, None),
        ({"Deal value": "AED500"}, None),
        ({"Deal value": "-500"}, None),
        ({"Deal value": "0"}, None),
    ],
)
def test_what_a_file_says_it_may_bring(payload: Any, amount: int | None) -> None:
    assert worth.amount_of(payload) == amount


def test_a_column_that_says_what_it_may_bring_counts_at_every_company() -> None:
    assert worth.amount_of({"May bring": "12,500"}, stated=True) == 12_500
    assert worth.amount_of({"Deal value": "12,500"}, stated=True) is None
    assert Book(ONE, (), "all").worth(Facts(stated=500, filed=9_000)) == Worth(500, "file")
    quoted = Facts(stated=500, quoted=900, quoted_at=NOW)
    assert Book(APART, (), "all").worth(quoted) == Worth(900, "quoted")


def test_every_name_that_is_read_passes_the_sift() -> None:
    import re

    names = ("Quantity", "Qty", "No. of pieces", "How  many do you need", "Order-Value")
    for name in (*names, "May bring", "Expected amount", "Copies", "pcs", "Nos"):
        assert re.search(worth.SIFT, name, re.IGNORECASE), name


def test_a_price_list_reads_what_is_right_in_it() -> None:
    lines = [
        {"from": 25, "price": 240},
        {"from": 1, "price": 300},
        {"from": 1, "price": 999},
        {"from": 0, "price": 1},
        {"from": True, "price": 1},
        "junk",
    ]
    assert worth.prices_of({"revenue": {"prices": lines}}) == PRICES[:2]
    # What a broker sells for is not what he earns.
    assert worth.prices_of({"revenue": {"prices": lines}}, "part") == ()
    assert worth.prices_of({}) == worth.prices_of({"revenue": {"prices": None}}) == ()


def _told(*newest_first: dict[str, Any]) -> Facts:
    rows = [(uuid4(), data, NOW - timedelta(days=at)) for at, data in enumerate(newest_first)]
    return worths.told(rows)


def test_the_newest_line_of_the_history_stands() -> None:
    quote = {"price": {"said": "quoted", "amount": 900}}
    assert _told({"worth": {"amount": 500}}, {"worth": {"amount": 700}}).put == 500
    assert _told({"worth": {}}, {"worth": {"amount": 700}}).put is None
    assert _told({"worth": {"pieces": 50}}, {"worth": {"amount": 700}}).pieces == 50
    assert _told({"price": {"said": "budget", "amount": 5}}, quote).quoted == 900
    assert _told({"price": {"said": "removed"}}, quote).quoted is None
    assert _told({"worth": {"amount": True}}, {"note": "x"}) == Facts()


def test_products_somebody_wants_are_no_part_of_a_sale() -> None:
    """The sum of the products a lead wants is what a shop may sell; a broker's part of a sale
    is only what a person put there."""
    wants = {"sale": {"lines": [], "total": 1200}, "worth": {"amount": 1200}}
    rows = [(uuid4(), wants, NOW), (uuid4(), {"worth": {"amount": 700}}, NOW - timedelta(days=1))]
    assert worths.told(rows).put == 1200
    assert worths.told(rows, part=True).put == 700


def test_an_answer_that_was_undone_takes_its_quote_back() -> None:
    from ac_platform.lead_desk.journey.transitions import UNDONE_RESULT

    answer = UUID(int=7)
    rows = [
        (uuid4(), {UNDONE_RESULT: str(answer)}, NOW),
        (answer, {"price": {"said": "quoted", "amount": 900}}, NOW - timedelta(minutes=1)),
    ]
    assert worths.told(rows).quoted is None
