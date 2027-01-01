"""A row that says nothing is left on a bill (money/book.py): which of them close an entry."""

from __future__ import annotations

from ac_platform.lead_desk.money import book
from ac_platform.lead_desk.money.sheet import Line


def row(at: int, amount: int, ref: str | None = "12", **more: str | None) -> Line:
    skip = None if amount else "nothing"
    return Line(at, name="Joshi Dairy", amount=amount, ref=ref, skip=skip, **more)  # type: ignore[arg-type]


def test_a_bill_with_nothing_left_is_told_by_its_number() -> None:
    assert book._nothing_left([row(2, 0), row(3, 0, None), row(4, 500, "13")]) == {2}


def test_another_row_of_the_bill_goes_first() -> None:
    assert book._nothing_left([row(2, 0, "A-1"), row(3, 500, "a-1")]) == set()
    # Also one that nobody can read, or without the number the other has.
    unread = row(3, 0)
    unread.skip, unread.fault = None, "Amount not read: soon"
    assert book._nothing_left([row(2, 0), unread]) == set()
    assert book._nothing_left([row(2, 0, phone="+919811100001"), row(3, 500)]) == set()


def test_another_customers_bill_of_that_number_is_theirs() -> None:
    other = row(3, 500)
    other.name = "Kiran Stores"
    assert book._nothing_left([row(2, 0), other]) == {2}


def test_an_entry_is_a_lists_to_open_only_while_nobody_touched_it() -> None:
    at = "2026-12-20T10:00:00+00:00"
    was = {"at": at, "nothing": "off", "now": [500, None]}
    assert book._by_a_list({"amount": 500, "off_at": at, "was": was}, 0)
    assert not book._by_a_list(
        {"amount": 500, "off_at": "2026-12-21T10:00:00+00:00", "was": was}, 0
    )
    assert not book._by_a_list({"amount": 500, "was": was}, 0)
    less = {"at": at, "nothing": "less", "now": [200, None]}
    assert book._by_a_list({"amount": 200, "was": less}, 200)
    assert not book._by_a_list({"amount": 200, "was": less}, 0)
    assert not book._by_a_list({"amount": 200, "was": {"at": at, "now": [200, None]}}, 200)
