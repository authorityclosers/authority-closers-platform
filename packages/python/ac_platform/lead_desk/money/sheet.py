"""An outstanding list as the company has it, read row by row. Pure: no database.

The columns are told by their headings (Tally, Busy, Vyapar and hand-made sheets write them
their own way, in English, Hindi or Marathi) and by what stands under them: a "Due" column can
hold a day or an amount. What a row says is never guessed: an amount that can't be read is a
fault named on its row, and a day that can't be read is left out and said."""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Final, Literal

from ac_platform.lead_desk import enquiry_dates
from ac_platform.lead_desk.capture import ALIASES, Sheet, first_phone, key
from ac_platform.lead_desk.money.amounts import AMOUNT_MAX, PAISE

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
    "ledger",
    "particulars",
    *ALIASES["name"],
    *ALIASES["company"],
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
    "pending_amount",
    "amount_pending",
    "pending_amt",
    "pending",
    "outstanding_amount",
    "amount_outstanding",
    "total_outstanding",
    "net_outstanding",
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
    "unpaid",
    "receivable",
    "receivables",
    "to_collect",
    "baki",
    "baaki",
    "udhari",
    "udhar",
    "due",
)
# The whole of a bill: what was received is taken off, when the sheet has that too.
_WHOLE: Final[tuple[str, ...]] = (
    "amount",
    "amt",
    "bill_amount",
    "bill_amt",
    "invoice_amount",
    "invoice_value",
    "invoice_amt",
    "net_amount",
    "total_amount",
    "grand_total",
    "total",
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
    "तारीख": "due_date",
    "देय तारीख": "due_date",
    "बिल नंबर": "bill_no",
    "बिल क्रमांक": "bill_no",
}
_TOTAL: Final[re.Pattern[str]] = re.compile(
    r"^\s*(?:grand\s+|sub[\s-]*|net\s+)?totals?\s*:?\s*$|^\s*(?:एकूण|कुल)\s*:?\s*$", re.IGNORECASE
)
_AMOUNT: Final[re.Pattern[str]] = re.compile(
    r"^(?P<open>\()?\s*(?P<sign>-)?\s*(?:₹|rs\.?|inr)?\s*(?P<minus>-)?\s*"
    r"(?P<number>\d[\d,\s]*(?:\.\d+)?|\.\d+)(?:e(?P<power>[+]?\d{1,2}))?"
    r"\s*(?P<unit>k|thousand|हजार|l|lac|lacs|lakh|lakhs|लाख|crore|crores|कोटी|करोड़)?"
    r"\s*(?:/-|/=|₹|rs\.?|inr|only)?\s*(?P<side>dr\.?|cr\.?)?\s*(?P<close>\))?\s*(?:/-)?$",
    re.IGNORECASE,
)
_UNITS: Final[dict[str, int]] = {
    "k": 1_000,
    "thousand": 1_000,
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


# "12,000.00 Dr": the sheet of an accounting program, where "Cr" is never crores.
_ACCOUNTS: Final[re.Pattern[str]] = re.compile(
    r"\d\s*dr\.?\s*\)?\s*$|\d,\d{3}(?:\.\d+)?\s*cr\.?\s*\)?\s*$", re.IGNORECASE
)


# What people write where nothing came in yet.
_DAYS: Final[re.Pattern[str]] = re.compile(r"^\s*(\d{1,4})\s*(days?)?\s*$", re.IGNORECASE)
_NOTHING: Final[re.Pattern[str]] = re.compile(
    r"[\s\-–—.]*|nil|n\.?/?a\.?|none|no|nothing|not (?:yet|paid|received)|unpaid|pending|नाही|नहीं",
    re.IGNORECASE,
)


def accounts(cells: Iterable[str]) -> bool:
    """Whether a column of amounts is written Dr and Cr."""
    return any(_ACCOUNTS.search(cell) for cell in cells)


def amount(cell: str | None, *, dr_cr: bool = False) -> int | None:
    """The paise in a cell ("1,20,000.50 Dr", "₹1.2 L", "50000/-"); below nothing when it
    is the other way round (Cr, a minus or brackets: they paid ahead). None: no amount.
    ``dr_cr``: the column is written Dr and Cr, so "45.00 Cr" is forty-five rupees."""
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
    side = (found["side"] or "").lower().rstrip(".")
    if side == "cr" and not dr_cr and 0 < value < 100 and "," not in found["number"]:
        # "1.5 Cr" is crores; "12,000.00 Cr" is an accounting program's credit.
        value, side = value * _UNITS["crore"], ""
    away = bool(found["sign"] or found["minus"] or found["open"]) or side == "cr"
    paise = int((value * PAISE).quantize(Decimal(1), rounding=ROUND_HALF_UP))
    return -paise if away else paise


def _said(header: str) -> str:
    """A heading as one word: "Party's Name" is party_s_name, "बाकी" its English one."""
    own = _OWN_WORDS.get(" ".join(header.split()))
    return own or re.sub(r"_(?:rs|inr|in_rs|in_inr)$", "", key(header))


def _day(cell: str | None, order: enquiry_dates.Order | None, now: datetime) -> date | None:
    read = enquiry_dates.read(cell, order, now=now + _AHEAD)
    return read.astimezone(enquiry_dates.IST).date() if read is not None else None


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


@dataclass(frozen=True, slots=True)
class Understood:
    """Which heading holds what, and how the days are written."""

    columns: Mapping[str, str]
    got: tuple[str, ...] = ()  # what was received, taken off a bill's whole amount
    late: str | None = None  # days late, where there is no due day


def headings(rows: Sequence[Sequence[str]]) -> int:
    """Which of a file's first rows holds its headings: the first that names an amount and
    somebody; else the first with words."""
    known = {
        **dict.fromkeys((*_LEFT, *_WHOLE), "amount"),
        **dict.fromkeys((*_NAME, *_PHONE), "who"),
    }
    first = None
    for at, row in enumerate(rows):
        if first is None and any(cell.strip() for cell in row):
            first = at
        said = {known.get(_said(cell)) for cell in row if cell.strip()}
        if {"amount", "who"} <= said:
            return at
    return first or 0


def understand(sheet: Sheet, chosen: Mapping[str, str] | None = None) -> Understood:
    """The columns of a list; ``chosen`` is what the person picked where we didn't know (an
    empty heading: there is none)."""
    by: dict[str, str] = {}
    for header in sheet.headers:
        by.setdefault(_said(header), header)
    cells = {
        header: [row[header] for row in sheet.rows[:200] if row.get(header)]
        for header in sheet.headers
    }
    now = datetime.now(UTC)

    def days(header: str) -> int:
        order = enquiry_dates.order_of(cells[header])
        return sum(_day(cell, order, now) is not None for cell in cells[header])

    def money(header: str) -> int:
        return sum(amount(cell) is not None for cell in cells[header])

    def pick(aliases: Iterable[str], taken: Iterable[str] = ()) -> list[str]:
        return [by[alias] for alias in aliases if alias in by and by[alias] not in taken]

    def sure(header: str) -> bool:
        """A heading that can mean one thing only, whatever stands under it: what can't be
        read there is said on its row. "Due" alone is a day or an amount."""
        return _said(header) != "due" and bool(cells[header])

    found: dict[str, str] = {}
    # "Overdue" alone is days or an amount: days where nothing else can stand in it.
    late = next(
        (h for h in pick(_LATE) if _said(h) != "overdue" or _only_days(sheet.rows, h)), None
    )
    due = next((h for h in pick(_DUE) if sure(h) or _mostly(cells[h], days(h))), None)
    if due is not None:
        found["due"] = due
        # The day numbers of a spreadsheet read as amounts too: a day is a day.
    taken = {name for name in (due, late) if name}
    left = next((h for h in pick(_LEFT, taken) if sure(h) or _mostly(cells[h], money(h))), None)
    whole = next((h for h in pick(_WHOLE, taken) if _mostly(cells[h], money(h))), None)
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
    got: list[str] = []
    if _said(found.get("amount", "")) in _WHOLE:
        paid = [h for h in pick(_GOT, {*found.values(), late or ""}) if cells[h]]
        got = [h for h in paid if h == paid[0] or _mostly(cells[h], money(h))]
    return Understood(found, tuple(sorted(got, key=sheet.headers.index)), late)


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


def _received(cell: str, bill: int, *, dr_cr: bool) -> int | None:
    """The paise that came in for a bill. In an accounting program's sheet a receipt is a
    credit, "4000 Cr"; a minus or brackets can be money given back. None: not clear."""
    came = amount(cell, dr_cr=dr_cr)
    if came is None:
        return None
    if came > bill and came != amount(cell, dr_cr=True):
        return None  # "45.00 Cr" for a bill of ten thousand is no 45 crores
    if came >= 0:
        return came
    return -came if re.fullmatch(r"[^-(]*cr\.?\s*", cell, re.IGNORECASE) else None


def lines(sheet: Sheet, how: Understood, *, country: str, now: datetime) -> list[Line]:
    """Every row of the list, by its number in the file itself: what Excel shows beside it."""
    at = how.columns
    dr_cr = accounts(
        row.get(header, "") for header in (at.get("amount", ""), *how.got) for row in sheet.rows
    )
    order = enquiry_dates.order_of(row.get(at.get("due", "")) for row in sheet.rows)
    today = now.astimezone(enquiry_dates.IST).date()
    out: list[Line] = []
    numbers = sheet.numbers or range(1, len(sheet.rows) + 1)
    for number, row in zip(numbers, sheet.rows, strict=True):
        line = Line(number)
        out.append(line)
        name = _words(row.get(at.get("name", "")), 200)
        if any(_TOTAL.match(cell) for cell in row.values()):
            line.skip = "total"
            continue
        line.name = name
        raw_phone = row.get(at.get("phone", ""))
        line.phone = first_phone(raw_phone, default_country=country) if raw_phone else None
        cell = row.get(at.get("amount", ""))
        value = amount(cell, dr_cr=dr_cr)
        paid = [plain(row.get(header) or "").strip() for header in how.got]
        paid = [one for one in paid if not _NOTHING.fullmatch(one) and amount(one) != 0]
        line.ref = _words(row.get(at.get("ref", "")), REF_LIMIT)
        line.what = _words(row.get(at.get("what", "")), WHAT_LIMIT)
        if line.name is None and line.phone is None:
            line.fault = "No name and no number"
            continue
        if cell is None or not cell.strip():
            line.fault = "No amount"
            continue
        if value is None:
            line.fault = f"Amount not read: {_words(cell, 24)}"
            continue
        if len(paid) > 1:
            # An advance and the rest, or the same money twice: only they know.
            line.fault = f"Received in {len(paid)} columns: {_words(' and '.join(paid), 40)}"
            continue
        if paid:
            came = _received(paid[0], value, dr_cr=dr_cr)
            if came is None:
                # Something came in: the whole bill would ask for money already paid.
                line.fault = f"Received not read: {_words(paid[0], 24)}"
                continue
            value -= came
        if value <= 0:
            line.skip = "nothing"
            continue
        if value > AMOUNT_MAX:
            line.fault = f"Amount too big: {_words(cell, 24)}"
            continue
        line.amount = value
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
    return out


def same_name(name: str | None) -> str:
    """A name to compare with: "M/s. Joshi  Dairy" and "joshi dairy" are one."""
    text = re.sub(r"^\s*m\s*/\s*s\.?\s*", "", name or "", flags=re.IGNORECASE)
    return " ".join(re.sub(r"[.,]+", " ", text).split()).casefold()
