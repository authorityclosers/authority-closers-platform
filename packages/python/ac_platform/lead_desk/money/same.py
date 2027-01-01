"""One payment, or two? A customer pays by a link of the company's, and somebody writes down
"Got paid" of the same amount. Both are kept, and a person is asked once: "Same ₹4,000?".

The payment that came second waits: it is written down, but lies on nothing the customer owes,
so what is left counts the money once until somebody answers. Pure: no database."""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable, Mapping
from datetime import datetime, timedelta
from typing import Any, Final

from ac_platform.lead_desk.contracts import SamePayment
from ac_platform.lead_desk.money.amounts import in_rupees

WITHIN: Final = timedelta(days=14)

Pay = Mapping[str, Any]


def amount(pay: Pay) -> int:
    """Paise of a payment: what lies on dues, and what is over."""
    return sum(int(part) for part in (pay.get("parts") or {}).values()) + int(pay.get("over") or 0)


def waits(pay: Pay) -> bool:
    """Whether a payment stands behind an open question, counted nowhere until it is answered."""
    asked = pay.get("same")
    return isinstance(asked, Mapping) and not asked.get("said") and not pay.get("undone_at")


def _wholes(pays: Iterable[Pay]) -> Counter[str]:
    """Paise by payment: one can lie in parts on two merged leads, and one part of it can have
    been taken back."""
    found: Counter[str] = Counter()
    for one in pays:
        if not one.get("undone_at"):
            found[one["id"]] += amount(one)
    return found


def twin(pays: Iterable[Pay], paise: int, now: datetime, *, by_link: bool) -> Pay | None:
    """The newest payment of the other kind that a new one may be: the same amount, in the last
    days, and never asked about before."""
    known = list(pays)
    asked = {str(one["same"].get("as")) for one in known if isinstance(one.get("same"), Mapping)}
    whole = _wholes(known)
    found = [
        one
        for one in known
        if not one.get("undone_at")
        and bool(one.get("link")) is not by_link
        and not one.get("same")
        and one["id"] not in asked
        and whole[one["id"]] == paise
        and now - datetime.fromisoformat(one["at"]) <= WITHIN
    ]
    return max(found, key=lambda one: str(one["at"]), default=None)


def questions(pays: Iterable[Pay]) -> tuple[SamePayment, ...]:
    """What a person is asked about these payments."""
    known = list(pays)
    by, whole = {one["id"]: one for one in known}, _wholes(known)
    found = []
    for one in known:
        other = by.get(str((one.get("same") or {}).get("as")))
        if not waits(one) or other is None:
            continue
        typed, linked = (other, one) if one.get("link") else (one, other)
        found.append(
            SamePayment(
                pay_id=one["id"],
                amount=in_rupees(max(whole[one["id"]], whole[other["id"]])),
                typed_at=typed["at"],
                link_at=linked["at"],
            )
        )
    return tuple(found)


def of_payloads(payloads: Iterable[Any]) -> tuple[SamePayment, ...]:
    """The same, from leads as they are kept."""
    pays: list[Pay] = []
    for payload in payloads:
        money = payload.get("_money") if isinstance(payload, Mapping) else None
        listed = money.get("pays") if isinstance(money, Mapping) else None
        pays += [one for one in listed or () if isinstance(one, Mapping) and one.get("id")]
    return questions(pays)
