"""Money given back on a sale and written down by a person (refunds.py): what it does to the
customer's money. A refund that Razorpay tells of goes its own way (razorpay/links.py), and
the two never count one refund twice (razorpay/twice.py).

- The payments of this sale are worth less, the newest first: those on the entries of the sale,
  and those of its payment links that lie on no entry. More than came in here was paid without
  being written down: it lowers the sale alone.
- What went back of an entry is not asked for again: the sale is worth that much less. All of
  it back: nothing of the sale is left to collect.
- A link's payment remembers how much of which refund by hand lies on it (``laid``). What
  Razorpay tells later is compared with it over all payments of the sale.
- What the money earned its seller follows (commission.py).

Nothing is deleted: a payment that went back whole is struck out, an entry nobody owes any more
is taken off and can be put back."""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Final
from uuid import UUID, uuid5

from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.models import Lead
from ac_platform.lead_desk.money import commission
from ac_platform.lead_desk.money.amounts import PAISE
from ac_platform.lead_desk.money.book import Book, Purse, day_of, is_test, paid_on
from ac_platform.lead_desk.money.same import amount as pay_amount
from ac_platform.lead_desk.products import wants
from ac_platform.lead_desk.razorpay import links
from ac_platform.lead_desk.razorpay.client import paise
from ac_platform.lead_desk.store import LeadDesk

SAME_FIRST: Final = (
    "Two payments of this customer may be one. Say so in Money to collect first, then write "
    "what was given back."
)


@contextmanager
def _book(desk: LeadDesk) -> Iterator[Book]:
    """The customer's money, for this one step: the desk goes on with its own rules after it."""
    rules = desk.revives, desk.made_too
    try:
        yield Book(desk)
    finally:
        desk.revives, desk.made_too = rules


@dataclass(frozen=True, slots=True)
class Sale:
    """The sale as it stood before a person wrote the refund."""

    run: str  # this time in Won
    typed: datetime | None  # when a person last said what it is worth
    brought: int | None  # paise
    came: int = 0  # paise of it that came in and stand
    left: int = 0  # paise of it still to collect


async def before(desk: LeadDesk, lead: Lead, brought: int | None) -> Sale:
    """Read before the sale changes. A question that is still open goes first: what went back
    of one of two payments is not known while they may be one."""
    run = links._run(lead)
    with _book(desk) as book:
        purse = await book.whole(lead)
        if purse.same():
            raise DeskError(409, SAME_FIRST)
        its = Purse(lead, purse.everywhere())
        entries, _ = _of_the_sale(its)
        dues = {str(due["id"]) for _, due in entries}
        came = sum(one.loose + one.on(dues) for one in _came(its, await _homes(desk, lead), run))
    return Sale(
        run=run,
        typed=await links._typed_at(desk, lead),
        brought=None if brought is None else brought * PAISE,
        came=came,
        left=sum(max(0, int(due["amount"]) - paid_on(m)[due["id"]]) for m, due in entries),
    )


async def _homes(desk: LeadDesk, lead: Lead) -> list[Lead]:
    """The leads whose payment links are this customer's, this one first."""
    joined = await links.joined(desk, lead)
    return [lead, *(one for one in joined if is_test(lead) or not is_test(one))]


Entry = tuple[dict[str, Any], dict[str, Any]]  # the money it lies in, and the entry


@dataclass(slots=True)
class _Link:
    home: Lead
    one: dict[str, Any]
    pays: dict[str, dict[str, Any]]


@dataclass(slots=True)
class _Came:
    """One payment, with what of it can have been given back on this sale."""

    at: str
    loose: int  # paise that lie on no entry
    pays: list[dict[str, Any]] = field(default_factory=list)  # as Money to collect has it
    link: _Link | None = None
    pay_id: str = ""
    sure: bool = False  # it made this sale, or lies on what was sold

    def on(self, dues: set[str]) -> int:
        """What of it lies on these entries."""
        return sum(int(p) for one in self.pays for d, p in one["parts"].items() if d in dues)


def _of_the_sale(its: Purse) -> tuple[list[Entry], bool]:
    """The entries a refund of the sale is about, and whether they surely are its own: an
    order, and what was left of a sale; else what was typed for this customer; else the one
    bill a list brought. Of several bills nobody knows which."""
    known = [(m, due) for _, m in its.homes for due in m["dues"] if not due.get("off_at")]
    own = [(m, due) for m, due in known if due.get("offer") or due.get("from") == "sale"]
    if own:
        return own, True
    typed = [(m, due) for m, due in known if not due.get("file")]
    if typed:
        return typed, False
    return (known if len(known) == 1 else []), False


def _newest(entries: Sequence[Entry], brought: int | None) -> list[Entry]:
    """All of a sale went back: its entries, the newest first, as many as it was worth."""
    found: list[Entry] = []
    total = 0
    for money, due in sorted(entries, key=lambda pair: str(pair[1]["at"]), reverse=True):
        total += int(due["amount"])
        if found and brought is not None and total > brought:
            break
        found.append((money, due))
    return found


def _came(its: Purse, homes: Sequence[Lead], run: str) -> list[_Came]:
    """Every payment that stands, once: those of the links of this time in Won or from before
    it, and those a person wrote down."""
    by: dict[str, list[dict[str, Any]]] = {}
    known: set[str] = set()
    for pay in its.pays():
        known.add(str(pay["id"]))
        if not pay.get("undone_at"):
            by.setdefault(str(pay["id"]), []).append(pay)
    found: list[_Came] = []
    linked: set[str] = set()
    for home in homes:
        for one in wants.links(home.payload):
            if one.get("test") is True and not (home.test_data and homes[0].test_data):
                continue  # test keys move no money
            link = _Link(home, one, links._pays(one))
            for pay_id, pay in link.pays.items():
                entry = str((pay.get("due") or {}).get("pay") or "")
                mine = by.get(entry, []) if entry else []
                linked.add(entry)
                net = links._net(pay)
                if net <= 0 or pay.get("run") not in (None, run):
                    continue
                lies = sum(pay_amount(part) for part in mine)
                if mine:
                    lies = max(lies, *(int(part.get("whole") or 0) for part in mine))
                elif entry and entry not in known:
                    lies = net  # with a lead that parted from this one
                sure = pay.get("run") == run
                loose = max(0, net - lies)
                found.append(_Came(str(pay["at"]), loose, mine, link, pay_id, sure))
    found += [
        _Came(str(pays[0]["at"]), 0, pays) for entry, pays in by.items() if entry not in linked
    ]
    return found


def _less(book: Book, one: _Came, take: int, dues: set[str], lower: Counter[str]) -> None:
    """So much of this payment went back: first what lies on no entry, then the parts on the
    entries, the last one first."""
    rest = take - min(take, one.loose)
    gone = rest
    for pay in one.pays:
        whole = pay_amount(pay)
        parts = {due_id: int(part) for due_id, part in pay["parts"].items() if due_id in dues}
        for due_id in reversed(parts):
            off = min(rest, parts[due_id])
            parts[due_id], rest = off, rest - off
        off = sum(parts.values())
        if not off:
            continue
        lower.update(parts)
        pay["given"] = int(pay.get("given") or 0) + off
        if off == whole:
            # It keeps what it was: the line stays readable, and counts nothing.
            book._taken_back([pay])
        else:
            pay["parts"] = {d: int(p) - parts.get(d, 0) for d, p in pay["parts"].items()}
    for pay in one.pays:
        if pay.get("whole"):
            pay["whole"] = max(0, int(pay["whole"]) - gone)


def _laid(one: _Came, take: int, sale: Sale, line: UUID | None) -> None:
    """The link's own payment knows it too, with the line of history it was written in."""
    assert one.link is not None
    pay = one.link.pays[one.pay_id]
    pay["back"] = paise(pay.get("back")) + take
    if line is not None:
        pay["laid"] = {**dict(pay.get("laid") or {}), str(line): take}
    raised = int(pay.get("raised") or 0)
    if raised and pay.get("run") == sale.run:
        pay["lowered"] = min(raised, int(pay.get("lowered") or 0) + links._whole(take))
    if isinstance(pay.get("due"), dict):
        pay["due"] = {**pay["due"], "net": links._net(pay)}


def _still_lowers(link: _Link, sale: Sale, now: datetime) -> None:
    """Writing a refund says what is left of the sale, not what it is worth: money of its links
    that goes back later still lowers it."""
    for pay in link.pays.values():
        at = pay.get("raised_at")
        if at is None or pay.get("run") != sale.run:
            continue
        if sale.typed is None or sale.typed <= datetime.fromisoformat(at):
            pay["raised_at"] = now.isoformat()


async def given_back(
    desk: LeadDesk,
    lead: Lead,
    sale: Sale,
    amount: int | None,
    left: int,
    command_id: UUID,
    line: UUID | None = None,
) -> dict[str, int]:
    """After the sale itself changed: ``amount`` paise of it went back, or (None) all, and it
    is worth ``left`` rupees now. ``line``: the history line a person wrote it in; None where
    Razorpay told of it. Says how many paise of it were laid on which link's payment."""
    with _book(desk) as book:
        on = await _follow(book, lead, sale, amount, left, command_id, line)
    await commission.came_in(desk, lead)
    return on


async def _follow(
    book: Book,
    lead: Lead,
    sale: Sale,
    amount: int | None,
    left: int,
    command_id: UUID,
    line: UUID | None,
) -> dict[str, int]:
    desk = book.desk
    purse = await book.whole(lead, lock=True)
    its = Purse(lead, purse.everywhere())
    homes = await _homes(desk, lead)
    entries, own = _of_the_sale(its)
    if amount is None:
        entries = _newest(entries, sale.brought)
    dues = {str(due["id"]) for _, due in entries}
    came = _came(its, homes, sale.run)
    if own:
        for one in came:
            one.sure = one.sure or one.on(dues) > 0
    came.sort(key=lambda one: (one.sure, one.at), reverse=True)

    lower: Counter[str] = Counter()
    on: dict[str, int] = {}
    rest = amount
    for one in came:
        can = one.loose + one.on(dues)
        take = can if rest is None else min(can, rest)
        if take <= 0:
            continue
        _less(book, one, take, dues, lower)
        if one.link is not None:
            _laid(one, take, sale, line)
            on[one.pay_id] = take
        rest = None if rest is None else rest - take
    seen: set[tuple[UUID, str]] = set()
    for one in came:
        link = one.link
        if link is None or (link.home.id, str(link.one["id"])) in seen:
            continue
        seen.add((link.home.id, str(link.one["id"])))
        _still_lowers(link, sale, desk.now)
        links._write(link.home, links._told({**link.one, "pays": link.pays}))

    promised, changed, off = purse.promised(), [], []
    for money, due in entries:
        got = paid_on(money)[due["id"]]
        worth = got if amount is None else int(due["amount"]) - lower[due["id"]]
        if amount is not None and own:
            worth = min(worth, max(got, left * PAISE))
        if worth <= 0:
            due["off_at"] = desk.now.isoformat()
            due["off_by"] = str(desk.viewer.person_id)
            off.append(due)
        elif worth != due["amount"]:
            due["amount"] = worth
            changed.append(due)
    if promised and purse.left == 0:  # the day goes with them, and comes back with one
        for due in off:
            due["promise"] = promised.isoformat()
    its.save()
    for due in changed:
        about = uuid5(command_id, f"{due['id']}:less")
        book._line(lead, "changed", about, due["amount"], day_of(due.get("due")))
    for due in off:
        book._line(lead, "removed", uuid5(command_id, f"{due['id']}:off"), due["amount"])
    await book._settle(purse, command_id)
    return on
