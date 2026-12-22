"""How a connected sheet's rows are told apart and remembered (lead_desk/sheet_rows.py)."""

from __future__ import annotations

from ac_platform.lead_desk import sheet_rows
from ac_platform.lead_desk.capture import MAX_ROWS, read_csv

NOW = 1_800_000_000


def _who(**row: str) -> str | None:
    return sheet_rows.person(row, "91")


def test_a_row_is_its_person_whatever_else_it_says() -> None:
    first = _who(name="Fictional One", phone="98000 00001", city="Pune")
    assert first == _who(name="F. One", phone="+91 9800000001", status="called")
    assert first != _who(name="Fictional One", phone="98000 00002", city="Pune")
    assert _who(name="A", email="One@Example.test") == _who(email="one@example.test")
    assert _who(name="Only Name", city="Pune") != _who(name="Only Name", city="Nashik")
    assert _who(status="called") is None


def test_rows_are_counted_per_person_and_kept_for_two_days_after_they_leave() -> None:
    handled = sheet_rows.Handled.of({}, NOW)
    assert not handled.known
    for who in ("a", "b", "a"):
        assert not handled.seen(who)
        handled.done(who)
    config = handled.config(NOW)
    assert config == {"rows": {"a": 2, "b": 1}, "rows_gone": {}}

    # "b" leaves the sheet, "a" keeps one of two rows: both are remembered as gone for now.
    later = sheet_rows.Handled.of(config, NOW + 600)
    assert later.known and later.seen("a")
    config = later.config(NOW + 600)
    assert config == {"rows": {"a": 1}, "rows_gone": {"a": [2, NOW + 600], "b": [1, NOW + 600]}}
    back = sheet_rows.Handled.of(config, NOW + 1200)
    assert [back.seen(who) for who in ("a", "a", "b", "a")] == [True, True, True, False]

    # Two days on, a row put in again is a new enquiry.
    much_later = sheet_rows.Handled.of(config, NOW + 600 + sheet_rows.KEEP_GONE)
    assert [much_later.seen(who) for who in ("a", "a", "b")] == [True, False, False]


def test_a_row_left_for_the_next_pass_is_not_remembered() -> None:
    handled = sheet_rows.Handled.of({}, NOW)
    assert not handled.seen("a")
    handled.done("a")
    assert not handled.seen("b")  # met, but this pass was full
    assert handled.config(NOW) == {"rows": {"a": 1}, "rows_gone": {}}


def test_a_sheet_is_read_far_past_a_files_limit_and_says_when_it_was_cut() -> None:
    data = "\n".join(["name,phone", *(f"F{n},98{n:08d}" for n in range(MAX_ROWS + 5))]).encode()
    assert len(read_csv(data).rows) == MAX_ROWS and read_csv(data).truncated
    long = read_csv(data, sheet_rows.SHEET_ROWS)
    assert len(long.rows) == MAX_ROWS + 5 and not long.truncated
