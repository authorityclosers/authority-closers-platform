"""What a lead wants to buy, and the payment links it got, as its page shows them.

Kept with the lead (``Lead.payload["_wants"]`` and ``["_links"]``), changed under its row
lock, so it goes where the lead goes and needs no table of its own. A wanted product keeps the
name it had, so a product taken out later still reads right. Pure: no database."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import UTC, date, datetime
from typing import Any, Final
from uuid import UUID

from ac_platform.lead_desk.contracts import LeadSales, OtherMoney, PayLinkView, WantView
from ac_platform.lead_desk.enquiry_dates import IST
from ac_platform.lead_desk.money import same
from ac_platform.lead_desk.money.amounts import foreign
from ac_platform.lead_desk.products import catalogue, offers
from ac_platform.lead_desk.products.catalogue import PIECES_MAX, PRICE_MAX, Product, whole

WANTS: Final = "_wants"
LINKS: Final = "_links"
MOST_WANTS: Final = 20
MOST_LINKS: Final = 40
PAY: Final = "razorpay"


def kept(payload: Any) -> list[dict[str, Any]]:
    raw = payload.get(WANTS) if isinstance(payload, Mapping) else None
    return [
        dict(one)
        for one in (raw if isinstance(raw, list) else [])
        if isinstance(one, Mapping)
        and isinstance(one.get("name"), str)
        and whole(one.get("pieces"), PIECES_MAX)
    ][:MOST_WANTS]


def views(payload: Any, products: Sequence[Product]) -> tuple[WantView, ...]:
    """Each wanted product with what it costs today, or the price a person gave it."""
    by = {one.id: one for one in products}
    found = []
    for one in kept(payload):
        product = by.get(str(one.get("product") or ""))
        version_id = str(one["version"]) if one.get("version") else None
        pieces = int(one["pieces"])
        given = one.get("each")
        by_hand = whole(given, PRICE_MAX)
        each = given if by_hand else product.each(pieces, version_id) if product else None
        version = product.version(version_id) if product else None
        found.append(
            WantView(
                product_id=product.id if product else None,
                name=product.name if product else str(one["name"]),
                version_id=version.id if version else None,
                version=version.name if version else (str(one.get("version_name") or "") or None),
                pieces=pieces,
                each=each,
                amount=each * pieces if each is not None else None,
                by_hand=by_hand,
                picture=product.picture if product else None,
                selling=product.selling if product else False,
            )
        )
    return tuple(found)


def total(found: Sequence[WantView]) -> int | None:
    """What it all costs; None while one of them has no price."""
    amounts = [one.amount for one in found]
    known = [one for one in amounts if one is not None]
    return sum(known) if known and len(known) == len(amounts) else None


def said(found: Sequence[WantView]) -> str:
    """ "The Quiet Habit × 100, Blue Mug": for a line of history or a link's own words."""
    return ", ".join(
        f"{one.name}{f', {one.version}' if one.version else ''}"
        f"{f' × {one.pieces:,}' if one.pieces > 1 else ''}"
        for one in found
    )


def links(payload: Any) -> list[dict[str, Any]]:
    raw = payload.get(LINKS) if isinstance(payload, Mapping) else None
    return [
        dict(one)
        for one in (raw if isinstance(raw, list) else [])
        if isinstance(one, Mapping) and one.get("id") and whole(one.get("amount"), PRICE_MAX)
    ]


def link_view(one: Mapping[str, Any]) -> PayLinkView:
    paid, back = one.get("paid"), one.get("back")
    return PayLinkView(
        link_id=str(one["id"]),
        url=str(one.get("url") or ""),
        amount=int(one["amount"]),
        words=str(one.get("words") or ""),
        state=one.get("state")
        if one.get("state") in ("open", "part", "paid", "back", "ended")
        else "open",
        paid=paid if whole(paid, PRICE_MAX) else 0,
        back=back if whole(back, PRICE_MAX) else 0,
        made_at=one.get("at"),
        paid_at=one.get("paid_at"),
        ends_at=one.get("ends"),
        test=one.get("test") is True,
        by_name=str(one.get("by_name") or "") or None,
        other=tuple(
            OtherMoney(
                amount=foreign(str(each["currency"]), int(each["in"])),
                back=int(each.get("back") or 0) >= int(each["in"]),
            )
            for each in others.values()
        )
        if isinstance(others := one.get("other"), Mapping)
        else (),
    )


def connected(config: Mapping[str, Any]) -> bool:
    """Whether the company's own Razorpay is connected."""
    raw = config.get(PAY)
    return isinstance(raw, Mapping) and bool(raw.get("secret")) and raw.get("off") is not True


def looks_back(config: Mapping[str, Any]) -> bool:
    """Whether leads merged into this one may hold a link or an offer of theirs."""
    return connected(config) or any(one.for_offers for one in catalogue.read(config))


def sales(
    config: Mapping[str, Any],
    payload: Any,
    *,
    more: Sequence[Any] = (),
    asks: Sequence[Any] | None = None,
    today: date | None = None,
) -> LeadSales | None:
    """What the lead's page shows of products and payment; None: this company uses neither.
    ``more``: the payloads of leads merged into this one, for the links and offers they got;
    ``asks``: those of them whose payments a person can be asked about, all where none is
    given."""
    products = catalogue.read(config)
    pay = connected(config)
    wanted = views(payload, products)
    links_ = [link_view(one) for each in (payload, *more) for one in links(each)]
    live = any(one.selling for one in products)
    made = offers.views((payload, *more), today or datetime.now(UTC).astimezone(IST).date())
    named = offers.name_views((payload, *more))
    if not (live or pay or wanted or links_ or made or named):
        return None
    return LeadSales(
        products=live,
        pay=pay,
        can_offer=offers.can_offer(products),
        can_name=offers.can_name(products),
        names=named,
        offers=made,
        wants=wanted,
        total=total(wanted),
        links=tuple(sorted(links_, key=lambda one: str(one.made_at or ""), reverse=True)),
        same=same.of_payloads((payload, *(more if asks is None else asks))),
    )


def product_ids(payload: Any) -> tuple[str, ...]:
    return tuple(str(one["product"]) for one in kept(payload) if one.get("product"))


def uuid(value: Any) -> UUID | None:
    try:
        return UUID(str(value)) if value else None
    except ValueError:
        return None
