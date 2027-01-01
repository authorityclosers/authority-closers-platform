"""A price list as a company has it, read row by row. Pure: no database.

A file from Excel, Tally, Shopify, WooCommerce or an online seller's panel names its columns
its own way. Prices by number of pieces stand in columns of their own ("100+", "Price for 25",
"25-49 pcs"). Rows that share a name or a code and differ in a version ("Hardcover") are one
product. An amount that can't be read is a fault said on its row, never guessed."""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from typing import Final, Literal

from ac_platform.lead_desk.capture import Sheet, key
from ac_platform.lead_desk.money.amounts import PAISE
from ac_platform.lead_desk.money.sheet import amount
from ac_platform.lead_desk.products import catalogue

Column = Literal[
    "name", "price", "code", "stock", "version", "group", "words", "link", "picture", "status"
]
COLUMNS: Final[tuple[Column, ...]] = (
    "name",
    "price",
    "code",
    "stock",
    "version",
    "group",
    "words",
    "link",
    "picture",
    "status",
)
_ALIASES: Final[dict[Column, tuple[str, ...]]] = {
    "name": (
        "product_name",
        "item_name",
        "product_title",
        "book_name",
        "book_title",
        "title",
        "name_of_product",
        "name_of_item",
        "name",
        "product",
        "item",
        "book",
        "particulars",
        "description_of_goods",
        "service",
        "course",
        "course_name",
        "stock_item",
    ),
    "price": (
        "selling_price",
        "sale_price",
        "variant_price",
        "regular_price",
        "offer_price",
        "our_price",
        "net_price",
        "price",
        "unit_price",
        "rate",
        "selling_rate",
        "standard_rate",
        "mrp",
        "amount",
        "cost",
        "fee",
        "fees",
    ),
    "code": (
        "sku",
        "variant_sku",
        "isbn",
        "isbn_13",
        "item_code",
        "product_code",
        "code",
        "part_no",
        "barcode",
        "model_no",
        "article_no",
        "handle",
    ),
    "stock": (
        "stock",
        "in_stock",
        "stock_quantity",
        "quantity",
        "qty",
        "available",
        "available_stock",
        "closing_stock",
        "inventory",
        "variant_inventory_qty",
        "balance_qty",
    ),
    "version": (
        "version",
        "variant",
        "variation",
        "option1_value",
        "size",
        "format",
        "binding",
        "edition",
        "colour",
        "color",
        "language",
    ),
    "group": ("category", "categories", "product_category", "type", "group", "genre", "collection"),
    "words": ("short_description", "description", "about", "details", "body_html", "summary"),
    "link": ("link", "url", "product_url", "product_link", "page", "website", "permalink"),
    "picture": (
        "image",
        "images",
        "image_url",
        "image_link",
        "image_src",
        "picture",
        "photo",
        "cover",
        "cover_image",
    ),
    "status": ("status", "published", "active", "state"),
}
_OWN_WORDS: Final[dict[str, Column]] = {
    "नाम": "name",
    "नाव": "name",
    "वस्तू": "name",
    "उत्पादन": "name",
    "उत्पाद": "name",
    "पुस्तक": "name",
    "किंमत": "price",
    "किमत": "price",
    "कीमत": "price",
    "दर": "price",
    "मूल्य": "price",
    "साठा": "stock",
    "स्टॉक": "stock",
}
_PIECES: Final = re.compile(
    r"^(?:price|rate|mrp|₹|rs)?[\s_]*(?:for|from|at|above|over|qty|quantity|moq|bulk)?[\s_]*"
    r"(\d{1,3}(?:,\d{2,3})+|\d{1,7})\s*(?:\+|(?:-|–|to)\s*[\d,]+|(?:or|and)\s+(?:more|above|up))?"
    r"[\s_]*(?:\+|pcs?|pieces?|copies|nos?|units?|qty|or more|and above)?[\s_]*"
    r"(?:price|rate|each)?$",
    re.IGNORECASE,
)
_RESTING: Final = frozenset({"draft", "archived", "inactive", "no", "false", "0", "off", "hidden"})
_TAG: Final = re.compile(r"<[^<>]{0,500}>")
_LINK: Final = re.compile(r"https://[^\s,|<>\"]{4,480}", re.IGNORECASE)

Fault = Literal["no_name", "price", "same_twice"]


@dataclass(frozen=True, slots=True)
class Row:
    """One product as a file or a website has it."""

    name: str
    prices: tuple[catalogue.Line, ...] = ()
    versions: tuple[catalogue.Version, ...] = ()
    code: str = ""
    stock: int | None = None
    group: str = ""
    words: str = ""
    link: str = ""
    picture: str = ""
    resting: bool = False
    rounded: bool = False
    # Row numbers in the file, as Excel shows them.
    at: tuple[int, ...] = ()


@dataclass(frozen=True, slots=True)
class Left:
    """A row that can't come in, and why."""

    at: int
    said: str
    fault: Fault


@dataclass(frozen=True, slots=True)
class Understood:
    columns: Mapping[str, str]
    pieces: Mapping[str, int] = field(default_factory=dict)


def _column(header: str) -> Column | None:
    said = " ".join(header.split())
    if said in _OWN_WORDS:
        return _OWN_WORDS[said]
    slug = re.sub(r"_(?:rs|inr|in_rs|in_inr)$", "", key(said))
    return next((name for name in COLUMNS if slug in _ALIASES[name]), None)


def _from(header: str) -> int | None:
    """ "100+", "Price for 25", "25-49 pcs": from how many pieces this column's price holds."""
    found = _PIECES.match(" ".join(header.replace("_", " ").split()))
    if found is None:
        return None
    start = int(found.group(1).replace(",", ""))
    return start if 1 <= start <= catalogue.PIECES_MAX else None


def headings(rows: Sequence[Sequence[str]]) -> int:
    """Which of a file's first rows holds its headings: the first that names a product."""
    first = None
    for at, row in enumerate(rows):
        if first is None and any(cell.strip() for cell in row):
            first = at
        said = {_column(cell) for cell in row if cell.strip()}
        if "name" in said and len(said - {None}) > 1:
            return at
    return first or 0


def understand(sheet: Sheet, chosen: Mapping[str, str] | None = None) -> Understood:
    """The columns of a list. ``chosen`` is what the person picked (an empty heading: none)."""
    filled = {
        header: sum(bool((row.get(header) or "").strip()) for row in sheet.rows[:200])
        for header in sheet.headers
    }
    found: dict[str, str] = {}
    for name in COLUMNS:
        best = [
            (_ALIASES[name].index(slug), header)
            for header in sheet.headers
            if _column(header) == name
            and filled[header]
            and (slug := re.sub(r"_(?:rs|inr|in_rs|in_inr)$", "", key(header))) in _ALIASES[name]
        ] or [(0, header) for header in sheet.headers if _column(header) == name and filled[header]]
        if best:
            found[name] = min(best)[1]
    for column, header in (chosen or {}).items():
        if column in COLUMNS and header in sheet.headers:
            found = {one: other for one, other in found.items() if other != header}
            found[column] = header
        elif column in COLUMNS and not header:
            found.pop(column, None)
    pieces = {
        header: start
        for header in sheet.headers
        if header not in found.values() and filled[header] and (start := _from(header)) is not None
    }
    return Understood(found, pieces)


def rupees_in(cell: str | None) -> tuple[int | None, bool]:
    """Whole rupees in a cell, and whether paise were rounded away; None: no amount."""
    paise = amount(cell)
    if paise is None or paise <= 0:
        return None, False
    rounded = (paise + PAISE // 2) // PAISE
    return max(1, rounded), paise % PAISE != 0


def _count(cell: str | None) -> int | None:
    said = re.sub(r"[,\s]", "", (cell or "")).removesuffix(".0")
    if not re.fullmatch(r"\d{1,8}", said):
        return None
    return min(int(said), catalogue.STOCK_MAX)


def plain(value: str, limit: int) -> str:
    """Words without a website's own marks, whole words only."""
    said = catalogue.line(_TAG.sub(" ", value))
    if len(said) <= limit:
        return said
    return said[: limit + 1].rsplit(" ", 1)[0].rstrip(" ,;:-") or said[:limit]


def rows_of(sheet: Sheet, known: Understood) -> tuple[list[Row], list[Left]]:
    """Every product of the list, and the rows left out with the reason."""
    columns = known.columns
    rows: dict[str, Row] = {}
    left: list[Left] = []
    last_name = ""
    for index, cells in enumerate(sheet.rows):
        at = sheet.numbers[index] if index < len(sheet.numbers) else index + 2

        code = _said(cells, columns, "code")[: catalogue.CODE_LIMIT]
        name = _said(cells, columns, "name")
        # Shopify writes a product's name on its first row only.
        if not name and code and last_name and columns.get("version"):
            name = last_name
        if not name:
            if any((cell or "").strip() for cell in cells.values()):
                left.append(Left(at, " ".join(filter(None, cells.values()))[:80], "no_name"))
            continue
        if re.fullmatch(r"(?:grand |sub ?)?total:?", name, re.IGNORECASE):
            continue
        last_name = name
        row, fault = _row(cells, known, plain(name, catalogue.NAME_LIMIT), code, at)
        if fault is not None:
            left.append(fault)
            continue
        assert row is not None
        slug = catalogue.same(row.name)
        before = rows.get(slug)
        if before is None:
            rows[slug] = row
        elif row.versions:
            rows[slug] = _joined(before, row)
        else:
            left.append(Left(at, row.name, "same_twice"))
    return list(rows.values()), left


def _said(cells: Mapping[str, str], columns: Mapping[str, str], name: Column) -> str:
    return catalogue.line(cells.get(columns.get(name, "")) or "")


def _row(
    cells: Mapping[str, str], known: Understood, name: str, code: str, at: int
) -> tuple[Row | None, Left | None]:
    def said(column: Column) -> str:
        return _said(cells, known.columns, column)

    lines: dict[int, int] = {}
    rounded = False
    for start, cell in (
        (1, cells.get(known.columns.get("price", ""))),
        *((start, cells.get(header)) for header, start in known.pieces.items()),
    ):
        if not (cell or "").strip():
            continue
        price, cut = rupees_in(cell)
        if price is None:
            if re.fullmatch(r"[\s0.\-–—₹]*", cell or ""):
                continue  # "0", "-": no price is given
            return None, Left(at, name, "price")
        lines.setdefault(start, price)
        rounded = rounded or cut
    prices = tuple(catalogue.Line(start, lines[start]) for start in sorted(lines))
    version = plain(said("version"), catalogue.VERSION_LIMIT)
    stock = _count(said("stock"))
    versions: tuple[catalogue.Version, ...] = ()
    if version and version.casefold() not in ("default title", "default", "-"):
        price = prices[0].price if len(prices) == 1 else None
        versions = (catalogue.Version("", version, price, stock),)
        stock = None
    picture, link = _LINK.search(said("picture")), _LINK.search(said("link"))
    return (
        Row(
            name=name,
            prices=prices[: catalogue.LINES_MAX],
            versions=versions,
            code=code,
            stock=stock,
            group=plain(re.split(r"[,>|]", said("group"))[0], catalogue.GROUP_LIMIT),
            words=plain(said("words"), catalogue.WORDS_LIMIT),
            link=link.group(0) if link else "",
            picture=picture.group(0) if picture else "",
            resting=said("status").casefold() in _RESTING,
            rounded=rounded,
            at=(at,),
        ),
        None,
    )


def _joined(one: Row, more: Row) -> Row:
    """Two rows of one product: the second brings a version."""
    names = {each.name.casefold() for each in one.versions}
    fresh = tuple(each for each in more.versions if each.name.casefold() not in names)
    return replace(
        one,
        versions=(*one.versions, *fresh)[: catalogue.VERSIONS_MAX],
        words=one.words or more.words,
        picture=one.picture or more.picture,
        link=one.link or more.link,
        rounded=one.rounded or more.rounded,
        at=(*one.at, *more.at),
    )


def settled(row: Row) -> Row:
    """Versions that all cost the same need no price of their own."""
    if row.versions and len({one.price for one in row.versions}) == 1:
        return replace(row, versions=tuple(replace(one, price=None) for one in row.versions))
    if row.versions and len(row.prices) <= 1:
        cheapest = min((one.price for one in row.versions if one.price), default=None)
        prices = (catalogue.Line(1, cheapest),) if cheapest else row.prices
        return replace(row, prices=prices)
    return row
