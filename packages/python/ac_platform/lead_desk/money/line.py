"""The line a change of money leaves in a customer's history (an ``edited`` event)."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import date
from typing import Any, Final

from ac_platform.lead_desk.contracts import MoneyLine
from ac_platform.lead_desk.money.amounts import in_rupees

MONEY: Final = "money"
DID: Final[tuple[str, ...]] = (
    "added",
    "changed",
    "paid",
    "undone",
    "promised",
    "removed",
    "back",
    "reminded",
    "same",
    "another",
)


def stored(did: str, amount: int | None = None, day: date | None = None) -> dict[str, Any]:
    """What the event keeps; the amount in paise."""
    return {
        "changed": [MONEY],
        MONEY: {
            "did": did,
            **({"amount": amount} if amount is not None else {}),
            **({"day": day.isoformat()} if day is not None else {}),
        },
    }


def money_line(data: Any) -> MoneyLine | None:
    """The line an event carries, or None; anything malformed is none."""
    found = data.get(MONEY) if isinstance(data, Mapping) else None
    if not isinstance(found, Mapping) or found.get("did") not in DID:
        return None
    amount, day = found.get("amount"), found.get("day")
    try:
        when = date.fromisoformat(day) if isinstance(day, str) else None
    except ValueError:
        when = None
    whole = amount if isinstance(amount, int) and not isinstance(amount, bool) else None
    return MoneyLine(
        did=str(found["did"]), amount=in_rupees(whole) if whole is not None else None, day=when
    )


def promise_task(payload: Any, data: Mapping[str, Any]) -> bool:
    """Whether this line is about the task of a day a customer promised to pay on: ticking it
    off is about money, and makes nobody a lead again (store._event)."""
    money = payload.get(f"_{MONEY}") if isinstance(payload, Mapping) else None
    promise = money.get("promise") if isinstance(money, Mapping) else None
    task = promise.get("task") if isinstance(promise, Mapping) else None
    return task is not None and data.get("task_id") == task
