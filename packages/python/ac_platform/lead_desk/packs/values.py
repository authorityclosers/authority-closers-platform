"""Strict, shared field normalization for forms, API and mapped source intake.

Money is exact rupees as a decimal string; lakh/crore are input conveniences,
never floating-point multipliers. Dates remain dates; datetimes require an offset.
Project identifiers must additionally be resolved inside the workspace by callers.
"""

from __future__ import annotations

import json
import re
from datetime import UTC, date, datetime
from decimal import Decimal, InvalidOperation
from uuid import UUID

from ac_platform.lead_desk.capture import normalise_phone
from ac_platform.lead_desk.packs.registry import FieldDefinition

type Value = str | bool | tuple[str, ...] | None
_UNITS = {
    "": 1,
    "k": 1000,
    "l": 100000,
    "lac": 100000,
    "lakh": 100000,
    "lakhs": 100000,
    "cr": 10000000,
    "crore": 10000000,
    "crores": 10000000,
}
_MONEY = re.compile(
    r"(?:₹|INR|Rs\.?)?\s*((?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+|"
    r"[0-9]{1,2}(?:,[0-9]{2})*,[0-9]{3})(?:\.[0-9]{1,9})?)\s*(k|l|lac|lakhs?|cr|crores?)?",
    re.IGNORECASE,
)
_NUMBER = re.compile(r"-?(?:0|[1-9][0-9]*)(?:\.[0-9]{1,6})?")


class InvalidField(ValueError):
    def __init__(self, key: str, message: str):
        self.key = key
        super().__init__(message)


def _decimal(raw: object, *, money: bool = False) -> Decimal:
    if isinstance(raw, bool) or not isinstance(raw, (str, int, float, Decimal)):
        raise ValueError("Enter a number.")
    text = str(raw).strip()
    if len(text) > 100:
        raise ValueError("This number is too large.")
    if money:
        match = _MONEY.fullmatch(text)
        if match is None:
            raise ValueError("Enter one amount, such as 80 lakh or 1.2 crore.")
        digits, unit = match.groups()
        value = Decimal(digits.replace(",", "")) * _UNITS[(unit or "").lower()]
    else:
        if _NUMBER.fullmatch(text) is None:
            raise ValueError("Enter a number with at most six decimal places.")
        value = Decimal(text)
    if not value.is_finite() or abs(value) > Decimal("999999999999999"):
        raise ValueError("This number is too large.")
    return value


def decimal_words(value: Decimal) -> str:
    return format(value, "f").rstrip("0").rstrip(".") if value % 1 else format(value, ".0f")


def normalise(definition: FieldDefinition, raw: object) -> Value:
    """None explicitly clears a value. Other invalid inputs never silently disappear."""
    if raw is None:
        return None
    try:
        kind = definition.type
        if kind == "yes_no":
            if type(raw) is not bool:
                raise ValueError("Choose Yes or No.")
            return raw
        if kind in {"number", "money_inr", "percent"}:
            amount = _decimal(raw, money=kind == "money_inr")
            if kind == "percent" and not 0 <= amount <= 100:
                raise ValueError("Enter a percentage from 0 to 100.")
            if kind == "money_inr" and amount % Decimal("0.01"):
                raise ValueError("Use at most two decimal places in rupees.")
            return decimal_words(amount)
        if kind in {"multi_select", "tags"}:
            if not isinstance(raw, (list, tuple)) or len(raw) > 100:
                raise ValueError("Choose at most 100 values.")
            if any(not isinstance(v, str) or not v.strip() or len(v.strip()) > 120 for v in raw):
                raise ValueError("Use nonempty values of at most 120 characters.")
            values = tuple(dict.fromkeys(v.strip() for v in raw))
            if kind == "multi_select" and not set(values) <= set(definition.options):
                raise ValueError("Choose values from this field's list.")
            return values or None
        if not isinstance(raw, str):
            raise ValueError("Enter text for this field.")
        value = raw.strip()
        if not value:
            return None
        if len(value) > 2000:
            raise ValueError("Use at most 2,000 characters.")
        if kind in {"select", "select_dynamic"}:
            if value not in definition.options:
                raise ValueError("Choose a value from this field's list.")
        elif kind == "date":
            if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
                raise ValueError("Use a date, such as 2026-12-04.")
            value = date.fromisoformat(value).isoformat()
        elif kind == "datetime":
            try:
                moment = datetime.fromisoformat(value)
            except ValueError:
                raise ValueError("Enter a valid date and time, including its time zone.") from None
            if moment.tzinfo is None or moment.utcoffset() is None:
                raise ValueError("Include the time zone with this date and time.")
            value = moment.astimezone(UTC).isoformat()
        elif kind == "phone":
            phone = normalise_phone(value)
            if phone is None:
                raise ValueError("Enter a phone number with its country code.")
            value = phone
        elif kind == "link_project":
            value = str(UUID(value))
        elif kind == "text" and any(ord(c) < 32 and c not in "\n\t" for c in value):
            raise ValueError("Remove control characters from this text.")
        return value
    except (ValueError, InvalidOperation, OverflowError) as error:
        raise InvalidField(definition.key, str(error)) from None


def export_value(definition: FieldDefinition, value: Value, role: str) -> str | None:
    """One export projection; sensitive values are omitted even for an admin."""
    if not definition.can_export(role):
        return None
    if value is None:
        return ""
    text = (
        json.dumps(list(value), ensure_ascii=False)
        if isinstance(value, tuple)
        else "Yes"
        if value is True
        else "No"
        if value is False
        else value
    )
    # Normalised decimal literals are safe spreadsheet numbers. Escaping their
    # minus sign would turn valid negative values into text our importer rejects.
    if definition.type in {"number", "money_inr", "percent"} and _NUMBER.fullmatch(text):
        return text
    # Spreadsheet cells must not execute untrusted text as a formula.
    return "'" + text if re.match(r"^[\t\r]|^\s*[=+\-@＝＋－＠]", text) else text


def ad_value(definition: FieldDefinition, value: Value) -> None:
    """Pack/custom values have no ad-platform authority. Core conversion mapping stays separate."""
    return None


def from_cell(definition: FieldDefinition, raw: object) -> object:
    """CSV/form cells have strings; REST patches continue to require typed booleans/lists."""
    if (
        isinstance(raw, (list, tuple))
        and len(raw) == 1
        and definition.type not in {"multi_select", "tags"}
    ):
        raw = raw[0]
    if not isinstance(raw, str):
        return raw
    value = raw.strip()
    if not value:
        return None
    if definition.type == "yes_no":
        lowered = value.casefold()
        if lowered in {"yes", "true"}:
            return True
        if lowered in {"no", "false"}:
            return False
    if definition.type in {"multi_select", "tags"}:
        if value.startswith("["):
            try:
                parsed: object = json.loads(value)
                return parsed
            except ValueError:
                raise InvalidField(definition.key, "Enter a valid list of values.") from None
        return tuple(v.strip() for v in re.split(r"[;,]", value) if v.strip())
    return value
