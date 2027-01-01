"""What a seller earns on money that came in (27 Dec 2026).

Counted on money that came in, never on Won: a Won order with no money in is ₹0. Money comes in
by a payment marked in Money to collect (book.py) or by a payment link (razorpay/links.py),
with or without an entry for it there. The same money earns once: what of a link's payment lies
on entries is counted there, and only the rest by itself. Where a link's payment and a typed one
may be one, the second earns nothing until somebody says so: Money to collect asks where the
link's payment lies on an entry (same.py), and that answer counts here; where it lies on none,
the owner is asked here, and that answer counts there.

The owner sets each seller's percent on a customer's first order and on the orders after it,
from which day it counts and on which day of the month it is paid. The first order is the first
win and what was agreed for it: neither a later win nor a link's sum makes it bigger. Where that
is wrong, the owner turns a line round: it is taken back, and a new one written.

Every payment on an order makes one line, exact to the paisa, and so does a payment taken back,
with the same amount less. A line is written once into the tenant's append-only audit log
(``audit_events``, resource ``lead_commission``) and never changed: "Paid" and an owner's
decision are lines of their own there, with who and when. Lines are written with a payment, when
a lead is won and with an owner's change; what isn't written yet (money that came in before this
was switched on) is worked out the same way. No names and no words of a customer go into it.
A test lead earns nothing, nor does somebody who is moved to a list that is not Sales; back in
Sales, their money earns again.

The seller is the one the order was won by. If that customer is with somebody else now, nobody
earns until the owner says who; the same where a customer was first won before the seller's
first percent and buys again under it: once the owner said who, the percent of that day counts.
A seller's rule counts a percent of the money received, or of the profit on it: what was agreed
less what it cost the company and less the payment fee. What an order cost is kept with it, and
where it isn't known the owner is asked before anything is earned (costs.py). A seller is told
that it waits for the owner, and never a cost or a profit.

Off until the owner switches it on: then nothing is asked, written or shown. The app moves no
money: "Paid" says that the owner did."""

from __future__ import annotations

import calendar
from collections import defaultdict
from collections.abc import Collection, Iterator, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import date, datetime, timedelta
from typing import Any, Final, Literal
from uuid import UUID, uuid5

from pydantic import Field, field_validator
from sqlalchemy import and_, exists, func, not_, select

from ac_platform.audit.models import AuditEvent
from ac_platform.audit.service import AuditRepository
from ac_platform.conversation_intelligence.sales_xray_tenants import SALES_XRAY_MEMBER_ROLES
from ac_platform.lead_desk.contracts import Command, Model
from ac_platform.lead_desk.enquiry_dates import IST
from ac_platform.lead_desk.models import Lead, LeadDealAmount, LeadEvent
from ac_platform.lead_desk.money import book, costs
from ac_platform.lead_desk.money.amounts import AMOUNT_MAX, PAISE, Paise, RupeesIn, rupees
from ac_platform.lead_desk.money.same import WITHIN
from ac_platform.lead_desk.money.same import amount as pay_amount
from ac_platform.lead_desk.products import catalogue, wants
from ac_platform.lead_desk.store import DeskError, LeadDesk
from ac_platform.tenancy.models import Membership

KEY: Final = "commission"
RESOURCE: Final = "lead_commission"
LINE: Final = "lead_desk.commission.line"
DECIDED: Final = "lead_desk.commission.decided"
PAID: Final = "lead_desk.commission.paid"
UNPAID: Final = "lead_desk.commission.paid_undone"
SAME: Final = "lead_desk.commission.same"
SPACE: Final = UUID("5b3f3d1e-7a57-4c0e-9d61-6f0f6f8b2c10")
WHOLE: Final = 10_000  # 100 %, in hundredths of a percent
WEB: Final = "webhook"  # a person who filled in the form on the company's own website
SHOWN: Final = 300
LINK: Final = "link:"  # what a line of a link's payment names in place of an entry
Order = Literal["first", "repeat"]
Repeat = Literal["customer", "business"]
Of = Literal["received", "profit"]
Lasts = Literal["always", "year", "half_year"]
LASTS_DAYS: Final[dict[str, int | None]] = {"always": None, "year": 365, "half_year": 183}


# ----- the owner's rule ----------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Rule:
    """One seller's percents (hundredths of a percent) from a day on."""

    start: date
    first: int
    repeat: int
    pay_day: int
    of: Of = "received"


@dataclass(frozen=True, slots=True)
class Choices:
    on: bool = False
    repeat: Repeat = "customer"
    lasts: Lasts = "always"
    web: bool = True
    fee: int = 0
    asked: bool = False
    # Whether admins read and write what products cost, beside the owner.
    admins: bool = False
    sellers: Mapping[UUID, tuple[Rule, ...]] = field(default_factory=dict)

    @property
    def profit(self) -> bool:
        """Whether anybody's commission is counted on profit."""
        return any(rule.of == "profit" for rules in self.sellers.values() for rule in rules)

    def rule(self, seller: UUID | None, day: date) -> Rule | None:
        """The rule that stood for this seller on an order's day; the newest one of a day."""
        found = None
        for one in self.sellers.get(seller, ()) if seller is not None else ():
            if one.start <= day and (found is None or one.start >= found.start):
                found = one
        return found


def read(config: Mapping[str, Any]) -> Choices:
    raw = config.get(KEY)
    if not isinstance(raw, Mapping):
        return Choices()
    sellers = raw.get("sellers")
    return Choices(
        on=raw.get("on") is True,
        repeat="business" if raw.get("repeat") == "business" else "customer",
        lasts=raw["lasts"] if raw.get("lasts") in LASTS_DAYS else "always",
        web=raw.get("web") is not False,
        fee=int(raw.get("fee") or 0),
        asked=raw.get("asked") is True,
        admins=raw.get("admins") is True,
        sellers={
            UUID(person): tuple(
                Rule(
                    date.fromisoformat(one["from"]),
                    int(one["first"]),
                    int(one["repeat"]),
                    int(one["pay_day"]),
                    "profit" if one.get("of") == "profit" else "received",
                )
                for one in rules
            )
            for person, rules in (sellers.items() if isinstance(sellers, Mapping) else ())
        },
    )


def share(received: int, percent: int, fee: int = 0) -> int:
    """The commission on what came in, both in paise: half a paisa counts as one."""
    whole = received * (WHOLE - fee) * percent
    return (2 * whole + WHOLE * WHOLE) // (2 * WHOLE * WHOLE)


def next_pay_day(day: int, today: date) -> date:
    """The next of these days of the month, today included; the 31st: the month's last."""
    year, month = today.year, today.month
    while True:
        found = date(year, month, min(day, calendar.monthrange(year, month)[1]))
        if found >= today:
            return found
        year, month = (year + 1, 1) if month == 12 else (year, month + 1)


# ----- what the app sends and gets -----------------------------------------------------------


def _hundredths(value: float) -> int:
    found = round(value * 100)
    if abs(found - value * 100) > 1e-6:
        raise ValueError("A percent has two decimals at most.")
    return found


class ChoicesCommand(Command):
    """What is left out stays as it is."""

    on: bool | None = None
    repeat: Repeat | None = None
    lasts: Lasts | None = None
    web: bool | None = None
    fee_percent: float | None = Field(default=None, ge=0, le=50)
    cost_admins: bool | None = None

    @field_validator("fee_percent")
    @classmethod
    def _two(cls, value: float | None) -> float | None:
        if value is not None:
            _hundredths(value)
        return value


class RuleCommand(Command):
    first_percent: float = Field(ge=0, le=100)
    repeat_percent: float = Field(ge=0, le=100)
    start: date
    pay_day: int = Field(ge=1, le=31)
    # Left out: as it was, and at first of the money received.
    of: Of | None = None

    @field_validator("first_percent", "repeat_percent")
    @classmethod
    def _two(cls, value: float) -> float:
        _hundredths(value)
        return value


class DecideCommand(Command):
    lead_id: UUID
    due_id: str = Field(min_length=1, max_length=64)
    # Who earns on this order; nobody: no commission on it.
    person_id: UUID | None


class OrderCommand(Command):
    """Whether a line is for the customer's first order or for one after it."""

    order: Order


class CostStepIn(Command):
    start: int = Field(alias="from", ge=1, le=catalogue.PIECES_MAX, strict=True)
    cost: RupeesIn = Field(ge=0, le=AMOUNT_MAX)


class VersionCostIn(Command):
    version_id: str = Field(min_length=1, max_length=40)
    cost: RupeesIn = Field(ge=0, le=AMOUNT_MAX)


class ProductCostIn(Command):
    """What one piece costs the company, from so many on, and what comes once per order."""

    steps: tuple[CostStepIn, ...] = Field(default=(), max_length=catalogue.LINES_MAX)
    versions: tuple[VersionCostIn, ...] = Field(default=(), max_length=catalogue.VERSIONS_MAX)
    order: RupeesIn = Field(default=0, ge=0, le=AMOUNT_MAX)

    @field_validator("steps")
    @classmethod
    def _once(cls, value: tuple[CostStepIn, ...]) -> tuple[CostStepIn, ...]:
        if len({one.start for one in value}) < len(value):
            raise ValueError("Two costs start at the same number.")
        return value


class CostCommand(Command):
    """What an order cost the company, all of it."""

    lead_id: UUID
    due_id: str = Field(min_length=1, max_length=64)
    cost: RupeesIn = Field(ge=0, le=AMOUNT_MAX)


class SeenCommand(Command):
    due_id: str = Field(min_length=1, max_length=64)


class SameCommand(Command):
    lead_id: UUID
    pay_id: str = Field(min_length=1, max_length=64)
    # One payment, written down twice; or two.
    same: bool


class PaidCommand(Command):
    command_id: UUID
    day: date
    reference: str | None = Field(default=None, max_length=80)
    # What the owner saw and paid: another sum by now is asked again.
    amount: RupeesIn = Field(ge=1)


class RuleView(Model):
    first_percent: float
    repeat_percent: float
    start: date
    pay_day: int
    of: Of = "received"


class LineView(Model):
    line_id: str
    lead_id: UUID
    name: str
    what: str | None
    received: Paise
    # Of the profit: only the owner is told the percent beside the line.
    percent: float | None
    of: Of = "received"
    # Of the profit, for the owner: the order whose cost can be put right.
    due_id: str | None = None
    order: Order
    commission: Paise
    day: date
    # "back": this payment was taken back, or this line takes one back.
    state: Literal["earned", "paid", "back"]
    paid_on: date | None = None


class CostStep(Model):
    start: int = Field(serialization_alias="from")
    cost: Paise


class VersionCost(Model):
    version_id: str
    cost: Paise


class ProductCost(Model):
    """What a product costs, for the owner."""

    steps: tuple[CostStep, ...] = ()
    versions: tuple[VersionCost, ...] = ()
    order: Paise = 0


class EarnStep(Model):
    """What a seller earns on a piece when so many are bought: on a customer's first order,
    and on a later one."""

    version_id: str | None
    start: int = Field(serialization_alias="from")
    first: Paise
    repeat: Paise


class EarnView(Model):
    steps: tuple[EarnStep, ...] = ()


class WaitView(Model):
    """Money that came in and earns once the owner has said something about the order."""

    lead_id: UUID
    name: str
    what: str | None
    received: Paise


class PayoutView(Model):
    payout_id: str
    day: date
    reference: str | None
    amount: Paise
    undone: bool


class SellerView(Model):
    person_id: UUID
    name: str
    rule: RuleView | None
    # Earned and not paid yet, less what was taken back.
    to_pay: Paise
    waiting: Paise
    paid: Paise
    next_pay_day: date | None
    lines: tuple[LineView, ...]
    more: int
    waits: tuple[WaitView, ...] = ()
    payouts: tuple[PayoutView, ...]


class SellerRow(Model):
    person_id: UUID
    name: str
    rule: RuleView | None
    to_pay: Paise
    waiting: Paise
    paid: Paise
    next_pay_day: date | None


class Someone(Model):
    person_id: UUID
    name: str


class Question(Model):
    """An order the owner is asked about: who earns on it? ``moved``: its customer went to
    another seller. ``early``: they first bought before the seller's first percent."""

    lead_id: UUID
    due_id: str
    name: str
    what: str | None
    received: Paise
    people: tuple[Someone, ...]
    why: Literal["moved", "early"]


class CostAsk(Model):
    """An order that earns of its profit, and nobody knows what it cost."""

    lead_id: UUID
    due_id: str
    name: str
    what: str | None
    agreed: Paise
    received: Paise
    # What the products on the customer's page cost, where they don't add up to what was agreed.
    guess: Paise | None


class NoProfit(Model):
    """An order that brought no profit: its seller earns nothing on it. Told once."""

    lead_id: UUID
    due_id: str
    name: str
    agreed: Paise


class SameAsk(Model):
    """A link's payment and a typed one of the same amount: one payment, or two?"""

    lead_id: UUID
    pay_id: str  # the one that earns nothing until it is answered
    name: str
    amount: Paise
    link_day: date
    typed_day: date


class ChoicesView(Model):
    repeat: Repeat
    lasts: Lasts
    web: bool
    fee_percent: float
    cost_admins: bool = False


class CommissionPage(Model):
    on: bool
    can_set: bool
    mine: SellerView | None = None
    choices: ChoicesView | None = None
    sellers: tuple[SellerRow, ...] = ()
    questions: tuple[Question, ...] = ()
    # Orders the owner said nobody earns on: that can still be changed.
    nobody: tuple[Question, ...] = ()
    same: tuple[SameAsk, ...] = ()
    # Whether anybody earns of the profit: only then costs are asked for and shown.
    profit: bool = False
    costs: tuple[CostAsk, ...] = ()
    no_profit: tuple[NoProfit, ...] = ()


# ----- the lines -----------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Line:
    id: str
    lead_id: UUID
    due: str
    pay: str
    seller: UUID
    received: int
    percent: int
    fee: int
    order: Order
    commission: int
    day: date
    back_of: str | None = None
    fixed: bool = False  # the owner said which order it is
    cost: costs.Kept | None = None  # of the profit: what its order cost

    def stored(self) -> dict[str, Any]:
        return {
            "line": self.id,
            "lead": str(self.lead_id),
            "due": self.due,
            "pay": self.pay,
            "seller": str(self.seller),
            "received": self.received,
            "percent": self.percent,
            "fee": self.fee,
            "order": self.order,
            "commission": self.commission,
            "day": self.day.isoformat(),
            **({"back_of": self.back_of} if self.back_of else {}),
            **({"fixed": True} if self.fixed else {}),
            **({"cost": self.cost.stored()} if self.cost else {}),
        }


def _line(data: Mapping[str, Any]) -> Line:
    return Line(
        id=str(data["line"]),
        lead_id=UUID(data["lead"]),
        due=str(data["due"]),
        pay=str(data["pay"]),
        seller=UUID(data["seller"]),
        received=int(data["received"]),
        percent=int(data["percent"]),
        fee=int(data["fee"]),
        order="repeat" if data["order"] == "repeat" else "first",
        commission=int(data["commission"]),
        day=date.fromisoformat(data["day"]),
        back_of=data.get("back_of"),
        fixed=data.get("fixed") is True,
        cost=costs.kept(data["cost"]) if data.get("cost") else None,
    )


@dataclass(frozen=True, slots=True)
class Payout:
    id: str
    seller: UUID
    day: date
    reference: str | None
    amount: int
    lines: tuple[str, ...]


@dataclass(slots=True)
class Ledger:
    """What stands written: lines, payouts and the owner's decisions."""

    lines: dict[str, Line] = field(default_factory=dict)
    payouts: dict[str, Payout] = field(default_factory=dict)
    undone: set[str] = field(default_factory=set)
    decided: dict[str, UUID | None] = field(default_factory=dict)
    # A payment that may have been another one: that one, and whether it was.
    same: dict[str, tuple[str, bool]] = field(default_factory=dict)
    # What products and orders cost; read only where somebody earns of the profit.
    spent: costs.Costs = field(default_factory=costs.Costs)

    def paid_in(self) -> dict[str, Payout]:
        """Each paid line's payout."""
        return {
            line: payout
            for payout in self.payouts.values()
            if payout.id not in self.undone
            for line in payout.lines
        }

    def backs(self) -> set[str]:
        return {line.back_of for line in self.lines.values() if line.back_of}

    def made(self) -> dict[tuple[str, str], list[Line]]:
        """What each payment earned on an order, the oldest line first."""
        found: dict[tuple[str, str], list[Line]] = defaultdict(list)
        for line in self.lines.values():
            if not line.back_of:
                found[line.pay, line.due].append(line)
        return found

    def standing(self) -> dict[str, list[Line]]:
        """The lines that count, by their order: neither taken back nor taking one back."""
        found, backs = defaultdict[str, list[Line]](list), self.backs()
        for line in self.lines.values():
            if not line.back_of and line.id not in backs:
                found[line.due].append(line)
        return found

    def fixed(self) -> dict[str, Order]:
        """Orders of which the owner said whether they are the first one."""
        return {line.due: line.order for line in self.lines.values() if line.fixed}


@dataclass(frozen=True, slots=True)
class Won:
    day: date
    seller: UUID | None
    amount: int | None  # paise
    again: bool  # someone of the same business bought before
    at: str = ""  # the moment, where it is known


@dataclass(frozen=True, slots=True)
class Terms:
    seller: UUID
    percent: int
    order: Order
    of: Of = "received"


ASK: Final = "ask"


def _id(*parts: str) -> str:
    return uuid5(SPACE, ":".join(parts)).hex


def _day(value: Any) -> date:
    return datetime.fromisoformat(str(value)).astimezone(IST).date()


@dataclass(frozen=True, slots=True)
class Came:
    """Money of one payment on one order, as it stands now."""

    lead_id: UUID
    due: str
    pay: str
    received: int  # nothing: it was taken back, or lies on entries
    at: str
    changed: str = ""  # when that was, where it is known


@dataclass(frozen=True, slots=True)
class Pair:
    """A payment that waits, and the one it may be."""

    waits: str
    other: str
    link: Came
    typed: Came
    amount: int


@dataclass(frozen=True, slots=True)
class Taken:
    """A customer's money: what came in, and the links that stand beside the entries."""

    came: list[Came]
    links: dict[str, tuple[str, int]]  # by its name in a line: since when, and for how much
    pairs: list[Pair]


def _mapping(value: Any) -> Mapping[str, Any]:
    return value if isinstance(value, Mapping) else {}


def _asked(pays: Sequence[Mapping[str, Any]]) -> bool:
    """Whether Money to collect itself asks, or asked, if this payment is another one."""
    return any(isinstance(pay.get("same"), Mapping) for pay in pays)


class _Entries:
    """The payments in Money to collect, by their id: one can lie in parts on two merged
    leads. Knows which of them a link made."""

    def __init__(self, purse: book.Purse) -> None:
        self.by: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for _, money in purse.everywhere():
            for pay in money["pays"]:
                self.by[str(pay["id"])].append(pay)
        self.linked = {one for one, pays in self.by.items() if any(p.get("link") for p in pays)}
        # Those Money to collect asks, or asked, about: one question, wherever it is answered.
        self.asked = {one for one, pays in self.by.items() if _asked(pays)} | {
            str(pay["same"].get("as")) for pays in self.by.values() for pay in pays if _asked([pay])
        }

    def lies(self, entry: Any, whole: int) -> int:
        """How much of a link's payment its entry speaks for. One that was taken off, waits for
        an answer or lies with a lead that isn't here any more speaks for all of it; one that
        lies there in part, for that part too."""
        if not entry:
            return 0
        self.linked.add(str(entry))
        pays = self.by.get(str(entry), [])
        silent = any(
            pay.get("undone_at") or (_asked([pay]) and not pay["same"].get("said")) for pay in pays
        )
        if silent or not pays:
            return whole
        here = sum(int(part) for pay in pays for part in pay["parts"].values())
        gone = max(int(pay.get("whole") or 0) for pay in pays) - sum(pay_amount(p) for p in pays)
        return min(whole, here + max(0, gone))


def _loose(
    purse: book.Purse, entries: _Entries
) -> tuple[list[tuple[Came, int]], dict[str, tuple[str, int]], set[str]]:
    """What came by payment links and lies on no entry, each with its whole payment; those
    links; and the payments that were asked about already."""
    found: list[tuple[Came, int]] = []
    links: dict[str, tuple[str, int]] = {}
    asked: set[str] = set()
    here = [home for home, _ in purse.everywhere()]
    # A merged test lead's own round is no money; what its link brings since is the customer's.
    tests = [home for home, _ in purse.aside if home not in here and home.merged_at]
    for home in (*here, *tests):
        since = home.merged_at if home in tests else None
        for one in wants.links(home.payload):
            if one.get("test") is True and (since is not None or not home.test_data):
                continue  # test keys move no money
            name, known = f"{LINK}{one['id']}", _mapping(one.get("due"))
            pool = entries.lies(known.get("pay"), int(known.get("net") or 0))
            rest, laid = 0, 0
            pays = sorted(
                (
                    (pay_id, pay)
                    for pay_id, pay in _mapping(one.get("pays")).items()
                    if since is None or datetime.fromisoformat(str(pay["at"])) >= since
                ),
                key=lambda pair: (str(pair[1]["at"]), pair[0]),
            )
            for pay_id, pay in pays:
                whole = int(pay.get("in") or 0)
                net = max(0, whole - int(pay.get("back") or 0))
                entry = _mapping(pay.get("due")).get("pay")
                if entry:
                    covered = entries.lies(entry, net)
                else:
                    covered = min(net, pool)
                    pool -= covered
                if str(entry or known.get("pay")) in entries.asked:
                    asked.add(pay_id)
                rest, laid = rest + net - covered, laid + covered
                found.append((Came(home.id, name, pay_id, net - covered, str(pay["at"])), whole))
            if rest:
                size = max(rest, int(one["amount"]) * PAISE - laid)
                links[name] = str(pays[0][1]["at"]), size
    return found, links, asked


def taken(ledger: Ledger, purse: book.Purse) -> Taken:
    """Every payment once, whatever way it came."""
    entries = _Entries(purse)
    loose, links, asked = _loose(purse, entries)
    came = [
        Came(
            lead.id,
            due_id,
            str(pay["id"]),
            0 if pay.get("undone_at") else int(part),
            str(pay["at"]),
            str(pay.get("undone_at") or ""),
        )
        for lead, money in purse.everywhere()
        for pay in money["pays"]
        for due_id, part in pay["parts"].items()
    ]
    asked |= ledger.same.keys() | {other for other, _ in ledger.same.values()}
    whole: dict[str, int] = defaultdict(int)
    for one in came:
        whole[one.pay] += one.received
    typed = {
        one.pay: one
        for one in came
        if one.received
        and one.pay not in entries.linked | asked
        and not _asked(entries.by[one.pay])
    }
    backs = ledger.backs()
    earned = {
        pay for (pay, _), made in ledger.made().items() if any(m.id not in backs for m in made)
    }
    pairs: list[Pair] = []
    out: set[str] = set()
    for one, amount in sorted(loose, key=lambda pair: pair[0].at):
        near = [
            other
            for other in typed.values()
            if whole[other.pay] == amount
            and abs(datetime.fromisoformat(other.at) - datetime.fromisoformat(one.at)) <= WITHIN
        ]
        if not near or not one.received or one.pay in asked:
            continue
        twin = max(near, key=lambda each: each.at)
        del typed[twin.pay]
        first, second = sorted((one, twin), key=lambda each: (each.pay not in earned, each.at))
        pairs.append(Pair(second.pay, first.pay, link=one, typed=twin, amount=amount))
        # Both earned already, on two leads that were merged since: asked too, but nothing is
        # taken back before the answer.
        if second.pay not in earned:
            out.add(second.pay)
    came += [one for one, _ in loose]
    counted = {one.due for one, _ in loose if one.received and one.pay not in out}
    return Taken(
        [replace(one, received=0) if one.pay in out else one for one in came],
        {name: kept for name, kept in links.items() if name in counted},
        pairs,
    )


@dataclass(frozen=True, slots=True)
class Deal:
    """What an entry is a part of: the first order can lie in several, all others are one."""

    group: str
    since: str
    whole: int  # what was agreed for all of it
    at: int  # where in it this entry begins


def _known(purse: book.Purse, links: Mapping[str, tuple[str, int]]) -> list[tuple[str, str, int]]:
    """Every entry and every link nobody wrote one for: since when, its name, how much."""
    homes = purse.everywhere()
    paid = {due_id for _, money in homes for due_id in book.paid_on(money)}
    known = [
        (str(due.get("at") or ""), str(due["id"]), int(due["amount"]))
        for _, money in homes
        for due in money["dues"]
        if not due.get("off_at") or due["id"] in paid
    ]
    return sorted(known + [(at, name, amount) for name, (at, amount) in links.items()])


def _orders(
    purse: book.Purse, won: Won, links: Mapping[str, tuple[str, int]]
) -> Iterator[tuple[str, str, Order]]:
    """Each order of a customer's money, oldest first: its name, since when, and whether it
    belongs to the first order. An order is an entry, or a link nobody wrote an entry for. The
    first one is what was Won: its halves put in as two entries are one order."""
    # An offer's entry includes the whole order, even when paid in instalments.
    # A refund can shrink that entry without making the next order part of it.
    offers = {
        due["id"] for _, money in purse.everywhere() for due in money["dues"] if due.get("offer")
    }
    before = 0
    for index, (at, name, amount) in enumerate(_known(purse, links)):
        first = index == 0 or (won.amount is not None and before < won.amount)
        yield name, at, "first" if first and not won.again else "repeat"
        before += amount
        if name in offers and won.amount is not None:
            before = max(before, won.amount)


def deals(
    ledger: Ledger, purse: book.Purse, won: Won, links: Mapping[str, tuple[str, int]]
) -> dict[str, Deal]:
    """Which order each entry belongs to, and how much was agreed for it."""
    fixed = ledger.fixed()
    first = {
        name
        for name, _, order in _orders(purse, won, links)
        if order == "first" and fixed.get(name, "first") == "first"
    }
    known = _known(purse, links)
    whole = max(won.amount or 0, sum(amount for _, name, amount in known if name in first))
    found: dict[str, Deal] = {}
    before, group, since = 0, "", ""
    for at, name, amount in known:
        if name in first:
            group, since = group or name, since or at
            found[name] = Deal(group, won.at or since, whole, before)
            before += amount
        else:
            found[name] = Deal(name, at, amount, 0)
    return found


def _percent(
    choices: Choices, seller: UUID, won: Won, at: str, order: Order, *, said: bool = False
) -> tuple[int, Of] | None:
    """A seller's percent on an order and what it is of, 0 after the repeat percent's last
    day; None: no rule stood for them that day. ``said``: the owner spoke of this order, so
    where the first win was before the seller's first rule, the rule of the order's own day
    counts."""
    own = max(won.day, _day(at))
    day = won.day if order == "first" else own
    rule, lasts = choices.rule(seller, day), LASTS_DAYS[choices.lasts]
    if rule is None and said:
        rule = choices.rule(seller, own)
    if rule is None:
        return None
    if order == "first":
        return rule.first, rule.of
    over = lasts is not None and day > won.day + timedelta(days=lasts)
    return 0 if over else rule.repeat, rule.of


def terms(
    choices: Choices,
    ledger: Ledger,
    purse: book.Purse,
    won: Won,
    links: Mapping[str, tuple[str, int]],
) -> dict[str, Terms | Literal["ask"]]:
    """Who earns how much on each order; orders nobody earns on are left out. Asked: a
    customer who is with somebody else now, and one first won before the seller's first rule
    who orders under it."""
    found: dict[str, Terms | Literal["ask"]] = {}
    fixed = ledger.fixed()
    for name, at, reckoned in _orders(purse, won, links):
        order = fixed.get(name, reckoned)
        seller = won.seller
        if name in ledger.decided:
            seller = ledger.decided[name]
        elif purse.lead.source == WEB and not choices.web:
            continue
        elif seller is None or seller != purse.lead.owner_person_id:
            if choices.sellers.keys() & {seller, purse.lead.owner_person_id}:
                found[name] = "ask"
            continue
        if seller is None:
            continue
        said = name in ledger.decided or name in fixed
        stood = _percent(choices, seller, won, at, order, said=said)
        if stood is not None and stood[0]:
            found[name] = Terms(seller, stood[0], order, stood[1])
        elif stood is None:
            own = _percent(choices, seller, won, at, order, said=True)
            if own is not None and own[0]:
                found[name] = "ask"
    return found


def _less(line: Line, at: int, day: date) -> Line:
    """The line that takes one back: the ``at``-th of its payment."""
    return replace(
        line,
        id=_id("back", line.pay, line.due, *([str(at)] if at else [])),
        received=-line.received,
        commission=-line.commission,
        day=day,
        back_of=line.id,
        fixed=False,
    )


def _name(pay: str, due: str, at: int) -> str:
    """The id of a payment's line on an order, the ``at``-th of them."""
    return _id("line", pay, due, *([str(at)] if at else []))


def _earned(line: Line, others: Sequence[Line]) -> Line:
    """The line with its commission: a share of the money or, of the profit, what the order's
    money up to there earns less what the money before it did."""
    if line.cost is None:
        return replace(line, commission=share(line.received, line.percent, line.fee))
    before = sum(one.received for one in others)
    earned = line.cost.part(line.percent, before, line.received)
    if all((one.cost, one.percent) == (line.cost, line.percent) for one in others):
        # After one was taken back in between: together they are right to the paisa.
        due = line.cost.part(line.percent, 0, before)
        earned += due - sum(one.commission for one in others)
    return replace(line, commission=earned)


def costless(
    ledger: Ledger, choices: Choices, purse: book.Purse, won: Won
) -> dict[str, tuple[Terms, int]]:
    """Orders that earn of their profit and nobody knows what they cost: who earns, and what
    came in."""
    if not choices.profit or purse.test:
        return {}
    money = taken(ledger, purse)
    known = ledger.standing()
    found: dict[str, tuple[Terms, int]] = {}
    earns = terms(choices, ledger, purse, won, money.links)
    for one in money.came:
        who = earns.get(one.due)
        if not one.received or not isinstance(who, Terms) or who.of == "received":
            continue
        if one.due in ledger.spent.orders or any(line.pay == one.pay for line in known[one.due]):
            continue
        found[one.due] = who, found.get(one.due, (who, 0))[1] + one.received
    return found


def lines_due(
    ledger: Ledger, choices: Choices, purse: book.Purse, won: Won | None, today: date
) -> tuple[list[Line], dict[str, int]]:
    """The lines this customer's payments still have to make, and what came in on orders the
    owner must decide on first (per order). A test lead's money is none."""
    new: list[Line] = []
    asks: dict[str, int] = defaultdict(int)
    money = taken(ledger, purse)
    earns = terms(choices, ledger, purse, won, money.links) if won is not None else {}
    backs, known = ledger.backs(), ledger.made()
    standing = ledger.standing()

    def add(line: Line) -> None:
        new.append(line)
        if line.back_of:
            standing[line.due] = [one for one in standing[line.due] if one.id != line.back_of]
        else:
            standing[line.due].append(line)

    for one in money.came:
        made = known.get((one.pay, one.due), [])
        received = 0 if purse.test else one.received
        at = next((n for n, line in reversed([*enumerate(made)]) if line.id not in backs), None)
        if at is not None:
            stands = made[at]
            if stands.received == received:
                continue
            add(_less(stands, at, _day(one.changed) if one.changed else today))
            if received:
                # Some of it went back: the rest earns as it did.
                rest = replace(stands, id=_name(one.pay, one.due, len(made)), received=received)
                add(_earned(rest, standing[one.due]))
            continue
        due_terms = earns.get(one.due)
        if not received or due_terms is None:
            continue
        if not isinstance(due_terms, Terms):
            asks[one.due] += received
            continue
        cost = ledger.spent.orders.get(one.due) if due_terms.of == "profit" else None
        if due_terms.of == "profit" and cost is None:
            continue  # ``costless``: the owner is asked
        line = Line(
            id=_name(one.pay, one.due, len(made)),
            lead_id=one.lead_id,
            due=one.due,
            pay=one.pay,
            seller=due_terms.seller,
            received=received,
            percent=due_terms.percent,
            fee=cost.fee if cost else choices.fee,
            order=due_terms.order,
            commission=0,
            day=_day(one.at),
            cost=cost,
        )
        add(_earned(line, standing[one.due]))
    return new, dict(asks)


# ----- the desk's part -----------------------------------------------------------------------


@dataclass(slots=True)
class Seen:
    """The whole company's commission as it stands now."""

    choices: Choices
    ledger: Ledger
    waiting: dict[UUID, int] = field(default_factory=lambda: defaultdict(int))
    # Whose order it is, and what for, by the order's name.
    words: dict[str, tuple[str, str | None]] = field(default_factory=dict)
    questions: list[Question] = field(default_factory=list)
    costs: list[CostAsk] = field(default_factory=list)
    no_profit: list[NoProfit] = field(default_factory=list)
    waits: dict[UUID, list[WaitView]] = field(default_factory=lambda: defaultdict(list))
    nobody: list[Question] = field(default_factory=list)
    same: list[SameAsk] = field(default_factory=list)

    def name(self, purse: book.Purse) -> None:
        for home, money in (*purse.homes, *purse.aside):
            for due in money["dues"]:
                self.words[due["id"]] = purse.lead.name, due.get("what")
            for one in wants.links(home.payload):
                self.words[f"{LINK}{one['id']}"] = purse.lead.name, one.get("words") or None


class Commission:
    def __init__(self, desk: LeadDesk) -> None:
        self.desk = desk
        self.db = desk.db

    @property
    def owner(self) -> bool:
        return self.desk.viewer.role == "owner"

    @property
    def _today(self) -> date:
        return self.desk.now.astimezone(IST).date()

    async def purses(self) -> list[book.Purse]:
        """Everybody whose money came in, by an entry or by a link; test leads and people who
        stand in no sales list are marked."""
        every = await book.Book(self.desk).purses(everyone=True, links=True, lists=True)
        return await self._marked(every)

    async def purse(self, lead: Lead) -> book.Purse:
        """One customer's money, with that of the leads merged into them."""
        rows = await self.db.scalars(
            select(Lead).where(Lead.id.in_(await self.desk.joined(lead.id))).order_by(Lead.id)
        )
        return (await self._marked([book.gathered(lead, rows.all(), links=True)]))[0]

    async def _marked(self, purses: list[book.Purse]) -> list[book.Purse]:
        real = await self.desk.real_leads()
        if real and purses:
            ids = [purse.lead.id for purse in purses]
            tests = set(
                await self.db.scalars(
                    select(Lead.id).where(
                        Lead.tenant_id == self.desk.tenant_id, Lead.id.in_(ids), not_(and_(*real))
                    )
                )
            )
            for purse in purses:
                purse.test = purse.lead.id in tests
        return purses

    def _owner_only(self) -> None:
        if not self.owner:
            raise DeskError(403, "Only the owner sets and pays commission.")

    async def choices(self) -> Choices:
        return read((await self.desk.settings())[1])

    async def _alone(self) -> None:
        """One change of a company's commission at a time."""
        await self.db.execute(
            select(
                func.pg_advisory_xact_lock(
                    func.hashtextextended(f"commission:{self.desk.tenant_id}", 0)
                )
            )
        )

    async def _write(
        self,
        action: str,
        payload: Mapping[str, Any],
        resource: str,
        event_id: UUID | None = None,
        *,
        kind: str = RESOURCE,
    ) -> None:
        await AuditRepository(self.db).append(
            tenant_id=self.desk.tenant_id,
            actor_person_id=self.desk.viewer.person_id,
            actor_type="person",
            action=action,
            resource_type=kind,
            resource_id=resource,
            payload=payload,
            event_id=event_id,
            now=self.desk.now,
        )

    async def _keep_line(self, line: Line) -> None:
        """Written once in this company: another one may hold a payment of the same id."""
        once = uuid5(SPACE, f"{self.desk.tenant_id}:{line.id}")
        await self._write(LINE, line.stored(), line.id, once)

    async def ledger(self) -> Ledger:
        found = Ledger()
        rows = await self.db.execute(
            select(AuditEvent.action, AuditEvent.payload)
            .where(
                AuditEvent.tenant_id == self.desk.tenant_id, AuditEvent.resource_type == RESOURCE
            )
            .order_by(AuditEvent.sequence_no)
        )
        for action, data in rows.tuples():
            if action == LINE:
                line = _line(data)
                found.lines.setdefault(line.id, line)
            elif action == DECIDED:
                found.decided[str(data["due"])] = UUID(data["seller"]) if data["seller"] else None
            elif action == PAID:
                found.payouts[str(data["payout"])] = Payout(
                    id=str(data["payout"]),
                    seller=UUID(data["seller"]),
                    day=date.fromisoformat(data["day"]),
                    reference=data.get("reference"),
                    amount=int(data["amount"]),
                    lines=tuple(data["lines"]),
                )
            elif action == SAME:
                found.same[str(data["pay"])] = str(data["as"]), data["same"] is True
            elif action == UNPAID:
                found.undone.add(str(data["payout"]))
        if (await self.choices()).profit:
            found.spent = await self.spent()
        return found

    async def spent(self) -> costs.Costs:
        """What products and orders cost, as it was written."""
        found = costs.Costs()
        rows = await self.db.execute(
            select(AuditEvent.action, AuditEvent.payload, AuditEvent.occurred_at)
            .where(
                AuditEvent.tenant_id == self.desk.tenant_id,
                AuditEvent.resource_type == costs.RESOURCE,
            )
            .order_by(AuditEvent.sequence_no)
        )
        for action, data, at in rows.tuples():
            if action == costs.PRODUCT:
                found.products[str(data["product"])].append(costs.cost(data, at))
            elif action == costs.ORDER:
                one = costs.kept(data)
                found.orders[one.due] = one
            elif action == costs.SEEN:
                found.seen.add(str(data["due"]))
        return found

    async def _find_costs(
        self,
        ledger: Ledger,
        choices: Choices,
        purses: Sequence[book.Purse],
        won: Mapping[UUID, Won],
    ) -> None:
        """What each order that earns of its profit cost, by the costs of its own day. One that
        earned already, or that the owner spoke of, keeps what it has."""
        if not choices.profit:
            return
        products = catalogue.read((await self.desk.settings())[1])
        standing, spent = ledger.standing(), ledger.spent
        for purse in purses:
            one = won.get(purse.lead.id)
            if one is None or purse.test:
                continue
            links = taken(ledger, purse).links
            parts = deals(ledger, purse, one, links)
            for name, who in terms(choices, ledger, purse, one, links).items():
                if not isinstance(who, Terms) or who.of == "received":
                    continue
                deal, stood = parts[name], spent.orders.get(name)
                if stood is not None:
                    if standing.get(name) or (stood.deal, stood.at) == (deal.whole, deal.at):
                        continue
                    if stood.said:
                        spent.keep(replace(stood, deal=deal.whole, at=deal.at))
                        continue
                brothers = (
                    spent.orders[other]
                    for other, part in parts.items()
                    if other != name and part.group == deal.group and other in spent.orders
                )
                same = next((each for each in brothers if each.deal == deal.whole), None)
                if same is not None:
                    spent.keep(replace(same, due=name, at=deal.at))
                    continue
                total, cost = spent.of_wants(
                    purse.lead.payload, products, datetime.fromisoformat(deal.since)
                )
                if cost is None or total != deal.whole:
                    # Another sum was agreed since, or something isn't known: the owner is asked.
                    spent.orders.pop(name, None)
                    continue
                spent.keep(
                    costs.Kept(
                        due=name,
                        lead_id=purse.lead.id,
                        group=deal.group,
                        deal=deal.whole,
                        at=deal.at,
                        cost=cost,
                        fee=choices.fee,
                    )
                )

    async def won(self, purses: Sequence[book.Purse], choices: Choices) -> dict[UUID, Won]:
        """When each customer's order was won, by whom and for how much; those never won are
        left out."""
        by_lead: dict[UUID, list[LeadDealAmount]] = defaultdict(list)
        ids = [lead.id for purse in purses for lead, _ in purse.everywhere()]
        if ids:
            for deal in (
                await self.db.scalars(
                    select(LeadDealAmount)
                    .where(
                        LeadDealAmount.tenant_id == self.desk.tenant_id,
                        LeadDealAmount.lead_id.in_(ids),
                        # A manual refund records the balance across all orders. It
                        # is not a correction to the price of the first one.
                        ~exists().where(
                            LeadEvent.tenant_id == LeadDealAmount.tenant_id,
                            LeadEvent.lead_id == LeadDealAmount.lead_id,
                            LeadEvent.id == LeadDealAmount.event_id,
                            LeadEvent.data["refund"]["amount"].as_string().is_not(None),
                        ),
                    )
                    .order_by(LeadDealAmount.created_at, LeadDealAmount.id)
                )
            ).all():
                by_lead[deal.lead_id].append(deal)
        found: dict[UUID, Won] = {}
        for purse in purses:
            lead = purse.lead
            deals = sorted(
                (rows for home, _ in purse.everywhere() if (rows := by_lead.get(home.id))),
                key=lambda rows: rows[0].won_at,
            )
            if deals:
                # The first win says when, by whom and how much; a person can have corrected
                # its amount since. What links added to it and later wins are orders after it.
                first, *more = deals[0]
                said = [
                    deal
                    for deal in more
                    if deal.won_at == first.won_at and deal.actor_person_id is not None
                ]
                at, seller = first.won_at, first.credited_person_id
                amount = (said[-1] if said else first).amount * PAISE
            elif lead.stage == "won" and lead.stage_at is not None:
                moved = lead.assigned_at is not None and lead.assigned_at > lead.stage_at
                at, seller, amount = lead.stage_at, None if moved else lead.owner_person_id, None
            else:
                continue
            found[lead.id] = Won(at.astimezone(IST).date(), seller, amount, False, at.isoformat())
        if choices.repeat == "business":
            for lead_id in await self._bought_before(purses, found):
                found[lead_id] = replace(found[lead_id], again=True)
        return found

    async def _bought_before(
        self, purses: Sequence[book.Purse], won: Mapping[UUID, Won]
    ) -> set[UUID]:
        """Customers of a business where another person bought on an earlier day."""

        def business(name: str | None) -> str:
            return " ".join((name or "").casefold().split())

        mine = {
            purse.lead.id: business(purse.lead.company)
            for purse in purses
            if purse.lead.id in won and business(purse.lead.company)
        }
        if not mine:
            return set()
        homes = {
            lead.id: purse.lead.id for purse in purses for lead, _ in (*purse.homes, *purse.aside)
        }
        rows = await self.db.execute(
            select(Lead.id, Lead.company, func.min(LeadDealAmount.won_at))
            .join(LeadDealAmount, LeadDealAmount.lead_id == Lead.id)
            .where(Lead.tenant_id == self.desk.tenant_id, Lead.company.is_not(None))
            .group_by(Lead.id, Lead.company)
        )
        first: dict[str, list[tuple[date, UUID]]] = defaultdict(list)
        for lead_id, company, at in rows.tuples():
            first[business(company)].append((at.astimezone(IST).date(), lead_id))
        return {
            lead_id
            for lead_id, name in mine.items()
            if any(
                day < won[lead_id].day and homes.get(other, other) != lead_id
                for day, other in first[name]
            )
        }

    async def _new(
        self, ledger: Ledger, choices: Choices, purses: Sequence[book.Purse]
    ) -> tuple[list[Line], list[tuple[book.Purse, str, int, Won]]]:
        won = await self.won(purses, choices)
        await self._find_costs(ledger, choices, purses, won)
        new: list[Line] = []
        asks: list[tuple[book.Purse, str, int, Won]] = []
        for purse in purses:
            made, open_asks = lines_due(ledger, choices, purse, won.get(purse.lead.id), self._today)
            new += made
            asks += [(purse, due, sum_, won[purse.lead.id]) for due, sum_ in open_asks.items()]
        return new, asks

    async def keep(self, purses: Sequence[book.Purse], choices: Choices) -> Ledger:
        """Write what these customers' payments have earned, or gave back, since the last
        time: once, however often it is called."""
        await self._alone()
        ledger = await self.ledger()
        new, _ = await self._new(ledger, choices, purses)
        for one in ledger.spent.fresh:
            await self._write(costs.ORDER, one.stored(), one.due, kind=costs.RESOURCE)
        ledger.spent.fresh.clear()
        for line in new:
            await self._keep_line(line)
            ledger.lines[line.id] = line
        return ledger

    # ----- reading -----

    async def _seen(self) -> Seen:
        """Everything as it stands now, written or not."""
        choices = await self.choices()
        ledger = await self.ledger()
        purses = await self.purses()
        new, asks = await self._new(ledger, choices, purses)
        seen = Seen(choices, ledger)
        won = await self.won(purses, choices)
        nobody: list[tuple[book.Purse, str, int, Won]] = []
        same: list[SameAsk] = []
        products = catalogue.read((await self.desk.settings())[1]) if choices.profit else ()
        for purse in purses:
            seen.name(purse)
            if purse.lead.id not in won or purse.test:
                continue
            money = taken(ledger, purse)
            earns = terms(choices, ledger, purse, won[purse.lead.id], money.links)
            inside: dict[str, int] = defaultdict(int)
            for each in money.came:
                inside[each.due] += each.received
            for due, left in purse.open():
                due_terms = earns.get(due["id"])
                if not isinstance(due_terms, Terms):
                    continue
                if due_terms.of == "received":
                    seen.waiting[due_terms.seller] += share(left, due_terms.percent, choices.fee)
                elif stood := ledger.spent.orders.get(due["id"]):
                    seen.waiting[due_terms.seller] += stood.part(
                        due_terms.percent, inside[due["id"]], left
                    )
            self._spent(seen, purse, won[purse.lead.id], earns, inside, products)
            came: dict[str, int] = defaultdict(int)
            for each in money.came:
                if each.due in ledger.decided and ledger.decided[each.due] is None:
                    came[each.due] += each.received
            nobody += [(purse, due, sum_, won[purse.lead.id]) for due, sum_ in came.items() if sum_]
            same += [
                SameAsk(
                    lead_id=purse.lead.id,
                    pay_id=pair.waits,
                    name=purse.lead.name,
                    amount=pair.amount,
                    link_day=_day(pair.link.at),
                    typed_day=_day(pair.typed.at),
                )
                for pair in money.pairs
            ]
        ledger.lines.update({line.id: line for line in new})
        if self.owner:
            seen.questions = await self._asked(asks, seen)
            seen.nobody = await self._asked(nobody, seen)
            seen.same = same
        return seen

    def _spent(
        self,
        seen: Seen,
        purse: book.Purse,
        won: Won,
        earns: Mapping[str, Terms | Literal["ask"]],
        inside: Mapping[str, int],
        products: Sequence[catalogue.Product],
    ) -> None:
        """Orders that earn of the profit: those that wait for what they cost, and those that
        brought none."""
        choices, ledger = seen.choices, seen.ledger
        if not choices.profit:
            return
        lead, parts = purse.lead, deals(ledger, purse, won, taken(ledger, purse).links)
        waits: dict[str, CostAsk] = {}
        for name, (who, received) in costless(ledger, choices, purse, won).items():
            what, deal = seen.words[name][1], parts[name]
            seen.waits[who.seller].append(
                WaitView(lead_id=lead.id, name=lead.name, what=what, received=received)
            )
            if not self.owner:
                continue
            if (one := waits.get(deal.group)) is not None:
                waits[deal.group] = one.model_copy(update={"received": one.received + received})
                continue
            _, guess = ledger.spent.of_wants(
                lead.payload, products, datetime.fromisoformat(deal.since)
            )
            waits[deal.group] = CostAsk(
                lead_id=lead.id,
                due_id=name,
                name=lead.name,
                what=what,
                agreed=deal.whole,
                received=received,
                guess=guess,
            )
        seen.costs += waits.values()
        for name, stood in ledger.spent.orders.items():
            terms_ = earns.get(name)
            if not isinstance(terms_, Terms) or terms_.of == "received" or not inside.get(name):
                continue
            group = parts[name].group
            if stood.whole(terms_.percent) or group in ledger.spent.seen:
                continue
            if all(one.due_id != group for one in seen.no_profit):
                seen.no_profit.append(
                    NoProfit(lead_id=lead.id, due_id=group, name=lead.name, agreed=stood.deal)
                )

    async def _asked(
        self, orders: Sequence[tuple[book.Purse, str, int, Won]], seen: Seen
    ) -> list[Question]:
        """These orders with the two people one of whom may earn on them."""
        names = await self.desk._names(
            [
                person
                for purse, _, _, one in orders
                for person in (one.seller, purse.lead.owner_person_id)
            ]
        )
        found: list[Question] = []
        for purse, due_id, received, one in orders:
            people = dict.fromkeys(
                person
                for person in (one.seller, purse.lead.owner_person_id)
                if person is not None and person in names
            )
            found.append(
                Question(
                    lead_id=purse.lead.id,
                    due_id=due_id,
                    name=purse.lead.name,
                    what=seen.words[due_id][1],
                    received=received,
                    people=tuple(Someone(person_id=one, name=names[one]) for one in people),
                    why="early" if one.seller == purse.lead.owner_person_id else "moved",
                )
            )
        return found

    def _rule_view(self, choices: Choices, person: UUID) -> RuleView | None:
        rules = choices.sellers.get(person)
        if not rules:
            return None
        today = self.desk.now.astimezone(IST).date()
        rule = choices.rule(person, today) or rules[-1]
        return RuleView(
            first_percent=rule.first / 100,
            repeat_percent=rule.repeat / 100,
            start=rule.start,
            pay_day=rule.pay_day,
            of=rule.of,
        )

    def _pays_on(self, rule: RuleView | None) -> date | None:
        today = self.desk.now.astimezone(IST).date()
        return next_pay_day(rule.pay_day, today) if rule is not None else None

    async def _names_left(self, words: dict[str, tuple[str, str | None]], lines: Any) -> None:
        """Names of customers whose money is no longer on the page (in the Bin)."""
        missing = {line.due: line.lead_id for line in lines if line.due not in words}
        if missing:
            rows = await self.db.execute(
                select(Lead.id, Lead.name).where(
                    Lead.tenant_id == self.desk.tenant_id, Lead.id.in_(set(missing.values()))
                )
            )
            names = dict(rows.tuples().all())
            words |= {due: (names[one], None) for due, one in missing.items() if one in names}

    async def seller(self, person: UUID) -> SellerView:
        """One seller's commission: their own, or for the owner anybody's."""
        if not self.owner and person != self.desk.viewer.person_id:
            raise DeskError(403, "You see your own commission here.")
        choices = await self.choices()
        if not choices.on:
            raise DeskError(404, "Commission isn't on in this workspace.")
        seen = await self._seen()
        choices, ledger, waiting, words = seen.choices, seen.ledger, seen.waiting, seen.words
        if person not in {one.seller for one in ledger.lines.values()} | {
            one for one, _ in await self._people(choices.sellers)
        } | {self.desk.viewer.person_id}:
            raise DeskError(404, "This person doesn't sell in your workspace.")
        # The newest first; of one day, the last written.
        written = {line_id: at for at, line_id in enumerate(ledger.lines)}
        lines = sorted(
            (line for line in ledger.lines.values() if line.seller == person),
            key=lambda line: (line.day, line.back_of is not None, written[line.id]),
            reverse=True,
        )
        await self._names_left(words, lines)
        paid_in, backs = ledger.paid_in(), ledger.backs()
        names = await self.desk._names([person])
        rule = self._rule_view(choices, person)
        payouts = [one for one in ledger.payouts.values() if one.seller == person]
        return SellerView(
            person_id=person,
            name=names.get(person, "Someone"),
            rule=rule,
            to_pay=sum(line.commission for line in lines if line.id not in paid_in),
            waiting=waiting.get(person, 0),
            paid=sum(one.amount for one in payouts if one.id not in ledger.undone),
            next_pay_day=self._pays_on(rule),
            lines=tuple(
                LineView(
                    line_id=line.id,
                    lead_id=line.lead_id,
                    name=words.get(line.due, ("A customer", None))[0],
                    what=words.get(line.due, ("", None))[1],
                    received=line.received,
                    percent=line.percent / 100 if self.owner or line.cost is None else None,
                    of="received" if line.cost is None else "profit",
                    due_id=line.due if self.owner and line.cost is not None else None,
                    order=line.order,
                    commission=line.commission,
                    day=line.day,
                    state="back"
                    if line.back_of or line.id in backs
                    else "paid"
                    if line.id in paid_in
                    else "earned",
                    paid_on=paid_in[line.id].day if line.id in paid_in else None,
                )
                for line in lines[:SHOWN]
            ),
            more=max(0, len(lines) - SHOWN),
            waits=tuple(seen.waits.get(person, ())),
            payouts=tuple(
                PayoutView(
                    payout_id=one.id,
                    day=one.day,
                    reference=one.reference,
                    amount=one.amount,
                    undone=one.id in ledger.undone,
                )
                for one in reversed(payouts)
            ),
        )

    async def page(self) -> CommissionPage:
        choices = await self.choices()
        me = self.desk.viewer.person_id
        if not self.owner:
            return CommissionPage(
                on=choices.on, can_set=False, mine=await self.seller(me) if choices.on else None
            )
        view = ChoicesView(
            repeat=choices.repeat,
            lasts=choices.lasts,
            web=choices.web,
            fee_percent=choices.fee / 100,
            cost_admins=choices.admins,
        )
        people = await self._people(choices.sellers)
        if not choices.on:
            return CommissionPage(
                on=False,
                can_set=True,
                choices=view if choices.asked else None,
                sellers=tuple(self._row(one, name, choices, 0, 0, 0) for one, name in people),
                profit=choices.profit,
            )
        seen = await self._seen()
        choices, ledger, waiting = seen.choices, seen.ledger, seen.waiting
        paid_in = ledger.paid_in()
        to_pay: dict[UUID, int] = defaultdict(int)
        paid: dict[UUID, int] = defaultdict(int)
        for line in ledger.lines.values():
            if line.id not in paid_in:
                to_pay[line.seller] += line.commission
        for one in ledger.payouts.values():
            if one.id not in ledger.undone:
                paid[one.seller] += one.amount
        people = await self._people({*choices.sellers, *to_pay, *paid})
        return CommissionPage(
            on=True,
            can_set=True,
            choices=view if choices.asked else None,
            sellers=tuple(
                self._row(one, name, choices, to_pay[one], waiting.get(one, 0), paid[one])
                for one, name in people
            ),
            questions=tuple(seen.questions),
            nobody=tuple(seen.nobody),
            same=tuple(seen.same),
            profit=choices.profit,
            costs=tuple(seen.costs),
            no_profit=tuple(seen.no_profit),
        )

    def _row(
        self, person: UUID, name: str, choices: Choices, to_pay: int, waiting: int, paid: int
    ) -> SellerRow:
        rule = self._rule_view(choices, person)
        return SellerRow(
            person_id=person,
            name=name,
            rule=rule,
            to_pay=to_pay,
            waiting=waiting,
            paid=paid,
            next_pay_day=self._pays_on(rule),
        )

    async def _people(self, also: Collection[UUID] = ()) -> list[tuple[UUID, str]]:
        """Everyone who works leads here, and whoever earned something and left."""
        here = set(
            (
                await self.db.scalars(
                    select(Membership.person_id).where(
                        Membership.tenant_id == self.desk.tenant_id,
                        Membership.status == "active",
                        Membership.ended_at.is_(None),
                        Membership.role.in_(SALES_XRAY_MEMBER_ROLES),
                        Membership.role.not_in(("owner", "viewer", "finance")),
                    )
                )
            ).all()
        )
        names = await self.desk._names({*here, *also})
        return sorted(names.items(), key=lambda pair: (pair[1].casefold(), pair[0]))

    # ----- the owner's changes -----

    async def _save(self, change: Mapping[str, Any], what: str) -> None:
        row = await self.desk.settings_for_edit()
        raw = {**((row.config or {}).get(KEY) or {}), **change}
        row.config = {**(row.config or {}), KEY: raw}
        row.revision += 1
        row.updated_at, row.updated_by_person_id = self.desk.now, self.desk.viewer.person_id
        await AuditRepository(self.db).append(
            tenant_id=self.desk.tenant_id,
            actor_person_id=self.desk.viewer.person_id,
            actor_type="person",
            action=f"lead_desk.commission.{what}",
            resource_type="lead_desk_settings",
            resource_id=self.desk.tenant_id,
            payload=dict(change),
            now=self.desk.now,
        )
        await self.db.flush()

    async def save_choices(self, command: ChoicesCommand) -> CommissionPage:
        self._owner_only()
        change: dict[str, Any] = {
            name: getattr(command, name)
            for name in ("on", "repeat", "lasts", "web")
            if getattr(command, name) is not None
        }
        if command.fee_percent is not None:
            change["fee"] = _hundredths(command.fee_percent)
        if command.cost_admins is not None:
            change["admins"] = command.cost_admins
        if change:
            was = await self.choices()
            if was.on:
                # What came in until now was earned by the choices that stood until now.
                await self.keep(await self.purses(), was)
            if change.keys() - {"on"}:
                change["asked"] = True
            await self._save(change, "choices_saved")
        return await self.page()

    async def save_rule(self, person: UUID, command: RuleCommand) -> CommissionPage:
        self._owner_only()
        if person not in {one for one, _ in await self._people()}:
            raise DeskError(404, "This person doesn't sell in your workspace.")
        today = self.desk.now.astimezone(IST).date()
        if not today - timedelta(days=366) <= command.start <= today + timedelta(days=366):
            raise DeskError(422, "Pick a start day within a year.")
        was = await self.choices()
        rules = was.sellers.get(person, ())
        if rules and command.start < rules[-1].start:
            raise DeskError(
                422, f"Pick a day from {rules[-1].start:%-d %b %Y} on, when the last one started."
            )
        if was.on:
            await self.keep(await self.purses(), was)
        row = await self.desk.settings_for_edit()
        kept = dict(((row.config or {}).get(KEY) or {}).get("sellers") or {})
        of = command.of or (rules[-1].of if rules else "received")
        kept[str(person)] = [
            *kept.get(str(person), []),
            {
                "from": command.start.isoformat(),
                "first": _hundredths(command.first_percent),
                "repeat": _hundredths(command.repeat_percent),
                "pay_day": command.pay_day,
                **({"of": of} if of == "profit" else {}),
                "by": str(self.desk.viewer.person_id),
                "at": self.desk.now.isoformat(),
            },
        ]
        await self._save({"sellers": kept}, "rule_saved")
        return await self.page()

    async def decide(self, command: DecideCommand) -> CommissionPage:
        """Who earns on an order whose customer changed hands. "Nobody" can be said again:
        nothing was earned by it."""
        self._owner_only()
        choices = await self._on()
        await self._alone()
        purses = [purse for purse in await self.purses() if purse.lead.id == command.lead_id]
        ledger = await self.ledger()
        nobody = command.due_id in ledger.decided and ledger.decided[command.due_id] is None
        if nobody:
            # As it was before it was answered.
            del ledger.decided[command.due_id]
        _, asks = await self._new(ledger, choices, purses)
        for purse, due_id, _, one in asks:
            if due_id == command.due_id:
                if command.person_id not in (None, one.seller, purse.lead.owner_person_id):
                    raise DeskError(422, "Pick one of the two sellers, or nobody.")
                break
        else:
            raise DeskError(409, "This order is decided already. Reload the page.")
        await self._write(
            DECIDED,
            {
                "due": command.due_id,
                "lead": str(command.lead_id),
                "seller": str(command.person_id) if command.person_id else None,
            },
            command.due_id,
        )
        await self.keep(purses, choices)
        return await self.page()

    async def order(self, line_id: str, command: OrderCommand) -> SellerView:
        """The owner says whether a line is for the first order: the line is taken back, a new
        one stands in its place, and what still comes in on that order follows it."""
        self._owner_only()
        choices = await self._on()
        purses = await self.purses()
        ledger = await self.keep(purses, choices)
        line = ledger.lines.get(line_id)
        if line is None:
            raise DeskError(404, "That line isn't here.")
        if line.back_of or line.id in ledger.backs():
            raise DeskError(409, "This line was taken back. Reload the page.")
        if line.order == command.order:
            return await self.seller(line.seller)
        stood = await self._turned(line, command.order, choices, purses, ledger)
        if stood is None:
            raise DeskError(422, "This seller had no percents on that day. Set them first.")
        percent, of = stood
        cost = (line.cost or ledger.spent.orders.get(line.due)) if of == "profit" else None
        if of == "profit" and cost is None:
            raise DeskError(409, "That percent is of the profit, and this order has no cost.")
        made = ledger.made()[line.pay, line.due]
        turned = _earned(
            replace(
                line,
                id=_name(line.pay, line.due, len(made)),
                percent=percent,
                order=command.order,
                fixed=True,
                cost=cost,
            ),
            [one for one in ledger.standing()[line.due] if one.id != line.id],
        )
        for one in (_less(line, made.index(line), self._today), turned):
            await self._keep_line(one)
        return await self.seller(line.seller)

    async def _turned(
        self,
        line: Line,
        order: Order,
        choices: Choices,
        purses: Sequence[book.Purse],
        ledger: Ledger,
    ) -> tuple[int, Of] | None:
        """The percent of the other kind for a line's order, by the rule that stood for it."""
        mine = [one for one in purses if any(home.id == line.lead_id for home, _ in one.homes)]
        won = (await self.won(mine, choices)).get(mine[0].lead.id) if mine else None
        if won is None:  # the customer lies in the Bin: by the day the money came
            won = Won(line.day, line.seller, None, False)
        known = _orders(mine[0], won, taken(ledger, mine[0]).links) if mine else iter(())
        at = next((at for name, at, _ in known if name == line.due), "")
        at = at or f"{line.day.isoformat()}T12:00+05:30"
        return _percent(choices, line.seller, won, at, order, said=True)

    # ----- what things cost -----

    async def cost(self, command: CostCommand) -> CommissionPage:
        """What an order cost, by the owner. Said again, the lines it made are taken back and
        written anew."""
        self._owner_only()
        choices = await self._on()
        purses = [one for one in await self.purses() if one.lead.id == command.lead_id]
        ledger = await self.keep(purses, choices)
        won = await self.won(purses, choices)
        purse = purses[0] if purses else None
        if purse is None or purse.lead.id not in won:
            raise DeskError(409, "This order isn't here any more. Reload the page.")
        one, links = won[purse.lead.id], taken(ledger, purse).links
        parts = deals(ledger, purse, one, links)
        names = [
            name
            for name, who in terms(choices, ledger, purse, one, links).items()
            if isinstance(who, Terms) and who.of == "profit"
        ]
        if command.due_id not in names:
            raise DeskError(409, "This order doesn't count on profit. Reload the page.")
        group = parts[command.due_id].group
        standing = ledger.standing()
        for name in names:
            deal, was = parts[name], ledger.spent.orders.get(name)
            if deal.group != group:
                continue
            now = costs.Kept(
                due=name,
                lead_id=purse.lead.id,
                group=group,
                deal=deal.whole,
                at=deal.at,
                cost=command.cost,
                fee=was.fee if was is not None else choices.fee,
                said=True,
            )
            await self._write(costs.ORDER, now.stored(), name, kind=costs.RESOURCE)
            lines = [line for line in standing[name] if line.cost is not None]
            if any(line.cost != now for line in lines):
                await self._anew(ledger, lines, now)
        await self.keep(purses, choices)
        return await self.page()

    async def _anew(self, ledger: Ledger, lines: Sequence[Line], cost: costs.Kept) -> None:
        """These lines of one order, taken back and written with another cost."""
        made, done = ledger.made(), list[Line]()
        for line in lines:
            written = made[line.pay, line.due]
            await self._keep_line(_less(line, written.index(line), self._today))
            again = replace(line, id=_name(line.pay, line.due, len(written)), cost=cost)
            done.append(_earned(again, done))
            await self._keep_line(done[-1])

    async def seen(self, command: SeenCommand) -> CommissionPage:
        """The owner has read that an order brought no profit."""
        self._owner_only()
        await self._on()
        await self._write(costs.SEEN, {"due": command.due_id}, command.due_id, kind=costs.RESOURCE)
        return await self.page()

    async def _product(self, product_id: str) -> catalogue.Product:
        products = catalogue.read((await self.desk.settings())[1])
        found = next((one for one in products if one.id == product_id), None)
        if found is None:
            raise DeskError(404, "That product isn't here.")
        return found

    def _may_cost(self, choices: Choices) -> None:
        if not may_cost(choices, self.desk.viewer.role):
            raise DeskError(403, "Only the owner sees and writes what things cost.")

    async def product_cost(self, product_id: str) -> ProductCost:
        self._may_cost(await self.choices())
        product = await self._product(product_id)
        stood = (await self.spent()).products.get(product.id)
        if not stood:
            return ProductCost()
        return ProductCost(
            steps=tuple(CostStep(start=one.start, cost=one.cost) for one in stood[-1].steps),
            versions=tuple(
                VersionCost(version_id=key, cost=each) for key, each in stood[-1].versions.items()
            ),
            order=stood[-1].order,
        )

    async def save_product_cost(self, product_id: str, command: ProductCostIn) -> ProductCost:
        """A new cost from now on. Orders before it keep theirs."""
        self._may_cost(await self.choices())
        await self._alone()
        product = await self._product(product_id)
        known = {one.id for one in product.versions}
        now = costs.Cost(
            at=self.desk.now,
            steps=tuple(costs.Step(one.start, one.cost) for one in command.steps),
            versions={
                one.version_id: one.cost for one in command.versions if one.version_id in known
            },
            order=command.order,
        )
        await self._write(
            costs.PRODUCT, costs.stored(product.id, now), product.id, kind=costs.RESOURCE
        )
        return await self.product_cost(product_id)

    async def earn(self, product_id: str) -> EarnView:
        """What the person who asks earns on a piece, at each price: in rupees, nothing else."""
        choices = await self.choices()
        rule = choices.rule(self.desk.viewer.person_id, self._today) if choices.on else None
        if rule is None or rule.of == "received":
            return EarnView()
        product = await self._product(product_id)
        stood = (await self.spent()).products.get(product.id)
        if not stood:
            return EarnView()
        now, steps = stood[-1], list[EarnStep]()
        for version in (None, *product.versions):
            own = version.price if version is not None else None
            if version is not None and own is None and version.id not in now.versions:
                continue  # as the product itself
            prices = product.prices if own is None else (catalogue.Line(1, own),)
            for start, price in prices:
                each = now.each(product, start, version.id if version is not None else None)
                if each is None:
                    continue
                first, again = (
                    costs.earns(
                        percent, price * PAISE, start, each * start + now.order, choices.fee
                    )
                    for percent in (rule.first, rule.repeat)
                )
                steps.append(
                    EarnStep(
                        version_id=version.id if version is not None else None,
                        start=start,
                        first=first,
                        repeat=again,
                    )
                )
        return EarnView(steps=tuple(steps))

    async def same(self, command: SameCommand) -> CommissionPage:
        """Whether a link's payment and a typed one of the same amount are one."""
        self._owner_only()
        choices = await self._on()
        lead = await self.db.get(Lead, command.lead_id)
        if lead is None or lead.tenant_id != self.desk.tenant_id:
            raise DeskError(404, "This customer isn't on your desk.")
        # The customer first and then the company's commission, as every payment does.
        await book.Book(self.desk).whole(lead, lock=True)
        await self._alone()
        purses = [one for one in await self.purses() if one.lead.id == command.lead_id]
        ledger = await self.ledger()
        pairs = [pair for one in purses for pair in taken(ledger, one).pairs]
        pair = next((one for one in pairs if one.waits == command.pay_id), None)
        if pair is None:
            raise DeskError(409, "That is answered already. Reload the page.")
        await self._write(
            SAME,
            {
                "pay": pair.waits,
                "as": pair.other,
                "lead": str(command.lead_id),
                "same": command.same,
            },
            pair.waits,
        )
        if command.same:
            # The same answer in Money to collect: the link's payment stands there, not the typed.
            from ac_platform.lead_desk.razorpay import links

            link, name = pair.link, pair.link.due.removeprefix(LINK)
            await links.is_typed(self.desk, lead, link.lead_id, name, link.pay, pair.typed.pay)
        await self.keep([await self.purse(lead)], choices)
        return await self.page()

    async def _on(self) -> Choices:
        choices = await self.choices()
        if not choices.on:
            raise DeskError(409, "Commission isn't on in this workspace.")
        return choices

    async def pay(self, person: UUID, command: PaidCommand) -> SellerView:
        """The owner paid this seller all that stood open: written down with the day and the
        reference. What was taken back since the last time is already off it."""
        self._owner_only()
        choices = await self._on()
        ledger = await self.keep(await self.purses(), choices)
        payout = _id("payout", str(self.desk.tenant_id), str(command.command_id))
        if payout in ledger.payouts:
            return await self.seller(person)
        today = self.desk.now.astimezone(IST).date()
        if not today - timedelta(days=366) <= command.day <= today:
            raise DeskError(422, "Pick the day you paid, today or before.")
        paid_in = ledger.paid_in()
        lines = [
            line
            for line in ledger.lines.values()
            if line.seller == person and line.id not in paid_in
        ]
        amount = sum(line.commission for line in lines)
        if amount <= 0:
            raise DeskError(409, "Nothing is open to pay.")
        if amount != command.amount:
            raise DeskError(409, f"It is {rupees(amount)} by now. Look again before you pay.")
        await self._write(
            PAID,
            {
                "payout": payout,
                "seller": str(person),
                "day": command.day.isoformat(),
                "reference": " ".join((command.reference or "").split()) or None,
                "amount": amount,
                "lines": [line.id for line in lines],
            },
            payout,
            UUID(payout),
        )
        return await self.seller(person)

    async def unpay(self, payout_id: str) -> SellerView:
        """ "Paid" was marked by mistake: it stays in the list, struck out."""
        self._owner_only()
        await self._on()
        await self._alone()
        ledger = await self.ledger()
        payout = ledger.payouts.get(payout_id)
        if payout is None:
            raise DeskError(404, "That payment isn't here.")
        if payout_id not in ledger.undone:
            await self._write(
                UNPAID, {"payout": payout_id, "seller": str(payout.seller)}, payout_id
            )
        return await self.seller(payout.seller)


def may_cost(choices: Choices, role: str) -> bool:
    return role == "owner" or (role == "admin" and choices.admins)


def door(
    config: Mapping[str, Any], role: str, person: UUID, today: date
) -> Literal["cost", "earn"] | None:
    """What a product's own page shows of commission, once somebody earns of the profit: the
    costs to who may write them, what a piece earns to who earns it."""
    choices = read(config)
    if not (choices.on and choices.profit):
        return None
    if may_cost(choices, role):
        return "cost"
    rule = choices.rule(person, today)
    return "earn" if rule is not None and rule.of == "profit" else None


async def ordered(desk: LeadDesk, lead: Lead) -> None:
    """A new entry for a customer: what that order cost is kept now, before the products on
    their page change. Nothing where nobody earns of the profit."""
    commission = Commission(desk)
    choices = await commission.choices()
    if choices.on and choices.profit:
        await desk.db.flush()
        await commission.keep([await commission.purse(lead)], choices)


async def came_in(desk: LeadDesk, lead: Lead) -> None:
    """After money came in or went back, and when a lead is won: its lines, in the same step.
    Written then, so they stand whatever happens to the lead later."""
    commission = Commission(desk)
    choices = await commission.choices()
    if choices.on:
        await desk.db.flush()
        await commission.keep([await commission.purse(lead)], choices)
