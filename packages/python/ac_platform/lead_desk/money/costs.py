"""What pieces cost the company, for a commission counted on profit (27 Dec 2026).

A cost stands beside a product, never in it: the products are read by everybody who sells, by
the AI and by lists, so none of them can carry it by mistake. Only the owner reads and writes
it, and admins where the owner lets them. It is written into the tenant's append-only audit
log (``audit_events``, resource ``lead_cost``), so what stood on an earlier day is still known.

The cost of a piece goes by the same steps as its price ("from 25"); a version with a price of
its own needs a cost of its own. Beside it a product can have a cost per order (delivery,
packing): one time for each product in an order.

An order keeps what it cost (``Kept``), by the costs of its own day: a later change alters no
order. What it cost is known where the products on the customer's page add up to exactly what
was agreed. Else nothing is guessed, and the owner is asked.

The commission of a whole order is the percent of its profit, never less than nothing; a part
of the money earns its part of that. The parts add up to the paisa: each is what the money up
to there earns, less what the money before it did."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Final, NamedTuple
from uuid import UUID

from ac_platform.lead_desk.enquiry_dates import IST
from ac_platform.lead_desk.money.amounts import PAISE
from ac_platform.lead_desk.products import wants
from ac_platform.lead_desk.products.catalogue import Product

RESOURCE: Final = "lead_cost"
PRODUCT: Final = "lead_desk.cost.product"
ORDER: Final = "lead_desk.cost.order"
SEEN: Final = "lead_desk.cost.seen"
WHOLE: Final = 10_000  # 100 %, in hundredths of a percent


class Step(NamedTuple):
    """From this many pieces on, each costs the company this much, in paise."""

    start: int
    cost: int


@dataclass(frozen=True, slots=True)
class Cost:
    """What one product costs, as it was written at a moment."""

    at: datetime
    steps: tuple[Step, ...] = ()
    versions: Mapping[str, int] = field(default_factory=dict)
    order: int = 0

    def each(self, product: Product, pieces: int, version_id: str | None) -> int | None:
        """What one piece costs; None: nobody wrote that."""
        if version_id is not None:
            if version_id in self.versions:
                return self.versions[version_id]
            version = product.version(version_id)
            if version is None or version.price is not None:
                return None
        found = None
        for step in self.steps:
            if found is None or step.start <= pieces:
                found = step.cost
        return found


@dataclass(frozen=True, slots=True)
class Kept:
    """What an order cost, all of it, kept with one of its entries. ``deal``: what was agreed
    for the whole order; ``at``: where in it this entry begins, where it has several."""

    due: str
    lead_id: UUID
    group: str = field(compare=False)
    deal: int
    at: int
    cost: int
    fee: int
    said: bool = field(default=False, compare=False)  # by the owner

    def whole(self, percent: int) -> int:
        """The commission of the whole order: half a paisa counts as one."""
        profit = self.deal * (WHOLE - self.fee) - self.cost * WHOLE
        return max(0, (2 * profit * percent + WHOLE * WHOLE) // (2 * WHOLE * WHOLE))

    def upto(self, percent: int, money: int) -> int:
        """What the first of an order's money earns, up to this much of it."""
        return (2 * money * self.whole(percent) + self.deal) // (2 * self.deal)

    def part(self, percent: int, before: int, received: int) -> int:
        """What this payment earns, where so much came in on the entry before it."""
        start = self.at + before
        return self.upto(percent, start + received) - self.upto(percent, start)

    def stored(self) -> dict[str, Any]:
        return {
            "due": self.due,
            "lead": str(self.lead_id),
            "group": self.group,
            "deal": self.deal,
            "at": self.at,
            "cost": self.cost,
            "fee": self.fee,
            **({"said": True} if self.said else {}),
        }


def kept(data: Mapping[str, Any]) -> Kept:
    return Kept(
        due=str(data["due"]),
        lead_id=UUID(data["lead"]),
        group=str(data["group"]),
        deal=int(data["deal"]),
        at=int(data["at"]),
        cost=int(data["cost"]),
        fee=int(data["fee"]),
        said=data.get("said") is True,
    )


def stored(product_id: str, one: Cost) -> dict[str, Any]:
    return {
        "product": product_id,
        "steps": [list(step) for step in one.steps],
        "versions": dict(one.versions),
        "order": one.order,
    }


def cost(data: Mapping[str, Any], at: datetime) -> Cost:
    return Cost(
        at=at,
        steps=tuple(sorted(Step(int(start), int(each)) for start, each in data["steps"])),
        versions={str(key): int(each) for key, each in data["versions"].items()},
        order=int(data["order"]),
    )


@dataclass(slots=True)
class Costs:
    """Everything written about costs, the oldest first."""

    products: dict[str, list[Cost]] = field(default_factory=lambda: defaultdict(list))
    orders: dict[str, Kept] = field(default_factory=dict)
    seen: set[str] = field(default_factory=set)
    # Orders whose cost was found just now, to be written.
    fresh: list[Kept] = field(default_factory=list)

    def keep(self, one: Kept) -> None:
        self.orders[one.due] = one
        self.fresh.append(one)

    def on(self, product_id: str, at: datetime) -> Cost | None:
        """The cost in force at a moment; where none stood yet, the first one of that day."""
        found = None
        for one in self.products.get(product_id, ()):
            if one.at <= at:
                found = one
            elif found is None and one.at.astimezone(IST).date() == at.astimezone(IST).date():
                return one
        return found

    def of_wants(
        self, payload: Any, products: Sequence[Product], at: datetime
    ) -> tuple[int | None, int | None]:
        """What the products on a customer's page add up to, and what they cost, in paise."""
        listed = wants.kept(payload)
        total = wants.total(wants.views(payload, products))
        if not listed or total is None:
            return None, None
        by = {one.id: one for one in products}
        whole, once = 0, dict[str, int]()
        for one in listed:
            product = by.get(str(one.get("product") or ""))
            stood = self.on(product.id, at) if product is not None else None
            if product is None or stood is None:
                return total * PAISE, None
            pieces = int(one["pieces"])
            each = stood.each(product, pieces, str(one["version"]) if one.get("version") else None)
            if each is None:
                return total * PAISE, None
            whole += each * pieces
            once[product.id] = stood.order
        return total * PAISE, whole + sum(once.values())


def earns(percent: int, price: int, pieces: int, cost: int, fee: int) -> int:
    """What a seller earns on one piece when so many are sold at this price (paise), all costs
    taken off: whole paise, never more than it will be."""
    one = Kept("", UUID(int=0), "", price * pieces, 0, cost, fee)
    return one.whole(percent) // pieces
