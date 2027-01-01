"""One refund, told twice: by Razorpay's message and by a person who writes it down
(refunds.py). It counts once, in any split and whichever of the two comes first.

What was written by hand and what Razorpay told is compared over all payments of one sale
together: a refund by hand can be paid out in parts, and from another payment than the one it
was laid on here. A message counts only with what no refund by hand speaks for.

- By hand first. Parts that make up what was written, to the rupee, are that money. Of anything
  else nobody can be sure: a person is asked on the lead whether it is the same money
  (``questions``), and until they answer the smaller sum counts.
- Razorpay first. Who then writes a refund down is asked before anything is written whether it
  is one of those of the last days, or holds one (``CameBack``); only what is beyond them is
  written.

A refund by hand keeps, in its history line, how much of it lies on which payment (``ON``), the
time in Won it belongs to (``RUN``), and what Razorpay had told by then (``KNOWN``): that is
other money. Each payment of a link keeps ``refunds`` and ``told`` (what Razorpay said, and
when), ``laid`` (the refunds by hand that lie on it), ``counted`` (paise its messages took off
beyond them), ``answers`` (what a person said of a refund) and ``asks`` (what they are asked)."""

from __future__ import annotations

from bisect import bisect_left
from collections.abc import Collection, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from itertools import combinations
from typing import TYPE_CHECKING, Any, Final
from uuid import UUID

from sqlalchemy import and_, or_, select

from ac_platform.lead_desk import refunds
from ac_platform.lead_desk.contracts import SameRefund
from ac_platform.lead_desk.enquiry_dates import IST
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.models import Lead, LeadEvent
from ac_platform.lead_desk.money.amounts import PAISE, in_rupees, rupees
from ac_platform.lead_desk.money.same import WITHIN
from ac_platform.lead_desk.products import wants
from ac_platform.lead_desk.razorpay.client import paise

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

ON: Final = "on"
RUN: Final = "run"
KNOWN: Final = "known"
# So many refunds of a sale are tried in every combination; what is over waits for an answer.
TRIED: Final = 8
ASKED_MOST: Final = 20

Pays = dict[str, dict[str, Any]]


@dataclass(frozen=True, slots=True)
class Told:
    """A refund that Razorpay told of."""

    refund_id: str
    amount: int | float  # rupees
    at: datetime | None

    def said(self) -> dict[str, Any]:
        at = self.at.isoformat() if self.at else None
        return {"refund_id": self.refund_id, "amount": self.amount, "at": at}


class CameBack(DeskError):
    """That money may have come back through Razorpay already: is this another refund?"""

    def __init__(self, found: Sequence[Told]) -> None:
        self.found = tuple(found)
        last = max((one.at for one in found if one.at), default=None)
        day = last.astimezone(IST) if last else None
        on = f" on {day.day} {day:%b}" if day else ""
        sums = [rupees(round(one.amount * PAISE)) for one in found]
        if len(set(sums)) == 1:
            said = sums[0]
            often = f" {len(found)} times{f', last{on}' if on else ''}" if len(found) > 1 else on
        else:
            said = f"{', '.join(sums[:-1])} and {sums[-1]}"
            often = f", last{on}" if on else ""
        super().__init__(
            409, f"{said} already came back through Razorpay{often}. Is this another one?"
        )


# ----- what lies on the payments ---------------------------------------------------------


def _all(leads: Sequence[Lead]) -> Iterator[tuple[Lead, dict[str, Any], Pays]]:
    for home in leads:
        for link in wants.links(home.payload):
            pays = link.get("pays")
            if isinstance(pays, Mapping):
                yield home, link, {key: dict(pay) for key, pay in pays.items()}


def _put(home: Lead, link_id: str, pays: Pays) -> None:
    kept = [
        {**one, "pays": pays} if one["id"] == link_id else one for one in wants.links(home.payload)
    ]
    home.payload = {**(home.payload or {}), wants.LINKS: kept}


def _kept(pay: Mapping[str, Any], name: str) -> dict[str, Any]:
    known = pay.get(name)
    return dict(known) if isinstance(known, Mapping) else {}


def _noted(pay: dict[str, Any], more: Mapping[str, int], now: datetime) -> bool:
    """Each refund once, by its own id. Whether something in it is new."""
    had = _kept(pay, "refunds")
    pay["refunds"] = {**had, **more}
    pay["told"] = {**dict.fromkeys(more, now.isoformat()), **_kept(pay, "told")}
    return bool(pay["refunds"] != had)


def _went(pay: Mapping[str, Any]) -> Iterator[tuple[str, int, str]]:
    """Each refund told of a payment: its id, its paise and when. No more goes back than came in
    by it, whatever a message says: what is over would come off the rest of the sale."""
    told, room = _kept(pay, "told"), paise(pay.get("in"))
    its = [
        (str(told.get(one) or ""), one, paise(got)) for one, got in _kept(pay, "refunds").items()
    ]
    for at, refund_id, got in sorted(its):
        amount = min(got, room)
        room -= amount
        if amount:
            yield refund_id, amount, at


def heard(pay: dict[str, Any], more: Mapping[str, int], now: datetime) -> None:
    """Refunds of a payment that nobody can have written down here: it is only just heard of, or
    is no money of this desk. An old message never brings money back in."""
    _noted(pay, more, now)
    pay["back"] = pay["counted"] = sum(amount for _, amount, _ in _went(pay))
    pay["answers"] = {**_kept(pay, "answers"), **{one: {"same": False} for one in more}}


# ----- the comparison ----------------------------------------------------------------------


@dataclass(slots=True)
class _Line:
    """A refund by hand, with what of it can be this sale's money through Razorpay."""

    id: str
    amount: int  # paise, as it was written
    rest: int  # paise that no message speaks for yet
    known: frozenset[str]


@dataclass(slots=True)
class _Refund:
    """One that Razorpay told of."""

    id: str
    pay: dict[str, Any]
    amount: int
    at: str
    same: bool | None  # what a person said of it
    part: int = 0  # paise of it that a refund by hand speaks for
    sure: bool = False
    of: int = 0  # paise a person wrote down that it may be: they are asked
    lines: list[_Line] = field(default_factory=list)


def _take(amount: int, lines: Sequence[_Line]) -> int:
    """So much of it lies on these refunds by hand; one that holds all of it goes first."""
    rest = amount
    for one in sorted(lines, key=lambda one: (one.rest < amount, abs(one.rest - amount))):
        off = min(rest, one.rest)
        one.rest, rest = one.rest - off, rest - off
    return amount - rest


def _sums(amounts: Sequence[int]) -> list[tuple[int, int, tuple[int, ...]]]:
    """Every sum some of them make, with which: the fewest first among equals."""
    last = range(max(0, len(amounts) - TRIED), len(amounts))
    return sorted(
        (sum(amounts[at] for at in some), len(some), some)
        for many in range(1, len(last) + 1)
        for some in combinations(last, many)
    )


def _ones(amounts: Sequence[int]) -> list[tuple[int, int, tuple[int, ...]]]:
    return sorted((amount, 1, (at,)) for at, amount in enumerate(amounts))


def _near(sums: Sequence[tuple[int, int, tuple[int, ...]]], wanted: int) -> tuple[int, ...] | None:
    """Those that make this sum: a person writes whole rupees, Razorpay tells paise too."""
    at = bisect_left(sums, (wanted - PAISE + 1,))
    found = []
    while at < len(sums) and sums[at][0] < wanted + PAISE:
        found.append((sums[at][1], abs(sums[at][0] - wanted), sums[at][2]))
        at += 1
    return min(found)[2] if found else None


def _match(told: Sequence[_Refund], lines: Sequence[_Line]) -> bool:
    """The last one told is some refunds by hand, or makes up one with some told before it.
    Several that make up several can be chance: a person says that."""
    new, before = told[-1], told[:-1]
    sums = _sums([one.amount for one in before])
    sets = [(), *(some for _, _, some in sorted(sums, key=lambda one: (one[1], one[0])))]
    for some in sets:
        its = [*(before[at] for at in some), new]
        whole = sum(one.amount for one in its)
        open_ = [
            line for line in lines if line.rest and all(one.id not in line.known for one in its)
        ]
        rests = [line.rest for line in open_]
        found = _near(_sums(rests) if not some else _ones(rests), whole)
        if found is None:
            continue
        for at in found:
            open_[at].rest = 0
        for one in its:
            one.part, one.sure = one.amount, True
        return True
    return False


def reckon(told: Sequence[_Refund], lines: Sequence[_Line]) -> list[_Refund]:
    """Lays what Razorpay told on what was written by hand before it. Pure: no database. The
    order is that in which they were heard, so what was sure once stays so."""
    for one in told:
        one.lines = [line for line in lines if one.id not in line.known]
    order = sorted(told, key=lambda one: (len(one.lines), one.at, one.id))
    open_: list[_Refund] = []
    for one in order:
        if one.same is None:
            open_.append(one)
            if _match(open_, lines):
                open_ = [each for each in open_ if not each.sure]
        elif one.same:
            one.part, one.sure = _take(one.amount, one.lines), True
    for one in open_:
        one.of = sum(line.amount for line in one.lines if line.rest)
    for one in open_:
        one.part = _take(one.amount, one.lines)
    return order


class Sale:
    """All payments by link of one sale, with what went back of them."""

    def __init__(self, run: str | None, leads: Sequence[Lead]) -> None:
        self.run = run
        self.leads = leads
        self.pays: list[tuple[Lead | None, str, Pays]] = []
        self.told: list[_Refund] = []
        self.lines: list[_Line] = []

    @classmethod
    async def of(
        cls,
        desk: LeadDesk,
        leads: Sequence[Lead],
        run: str | None,
        mine: tuple[str, Pays] | None = None,
    ) -> Sale:
        """``mine``: a link that is being changed, with its payments; its caller writes them."""
        its = cls(run, leads)
        for home, link, kept in _all(leads):
            if link.get("test") is True and not (home.test_data and leads[0].test_data):
                continue  # test keys move no money
            own = mine is not None and link["id"] == mine[0]
            pays = mine[1] if mine is not None and own else kept
            its.pays.append((None if own else home, str(link["id"]), pays))
        for _, pay in its._mine():
            answers = _kept(pay, "answers")
            for refund_id, amount, at in _went(pay):
                same = _kept(answers, refund_id).get("same")
                its.told.append(_Refund(refund_id, pay, amount, at, same))
        if run is not None and its.told:
            await its._read(desk)
        reckon(its.told, its.lines)
        return its

    def _mine(self) -> Iterator[tuple[str, dict[str, Any]]]:
        """Those of this time in Won, and those that came before it."""
        for _, _, pays in self.pays:
            for payment_id, pay in pays.items():
                if pay.get("run") in (None, self.run):
                    yield payment_id, pay

    async def _read(self, desk: LeadDesk) -> None:
        """The refunds by hand: those of these leads, and those that lie on a payment here but
        were written on a lead that parted from this one since."""
        here = {payment_id for _, _, pays in self.pays for payment_id in pays}
        laid: dict[str, int] = {}
        for _, pay in self._mine():
            for line_id, part in _kept(pay, "laid").items():
                laid[line_id] = laid.get(line_id, 0) + int(part)
        ids = [found for one in laid if (found := wants.uuid(one)) is not None]
        rows = await desk.db.scalars(
            select(LeadEvent)
            .where(
                LeadEvent.tenant_id == desk.tenant_id,
                LeadEvent.kind == "edited",
                or_(
                    and_(
                        LeadEvent.lead_id.in_([lead.id for lead in self.leads]),
                        LeadEvent.data[(refunds.REFUND, RUN)].as_string() == self.run,
                    ),
                    LeadEvent.id.in_(ids),
                ),
            )
            .order_by(LeadEvent.created_at, LeadEvent.id)
        )
        own = {lead.id for lead in self.leads}
        for row in rows:
            data = _kept(row.data or {}, refunds.REFUND)
            amount, on = int(data.get("amount") or 0) * PAISE, _kept(data, ON)
            loose = max(0, amount - sum(int(part) for part in on.values()))
            rest = sum(int(part) for payment_id, part in on.items() if payment_id in here)
            if row.lead_id in own:
                rest += loose
            known = frozenset(str(one) for one in data.get(KNOWN) or ())
            self.lines.append(_Line(str(row.id), amount, rest, known))

    @property
    def beyond(self) -> int:
        """Paise that Razorpay told of and no refund by hand speaks for."""
        return sum(one.amount - one.part for one in self.told)

    @property
    def counted(self) -> int:
        return sum(int(pay.get("counted") or 0) for _, pay in self._mine())

    def ask(self) -> None:
        """Keeps with each payment what a person is asked about it."""
        asks: dict[int, dict[str, Any]] = {}
        for one in self.told:
            if one.of and not one.sure:
                asks.setdefault(id(one.pay), {})[one.id] = {"of": one.of, "run": self.run}
        for home, link_id, pays in self.pays:
            changed = False
            for pay in pays.values():
                now = asks.get(id(pay), {})
                if pay.get("run") in (None, self.run) and _kept(pay, "asks") != now:
                    pay["asks"], changed = now, True
            if changed and home is not None:
                _put(home, link_id, pays)


async def _counts(
    desk: LeadDesk,
    leads: Sequence[Lead],
    link_id: str,
    pays: Pays,
    payment_id: str,
    run: str | None,
) -> int:
    pay = pays[payment_id]
    its = await Sale.of(desk, leads, pay.get("run") or run, (link_id, pays))
    more = max(0, its.beyond - its.counted)
    pay["counted"] = int(pay.get("counted") or 0) + more
    its.ask()
    return more


async def told(
    desk: LeadDesk,
    leads: Sequence[Lead],
    link_id: str,
    pays: Pays,
    payment_id: str,
    more: Mapping[str, int],
    run: str | None,
) -> int:
    """Razorpay says what went back of this payment: so many paise of it count, as no refund by
    hand speaks for them. ``pays``: those of its link, which the caller writes. ``run``: this
    time in Won."""
    if not _noted(pays[payment_id], more, desk.now):
        return 0
    return await _counts(desk, leads, link_id, pays, payment_id, run)


# ----- by hand, after Razorpay --------------------------------------------------------------


def known(leads: Sequence[Lead]) -> list[str]:
    """Every refund Razorpay told of here: what is written by hand now is other money."""
    return sorted(
        {
            refund_id
            for _, _, pays in _all(leads)
            for pay in pays.values()
            for refund_id in _kept(pay, "refunds")
        }
    )


async def arrived(
    desk: LeadDesk,
    leads: Sequence[Lead],
    amount: int,
    run: str,
    *,
    whole: bool,
    said: Collection[str],
) -> tuple[Told, ...]:
    """Refunds of the last days that Razorpay told of and that this one by hand, of so many
    rupees, may be, or be a part of; ``said``: those it is not. ``whole``: all that is left
    goes back, which what went back before is no part of, but for the very same amount; one
    that never made the sale smaller is then no other money."""
    its = await Sale.of(desk, leads, run)
    may = [
        one
        for one in its.told
        if not one.sure
        and one.id not in said
        and not (whole and not one.pay.get("lowered"))
        and (not one.at or desk.now - datetime.fromisoformat(one.at) <= WITHIN)
    ]
    may.sort(key=lambda one: (one.at, one.id))
    if whole:
        sums = [one.amount for one in may]
        same = [one for one in may if abs(one.amount - amount * PAISE) < PAISE]
        may = same or [may[at] for at in _near(_sums(sums), amount * PAISE) or ()]
    return tuple(
        Told(one.id, in_rupees(one.amount), datetime.fromisoformat(one.at) if one.at else None)
        for one in may[-ASKED_MOST:]
    )


# ----- a person is asked --------------------------------------------------------------------


def questions(payloads: Iterable[Any], run: str) -> tuple[SameRefund, ...]:
    """What a person is asked about this sale, from leads as they are kept: is what Razorpay
    told of the money they wrote down? Pure: no database."""
    found = []
    for payload in payloads:
        for link in wants.links(payload):
            for pay in _kept(link, "pays").values():
                for refund_id, ask in _kept(pay, "asks").items():
                    if ask.get("run") != run:
                        continue  # that sale is over
                    found.append(
                        SameRefund(
                            refund_id=refund_id,
                            amount=in_rupees(paise(_kept(pay, "refunds").get(refund_id))),
                            at=_kept(pay, "told")[refund_id],
                            written=in_rupees(int(ask["of"])),
                        )
                    )
    return tuple(sorted(found, key=lambda one: one.at))


def asked(leads: Sequence[Lead], refund_id: str, run: str) -> tuple[Lead, str, str] | None:
    """The lead, the link and the payment an open question is about."""
    for home, link, pays in _all(leads):
        for payment_id, pay in pays.items():
            ask = _kept(pay, "asks").get(refund_id)
            if isinstance(ask, Mapping) and ask.get("run") == run:
                return home, str(link["id"]), payment_id
    return None


async def answered(
    desk: LeadDesk,
    leads: Sequence[Lead],
    link_id: str,
    pays: Pays,
    payment_id: str,
    refund_id: str,
    run: str,
    *,
    same: bool,
    by: UUID,
) -> int:
    """A person said whether it is the money they wrote down: so many paise count now."""
    pay = pays[payment_id]
    said = {"same": same, "by": str(by), "at": desk.now.isoformat()}
    pay["answers"] = {**_kept(pay, "answers"), refund_id: said}
    return await _counts(desk, leads, link_id, pays, payment_id, run)
