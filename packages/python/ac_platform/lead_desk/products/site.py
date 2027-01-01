"""What a company's own website sells: names, prices, pictures and links.

A shop made with Shopify or WooCommerce lists its products openly; that list is read first.
Else the page says what it sells the way search engines read it (schema.org ``Product``), and
so do the product pages it links to, a few of them. Nothing is guessed from the look of a page:
a site that says nothing is told so, and a file or a hand brings its products in."""

from __future__ import annotations

import asyncio
import html as entities
import json
import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Any, Final
from urllib.parse import urljoin, urlsplit

from ac_platform.lead_desk.ai_replies.website_facts import _nodes, _parts, _types
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.products import catalogue, sheet
from ac_platform.lead_desk.products.fetch import Got, Opener
from ac_platform.lead_desk.websites import is_test_host, normalise_host

PAGES: Final = 6
A_PAGE: Final = 50
FOLLOWED: Final = 16
AT_ONCE: Final = 4
_PRODUCT_PAGE: Final = re.compile(
    r"/(?:products?|shop|store|books?|items?|courses?|p|dp|catalogue|title)/[^/?#]{2,120}/?$",
    re.IGNORECASE,
)
_HREF: Final = re.compile(r"""href\s{0,4}=\s{0,4}["']([^"'<>\s]{2,500})["']""", re.IGNORECASE)


@dataclass(frozen=True, slots=True)
class Found:
    host: str
    # "shopify", "woocommerce" or "page": how it was read.
    by: str | None
    rows: tuple[sheet.Row, ...]


def address(typed: str) -> tuple[str, str]:
    """The site's name and the whole address of what was typed."""
    host = normalise_host(typed)
    if host is None or is_test_host(host):
        raise DeskError(422, "Type the website's address, like yourshop.com.")
    said = typed.strip()
    said = said if "//" in said else f"https://{said}"
    return host, re.sub(r"^http://", "https://", said, flags=re.IGNORECASE)


async def look(typed: str, opener: Opener) -> Found:
    host, url = address(typed)
    name = urlsplit(url).netloc
    page = await opener.get(url)
    if page is None:
        raise DeskError(422, f"{host} didn't open. Check the address and try again.")
    at_home = urlsplit(page.url).path.strip("/").count("/") == 0
    name = urlsplit(page.url).netloc or name
    if at_home or re.search(r"/(?:products?|shop|collections?|store)\b", page.url):
        for by, read in (("shopify", _shopify), ("woocommerce", _woocommerce)):
            if by == "shopify" and "shopify" not in page.text.lower():
                continue
            if by == "woocommerce" and "woocommerce" not in page.text.lower():
                continue
            rows = await read(f"https://{name}", opener)
            if rows:
                return Found(host, by, _once(rows))
    rows = described(page)
    if len(rows) < A_PAGE:
        links = _links(page, host)[:FOLLOWED]
        gate = asyncio.Semaphore(AT_ONCE)

        async def one(link: str) -> list[sheet.Row]:
            async with gate:
                got = await opener.get(link, seconds=8.0)
            return described(got)[:1] if got is not None else []

        for more in await asyncio.gather(*(one(link) for link in links)):
            rows += more
    return Found(host, "page" if rows else None, _once(rows))


def _once(rows: Iterable[sheet.Row]) -> tuple[sheet.Row, ...]:
    kept: dict[str, sheet.Row] = {}
    for row in rows:
        kept.setdefault(catalogue.same(row.name), sheet.settled(row))
    return tuple(kept.values())[: catalogue.MOST]


def _money(value: Any) -> tuple[int | None, bool]:
    if isinstance(value, bool) or value is None:
        return None, False
    try:
        exact = Decimal(re.sub(r"[,\s₹]", "", str(value)))
    except InvalidOperation:
        return None, False
    if not exact.is_finite() or not 0 < exact <= catalogue.PRICE_MAX:
        return None, False
    rounded = int((exact + Decimal("0.5")) // 1)
    return max(1, rounded), exact != exact.to_integral_value()


def _words(value: Any, limit: int) -> str:
    return sheet.plain(entities.unescape(str(value or "")), limit)


def _https(value: Any, base: str) -> str:
    said = value.get("url") if isinstance(value, Mapping) else value
    if isinstance(said, list):
        return _https(said[0], base) if said else ""
    try:
        whole = urljoin(base, str(said or "").strip())
    except ValueError:
        return ""
    whole = re.sub(r"^http://", "https://", whole)
    good = whole.startswith("https://") and len(whole) <= catalogue.LINK_LIMIT
    return whole if said and good else ""


def _json(got: Got | None) -> Any:
    if got is None or got.cut:
        return None
    try:
        return json.loads(got.data)
    except (ValueError, RecursionError):
        return None


# ----- shops that list their products ---------------------------------------------------


async def _shopify(home: str, opener: Opener) -> list[sheet.Row]:
    rows: list[sheet.Row] = []
    for page in range(1, PAGES + 1):
        said = _json(
            await opener.get(
                f"{home}/products.json?limit={A_PAGE}&page={page}", accept="application/json"
            )
        )
        listed = said.get("products") if isinstance(said, Mapping) else None
        found = [one for one in (listed if isinstance(listed, list) else []) if _has_name(one)]
        rows += [_from_shopify(one, home) for one in found]
        if len(found) < A_PAGE:
            break
    return rows


def _has_name(one: Any) -> bool:
    return isinstance(one, Mapping) and bool(_words(one.get("title") or one.get("name"), 80))


def _from_shopify(one: Mapping[str, Any], home: str) -> sheet.Row:
    name = _words(one.get("title"), catalogue.NAME_LIMIT)
    versions: list[catalogue.Version] = []
    price, rounded = None, False
    listed = one.get("variants")
    for each in listed if isinstance(listed, list) else []:
        if not isinstance(each, Mapping):
            continue
        cost, cut = _money(each.get("price"))
        rounded = rounded or cut
        price = min(filter(None, (price, cost)), default=None)
        title = _words(each.get("title"), catalogue.VERSION_LIMIT)
        if title and title.casefold() != "default title":
            versions.append(catalogue.Version("", title, cost))
    images = one.get("images")
    first = images[0] if isinstance(images, list) and images else None
    code = next(
        (
            catalogue.line(each.get("sku"))
            for each in (listed if isinstance(listed, list) else [])
            if isinstance(each, Mapping) and each.get("sku")
        ),
        "",
    )
    return sheet.Row(
        name=name,
        prices=(catalogue.Line(1, price),) if price else (),
        versions=tuple(versions)[: catalogue.VERSIONS_MAX],
        code=code[: catalogue.CODE_LIMIT] if not versions else "",
        group=_words(one.get("product_type"), catalogue.GROUP_LIMIT),
        words=_words(one.get("body_html"), catalogue.WORDS_LIMIT),
        link=_https(f"/products/{one.get('handle')}", home) if one.get("handle") else "",
        picture=_https(first.get("src"), home) if isinstance(first, Mapping) else "",
        rounded=rounded,
    )


async def _woocommerce(home: str, opener: Opener) -> list[sheet.Row]:
    rows: list[sheet.Row] = []
    for page in range(1, PAGES + 1):
        said = _json(
            await opener.get(
                f"{home}/wp-json/wc/store/v1/products?per_page={A_PAGE}&page={page}",
                accept="application/json",
            )
        )
        found = [one for one in (said if isinstance(said, list) else []) if _has_name(one)]
        rows += [_from_woocommerce(one, home) for one in found]
        if len(found) < A_PAGE:
            break
    return rows


def _from_woocommerce(one: Mapping[str, Any], home: str) -> sheet.Row:
    prices = one.get("prices")
    price, rounded = None, False
    if isinstance(prices, Mapping):
        units = prices.get("currency_minor_unit")
        exact, _ = _money(prices.get("price"))
        if exact is not None:
            scale = 10**units if catalogue.whole(units, 4, 0) else 1
            price, rounded = _money(Decimal(exact) / scale)
    images, groups = one.get("images"), one.get("categories")
    first = images[0] if isinstance(images, list) and images else None
    group = groups[0] if isinstance(groups, list) and groups else None
    return sheet.Row(
        name=_words(one.get("name"), catalogue.NAME_LIMIT),
        prices=(catalogue.Line(1, price),) if price else (),
        code=catalogue.line(one.get("sku"))[: catalogue.CODE_LIMIT],
        stock=0 if one.get("is_in_stock") is False else None,
        group=_words(group.get("name"), catalogue.GROUP_LIMIT)
        if isinstance(group, Mapping)
        else "",
        words=_words(one.get("short_description"), catalogue.WORDS_LIMIT),
        link=_https(one.get("permalink"), home),
        picture=_https(first.get("src"), home) if isinstance(first, Mapping) else "",
        rounded=rounded,
    )


# ----- pages that say what they sell ----------------------------------------------------


def _offer(raw: Any) -> tuple[int | None, bool, bool]:
    """The price of an offer in rupees, whether it was rounded, and whether it is sold out."""
    offers = raw if isinstance(raw, list) else [raw]
    for one in offers:
        if not isinstance(one, Mapping):
            continue
        spec = one.get("priceSpecification")
        inner = spec[0] if isinstance(spec, list) and spec else spec
        currency = one.get("priceCurrency") or (
            inner.get("priceCurrency") if isinstance(inner, Mapping) else None
        )
        if currency and str(currency).upper() != "INR":
            continue
        value = one.get("price") or one.get("lowPrice")
        if value is None and isinstance(inner, Mapping):
            value = inner.get("price")
        price, rounded = _money(value)
        gone = "outofstock" in str(one.get("availability") or "").casefold()
        return price, rounded, gone
    return None, False, False


def described(page: Got) -> list[sheet.Row]:
    """The products a page describes for search engines."""
    _, blocks = _parts(page.text)
    rows = []
    for node in _nodes(blocks):
        if not re.search(r"\b(?:product|productgroup|book|course)\b", _types(node)):
            continue
        name = _words(node.get("name"), catalogue.NAME_LIMIT)
        if not name:
            continue
        price, rounded, gone = _offer(node.get("offers"))
        link = _https(node.get("url"), page.url)
        rows.append(
            sheet.Row(
                name=name,
                prices=(catalogue.Line(1, price),) if price else (),
                code=catalogue.line(node.get("sku") or node.get("isbn"))[: catalogue.CODE_LIMIT],
                stock=0 if gone else None,
                words=_words(node.get("description"), catalogue.WORDS_LIMIT),
                link=link or (page.url if _PRODUCT_PAGE.search(urlsplit(page.url).path) else ""),
                picture=_https(node.get("image"), page.url),
                rounded=rounded,
            )
        )
    return rows


def _links(page: Got, host: str) -> Sequence[str]:
    """The product pages of the same site this page links to."""
    found: dict[str, None] = {}
    for raw in _HREF.findall(page.text):
        try:
            whole = urljoin(page.url, entities.unescape(raw)).split("#")[0]
            parts = urlsplit(whole)
        except ValueError:
            continue
        if (
            normalise_host(parts.hostname or "") == host
            and _PRODUCT_PAGE.search(parts.path)
            and whole != page.url
        ):
            found.setdefault(whole)
    return list(found)
