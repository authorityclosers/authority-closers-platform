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

None of them: nothing is known, and whoever shows an amount all the same says that it is a
guess.

Pure: no database and no clock. ``revenue.last_sales`` reads the amounts.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Final, Literal

# Sales with an amount before their average says what one is worth.
MIN_SALES: Final = 5
# Better than nothing where nobody typed anything.
FEW_SALES: Final = 3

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


def round_money(exact: float) -> int:
    """To ₹100, as every place shows it; a small amount to the rupee."""
    return round(exact / 100) * 100 if exact >= 1_000 else max(1, round(exact))


def average(amounts: Sequence[int]) -> int:
    return round_money(sum(amounts) / len(amounts))


def one_sale(amounts: Sequence[int], typed: int | None, *, earns: Earns | None = None) -> OneSale:
    stays, part = earns != "all", earns == "part"
    enough = len(amounts) >= MIN_SALES
    if typed and (stays or not enough):
        return OneSale(typed, "typed", 0, True, stays, part)
    if enough:
        return OneSale(average(amounts), "own", len(amounts), stays, stays, part)
    if len(amounts) >= FEW_SALES:
        return OneSale(average(amounts), "few", len(amounts), True, stays, part)
    return OneSale(None, None, 0, True, stays, part)


__all__ = [
    "FEW_SALES",
    "MIN_SALES",
    "Earns",
    "OneSale",
    "Source",
    "average",
    "one_sale",
    "round_money",
]
