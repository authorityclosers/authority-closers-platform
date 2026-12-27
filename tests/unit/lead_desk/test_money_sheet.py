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
        # What they chose as left to pay is what is left.
        (
            "Name,Left to pay,Received Amount\nAsha,6000,4000\n",
            {"amount": "Left to pay"},
            6000,
        ),
        (
            "Name,Balance (in Lakhs),Received\nAsha,1.5,4000\n",
            {"amount": "Balance (in Lakhs)"},
            150000,
        ),
        ("नाव,शिल्लक रक्कम,जमा\nआशा,6000,4000\n", {"amount": "शिल्लक रक्कम"}, 6000),
        # A word or a day beside the amount that came in, in either order.
        ("Name,Bill Amount,Paid,Received Amount\nAsha,10000,Yes,4000\n", {}, 6000),
        ("Name,Bill Amount,Received Amount,Paid\nAsha,10000,4000,Yes\n", {}, 6000),
        ("Name,Bill Amount,Paid,Received Amount\nAsha,10000,12/11/2026,4000\n", {}, 6000),
        ("Name,Bill Amount,Paid,Received Amount\nAsha,10000,46020,4000\n", {}, 6000),
        (
            "Name,Bill Amount,Paid,Received Amount\nAsha,10000,Yes,\nRavi,10,,4\n",
            {},
            "Received not read: Yes",
        ),
        (
            "Name,Bill Amount,Received Amount,Paid\nAsha,10000,,Yes\nRavi,10,4,\n",
            {},
            "Received not read: Yes",
        ),
        (
            "Name,Bill Amount,Advance,Received Amount\nAsha,10000,1000+500,4000\n",
            {},
            "Received in 2 columns: 1000+500 and 4000",
        ),
        (
            "Name,Bill Amount,Paid,Received Amount\nAsha,10000,Paid,4000\n",
            {},
            "Received in 2 columns: Paid and 4000",
        ),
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
        (
            "Name,Dr/Cr,Balance,Received Amount,Receipt Dr/Cr\nAsha,Dr,5000,2000,Cr\n",
            {},
            5000,
        ),
        ("Name,Dr/Cr,Balance,Side,Received Amount\nAsha,Dr,5000,Cr,2000\n", {}, 5000),
        ("Name,Balance,Dr/Cr,Received Amount,Side\nAsha,5000,Cr,2000,Dr\n", {}, None),
        ("Name,Received,Side,Phone,Balance,Dr/Cr\nAsha,1,Cr,9811100011,5000,Dr\n", {}, 5000),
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
    one = lines(text, chosen)[0]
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


def asked(text: str, chosen: dict[str, str] | None = None) -> list[int | float | str]:
    """What each row asks for; "fault" where it says why not, "skip" where there is nothing."""
    found = lines(text, chosen)
    return ["fault" if one.fault else "skip" if one.skip else left(one) for one in found]


@pytest.mark.parametrize(
    "heading",
    [
        "Net Balance",
        "Total Balance",
        "Balance to Pay",
        "O/s Amount",
        "Rest Amount",
        "Fees Pending",
        "Net Due",
        "Payment Due",
        "Overdue Amount",
        "To be received",
        "Not Received",
        "Balance as on 26/12/2026",
        "You'll Get",
        "शिल्लक",
        "शेष राशि",
        "बाकी (₹)",
    ],
)
def test_what_is_left_is_asked_and_not_the_bill_beside_it(heading: str) -> None:
    assert asked(f"Name,Bill Amount,{heading}\nAsha,10000,6000\nBala,8000,-\n") == [6000, "skip"]
    assert asked(f"Name,Mobile,{heading}\nAsha,9811100011,6000\n") == [6000]


@pytest.mark.parametrize(
    "heading",
    [
        "Payment",
        "Payment 1",
        "2nd Installment",
        "Rec'd",
        "Receipt Amount",
        "Received till date",
        "Received on account",
        "Paid by UPI",
        "Cash",
        "Collection",
        "Settled Amount",
        "Balance Received",
        "वसूल",
        "भुगतान",
    ],
)
def test_what_came_in_is_known_by_more_headings(heading: str) -> None:
    text = f"Name,Bill Amount,{heading}\nAsha,10000,4000\nBala,8000,\n"
    assert asked(text) == [6000, 8000]


@pytest.mark.parametrize(
    ("text", "chosen", "want"),
    [
        # Two columns of what is left, or one of before.
        ("Name,Total Outstanding,Advance,Net Outstanding\nAsha,10000,2000,8000\n", {}, [8000]),
        ("Name,Payable Balance,Receivable Balance\nAsha,0,6000\n", {}, [6000]),
        ("Name,Pending,Balance\nAsha,2 bills,6000\n", {}, [6000]),
        ("Name,Old Balance,Received\nAsha,6000,4000\n", {"amount": "Old Balance"}, [2000]),
        ("Name,Due 0-30,Due 31-60\nAsha,100,200\n", {}, ["fault"]),
        ("Name,Due In,Amount\nAsha,5,6000\n", {}, [6000]),
        ("Name,Rest\nAsha,6000\n", {}, ["fault"]),
        # Two columns with one heading: the second can be what came in.
        (
            "Name,Amount,Received Date,Amount\nAsha,10000,12/11/2026,4000\nBala,500,,\n",
            {},
            ["fault", 500],
        ),
        # A day or a way it was paid, and no amount.
        ("Name,Bill Amount,Paid On\nAsha,10000,12/11/2026\nBala,500,\n", {}, ["fault", 500]),
        ("Name,Bill Amount,Received Date\nAsha,10000,46020\nBala,500,\n", {}, ["fault", 500]),
        (
            "Name,Bill Amount,Received Date,Received\nAsha,10000,12/11/2026,4000\n",
            {},
            [6000],
        ),
        (
            "Name,Bill Amount,Due Date,Payment Date\nAsha,10000,1/11/2026,12/11/2026\n",
            {},
            ["fault"],
        ),
        ("Name,Bill Amount,Paid By\nAsha,10000,UPI\nBala,500,Ravi\n", {}, ["fault", 500]),
        ("Name,Bill Amount,Payment\nAsha,10000,Done\nBala,500,Pending\n", {}, ["fault", 500]),
        ("Name,Bill Amount,Paid\nAsha,100000,46020\nBala,500,Yes\n", {}, ["fault", "fault"]),
        ("Name,Bill Amount,Paid\nAsha,10000,TRUE\nBala,500,FALSE\n", {}, ["fault", 500]),
        ("Name,Bill Amount,Credit Terms\nAsha,10000,30 days\n", {}, [10000]),
        # What fell due, and that it was paid.
        ("Name,Due Amount,Status\nAsha,5000,Paid\nBala,500,Pending\n", {}, ["skip", 500]),
        ("Name,Balance,Status\nAsha,5000,Paid\nBala,500,Partial\n", {}, ["fault", 500]),
        ("Name,Due Amount,Paid\nAsha,5000,2000\nBala,500,\n", {}, ["fault", 500]),
        ("Name,Pending,Paid\nAsha,5000,Yes\nBala,500,No\n", {}, ["fault", 500]),
        ("Name,Pending,Received\nAsha,5000,5000\nBala,500,100\n", {}, ["fault", 500]),
        ("Name,Bill Amount,Received,Balance\nAsha,10000,5000,5000\n", {}, [5000]),
        ("Name,Balance\nAsha,Paid\nBala,-\nCharu,Nil\n", {}, ["skip"] * 3),
        # The status and the remarks.
        ("Name,Amount,Remarks\nAsha,10000,Paid\nBala,500,call later\n", {}, ["skip", 500]),
        ("Name,Amount,Remarks\nAsha,10000,Paid 4000 cash\n", {}, ["fault"]),
        ("Name,Amount,Remarks\nAsha,10000,will be paid on Friday\n", {}, [10000]),
        ("Name,Balance,Remarks\nAsha,6000,Paid 4000 cash\n", {}, [6000]),
        ("Name,Amount,Fee Status\nAsha,10000,Payment done\nBala,500,Due\n", {}, ["fault", 500]),
        ("Name,Amount,Status\nAsha,10000,Not paid\nBala,500,Cancelled\n", {}, [10000, "fault"]),
        ("Name,Balance,Status\nAsha,6000,Partially Paid\n", {}, [6000]),
        # What comes off a bill.
        ("Name,Bill Amount,TDS,Received\nAsha,10000,1000,4000\n", {}, [5000]),
        ("Name,Credit Note,Bill Amount\nAsha,1000,10000\n", {}, [9000]),
        ("Name,Amount,Discount,Net Payable\nAsha,10000,1000,9000\n", {}, [9000]),
        ("Name,Amount,Discount,Total,Paid\nAsha,10000,1000,9000,4000\n", {}, [5000]),
        ("Name,Amount,Discount\nAsha,10000,10%\n", {}, ["fault"]),
        ("Name,Amount,Discount %,Discount\nAsha,10000,10,1000\n", {}, [9000]),
        ("Name,Balance,Discount\nAsha,9000,1000\n", {}, [9000]),
        # Dr and Cr.
        ("Name,Balance\nAsha,Dr 5000\nBala,Cr 45.00\nCharu,700 (Cr)\n", {}, [5000, "skip", "skip"]),
        ("Name,Balance\nAsha,900.00 Cr\nBala,45.00 Cr\n", {}, ["skip", "skip"]),
        ("Name,Balance\nAsha,12500\nBala,45.00 Cr\n", {}, [12500, "fault"]),
        ("Name,Balance\nAsha,50 L\nBala,1.5 Cr\n", {}, [5000000, 15000000]),
        ("Name,Balance,Type\nAsha,5000,Receivable\nBala,500,Payable\n", {}, [5000, "skip"]),
        # How amounts and their headings are written.
        ("Name,Balance\nAsha,रु. 5000\nBala,500 रुपये\n", {}, [5000, 500]),
        ("Name,Balance (₹ Lakhs)\nAsha,1.5\n", {}, [150000]),
        ("Name,Amount (in '000)\nAsha,15\n", {}, [15000]),
        ("Name,Amount (₹ in Cr)\nAsha,1.5\n", {}, [15000000]),
        ("Name,Amount in ₹\nAsha,1.5\n", {}, [1.5]),
        (
            "Fictional Traders,,\n1-Apr-2026 to 26-Dec-2026,,\nName,Annual,Paid\nAsha,10000,4000\n",
            {"amount": "Annual"},
            [6000],
        ),
    ],
)
def test_no_row_asks_for_money_already_paid(
    text: str, chosen: dict[str, str], want: list[int | float | str]
) -> None:
    assert asked(text, chosen) == want


def test_what_first_stands_far_down_a_list_is_seen() -> None:
    many = "".join(f"Asha {n},100,,\n" for n in range(210))
    text = f"Name,Bill Amount,Received,Status\n{many}Bala,10000,4000,\nCharu,500,,Paid\n"
    assert asked(text)[-2:] == [6000, "skip"]


@pytest.mark.parametrize(
    "name",
    [
        "Total Debtors",
        "Total (3 parties)",
        "Total - Pune",
        "Pune Total",
        "Group Total:",
        "Sundry Debtors",
        "Carried Forward",
        "C/F",
        "कुल योग",
        "एकूण येणे",
    ],
)
def test_a_total_is_no_customer(name: str) -> None:
    text = f"Party,Phone,Balance\nTotal Solutions,,500\nकुलकर्णी,,700\n{name},,1200\n"
    assert [(one.skip, left(one)) for one in lines(text)] == [
        (None, 500),
        (None, 700),
        ("total", 0),
    ]


def test_a_credit_in_its_own_row_comes_off_the_same_customers_bills() -> None:
    found = lines(
        "Party,Phone,Ref. No.,Pending Amount\n"
        "M/s. Joshi Dairy,,INV-1,5000 Dr\n"
        "Joshi Dairy,,INV-2,3000 Dr\n"
        "Joshi Dairy,,CN-1,6000 Cr\n"
        "Kiran,9811100011,INV-3,700 Dr\n"
        "Kiran,9811100012,INV-4,200 Cr\n"
    )
    assert [(left(one), one.skip) for one in found] == [
        (0, "nothing"),
        (2000, None),
        (0, "nothing"),
        (700, None),
        (0, "nothing"),
    ]
    assert found[1].notes == ["₹1,000 Cr of row 4 taken off"]


@pytest.mark.parametrize(
    ("credit", "amounts", "fault"),
    [
        # Two customers of one name: the number says whose credit it is, or it is asked.
        ("Asha,,1000 Cr", [5000, 7000], "₹1,000 Cr: more than one customer has this name"),
        ("Asha,9811100012,1000 Cr", [5000, 6000], None),
        ("Asha,9811100013,1000 Cr", [5000, 7000], None),
        (",9811100011,1000 Cr", [4000, 7000], None),
    ],
)
def test_a_credit_comes_off_one_customer_only(
    credit: str, amounts: list[int], fault: str | None
) -> None:
    text = f"Name,Phone,Balance\nAsha,9811100011,5000.00 Dr\nAsha,9811100012,7000.00 Dr\n{credit}\n"
    *bills, last = lines(text)
    assert [left(one) for one in bills] == amounts
    assert last.fault == fault


def test_a_credit_that_is_used_up_says_nothing_on_the_next_bill() -> None:
    first, second, _ = lines("Name,Balance\nAsha,5000.00 Dr\nAsha,700.00 Dr\nAsha,1000.00 Cr\n")
    assert (left(first), left(second), second.notes) == (4000, 700, [])


@pytest.mark.parametrize(
    ("text", "said"),
    [
        # A net amount is without its discount already, wherever the columns stand.
        ("Name,Net Amount,Discount\nAsha,9000,1000\n", 9000),
        ("Name,Net Amount,Discount,Amount\nAsha,9000,1000,10000\n", 9000),
        ("Name,Discount,Net Amount\nAsha,1000,9000\n", 9000),
        ("Name,Net Amount,TDS\nAsha,9000,900\n", 8100),
        ("Name,Bill Amount,Discount\nAsha,9000,1000\n", 8000),
        # An amount near today's day number under "Received Amount" is an amount.
        ("Name,Balance,Received Amount\nAsha,54000,46000\n", 54000),
        ("Name,Balance,Paid (Rs)\nAsha,54000,46020\n", 54000),
    ],
)
def test_a_net_amount_and_a_received_amount_are_what_they_say(text: str, said: int) -> None:
    [one] = lines(text)
    assert (one.fault, left(one)) == (None, said)


def test_what_was_taken_off_a_bill_is_said_on_its_row() -> None:
    [one] = lines("Name,Bill Amount,TDS\nAsha,10000,1000\n")
    assert one.notes == ["TDS taken off: ₹1,000"]


@pytest.mark.parametrize(
    ("text", "chosen", "want"),
    [
        # A day or an amount: a row that says nothing changes nothing.
        ("Name,Bill Amount,Paid\nAsha,100000,46020\nBala,500,0\n", {}, ["fault", 500]),
        ("Name,Bill Amount,Paid\nAsha,100000,46020\nBala,5000,2000\n", {}, ["fault", 3000]),
        ("Name,Bill Amount,Paid\nAsha,100000,46000\nBala,5000,2000\n", {}, [54000, 3000]),
        ("Name,Bill Amount,Due\nAsha,10000,46400\nBala,500,-\nCharu,70,0\n", {}, [10000, 500, 70]),
        (
            "Name,Bill Amount,Due\nAsha,10000,12/1/2027\nBala,500,-\nCharu,70,-\n",
            {},
            [10000, 500, 70],
        ),
        ("Name,Due Amount,Paid By\nAsha,5000,UPI\nBala,500,0\n", {}, ["fault", 500]),
        # A day that has not come, or till when to pay, is no payment.
        ("Name,Bill Amount,To be paid by\nAsha,10000,12/12/2026\n", {}, [10000]),
        ("Name,Bill Amount,Advance Due Date\nAsha,10000,12/12/2026\n", {}, [10000]),
        (
            "Name,Bill Amount,Paid On\nAsha,10000,12/01/2027\nBala,500,1/12/2026\n",
            {},
            [10000, "fault"],
        ),
        (
            "Name,Bill Amount,Payment\nAsha,10000,Cheque bounced\nBala,500,Cheque\n",
            {},
            [10000, "fault"],
        ),
        # One odd cell under Dr/Cr, and a type that is no side.
        ("Name,Balance,Dr/Cr\nAsha,5000,Cr\nBala,500,Dr\nCharu,70,-\n", {}, ["skip", 500, 70]),
        ("Name,Balance,Dr/Cr\nAsha,5000,C\nBala,500,D\nCharu,70,ask\n", {}, ["skip", 500, "fault"]),
        (
            "Name,Balance,Type\nAsha,5000,Payable\nBala,500,Receivable\nCharu,70,-\n",
            {},
            ["skip", 500, 70],
        ),
        (
            "Name,Type,Amount\nAsha,Credit,5000\nBala,Credit,500\nCharu,Cash,70\n",
            {},
            [5000, 500, 70],
        ),
        ("Name,Balance,Dr/Cr\nAsha,5000,Cr\nBala,500,Dr\nCharu,0,0\n", {}, ["skip", 500, "skip"]),
        ("Name,Class,Fees\nAsha,C,5000\nBala,D,500\n", {"amount": "Fees"}, [5000, 500]),
        # Notes in most rows of what is left.
        (
            "Name,Bill Amount,Rest Amount\nAsha,10000,6000\nBala,500,ask\nCharu,70,ask\n",
            {},
            [6000, "fault", "fault"],
        ),
        ("Name,Bill Amount,Pending Work\nAsha,10000,2 coats\nBala,500,3\n", {}, [10000, 500]),
        ("Name,Bill Amount,Interest Due\nAsha,10000,100\n", {}, [10000]),
        ("Name,Bill Amount,TDS Receivable\nAsha,10000,1000\n", {}, [9000]),
        # All of it, whatever else came in.
        (
            "Name,Bill Amount,Advance,Fully Paid\nAsha,10000,2000,Yes\nBala,500,200,No\n",
            {},
            ["fault", 300],
        ),
        (
            "Name,Bill Amount,Paid,Due Amount\nAsha,10000,4000,10000\nBala,500,0,500\n",
            {},
            ["fault", 500],
        ),
        (
            "Name,Amount,Received Date,Amount\nAsha,10000,12/11/2026,all\nBala,500,,\n",
            {},
            ["fault", 500],
        ),
        # What is left, and what came in before that.
        ("Name,Balance,Last Received\nAsha,5000,12/11/2026\n", {}, [5000]),
        ("Name,Debit,Credit,Balance\nAsha,10000,5000,5000\n", {}, [5000]),
        ("Name,Balance,Status\nAsha,6000,Advance Paid\nBala,500,Completed\n", {}, [6000, 500]),
        # Crores beside rupees, however those are written.
        ("Name,Balance\nAsha,Rs. 12500/-\nBala,45.00 Cr\n", {}, [12500, "fault"]),
        ("Name,Balance\nTotal-Care Clinic,500\nTotal - Pune,500\n", {}, [500, "skip"]),
    ],
)
def test_one_row_or_column_more_never_turns_the_others(
    text: str, chosen: dict[str, str], want: list[int | float | str]
) -> None:
    assert asked(text, chosen) == want


@pytest.mark.parametrize(
    ("said", "want"),
    [
        ("Paid; no balance due", "fault"),
        ("Paid before due date", "fault"),
        ("Payment received after reminder", "fault"),
        ("Payment received: No", 10000),
        ("Paid nahi", 10000),
        ("When paid send the bill", 10000),
        ("Cheque returned", 10000),
    ],
)
def test_a_status_is_read_by_where_its_words_stand(said: str, want: int | str) -> None:
    assert asked(f"Name,Bill Amount,Payment Status\nAsha,10000,{said}\n") == [want]


@pytest.mark.parametrize(
    ("rows", "want"),
    [
        # The same bill twice is one bill, for the credit too.
        ("Asha,,1,5000\nAsha,,1,5000\nAsha,,CN,6000 Cr\n", ["skip", "skip", "skip"]),
        # A bill with two amounts comes in with neither: the credit goes to the next.
        ("Asha,,1,5000\nAsha,,1,3000\nAsha,,CN,2000 Cr\nAsha,,2,2500\n", [5000, 3000, "skip", 500]),
        # One number, two ways to write the name; or the name on one row only.
        ("Asha,9811100011,1,5000\nAsha Pune,9811100011,CN,2000 Cr\n", [3000, "skip"]),
        (
            "Asha,9811100011,1,5000\nAsha,,2,3000\n,9811100011,CN,6000 Cr\n",
            ["skip", 2000, "skip"],
        ),
    ],
)
def test_a_credit_follows_the_bills_as_they_come_in(rows: str, want: list[int | str]) -> None:
    assert asked(f"Name,Phone,Ref No,Balance\n{rows}") == want


def test_more_off_a_bill_than_it_had_is_no_credit_for_the_next() -> None:
    text = "Name,Amount,Discount,Paid\nAsha,9000,1000,9000\nAsha,500,,\n"
    assert asked(text) == ["skip", 500]


def test_a_credit_note_that_is_there_twice_comes_off_once() -> None:
    head = "Name,Ref No,Balance\nAsha,INV1,5000 Dr\n"
    bill, *_ = lines(head + "Asha,CN1,1000 Cr\nAsha,CN1,1000 Cr\n")
    assert left(bill) == 4000
    # Two amounts under one number: a person says which is right.
    bill, first, second = lines(head + "Asha,CN1,1000 Cr\nAsha,CN1,700 Cr\n")
    assert left(bill) == 5000
    assert first.fault == second.fault == "Credit CN1 is here with two amounts. Keep the right one"
    # Two notes, and money on account twice, are two.
    bill, *_ = lines(head + "Asha,CN1,1000 Cr\nAsha,CN2,1000 Cr\n")
    assert left(bill) == 3000
    bill, *_ = lines(head + "Asha,On account,1000 Cr\nAsha,On account,1000 Cr\n")
    assert left(bill) == 3000


@pytest.mark.parametrize(
    "text",
    [
        "Name,Bill Amount,Received Amount,Receipt Dr/Cr\nAsha,10000,4000,Cr\n",
        "Name,Bill Amount,Receipt Dr/Cr,Received Amount\nAsha,10000,Cr,4000\n",
        "Name,Receipt Dr/Cr,Bill Amount,Received Amount\nAsha,Cr,10000,4000\n",
        "Name,Bill Amount,Received Amount,Dr/Cr\nAsha,10000,4000,Cr\n",
        "Name,Bill Amount,Dr/Cr,Received Amount\nAsha,10000,Dr,4000\n",
    ],
)
def test_the_only_side_column_can_be_that_of_the_receipt(text: str) -> None:
    [one] = lines(text)
    assert (one.fault, one.skip, left(one)) == (None, None, 6000)


def test_the_only_side_column_is_the_bills_where_nothing_came_in() -> None:
    bill, credit = lines("Name,Bill Amount,Received Amount,Dr/Cr\nAsha,10000,,Dr\nAsha,1000,,Cr\n")
    assert (left(bill), credit.skip) == (9000, "nothing")


@pytest.mark.parametrize(
    ("rows", "amounts"),
    [
        # One bill on two rows, the number on one of them: one customer, one bill.
        ("Asha,9811100011,INV1,5000 Dr\nAsha,,INV1,5000 Dr\nAsha,9811100011,CN1,6000 Cr", [0, 0]),
        ("Asha,,INV1,5000 Dr\nAsha,9811100011,INV1,5000 Dr\nAsha,,CN1,1000 Cr", [4000, 4000]),
        # Two credit notes of one number, the phone on one of them: one note.
        ("Asha,9811100011,INV1,5000 Dr\nAsha,,CN1,700 Cr\nAsha,9811100011,CN1,700 Cr", [4300]),
        # The number alone, and the name in another row.
        ("Asha,9811100011,INV1,5000 Dr\nAsha,,INV2,3000 Dr\n,9811100011,CN1,6000 Cr", [0, 2000]),
        # Two customers of one name: a bill without a number is nobody's.
        (
            "Asha,9811100011,INV1,500 Dr\nAsha,9811100012,INV1,700 Dr\nAsha,,INV3,900 Dr"
            "\nAsha,9811100012,CN1,1000 Cr",
            [500, 0, 900],
        ),
    ],
)
def test_whose_bill_and_whose_credit_is_found_first(rows: str, amounts: list[int]) -> None:
    found = lines(f"Name,Phone,Ref No,Balance\n{rows}\n")
    assert [left(one) for one in found[: len(amounts)]] == amounts


@pytest.mark.parametrize(
    ("text", "said"),
    [
        # The row's own sum says what is off already, in any order of columns.
        ("Name,Bill Amount,TDS,Net Amount\nAsha,10000,1000,9000\n", 9000),
        ("Name,Bill Amount,Net Amount,TDS\nAsha,10000,9000,1000\n", 9000),
        ("Name,Bill Amount,Discount,TDS,Net Amount\nAsha,10000,1000,900,9000\n", 8100),
        ("Name,Bill Amount,Discount,TDS,Net Amount\nAsha,10000,1000,900,8100\n", 8100),
        ("Name,Bill Amount,Discount,Net Amount,TDS\nAsha,10000,1000,9000,900\n", 8100),
        ("Name,Bill Amount,TDS,Net Amount\nAsha,9000,900,9000\n", 8100),
        ("Name,Taxable Amount,GST,TDS,Net Amount\nAsha,10000,1800,1000,10800\n", 10800),
        ("Name,Taxable Amount,GST,Net Amount,TDS\nAsha,10000,1800,11800,1000\n", 10800),
        ("Name,Gross Amount,Credit Note,Net Amount\nAsha,10000,500,9500\n", 9500),
        ("Name,Bill Amount,TDS,Net Amount\nAsha,10000,-,9000\n", 9000),
        # Rounded to the rupee.
        ("Name,Bill Amount,TDS,Net Amount\nAsha,999.50,99.95,900\n", 900),
    ],
)
def test_what_is_off_already_is_seen_in_the_sum(text: str, said: int) -> None:
    [one] = lines(text)
    assert (one.fault, left(one)) == (None, said)


def test_a_sum_that_does_not_say_it_is_asked() -> None:
    [one] = lines("Name,Bill Amount,TDS,Net Amount\nAsha,10000,900,9000\n")
    assert one.fault == "Is TDS off already? 900"
    # A discount before a net amount is off it, whatever else is in the sum.
    [one] = lines("Name,Bill Amount,Discount,Net Amount\nAsha,10000,1000,9450\n")
    assert (one.fault, left(one)) == (None, 9450)


def test_a_row_with_many_deductions_is_asked_and_not_worked_out() -> None:
    names = ",".join(f"TDS {n}" for n in "abcdefghijklmnopqrstuvwxyz" * 4)
    ones = ",".join("1" for _ in range(104))
    [one] = lines(f"Name,Bill Amount,Net Amount,{names}\nAsha,10000,9000,{ones}\n")
    assert one.fault is not None and "to take off: write what is left" in one.fault
    # Four are still read.
    [one] = lines(
        "Name,Bill Amount,Net Amount,Discount,TDS,Credit Note,Returns\n"
        "Asha,10000,9000,100,200,300,400\n"
    )
    assert (one.fault, left(one)) == (None, 9000)


@pytest.mark.parametrize("cell", ["9" * 400, "9" * 5000, "²", "1e999", "nan", "9" * 30 + " days"])
@pytest.mark.parametrize(
    "heading", ["Paid", "Received Amount", "Paid On", "Due", "Due Date", "Overdue", "TDS", "Status"]
)
def test_no_cell_stops_the_whole_list(heading: str, cell: str) -> None:
    first, second = lines(
        f"Name,Bill Amount,{heading}\nAsha,10000,{cell}\nMeena,700,\n".replace("nan", "NaN")
    )
    assert first.amount >= 0
    assert (second.fault, left(second)) == (None, 700)


@pytest.mark.parametrize(
    ("text", "said"),
    [
        ("Name,Balance (in Lakhs)\nAsha,0.01 lakh\nMeena,0.5\n", [1000, 50000]),
        ("Name,Balance (in Lakhs)\nAsha,5 thousand\nMeena,0.5 L\n", [5000, 50000]),
        ("Name,Bill Amount,Received (in Lakhs)\nAsha,100000,0.5 lakh\n", [50000]),
        ("Name,Balance (in '000)\nAsha,1.2 lakh\nMeena,7\n", [120000, 7000]),
    ],
)
def test_a_unit_in_the_cell_goes_before_the_headings(text: str, said: list[int]) -> None:
    assert [(one.fault, left(one)) for one in lines(text)] == [(None, one) for one in said]


def test_cr_under_lakhs_can_be_crores_or_a_credit() -> None:
    [one, _] = lines("Name,Balance (in Lakhs)\nAsha,1.5 Cr\nMeena,2\n")
    assert one.fault == "Amount not read: 1.5 Cr"
