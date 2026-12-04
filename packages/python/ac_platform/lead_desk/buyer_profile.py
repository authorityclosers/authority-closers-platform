"""Buyer profile contracts for Neeti parity P1-1 (web atlas W-A-192/193).

Pure validation, with no score, storage or provider activation. Money is whole
INR, read with Decimal rather than binary floats. An omitted edit stays put;
an explicit null clears a field. Call/form adapters use the same contract.
"""

from __future__ import annotations

import re
from decimal import Decimal
from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

PROFILE_VERSION = "buyer-profile/1"
MAX_RUPEES = 1_000_000_000_000
Bhk = Literal["1_bhk", "2_bhk", "3_bhk", "4_bhk", "plot_land", "penthouse_villa"]
Timeline = Literal["immediate", "within_30_days", "30_60_days", "60_90_days", "more_than_90_days"]
Finance = Literal["pre_approved_loan", "self_funded", "loan_required"]
Persona = Literal["end_user", "investor"]
Purpose = Literal["self_use", "investment", "rental_income"]
Rupees = Annotated[int, Field(strict=True, ge=0, le=MAX_RUPEES)]
Place = Annotated[str, Field(max_length=200)]


class BuyerValueError(ValueError):
    """Stable, content-free error code, safe for capture diagnostics."""

    def __init__(self, code: str) -> None:
        self.code = code
        super().__init__(code)


class BuyerProfile(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, str_strip_whitespace=True)

    bhk_preferences: tuple[Bhk, ...] = Field(default=(), max_length=6)
    budget_min: Rupees | None = None
    budget_max: Rupees | None = None
    purchase_timeline: Timeline | None = None
    finance_readiness: Finance | None = None
    buyer_persona: Persona | None = None
    buying_purpose: Purpose | None = None
    preferred_location: Place | None = None
    current_location: Place | None = None
    occupation: Place | None = None

    @field_validator("bhk_preferences", mode="before")
    @classmethod
    def _bhk(cls, value: object) -> object:
        if value is None:
            return ()
        if not isinstance(value, (list, tuple)) or any(not isinstance(v, str) for v in value):
            raise ValueError("Choose BHK preferences as a list.")
        return tuple(dict.fromkeys(value))

    @field_validator("preferred_location", "current_location", "occupation")
    @classmethod
    def _text(cls, value: str | None) -> str | None:
        if value is None:
            return None
        if "\x00" in value:
            raise ValueError("Invalid text.")
        return " ".join(value.split()) or None

    @model_validator(mode="after")
    def _budget(self) -> Self:
        if (
            self.budget_min is not None
            and self.budget_max is not None
            and self.budget_min > self.budget_max
        ):
            raise ValueError("Minimum budget must not exceed maximum budget.")
        return self


def apply_patch(current: BuyerProfile, values: dict[str, object]) -> BuyerProfile:
    """Validate the merged profile too: a partial edit cannot invert its old range."""
    # Validate field names and types before merging. Do not use model_copy(update=...),
    # which bypasses validation, or ignore explicit nulls in a person's edit.
    BuyerProfile.model_validate(values)
    return BuyerProfile.model_validate({**current.model_dump(), **values})


_UNITS = {
    "": 1,
    "k": 1_000,
    "thousand": 1_000,
    "l": 100_000,
    "lac": 100_000,
    "lacs": 100_000,
    "lakh": 100_000,
    "lakhs": 100_000,
    "लाख": 100_000,
    "cr": 10_000_000,
    "crore": 10_000_000,
    "crores": 10_000_000,
    "करोड़": 10_000_000,
    "कोटी": 10_000_000,
}
_UNIT = "|".join(sorted((u for u in _UNITS if u), key=len, reverse=True))
# Accept ungrouped digits, Western grouping, or Indian grouping. Never silently
# turn a decimal comma, a negative, a date or unrelated prose into a budget.
_DIGITS = r"(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]{1,2}(?:,[0-9]{2})*,[0-9]{3}|[0-9]+)"
_AMOUNT = rf"({_DIGITS}(?:\.[0-9]{{1,2}})?)\s*({_UNIT})?"
_SINGLE = re.compile(rf"{_AMOUNT}\Z")
_RANGE = re.compile(rf"{_AMOUNT}\s*(?:-|to)\s*{_AMOUNT}\Z")
_LOWER = re.compile(r"(?:above|over|at least|minimum|min)\s+(.+)\Z")
_UPPER = re.compile(r"(?:under|below|up to|upto|maximum|max)\s+(.+)\Z")


def _money(number: str, unit: str | None) -> int:
    amount = Decimal(number.replace(",", "")) * _UNITS[unit or ""]
    if amount != amount.to_integral_value():
        raise BuyerValueError("budget_whole_rupees")
    if not 0 <= amount <= MAX_RUPEES:
        raise BuyerValueError("budget_out_of_range")
    return int(amount)


def budget_range(raw: object) -> tuple[int | None, int | None]:
    """Read an explicit budget answer, retaining open ends and the stated order.

    "80 lakh to 1 crore" -> (8000000, 10000000); "under 50 L" ->
    (None, 5000000). A missing unit borrows the other endpoint's unit only for
    ascending abbreviated ranges, e.g. "80-90 lakh", never "80-1 crore".
    "Under"/"above" follow the existing Lead Desk's inclusive band convention.
    """
    if isinstance(raw, bool) or not isinstance(raw, (str, int, Decimal)):
        raise BuyerValueError("budget_shape")
    if isinstance(raw, str) and len(raw) > 120:
        raise BuyerValueError("budget_too_long")
    words = " ".join(str(raw).casefold().split())
    words = re.sub(r"₹|\brs\.?\s*|\binr\b", "", words).strip()
    words = re.sub(r"[–—−]", "-", words)
    # A digit followed by a currency sign/unit is allowed, prose around it is not.
    bounded = _UPPER.fullmatch(words)
    lower = _LOWER.fullmatch(words)
    if bounded or lower or words.endswith("+"):
        bound = bounded or lower
        inner = bound.group(1) if bound is not None else words[:-1].strip()
        match = _SINGLE.fullmatch(inner)
        if match is None:
            raise BuyerValueError("budget_format")
        amount = _money(*match.groups())
        return (None, amount) if bounded else (amount, None)
    span = _RANGE.fullmatch(words)
    if span:
        left, left_unit, right, right_unit = span.groups()
        if not left_unit and right_unit:
            if Decimal(left.replace(",", "")) > Decimal(right.replace(",", "")):
                raise BuyerValueError("budget_ambiguous_unit")
            left_unit = right_unit
        elif left_unit and not right_unit:
            raise BuyerValueError("budget_ambiguous_unit")
        low, high = _money(left, left_unit), _money(right, right_unit)
        if low > high:
            raise BuyerValueError("budget_reversed")
        return low, high
    match = _SINGLE.fullmatch(words)
    if match is None:
        raise BuyerValueError("budget_format")
    amount = _money(*match.groups())
    return amount, amount


_BHK: dict[str, Bhk] = {
    "1": "1_bhk",
    "1 bhk": "1_bhk",
    "1_bhk": "1_bhk",
    "2": "2_bhk",
    "2 bhk": "2_bhk",
    "2_bhk": "2_bhk",
    "3": "3_bhk",
    "3 bhk": "3_bhk",
    "3_bhk": "3_bhk",
    "4": "4_bhk",
    "4+": "4_bhk",
    "4 bhk": "4_bhk",
    "4+ bhk": "4_bhk",
    "4_bhk": "4_bhk",
    "plot": "plot_land",
    "land": "plot_land",
    "plot/land": "plot_land",
    "plot_land": "plot_land",
    "penthouse": "penthouse_villa",
    "villa": "penthouse_villa",
    "penthouse/villa": "penthouse_villa",
    "penthouse_villa": "penthouse_villa",
}


def bhk_preferences(raw: object) -> tuple[Bhk, ...]:
    if isinstance(raw, str):
        if len(raw) > 200:
            raise BuyerValueError("bhk_too_long")
        parts: list[object] = re.split(r",|;|\band\b|\bor\b", raw.casefold())
    elif isinstance(raw, (tuple, list)) and len(raw) <= 12:
        parts = list(raw)
    else:
        raise BuyerValueError("bhk_shape")
    result: list[Bhk] = []
    for part in parts:
        if not isinstance(part, str):
            raise BuyerValueError("bhk_choice")
        choice = _BHK.get(" ".join(part.casefold().split()))
        if choice is None:
            raise BuyerValueError("bhk_choice")
        if choice not in result:
            result.append(choice)
    return tuple(result)
