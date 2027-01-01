"""Offers a lead got, and the names on a picture that stand on it, as its page shows them.

Kept with the lead (``Lead.payload["_offers"]`` and ``["_names"]``), as what it wants is
(``wants``). An offer keeps every word and number it was made with: a product that costs more
tomorrow, or is taken out, changes no offer of yesterday. After its last day it says so. Pure:
no database."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import date
from typing import Any, Final

from pydantic import ValidationError

from ac_platform.lead_desk.contracts import NamedView, OfferView
from ac_platform.lead_desk.products.catalogue import Product

OFFERS: Final = "_offers"
NAMES: Final = "_names"
MOST_OFFERS: Final = 30
MOST_NAMES: Final = 20


def _list(payload: Any, key: str) -> list[dict[str, Any]]:
    raw = payload.get(key) if isinstance(payload, Mapping) else None
    return [
        dict(one)
        for one in (raw if isinstance(raw, list) else [])
        if isinstance(one, Mapping) and one.get("id")
    ]


def kept(payload: Any) -> list[dict[str, Any]]:
    return _list(payload, OFFERS)


def names(payload: Any) -> list[dict[str, Any]]:
    return _list(payload, NAMES)


def paid_by(payload: Any, link_id: str) -> dict[str, Any] | None:
    """The offer that is paid by this link."""
    return next((one for one in kept(payload) if one.get("link_id") == link_id), None)


def pay_first(total: int, share: int | None) -> int | None:
    """What is paid first, in whole rupees: half a rupee more, never less. None: no part was
    asked for, or the part is the whole."""
    if not share:
        return None
    first = -(-total * share // 100)
    return first if first < total else None


def view(one: Mapping[str, Any], today: date) -> OfferView | None:
    """An offer as it reads today; None when it can't be read."""
    said = {key: value for key, value in one.items() if key in OfferView.model_fields}
    try:
        until = date.fromisoformat(str(one["until"]))
        return OfferView.model_validate(
            {**said, "offer_id": str(one["id"]), "until": until, "ended": today > until}
        )
    except (KeyError, ValueError, ValidationError):
        return None


def views(payloads: Sequence[Any], today: date) -> tuple[OfferView, ...]:
    """All of them, the newest first."""
    found = [view(one, today) for payload in payloads for one in kept(payload)]
    return tuple(
        sorted(
            (one for one in found if one is not None),
            key=lambda one: str(one.made_at or ""),
            reverse=True,
        )
    )


def name_views(payloads: Sequence[Any]) -> tuple[NamedView, ...]:
    used = {one.get("name_id") for payload in payloads for one in kept(payload)}
    found = []
    for payload in payloads:
        for one in names(payload):
            said = {key: value for key, value in one.items() if key in NamedView.model_fields}
            try:
                found.append(
                    NamedView.model_validate(
                        {**said, "name_id": str(one["id"]), "used": one["id"] in used}
                    )
                )
            except ValidationError:
                continue
    return tuple(sorted(found, key=lambda one: str(one.at or ""), reverse=True))


def can_offer(products: Sequence[Product]) -> bool:
    return any(one.selling and one.for_offers for one in products)


def can_name(products: Sequence[Product]) -> bool:
    return any(one.selling and any(cover.on for cover in one.covers) for one in products)
