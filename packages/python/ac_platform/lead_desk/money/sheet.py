"""An outstanding list as the company has it, read row by row. Pure: no database.

The columns are told by their headings (Tally, Busy, Vyapar and hand-made sheets write them
their own way, in English, Hindi or Marathi) and by what stands under them: a "Due" column can
hold a day or an amount. What a row says is never guessed: an amount that can't be read is a
fault named on its row, and a day that can't be read is left out and said."""

from __future__ import annotations

import re
import unicodedata
from collections import defaultdict
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Final, Literal

from ac_platform.lead_desk import enquiry_dates
from ac_platform.lead_desk.capture import ALIASES, Sheet, first_phone, key
from ac_platform.lead_desk.money.amounts import AMOUNT_MAX, PAISE, rupees

WHAT_LIMIT: Final[int] = 120
REF_LIMIT: Final[int] = 60
Column = Literal["name", "phone", "amount", "due", "ref", "what"]
COLUMNS: Final[tuple[Column, ...]] = ("name", "phone", "amount", "due", "ref", "what")

_NAME: Final[tuple[str, ...]] = (
    "party_s_name",
    "party_name",
    "name_of_party",
    "party",
    "customer_name",
    "customer",
    "client_name",
    "client",
    "debtor",
    "debtor_name",
    "buyer",
    "buyer_name",
    "student_name",
    "student",
    "member_name",
    "member",
    "patient_name",
    "account_name",
    "ledger_name",
    *ALIASES["name"],
    *ALIASES["company"],
    "ledger",
    "particulars",
    "account",
)
_PHONE: Final[tuple[str, ...]] = (
    *ALIASES["phone"],
    "mob",
    "mob_no",
    "mobile_num",
    "ph",
    "ph_no",
    "contact_details",
    "party_mobile",
    "party_phone",
)
# What is still to pay, the clearest words first.
_LEFT: Final[tuple[str, ...]] = (
    "net_outstanding",
    "net_balance",
    "net_due",
    "pending_amount",
    "amount_pending",
    "pending_amt",
    "pending",
    "outstanding_amount",
    "amount_outstanding",
    "total_outstanding",
    "outstanding",
    "balance_due",
    "due_balance",
    "balance_amount",
    "balance_amt",
    "bal_amount",
    "bal_amt",
    "closing_balance",
    "balance",
    "bal",
    "amount_due",
    "due_amount",
    "due_amt",
    "total_due",
    "dues",
    "remaining_amount",
    "remaining",
    "unpaid_amount",
    "unpaid_amt",
    "remaining_amt",
    "outstanding_amt",
    "amt_due",
    "amt_pending",
    "unpaid",
    "receivable",
    "receivables",
    "to_collect",
    "you_ll_get",
    "you_will_get",
    "baki",
    "baaki",
    "udhari",
    "udhar",
    "due",
)
# The whole of a bill: what was received is taken off, when the sheet has that too.
_WHOLE: Final[tuple[str, ...]] = (
    "grand_total",
    "net_payable",
    "amount_payable",
    "final_amount",
    "net_amount",
    "net_amt",
    "total_amount",
    "total_amt",
    "total",
    "total_fees",
    "total_bill",
    "bill_amount",
    "bill_amt",
    "bill_total",
    "bill_value",
    "invoice_amount",
    "invoice_value",
    "invoice_amt",
    "amount",
    "amt",
    "value",
    "fees",
    "fee",
    "price",
)
_GOT: Final[tuple[str, ...]] = (
    "received_amount",
    "amount_received",
    "received",
    "paid_amount",
    "amount_paid",
    "paid",
    "receipt",
    "advance",
    "advance_paid",
    "collected",
)
_DUE: Final[tuple[str, ...]] = (
    "due_date",
    "due_on",
    "due_day",
    "date_due",
    "payment_due_date",
    "payment_due_on",
    "payment_due",
    "payment_date",
    "pay_by",
    "last_date",
    "due_by",
    "expected_date",
    "due",
)
_LATE: Final[tuple[str, ...]] = (
    "overdue_by_days",
    "overdue_days",
    "days_overdue",
    "overdue_by",
    "overdue",
    "days_late",
    "late_days",
    "due_days",
)
_REF: Final[tuple[str, ...]] = (
    "ref_no",
    "ref",
    "bill_no",
    "bill_number",
    "bill",
    "invoice_no",
    "invoice_number",
    "invoice",
    "inv_no",
    "voucher_no",
    "vch_no",
    "reference",
    "reference_no",
    "receipt_no",
    "order_no",
)
_WHAT: Final[tuple[str, ...]] = (
    "for",
    "item",
    "product",
    "service",
    "course",
    "description",
    "details",
    "narration",
    "purpose",
    "remarks",
    "remark",
    "note",
    "notes",
)
# Headings in Hindi and Marathi, as written.
_OWN_WORDS: Final[dict[str, str]] = {
    "नाम": "name",
    "नाव": "name",
    "ग्राहक": "name",
    "ग्राहकाचे नाव": "name",
    "ग्राहक का नाम": "name",
    "पार्टी": "name",
    "मोबाइल": "phone",
    "मोबाईल": "phone",
    "मोबाइल नंबर": "phone",
    "मोबाईल नंबर": "phone",
    "फोन": "phone",
    "फोन नंबर": "phone",
    "बाकी": "balance",
    "बाकी रक्कम": "balance",
    "बाकी रकम": "balance",
    "बकाया": "balance",
    "उधारी": "balance",
    "येणे": "balance",
    "रक्कम": "amount",
    "रकम": "amount",
    "राशि": "amount",
    "एकूण": "total",
    "एकूण रक्कम": "total_amount",
    "कुल राशि": "total_amount",
    "कुल रकम": "total_amount",
    "बिल रक्कम": "bill_amount",
    "बिल रकम": "bill_amount",
    "बिल राशि": "bill_amount",
    "तारीख": "due_date",
    "देय तारीख": "due_date",
    "बिल नंबर": "bill_no",
    "बिल क्रमांक": "bill_no",
}
_TOTAL: Final[re.Pattern[str]] = re.compile(
    r"^\s*(?:grand\s+|sub[\s-]*|net\s+|page\s+)?totals?"
    r"(?:\s+(?:outstanding|dues?|amount|amt|balance|pending|receivables?))?\s*(?:\(?(?:rs\.?|inr|₹)\)?)?\s*:?\s*$"
    r"|^\s*(?:एकूण|कुल)(?:\s+(?:रक्कम|रकम|बाकी|राशि|बकाया))?\s*:?\s*$",
    re.IGNORECASE,
)
# The same where a name stands and no number beside it: "Pune Total", "Total (3 parties)",
# "Sundry Debtors", "C/F". "Total Solutions" is a customer.
_TOTAL_NAME: Final[re.Pattern[str]] = re.compile(
    r"(?:(?:grand|sub|net|page|group|gross)[\s-]*)?totals?\s*(?:[-:(]|(?:of|for|no|debtors?|part(?:y|ies)"
    r"|customers?|outstandings?|balance|dues?|receivables?|amount|pending)\b).*"
    r"|(?:.*[\s-])?totals?\s*[:-]*|sundry debtors.*|(?:carried|brought)\s+(?:forward|over|down).*"
    r"|[bc]\s*/\s*[fd]\.?|(?:एकूण|कुल)\s.*|(?:.*\s)?(?:योग|बेरीज)\s*:?",
    re.IGNORECASE,
)
_AMOUNT: Final[re.Pattern[str]] = re.compile(
    r"^(?:(?P<before>dr|cr)\b\.?\s*)?"
    r"(?P<open>\()?\s*(?P<sign>-)?\s*(?:₹|rs\.?|inr|रु\.?|रुपये)?\s*(?P<minus>-)?\s*"
    r"(?P<number>(?:\d{1,3}(?:,\d{2,3})*,\d{3}|\d+)(?:\.\d+)?|\.\d+)(?:e(?P<power>[+]?\d{1,2}))?"
    r"\s*(?P<unit>k|thousand|हजार|l|lac|lacs|lakh|lakhs|लाख|crore|crores|कोटी|करोड़)?"
    r"\s*(?:/-|/=|₹|rs\.?|inr|रु\.?|रुपये|only)?\s*(?P<side>\(?(?:dr|cr)\.?)?\s*(?P<close>\))?\s*(?:/-)?$",
    re.IGNORECASE,
)
_UNITS: Final[dict[str, int]] = {
    "k": 1_000,
    "thousand": 1_000,
    "000": 1_000,
    "हजार": 1_000,
    "l": 100_000,
    "lac": 100_000,
    "lacs": 100_000,
    "lakh": 100_000,
    "lakhs": 100_000,
    "लाख": 100_000,
    "crore": 10_000_000,
    "crores": 10_000_000,
    "कोटी": 10_000_000,
    "करोड़": 10_000_000,
}
# Far enough ahead that a due day next year is no typing slip to the date reader.
_AHEAD: Final = timedelta(days=5 * 366)


# "12,000.00 Dr", "900.00 Cr", "Dr 500": the sheet of an accounting program, where "Cr" is
# never crores.
_ACCOUNTS: Final[re.Pattern[str]] = re.compile(
    r"^\s*(?:dr|cr)\b|\d\s*\(?dr\.?\s*\)?\s*$"
    r"|(?:\d,|(?<![.\d])\d*)\d{3}(?:\.\d+)?\s*\(?cr\.?\s*\)?\s*$",
    re.IGNORECASE,
)


# What people write where nothing came in yet.
_DAYS: Final[re.Pattern[str]] = re.compile(r"^\s*(\d{1,4})\s*(days?)?\s*$", re.IGNORECASE)
_NOTHING: Final[re.Pattern[str]] = re.compile(
    r"[\s\-–—.]*|nil|n\.?/?a\.?|none|no?|false|nothing"
    r"|not (?:yet|paid|received)|unpaid|pending|नाही|नहीं",
    re.IGNORECASE,
)
# And where an amount to pay would stand, that there is none.
_CLEAR: Final[re.Pattern[str]] = re.compile(
    r"[\s\-–—.]+|nil|(?:fully )?paid|clear(?:ed)?|settled|no dues?", re.IGNORECASE
)


def accounts(cells: Iterable[str]) -> bool:
    """Whether a column of amounts is written Dr and Cr."""
    return any(_ACCOUNTS.search(cell) for cell in cells)


def amount(cell: str | None, *, dr_cr: bool = False, times: int = 1) -> int | None:
    """The paise in a cell ("1,20,000.50 Dr", "₹1.2 L", "50000/-"); below nothing when it
    is the other way round (Cr, a minus or brackets: they paid ahead). None: no amount.
    ``dr_cr``: the column is written Dr and Cr, so "45.00 Cr" is forty-five rupees.
    ``times``: what its heading counts in (``_times``), so nothing is rounded before that."""
    text = " ".join((cell or "").split())
    found = _AMOUNT.match(text) if text else None
    if found is None:
        return None
    try:
        value = Decimal(re.sub(r"[,\s]", "", found["number"]))
    except InvalidOperation:
        return None
    if found["power"]:
        value *= Decimal(10) ** int(found["power"])
    value *= _UNITS.get((found["unit"] or "").lower(), 1)
    if value > Decimal(10) ** 15:
        return None
    side = (found["side"] or "").lower().strip("(.")
    if side == "cr" and not dr_cr and 0 < value < 100 and "," not in found["number"]:
        # "1.5 Cr" is crores; "12,000.00 Cr" is an accounting program's credit.
        value, side = value * _UNITS["crore"], ""
    away = bool(found["sign"] or found["minus"] or found["open"])
    away = away or "cr" in (side, (found["before"] or "").lower())
    paise = int((value * times * PAISE).quantize(Decimal(1), rounding=ROUND_HALF_UP))
    return -paise if away else paise


# What a heading adds to its word: the unit, or up to which day.
_ASIDE: Final[re.Pattern[str]] = re.compile(
    r"^rs_|(?:_(?:in_)?(?:rs|inr|rupees|lakhs?|lacs?|crores?|thousands?|000s?)|_in_cr)+$"
    r"|_as_(?:on|of|at)_\w+$|_(?:till|to|upto|up_to)_(?:date|now)$"
)


def _said(header: str) -> str:
    """A heading as one word: "Party's Name" is party_s_name, "बाकी" its English one."""
    own = _OWN_WORDS.get(" ".join(re.sub(r"[()₹.:]|रु(?:पये)?(?!\w)", " ", header).split()))
    return own or _ASIDE.sub("", key(header.replace("₹", " rs ")))


def _day(cell: str | None, order: enquiry_dates.Order | None, now: datetime) -> date | None:
    read = enquiry_dates.read(cell, order, now=now + _AHEAD)
    return read.astimezone(enquiry_dates.IST).date() if read is not None else None


_BARE: Final[re.Pattern[str]] = re.compile(r"\s*\d+(?:\.0+)?\s*")


def _near(cell: str, now: datetime) -> bool:
    """A whole number that is a spreadsheet's day within two years of today."""
    today = (now.astimezone(enquiry_dates.IST).date() - date(1899, 12, 30)).days
    return _BARE.fullmatch(cell) is not None and abs(int(float(cell)) - today) <= 730


def _times(header: str) -> int:
    """ "Balance (in Lakhs)": what every amount under the heading is counted in."""
    if re.search(r"\bin\s+cr\b", header, re.IGNORECASE):
        return _UNITS["crore"]
    unit = re.search(
        r"(?:\bin|\brs\.?|₹|\()\s*['’]?(lakhs?|lacs?|crores?|thousands?|000s?)\b",
        header,
        re.IGNORECASE,
    )
    return _UNITS.get(re.sub("s$", "", unit[1].lower()), 1) if unit else 1


def _mostly(cells: Sequence[str], fits: int) -> bool:
    return bool(cells) and fits * 2 >= len(cells)


def _only_days(rows: Sequence[Mapping[str, str]], header: str) -> bool:
    """Every cell filled in is a number of days: "12 days", or a whole number up to a year."""
    cells = [cell for row in rows if not _NOTHING.fullmatch(cell := row.get(header) or "")]
    return bool(cells) and all(
        (found := _DAYS.match(cell)) is not None
        and (found.group(2) is not None or int(found.group(1)) <= 366)
        for cell in cells
    )


# "Received Amount" says how much; "Paid" or "Received" alone may say when.
_SUM: Final[re.Pattern[str]] = re.compile(
    r"(?:^|_)(?:amounts?|amt|rs|inr|rupees?|sum|total|value|lakhs?|lacs?|crores?|thousands?)(?:_|$)"
    r"|₹|रक्कम|राशि|रुपये"
)


def _how_much(header: str) -> bool:
    return any(_SUM.search(one) for one in (key(header), header))


# A heading that says money came in or came off, however it is put: "Received Amt", "Payment
# received", "Deposit", "जमा". Not a day, a person or a number of it.
_CAME_IN: Final[re.Pattern[str]] = re.compile(
    r"(?:^|_)(?:received|recieved|rec_?d|rcvd|paid|advance|deposit(?:ed)?|collected|settled|cleared"
    r"|jama|credit)(?:_|$)"
)
_NO_SUM: Final[re.Pattern[str]] = re.compile(
    r"(?:^|_)(?:date|on(?!_account)|day|by|mode|via|no|number|status|limit|days|period|terms?|note"
    r"|note_no)(?:_|$)"
)
_CAME_IN_OWN: Final[re.Pattern[str]] = re.compile("जमा|मिळाल|भरले|भरणा|प्राप्त|वसू?ु?ल|भुगतान|अग्रिम")
_DAY_OWN: Final[re.Pattern[str]] = re.compile("तारीख|दिनांक|तिथि")
# These say it only where amounts stand under them: "Payment 1", "Cash", "2nd Installment",
# "Paid by UPI".
_CAME_SUM: Final[re.Pattern[str]] = re.compile(
    r"(?:^|_)(?:payments?|receipts?|rec|recv|received?|recd|paid|credited|collections?|token)(?:_|$)"
    r"|(?:\d(?:st|nd|rd|th)?|first|second|third)_(?:inst\w*|emi)$|^(?:inst[a-z]*|emi)_\d+$"
    r"|^(?:by_|in_)?(?:cash|upi|online|cheque|gpay|google_pay|phone_?pe|paytm|card|neft|bank)"
    r"(?:_amount|_amt)?$"
)
_NEVER_SUM: Final[re.Pattern[str]] = re.compile(
    r"(?:^|_)(?:date|no|number|status|limit|days|period|terms?|id)(?:_|$)"
)
# "To be received", "Not paid": what is left, not what came in.
_NOT_YET: Final[re.Pattern[str]] = re.compile(
    r"(?:^|_)(?:not|yet|to_be)_(?:to_be_|to_)?(?:received?|paid|pay|collected)(?:_|$)"
)


def _came_in(header: str) -> bool:
    said = _said(header)
    if _NOT_YET.search(said):
        return False
    return (
        said in _GOT
        or (_CAME_IN.search(said) is not None and _NO_SUM.search(said) is None)
        or (
            _CAME_IN_OWN.search(header) is not None
            and not _LEFT_OWN.search(header)
            and not _DAY_OWN.search(header)
        )
    )


def _came_sum(header: str) -> bool:
    said = _said(header)
    return bool(_CAME_SUM.search(said) and not _NEVER_SUM.search(said) and not _is_left(header))


# "Paid On", "Received by": when or how it came in, not how much.
_CAME_WHEN: Final[re.Pattern[str]] = re.compile(r"(?:^|_)(?:date|on|day|by|mode|via)(?:_|$)")
_MODE: Final[re.Pattern[str]] = re.compile(
    r"\b(?:cash|upi|cheque|chq|neft|rtgs|imps|g ?pay|google pay|phone ?pe|paytm|card"
    r"|online|bank)\b",
    re.IGNORECASE,
)


def _came_when(header: str) -> bool:
    said = _said(header)
    return said in ("payment_date", "date_of_payment", "payment") or bool(
        _CAME_IN.search(said) and _CAME_WHEN.search(said) and not re.search("(?:^|_)last_", said)
    )


# What comes off a bill beside what was paid.
_GROSS: Final[re.Pattern[str]] = re.compile(r"(?:^|_)(?:gross|mrp|rate|sales?|taxable)(?:_|$)")
_OFF: Final[re.Pattern[str]] = re.compile(
    r"(?:^|_)(?:discount|disc|tds|rebate|deductions?|deducted|cr(?:edit)?_notes?|returns?|concession"
    r"|scholarship|waiver|waived|write_off|written_off)(?:_|$)|^less(?:_amount|_amt)?$|छूट|सूट"
)
_NOT_OFF: Final[re.Pattern[str]] = re.compile(
    r"(?:^|_)(?:date|on|no|number|by|reason|type|section|cheque|status)(?:_|$)"
)


def _off(header: str) -> bool:
    return any(_OFF.search(one) for one in (key(header), header)) and not _NOT_OFF.search(
        key(header)
    )


def _share(header: str) -> bool:
    return "%" in header or re.search(r"(?:^|_)(?:rate|percent\w*)(?:_|$)", key(header)) is not None


# A heading they chose themselves says which of the two it is: "Left to pay" is what is left,
# "Total Fees" a whole bill.
_LEFT_WORD: Final[re.Pattern[str]] = re.compile(
    r"(?:^|_)(?:left|rest|balance|bal|pending|outstanding|dues?|remaining|remainder|unpaid"
    r"|owed|owing|owes|overdue|receivables?|to_(?:pay|collect|receive)|baa?ki|udhaa?ri?|o_?s|you_(?:ll|will)_get)(?:_|$)"
)
# What was left before this bill or this month.
_BEFORE: Final[re.Pattern[str]] = re.compile(
    r"(?:^|_)(?:opening|op|previous|prev|old|last)(?:_|$)|मागील|पिछल|जुनी|पुरान"
)
# Beside such a word: days, a number of things, one age of it, or the other side.
_NOT_LEFT: Final[re.Pattern[str]] = re.compile(
    r"\d|^not_due|^payable|_in$|(?<!dr)_cr$|(?:^|_)(?:since|months?|years?|weeks?|qty|quantity|bills"
    r"|invoices|orders|stock|count|nos|reason|type|nature|from|person|remarks?)(?:_|$)"
)
_LEFT_OWN: Final[re.Pattern[str]] = re.compile("बाकी|बाक़ी|बकाया|उधार|येणे|शिल्लक|शेष")


def _is_left(header: str) -> bool:
    said = key(header)
    if _BEFORE.search(said) or _BEFORE.search(header):
        return False
    return bool(_LEFT_WORD.search(said) or _NOT_YET.search(said) or _LEFT_OWN.search(header))


# "Due Amount" or "Udhar" can be all that fell due; "Balance" is what is left of it.
_DUE_ONLY: Final[re.Pattern[str]] = re.compile(
    r"^(?!.*(?:balance|pending|outstanding|remaining|net|left)).*(?:^|_)(?:dues?|udhaa?r)(?:_|$)"
)


def _left_too(header: str) -> bool:
    """A heading of no list of ours that says what is left: "Net Balance", "O/s", "शिल्लक"."""
    said = _said(header)
    if not _is_left(header) or _DAY_OWN.search(header) or "जमा" in header:
        return False
    if _NOT_LEFT.search(said) or _NO_SUM.search(said):
        return False
    return _NOT_YET.search(said) is not None or _CAME_IN.search(said) is None


# A word or a day beside a received amount says that something came in, or when; not how much.
_NO_AMOUNT: Final[re.Pattern[str]] = re.compile(r"\D+|\d{1,4}[-/. ]\w{1,9}[-/. ]\d{2,4}")
_SIDE: Final[re.Pattern[str]] = re.compile(
    r"(?:dr|cr|debit|credit)\.?|receivable|payable|you['’]?ll (?:get|give)", re.IGNORECASE
)
_AWAY: Final[re.Pattern[str]] = re.compile(r"\s*(?:c|payable|you['’]?ll give)", re.IGNORECASE)
_STATUS: Final[re.Pattern[str]] = re.compile(
    r"(?:(?:payment|paid|bill|invoice|fees?|dues?|collection|current)_)?status|payments?"
)
_REMARKS: Final[frozenset[str]] = frozenset({"remarks", "remark", "note", "notes", "comments"})
_SETTLED: Final[re.Pattern[str]] = re.compile(
    r"(?:fully?[ -]?)?paid(?: in full)?|received|cleared|settled|closed|भरले|जमा", re.IGNORECASE
)
_PARTLY: Final[re.Pattern[str]] = re.compile(
    r"part\w*(?:[ -](?:paid|payment|received))?|half paid", re.IGNORECASE
)
# "Paid by cheque", "Payment done", "Cancelled": the whole bill is not to be asked; "Not paid",
# "Will be paid on Friday" say nothing of the kind.
_PAID_WORD: Final[re.Pattern[str]] = re.compile(
    r"\b(?:paid|payment (?:received|recd|done)|cleared|settled|cancel\w*)\b", re.IGNORECASE
)
_DONE_WORD: Final[re.Pattern[str]] = re.compile(
    r"\b(?:received|recd|done|completed?|refunded|returned|written off)\b", re.IGNORECASE
)
_OPEN_WORD: Final[re.Pattern[str]] = re.compile(
    r"\b(?:not|yet|to be|will|no|pending|due|awaited|overdue|if|when|once|before|after)\b"
    r"|नाही|नहीं|बाकी",
    re.IGNORECASE,
)


def _side_of(own: str, sides: list[str], sums: list[str], headers: Sequence[str]) -> str | None:
    """The Dr/Cr column of an amount, where a sheet has one for each: all of them before
    their amounts, or else each beside its own, the one it stands behind first."""
    if len(sides) < 2 or own not in headers:
        return sides[0] if sides else None
    place = headers.index
    behind = {place(h) + 1: h for h in sums}
    before = {place(h) - 1: h for h in sums}
    of: dict[str, str | None]
    if all(place(side) in before for side in sides):
        of = {side: before[place(side)] for side in sides}
    else:
        of = {side: behind.get(place(side)) or before.get(place(side)) for side in sides}
    mine = [side for side in sides if of[side] == own]
    # None beside it: the one after the amount is the amount's own.
    at = place(own)
    return min(mine or sides, key=lambda h: (place(h) < at, place(h)))


@dataclass(frozen=True, slots=True)
class Understood:
    """Which heading holds what, and how the days are written."""

    columns: Mapping[str, str]
    got: tuple[str, ...] = ()  # what was received, taken off a bill's whole amount
    late: str | None = None  # days late, where there is no due day
    side: str | None = None  # Dr or Cr in a column of its own, beside the amount
    status: tuple[str, ...] = ()  # "Paid", beside an amount
    remarks: tuple[str, ...] = ()  # where the same may be said
    when: tuple[str, ...] = ()  # the day or the way it came in, beside a bill
    off: tuple[str, ...] = ()  # TDS, a discount, a credit note: off the bill too
    seen: tuple[str, ...] = ()  # what was received, beside what is left and no bill
    bill: bool = False  # the amount is a whole bill, or all that fell due
    twin: str | None = None  # a second column with the amount's own heading


def headings(rows: Sequence[Sequence[str]]) -> int:
    """Which of a file's first rows holds its headings: the first that names an amount and
    somebody; else the first with somebody and two more; else the first with words."""
    known = {
        **dict.fromkeys((*_LEFT, *_WHOLE, "debit"), "amount"),
        **dict.fromkeys((*_NAME, *_PHONE), "who"),
    }
    first = named = None
    for at, row in enumerate(rows):
        if first is None and any(cell.strip() for cell in row):
            first = at
        said = {
            known.get(_said(cell)) or ("amount" if _left_too(cell) else None)
            for cell in row
            if cell.strip()
        }
        if {"amount", "who"} <= said:
            return at
        if named is None and "who" in said and sum(bool(cell.strip()) for cell in row) > 2:
            named = at
    return named or first or 0


def understand(sheet: Sheet, chosen: Mapping[str, str] | None = None) -> Understood:
    """The columns of a list; ``chosen`` is what the person picked where we didn't know (an
    empty heading: there is none)."""
    by: dict[str, str] = {}
    for header in sheet.headers:
        by.setdefault(_said(header), header)
    cells = {
        header: [row[header] for row in sheet.rows if row.get(header)] for header in sheet.headers
    }
    now = datetime.now(UTC)

    def days(header: str) -> int:
        order = enquiry_dates.order_of(cells[header])
        return sum(_day(cell, order, now) is not None for cell in cells[header])

    def money(header: str) -> int:
        return sum(amount(cell) is not None for cell in cells[header])

    def sums(header: str) -> bool:
        return _mostly(cells[header], money(header))

    def rest(header: str) -> bool:
        """Amounts to pay, "-" or "Paid" where there is none."""
        none = sum(_CLEAR.fullmatch(cell) is not None for cell in cells[header])
        return _mostly(cells[header], money(header) + none)

    def pick(aliases: Iterable[str], taken: Iterable[str] = ()) -> list[str]:
        return [by[alias] for alias in aliases if alias in by and by[alias] not in taken]

    def sure(header: str) -> bool:
        """A heading that can mean one thing only, whatever stands under it: what can't be
        read there is said on its row. "Due" alone is a day or an amount."""
        return _said(header) not in ("due", "payment_due") and bool(cells[header])

    found: dict[str, str] = {}
    # "Overdue" alone is days or an amount: days where nothing else can stand in it.
    late = next(
        (h for h in pick(_LATE) if _said(h) != "overdue" or _only_days(sheet.rows, h)), None
    )

    def day_there(header: str) -> bool:
        """A bare number under "Due" is a spreadsheet's day only near today: 45,000 is money."""
        bare = [cell for cell in cells[header] if _BARE.fullmatch(cell)]
        return _mostly(cells[header], days(header)) and all(_near(cell, now) for cell in bare)

    def all_near(header: str) -> bool:
        return all(_near(cell, now) for cell in cells[header])

    due = next((h for h in pick(_DUE) if sure(h) or day_there(h)), None)
    if due is not None:
        found["due"] = due
        # The day numbers of a spreadsheet read as amounts too: a day is a day.
    taken = {name for name in (due, late) if name}
    known = pick(_LEFT, taken)
    whole = next((h for h in pick(_WHOLE, taken) if sums(h)), None)
    others = [h for h in sheet.headers if h not in (*taken, *known) and _left_too(h)]
    if whole is None:
        # "Rest" says too little alone: they are asked.
        others = [h for h in others if _said(h) not in ("rest", "left")]
    # "Pending: 2 bills" beside a balance: the one with amounts in it.
    left = next((h for h in (*known, *others) if rest(h)), None)
    left = left or next((h for h in known if sure(h)), None)
    if left is not None:
        found["amount"] = left
    elif whole is not None:
        found["amount"] = whole
    taken |= set(found.values())
    for name, aliases in (("phone", _PHONE), ("name", _NAME), ("ref", _REF), ("what", _WHAT)):
        # A column with nothing in it tells nothing: the next that fits does.
        fits = pick(aliases, taken)
        filled = next((h for h in fits if cells[h]), None)
        if filled is not None:
            found[name] = filled
            taken.add(filled)
    for name, header in (chosen or {}).items():
        if name not in COLUMNS:
            continue
        if not header:
            found.pop(name, None)
        elif header in sheet.headers:
            found = {k: v for k, v in found.items() if v != header}
            found[name] = header
            if name == "due":
                late = None
    if "due" in found or late in found.values():
        late = None
    own = found.get("amount", "")
    said = _said(own)
    taken = {*found.values(), late or ""}
    others = [h for h in sheet.headers if h not in taken and cells[h]]
    paid = [h for h in others if _came_in(h) or (_came_sum(h) and sums(h) and not all_near(h))]
    got = [h for h in paid if h == paid[0] or _said(h) in _GOT or sums(h)]
    status = tuple(h for h in others if h not in got and _STATUS.fullmatch(_said(h)))
    remarks = tuple(h for h in sheet.headers if cells[h] and _said(h) in _REMARKS)
    marks = [h for h in sheet.headers if cells[h] and all(map(_SIDE.fullmatch, cells[h]))]
    side = _side_of(own, marks, [h for h in sheet.headers if cells[h] and sums(h)], sheet.headers)
    twin = f"{own} (2)" if own and cells.get(f"{own} (2)") else None
    how = Understood(found, (), late, side, status, remarks, twin=twin)
    when = tuple(h for h in others if h not in got and _came_when(h))
    # A heading of their own beside a bill's whole amount is what is left of it.
    if said in _WHOLE or (said and whole is None and not _is_left(own)):
        place = sheet.headers.index
        off = [h for h in others if h not in got and _off(h)]
        # "Amount, Discount, Net Amount": off the last one already.
        gross = [place(h) for h in others if _said(h) in _WHOLE or _GROSS.search(_said(h))]
        off = [h for h in off if place(h) > place(own) or not any(at < place(h) for at in gross)]
        off = [h for h in off if not _share(h)] or off
        return replace(how, got=tuple(got), when=when, off=tuple(off), bill=True)
    if whole is not None:
        return how
    bill = _DUE_ONLY.search(key(own)) is not None
    return replace(how, seen=tuple(got), when=when if bill else (), bill=bill)


@dataclass(slots=True)
class Line:
    """One row of the list as read: ``fault`` says why it can't come in, ``notes`` what was
    left out of it, ``skip`` that there is nothing to collect in it."""

    row: int
    name: str | None = None
    phone: str | None = None
    amount: int = 0
    due: date | None = None
    # The day was counted back from "days late", so the same list says another one tomorrow.
    counted: bool = False
    ref: str | None = None
    what: str | None = None
    fault: str | None = None
    skip: str | None = None
    notes: list[str] = field(default_factory=list)


def plain(text: str) -> str:
    """Without the signs nobody sees (a stray null byte can't even be stored)."""
    return "".join(
        " " if one in "\t\r\n" else one
        for one in text
        if one in "\t\r\n" or unicodedata.category(one) not in ("Cc", "Cs")
    )


def _words(cell: str | None, limit: int) -> str | None:
    text = " ".join(plain(cell or "").split())[:limit]
    return text or None


def _received(cell: str, bill: int, *, dr_cr: bool, times: int) -> int | None:
    """The paise that came in for a bill. In an accounting program's sheet a receipt is a
    credit, "4000 Cr"; a minus or brackets can be money given back. None: not clear."""
    came = amount(cell, dr_cr=dr_cr, times=times)
    if came is None:
        return None
    if came > bill and came != amount(cell, dr_cr=True, times=times):
        return None  # "45.00 Cr" for a bill of ten thousand is no 45 crores
    if came >= 0:
        return came
    return -came if re.fullmatch(r"[^-(]*cr\.?\s*|cr\b[^-(]*", cell, re.IGNORECASE) else None


def _said_paid(row: Mapping[str, str], how: Understood, *, bill: bool) -> str | None:
    """Words that the money, or some of it, came in, and not how much: "Paid by cheque". A
    remark beside what is left tells of the past."""
    for header in (*how.status, *(how.remarks if bill else ())):
        cell = row.get(header) or ""
        word = _PAID_WORD.search(cell) or (header in how.status and _DONE_WORD.search(cell))
        if word and not _OPEN_WORD.search(cell) and not _PARTLY.fullmatch(cell):
            return cell
    return None


def _beside_left(
    row: Mapping[str, str],
    how: Understood,
    value: int,
    day_in: Callable[[Mapping[str, str], str], bool],
) -> str | None:
    """What stands under "Paid" beside what is left, where it says that this very money came
    in: "Yes", a day, as much again, or any of what fell due."""
    for header in how.seen:
        cell = row.get(header) or ""
        came = amount(cell, times=_times(header))
        if _YES.fullmatch(cell) or _SETTLED.fullmatch(cell) or day_in(row, header):
            return cell
        if value > 0 and came and (how.bill or abs(came) == value):
            return cell
    return None


def _taken_off(row: Mapping[str, str], how: Understood) -> dict[str, int] | str:
    """The paise that come off a bill by heading, or the fault: "10%" is no amount."""
    off: dict[str, int] = {}
    for header in how.off:
        cell = row.get(header) or ""
        less = amount(cell, times=_times(header))
        if _NOTHING.fullmatch(cell) or less == 0:
            continue
        if less is None or _share(header):
            return f"{_words(header, 24)} not read: {_words(cell, 24)}"
        off[header] = abs(less)
    return off


def _less_credit(found: Sequence[Line], credit: Sequence[tuple[Line, int]]) -> None:
    """A credit note or money on account in a row of its own comes off the same customer's
    bills, the first one first."""
    of: dict[str, list[Line]] = defaultdict(list)
    for line in found if credit else ():
        if line.amount and not line.fault and not line.skip:
            of[same_name(line.name) or line.phone or ""].append(line)
    for from_, paise in credit:
        for line in of[same_name(from_.name) or from_.phone or ""]:
            if line.phone and from_.phone and line.phone != from_.phone:
                continue
            off = min(paise, line.amount)
            paise -= off
            line.amount -= off
            line.notes.append(f"{rupees(off)} Cr of row {from_.row} taken off")
            if not line.amount:
                line.skip = "nothing"


_YES: Final[re.Pattern[str]] = re.compile(r"yes|y|true|done|full(?:y)?", re.IGNORECASE)


def lines(sheet: Sheet, how: Understood, *, country: str, now: datetime) -> list[Line]:
    """Every row of the list, by its number in the file itself: what Excel shows beside it."""
    at = how.columns
    dr_cr = accounts(
        row.get(header, "") for header in (at.get("amount", ""), *how.got) for row in sheet.rows
    )
    order = enquiry_dates.order_of(row.get(at.get("due", "")) for row in sheet.rows)
    times = _times(at.get("amount", ""))
    # Days under "Paid" say when, not how much; under "Paid amount" they are amounts.
    dated = {
        header
        for header in how.got
        if not _how_much(header)
        and any(_near(row.get(header) or "", now) for row in sheet.rows)
        and all(
            _near(row[header], now)
            for row in sheet.rows
            if row.get(header) and amount(row[header]) is not None
        )
    }
    orders = {
        header: enquiry_dates.order_of(row.get(header) for row in sheet.rows)
        for header in (*how.when, *how.seen)
    }

    def day_in(row: Mapping[str, str], header: str) -> bool:
        cell = row.get(header) or ""
        number = _BARE.fullmatch(cell) is not None
        return _near(cell, now) if number else _day(cell, orders[header], now) is not None

    # Plain rupees in the column: is "45.00 Cr" beside them crores, or a credit?
    in_rupees = any(
        re.fullmatch(r"[₹\s\d,.]+", row.get(at.get("amount", "")) or "")
        and (amount(row[at["amount"]]) or 0) >= 100 * PAISE
        for row in sheet.rows
    )
    credit: list[tuple[Line, int]] = []
    # Under no heading: where an amount's commas cut it into cells, its last ones stand here.
    beyond = [header for header in sheet.headers if re.fullmatch(r"Column \d+", header)]
    today = now.astimezone(enquiry_dates.IST).date()
    out: list[Line] = []
    numbers = sheet.numbers or range(1, len(sheet.rows) + 1)
    for number, row in zip(numbers, sheet.rows, strict=True):
        line = Line(number)
        out.append(line)
        name = _words(row.get(at.get("name", "")), 200)
        raw_phone = row.get(at.get("phone", ""))
        if any(_TOTAL.match(cell) for cell in row.values()) or (
            name and not raw_phone and _TOTAL_NAME.fullmatch(name)
        ):
            line.skip = "total"
            continue
        line.name = name
        line.phone = first_phone(raw_phone, default_country=country) if raw_phone else None
        cell = row.get(at.get("amount", ""))
        value = amount(cell, dr_cr=dr_cr, times=times)
        came_in = {header: plain(row.get(header) or "").strip() for header in how.got}
        came_in = {
            header: one
            for header, one in came_in.items()
            if not _NOTHING.fullmatch(one) and amount(one, times=_times(header)) != 0
        }
        if any(amount(one) and header not in dated for header, one in came_in.items()):
            # "Yes" or the day beside it adds nothing; "Paid" says it was all of it.
            came_in = {
                header: one
                for header, one in came_in.items()
                if _SETTLED.fullmatch(one) or not (header in dated or _NO_AMOUNT.fullmatch(one))
            }
        paid = list(came_in.values())
        line.ref = _words(row.get(at.get("ref", "")), REF_LIMIT)
        line.what = _words(row.get(at.get("what", "")), WHAT_LIMIT)
        if line.name is None and line.phone is None:
            line.fault = "No name and no number"
            continue
        if cell is None or not cell.strip():
            line.fault = "No amount"
            continue
        if value is None and _CLEAR.fullmatch(cell):
            line.skip = "nothing"
            continue
        crores = re.search(r"\bcr\.?\s*$|\dcr\.?\s*$", cell, re.IGNORECASE) is not None
        if value is None or (crores and value > 0 and in_rupees):
            line.fault = f"Amount not read: {_words(cell, 24)}"
            continue
        if re.fullmatch(r"\d{1,3}", cell.strip()) and any(row.get(header) for header in beyond):
            line.fault = "More cells than headings: write amounts without commas"
            continue
        if how.side and _AWAY.match(row.get(how.side) or ""):
            value = -abs(value)
        told = [row.get(header) or "" for header in (*how.status, *how.remarks)]
        settled = next((one for one in told if _SETTLED.fullmatch(one)), None)
        if settled and (how.bill or value <= 0):
            line.skip = "nothing"
            continue
        if settled:
            line.fault = f"Is it still to pay? It says: {_words(settled, 24)}"
            continue
        partly = next((one for one in told if _PARTLY.fullmatch(one)), None)
        if how.bill and partly and not paid:
            line.fault = f"Paid in part, not how much: {_words(partly, 24)}"
            continue
        if not paid and (word := _said_paid(row, how, bill=how.bill)):
            line.fault = f"Paid, not how much: {_words(word, 24)}"
            continue
        came_on = next(
            (row[h] for h in how.when if day_in(row, h) or _MODE.search(row.get(h) or "")), None
        )
        if came_on and not paid:
            line.fault = f"Paid, not how much: {_words(came_on, 24)}"
            continue
        again = amount(row.get(how.twin or ""), dr_cr=dr_cr, times=times)
        if again and (how.bill or again != value):
            line.fault = f"Two amounts: {_words(f'{cell} and {row[how.twin or ""]}', 40)}"
            continue
        beside = _beside_left(row, how, value, day_in)
        if beside:
            line.fault = f"Is it still to pay? Received: {_words(beside, 24)}"
            continue
        taken_off = _taken_off(row, how)
        if isinstance(taken_off, str):
            line.fault = taken_off
            continue
        for header, less in taken_off.items():
            value -= less
            line.notes.append(f"{_words(header, 24)} taken off: {rupees(less)}")
        if len(paid) > 1:
            # An advance and the rest, or the same money twice: only they know.
            line.fault = f"Received in {len(paid)} columns: {_words(' and '.join(paid), 40)}"
            continue
        if paid:
            [from_] = came_in
            came = _received(paid[0], value, dr_cr=dr_cr, times=_times(from_))
            if came is None or from_ in dated:
                # Something came in: the whole bill would ask for money already paid.
                line.fault = f"Received not read: {_words(paid[0], 24)}"
                continue
            value -= came
        if value <= 0:
            line.skip = "nothing"
            if value < 0:
                credit.append((line, -value))
            continue
        if value > AMOUNT_MAX:
            line.fault = f"Amount too big: {_words(cell, 24)}"
            continue
        line.amount = value
        if crores and not dr_cr:
            line.notes.append("Cr read as crores")
        if raw_phone and line.phone is None:
            line.notes.append(f"Number not read: {_words(raw_phone, 24)}")
        due = row.get(at.get("due", ""))
        if due:
            line.due = _day(due, order, now)
            if line.due is None:
                line.notes.append(f"Day not read: {_words(due, 24)}")
        elif how.late and (late := row.get(how.late)):
            days = _DAYS.match(late)
            if days is not None:
                line.due = today - timedelta(days=int(days.group(1)))
                line.counted = True
            elif not _NOTHING.fullmatch(late):
                line.notes.append(f"Days late not read: {_words(late, 24)}")
    _less_credit(out, credit)
    return out


def same_name(name: str | None) -> str:
    """A name to compare with: "M/s. Joshi  Dairy" and "joshi dairy" are one."""
    text = re.sub(r"^\s*m\s*/\s*s\.?\s*", "", name or "", flags=re.IGNORECASE)
    return " ".join(re.sub(r"[.,]+", " ", text).split()).casefold()
