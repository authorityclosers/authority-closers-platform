"""What one open lead may bring: one rule for Home's estimate, the leakage report and the
lead's own page. The first of these that is known:

1. an amount a person put on the lead, the sum of the products it wants (products/wants.py) or
   the price quoted to it, whichever is newest; else the one the file or the message it came in
   has for it;
2. how many pieces it wants, times the company's price for that many (``prices_of``). Where a
   person says how many after a quote, or for a lead whose file has an amount, theirs is newer;
3. what its own kind of sale brought, from five such sales on: its product, else its list, else
   inbound or cold. Only where the company's sales lie far apart (``one_sale.apart``);
4. the company's usual sale (``one_sale``);
5. nothing. Then a page says how many leads there are, and no rupees.

A company with one usual price has 4 for every lead, as before: a quote, a form's number or a
kind of sale changes nothing there, only an amount somebody gave a lead to say what it may
bring. A broker earns a part of a sale, so neither what he quoted nor the price of what the
lead wants is what it brings him.

It is an estimate. What a sale brought is the Won lead's own amount (``LeadDealAmount``), and
no estimate ever takes its place.

Pure: no database and no clock. ``worths`` reads the facts.
"""

from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Final, Literal, NamedTuple

from ac_platform.lead_desk.capture import flatten, key
from ac_platform.lead_desk.facets import value_band
from ac_platform.lead_desk.one_sale import MIN_SALES, Earns, OneSale, average
from ac_platform.lead_desk.products.catalogue import (
    LINES_MAX,
    PIECES_MAX,
    PRICE_MAX,
    Line,
    each_of,
    usual_lines,
)

AMOUNT_MAX: Final = PRICE_MAX
# A number of pieces from a form counts by itself up to this many times the list's last line.
# A larger one waits until somebody puts it on the lead.
FORM_TIMES: Final = 10

From = Literal["set", "quoted", "file", "pieces", "kind", "usual"]
PiecesFrom = Literal["person", "form"]


def prices_of(config: Mapping[str, Any], earns: Earns | None = None) -> tuple[Line, ...]:
    """The usual product's prices, the fewest pieces first; empty where one price is enough, and
    for a broker (``earns``): a price of what he sells is not what he earns on it."""
    return () if earns == "part" else usual_lines(config)


# ----- what a form or a file says -------------------------------------------------------

_PIECES: Final = frozenset({"quantity", "quantities", "qty", "pieces", "pcs", "copies", "nos"})
_ASKED: Final = frozenset(
    {"need", "needed", "want", "wanted", "require", "required", "order", "buy", "looking"}
)
# Beside one of those words, these make it another number than what the lead wants.
_OTHER: Final = frozenset(
    {
        *(
            "min",
            "minimum",
            "max",
            "maximum",
            "stock",
            "sold",
            "current",
            "old",
            "previous",
            "last",
        ),
        *("people", "persons", "employees", "staff", "members", "times", "calls", "rooms", "id"),
        *("days", "weeks", "months", "years"),
    }
)
_COUNT = re.compile(
    r"\A(?:about |around |approx\.? |more than |over |above |at least )?"
    r"(\d{1,3}(?:,\d{2,3})+|\d{1,7})"
    r"(?:\.0+)?(?:\s*(?:-|–|—|to)\s*(\d[\d,]*))?\s*\+?\s*(?:[a-z][a-z .]{0,24})?\Z",
    re.IGNORECASE,
)
# A number with one of these is money, a size, a time or so many times more: a person says it.
_NOT_PIECES = re.compile(
    r"(?<![a-z])(?:rs|inr|rupees?|k|lakhs?|lacs?|crores?|cr|days?|weeks?|months?"
    r"|dozens?|hundreds?|thousands?|gross)(?![a-z])"
)
# The amounts here are rupees: one in another currency, or less than nothing, is none of them.
_NOT_RUPEES = re.compile(
    r"\A\s*[-–—−(]|[$€£¥]"
    r"|(?<![a-z])(?:usd|eur|gbp|aed|sgd|aud|cad|dollars?|euros?|pounds?|dirhams?)(?![a-z])",
    re.IGNORECASE,
)
# This one says it in as many words, so it counts at every company, as a person's own word does.
MAY_BRING: Final = "may_bring"
_AMOUNTS: Final = frozenset(
    {
        "expected_amount",
        "expected_value",
        "deal_amount",
        "deal_value",
        "order_amount",
        "order_value",
        "quoted_amount",
        "quoted_price",
        "sale_value",
    }
)


def _asks_pieces(name: str) -> bool:
    words = set(key(name).split("_"))
    if words & _OTHER:
        return False
    return bool(words & _PIECES) or ({"how", "many"} <= words and bool(words & _ASKED))


def pieces_in(text: object) -> int | None:
    """How many pieces an answer names: "50", "50 copies", "25 to 50" (the fewer), "100+"."""
    if isinstance(text, bool) or text is None:
        return None
    said = " ".join(str(text).split()).lower()
    match = None if _NOT_PIECES.search(said) else _COUNT.match(said)
    if match is None:
        return None
    pieces = min(int(end.replace(",", "")) for end in match.groups() if end)
    return pieces if 1 <= pieces <= PIECES_MAX else None


def pieces_of(payload: Any) -> int | None:
    """How many the lead asked for, in the form or the file it came with."""
    if not isinstance(payload, Mapping):
        return None
    for name, value in flatten(payload).items():
        if _asks_pieces(str(name)) and (pieces := pieces_in(value)) is not None:
            return pieces
    return None


def amount_of(payload: Any, *, stated: bool = False) -> int | None:
    """What a file's own column says the lead may bring: one amount, never a range.
    ``stated``: only the column that says just that (``MAY_BRING``)."""
    if not isinstance(payload, Mapping):
        return None
    for name, value in flatten(payload).items():
        if key(name) == MAY_BRING if stated else key(name) in _AMOUNTS:
            band = None if _NOT_RUPEES.search(str(value)) else value_band(value)
            if band and band.low == band.high and band.low and 1 <= band.low <= AMOUNT_MAX:
                return band.low
    return None


# ----- the rule -------------------------------------------------------------------------


class Kind(NamedTuple):
    """What a sale and a lead have in common: product, list, inbound or cold."""

    product: str | None
    listed: str
    side: str

    def ways(self) -> tuple[tuple[str, str], ...]:
        own = (("product", self.product),) if self.product else ()
        return (*own, ("list", self.listed), ("side", self.side))


@dataclass(frozen=True, slots=True)
class Facts:
    """What is known of one lead beside its kind."""

    # Put on the lead by a person, and when.
    put: int | None = None
    put_at: datetime | None = None
    # What was put on it is the price of the products it wants.
    wants: bool = False
    quoted: int | None = None
    quoted_at: datetime | None = None
    # A column of the file or the message it came in: "May bring", or another amount.
    stated: int | None = None
    filed: int | None = None
    # How many it wants: as a person put it, and as its newest form or file says.
    pieces: int | None = None
    pieces_at: datetime | None = None
    asked: int | None = None


NOTHING: Final = Facts()


@dataclass(frozen=True, slots=True)
class Worth:
    """What one lead may bring, and how that is known. Always an estimate."""

    amount: int | None
    by: From | None
    pieces: int | None = None
    pieces_from: PiecesFrom | None = None
    each: int | None = None


@dataclass(frozen=True, slots=True)
class Book:
    """What the company's own settings and sales say of its prices."""

    usual: OneSale
    prices: tuple[Line, ...] = ()
    earns: Earns | None = None
    # (way, name) -> what such a sale brought.
    kinds: Mapping[tuple[str, str], int] = field(default_factory=dict)

    @property
    def one_price(self) -> bool:
        """Every lead counts as the usual sale."""
        return self.usual.amount is not None and not self.usual.apart and not self.prices

    @property
    def reads_quotes(self) -> bool:
        return self.earns != "part" and not self.one_price

    @property
    def reads_files(self) -> bool:
        """What a form or a file says of a lead changes nothing where one price is enough."""
        return not self.one_price

    def pieces(self, facts: Facts) -> tuple[int, PiecesFrom] | None:
        if facts.pieces is not None:
            return facts.pieces, "person"
        if facts.asked is None:
            return None
        if self.prices and facts.asked > FORM_TIMES * self.prices[-1].start:
            return None
        return facts.asked, "form"

    def own(self, facts: Facts) -> Worth | None:
        """What is known of this very lead (1 and 2)."""
        quoted = facts.quoted if self.reads_quotes else None
        if facts.put is not None and not (
            quoted is not None and _after(facts.quoted_at, facts.put_at)
        ):
            return Worth(facts.put, "set")
        # How many it wants, said by a person after the quote or past what a file has for it.
        said = self._by_pieces(facts) if facts.pieces_at is not None else None
        if quoted is not None:
            if said is not None and _after(facts.pieces_at, facts.quoted_at):
                return said
            return Worth(quoted, "quoted")
        if said is not None:
            return said
        if facts.stated is not None:
            return Worth(facts.stated, "file")
        if facts.filed is not None and self.reads_files and self.earns != "part":
            return Worth(facts.filed, "file")
        return self._by_pieces(facts)

    def _by_pieces(self, facts: Facts) -> Worth | None:
        if (found := self.pieces(facts)) is None:
            return None
        pieces, source = found
        each = each_of(self.prices, pieces)
        if each is None:
            return None
        return Worth(min(AMOUNT_MAX, pieces * each), "pieces", pieces, source, each)

    def of_kind(self, kind: Kind) -> int | None:
        """What this lead's own kind of sale brought (3)."""
        return next((self.kinds[way] for way in kind.ways() if way in self.kinds), None)

    def worth(self, facts: Facts, kind: Kind | None = None) -> Worth:
        """What this lead may bring: the whole order."""
        if (own := self.own(facts)) is not None:
            return own
        if kind is not None and (brought := self.of_kind(kind)) is not None:
            return Worth(brought, "kind")
        return Worth(self.usual.amount, "usual" if self.usual.amount is not None else None)


def _after(one: datetime | None, other: datetime | None) -> bool:
    return one is not None and other is not None and one > other


def reads_kinds(usual: OneSale) -> bool:
    """Whether kinds of sale are looked at: only where the company's own sales say what one is
    worth, and lie far apart."""
    return usual.source == "own" and usual.apart


def kinds_of(sales: Iterable[tuple[Kind, int]]) -> dict[tuple[str, str], int]:
    """What each kind of sale brought, from five of it on. A kind that every sale is of (one
    list, only inbound) says nothing that the usual sale doesn't."""
    found: dict[tuple[str, str], list[int]] = defaultdict(list)
    every = 0
    for kind, amount in sales:
        every += 1
        for way in kind.ways():
            found[way].append(amount)
    return {
        way: average(amounts) for way, amounts in found.items() if MIN_SALES <= len(amounts) < every
    }


# Words that a payload with something of ours to read has somewhere: a first, quick sift.
SIFT_STATED: Final = "may[^a-z0-9]*bring"
SIFT: Final = "|".join(
    (
        SIFT_STATED,
        "how[^a-z0-9]*many",
        *sorted(_PIECES),
        *(name.replace("_", "[^a-z0-9]*") for name in sorted(_AMOUNTS)),
    )
)

__all__ = [
    "AMOUNT_MAX",
    "FORM_TIMES",
    "LINES_MAX",
    "MAY_BRING",
    "NOTHING",
    "PIECES_MAX",
    "SIFT",
    "SIFT_STATED",
    "Book",
    "Facts",
    "Kind",
    "Line",
    "Worth",
    "amount_of",
    "each_of",
    "kinds_of",
    "pieces_in",
    "pieces_of",
    "prices_of",
    "reads_kinds",
]
