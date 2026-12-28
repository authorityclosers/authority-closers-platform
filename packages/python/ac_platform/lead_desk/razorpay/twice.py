"""One refund, told twice: by Razorpay's message and by a person who writes it down
(refunds.py). It counts once, whichever of the two comes first.

- By hand first: the payment it was laid on remembers what the person said (``said``), so the
  message changes nothing. Was it laid on another payment of theirs, or on cash, the message is
  still that refund when it is of the same amount in the next days (``typed``).
- Razorpay first: the same amount by hand in the next days is asked about, and counts only when
  the person says it is another one (``CameBack``).

Each payment of a link keeps, by the refund's own id: when it was told and how much it took off
that no hand had written (``told``), and which refund by hand it was, or that somebody said it
was none of them (``hand``)."""

from __future__ import annotations

from collections.abc import Collection, Iterator, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import TYPE_CHECKING, Any, Final

from sqlalchemy import select

from ac_platform.lead_desk import refunds
from ac_platform.lead_desk.enquiry_dates import IST
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.models import Lead, LeadEvent
from ac_platform.lead_desk.money.amounts import PAISE, rupees
from ac_platform.lead_desk.money.same import WITHIN
from ac_platform.lead_desk.products import wants
from ac_platform.lead_desk.razorpay.client import paise

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

# What a refund by hand took off which payment, in its history line's REFUND.
ON: Final = "on"
ANOTHER: Final = "another"

Pays = dict[str, dict[str, Any]]


@dataclass(frozen=True, slots=True)
class Told:
    """A refund that Razorpay told of."""

    refund_id: str
    amount: int  # rupees
    at: datetime | None  # None: told before the day was kept

    def said(self) -> dict[str, Any]:
        at = self.at.isoformat() if self.at else None
        return {"refund_id": self.refund_id, "amount": self.amount, "at": at}


class CameBack(DeskError):
    """That amount came back through Razorpay already: is this another refund?"""

    def __init__(self, found: Sequence[Told]) -> None:
        self.found = tuple(found)
        last = max((one.at for one in found if one.at), default=None)
        day = last.astimezone(IST) if last else None
        on = f" on {day.day} {day:%b}" if day else ""
        often = f" {len(found)} times, last{on}" if len(found) > 1 and on else on
        super().__init__(
            409,
            f"{rupees(found[0].amount * PAISE)} already came back through Razorpay{often}. "
            "Is this another one?",
        )


def _whole(least: int) -> int:
    return (least + PAISE // 2) // PAISE


def _back(pay: Mapping[str, Any], refunded: Mapping[str, Any]) -> int:
    """What went back of a payment. ``moved``: refunds that were written by hand on another
    payment than Razorpay names, off the one and on the other."""
    told = sum(paise(one) for one in refunded.values()) + int(pay.get("moved") or 0)
    return min(paise(pay["in"]), max(told, paise(pay.get("said"))))


def heard(pay: dict[str, Any], more: Mapping[str, int], now: datetime) -> None:
    """Each refund once, by its own id: an old message never brings money back in. What a
    person wrote of it first is the same money."""
    refunded = dict(pay.get("refunds") or {})
    for refund_id, amount in more.items():
        first, was = refund_id not in refunded, _back(pay, refunded)
        refunded[refund_id] = amount
        if first:
            beyond = _back(pay, refunded) - was
            one = {"at": now.isoformat(), "more": beyond}
            pay["told"] = {**dict(pay.get("told") or {}), refund_id: one}
    pay["refunds"] = refunded
    pay["back"] = _back(pay, refunded)


def _all(leads: Sequence[Lead]) -> Iterator[tuple[Lead, dict[str, Any], Pays]]:
    for home in leads:
        for link in wants.links(home.payload):
            pays = link.get("pays")
            if isinstance(pays, Mapping):
                yield home, link, {key: dict(pay) for key, pay in pays.items()}


def _put(home: Lead, link: Mapping[str, Any], pays: Pays) -> None:
    kept = [
        {**one, "pays": pays} if one["id"] == link["id"] else one
        for one in wants.links(home.payload)
    ]
    home.payload = {**(home.payload or {}), wants.LINKS: kept}


async def by_hand(
    desk: LeadDesk,
    leads: Sequence[Lead],
    pays: Pays,
    payment_id: str,
    more: Mapping[str, int],
) -> None:
    """Refunds of this payment that a person wrote down before Razorpay told of them, on
    whichever payment: they take nothing off any more. ``pays``: those of the link the message
    is about, which its caller writes."""
    fresh = {key: amount for key, amount in more.items() if key not in pays[payment_id]["refunds"]}
    if not fresh:
        return
    used = {
        str(hand)
        for own in (pays, *(kept for _, _, kept in _all(leads)))
        for pay in own.values()
        for hand in dict(pay.get("hand") or {}).values()
    }
    lines = (
        await desk.db.scalars(
            select(LeadEvent)
            .where(
                LeadEvent.tenant_id == desk.tenant_id,
                LeadEvent.lead_id.in_([lead.id for lead in leads]),
                LeadEvent.kind == "edited",
                LeadEvent.created_at >= desk.now - WITHIN,
                LeadEvent.data[(refunds.REFUND, ON)].as_string().is_not(None),
            )
            .order_by(LeadEvent.created_at, LeadEvent.id)
        )
    ).all()
    for refund_id, amount in fresh.items():
        line = next(
            (
                one
                for one in lines
                if str(one.id) not in used
                and int(one.data[refunds.REFUND].get("amount") or 0) * PAISE == amount
            ),
            None,
        )
        if line is None:
            continue
        used.add(str(line.id))
        pay = pays[payment_id]
        pay["hand"] = {**dict(pay.get("hand") or {}), refund_id: str(line.id)}
        on = {key: int(part) for key, part in line.data[refunds.REFUND][ON].items()}
        away = amount - on.pop(payment_id, 0)
        if away <= 0:
            continue
        pay["moved"] = int(pay.get("moved") or 0) - away
        for key, part in on.items():
            if key in pays:
                pays[key]["moved"] = int(pays[key].get("moved") or 0) + part
                continue
            for home, link, kept in _all(leads):
                if key in kept:
                    kept[key]["moved"] = int(kept[key].get("moved") or 0) + part
                    _put(home, link, kept)


def arrived(
    leads: Sequence[Lead], amount: int, now: datetime, *, whole: bool, known: Collection[str]
) -> tuple[Told, ...]:
    """Refunds of so many rupees that Razorpay told of in the last days, that nobody wrote down
    or was asked about yet. ``whole``: all of the sale is given back, so one that never made the
    sale smaller is no other money."""
    found: list[Told] = []
    for home, link, pays in _all(leads):
        if link.get("test") is True and not (home.test_data and leads[0].test_data):
            continue  # test keys move no money
        for pay in pays.values():
            if whole and not pay.get("lowered"):
                continue
            hand, told = dict(pay.get("hand") or {}), dict(pay.get("told") or {})
            for refund_id, least in dict(pay.get("refunds") or {}).items():
                if refund_id in hand or refund_id in known:
                    continue
                one = told.get(refund_id)
                at = datetime.fromisoformat(one["at"]) if one else None
                beyond = int(one["more"]) if one else paise(least)
                if beyond <= 0 or (at and now - at > WITHIN):
                    continue
                if amount in (_whole(beyond), _whole(paise(least))):
                    found.append(Told(refund_id, amount, at))
    return tuple(sorted(found, key=lambda one: one.at.isoformat() if one.at else ""))


def another(leads: Sequence[Lead], known: Collection[str]) -> None:
    """A person said what they write is none of these refunds: they are not asked again."""
    for home, link, pays in _all(leads):
        mine = False
        for pay in pays.values():
            for refund_id in set(known) & set(dict(pay.get("refunds") or {})):
                hand = dict(pay.get("hand") or {})
                if refund_id not in hand:
                    pay["hand"], mine = {**hand, refund_id: ANOTHER}, True
        if mine:
            _put(home, link, pays)
