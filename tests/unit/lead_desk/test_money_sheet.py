"""An outstanding list as companies have it: Tally, a hand-made sheet, Hindi headings. The
names, numbers and amounts are made up."""

from datetime import UTC, date, datetime, timedelta

import pytest

from ac_platform.lead_desk.capture import read_csv
from ac_platform.lead_desk.money import sheet
from ac_platform.lead_desk.money.amounts import in_rupees, of_rupees, rupees
from ac_platform.lead_desk.money.book import paid_on, read, standing

NOW = datetime(2026, 12, 26, 6, 0, tzinfo=UTC)


def left(line: sheet.Line) -> int | float:
    """What is left to pay on it, in rupees."""
    return in_rupees(line.amount)


def lines(text: str, chosen: dict[str, str] | None = None) -> list[sheet.Line]:
    table = read_csv(text.encode(), find=sheet.headings)
    return sheet.lines(table, sheet.understand(table, chosen), country="91", now=NOW)


@pytest.mark.parametrize(
    ("cell", "rupees_"),
    [
        ("1,20,000.00", 120000),
        ("₹ 1,20,000", 120000),
        ("Rs. 5,000/-", 5000),
        ("12,000.00 Dr", 12000),
        ("12,000.00 Cr", -12000),
        ("(500)", -500),
        ("-500", -500),
        ("1.2 L", 120000),
        ("2 lakh", 200000),
        ("1.5 Cr", 15000000),
        ("50k", 50000),
        ("1.2E5", 120000),
        ("499.50", 499.5),
        ("1,180.499999999998", 1180.5),
        ("0.05", 0.05),
        ("0", 0),
        ("paid", None),
        ("12/11/2026", None),
        ("", None),
        ("9" * 30, None),
    ],
)
def test_an_amount_is_read_as_it_is_written(cell: str, rupees_: float | None) -> None:
    read_ = sheet.amount(cell)
    assert (read_ if read_ is None else in_rupees(read_)) == rupees_


def test_a_tally_list_with_its_title_total_and_days_late() -> None:
    found = lines(
        "Fictional Traders,,,,,\n"
        "Bills Receivable,,,,,\n"
        "1-Apr-2026 to 26-Dec-2026,,,,,\n"
        "Date,Ref. No.,Party's Name,Pending Amount,Due on,Overdue by days\n"
        '1-Nov-2026,INV-7,Joshi Dairy,"1,20,000.00 Dr",14-Dec-2026,12\n'
        "2-Nov-2026,INV-8,Kiran Stores,5000,,30\n"
        '3-Nov-2026,INV-9,Meera Sweets,"9,000.00 Cr",1-Dec-2026,\n'
        ",,Total,134000,,\n"
    )
    assert [(one.name, left(one), one.due, one.ref, one.skip) for one in found] == [
        ("Joshi Dairy", 120000, date(2026, 12, 14), "INV-7", None),
        ("Kiran Stores", 5000, None, "INV-8", None),
        ("Meera Sweets", 0, None, "INV-9", "nothing"),
        (None, 0, None, None, "total"),
    ]


def test_days_late_give_the_day_where_the_list_has_none() -> None:
    [one] = lines("Party,Outstanding,Overdue days\nJoshi Dairy,5000,12\n")
    assert one.due == date(2026, 12, 26) - timedelta(days=12)


@pytest.mark.parametrize(
    ("cells", "days"),
    [
        (("12", "-", "45"), 12),
        (("400 days", "3"), 400),
        (("12", "8500"), None),
        (("350.00",), None),
    ],
)
def test_overdue_alone_is_days_only_where_nothing_else_can_be_meant(
    cells: tuple[str, ...], days: int | None
) -> None:
    rows = "".join(f"Joshi {n},9000,{cell}\n" for n, cell in enumerate(cells))
    found = lines("Party,Outstanding,Overdue\n" + rows)
    assert [left(one) for one in found] == [9000] * len(cells)
    day = None if days is None else date(2026, 12, 26) - timedelta(days=days)
    assert (found[0].due, found[0].counted) == (day, days is not None)


def test_the_amount_is_never_the_days_late_too() -> None:
    [one] = lines("Party,Overdue\nJoshi Dairy,300\n", {"amount": "Overdue"})
    assert (left(one), one.due, one.counted) == (300, None, False)


def test_what_came_in_is_taken_off_a_whole_bill_but_never_off_a_balance() -> None:
    [bill] = lines("Name,Mobile,Bill Amount,Received\nAsha,9811100011,10000,4000\n")
    assert (bill.phone, left(bill)) == ("+919811100011", 6000)
    [rest] = lines("Name,Bill Amount,Received,Balance\nAsha,10000,4000,6000\n")
    assert left(rest) == 6000


def test_a_received_amount_that_cannot_be_read_never_asks_for_the_whole_bill() -> None:
    found = lines(
        "Name,Bill Amount,Received\n"
        "Asha,10000,4000\n"
        'Bala,10000,"4,000 (UPI)"\n'
        "Charu,10000,\n"
        "Deep,10000,-\n"
        "Esha,10000,Not yet\n"
        "Farid,10000,0\n"
        "Gita,10000,half by cheque\n"
    )
    assert [one.fault for one in found] == [
        None,
        "Received not read: 4,000 (UPI)",
        None,
        None,
        None,
        None,
        "Received not read: half by cheque",
    ]
    assert [left(one) for one in found if not one.fault] == [6000, 10000, 10000, 10000, 10000]


@pytest.mark.parametrize(
    ("bill", "received", "left_", "fault"),
    [
        ("10000 Dr", "4000 Cr", 6000, None),
        ("10000 Dr", "4000 Dr", 6000, None),
        ("10000 Dr", "45.00 Cr", 9955, None),
        ("10000", "4000 Cr", 6000, None),
        ("10000", "45.00 Cr", None, "Received not read: 45.00 Cr"),
        ("2 Cr", "1.5 Cr", 5000000, None),
        ("10000", "-4000", None, "Received not read: -4000"),
        ("10000 Dr", "(4000)", None, "Received not read: (4000)"),
        ("10000 Dr", "10000 Cr", None, None),
        ("10000 Dr", "12000 Cr", None, None),
    ],
)
def test_a_receipt_written_as_a_credit_is_money_that_came_in(
    bill: str, received: str, left_: int | None, fault: str | None
) -> None:
    [one] = lines(f"Name,Bill Amount,Received\nAsha,{bill},{received}\n")
    assert one.fault == fault
    assert (left(one) or None) == left_
    assert (one.skip == "nothing") == (left_ is None and fault is None)


def test_money_received_in_two_columns_is_asked_about() -> None:
    found = lines(
        "Name,Bill Amount,Advance,Received\n"
        "Asha,10000,2000,\n"
        "Bala,10000,0,3000\n"
        "Charu,10000,2000,3000\n"
        "Deep,10000,,\n"
    )
    assert [one.fault for one in found] == [
        None,
        None,
        "Received in 2 columns: 2000 and 3000",
        None,
    ]
    assert [left(one) for one in found if not one.fault] == [8000, 7000, 10000]


def test_a_whole_bill_picked_by_hand_still_has_what_came_in_taken_off() -> None:
    text = "Name,Pending,Bill Amount,Received\nAsha,7,10000,4000\n"
    [one] = lines(text, {"amount": "Bill Amount"})
    assert left(one) == 6000
    [balance] = lines(text, {"amount": "Pending"})
    assert left(balance) == 7


@pytest.mark.parametrize(
    ("text", "chosen", "said"),
    [
        # What came in, however its heading is put.
        ("Name,Bill Amount,Received Amt\nAsha,10000,4000\n", {}, 6000),
        ("Name,Bill Amount,Payment Received\nAsha,10000,4000\n", {}, 6000),
        ("Name,Bill Amount,Deposit\nAsha,10000,4000\n", {}, 6000),
        ("नाव,रक्कम,जमा\nआशा,10000,4000\n", {}, 6000),
        ("Name,Bill Amount,Received By\nAsha,10000,Bala\n", {}, 10000),
        ("Name,Total Fees,Paid\nAsha,10000,4000\n", {"amount": "Total Fees"}, 6000),
        ("Name,Bill Amount,Received,Rest\nAsha,10000,4000,6000\n", {"amount": "Rest"}, 6000),
        # A day under "Paid" says when.
        ("Name,Bill Amount,Paid\nAsha,100000,46020\n", {}, "Received not read: 46020"),
        ("Name,Bill Amount,Received Amount\nAsha,100000,46020\n", {}, 53980),
        ("Name,Bill Amount,Paid (Rs)\nAsha,100000,46020\n", {}, 53980),
        ("Name,Bill Amount,Status\nAsha,10000,Paid\n", {}, None),
        ("Name,Bill Amount,Status\nAsha,10000,Unpaid\n", {}, 10000),
        (
            "Name,Bill Amount,Status\nAsha,10000,Partial\n",
            {},
            "Paid in part, not how much: Partial",
        ),
        # Dr or Cr in a column of its own.
        ("Name,Balance,Dr/Cr\nAsha,5000,Dr\n", {}, 5000),
        ("Name,Balance,Dr/Cr\nAsha,5000,Cr\n", {}, None),
        # "Due" with money in it.
        ("Name,Bill Amount,Due\nAsha,60000,45000\n", {}, 45000),
        ("Name,Amount,GST,Total\nAsha,10000,1800,11800\n", {}, 11800),
        ("Name,Balance (in Lakhs)\nAsha,1.5\n", {"amount": "Balance (in Lakhs)"}, 150000),
        ("Name,Balance (in Lakhs)\nAsha,1.23456\n", {"amount": "Balance (in Lakhs)"}, 123456),
        ("Name,Bill Amount,Received (in Lakhs)\nAsha,200000,1.23456\n", {}, 76544),
        ("Name,Bill Amount,Received (in Lakhs)\nAsha,200000,0.001\n", {}, 199900),
        # Two amounts in a cell, or one cut in two by its commas.
        ("Name,Balance\nAsha,5000 2000\n", {}, "Amount not read: 5000 2000"),
        (
            "Name,Phone,Balance\nAsha,9811100011,1,20,000\n",
            {},
            "More cells than headings: write amounts without commas",
        ),
        ("Name,Balance\nTotal Outstanding,90000\n", {}, None),
        ("Name,Balance\nGrand Total (Rs),90000\n", {}, None),
    ],
)
def test_a_list_never_asks_for_more_than_it_says(
    text: str, chosen: dict[str, str], said: int | str | None
) -> None:
    [one] = lines(text, chosen)
    if isinstance(said, str):
        assert one.fault == said
    else:
        assert (one.fault, one.skip is None) == (None, said is not None)
        assert (left(one) or None) == said


def test_the_customer_is_the_name_not_what_was_sold() -> None:
    [one] = lines("Date,Name,Mobile,Particulars,Balance\n1/12/2026,Asha,9811100011,Sofa,500\n")
    assert (one.name, left(one)) == ("Asha", 500)


def test_crores_and_odd_late_days_are_said_on_the_row() -> None:
    [one] = lines("Name,Balance\nAsha,45.00 Cr\n")
    assert one.notes == ["Cr read as crores"]
    [late] = lines("Name,Balance,Days late\nAsha,500,about a month\n")
    assert late.due is None and late.notes == ["Days late not read: about a month"]


def test_a_due_column_is_a_day_or_an_amount_by_what_stands_in_it() -> None:
    [day] = lines("Name,Amount,Due\nAsha,5000,14/01/2027\n")
    assert (left(day), day.due) == (5000, date(2027, 1, 14))
    [money] = lines("Name,Due\nAsha,5000\n")
    assert (left(money), money.due) == (5000, None)


def test_headings_in_marathi() -> None:
    [one] = lines("नाव,मोबाईल,बाकी,तारीख\nआशा,9811100011,₹५\n")
    assert one.name == "आशा" and one.phone == "+919811100011"
    [read_] = lines("नाव,मोबाईल,बाकी,तारीख\nआशा,9811100011,500,14/12/2026\n")
    assert (left(read_), read_.due) == (500, date(2026, 12, 14))


def test_faults_and_what_was_left_out_are_named_on_their_row() -> None:
    found = lines(
        "Name,Phone,Pending,Due date\n"
        "Asha,98111,5000,32/13/2026\n"
        "Bala,9811100012,later,\n"
        "Chitra,9811100013,,\n"
        ",,700,\n"
        "Deva,9811100014,99999999999,\n"
    )
    assert found[0].fault is None and found[0].notes == [
        "Number not read: 98111",
        "Day not read: 32/13/2026",
    ]
    assert [one.fault for one in found[1:]] == [
        "Amount not read: later",
        "No amount",
        "No name and no number",
        "Amount too big: 99999999999",
    ]


def test_the_columns_a_person_picked_stand() -> None:
    text = "Who,Mobile,Rest,When\nAsha,9811100011,5000,14/12/2026\n"
    table = read_csv(text.encode(), find=sheet.headings)
    assert set(sheet.understand(table).columns) == {"phone"}
    [one] = lines(text, {"name": "Who", "amount": "Rest", "due": "When"})
    assert (one.name, left(one), one.due) == ("Asha", 5000, date(2026, 12, 14))
    [no_day] = lines(text, {"name": "Who", "amount": "Rest", "due": ""})
    assert no_day.due is None


def test_what_is_left_follows_payments_and_their_undo() -> None:
    money = read(
        {
            "_money": {
                "dues": [{"id": "a", "amount": 100}, {"id": "b", "amount": 50, "off_at": "x"}],
                "pays": [
                    {"id": "p", "parts": {"a": 30}},
                    {"id": "q", "parts": {"a": 20}, "undone_at": "x"},
                ],
            }
        }
    )
    assert paid_on(money)["a"] == 30
    assert [(due["id"], left) for due, left in standing(money)] == [("a", 70)]
    assert read({}) == {"v": 1, "dues": [], "pays": [], "asks": [], "promise": None}


def test_rupees_as_india_writes_them() -> None:
    assert rupees(118050) == "₹1,180.50" and rupees(5) == "₹0.05"
    assert [rupees(n * 100) for n in (0, 999, 1000, 120000, 12345678)] == [
        "₹0",
        "₹999",
        "₹1,000",
        "₹1,20,000",
        "₹1,23,45,678",
    ]


def test_an_amount_is_sent_in_rupees_and_kept_to_the_paisa() -> None:
    assert [of_rupees(n) for n in (5000, 1180.5, 0.1, 999999999.99)] == [
        500000,
        118050,
        10,
        99999999999,
    ]
    for wrong in (True, "5000", 10.005, float("inf"), float("nan"), None):
        with pytest.raises(ValueError):
            of_rupees(wrong)


def test_cr_is_a_credit_where_the_sheet_is_an_accounting_one() -> None:
    found = lines("Party,Closing Balance\nJoshi Dairy,900.00 Dr\nKiran Stores,45.00 Cr\n")
    assert [(left(one), one.skip) for one in found] == [(900, None), (0, "nothing")]
    [crores] = lines("Party,Balance\nJoshi Dairy,1.5 Cr\n")
    assert left(crores) == 15_000_000


def test_a_row_is_named_as_excel_numbers_it() -> None:
    found = lines("Fictional Traders,,\n,,\nName,Phone,Pending\nAsha,,500\n,,\nBala,,later\n")
    assert [(one.row, one.fault) for one in found] == [(4, None), (6, "Amount not read: later")]


def test_signs_nobody_sees_are_left_out() -> None:
    [one] = lines("Name,Pending,For\nAs\x00ha\x07,500,Se\x00cond\n")
    assert (one.name, one.what) == ("Asha", "Second")
