"""A company's products as they are kept, and what so many of one cost. Pure: no database.

They lie in the workspace's settings (``products``), the same place as its things to send.
Only what differs from nothing is written, so a product is about two hundred bytes. The room is
bounded (``MOST``, ``MOST_BYTES``): the settings are read with nearly every request.

One price list, not two. The company's short price list ("from 25 pieces, 180 each") is
``revenue.prices``, which says what a lead may bring. The product marked as the usual one has
no prices of its own: that list is its price list, read there and written there. Every other
product keeps its own lines in the same shape.

Nothing is ever deleted: a product rests (it stays on the page and is offered to nobody) or is
taken out (it is out of sight, and comes back)."""

from __future__ import annotations

import json
import re
from bisect import bisect_right
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import date
from typing import Any, Final, NamedTuple, TypeGuard
from uuid import UUID

from ac_platform.lead_desk import allocation
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.facets import rupees
from ac_platform.lead_desk.products import cover as names
from ac_platform.lead_desk.products.cover import Cover

KEY: Final = "products"
MOST: Final = 300
MOST_BYTES: Final = 120_000
PRICE_MAX: Final = 1_000_000_000_000
PIECES_MAX: Final = 1_000_000
STOCK_MAX: Final = 10_000_000
LINES_MAX: Final = 8
VERSIONS_MAX: Final = 12
NAME_LIMIT: Final = 80
VERSION_LIMIT: Final = 40
CODE_LIMIT: Final = 40
GROUP_LIMIT: Final = 40
WORDS_LIMIT: Final = 400
LINK_LIMIT: Final = 500
LANGUAGES_MAX: Final = 12
LANGUAGE_LIMIT: Final = 30
INCLUDES_LIMIT: Final = 400
# How a product is named among the things to send (``whatsapp.things``).
PREFIX: Final = "prd_"
FULL: Final = (
    f"{MOST} products fit here now. Take out some you no longer sell, or bring in the ones "
    "your team sells most."
)
ID: Final = re.compile(r"^[0-9a-f]{12}$")


class Line(NamedTuple):
    """From this many pieces on, each costs this much. Whole rupees."""

    start: int
    price: int


def whole(value: Any, most: int, least: int = 1) -> TypeGuard[int]:
    return isinstance(value, int) and not isinstance(value, bool) and least <= value <= most


def lines_of(raw: Any) -> tuple[Line, ...]:
    """Kept lines, the fewest pieces first; what can't be read is left out."""
    found: dict[int, int] = {}
    for item in raw if isinstance(raw, list) else ():
        if isinstance(item, Mapping):
            start, price = item.get("from"), item.get("price")
            if whole(start, PIECES_MAX) and whole(price, PRICE_MAX):
                found.setdefault(start, price)
    return tuple(Line(start, found[start]) for start in sorted(found))[:LINES_MAX]


def usual_lines(config: Mapping[str, Any]) -> tuple[Line, ...]:
    """The company's short price list."""
    money = config.get("revenue")
    return lines_of(money.get("prices")) if isinstance(money, Mapping) else ()


def each_of(prices: Sequence[Line], pieces: int) -> int | None:
    """What one piece costs when so many are bought; fewer than the list begins with cost as
    its first line says. None: no price is known."""
    if not prices:
        return None
    place = bisect_right([line.start for line in prices], pieces)
    return prices[max(0, place - 1)].price


@dataclass(frozen=True, slots=True)
class Version:
    """A hardcover, a size, a language: with a price or a stock of its own where it has one."""

    id: str
    name: str
    price: int | None = None
    stock: int | None = None


@dataclass(frozen=True, slots=True)
class Product:
    id: str
    name: str
    prices: tuple[Line, ...] = ()
    versions: tuple[Version, ...] = ()
    stock: int | None = None
    resting: bool = False
    picture: UUID | None = None
    link: str = ""
    code: str = ""
    group: str = ""
    words: str = ""
    # The one people mean when they say only how many: its prices are the company's list.
    usual: bool = False
    # When it was taken out of sight; it comes back.
    out: str | None = None
    # The list it came in with, for that list's way back.
    batch: str | None = None
    # What an offer of it says (``offers``), and its pictures for a buyer's name (``cover``).
    languages: tuple[str, ...] = ()
    last_order: date | None = None
    delivery: date | None = None
    least: int | None = None
    # The part to pay first, in percent of the whole.
    first: int | None = None
    includes: str = ""
    covers: tuple[Cover, ...] = ()

    @property
    def live(self) -> bool:
        return self.out is None

    @property
    def selling(self) -> bool:
        return self.live and not self.resting

    @property
    def for_offers(self) -> bool:
        """The company said something for offers of it: before that nobody sees any."""
        return bool(
            self.languages
            or self.last_order
            or self.delivery
            or self.least
            or self.first
            or self.includes
            or any(one.on for one in self.covers)
        )

    def version(self, version_id: str | None) -> Version | None:
        return next((one for one in self.versions if one.id == version_id), None)

    def each(self, pieces: int, version_id: str | None = None) -> int | None:
        """What one piece costs: the version's own price, else by the number of pieces."""
        mine = self.version(version_id)
        if mine is not None and mine.price is not None:
            return mine.price
        return each_of(self.prices, pieces)

    @property
    def left(self) -> int | None:
        """Pieces in stock, of all versions together where they are counted one by one."""
        counted = [one.stock for one in self.versions if one.stock is not None]
        return sum(counted) if counted else self.stock


def line(value: Any) -> str:
    return " ".join(str(value or "").split())


def text(value: Any) -> str:
    rows = [" ".join(row.split()) for row in str(value or "").splitlines()]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(rows)).strip()


def _uuid(value: Any) -> UUID | None:
    try:
        return UUID(str(value)) if value else None
    except ValueError:
        return None


def _day(value: Any) -> date | None:
    try:
        return date.fromisoformat(str(value)) if value else None
    except ValueError:
        return None


def _version(raw: Any) -> Version | None:
    if not isinstance(raw, Mapping) or not line(raw.get("name")):
        return None
    price, stock = raw.get("price"), raw.get("stock")
    return Version(
        id=str(raw.get("id") or ""),
        name=line(raw["name"]),
        price=price if whole(price, PRICE_MAX) else None,
        stock=stock if whole(stock, STOCK_MAX, 0) else None,
    )


def _product(raw: Any, usual: tuple[Line, ...]) -> Product | None:
    if not isinstance(raw, Mapping):
        return None
    product_id, name = str(raw.get("id") or ""), line(raw.get("name"))
    if not ID.fullmatch(product_id) or not name:
        return None
    stock, versions = raw.get("stock"), raw.get("versions")
    least, first, said = raw.get("least"), raw.get("first"), raw.get("languages")
    main = raw.get("usual") is True
    found = (_version(one) for one in (versions if isinstance(versions, list) else ()))
    return Product(
        id=product_id,
        name=name,
        prices=usual if main else lines_of(raw.get("prices")),
        versions=tuple(one for one in found if one is not None)[:VERSIONS_MAX],
        stock=stock if whole(stock, STOCK_MAX, 0) else None,
        resting=raw.get("rest") is True,
        picture=_uuid(raw.get("pic")),
        link=str(raw.get("link") or ""),
        code=line(raw.get("code")),
        group=line(raw.get("group")),
        words=text(raw.get("words")),
        usual=main,
        out=str(raw["out"]) if raw.get("out") else None,
        batch=str(raw["batch"]) if raw.get("batch") else None,
        languages=tuple(line(one) for one in said if line(one)) if isinstance(said, list) else (),
        last_order=_day(raw.get("last_order")),
        delivery=_day(raw.get("delivery")),
        least=least if whole(least, PIECES_MAX) else None,
        first=first if whole(first, 99) else None,
        includes=text(raw.get("includes")),
        covers=names.read(raw.get("covers")),
    )


def read(config: Mapping[str, Any]) -> tuple[Product, ...]:
    """Every product, also those taken out, in the order they are kept."""
    raw = config.get(KEY)
    kept = raw.get("list") if isinstance(raw, Mapping) else None
    usual = usual_lines(config)
    found: dict[str, Product] = {}
    for one in kept if isinstance(kept, list) else ():
        product = _product(one, usual)
        if product is not None and product.id not in found:
            # Two people can't mark two of them: the first one stands.
            taken = product.usual and any(other.usual for other in found.values())
            found[product.id] = replace(product, usual=False) if taken else product
    return tuple(found.values())


def _kept(one: Product) -> dict[str, Any]:
    versions = [
        {
            "id": each.id,
            "name": each.name,
            **({"price": each.price} if each.price is not None else {}),
            **({"stock": each.stock} if each.stock is not None else {}),
        }
        for each in one.versions
    ]
    lines = [{"from": each.start, "price": each.price} for each in one.prices]
    parts: dict[str, Any] = {
        "prices": [] if one.usual else lines,
        "versions": versions,
        "stock": one.stock,
        "rest": one.resting,
        "pic": str(one.picture) if one.picture else None,
        "link": one.link,
        "code": one.code,
        "group": one.group,
        "words": one.words,
        "usual": one.usual,
        "out": one.out,
        "batch": one.batch,
        "languages": list(one.languages),
        "last_order": one.last_order.isoformat() if one.last_order else None,
        "delivery": one.delivery.isoformat() if one.delivery else None,
        "least": one.least,
        "first": one.first,
        "includes": one.includes,
        "covers": names.kept(one.covers),
    }
    # A stock of 0 says something; nothing else that is empty does.
    said = {
        key: value
        for key, value in parts.items()
        if value is not None and value is not False and value != "" and value != []
    }
    return {"id": one.id, "name": one.name, **said}


def written(config: Mapping[str, Any], products: Sequence[Product]) -> dict[str, Any]:
    """The settings with these products in them; the usual one's prices go into the company's
    price list. Refused, in plain words, when it is more than fits."""
    if sum(one.live for one in products) > MOST:
        raise DeskError(409, FULL)
    kept = [_kept(one) for one in products]
    if len(json.dumps(kept, ensure_ascii=False).encode()) > MOST_BYTES:
        raise DeskError(409, FULL)
    changed = {**config, KEY: {"list": kept}}
    usual = next((one for one in products if one.usual), None)
    if usual is not None:
        money = config.get("revenue")
        changed["revenue"] = {
            **(money if isinstance(money, Mapping) else {}),
            "prices": [{"from": each.start, "price": each.price} for each in usual.prices],
        }
    return changed


# ----- finding one by what people write -------------------------------------------------


def same(name: str) -> str:
    """One spelling of a name, as leads' products are compared everywhere."""
    return allocation.key(name)


def find(products: Iterable[Product], name: str | None, code: str | None = None) -> Product | None:
    """The product a row or a lead names: by its code, else by its whole name."""
    listed = list(products)
    if code and (wanted := same(code)):
        for one in listed:
            if one.code and same(one.code) == wanted:
                return one
    wanted = same(name) if name else ""
    return next((one for one in listed if wanted and same(one.name) == wanted), None)


_SMALL: Final = frozenset(
    (
        *("the", "and", "for", "with", "from", "your", "our", "you", "are", "this", "that"),
        *("how", "what", "much", "many", "price", "cost", "rate", "copy", "copies", "piece"),
        *("pieces", "book", "books", "need", "want", "have", "please", "send", "buy", "order"),
        *("available", "stock", "hai", "kya", "kitna", "kitne", "chahiye", "aahe", "ahe"),
        *("mala", "pahije", "kiti"),
    )
)


def _tokens(said: str) -> set[str]:
    return {one for one in re.findall(r"[^\W_]{3,}", said.casefold()) if one not in _SMALL}


def fitting(
    products: Sequence[Product], said: str, *, first: Sequence[str] = (), most: int = 4
) -> tuple[Product, ...]:
    """The products in sale a customer's words are about, the nearest first: those already on
    the lead (``first``, ids), then by how much of the name they wrote. A company with only a
    few has all of them here."""
    selling = [one for one in products if one.selling]
    words = _tokens(said)
    scored: list[tuple[float, int, Product]] = []
    for at, one in enumerate(selling):
        mine = _tokens(f"{one.name} {' '.join(each.name for each in one.versions)}")
        shared = len(mine & words)
        score = shared / max(1, len(_tokens(one.name)))
        if one.code and same(one.code) in same(said).split():
            score += 2
        if one.id in first:
            score += 3
        if score >= 0.5:
            scored.append((-score, at, one))
    found = [one for _, _, one in sorted(scored, key=lambda each: each[:2])]
    if len(selling) <= most:
        found += [one for one in selling if one not in found]
    return tuple(found[:most])


# ----- said to a customer ---------------------------------------------------------------


def price_words(product: Product) -> str:
    """ "₹200 each; from 25 pieces ₹180 each": as the company wrote it, nothing worked out."""
    if not product.prices:
        dear = [one for one in product.versions if one.price is not None]
        return "; ".join(f"{one.name} {rupees(one.price or 0)}" for one in dear)
    first, *more = product.prices
    said = [
        f"{rupees(first.price)} each" if more or first.start > 1 else rupees(first.price),
        *(f"from {each.start:,} pieces {rupees(each.price)} each" for each in more),
    ]
    if first.start > 1:
        said[0] = f"from {first.start:,} pieces {said[0]}"
    said += [f"{one.name} {rupees(one.price)}" for one in product.versions if one.price is not None]
    return "; ".join(said)


def full_name(product: Product, version_id: str | None = None) -> str:
    mine = product.version(version_id)
    return f"{product.name}, {mine.name}" if mine is not None else product.name


def message(product: Product, *, prices: bool = True) -> str:
    """What goes with its picture when somebody sends it."""
    parts = [product.name, product.words, price_words(product) if prices else ""]
    return "\n".join(part for part in parts if part)


def offer_words(product: Product, version_id: str | None, pieces: int, each: int) -> str:
    """ "100 × ₹150 = ₹15,000" under the product's name."""
    name = full_name(product, version_id)
    if pieces == 1:
        return f"{name}\n{rupees(each)}"
    return f"{name}\n{pieces:,} × {rupees(each)} = {rupees(pieces * each)}"


def facts(products: Sequence[Product], *, prices: bool) -> str:
    """What the AI may know of them: one line each; amounts only where it may say prices."""
    said = []
    for one in products:
        parts = [one.words.replace("\n", " ")]
        if one.versions:
            parts.append("comes as " + " or ".join(each.name for each in one.versions))
        if one.left == 0:
            parts.append("out of stock now")
        if prices and (cost := price_words(one)):
            parts.append(cost)
        rest = "; ".join(part for part in parts if part)
        said.append(f"{one.name}: {rest}" if rest else one.name)
    return "\n".join(said)
