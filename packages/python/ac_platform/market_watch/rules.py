"""What a found fact must pass before anybody sees it. No database, no network.

The search gives pieces: a sentence, the page it came from and the page's own words. A second
request only puts pieces in order and may name them by number. Everything it says is checked
here against those pieces, never believed:

- no piece, no fact;
- a company stands in the words of its own piece;
- every number of a price stands in the page's own words;
- news has a day, in the last eight;
- words about another company never run it down.

All text comes from strangers' pages. It is plain data here: one line, no marks, short.
"""

from __future__ import annotations

import html
import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any, Final
from urllib.parse import urlsplit
from uuid import NAMESPACE_URL, uuid5

MOST_RIVALS: Final = 12
MOST_NEWS: Final = 3
MOST_PIECES: Final = 60
NEWS_DAYS: Final = 8
QUOTE: Final = 150
NAME: Final = 60
SAY: Final = 280
MOST_RUPEES: Final = 1_000_000_000

#: How a price is counted, as the screen says it.
UNITS: Final[dict[str, str]] = {
    "once": "",
    "month": "a month",
    "year": "a year",
    "sq_ft": "a sq ft",
    "person": "a person",
    "hour": "an hour",
    "night": "a night",
}

_TAGS: Final = re.compile(r"<[^<>]{0,2000}>")
_MARKS: Final = re.compile(
    r"[<>\x00-\x1f\x7f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]+"
)
_AMOUNT: Final = re.compile(
    r"(?<![\w.,])(\d{1,3}(?:,\d{2,3})+|\d{1,12})(\.\d{1,2})?(?![\d])\s{0,2}"
    r"(crores?|cr|lakhs?|lacs?|lac|thousand|k|l)?(?![a-z])",
    re.IGNORECASE,
)
#: A number that is a price in rupees: the sign stands on it, or lakhs and crores after it.
_SCALE: Final = r"(?:crores?|cr|lakhs?|lacs?|lac|thousand|k|l)(?![a-z])"
_PRICED: Final = re.compile(
    rf"(?i)(?:(?:\brs\.?|\binr|₹)\s{{0,2}}\d[\d,.]*(?:\s{{0,2}}{_SCALE})?"
    rf"|(?<![\w.,])\d[\d,.]*\s{{0,2}}(?:/-|(?:rupees?|inr|rs|crores?|cr|lakhs?|lacs?|lac)\b))"
)
_BOTH: Final = re.compile(
    r"(?i)(?:\brs\.?|\binr|₹)\s{0,2}(\d[\d,.]*)\s{0,2}(?:-|–|to)\s{0,2}(\d[\d,]*)"
)
_FOREIGN: Final = re.compile(r"(?i)[$€£]|\b(?:usd|eur|gbp|aed|dirhams?|dollars?|euros?)\b")
_RUPEE: Final = re.compile(r"(?i)\b(?:rs\.?|inr)(?=[\s\d])|₹|/-")
_RANGE: Final = re.compile(
    r"(?i)(?<![\w.,])(\d{1,4}(?:\.\d{1,2})?)\s{0,2}(?:-|–|to)\s{0,2}(\d{1,4}(?:\.\d{1,2})?)"
    r"\s{0,2}(crores?|cr|lakhs?|lacs?|thousand|k|l)(?![a-z])"
)
_TIMES: Final[dict[str, int]] = {
    "crore": 10_000_000,
    "crores": 10_000_000,
    "cr": 10_000_000,
    "lakh": 100_000,
    "lakhs": 100_000,
    "lac": 100_000,
    "lacs": 100_000,
    "l": 100_000,
    "thousand": 1000,
    "k": 1000,
}
#: Never said about another company, and nothing of our own that nobody checked.
_UNFAIR: Final = re.compile(
    r"\b(fraud\w*|cheat\w*|scam\w*|fake\w*|liars?|lying|loot\w*|crooks?|illegal\w*|useless|"
    r"worst|worse|bad|poor|inferior|pathetic|third[- ]class|duplicate|low[- ]quality|"
    r"don'?t trust|do not trust|never buy|avoid them|stay away|complaints?|"
    r"cheapest|lowest price|number one|no\.? ?1|best in|guarantee\w*)\b",
    re.IGNORECASE,
)
_AGO: Final = re.compile(r"^(\d{1,3})\s+(hour|day|week)s?\s+ago$", re.IGNORECASE)
_DATES: Final = ("%B %d, %Y", "%b %d, %Y", "%d %B %Y", "%d %b %Y", "%Y-%m-%d", "%Y/%m/%d")


@dataclass(frozen=True, slots=True)
class Piece:
    """One thing the search found: what was said of it, and the page's own words."""

    said: str
    url: str
    title: str
    quote: str
    aged: str = ""


def line(value: Any, most: int = QUOTE) -> str:
    """A stranger's words as one plain line, never cut in the middle of a word."""
    if not isinstance(value, str):
        return ""
    said = _TAGS.sub(" ", html.unescape(value[: most * 8]))
    said = " ".join(_MARKS.sub(" ", said).split())
    if len(said) <= most:
        return said
    return said[:most].rsplit(" ", 1)[0].rstrip(" ,;:-")


def address(value: Any) -> str:
    """The page's address when it is a plain public https one, else nothing."""
    if not isinstance(value, str) or not 12 <= len(value) <= 500:
        return ""
    if any(ord(char) <= 32 or ord(char) >= 127 or char in "\"'<>\\`{}" for char in value):
        return ""
    try:
        parts = urlsplit(value)
        port = parts.port
    except ValueError:
        return ""
    host = (parts.hostname or "").rstrip(".")
    if parts.scheme != "https" or parts.username is not None or port not in (None, 443):
        return ""
    if "." not in host or not re.fullmatch(r"[a-z0-9.-]{4,120}", host):
        return ""
    return "" if re.fullmatch(r"[0-9.]+", host) or host.endswith((".local", ".internal")) else value


def site(url: str) -> str:
    """Who says it, as a person reads it: the page's host."""
    return (urlsplit(url).hostname or "").removeprefix("www.")


def day_of(aged: str, today: date) -> date | None:
    """The day a page says it is from. Nothing is guessed, and tomorrow is no day."""
    said = " ".join(aged.split())
    ago = _AGO.match(said)
    if ago:
        count, unit = int(ago[1]), ago[2].lower()
        found = today - timedelta(days={"hour": 0, "day": 1, "week": 7}[unit] * count)
        return found
    for pattern in _DATES:
        try:
            found = datetime.strptime(said[:40], pattern).date()
        except ValueError:
            continue
        return found if found <= today else None
    try:
        found = datetime.fromisoformat(said).date()
    except ValueError:
        return None
    return found if found <= today else None


def amounts(text: str) -> set[int]:
    """Every amount the words name, in whole rupees: "45,000", "45k", "1.2 lakh"."""
    found = set()
    text = _RUPEE.sub(" ", text)
    # "1.5 to 2 lakh": both ends are lakhs.
    text = _RANGE.sub(r"\1 \3 \2 \3", text)
    for whole, part, word in _AMOUNT.findall(text):
        value = float(whole.replace(",", "") + part) * _TIMES.get(word.lower(), 1)
        if 0 < value <= MOST_RUPEES:
            found.add(round(value))
    return found


def _bare(text: str) -> str:
    return " ".join(re.sub(r"[^\w]+", " ", text.casefold()).split())


def same_name(name: str, other: str) -> bool:
    """Whether two ways to write a company are one: "Gokul Interiors" and "gokul interiors
    pune". A short or one-word part of a longer name is not enough."""
    one, two = _bare(name), _bare(other)
    if not one or not two:
        return False
    if one == two:
        return True
    short, long = sorted((one, two), key=len)
    if len(short) < 5:
        return False
    return f" {long} ".startswith(f" {short} ")


def key_of(kind: str, name: str) -> str:
    """The same company keeps its key over every look, so what a founder changed stays."""
    return uuid5(NAMESPACE_URL, f"market-watch:{kind}:{_bare(name)}").hex[:16]


def source(piece: Piece, looked: date) -> dict[str, Any]:
    from_page = day_of(piece.aged, looked)
    return {
        "url": piece.url,
        "title": line(piece.title, 120) or site(piece.url),
        "site": site(piece.url),
        "quote": line(piece.quote),
        # The page's own day where it says one; the day we read it stands beside it.
        "on": from_page.isoformat() if from_page else None,
        "seen": looked.isoformat(),
    }


def clean(pieces: Iterable[Piece]) -> list[Piece]:
    """The pieces that can be a source at all, in their order, each once."""
    kept: list[Piece] = []
    seen = set()
    for piece in pieces:
        url, quote = address(piece.url), line(piece.quote)
        if not url or not quote or (url, quote) in seen:
            continue
        seen.add((url, quote))
        kept.append(
            Piece(line(piece.said, 400), url, line(piece.title, 120), quote, line(piece.aged, 40))
        )
    return kept[:MOST_PIECES]


def _piece(value: Any, pieces: Sequence[Piece]) -> Piece | None:
    if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= len(pieces):
        return None
    return pieces[value - 1]


def _items(value: Any, key: str) -> list[Mapping[str, Any]]:
    raw = value.get(key) if isinstance(value, Mapping) else None
    return [item for item in raw if isinstance(item, Mapping)] if isinstance(raw, list) else []


def _named(name: str, piece: Piece) -> bool:
    """The page itself names the company; what the search said about it does not count."""
    return f" {_bare(name)} " in f" {_bare(f'{piece.title} {piece.quote} {piece.url}')} "


def _theirs(name: str, own: Piece, piece: Piece) -> bool:
    """Whether a price's piece speaks of this company: the page names it, or it stands on the
    site the company was found on and that site carries its name. A list of many companies
    does not, so a neighbour's price in it is nobody's."""
    if _named(name, piece):
        return True
    host = site(piece.url).replace("-", "")
    words = _bare(name).split()
    ours = {words[0], "".join(words)} if words else set()
    return site(piece.url) == site(own.url) and any(len(w) >= 5 and w in host for w in ours)


def in_rupees(quote: str) -> set[int]:
    """The amounts these words state as rupees. "$1,450", "1,450 homes" and "2,000 sq ft" are
    none, and neither is a bare number: better no price than a wrong one."""
    if _FOREIGN.search(quote):
        return set()
    text = _BOTH.sub(r"₹\1 ₹\2", _RANGE.sub(r"\1 \3 \2 \3", quote))
    return {value for found in _PRICED.finditer(text) for value in amounts(found[0])}


def price_of(
    item: Mapping[str, Any], pieces: Sequence[Piece], looked: date, *, name: str, own: Piece
) -> Any:
    """A price in rupees, of this company, whose every number stands in the page's own words."""
    piece = _piece(item.get("price_piece"), pieces)
    if piece is None or not _theirs(name, own, piece):
        return None
    low, high = item.get("price_low"), item.get("price_high")
    if isinstance(low, bool) or not isinstance(low, int) or low <= 0:
        return None
    if high in (None, 0):
        high = low
    if isinstance(high, bool) or not isinstance(high, int) or not low <= high <= MOST_RUPEES:
        return None
    if not {low, high} <= in_rupees(piece.quote):
        return None
    unit = item.get("price_unit")
    if unit not in UNITS:
        return None
    return {
        "low": low,
        "high": high,
        "unit": unit,
        "for": line(item.get("price_for"), 60),
        "source": source(piece, looked),
    }


def rivals(value: Any, pieces: Sequence[Piece], *, own: str, looked: date) -> list[dict[str, Any]]:
    """The other companies, each with its own page behind it."""
    found: list[dict[str, Any]] = []
    for item in _items(value, "companies"):
        name = line(item.get("name"), NAME)
        piece = _piece(item.get("piece"), pieces)
        if len(name) < 2 or piece is None or not _named(name, piece):
            continue
        if same_name(name, own) or any(same_name(name, one["name"]) for one in found):
            continue
        price = price_of(item, pieces, looked, name=name, own=piece)
        area = line(item.get("area"), 60)
        found.append(
            {
                "id": key_of("rival", name),
                "name": name,
                # An area only as the page has it.
                "area": area
                if area and _bare(area) in _bare(f"{piece.quote} {piece.title}")
                else "",
                "price": price,
                "source": source(piece, looked),
                "by": "web",
            }
        )
    return found[:MOST_RIVALS]


def news(value: Any, pieces: Sequence[Piece], *, looked: date) -> list[dict[str, Any]]:
    """What changed this week: at most three, each with its page and its day."""
    found: list[dict[str, Any]] = []
    for item in _items(value, "news"):
        piece = _piece(item.get("piece"), pieces)
        said, means = line(item.get("line"), 140), line(item.get("means"), 200)
        if piece is None or not said or not means:
            continue
        day = day_of(piece.aged, looked)
        if day is None or (looked - day).days > NEWS_DAYS:
            continue
        # A number in our line stands on the page.
        if not amounts(said) <= amounts(f"{piece.quote} {piece.title}"):
            continue
        # "What it means" is advice and says so on screen: no number of its own.
        if not amounts(means) <= amounts(f"{piece.quote} {piece.title}") or unfair(means):
            continue
        if any(piece.url == one["source"]["url"] for one in found):
            continue
        found.append(
            {
                "id": key_of("news", piece.url),
                "line": said,
                "means": means,
                "source": source(piece, looked),
            }
        )
    return found[:MOST_NEWS]


def unfair(text: str) -> bool:
    return bool(_UNFAIR.search(text))


def says(
    value: Any,
    known: Mapping[str, Mapping[str, Any]],
    *,
    founder_said: str,
    own_price: Iterable[int],
) -> list[dict[str, Any]]:
    """One card per company that stands on the board. Every number in it is one of the
    company's found price, the founder's own price or the founder's own words."""
    found: list[dict[str, Any]] = []
    seen = set()
    for item in _items(value, "cards"):
        rival = known.get(str(item.get("company")))
        said = line(item.get("say"), SAY)
        if rival is None or rival["id"] in seen or len(said) < 20 or unfair(said):
            continue
        price = rival.get("price") or {}
        allowed = amounts(founder_said) | set(own_price)
        allowed |= {price[end] for end in ("low", "high") if end in price}
        if not amounts(said) <= allowed:
            continue
        seen.add(rival["id"])
        found.append({"id": rival["id"], "who": rival["name"], "say": said, "by": "ai"})
    return found


def merged(old: Sequence[dict[str, Any]], new: Sequence[dict[str, Any]]) -> list[dict[str, Any]]:
    """A new look over what stands: the founder's own companies, prices and "not this one"
    stay; a found company the new look did not find goes."""
    before = {one["id"]: one for one in old}
    kept: list[dict[str, Any]] = [one for one in old if one["by"] == "you"]
    mine = {one["id"] for one in kept}
    for one in new:
        if one["id"] in mine:
            continue
        past = before.get(one["id"], {})
        kept.append(
            {
                **one,
                **({"away": True} if past.get("away") else {}),
                **({"told": past["told"]} if past.get("told") else {}),
            }
        )
    # A "not this one" is remembered though the look missed it: it never comes back by itself.
    now = {one["id"] for one in kept}
    kept += [one for one in old if one.get("away") and one["id"] not in now]
    return kept
