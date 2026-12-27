"""Who owes the company what, what came in, and the day they promised (26 Dec 2026).

Kept with the customer: ``Lead.payload["_money"]``, changed under that lead's row lock, so it
goes where the lead goes (another seller, the Bin, a deletion) and needs no table of its own.
Every change is also a line in the customer's history, with who and when. What a customer owes
is told, never worked out from a sale: a Won amount can be the price of a whole flat.

A customer from a list who was no lead is kept as history (history.py): in no work list and no
count, only here. A merged lead keeps its own money; it is read as the lead it went into.

Rights: a seller sees and changes his own customers' money; a list comes in from an owner, an
admin or a manager; a Viewer reads."""

from __future__ import annotations

import copy
from collections import Counter, defaultdict
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta
from typing import Annotated, Any, Final, Literal
from uuid import UUID, uuid4, uuid5

from pydantic import AfterValidator, Field, model_validator
from sqlalchemy import and_, func, not_, or_, select

from ac_platform.lead_desk import merging
from ac_platform.lead_desk.capture import CaptureError, extract
from ac_platform.lead_desk.contracts import Command, Model, TaskAction, TaskChange, TaskCommand
from ac_platform.lead_desk.enquiry_dates import IST
from ac_platform.lead_desk.history import HISTORY
from ac_platform.lead_desk.list_tools import contact_numbers
from ac_platform.lead_desk.models import Lead, LeadDealAmount, LeadEvent, LeadTask
from ac_platform.lead_desk.money import line as history_line
from ac_platform.lead_desk.money import sheet
from ac_platform.lead_desk.money.amounts import AMOUNT_MAX, PAISE, Paise, RupeesIn, rupees
from ac_platform.lead_desk.older_leads import META_TEST_LEAD
from ac_platform.lead_desk.store import DeskError, LeadDesk
from ac_platform.lead_desk.tasks import TaskBook
from ac_platform.tenancy.roles import can

KEY: Final = "_money"
HELD: Final = ("dues", "pays", "promise", "asks")  # what a merged lead's money can be
MOST_DUES: Final = 100  # open ones, on one customer
MOST_PAYS: Final = 300
MOST_ASKS: Final = 12  # reminders remembered
SHOWN: Final = 500  # customers on the page
CAME_SHOWN: Final = 60
SOLD_SHOWN: Final = 200
PROMISE_WITHIN: Final = timedelta(days=180)
UNDO_LIST: Final = timedelta(hours=48)
How = Literal["upi", "cash", "bank", "other"]
Fate = Literal["new", "changed", "same", "paid", "taken_off", "twice", "nothing", "total", "fault"]


# ----- what the page and the app send --------------------------------------------------------

FIRST_DAY: Final = date(1990, 1, 1)
FURTHEST: Final = timedelta(days=10 * 366)


def _a_due_day(day: date) -> date:
    if not FIRST_DAY <= day <= datetime.now(UTC).date() + FURTHEST:
        raise ValueError("Pick a day within ten years.")
    return day


DueDay = Annotated[date, AfterValidator(_a_due_day)]
Said = Annotated[str, AfterValidator(sheet.plain)]


class NewDue(Command):
    """Money a customer owes, typed in: for a customer who is here, or a new one."""

    command_id: UUID
    lead_id: UUID | None = None
    name: Said | None = Field(default=None, max_length=200)
    phone: Said | None = Field(default=None, max_length=40)
    amount: RupeesIn = Field(ge=1, le=AMOUNT_MAX)
    due: DueDay | None = None
    what: Said | None = Field(default=None, max_length=sheet.WHAT_LIMIT)
    source: Literal["hand", "sale"] = "hand"

    @model_validator(mode="after")
    def _somebody(self) -> NewDue:
        if self.lead_id is None and not (self.name or self.phone):
            raise ValueError("Add a name or a phone number.")
        return self


class ChangeDue(Command):
    command_id: UUID
    amount: RupeesIn = Field(ge=1, le=AMOUNT_MAX)
    due: DueDay | None = None
    what: Said | None = Field(default=None, max_length=sheet.WHAT_LIMIT)
    # The entry as it stood on the page it was changed on; an older page sends none.
    seen_amount: RupeesIn | None = None
    seen_due: date | None = None


class TakeOff(Command):
    command_id: UUID
    back: bool = False


class Paid(Command):
    """Money that came in; no ``amount``: all that is left."""

    command_id: UUID
    amount: RupeesIn | None = Field(default=None, ge=1, le=AMOUNT_MAX)
    how: How = "upi"
    # What was left on the page it was marked on; an older page sends none.
    seen_left: RupeesIn | None = None


class Once(Command):
    command_id: UUID


class Promise(Command):
    command_id: UUID
    day: date | None = None


class DueView(Model):
    due_id: str
    amount: Paise
    left: Paise
    due: date | None
    days_late: int
    what: str | None
    ref: str | None
    source: str
    file: str | None
    by: str | None
    at: datetime | None


class PayView(Model):
    pay_id: str
    amount: Paise
    how: str
    by: str | None
    at: datetime
    undone_by: str | None = None
    undone_at: datetime | None = None


class PersonRow(Model):
    """One customer on the page: what is left, and the day that matters."""

    lead_id: UUID
    name: str
    phone_last4: str | None
    phone: str | None
    owner_person_id: UUID | None
    owner_name: str | None
    left: Paise
    due: date | None  # the oldest day that is past, else the next one
    days_late: int
    promised: date | None
    reminded_at: datetime | None
    can_change: bool


class PersonMoney(Model):
    person: PersonRow
    dues: tuple[DueView, ...]
    pays: tuple[PayView, ...]
    note: str | None = None  # money of theirs that is not asked for, and why


class CameIn(Model):
    lead_id: UUID
    name: str
    pay_id: str
    amount: Paise
    how: str
    by: str | None
    at: datetime
    can_change: bool


class LastList(Model):
    file_id: str
    name: str
    rows: int
    at: datetime


class MoneyPage(Model):
    total: Paise
    people: int
    late: int  # customers with something past its day
    late_left: Paise
    most_days: int
    promised: int  # customers whose promised day is still ahead
    came_in: Paise  # this month
    rows: tuple[PersonRow, ...]
    more: int
    came: tuple[CameIn, ...]
    sold: int
    last_list: LastList | None
    can_add: bool
    can_manage: bool


class SoldLead(Model):
    lead_id: UUID
    name: str
    amount: Paise | None
    won_at: datetime | None
    owner_name: str | None


class SoldLeads(Model):
    leads: tuple[SoldLead, ...]


class ListRow(Model):
    row: int
    name: str
    phone: str | None
    amount: Paise | None
    due: date | None
    what: str | None
    ref: str | None
    fate: Fate
    # Why it can't come in, or what was left out of it.
    note: str | None = None
    before: Paise | None = None  # what was left of the same due, when the sheet says another
    already: Paise | None = None  # what they owe here besides, so nobody counts it twice
    # Without a bill number or a day it can be a new one of the same amount: a person says so
    # (``take_list``'s ``fresh``), else it is taken as here already.
    maybe_new: bool = False


class ListTab(Model):
    name: str
    rows: int


class NotInList(Model):
    lead_id: UUID
    name: str
    left: Paise


class ListCheck(Model):
    """What was understood of a list, before anything is saved."""

    file_name: str
    digest: str
    headers: tuple[str, ...]
    columns: dict[str, str]
    tabs: tuple[ListTab, ...]
    tab: str | None
    truncated: bool
    rows: tuple[ListRow, ...]
    people: int
    adds: Paise  # what comes on top
    counts: dict[str, int]
    # Customers an earlier list brought, still open here, that this one doesn't name any more:
    # they may have paid. Nothing is changed for them; a person looks.
    not_in: tuple[NotInList, ...] = ()
    not_in_count: int = 0


class ListDone(Model):
    file_id: UUID
    people: int
    added: int
    changed: int
    rupees: Paise


# ----- the money of one lead -----------------------------------------------------------------


def read(payload: Any) -> dict[str, Any]:
    """The money kept with a lead, a copy to change; an empty one when there is none."""
    raw = payload.get(KEY) if isinstance(payload, Mapping) else None
    kept = copy.deepcopy(dict(raw)) if isinstance(raw, Mapping) else {}
    for name in ("dues", "pays", "asks"):
        kept[name] = list(kept.get(name) or [])
    kept.setdefault("promise", None)
    kept["v"] = 1
    return kept


def paid_on(money: Mapping[str, Any]) -> Counter[str]:
    """What came in for each due; a payment taken back counts nothing."""
    got: Counter[str] = Counter()
    for pay in money["pays"]:
        if not pay.get("undone_at"):
            for due_id, part in (pay.get("parts") or {}).items():
                got[due_id] += int(part)
    return got


def standing(money: Mapping[str, Any]) -> list[tuple[dict[str, Any], int]]:
    """Each due that wasn't taken off, and what is left of it."""
    got = paid_on(money)
    return [
        (due, max(0, int(due["amount"]) - got[due["id"]]))
        for due in money["dues"]
        if not due.get("off_at")
    ]


def day_of(value: Any) -> date | None:
    try:
        return date.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        return None


def moment(value: Any) -> datetime | None:
    return datetime.fromisoformat(value) if isinstance(value, str) else None


def _oldest_first(due: Mapping[str, Any]) -> tuple[bool, str]:
    return due.get("due") is None, str(due.get("due") or due.get("at") or "")


@dataclass(slots=True)
class Purse:
    """One customer's money: on the lead itself, and on the leads merged into it."""

    lead: Lead
    homes: list[tuple[Lead, dict[str, Any]]] = field(default_factory=list)
    # What a merged lead in the Bin, or a merged test lead, has: not asked for (``gathered``).
    aside: list[tuple[Lead, dict[str, Any]]] = field(default_factory=list)

    def open(self) -> list[tuple[dict[str, Any], int]]:
        found = [pair for _, money in self.homes for pair in standing(money) if pair[1] > 0]
        return sorted(found, key=lambda pair: _oldest_first(pair[0]))

    @property
    def left(self) -> int:
        return sum(left for _, left in self.open())

    @property
    def promise(self) -> dict[str, Any] | None:
        """The latest day they gave."""
        return max(self.promises(), key=lambda one: str(one.get("day") or ""), default=None)

    def promised(self) -> date | None:
        return day_of((self.promise or {}).get("day"))

    def promises(self) -> list[dict[str, Any]]:
        """After a merge each of the leads can have brought one."""
        kept = [money.get("promise") for _, money in self.homes]
        return [dict(one) for one in kept if isinstance(one, Mapping)]

    def reminded_at(self) -> datetime | None:
        times = [
            str(ask["at"])
            for _, money in self.homes
            for ask in money["asks"]
            if not ask.get("failed")
        ]
        return datetime.fromisoformat(max(times)) if times else None

    def save(self) -> None:
        for lead, money in self.homes:
            # A copy: what is changed after this save is a change of its own, and is written.
            rest = {key: value for key, value in lead.payload.items() if key != KEY}
            held = any(money[name] for name in HELD)
            lead.payload = {**rest, KEY: copy.deepcopy(money)} if held else rest


def is_test(lead: Lead) -> bool:
    """As ``LeadDesk.real_leads`` says it in SQL."""
    return lead.test_data or (lead.name or "").startswith(META_TEST_LEAD.rstrip("%"))


def _apart(kept: Lead, lead: Lead) -> bool:
    """Whether a merged lead's money is left out: in the Bin it is not asked for until it is
    restored, and a test lead's is no real customer's."""
    return lead.binned_at is not None or (is_test(lead) and not is_test(kept))


def gathered(kept: Lead, merged: Iterable[Lead]) -> Purse:
    """Whose money is one customer's, for the page, the sheet, the reminder and a list alike:
    the lead's own, and that of the leads merged into it, but for ``_apart``."""
    purse = Purse(kept, [(kept, read(kept.payload))])
    for lead in merged:
        money = read(lead.payload)
        if any(money[name] for name in HELD):
            (purse.aside if _apart(kept, lead) else purse.homes).append((lead, money))
    return purse


def _note(purse: Purse) -> str | None:
    """What of this customer's money is not asked for."""
    binned = tests = 0
    for lead, money in purse.aside:
        left = sum(left for _, left in standing(money))
        if lead.binned_at is not None:
            binned += left
        else:
            tests += left
    said = []
    if binned:
        said.append(
            f"{rupees(binned)} more is on a merged lead in the Bin. Restore it to ask for it."
        )
    if tests:
        said.append(f"{rupees(tests)} is on a merged test lead: it is not counted.")
    if is_test(purse.lead):
        said.append("This is a test lead: its money is not counted.")
    return " ".join(said) or None


def _lists(due: Mapping[str, Any]) -> list[tuple[str, str, str]]:
    """The lists an entry came from or was last changed by: id, name and when."""
    found: list[tuple[str, str, str]] = []
    file, was = due.get("file"), due.get("was")
    if isinstance(file, Mapping):
        found.append((file["id"], file["name"], due["at"]))
    if isinstance(was, Mapping):
        found.append((was["file"], was["name"], was["at"]))
    return found


def _files(due: Mapping[str, Any]) -> set[str]:
    return {file for file, _, _ in _lists(due)}


def _one_bill_once(found: Sequence[sheet.Line]) -> None:
    """A customer's bill that stands here twice, and not the same each time: which row is right
    only a person knows, so neither comes in."""
    bills: dict[tuple[str, str], list[sheet.Line]] = defaultdict(list)
    who = sheet.customers(found)
    for one in found:
        if one.ref and not one.fault and not one.skip:
            owner = who[one.row] or sheet.same_name(one.name)
            bills[(owner, one.ref.casefold())].append(one)
    for rows in bills.values():
        if len({(one.amount, one.due) for one in rows}) > 1:
            for one in rows:
                other = next(row for row in rows if (row.amount, row.due) != (one.amount, one.due))
                one.fault = f"Bill {one.ref} is different on row {other.row}. Keep the right one"


def _mark(one: sheet.Line) -> tuple[Any, ...]:
    """What tells a row's entry from the customer's others."""
    if one.ref:
        return ("ref", one.ref.casefold())
    return ("day", one.due.isoformat() if one.due else None, (one.what or "").casefold())


def has_money() -> Any:
    """SQL for the leads that have, or had, something to pay."""
    return Lead.payload[(KEY, "v")].as_string().is_not(None)


def _pays_on(money: Mapping[str, Any], due_id: str) -> list[dict[str, Any]]:
    """The payments that stand and went to this entry."""
    return [
        pay
        for pay in money["pays"]
        if not pay.get("undone_at") and due_id in (pay.get("parts") or {})
    ]


def _short(at: str) -> str:
    day = today_of(datetime.fromisoformat(at))
    return f"{day.day} {day:%b}"


def _maybe_new(purse: Purse, due: Mapping[str, Any], amount: int) -> str | None:
    """What a person is asked where only the amount tells the entry of a row that changes
    nothing, and that entry is not simply open with this very amount."""
    if due.get("off_at"):
        return f"Same amount as one removed on {_short(due['off_at'])}. New?"
    pays = [pay for _, money in purse.homes for pay in _pays_on(money, due["id"])]
    left = due["amount"] - sum(pay["parts"][due["id"]] for pay in pays)
    if left <= 0:
        return f"Same amount as one paid on {_short(max(str(pay['at']) for pay in pays))}. New?"
    return f"{rupees(left)} of it is left here. New?" if left != amount else None


def today_of(now: datetime) -> date:
    return now.astimezone(IST).date()


def days_late(due: Mapping[str, Any], today: date) -> int:
    day = day_of(due.get("due"))
    return max(0, (today - day).days) if day is not None else 0


# ----- the book --------------------------------------------------------------------------------


class Book:
    def __init__(self, desk: LeadDesk) -> None:
        self.desk = desk
        self.db = desk.db
        self.now = desk.now
        self.today = today_of(desk.now)
        # Asking an old customer for money makes them no lead again.
        desk.revives = False
        # Who may change a customer's money may also do its task and its reminder.
        desk.made_too = True

    # ----- who may what -----

    def _may_change(self, lead: Lead) -> bool:
        viewer = self.desk.viewer
        return viewer.can_manage or (can(viewer.role, "leads.work") and self.desk.works(lead))

    def _may_see(self, lead: Lead) -> bool:
        return self.desk.viewer.can_see_team or self._may_change(lead)

    @property
    def _can_add(self) -> bool:
        viewer = self.desk.viewer
        return viewer.can_manage or can(viewer.role, "leads.work")

    # ----- reading -----

    async def purses(self, *, everyone: bool = False) -> list[Purse]:
        """Every customer with money this person may see (``everyone``: the ladder's own
        look, for no person)."""
        viewer = self.desk.viewer
        query = select(Lead).where(Lead.tenant_id == self.desk.tenant_id, has_money())
        if not viewer.can_see_team and not everyone:
            # A merged lead's customer can be on another desk than the lead it was.
            query = query.where(or_(self.desk._visible(), Lead.merged_into_id.is_not(None)))
        by: dict[UUID, tuple[Lead, list[Lead]]] = {}
        for lead in (await self.db.scalars(query.order_by(Lead.id))).all():
            kept = await self.desk._live(lead)
            if self._gone(kept) or not (everyone or self._may_see(kept)):
                continue
            merged = by.setdefault(kept.id, (kept, []))[1]
            if lead.id != kept.id:
                merged.append(lead)
        return [gathered(kept, merged) for kept, merged in by.values()]

    @staticmethod
    def _gone(kept: Lead) -> bool:
        """In the Bin; or merged into a lead that was deleted for good, and gone with it."""
        return kept.binned_at is not None or kept.merged_into_id is not None

    async def _purse(self, lead_id: UUID, *, lock: bool = False) -> Purse:
        """One customer's money, the leads locked together when it is about to change."""
        lead = await self.db.scalar(
            select(Lead).where(Lead.id == lead_id, Lead.tenant_id == self.desk.tenant_id)
        )
        kept = await self.desk._live(lead) if lead is not None else None
        if kept is None or self._gone(kept):
            raise DeskError(404, "This customer isn't on your desk.")
        self._allowed(kept, change=lock)
        purse = await self.whole(kept, lock=lock)
        if self._gone(purse.lead):  # while this waited for it
            raise DeskError(409, "This customer was just merged or deleted. Open it once more.")
        # Somebody else may have it since.
        self._allowed(purse.lead, change=lock)
        return purse

    def _allowed(self, lead: Lead, *, change: bool) -> None:
        if not self._may_see(lead):
            raise DeskError(404, "This customer isn't on your desk.")
        if change and not self._may_change(lead):
            raise DeskError(403, "Only their seller or a manager can change this.")

    async def whole(self, kept: Lead, *, lock: bool = False) -> Purse:
        """This lead's money with that of the leads merged into it."""
        ids = await self._merged_ids(kept.id)
        while True:
            query = select(Lead).where(Lead.id.in_(ids)).order_by(Lead.id)
            if lock:
                query = query.with_for_update().execution_options(populate_existing=True)
            leads = (await self.db.scalars(query)).all()
            # An unmerge or a merge may have finished while this waited for them.
            now = await self._merged_ids(kept.id) if lock else ids
            if set(now) == set(ids):
                return gathered(kept, (one for one in leads if one.id != kept.id))
            ids = now

    async def _merged_ids(self, kept_id: UUID) -> list[UUID]:
        ids, last = [kept_id], [kept_id]
        while last:
            found = await self.db.scalars(
                select(Lead.id).where(
                    Lead.tenant_id == self.desk.tenant_id, Lead.merged_into_id.in_(last)
                )
            )
            last = [one for one in found.all() if one not in ids]
            ids += last
        return ids

    async def _again(self, command_id: UUID, purse: Purse | None = None) -> LeadEvent | None:
        """The same request once more (a double tap, a lost answer): what it did stands."""
        seen = await self.desk._command_seen(command_id)
        if (
            seen is not None
            and purse is not None
            and seen.lead_id not in {lead.id for lead, _ in purse.homes}
        ):
            raise DeskError(409, "That request was already used.")
        return seen

    def _line(
        self,
        lead: Lead,
        did: str,
        command_id: UUID | None,
        amount: int | None = None,
        day: date | None = None,
    ) -> None:
        self.desk._event(
            lead,
            "edited",
            history_line.stored(did, amount, day),
            actor=self.desk.viewer.person_id,
            command_id=command_id,
        )
        lead.updated_at = self.now

    def _stamp(self) -> dict[str, str]:
        return {"by": str(self.desk.viewer.person_id), "at": self.now.isoformat()}

    async def _row(self, purse: Purse, names: Mapping[UUID, str], full: bool) -> PersonRow:
        lead, open_dues = purse.lead, purse.open()
        dated = [due for due, _ in open_dues if day_of(due.get("due")) is not None]
        promised = purse.promised()
        return PersonRow(
            lead_id=lead.id,
            name=lead.name,
            phone_last4=lead.phone[-4:] if lead.phone else None,
            phone=lead.phone if full else None,
            owner_person_id=lead.owner_person_id,
            owner_name=names.get(lead.owner_person_id) if lead.owner_person_id else None,
            left=purse.left,
            due=day_of(dated[0]["due"]) if dated else None,
            days_late=days_late(dated[0], self.today) if dated else 0,
            promised=promised,
            reminded_at=purse.reminded_at(),
            can_change=self._may_change(lead),
        )

    async def _full_phones(self) -> bool:
        return bool((await self.desk.settings())[1].get("show_full_phones"))

    async def page(self) -> MoneyPage:
        """Money to collect: who to ask first, and what came in this month. A test lead's money
        is nobody's: it counts nowhere, as in every other number."""
        purses = await self.purses()
        real = await self.desk.real_leads()
        if real and purses:
            tests = set(
                (
                    await self.db.scalars(
                        select(Lead.id).where(
                            Lead.tenant_id == self.desk.tenant_id, not_(and_(*real))
                        )
                    )
                ).all()
            )
            purses = [purse for purse in purses if purse.lead.id not in tests]
        people: set[UUID | None] = {purse.lead.owner_person_id for purse in purses}
        month = self.today.replace(day=1)
        came: list[tuple[Purse, dict[str, Any], int]] = []
        lists: dict[str, tuple[str, str, int]] = {}
        for purse in purses:
            # One payment can lie in parts on two merged leads: it came in once.
            once: dict[str, tuple[dict[str, Any], int]] = {}
            for _, money in purse.homes:
                for pay in money["pays"]:
                    at = datetime.fromisoformat(pay["at"])
                    if pay.get("undone_at") or today_of(at) < month:
                        continue
                    part = sum((pay.get("parts") or {}).values())
                    once[pay["id"]] = (pay, part + once.get(pay["id"], (pay, 0))[1])
                    people.add(self.desk._uuid(pay.get("by")))
                for due in money["dues"]:
                    if due.get("off_at"):
                        continue
                    for file, name, at_ in _lists(due):
                        lists[file] = (name, at_, lists.get(file, ("", "", 0))[2] + 1)
            came.extend((purse, pay, amount) for pay, amount in once.values())
        names = await self.desk._names(people)
        full = await self._full_phones()
        rows = [await self._row(purse, names, full) for purse in purses if purse.left > 0]

        def turn(row: PersonRow) -> tuple[bool, int, bool, date, int]:
            # A day they gave that is still ahead waits at the end; then the longest late.
            ahead = row.promised is not None and row.promised > self.today
            return ahead, -row.days_late, row.due is None, row.due or date.max, -row.left

        rows.sort(key=turn)
        came.sort(key=lambda one: one[1]["at"], reverse=True)
        last = max(lists.items(), key=lambda one: one[1][1], default=None)
        fresh = (
            last is not None
            and self.desk.viewer.can_manage
            and datetime.fromisoformat(last[1][1]) > self.now - UNDO_LIST
        )
        return MoneyPage(
            total=sum(row.left for row in rows),
            people=len(rows),
            late=sum(row.days_late > 0 for row in rows),
            late_left=sum(
                left
                for purse in purses
                for due, left in purse.open()
                if days_late(due, self.today) > 0
            ),
            most_days=max((row.days_late for row in rows), default=0),
            promised=sum(row.promised is not None and row.promised >= self.today for row in rows),
            came_in=sum(amount for _, _, amount in came),
            rows=tuple(rows[:SHOWN]),
            more=max(0, len(rows) - SHOWN),
            came=tuple(
                CameIn(
                    lead_id=purse.lead.id,
                    name=purse.lead.name,
                    pay_id=pay["id"],
                    amount=amount,
                    how=str(pay.get("how") or "other"),
                    by=names.get(UUID(pay["by"])),
                    at=datetime.fromisoformat(pay["at"]),
                    can_change=self._may_change(purse.lead),
                )
                for purse, pay, amount in came[:CAME_SHOWN]
            ),
            sold=len(await self._sold()) if self._can_add else 0,
            last_list=LastList(
                file_id=last[0],
                name=last[1][0],
                rows=last[1][2],
                at=datetime.fromisoformat(last[1][1]),
            )
            if last is not None and fresh
            else None,
            can_add=self._can_add,
            can_manage=self.desk.viewer.can_manage,
        )

    async def person(self, lead_id: UUID) -> PersonMoney:
        return await self._shown(await self._purse(lead_id))

    async def _shown(self, purse: Purse) -> PersonMoney:
        dues = [(due, left) for _, money in purse.homes for due, left in standing(money)]
        dues.sort(key=lambda pair: (pair[1] == 0, *_oldest_first(pair[0])))
        pays = [pay for _, money in purse.homes for pay in money["pays"]]
        ids = {self.desk._uuid(one.get("by")) for one, _ in dues}
        ids |= {self.desk._uuid(pay.get(who)) for pay in pays for who in ("by", "undone_by")}
        names = await self.desk._names([purse.lead.owner_person_id, *ids])

        def name(value: Any) -> str | None:
            person = self.desk._uuid(value)
            return names.get(person) if person is not None else None

        # A payment on two leads is one line; what was taken back of it is a line of its own.
        merged: dict[tuple[str, bool], PayView] = {}
        for pay in sorted(pays, key=lambda one: one["at"], reverse=True):
            part = sum((pay.get("parts") or {}).values())
            mark = (pay["id"], bool(pay.get("undone_at")))
            before = merged.get(mark)
            merged[mark] = PayView(
                pay_id=pay["id"],
                amount=part + (before.amount if before else 0),
                how=str(pay.get("how") or "other"),
                by=name(pay.get("by")),
                at=datetime.fromisoformat(pay["at"]),
                undone_by=name(pay.get("undone_by")),
                undone_at=datetime.fromisoformat(pay["undone_at"])
                if pay.get("undone_at")
                else None,
            )
        return PersonMoney(
            # The whole number for those who work this customer (the lead itself shows it to
            # them too): they may write from their own WhatsApp.
            person=await self._row(
                purse, names, self._may_change(purse.lead) or await self._full_phones()
            ),
            dues=tuple(
                DueView(
                    due_id=due["id"],
                    amount=due["amount"],
                    left=left,
                    due=day_of(due.get("due")),
                    days_late=days_late(due, self.today) if left else 0,
                    what=due.get("what"),
                    ref=due.get("ref"),
                    source=str(due.get("from") or "hand"),
                    file=(due.get("file") or {}).get("name"),
                    by=name(due.get("by")),
                    at=moment(due.get("at")),
                )
                for due, left in dues
            ),
            pays=tuple(merged.values()),
            note=_note(purse),
        )

    # ----- putting money in -----

    def _due(
        self,
        amount: int,
        due: date | None,
        what: str | None,
        source: str,
        *,
        ref: str | None = None,
        file: Mapping[str, str] | None = None,
        counted: bool = False,
    ) -> dict[str, Any]:
        day = due.isoformat() if due is not None else None
        return {
            "id": uuid4().hex,
            "amount": amount,
            "due": day,
            "what": what or None,
            "ref": ref,
            "from": source,
            # "said": what the list itself wrote, so the same list again changes nothing,
            # whatever was paid or corrected since.
            **({"file": dict(file), "said": [amount, day]} if file else {}),
            **({"counted": True} if counted else {}),
            **self._stamp(),
        }

    async def _alone(self) -> None:
        """New customers of one company come in one request at a time."""
        await self.db.execute(
            select(
                func.pg_advisory_xact_lock(
                    func.hashtextextended(f"money-list:{self.desk.tenant_id}", 0)
                )
            )
        )

    async def _by_number(self, phone: str | None) -> tuple[UUID | None, UUID | None]:
        """The customer a typed number is, as a list finds them, also by one kept beside their
        own; and the merged lead it came with."""
        country = str((await self.desk.settings())[1]["default_country"])
        number = extract({"phone": phone}, default_country=country).phone if phone else None
        if number is None:
            return None, None
        whose, came = await self._whose({number}, country)
        lead = whose.get(number)
        if lead is None or self._gone(lead):
            return None, None
        if not self._may_change(lead):
            raise DeskError(409, "This number is on a teammate's desk. Ask your manager.")
        return lead.id, came.get(number)

    async def add(self, command: NewDue) -> PersonMoney:
        """One due by hand, or what is left of a sale."""
        if not self._can_add:
            raise DeskError(403, "Only sellers and managers add money to collect.")
        seen = await self._again(command.command_id)
        if seen is not None:
            return await self.person(seen.lead_id)
        lead_id, home = command.lead_id, None
        if lead_id is None:
            # The same tap twice, or a list with the same person: one new customer, not two.
            await self._alone()
            seen = await self._again(command.command_id)
            if seen is not None:
                return await self.person(seen.lead_id)
            lead_id, home = await self._by_number(command.phone)
            lead_id = lead_id or await self._customer(command.name, command.phone)
        purse = await self._purse(lead_id, lock=True)
        if await self._again(command.command_id, purse) is None:
            if command.source == "sale":
                # The page offers a sale nothing is said about yet (``_sold``).
                said = (*purse.homes, *(one for one in purse.aside if not is_test(one[0])))
                if any(money["dues"] for _, money in said):
                    raise DeskError(
                        409, "Somebody put in what is left of this sale. Look at it once more."
                    )
                # Another lead's sale, that came with a merge.
                home = await merging.sale_from(self.desk, purse.lead)
            if len(purse.open()) >= MOST_DUES:
                name = purse.lead.name
                raise DeskError(409, f"{name} has {MOST_DUES} open entries: that is the most.")
            _, money = await self._home(purse, home)
            money["dues"].append(
                self._due(command.amount, command.due, command.what, command.source)
            )
            self._line(purse.lead, "added", command.command_id, command.amount, command.due)
            purse.save()
            await self._settle(purse, command.command_id)
        return await self._shown(purse)

    async def _home(self, purse: Purse, lead_id: UUID | None) -> tuple[Lead, dict[str, Any]]:
        """Where a new entry is written: on the merged lead it is about, so that the two part
        rightly again; else on the lead itself."""
        for lead, money in purse.homes:
            if lead.id == lead_id:
                return lead, money
        other = await self.db.get(Lead, lead_id) if lead_id is not None else None
        if other is None or _apart(purse.lead, other):
            return purse.homes[0]
        purse.homes.append((other, read(other.payload)))
        return purse.homes[-1]

    async def _customer(
        self, name: str | None, phone: str | None, *, source: str = "manual", label: str = "By hand"
    ) -> UUID:
        """The lead a customer is, by their number; a new one is kept as history."""
        _, config = await self.desk.settings()
        country = str(config["default_country"])
        record = {key: value for key, value in (("name", name), ("phone", phone)) if value}
        if phone and extract({"phone": phone}, default_country=country).phone is None:
            raise DeskError(422, "Enter a phone number with 10 digits, or with its country code.")
        try:
            lead, outcome = await self.desk.ingest(
                record,
                source=source,
                source_label=label,
                assign="none",
                actor=self.desk.viewer.person_id,
                as_is=True,
                side=HISTORY,
            )
        except CaptureError as error:
            raise DeskError(422, str(error)) from None
        if lead is None:
            raise DeskError(422, "Add a name or a phone number.")
        await self.db.flush()
        if outcome == "created" and not self.desk.viewer.can_manage:
            lead.owner_person_id = self.desk.viewer.person_id
            lead.assigned_at = self.now
            await self.db.flush()
        if not self._may_change(await self.desk._live(lead)):
            # The whole request rolls back.
            raise DeskError(409, "This number is on a teammate's desk. Ask your manager.")
        return lead.id

    async def _sold(self) -> list[tuple[Lead, LeadDealAmount | None]]:
        """Won leads with nothing said yet about what is left to pay."""
        newest = (
            select(LeadDealAmount.lead_id, func.max(LeadDealAmount.created_at).label("at"))
            .where(LeadDealAmount.tenant_id == self.desk.tenant_id)
            .group_by(LeadDealAmount.lead_id)
            .subquery()
        )
        # A lead whose money came with one merged into it has said it too.
        joined = await self.db.scalars(
            select(Lead).where(
                Lead.tenant_id == self.desk.tenant_id, Lead.merged_into_id.is_not(None), has_money()
            )
        )
        told = {
            kept.id
            for lead in joined.all()
            if is_test(kept := await self.desk._live(lead)) or not is_test(lead)
        }
        rows = await self.db.execute(
            select(Lead, LeadDealAmount)
            .outerjoin(newest, newest.c.lead_id == Lead.id)
            .outerjoin(
                LeadDealAmount,
                and_(
                    LeadDealAmount.tenant_id == Lead.tenant_id,
                    LeadDealAmount.lead_id == Lead.id,
                    LeadDealAmount.created_at == newest.c.at,
                ),
            )
            .where(
                self.desk._visible(),
                Lead.stage == "won",
                Lead.binned_at.is_(None),
                Lead.archived_at.is_(None),
                Lead.merged_into_id.is_(None),
                Lead.test_data.is_(False),
                ~has_money(),
                Lead.id.not_in(told),
            )
            .order_by(Lead.stage_at.desc().nulls_last(), Lead.id)
            .limit(SOLD_SHOWN + 1)  # one more tells that there are more
        )
        found: dict[UUID, tuple[Lead, LeadDealAmount | None]] = {}
        for lead, deal in rows.tuples():
            found.setdefault(lead.id, (lead, deal))
        return list(found.values())

    async def sold(self) -> SoldLeads:
        leads = (await self._sold())[:SOLD_SHOWN] if self._can_add else []
        names = await self.desk._names(lead.owner_person_id for lead, _ in leads)
        return SoldLeads(
            leads=tuple(
                SoldLead(
                    lead_id=lead.id,
                    name=lead.name,
                    amount=deal.amount * PAISE if deal is not None else None,
                    won_at=deal.won_at if deal is not None else lead.stage_at,
                    owner_name=names.get(lead.owner_person_id) if lead.owner_person_id else None,
                )
                for lead, deal in leads
            )
        )

    # ----- changing it -----

    def _find(self, purse: Purse, due_id: str) -> tuple[Lead, dict[str, Any], dict[str, Any]]:
        for lead, money in purse.homes:
            for due in money["dues"]:
                if due["id"] == due_id:
                    return lead, money, due
        raise DeskError(404, "That entry isn't here any more.")

    async def change(self, lead_id: UUID, due_id: str, command: ChangeDue) -> PersonMoney:
        purse = await self._purse(lead_id, lock=True)
        if await self._again(command.command_id, purse) is None:
            lead, money, due = self._find(purse, due_id)
            got = paid_on(money)[due_id]
            if due.get("off_at"):
                raise DeskError(409, "That entry was taken off. Put it back first.")
            stands = (due["amount"], day_of(due.get("due")))
            seen = (command.seen_amount, command.seen_due)
            if command.seen_amount is not None and seen != stands:
                raise DeskError(409, "This entry was changed meanwhile. Look at it once more.")
            if command.amount < got:
                raise DeskError(422, f"{rupees(got)} came in for this already. Type that or more.")
            due["amount"] = command.amount
            due["due"] = command.due.isoformat() if command.due else None
            due["what"] = command.what or None
            self._line(lead, "changed", command.command_id, command.amount, command.due)
            purse.save()
            await self._settle(purse, command.command_id)
        return await self._shown(purse)

    async def take_off(self, lead_id: UUID, due_id: str, command: TakeOff) -> PersonMoney:
        """An entry that was wrong: off, or back on."""
        purse = await self._purse(lead_id, lock=True)
        if await self._again(command.command_id, purse) is None:
            lead, money, due = self._find(purse, due_id)
            promised, again = purse.promised(), None
            if command.back:
                due.pop("off_at", None)
                due.pop("off_by", None)
                again = day_of(due.pop("promise", None))
            else:
                if paid_on(money)[due_id]:
                    raise DeskError(409, "Money came in for this. Take the payment back first.")
                due["off_at"] = self.now.isoformat()
                due["off_by"] = str(self.desk.viewer.person_id)
                if promised and purse.left == 0:  # the day goes with it, and comes back with it
                    due["promise"] = promised.isoformat()
            self._line(
                lead, "back" if command.back else "removed", command.command_id, due["amount"]
            )
            await self._promise_again(purse, again, command.command_id)
            purse.save()
            await self._settle(purse, command.command_id)
        return await self._shown(purse)

    async def paid(self, lead_id: UUID, command: Paid) -> PersonMoney:
        """Money came in: all of it, or a part, on the oldest due first. A person says so; the
        app never sees the payment itself."""
        purse = await self._purse(lead_id, lock=True)
        if await self._again(command.command_id, purse) is None:
            left = purse.left
            if left == 0:
                raise DeskError(409, "Nothing is left to pay here.")
            if command.seen_left not in (None, left):
                raise DeskError(409, "Somebody changed this meanwhile. Look at it once more.")
            amount = command.amount or left
            if amount > left:
                raise DeskError(422, f"{rupees(left)} is left. Type that or less.")
            pays = [pay for _, money in purse.homes for pay in money["pays"]]
            if sum(not pay.get("undone_at") for pay in pays) >= MOST_PAYS:
                raise DeskError(409, "This customer has too many payments to add another.")
            # Named by its request: who marked it finds it among a teammate's.
            rest, pay_id, promised = amount, command.command_id.hex, purse.promised()
            # Paid in full takes the promised day off: kept here, for a payment taken back.
            kept = {"promise": promised.isoformat()} if promised and amount == left else {}
            parts: dict[str, int] = {}
            for due, open_left in purse.open():
                if rest == 0:
                    break
                parts[due["id"]] = min(rest, open_left)
                rest -= parts[due["id"]]
            for _, money in purse.homes:
                mine = {due["id"] for due in money["dues"]}
                here = {due_id: part for due_id, part in parts.items() if due_id in mine}
                if here:
                    money["pays"].append(
                        {"id": pay_id, "parts": here, "how": command.how, **self._stamp(), **kept}
                    )
            self._line(purse.lead, "paid", command.command_id, amount)
            purse.save()
            await self._settle(purse, command.command_id)
        return await self._shown(purse)

    async def undo_paid(self, lead_id: UUID, pay_id: str, command: Once) -> PersonMoney:
        """A payment marked by mistake: it stays in the list, struck out."""
        purse = await self._purse(lead_id, lock=True)
        if await self._again(command.command_id, purse) is None:
            found = [
                (money, pay)
                for _, money in purse.homes
                for pay in money["pays"]
                if pay["id"] == pay_id
            ]
            if not found:
                raise DeskError(404, "That payment isn't here.")
            if any(not pay.get("undone_at") for _, pay in found):
                amount = 0
                day = day_of(found[0][1].get("promise"))
                if purse.left == 0 and day is None:
                    # The payment after it, that took the promised day off, is still there.
                    others = [pay for _, money in purse.homes for pay in money["pays"]]
                    kept = [
                        pay for pay in others if pay.get("promise") and not pay.get("undone_at")
                    ]
                    last = max(kept, key=lambda pay: str(pay["at"]), default=None)
                    day = day_of(last["promise"]) if last else None
                for money, pay in found:
                    if pay.get("undone_at"):
                        continue  # that part was taken back before
                    off = {due["id"] for due in money["dues"] if due.get("off_at")}
                    if off & set(pay["parts"]):
                        raise DeskError(409, "Put its entry back first.")
                    pay["undone_at"] = self.now.isoformat()
                    pay["undone_by"] = str(self.desk.viewer.person_id)
                    amount += sum(pay["parts"].values())
                self._line(purse.lead, "undone", command.command_id, amount)
                await self._promise_again(purse, day, command.command_id)
                purse.save()
                await self._settle(purse, command.command_id)
        return await self._shown(purse)

    # ----- the promised day -----

    async def promise(self, lead_id: UUID, command: Promise) -> PersonMoney:
        """The day they said they will pay: a task for that morning, and no reminder of ours
        before it. No day: they gave none after all."""
        purse = await self._purse(lead_id, lock=True)
        if await self._again(command.command_id, purse) is None:
            if command.day is not None:
                if purse.left == 0:
                    raise DeskError(409, "Nothing is left to pay here.")
                if not self.today <= command.day <= self.today + PROMISE_WITHIN:
                    raise DeskError(422, "Pick a day from today to six months from now.")
            await self._set_promise(purse, command.day, command.command_id)
            self._line(purse.lead, "promised", command.command_id, None, command.day)
            purse.save()
            await self.db.flush()
        return await self._shown(purse)

    async def _tasks(self, purse: Purse) -> list[tuple[int, LeadTask]]:
        """The open tasks of the promises here, each with the home it is of; the latest day's
        first. One that went back to another lead is that lead's."""
        its = {lead.id for lead, _ in purse.homes}
        found: list[tuple[str, int, LeadTask]] = []
        for at, (_, money) in enumerate(purse.homes):
            promise = money["promise"] or {}
            known = self.desk._uuid(promise.get("task"))
            task = await self.db.get(LeadTask, known) if known is not None else None
            if task is not None and task.status == "open" and task.lead_id in its:
                found.append((str(promise.get("day") or ""), -at, task))
        found.sort(key=lambda one: one[:2], reverse=True)
        return [(-at, task) for _, at, task in found]

    @staticmethod
    def _title(purse: Purse) -> str:
        return f"{rupees(purse.left)} promised by {purse.lead.name}"[:200]

    async def _set_promise(self, purse: Purse, day: date | None, command_id: UUID) -> None:
        """The day, on each of the customer's leads, so that each keeps it when they part; and
        one task for it: made, moved or cancelled with the day."""
        book, tasks = TaskBook(self.desk), await self._tasks(purse)
        keep = tasks.pop(0) if tasks and day is not None else None
        for _, old in tasks:
            await book.cancel(
                old.id,
                TaskAction(
                    command_id=uuid5(command_id, f"promise:{old.id}"),
                    expected_revision=old.revision,
                ),
            )
        home, task_id = 0, None
        if day is not None:
            about = uuid5(command_id, "promise")
            morning = datetime.combine(day, time(10), tzinfo=IST).astimezone(UTC)
            # Promised for today in the afternoon: looked at in the evening; late in the evening,
            # in a few minutes. Never in the past.
            evening = max(morning + timedelta(hours=10), self.now + timedelta(minutes=10))
            starts = max(morning, min(self.now + timedelta(hours=2), evening))
            title = self._title(purse)
            if keep is not None:
                home, task = keep
                task_id = task.id
                await book.change(
                    task.id,
                    TaskChange(
                        command_id=about,
                        expected_revision=task.revision,
                        starts_at=starts,
                        title=title,
                    ),
                )
            else:
                made = await book.create(
                    purse.lead.id,
                    TaskCommand(command_id=about, kind="other", starts_at=starts, title=title),
                )
                task_id = made.task_id
                if purse.lead.owner_person_id is None:
                    row = await self.db.get(LeadTask, made.task_id)
                    if row is not None:
                        row.owner_person_id = self.desk.viewer.person_id  # who took the promise
        for at, (_, money) in enumerate(purse.homes):
            money["promise"] = (
                {
                    "day": day.isoformat(),
                    "task": str(task_id) if at == home else None,
                    **self._stamp(),
                }
                if day is not None
                else None
            )

    async def _promise_again(self, purse: Purse, day: date | None, command_id: UUID) -> None:
        """The day that went when nothing was left: something is again."""
        if purse.promise is None and day is not None and day >= self.today:
            await self._set_promise(purse, day, command_id)

    async def _settle(self, purse: Purse, command_id: UUID) -> None:
        """All paid: the promise is kept, so its task goes. Else its task says what is left."""
        if purse.promise is not None:
            if purse.left == 0:
                await self._set_promise(purse, None, command_id)
                purse.save()
            else:
                await self._say(purse, await self._tasks(purse), command_id)
        await self.db.flush()

    async def _say(self, purse: Purse, its: list[tuple[int, LeadTask]], command_id: UUID) -> None:
        """The promise's task in words that are true now, where they are still ours."""
        if len(its) != 1 or its[0][1].title == self._title(purse):
            return
        task = its[0][1]
        if " promised by " in task.title:
            await TaskBook(self.desk).change(
                task.id,
                TaskChange(
                    command_id=uuid5(command_id, "says"),
                    expected_revision=task.revision,
                    title=self._title(purse),
                ),
            )

    async def parted(self, leads: Sequence[Lead], command_id: UUID) -> None:
        """After an unmerge each lead has the promised day, and only one of them its task: the
        other gets its own, each says its own money, and one with nothing left has neither."""
        purses = [await self.whole(lead, lock=True) for lead in leads]
        tasks = [await self._tasks(purse) for purse in purses]
        for purse, its in zip(purses, tasks, strict=True):
            day, about = purse.promised(), uuid5(command_id, f"promise:{purse.lead.id}")
            if day is None:
                continue
            if purse.left == 0:
                await self._set_promise(purse, None, about)
                purse.save()
            elif not its and any(tasks) and day >= self.today:
                await self._set_promise(purse, day, about)
                purse.save()
            else:
                await self._say(purse, its, about)
        await self.db.flush()

    # ----- a list the company has -----

    async def _plan(
        self, found: Sequence[sheet.Line], *, lock: bool, fresh: Collection[int] = ()
    ) -> tuple[
        list[tuple[sheet.Line, ListRow, Purse | None, dict[str, Any] | None]],
        list[Purse],
        dict[str, UUID],
    ]:
        """What each row would do, every customer with money as read for it, and the merged lead
        a number came with. A row is told
        by its customer (their number, else their name) and its bill number, else its day and
        what it is for; the second such row is a second due. So the same list again changes
        nothing. A row that more than one customer can mean comes in for nobody."""
        country = str((await self.desk.settings())[1]["default_country"])
        phones = {one.phone for one in found if one.phone}
        # A bill line without the number its customer has on another line.
        of_name: dict[str, set[str]] = defaultdict(set)
        for one in found:
            if one.name and one.phone:
                of_name[sheet.same_name(one.name)].add(one.phone)
        whose, came, purses = await self._customers(phones, country)
        held: set[UUID] = set()
        while lock:
            need = {
                *(lead.id for lead in whose.values()),
                *came.values(),
                *(lead.id for p in purses.values() for lead, _ in (*p.homes, *p.aside)),
            }
            if need <= held:
                break  # a merge finished meanwhile can name one more
            held |= need
            await self.desk.hold(held)
            # As they stand now that nobody else can change them.
            await self.db.scalars(
                select(Lead).where(Lead.id.in_(held)).execution_options(populate_existing=True)
            )
            whose, came, purses = await self._customers(phones, country)
        by_name: dict[str, list[Purse]] = defaultdict(list)
        for named_one in purses.values():
            for name in {sheet.same_name(lead.name) for lead, _ in named_one.homes}:
                by_name[name].append(named_one)
        used: set[str] = set()
        rows: list[tuple[sheet.Line, ListRow, Purse | None, dict[str, Any] | None]] = []
        in_file: dict[tuple[str, Any], list[int]] = defaultdict(list)
        coming: Counter[str] = Counter()  # new entries of each customer
        for one in found:
            if one.phone is None and one.name:
                numbers = of_name.get(sheet.same_name(one.name), set())
                if len({whose[n].id if n in whose else n for n in numbers}) == 1:
                    one.phone = min(numbers)
        _one_bill_once(found)
        for one in found:
            purse: Purse | None = None
            fault = None
            if one.phone and one.phone in whose:
                lead = whose[one.phone]
                own = await self.db.get(Lead, came[one.phone]) if one.phone in came else lead
                if lead.binned_at is not None or (own is not None and own.binned_at is not None):
                    fault = "This number is in the Bin. Restore it first"
                elif self._gone(lead):
                    fault = "This customer was deleted. Delete the lead merged into them too"
                else:
                    purse = purses.setdefault(lead.id, Purse(lead, [(lead, read(lead.payload))]))
            elif one.name:
                name = sheet.same_name(one.name)
                same, numbers = by_name.get(name, []), of_name.get(name, set())
                if one.phone:  # a new number: only a customer without one can be meant
                    same = [p for p in same if not self._has_number(p, country)]
                if len(same) == 1 and len(numbers) < 2:
                    purse = same[0]
                elif same or (one.phone is None and numbers):
                    purse = self._meant(one, same, used, came)
                    if purse is None:
                        fault = "More than one customer can be meant. Add the number of each first"
            if fault and not one.fault and not one.skip:
                one.fault = fault
            rows.append(self._judge(one, purse, used, in_file, came, fresh))
            who = str(purse.lead.id) if purse else one.phone or sheet.same_name(one.name)
            if rows[-1][1].fate == "new":
                if coming[who] + (len(purse.open()) if purse else 0) >= MOST_DUES:
                    note = f"This customer has {MOST_DUES} open entries: that is the most"
                    full = rows[-1][1].model_copy(update={"fate": "fault", "note": note})
                    rows[-1] = (one, full, purse, None)
                coming[who] += 1
        return rows, list(purses.values()), came

    async def _customers(
        self, phones: set[str], country: str
    ) -> tuple[dict[str, Lead], dict[str, UUID], dict[UUID, Purse]]:
        """Whose each number is, the merged lead it came with, and the customers with money."""
        whose, came = await self._whose(phones, country)
        return whose, came, {purse.lead.id: purse for purse in await self.purses()}

    async def _whose(
        self, phones: set[str], country: str
    ) -> tuple[dict[str, Lead], dict[str, UUID]]:
        named = await self.desk.number_leads(phones, country) if phones else {}
        whose = {number: lead for number, (lead, _) in named.items()}
        # Their own number says more than one kept beside another customer's.
        own = select(Lead).where(Lead.tenant_id == self.desk.tenant_id, Lead.phone.in_(phones))
        for lead in (await self.db.scalars(own)).all():
            if lead.binned_at is not None:
                whose[str(lead.phone)] = lead
            else:
                whose.setdefault(str(lead.phone), await self.desk._live(lead))
        return whose, await merging.came_with(self.desk, whose)

    @staticmethod
    def _names(one: sheet.Line, purse: Purse, came: Mapping[str, UUID]) -> UUID | None:
        """The one of a customer's leads that a row is about: the one its number came with, or
        without a number the only one of its name."""
        if one.phone:
            return came.get(one.phone)
        name = sheet.same_name(one.name)
        same = [lead.id for lead, _ in purse.homes if sheet.same_name(lead.name) == name]
        return same[0] if len(same) == 1 else None

    @staticmethod
    def _has_number(purse: Purse, country: str) -> bool:
        return any(
            contact_numbers(lead.phone, lead.payload, default_country=country)
            for lead, _ in purse.homes
        )

    def _meant(
        self, one: sheet.Line, same: Sequence[Purse], used: set[str], came: Mapping[str, UUID]
    ) -> Purse | None:
        """Of the customers with a row's name, the only one who has its entry; None: nobody
        can tell."""
        found = [(p, *self._known(one, p, _mark(one), used, came)) for p in same]
        fits = [(p, due) for p, due, _ in found if due is not None]
        exact = [p for p, due in fits if self._says(one, p, due)]
        if len(exact) == 1:
            return exact[0]
        return fits[0][0] if one.ref and len(fits) == 1 else None

    @staticmethod
    def _says(one: sheet.Line, purse: Purse, due: Mapping[str, Any]) -> bool:
        """Whether a row has the amount an entry had on its list, or what is left of it."""
        got = sum(paid_on(money)[due["id"]] for _, money in purse.homes)
        return one.amount in ((due.get("said") or [due["amount"]])[0], due["amount"] - got)

    def _said(self, one: sheet.Line, purse: Purse, due: Mapping[str, Any]) -> bool:
        """The same of any time: also what was left of it after each payment, and on the list
        before the last. What a list said once is no new money when it says it again."""
        pays = [pay for _, money in purse.homes for pay in _pays_on(money, due["id"])]
        left = int(due["amount"])
        was = [left, (due.get("was") or {}).get("amount") if pays else None]
        for pay in sorted(pays, key=lambda pay: str(pay["at"])):
            left -= pay["parts"][due["id"]]
            was.append(left)
        return self._says(one, purse, due) or one.amount in was

    def _judge(
        self,
        one: sheet.Line,
        purse: Purse | None,
        used: set[str],
        in_file: dict[tuple[str, Any], list[int]],
        came: Mapping[str, UUID],
        fresh: Collection[int] = (),
    ) -> tuple[sheet.Line, ListRow, Purse | None, dict[str, Any] | None]:
        fate: Fate = "new"
        note = one.fault or "; ".join(one.notes) or None
        before = already = None
        maybe = False
        match: dict[str, Any] | None = None
        if one.fault:
            fate = "fault"
        elif one.skip:
            fate = "total" if one.skip == "total" else "nothing"
        else:
            day = one.due.isoformat() if one.due else None
            mark = _mark(one)
            who = one.phone or sheet.same_name(one.name)
            earlier = in_file[(who, (*mark, one.amount, day))]
            if earlier and one.ref:
                fate, note = "twice", f"Also on row {earlier[0]}"
            elif earlier:
                note = "; ".join(filter(None, (note, f"Also on row {earlier[0]}")))
            earlier.append(one.row)
            if fate == "new" and purse is not None:
                match, unsure = self._known(one, purse, mark, used, came)
                if unsure:
                    match = None
                    fate, note = "fault", "Two merged customers have one like this. Add its number"
                if match is not None:
                    used.add(match["id"])
                    got = sum(paid_on(money)[match["id"]] for _, money in purse.homes)
                    left = match["amount"] - got
                    said = match.get("said") or [match["amount"], match.get("due")]
                    if match.get("off_at"):
                        fate = "taken_off"
                    elif left <= 0:
                        fate = "paid"
                    elif self._said(one, purse, match) and (
                        one.counted or day is None or day in (said[1], match.get("due"))
                    ):
                        fate = "same"
                        if left != one.amount and (one.ref or day):
                            note = "; ".join(filter(None, (note, f"{rupees(left)} is left here")))
                    elif self._said(one, purse, match):  # only its day: what came in stays
                        fate, before = "changed", one.amount
                        if left != one.amount:
                            note = "; ".join(filter(None, (note, f"{rupees(left)} is left here")))
                    else:
                        fate, before = "changed", left
                    unsure = fate != "changed" and not one.ref and day is None
                    asks = _maybe_new(purse, match, one.amount) if unsure else None
                    if asks and one.row in fresh:
                        fate, match = "new", None
                    elif asks:
                        maybe, note = True, "; ".join(filter(None, (note, asks)))
                if match is None and purse.left:
                    already = purse.left
                binned = [home for home in purse.aside if home[0].binned_at is not None]
                aside = Purse(purse.lead, binned)
                if match is None and self._known(one, aside, mark, used, came)[0] is not None:
                    # Else it would be asked for twice once that lead is restored.
                    fate, note = "fault", "This is on a merged lead in the Bin. Restore it first"
        return (
            one,
            ListRow(
                row=one.row,
                name=one.name or one.phone or "",
                phone=one.phone,
                amount=one.amount or None,
                due=one.due,
                what=one.what,
                ref=one.ref,
                fate=fate,
                note=note,
                before=before,
                already=already,
                maybe_new=maybe,
            ),
            purse,
            match,
        )

    def _known(
        self,
        one: sheet.Line,
        purse: Purse,
        mark: tuple[Any, ...],
        used: set[str],
        came: Mapping[str, UUID],
    ) -> tuple[dict[str, Any] | None, bool]:
        """The entry here that a row of a list is about, None: a new one; and whether merged
        leads each have one and nobody can tell whose is meant. An entry of the lead the row
        names goes before another lead's."""
        own = self._names(one, purse, came) or (purse.lead.id if one.phone else None)
        what = (one.what or "").casefold()
        very: list[tuple[UUID, dict[str, Any]]] = []  # with this very amount
        once: list[tuple[UUID, dict[str, Any]]] = []  # that had it once
        other: list[tuple[UUID, dict[str, Any]]] = []
        counted: list[tuple[UUID, dict[str, Any]]] = []
        settled = False  # the named lead's entry of this day is paid
        for lead, money in sorted(purse.homes, key=lambda home: home[0].id != own):
            for due in money["dues"]:
                if due["id"] in used or due.get("file_off"):
                    continue
                its = (
                    ("ref", due["ref"].casefold())
                    if due.get("ref")
                    else ("day", due.get("due"), (due.get("what") or "").casefold())
                )
                if its == mark:
                    left = due["amount"] - paid_on(money)[due["id"]]
                    if left > 0 and self._says(one, purse, due):
                        very.append((lead.id, due))
                    elif self._said(one, purse, due):
                        once.append((lead.id, due))
                    elif left > 0 or one.ref:
                        other.append((lead.id, due))
                    elif lead.id == own:
                        settled = True
                elif (
                    one.counted
                    and not one.ref
                    and due.get("counted")
                    and its[-1] == what
                    and (due.get("said") or [None])[0] == one.amount
                ):
                    counted.append((lead.id, due))
        other = [*once, *other]
        mine = next((due for home, due in (*very, *other) if home == own), None)
        if mine is not None and (one.ref or own != purse.lead.id or very[:1] == [(own, mine)]):
            return mine, False
        if very:  # before another one of that day
            homes = {home for home, _ in very}
            return very[0][1], bool(one.ref) and own is None and len(homes) > 1
        if mine is not None:
            return mine, False
        # Without a bill number, another lead's entry of that day is not what their row changes.
        if other and not settled and (one.ref or own in (None, purse.lead.id)):
            return other[0][1], len({home for home, _ in other}) > 1
        return (counted[0][1] if counted else None), False

    async def check_list(
        self, name: str, digest: str, table: Any, how: sheet.Understood
    ) -> ListCheck:
        """What a list says, before anything is saved."""
        self.desk._require_manager()
        country = str((await self.desk.settings())[1]["default_country"])
        lines = sheet.lines(table, how, country=country, now=self.now)
        plan, known, _ = await self._plan(lines, lock=False)
        rows = [row for _, row, _, _ in plan]
        named = {purse.lead.id for _, _, purse, _ in plan if purse is not None}
        gone = [
            purse
            for purse in (known if named else ())
            if purse.lead.id not in named and any(due.get("file") for due, _ in purse.open())
        ]
        gone.sort(key=lambda purse: -purse.left)
        return ListCheck(
            file_name=name,
            digest=digest,
            headers=table.headers,
            columns=dict(how.columns),
            tabs=tuple(ListTab(name=tab.name, rows=tab.rows) for tab in table.tabs),
            tab=table.tab,
            truncated=table.truncated,
            rows=tuple(rows),
            people=len(
                {row.phone or sheet.same_name(row.name) for row in rows if row.fate == "new"}
            ),
            adds=sum(row.amount or 0 for row in rows if row.fate == "new"),
            counts=dict(Counter(row.fate for row in rows)),
            not_in=tuple(
                NotInList(lead_id=purse.lead.id, name=purse.lead.name, left=purse.left)
                for purse in gone[:SHOWN]
            ),
            not_in_count=len(gone),
        )

    async def take_list(
        self,
        command_id: UUID,
        name: str,
        table: Any,
        how: sheet.Understood,
        fresh: Collection[int] = (),
    ) -> ListDone:
        """Puts a checked list in. Read again under the lock, so two people with the same file
        at the same moment put it in once. ``fresh``: the rows a person said are new
        (``maybe_new``)."""
        self.desk._require_manager()
        await self._alone()
        name = sheet.plain(name)
        file = {"id": str(command_id), "name": name[:120]}
        country = str((await self.desk.settings())[1]["default_country"])
        lines = sheet.lines(table, how, country=country, now=self.now)
        plan, _, came = await self._plan(lines, lock=True, fresh=fresh)
        done = [
            due
            for purse in {id(p): p for _, _, p, _ in plan if p is not None}.values()
            for _, money in purse.homes
            for due in money["dues"]
            if file["id"] in _files(due)
        ]
        if done:  # the same request again
            mine = [due for due in done if (due.get("file") or {}).get("id") == file["id"]]
            return ListDone(
                file_id=command_id,
                people=0,
                added=len(mine),
                changed=len(done) - len(mine),
                rupees=sum(due["amount"] for due in mine),
            )
        purses: dict[UUID, Purse] = {}
        new_by_name: dict[str, UUID] = {}
        added: Counter[UUID] = Counter()
        changed: Counter[UUID] = Counter()
        count = 0
        for one, row, purse, match in plan:
            if row.fate == "changed" and purse is not None and match is not None:
                purse = purses.setdefault(purse.lead.id, purse)
                _, money, due = self._find(purse, match["id"])
                only_day = self._said(one, purse, due)
                due["was"] = {
                    "file": file["id"],
                    "name": file["name"],
                    "at": self.now.isoformat(),
                    "amount": due["amount"],
                    "due": due.get("due"),
                    "said": due.get("said"),
                }
                day = one.due.isoformat() if one.due else due.get("due")
                if not only_day:
                    due["amount"] = one.amount + paid_on(money)[due["id"]]
                due["due"] = day
                due["said"] = [one.amount, one.due.isoformat() if one.due else None]
                due["was"]["now"] = [due["amount"], day]
                changed[purse.lead.id] += 1
                continue
            if row.fate != "new":
                continue
            if purse is None:
                known = sheet.same_name(one.name) if one.phone is None else ""
                lead_id = new_by_name.get(known) or await self._customer(
                    one.name, one.phone, source="csv", label=name[:80]
                )
                if known:
                    new_by_name[known] = lead_id
                purse = purses.get(lead_id) or await self._purse(lead_id, lock=True)
            purse = purses.setdefault(purse.lead.id, purse)
            _, money = await self._home(purse, self._names(one, purse, came))
            money["dues"].append(
                self._due(
                    one.amount,
                    one.due,
                    one.what,
                    "file",
                    ref=one.ref,
                    file=file,
                    counted=one.counted,
                )
            )
            added[purse.lead.id] += one.amount
            count += 1
        for lead_id, purse in purses.items():
            did = "added" if added[lead_id] else "changed"
            self._line(
                purse.lead, did, uuid5(command_id, str(lead_id)), added[lead_id] or purse.left
            )
            purse.save()
            await self._settle(purse, uuid5(command_id, f"{lead_id}:task"))
        await self.db.flush()
        return ListDone(
            file_id=command_id,
            people=len([one for one in added.values() if one]),
            added=count,
            changed=sum(changed.values()),
            rupees=sum(added.values()),
        )

    async def undo_list(self, file_id: UUID, command: Once) -> ListDone:
        """Takes a list back within two days: every entry it made that no money came in for,
        and every amount it changed that nobody touched since."""
        self.desk._require_manager()
        # Also of who is in the Bin, or was merged with one: restored, they would owe it again.
        query = select(Lead).where(Lead.tenant_id == self.desk.tenant_id, has_money())
        named = [
            lead
            for lead in (await self.db.scalars(query.order_by(Lead.id))).all()
            if any(str(file_id) in _files(due) for due in read(lead.payload)["dues"])
        ]
        if not named:
            raise DeskError(404, "That list isn't here.")
        kept = {one.id: one for one in [await self.desk._live(lead) for lead in named]}
        await self.desk.hold({*kept, *(lead.id for lead in named)})
        off = rupees_off = people = restored = 0
        for one in kept.values():
            purse = await self.whole(one, lock=True)
            mine = mended = 0
            for _, money in (*purse.homes, *purse.aside):
                got = paid_on(money)
                for due in money["dues"]:
                    was = due.get("was") or {}
                    if was.get("file") == str(file_id):
                        if (
                            datetime.fromisoformat(was["at"]) >= self.now - UNDO_LIST
                            and was["now"] == [due["amount"], due.get("due")]
                            and was["amount"] >= got[due["id"]]
                        ):
                            due["amount"], due["due"] = was["amount"], was["due"]
                            due["said"] = was["said"]
                            mended += 1
                        due.pop("was")
                    if (due.get("file") or {}).get("id") != str(file_id) or due.get("off_at"):
                        continue
                    if datetime.fromisoformat(due["at"]) < self.now - UNDO_LIST:
                        raise DeskError(
                            409, "That list is over two days old: take entries off singly."
                        )
                    if got[due["id"]]:
                        continue
                    due["off_at"] = self.now.isoformat()
                    due["off_by"] = str(self.desk.viewer.person_id)
                    # A list put in again later is a new one, not one taken off by hand.
                    due["file_off"] = True
                    mine += due["amount"]
                    off += 1
            if mine or mended:
                people += 1
                rupees_off += mine
                restored += mended
                self._line(
                    purse.lead,
                    "removed" if mine else "changed",
                    uuid5(command.command_id, str(purse.lead.id)),
                    mine or purse.left,
                )
                purse.save()
                Purse(purse.lead, purse.aside).save()
                if not self._gone(purse.lead):
                    await self._settle(purse, uuid5(command.command_id, f"{purse.lead.id}:task"))
        await self.db.flush()
        return ListDone(
            file_id=file_id, people=people, added=off, changed=restored, rupees=rupees_off
        )
