"""What a person said about the business, read into answers they can say yes to.

"We build flats, 65 to 85 lakh" names a trade, a branch and a price. Fixed rules read it:
the trades' own words (``trades.json``) and the strict amount reader the partner facts use
(``partner_events/amounts``), in English, Hindi and Marathi, in Latin or Devanagari letters.
No model is asked, nothing is saved and the words are kept nowhere. What is not clear is no
answer: two trades, two prices, a price per square foot or "up to 85 lakh" come back as
``unsure`` and the person taps instead.

The words come from the phone's or browser's own speech to text (the mic Ask Dipak uses);
no sound reaches the server.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from functools import cache
from typing import Final

from ac_platform.lead_desk.company_profile.trades import (
    Branch,
    Count,
    Sale,
    Trade,
    Trades,
    trades,
)
from ac_platform.partner_events.amounts import (
    FRACTION_WORDS,
    NUMBER_WORDS,
    amount_inr,
    is_currency,
    money_scale,
    normalise,
    tokens_of,
)

MOST_WORDS: Final = 1000
_WORD = re.compile(r"[a-z0-9]+|[ऀ-ॣ०-ॿ]+")
_DEVANAGARI = re.compile(r"[ऀ-ॿ]")
# "Car insurance" sells insurance and "home loan" a loan: the paper wins over the thing.
_PAPER: Final = frozenset({"insurance", "loans"})


def _listed(words: str) -> frozenset[str]:
    return frozenset(words.split())


# Longer than any price said in one go ("ek crore bees lakh se ek crore pachaas lakh").
_WINDOW: Final = 14
# "2,000" is an amount; a bare "2000" may be a year, so the reader leaves it alone.
_COMMAS: Final = re.compile(r"(?<![0-9.,₹])[0-9]{1,3}(?:,[0-9]{2,3})+(?![0-9])")
_TO: Final = frozenset({"to", "till", "se", "te", "से", "ते", "-", "–", "~"})
_AND: Final = frozenset({"and", "aur", "ani", "aani", "और", "आणि"})
_BETWEEN: Final = frozenset({"between", "beech", "darmyan", "बीच", "दरम्यान"})
_CAP_BEFORE: Final = frozenset({"upto", "under", "below", "max", "maximum", "within"})
_CAP_AFTER: Final = frozenset({"tak", "तक", "पर्यंत", "paryant", "max", "maximum"})
_PER: Final = frozenset({"per", "/", "a", "an", "each", "har", "प्रति", "हर", "दर"})
_MEASURE: Final = _listed(
    "sq sqft sqyd square foot feet ft yard guntha acre kw kva watt w kg kilo ton "
    "tonne litre metre meter km piece pieces plate percent स्क्वेअर स्क्वायर फूट "
    "फुट गुंठा गुंठे किलो मीटर"
)
_MONTH: Final = _listed(
    "month months monthly mahina mahine mahinyala महिना महिन्याला महिने महीना महीने दरमहा"
)
_YEAR: Final = _listed(
    "year years yearly annual annually saal varsh varshala साल सालाना वर्ष वर्षाला"
)


@dataclass(frozen=True, slots=True)
class Price:
    low: int
    high: int | None
    count: Count
    said: str


@dataclass(frozen=True, slots=True)
class Heard:
    """What was read; ``unsure`` names the questions that were touched but not clear."""

    trade: Trade | None = None
    trade_said: str = ""
    branch: Branch | None = None
    branch_said: str = ""
    price: Price | None = None
    unsure: tuple[str, ...] = ()


# ----- trades and branches --------------------------------------------------------------


def _words(text: str) -> tuple[str, ...]:
    return tuple(_WORD.findall(normalise(text)))


@cache
def _term(term: str) -> tuple[str, ...]:
    return _words(term)


def _same(said: str, term: str) -> bool:
    if said == term:
        return True
    if _DEVANAGARI.match(term):
        # Case endings are written on the word ("फ्लॅटचे", "विम्याचे" keeps its own spelling).
        return len(term) >= 4 and said.startswith(term)
    return len(term) >= 3 and said == f"{term}s"


@dataclass(frozen=True, slots=True)
class _Span:
    start: int
    end: int

    @property
    def size(self) -> int:
        return self.end - self.start

    def inside(self, other: _Span) -> bool:
        return other.start <= self.start and self.end <= other.end and self.size < other.size


def _spans(said: tuple[str, ...], terms: tuple[str, ...]) -> list[_Span]:
    found: set[_Span] = set()
    for term in terms:
        words = _term(term)
        for start in range(len(said) - len(words) + 1):
            if words and all(_same(said[start + at], word) for at, word in enumerate(words)):
                found.add(_Span(start, start + len(words)))
    return sorted(
        (span for span in found if not any(span.inside(other) for other in found)),
        key=lambda span: (span.start, span.end),
    )


def _best(
    said: tuple[str, ...], terms: dict[str, tuple[str, ...]]
) -> tuple[list[str], dict[str, list[_Span]]]:
    """The ids whose words were said most, and where; a word inside a longer name another
    id was found by ("loan" in "solar loan") does not count for the first."""
    spans = {key: _spans(said, words) for key, words in terms.items()}
    every = [span for found in spans.values() for span in found]
    kept = {
        key: [span for span in found if not any(span.inside(other) for other in every)]
        for key, found in spans.items()
    }
    scores = {key: sum(span.size for span in found) for key, found in kept.items() if found}
    top = max(scores.values(), default=0)
    return [key for key, score in scores.items() if score == top], kept


def _trade_of(said: tuple[str, ...], known: Trades) -> tuple[Trade | None, str, bool]:
    best, spans = _best(
        said,
        {
            trade.id: (trade.tile, trade.name, *trade.search, *trade.hear)
            for trade in known.every
            if trade.scene != "neutral" or trade.search
        },
    )
    paper = [key for key in spans if key in _PAPER and spans[key]]
    if len(paper) == 1:
        best = paper
    if len(best) != 1:
        return None, "", bool(best)
    span = spans[best[0]][0]
    return known.get(best[0]), " ".join(said[span.start : span.end]), False


def _branch_of(said: tuple[str, ...], trade: Trade) -> tuple[Branch | None, str, bool]:
    terms = {
        branch.id: (branch.label, *branch.hear) for branch in trade.branches if branch.id != "both"
    }
    best, spans = _best(said, terms)
    found = [key for key in spans if spans[key]]
    both = trade.branch("both")
    if both is not None and len(found) == 2:
        return both, " ".join(said[spans[key][0].start] for key in found), False
    if len(best) != 1:
        return None, "", bool(best)
    span = spans[best[0]][0]
    return trade.branch(best[0]), " ".join(said[span.start : span.end]), False


# ----- the price ------------------------------------------------------------------------


def _range(said: list[str], *, between: bool) -> tuple[int, int] | None:
    joins = _TO | _AND if between else _TO
    for at in range(1, len(said) - 1):
        if said[at] not in joins:
            continue
        right = amount_inr(" ".join(said[at + 1 :]))
        if right is None:
            continue
        # "65 to 85 lakh": the first number borrows the second one's word.
        unit = next((word for word in reversed(said) if money_scale(word) is not None), "")
        left = amount_inr(" ".join(said[:at])) or amount_inr(" ".join([*said[:at], unit]))
        if left is not None and left < right:
            return left, right
    return None


def _read(said: list[str], *, between: bool) -> tuple[int, int | None] | None:
    found = _range(said, between=between)
    if found is not None:
        return found
    one = amount_inr(" ".join(said))
    return (one, None) if one is not None else None


def _count(before: list[str], after: list[str]) -> Count:
    near = {*before, *after}
    return "month" if near & _MONTH else "year" if near & _YEAR else "once"


def _opens(token: str) -> bool:
    """Whether an amount can start here."""
    return (
        token[0].isdigit() or token in NUMBER_WORDS or token in FRACTION_WORDS or is_currency(token)
    )


def prices(text: str) -> tuple[list[Price], bool]:
    """Every whole price said, in order, and whether one was said that is no whole price (up
    to an amount, or per square foot)."""
    said = tokens_of(_COMMAS.sub(lambda number: f"₹{number.group()}", text))
    found: list[Price] = []
    unclear = False
    start = 0
    while start < len(said):
        if not _opens(said[start]):
            start += 1
            continue
        between = bool(_BETWEEN & set(said[max(0, start - 2) : start]))
        for end in range(min(len(said), start + _WINDOW), start, -1):
            read = _read(said[start:end], between=between)
            if read is None:
                continue
            # Words after the amount are not part of it.
            while end - 1 > start and _read(said[start : end - 1], between=between) == read:
                end -= 1
            if end < len(said) and is_currency(said[end]):
                end += 1
            before, after = said[max(0, start - 3) : start], said[end : end + 4]
            capped = bool(
                _CAP_BEFORE & set(before[-1:])
                or before[-2:] == ["up", "to"]
                or _CAP_AFTER & set(after[:1])
            )
            measured = bool(after and after[0] in _PER and _MEASURE & set(after[1:3])) or bool(
                _MEASURE & set(after[:1])
            )
            if capped or measured:
                unclear = True
            else:
                price = Price(read[0], read[1], _count(before, after), " ".join(said[start:end]))
                if all((p.low, p.high) != (price.low, price.high) for p in found):
                    found.append(price)
            start = end
            break
        else:
            start += 1
    return found, unclear


# ----- all of it ------------------------------------------------------------------------


def listen(text: str, *, trade: Trade | None = None, branch: Branch | None = None) -> Heard:
    """The answers in ``text``; ``trade`` and ``branch`` are what the company answered before."""
    said = _words(text[:MOST_WORDS])
    unsure: list[str] = []
    named, trade_said, torn = _trade_of(said, trades())
    # Between two trades the one the company already picked is no question any more.
    if torn and trade is None:
        unsure.append("sells")
    of = named or trade
    picked, branch_said = None, ""
    if of is not None:
        picked, branch_said, torn = _branch_of(said, of)
        if torn:
            unsure.append("closest")
    now = picked or (branch if of is not None and of is trade else None)
    sale: Sale | None = of.sale_of(now) if of else None
    amounts, unclear = prices(text[:MOST_WORDS])
    price = amounts[0] if len(amounts) == 1 and not unclear else None
    if price and sale and price.count not in sale.counts:
        price = None
        unclear = True
    if price is None and (amounts or unclear):
        unsure.append("usual_sale")
    return Heard(named, trade_said, picked, branch_said, price, tuple(unsure))


def rupees(value: int) -> str:
    """ "₹65 lakh", "₹1.2 crore", "₹45,000": exact, never rounded."""
    for size, word in ((10_000_000, "crore"), (100_000, "lakh")):
        if value >= size and value % (size // 100) == 0:
            whole, part = divmod(value // (size // 100), 100)
            return f"₹{_grouped(whole)}{f'.{part:02d}'.rstrip('0') if part else ''} {word}"
    return f"₹{_grouped(value)}"


def _grouped(value: int) -> str:
    digits = str(value)
    head, tail = digits[:-3], digits[-3:]
    parts: list[str] = []
    while head:
        parts.insert(0, head[-2:])
        head = head[:-2]
    return ",".join([*parts, tail])


def price_words(low: int, high: int | None, count: Count) -> str:
    words = rupees(low) if high is None else f"{rupees(low)} to {rupees(high)}"
    return words + {"once": "", "month": " a month", "year": " a year"}[count]


__all__ = ["MOST_WORDS", "Heard", "Price", "listen", "price_words", "prices", "rupees"]
