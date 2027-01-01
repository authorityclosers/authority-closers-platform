"""The line a product or a payment link leaves in a lead's history (an ``edited`` event)."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Final

from ac_platform.lead_desk.contracts import SaleLine

SALE: Final = "sale"
DID: Final[tuple[str, ...]] = (
    "wants",
    "wants_none",
    "offered",
    "link",
    "link_off",
    "paid",
    "back",
    "other",
)


def stored(did: str, *, words: str = "", amount: int | None = None) -> dict[str, Any]:
    """What the event keeps: what happened, to which product, and whole rupees."""
    return {
        "changed": [SALE],
        SALE: {
            "did": did,
            **({"words": words[:200]} if words else {}),
            **({"amount": amount} if amount is not None else {}),
        },
    }


def sale_line(data: Any) -> SaleLine | None:
    """The line an event carries, or None; anything malformed is none."""
    found = data.get(SALE) if isinstance(data, Mapping) else None
    if not isinstance(found, Mapping) or found.get("did") not in DID:
        return None
    amount, words = found.get("amount"), found.get("words")
    good = isinstance(amount, int) and not isinstance(amount, bool)
    return SaleLine(
        did=str(found["did"]),
        words=words if isinstance(words, str) else None,
        amount=amount if good else None,
    )
