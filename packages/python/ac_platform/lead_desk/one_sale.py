"""What one sale of a company is worth: one figure for Home's estimate, for what a month's
target takes and for the revenue leakage report.

In this order:

1. what the company typed ("What does one flat sell for?", Home, Team controls). It counts for
   good wherever a sale's amount may not be what the company earns: a broker or an agent, and
   every company that has not said what it sells (``Earns``);
2. the average of its own last sales, from five sales with an amount on. It comes first only
   where the trade is known to earn the whole sale;
3. the average of three or four sales, where nobody typed anything. The leakage report does
   not count with so few.

None of them: nothing is known, and nobody shows an amount: the page says how many leads.

Where the sales lie far apart (the highest more than three times the lowest) an average says
what no sale brought, and one big order moves it. There the middle sale stands for it, with the
lowest and the highest beside it (``apart``). What one lead is worth beside the usual: ``worth.py``.

Pure: no database and no clock. ``revenue.last_sales`` reads the amounts.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from statistics import median_low
from typing import Final, Literal

# Sales with an amount before their average says what one is worth.
MIN_SALES: Final = 5
# Better than nothing where nobody typed anything.
FEW_SALES: Final = 3
# The highest sale more than this many times the lowest: there is no one price.
FAR_APART: Final = 3

Source = Literal["own", "typed", "few"]
# Whose money the amount of a sale is, by the trade the company named: a "part" of it (a broker's
# Won lead may carry the price of the whole flat), or "all" of it. None: it has not said.
Earns = Literal["part", "all"]


@dataclass(frozen=True, slots=True)
class OneSale:
    amount: int | None
    source: Source | None
    # How many sales the average is of; 0 where it is none.
    sales: int
    # Whether an amount somebody types now would count.
    can_type: bool
    # What was typed counts for good, however many sales there are (1).
    stays: bool = False
    # One sale is worth what the company earns on it, not the price of what it sold.
    part: bool = False
    # The lowest and the highest of the sales ``amount`` stands for, where they lie far apart.
    low: int | None = None
    high: int | None = None

    @property
    def apart(self) -> bool:
        return self.low is not None


def round_money(exact: float) -> int:
    """To ₹100, as every place shows it; a small amount to the rupee."""
    return round(exact / 100) * 100 if exact >= 1_000 else max(1, round(exact))


def far_apart(amounts: Sequence[int]) -> bool:
    return bool(amounts) and max(amounts) > FAR_APART * min(amounts)


def exact(amounts: Sequence[int]) -> float:
    """What these sales say one is worth: their average, or, where they lie far apart, the
    middle one (the lower of two), which no single big order can pull up."""
    return median_low(amounts) if far_apart(amounts) else sum(amounts) / len(amounts)


def average(amounts: Sequence[int]) -> int:
    return round_money(exact(amounts))


def one_sale(amounts: Sequence[int], typed: int | None, *, earns: Earns | None = None) -> OneSale:
    stays, part = earns != "all", earns == "part"
    enough = len(amounts) >= MIN_SALES
    if typed and (stays or not enough):
        return OneSale(typed, "typed", 0, True, stays, part)
    ends = (min(amounts), max(amounts)) if far_apart(amounts) else (None, None)
    if enough:
        return OneSale(average(amounts), "own", len(amounts), stays, stays, part, *ends)
    if len(amounts) >= FEW_SALES:
        return OneSale(average(amounts), "few", len(amounts), True, stays, part, *ends)
    return OneSale(None, None, 0, True, stays, part)


__all__ = [
    "FAR_APART",
    "FEW_SALES",
    "MIN_SALES",
    "Earns",
    "OneSale",
    "Source",
    "average",
    "exact",
    "far_apart",
    "one_sale",
    "round_money",
]
