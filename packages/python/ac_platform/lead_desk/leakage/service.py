"""The revenue leakage report as the desk answers it.

One organisation's leads are read once, then judged and counted away from the event loop.
The leads behind a number come from the same reading by the same rules, so every count opens
exactly the leads it counts."""

from __future__ import annotations

import asyncio
from collections import Counter
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta
from itertools import count
from typing import TYPE_CHECKING, Any, Final, Literal
from uuid import UUID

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


async def report(desk: LeadDesk, asked: Asked) -> view.LeakageReport:
    """What goes wrong with this company's leads and what it could earn more, in one period
    and for everybody, one person, one course or one source."""
    asked = await _checked(desk, asked)
    found = await _worked(desk, asked)
    people = await _people(desk, found.loaded.names, found.loaded.names)
    return await asyncio.to_thread(_report, found, people, desk.viewer.can_manage)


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
    desk: LeadDesk, asked: Asked, *, key: str, group: Group = "affected", after: int = 0
) -> view.LeakageLeads:
    """The leads behind one number, with what happened to each and how it ended: those that
    count under it first, the newest first; the longest waiting first for those that wait
    now, the latest sale first for those won back."""
    asked = await _checked(desk, asked)
    if key not in KEYS[group]:
        raise DeskError(422, "Pick one of the report's reasons.")
    if after < 0:
        raise DeskError(422, "Open this list again.")
    kept = await _worked(desk, asked)
    found = await asyncio.to_thread(_evidence, kept.worked, key, group)
    page = found[after : after + PAGE]
    names = await _lead_names(desk, [path.lead_id for path, _ in page])
    rows = tuple(
        _row(path, case, key, kept.loaded.rules, names[path.lead_id])
        for path, case in page
        if path.lead_id in names
    )
    return view.LeakageLeads(
        key=key,
        total=len(found),
        leads=rows,
        people=await _people(desk, kept.loaded.names, {row.person_id for row in rows}),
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


@dataclass(frozen=True, slots=True)
class _Kept:
    """One company's leads as they were read, and what was worked out from them."""

    number: int
    mark: tuple[Any, ...]
    at: datetime
    asked: Asked
    loaded: read.Loaded
    worked: engine.Worked


_kept: dict[UUID, _Kept] = {}
_numbers = count()
# Whether anything was written since: settings, history lines, leads and amounts, and what a
# call said.
# Words taken back, marked sensitive or erased are gone from the very next look.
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


async def _worked(desk: LeadDesk, asked: Asked) -> _Kept:
    """The company's leads, judged. A number is tapped right after it is read and a list goes
    on page by page, so one reading serves them for a minute, as long as nothing was written
    since: they then agree to the last lead."""
    written = await desk.db.execute(_MARK, {"tenant": desk.tenant_id, "kinds": list(read.SAID)})
    mark = tuple(written.one())
    kept = _kept.get(desk.tenant_id)
    if kept is not None and kept.mark == mark and timedelta(0) <= desk.now - kept.at < KEPT_FOR:
        if kept.asked == asked:
            return kept
        at, loaded = kept.at, kept.loaded
    else:
        at, loaded = desk.now, await read.load(desk, desk.now)
    worked = await asyncio.to_thread(_work, loaded, asked, at)
    kept = _Kept(next(_numbers), mark, at, asked, loaded, worked)
    _kept.pop(desk.tenant_id, None)
    _kept[desk.tenant_id] = kept
    while len(_kept) > 1 and sum(len(one.loaded.paths) for one in _kept.values()) > KEPT_LEADS:
        forget(next(iter(_kept)))
    # By its number: the timer itself must not hold on to the leads.
    asyncio.get_running_loop().call_later(
        KEPT_FOR.total_seconds(), _let_go, desk.tenant_id, kept.number
    )
    return kept


def _let_go(tenant_id: UUID, number: int) -> None:
    kept = _kept.get(tenant_id)
    if kept is not None and kept.number == number:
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
    rows = await desk.db.execute(
        select(Lead.id, Lead.name).where(Lead.tenant_id == desk.tenant_id, Lead.id.in_(ids))
    )
    return dict(rows.tuples().all())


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
