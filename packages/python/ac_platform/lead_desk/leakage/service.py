"""The revenue leakage report as the desk answers it.

One organisation's leads are read once, then judged and counted away from the event loop.
The leads behind a number come from the same reading by the same rules, so every count opens
exactly the leads it counts.

A request signs in anew for every short look at the database and lets go of it in between.
While leads are judged, or while it waits for a reading somebody else began, it holds neither
a connection nor the locks of the person's sign-in. What it tells at the end it tells only to
somebody who is still allowed to see it."""

from __future__ import annotations

import asyncio
from collections import Counter
from collections.abc import AsyncIterator, Callable, Iterable, Sequence
from contextlib import AbstractAsyncContextManager, AsyncExitStack, asynccontextmanager
from dataclasses import dataclass, field, replace
from datetime import date, datetime, timedelta
from itertools import count
from typing import TYPE_CHECKING, Any, Final, Literal
from uuid import UUID
from weakref import WeakValueDictionary

from sqlalchemy import select, text

from ac_platform.identity.person_photos import photo_urls
from ac_platform.lead_desk import allocation
from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.leakage import clock, engine, read
from ac_platform.lead_desk.leakage import contracts as view
from ac_platform.lead_desk.leakage.facts import LeadPath, Rules
from ac_platform.lead_desk.leakage.judge import CONCERNS, REASONS
from ac_platform.lead_desk.models import Lead
from ac_platform.tenancy.models import Membership

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

Group = Literal["affected", "compared", "now"]
# Signs the person in for one short look at the database; called again for the next one.
SignIn = Callable[[], "AbstractAsyncContextManager[LeadDesk]"]

# Seconds one answer may take with all its waiting. The web stops listening after 15
# (reports/report-read.ts) and asks again.
BUDGET: Final = 12.0
PAGE: Final = 40
LONGEST_DAYS: Final = 400
# Courses and sources offered as a filter: people type many more than anybody would pick from.
CHOICES: Final = 100
KEPT_FOR: Final = timedelta(seconds=60)
# Of all companies together; the one just read is always kept.
KEPT_LEADS: Final = 20_000
# A wait of these counts from the enquiry, or from the next opening time.
FROM_THE_START: Final[frozenset[str]] = frozenset({"unassigned", "never_called", "late_first_call"})
KEYS: Final[dict[Group, frozenset[str]]] = {
    "affected": frozenset(
        {*REASONS, "lead_quality", *(f"objection_{concern}" for concern in CONCERNS)}
    ),
    "compared": frozenset(REASONS),
    "now": frozenset({*engine.NOW_KEYS, "recovery", engine.WON_BACK}),
}


@dataclass(frozen=True, slots=True)
class Asked:
    """What the address asks for."""

    period: view.PeriodKey = "quarter"
    start: date | None = None
    end: date | None = None
    person: UUID | None = None
    course: str | None = None
    source: str | None = None


async def report(sign_in: SignIn, asked: Asked) -> view.LeakageReport:
    """What goes wrong with this company's leads and what it could earn more, in one period
    and for everybody, one person, one course or one source."""
    async with sign_in() as desk:
        asked = await _checked(desk, asked)
        look = await _look(desk)
    found = await _worked(sign_in, look, asked)
    async with _again(sign_in, look) as desk:
        people = await _people(desk, found.loaded.names, found.loaded.names)
        can_manage = desk.viewer.can_manage
    return await asyncio.to_thread(_report, found, people, can_manage)


def _report(
    found: _Kept, people: tuple[view.LeakagePerson, ...], can_manage: bool
) -> view.LeakageReport:
    asked, span = found.asked, found.worked.span
    # As many as the report opens with: only the leads of the time that was asked for.
    real = [
        path
        for path in found.loaded.paths
        if path.valid and span.start <= path.arrived_at < span.end
    ]
    filters = view.LeakageFilters(
        people=people,
        courses=_choices((path.course for path in real), asked.course),
        sources=_choices((path.source for path in real), asked.source),
        person_id=asked.person,
        course=asked.course,
        source=asked.source,
    )
    return engine.report(found.worked, filters, can_manage=can_manage)


async def leads(
    sign_in: SignIn, asked: Asked, *, key: str, group: Group = "affected", after: int = 0
) -> view.LeakageLeads:
    """The leads behind one number, with what happened to each and how it ended: those that
    count under it first, the newest first; the longest waiting first for those that wait
    now, the latest sale first for those won back."""
    async with sign_in() as desk:
        asked = await _checked(desk, asked)
        if key not in KEYS[group]:
            raise DeskError(422, "Pick one of the report's reasons.")
        if after < 0:
            raise DeskError(422, "Open this list again.")
        this = (desk.viewer.person_id, asked, group, key)
        goes_on = after > 0 and _told_from_kept(desk.tenant_id, this)
        look = await _look(desk, goes_on=goes_on)
    kept = await _worked(sign_in, look, asked)
    found = await asyncio.to_thread(_evidence, kept.worked, key, group)
    page = found[after : after + PAGE]
    async with _again(sign_in, look) as desk:
        names = await _lead_names(desk, [path.lead_id for path, _ in page])
        if goes_on:
            page = await _still_said(desk, page, key)
        rows = tuple(
            _row(path, case, key, kept.loaded.rules, names[path.lead_id])
            for path, case in page
            if path.lead_id in names
        )
        people = await _people(desk, kept.loaded.names, {row.person_id for row in rows})
    kept.reading.told.add(this)
    return view.LeakageLeads(
        key=key,
        total=len(found),
        leads=rows,
        people=people,
        next=after + PAGE if len(found) > after + PAGE else None,
    )


def _evidence(
    worked: engine.Worked, key: str, group: Group
) -> list[tuple[LeadPath, engine.Case | None]]:
    """Exactly the leads the number counts: a comparison leaves the ones still open out,
    unless its gap counts them."""
    found = engine.evidence(worked, key, group)
    estimate = worked.estimates.get(key)
    gap = estimate.gap if estimate is not None else None
    if group != "compared" or (gap is not None and gap.with_open):
        return found
    return [
        (path, case) for path, case in found if case is None or case.judged.path.result != "open"
    ]


# ----- one reading for the report and its lists -----------------------------------------


_List = tuple[UUID, Asked, Group, str]


@dataclass(frozen=True, slots=True)
class _Look:
    """What a request knows once the person is signed in: who asks, when it came, and what
    had been written by then (``_MARK``, or only ``_RULES`` for a list that goes on)."""

    number: int
    tenant_id: UUID
    person_id: UUID
    at: datetime
    mark: tuple[Any, ...]


@dataclass(frozen=True, slots=True)
class _Reading:
    """One company's leads as they were read, and when that began."""

    number: int
    mark: tuple[Any, ...]
    at: datetime
    loaded: read.Loaded
    # The lists told from it: to whom, and what was asked. They go on from it.
    told: set[_List] = field(default_factory=set)


@dataclass(frozen=True, slots=True)
class _Kept:
    """A reading, and what was worked out from it."""

    reading: _Reading
    asked: Asked
    worked: engine.Worked

    @property
    def loaded(self) -> read.Loaded:
        return self.reading.loaded


_kept: dict[UUID, _Kept] = {}
# Requests and readings in the order they came.
_numbers = count(1)
# A company's lock while its leads are read and judged; None: this worker's one turn to read.
# Each is there for as long as somebody holds it or waits for it.
_locks: WeakValueDictionary[UUID | None, asyncio.Lock] = WeakValueDictionary()
# Readings that have begun: each ends on its own, whoever is still there to hear of it.
_begun: set[asyncio.Task[_Kept]] = set()
# Whether anything was written since: settings, history lines, leads and amounts, and what a
# call said. Words taken back, marked sensitive or erased are gone from the very next look.
_MARK: Final = text("""
    SELECT (SELECT revision FROM lead_desk_settings WHERE tenant_id = :tenant),
        e.lines, e.newest, l.leads, l.newest, o.facts, o.newest,
        (SELECT count(*) FROM lead_desk_deal_amounts WHERE tenant_id = :tenant),
        (SELECT count(*) + count(erased_at)
         FROM call_object_decisions WHERE tenant_id = :tenant),
        (SELECT count(*) FROM conversation_sensitive_segment_marks WHERE tenant_id = :tenant),
        (SELECT count(deleted_at) FROM conversation_recordings WHERE tenant_id = :tenant)
    FROM (SELECT count(*) AS lines, max(created_at) AS newest
          FROM lead_desk_events WHERE tenant_id = :tenant) e,
         (SELECT count(*) AS leads, max(updated_at) AS newest
          FROM lead_desk_leads WHERE tenant_id = :tenant) l,
         (SELECT count(*) + count(erased_at) AS facts, max(created_at) AS newest
          FROM call_objects WHERE tenant_id = :tenant AND type_key = ANY(:kinds)) o
""")
# Its first number alone: for a list that goes on, only the settings must still be the same.
_RULES: Final = text("SELECT (SELECT revision FROM lead_desk_settings WHERE tenant_id = :tenant)")


def _told_from_kept(tenant_id: UUID, this: _List) -> bool:
    kept = _kept.get(tenant_id)
    return kept is not None and this in kept.reading.told


async def _written(desk: LeadDesk) -> tuple[Any, ...]:
    found = await desk.db.execute(_MARK, {"tenant": desk.tenant_id, "kinds": list(read.SAID)})
    return tuple(found.one())


async def _look(desk: LeadDesk, *, goes_on: bool = False) -> _Look:
    number = next(_numbers)
    if goes_on:
        mark = tuple((await desk.db.execute(_RULES, {"tenant": desk.tenant_id})).one())
    else:
        mark = await _written(desk)
    return _Look(number, desk.tenant_id, desk.viewer.person_id, desk.now, mark)


@asynccontextmanager
async def _again(sign_in: SignIn, look: _Look) -> AsyncIterator[LeadDesk]:
    """Signed in once more: the same person, still in this company and still allowed to see
    the team."""
    async with sign_in() as desk:
        desk._require_team_view()
        if (desk.tenant_id, desk.viewer.person_id) != (look.tenant_id, look.person_id):
            raise DeskError(409, "You are in another company now. Open this page again.")
        yield desk


def _good(look: _Look) -> _Kept | None:
    """The company's last reading, where it may answer this request. A number is tapped right
    after it is read, so one reading serves the report and its lists for a minute, as long as
    nothing was written since: they then agree to the last lead. A list that goes on stays
    with the reading its page before came from for that minute, unless the settings changed.
    And whoever waited may have any reading that began after they came: it missed nothing
    they could know of."""
    kept = _kept.get(look.tenant_id)
    if kept is None:
        return None
    reading = kept.reading
    if reading.number > look.number:
        return kept
    # Below zero for whoever came while the reader was signing in once more.
    young = look.at - reading.at < KEPT_FOR
    return kept if young and reading.mark[: len(look.mark)] == look.mark else None


async def _worked(sign_in: SignIn, look: _Look, asked: Asked) -> _Kept:
    """The company's leads, judged. One request reads them; the others of the same company
    wait and take what it found, or one of them reads again if it found nothing. Readings of
    several companies come one after the other; leads that are in hand wait for no other
    company's."""
    kept = _good(look)
    if kept is not None and kept.asked == asked:
        return kept
    async with AsyncExitStack() as held:
        await held.enter_async_context(_lock(look.tenant_id))
        kept = _good(look)
        if kept is not None and kept.asked == asked:
            return kept
        if kept is None:
            await held.enter_async_context(_lock(None))
        reading = kept.reading if kept is not None else None
        # What has begun also ends when this request's time is up, or when nobody waits for
        # it any more: who reads next has waited longest, and a reading thrown away would
        # only begin again for the next one. The others find it, and only then does the next
        # reading begin.
        work = asyncio.create_task(_read_and_judge(held.pop_all(), sign_in, look, reading, asked))
    _begun.add(work)
    work.add_done_callback(_begun.discard)
    return await asyncio.shield(work)


def _lock(whose: UUID | None) -> asyncio.Lock:
    lock = _locks.get(whose)
    if lock is None:
        lock = _locks[whose] = asyncio.Lock()
    return lock


async def _read(sign_in: SignIn, look: _Look) -> _Reading:
    number = next(_numbers)
    async with _again(sign_in, look) as desk:
        # What had been written before the leads are read, never after: at worst they are
        # read once more than needed.
        mark = await _written(desk)
        return _Reading(number, mark, desk.now, await read.load(desk, desk.now))


async def _read_and_judge(
    held: AsyncExitStack[bool | None],
    sign_in: SignIn,
    look: _Look,
    reading: _Reading | None,
    asked: Asked,
) -> _Kept:
    async with held:
        if reading is None:
            # A time of its own, from here on.
            async with asyncio.timeout(BUDGET):
                reading = await _read(sign_in, look)
        worked = await asyncio.to_thread(_work, reading.loaded, asked, reading.at)
        kept = _Kept(reading, asked, worked)
        _keep(look.tenant_id, kept)
        return kept


def _keep(tenant_id: UUID, kept: _Kept) -> None:
    _kept.pop(tenant_id, None)
    _kept[tenant_id] = kept
    while len(_kept) > 1 and sum(len(one.loaded.paths) for one in _kept.values()) > KEPT_LEADS:
        forget(next(iter(_kept)))
    # By its number: the timer itself must not hold on to the leads.
    asyncio.get_running_loop().call_later(
        KEPT_FOR.total_seconds(), _let_go, tenant_id, kept.reading.number
    )


def _let_go(tenant_id: UUID, number: int) -> None:
    kept = _kept.get(tenant_id)
    if kept is not None and kept.reading.number == number:
        forget(tenant_id)


def forget(tenant_id: UUID) -> None:
    _kept.pop(tenant_id, None)


# ----- what was asked -------------------------------------------------------------------


async def _checked(desk: LeadDesk, asked: Asked) -> Asked:
    desk._require_team_view()
    if asked.period != "custom":
        asked = replace(asked, start=None, end=None)
    elif asked.start is None or asked.end is None:
        raise DeskError(422, "Pick a start and an end date.")
    elif asked.end < asked.start or (asked.end - asked.start).days >= LONGEST_DAYS:
        raise DeskError(422, f"Pick up to {LONGEST_DAYS} days, ending after they start.")
    elif asked.start > desk.now.astimezone(work_hours.IST).date():
        raise DeskError(422, "Pick days up to today.")
    if asked.person is not None and not await _is_ours(desk, asked.person):
        raise DeskError(404, "This person isn't in your organisation.")
    return asked


async def _is_ours(desk: LeadDesk, person_id: UUID) -> bool:
    """Somebody of this organisation, also after they left: their leads are still here."""
    found = await desk.db.scalar(
        select(Membership.person_id)
        .where(Membership.tenant_id == desk.tenant_id, Membership.person_id == person_id)
        .limit(1)
    )
    return found is not None


def _work(loaded: read.Loaded, asked: Asked, now: datetime) -> engine.Worked:
    return engine.work(
        only(loaded.paths, asked.course, asked.source),
        loaded.rules,
        now,
        key=asked.period,
        start=asked.start,
        end=asked.end,
        person=asked.person,
    )


def only(paths: Sequence[LeadPath], course: str | None, source: str | None) -> Sequence[LeadPath]:
    """One course's or one source's leads; a course by its cleaned words, however typed."""
    if course:
        wanted = allocation.key(course)
        same = {
            name
            for name in {path.course for path in paths}
            if name is not None and allocation.key(name) == wanted
        }
        paths = [path for path in paths if path.course in same]
    if source:
        paths = [path for path in paths if path.source == source]
    return paths


# ----- what is shown --------------------------------------------------------------------


def _choices(found: Iterable[str | None], asked: str | None) -> tuple[view.LeakageChoice, ...]:
    """What to filter by, the most leads first; the one asked for is always among them."""
    counted = Counter(name for name in found if name)
    if asked:
        counted.setdefault(asked, 0)
    ordered = sorted(counted.items(), key=lambda item: (-item[1], item[0]))
    shown = ordered[:CHOICES] + [item for item in ordered[CHOICES:] if item[0] == asked]
    return tuple(view.LeakageChoice(key=name, label=name, leads=leads) for name, leads in shown)


async def _people(
    desk: LeadDesk, names: dict[UUID, str], shown: Iterable[UUID | None]
) -> tuple[view.LeakagePerson, ...]:
    ids = [person for person in set(shown) if person is not None and person in names]
    if not ids:
        return ()
    photos = await photo_urls(desk.db, ids)
    return tuple(
        view.LeakagePerson(person_id=person, name=names[person], photo_url=photos.get(person))
        for person in sorted(ids, key=lambda person: (names[person].casefold(), str(person)))
    )


async def _lead_names(desk: LeadDesk, ids: Sequence[UUID]) -> dict[UUID, str]:
    """The names of these leads; one that was deleted, put in the Bin or merged since the
    list was read opens nowhere any more and has none."""
    rows = await desk.db.execute(
        select(Lead.id, Lead.name).where(
            Lead.tenant_id == desk.tenant_id,
            Lead.id.in_(ids),
            Lead.binned_at.is_(None),
            Lead.merged_into_id.is_(None),
        )
    )
    return dict(rows.tuples().all())


async def _still_said(
    desk: LeadDesk, page: list[tuple[LeadPath, engine.Case | None]], key: str
) -> list[tuple[LeadPath, engine.Case | None]]:
    """A list that goes on comes from an earlier reading. A lead that stands in it for what
    was said in a call stays only while that call says the same: what was taken back, marked
    sensitive, made private or erased since is told no more, nor what followed from it."""
    calls = {
        path.lead_id: finding.heard
        for path, case in page
        if case is not None
        and (finding := case.judged.found.get(key)) is not None
        and finding.heard is not None
    }
    if not calls:
        return page
    said = await read.heard_now(desk, list(calls))
    gone = {lead for lead, heard in calls.items() if heard not in said.get(lead, ())}
    return [(path, case) for path, case in page if path.lead_id not in gone]


def _row(
    path: LeadPath, case: engine.Case | None, key: str, rules: Rules, name: str
) -> view.LeakageLead:
    finding = case.judged.found.get(key) if case is not None else None
    heard = finding.heard if finding is not None else None
    concern = finding.concern if finding is not None else None
    person = path.owner
    if finding is not None:
        # Who had it when it went wrong (None: nobody), or whoever did well here.
        person = finding.person if finding.hit else finding.person or path.owner
    return view.LeakageLead(
        lead_id=path.lead_id,
        name=name,
        course=path.course,
        source=path.source,
        arrived_at=path.arrived_at,
        counts_from=(
            clock.deadline(rules.hours, path.filed_at, 0) if key in FROM_THE_START else None
        ),
        person_id=person,
        at=finding.at if finding is not None else None,
        figure=finding.figure if finding is not None else None,
        counted=case is not None and case.counts(key),
        result=path.result,
        result_at=path.result_at,
        lost_reason=path.lost_reason,
        amount=path.amount,
        submission_id=heard.submission_id if heard is not None else None,
        quote=concern.quote if concern is not None else None,
        start_ms=concern.start_ms if concern is not None else None,
        end_ms=concern.end_ms if concern is not None else None,
    )
