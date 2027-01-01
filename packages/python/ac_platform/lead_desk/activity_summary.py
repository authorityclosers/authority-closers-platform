"""Period activity totals, using the same visibility fences as the activity feed."""

from __future__ import annotations

from datetime import date, datetime, timedelta
from functools import partial
from typing import TYPE_CHECKING, Any, Final, Literal
from uuid import UUID

from pydantic import Field
from sqlalchemy import Date, String, Uuid, and_, case, cast, exists, false, func, or_, select
from sqlalchemy.orm import aliased

from ac_platform.identity.models import Person
from ac_platform.lead_desk.call_marks import NO_CALL, not_mistake
from ac_platform.lead_desk.contracts import Model
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.history import worked
from ac_platform.lead_desk.journey import transitions
from ac_platform.lead_desk.journey.engine import not_undone
from ac_platform.lead_desk.models import Lead, LeadEvent
from ac_platform.tenancy.models import Membership

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

# An event's id as the history writes it.
EVENT_ID: Final = "^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$"


class ActivityCounts(Model):
    calls: int = 0
    conversations: int = 0
    notes: int = 0
    moves: int = 0
    work: int = 0


class ActivityDaily(ActivityCounts):
    day: date


class PersonActivity(Model):
    id: UUID | None
    name: str
    current: ActivityCounts
    previous: ActivityCounts
    daily: tuple[ActivityDaily, ...]


class ActivitySummary(Model):
    schema_: Literal["lead-desk/1"] = Field("lead-desk/1", alias="schema")
    days: int
    timezone: str
    now: datetime
    start: date
    prior: date
    today: date
    current: ActivityCounts
    previous: ActivityCounts
    people: tuple[PersonActivity, ...]


def activity_window(
    desk: LeadDesk, after: datetime, upto: datetime, *, person: UUID | None, team: bool
) -> list[Any]:
    """Shared feed/summary fences, applied before any grouping or pagination.

    Privacy is the newest append-only marker, even when changed after the period.
    Undo markers and attachment parents can also be outside the requested period.
    Tenant-leading event indexes bound each subquery; no event bodies leave SQL.
    """
    from ac_platform.lead_desk.store import PRIVATE_CALL, TEAM_KINDS, UNDO_OF, WORK_KINDS

    if team and not desk.viewer.can_see_team:
        raise DeskError(403, "Your role sees your own work only.")
    who = person or desk.viewer.person_id
    if who != desk.viewer.person_id and not desk.viewer.can_see_team:
        raise DeskError(403, "Only owners and admins see someone else's work.")
    markers = LeadEvent.__table__.alias("activity_markers")
    private_key = markers.c.data[PRIVATE_CALL].as_string()
    privacy = (
        select(
            private_key.label("call_id"), markers.c.data["private"].as_boolean().label("private")
        )
        .where(
            markers.c.tenant_id == desk.tenant_id,
            markers.c.kind == "edited",
            markers.c.created_at >= after,
            private_key.is_not(None),
        )
        .distinct(private_key)
        .order_by(private_key, markers.c.created_at.desc(), markers.c.id.desc())
        .subquery()
    )
    undone = select(markers.c.data[UNDO_OF].as_string()).where(
        markers.c.tenant_id == desk.tenant_id,
        markers.c.kind == "edited",
        markers.c.data[UNDO_OF].as_string().is_not(None),
    )
    parent = LeadEvent.__table__.alias("activity_parent")
    # The call a recording belongs to, as an id: its own index finds it at once. Compared
    # as text, each recording read the company's whole history to find its one call.
    named = LeadEvent.data["for_call"].as_string()
    recorded_call = case((named.op("~")(EVENT_ID), cast(named, Uuid)), else_=None)
    return [
        LeadEvent.tenant_id == desk.tenant_id,
        *(() if team and person is None else (LeadEvent.actor_person_id == who,)),
        LeadEvent.kind.in_(TEAM_KINDS if team else WORK_KINDS),
        LeadEvent.created_at >= after,
        LeadEvent.created_at < upto,
        or_(
            LeadEvent.kind != "stage",
            func.coalesce(LeadEvent.data["source"].as_string(), "").not_in(
                tuple(transitions.BOOKKEEPING)
            ),
        ),
        desk._seen(),
        # Bringing in old leads as history is nobody's activity (2 Nov 2026).
        worked(),
        or_(
            LeadEvent.actor_person_id == desk.viewer.person_id,
            cast(LeadEvent.id, String).not_in(
                select(privacy.c.call_id).where(privacy.c.private.is_(True))
            ),
        ),
        cast(LeadEvent.id, String).not_in(undone),
        # A call made by mistake is nobody's work, its own seller's too.
        not_mistake(),
        ~and_(
            LeadEvent.kind == "call",
            named.is_not(None),
            select(parent.c.id)
            .where(parent.c.tenant_id == LeadEvent.tenant_id, parent.c.id == recorded_call)
            .exists(),
        ),
    ]


def _marked(desk: LeadDesk, after: datetime, beside: Any, key: str, *that: Any) -> Any:
    """A later line (``beside``, the history under another name) names this call under
    ``key``, and says ``that``. It always comes after its call, so the lines since
    ``after`` cover the calls since then."""
    call_id = beside.c.data[key].as_string()
    return cast(LeadEvent.id, String).in_(
        select(call_id).where(
            beside.c.tenant_id == desk.tenant_id,
            beside.c.kind == "edited",
            beside.c.created_at >= after,
            call_id.is_not(None),
            *that,
        )
    )


def button_dial(event: Any = LeadEvent) -> Any:
    """``store.is_dial`` in SQL: the Call button's own row, by its flag or its older shape."""
    data = event.data
    nothing = ("", "false")
    return or_(
        data["estimated"].as_boolean().is_(True),
        and_(
            data["via"].as_string().is_(None),
            data["direction"].as_string().is_(None),
            data["simulated"].as_boolean().is_(False),
            func.coalesce(data["submission_id"].as_string(), "").in_(nothing),
            func.coalesce(data["recording"].as_string(), "").in_(nothing),
        ),
    )


async def never_placed(desk: LeadDesk, after: datetime, *, who: UUID | None) -> Any:
    """No call at all, in SQL: a Call-button dial that its phone's own call history, read
    after it, never showed (``store.dial_placed``), or a call its seller says they didn't
    make (``call_marks.NO_CALL``). No number counts it and no list shows it. ``who``: that
    person's alone; None for the whole team's."""
    from ac_platform.lead_desk.call_evidence import EVIDENCE
    from ac_platform.lead_desk.store import DIAL_ANSWER, DIAL_MATCH, PRIVATE_CALL, TIMED_CALL

    marks = LeadEvent.__table__.alias("no_call_marks")
    marked = marks.c.data[PRIVATE_CALL].as_string()
    newest = (
        select(
            marked.label("call_id"),
            marks.c.data["private"].as_boolean().label("taken_out"),
            marks.c.data["reason"].as_string().label("reason"),
        )
        .where(
            marks.c.tenant_id == desk.tenant_id,
            marks.c.kind == "edited",
            marks.c.created_at >= after,
            marked.is_not(None),
        )
        .distinct(marked)
        .order_by(marked, marks.c.created_at.desc(), marks.c.id.desc())
        .subquery()
    )
    no_call = cast(LeadEvent.id, String).in_(
        select(newest.c.call_id).where(
            newest.c.taken_out.is_(True), newest.c.reason.in_(sorted(NO_CALL))
        )
    )
    read_since = [
        and_(LeadEvent.actor_person_id == person, LeadEvent.created_at < at - DIAL_MATCH)
        for person, at in (await desk._phones_synced()).items()
        if who is None or person == who
    ]
    beside = LeadEvent.__table__.alias("placed_evidence")
    said = beside.c.data
    shown = or_(
        func.coalesce(LeadEvent.data["confirmation"].as_string(), "") == "call_log",
        _marked(desk, after, beside, TIMED_CALL, said["duration_seconds"].as_string().is_not(None)),
        _marked(desk, after, beside, EVIDENCE, said["confirmation"].as_string() == "call_log"),
    )
    answer = aliased(LeadEvent, name="placed_answer")
    talked = exists().where(
        answer.tenant_id == LeadEvent.tenant_id,
        answer.lead_id == LeadEvent.lead_id,
        answer.actor_person_id == LeadEvent.actor_person_id,
        answer.kind == "result",
        answer.created_at >= LeadEvent.created_at - DIAL_MATCH,
        answer.created_at <= LeadEvent.created_at + DIAL_ANSWER,
        answer.data["connected"].as_boolean().is_(True),
        not_undone(answer),
    )
    backed_out = and_(button_dial(), or_(*read_since), ~shown, ~talked) if read_since else false()
    # A line with no person behind it compares with nobody's phone: it stays.
    return func.coalesce(and_(LeadEvent.kind == "call", or_(no_call, backed_out)), false())


def connected_call(desk: LeadDesk, after: datetime) -> Any:
    """Connected, by the one rule every screen counts with (``store.call_answered``), in SQL:
    talk seconds the phone measured, the phone's log said so, or a recording. A dial's time
    away is no talk time, and a call its recording showed as nobody there is not connected.

    What came in later stands beside the call as a marker (``call_evidence``)."""
    from ac_platform.lead_desk.call_evidence import EVIDENCE, MANUAL, OUTCOME
    from ac_platform.lead_desk.store import TIMED_CALL

    data = LeadEvent.data
    beside = LeadEvent.__table__.alias("activity_evidence")
    marked = partial(_marked, desk, after, beside)
    talk = beside.c.data["duration_seconds"].as_integer() > 0
    said = beside.c.data["connected"].as_boolean().is_(True)
    recorded = func.coalesce(data["submission_id"].as_string(), "").not_in(("", "false"))
    return and_(
        ~marked(OUTCOME),
        or_(
            data["connected"].as_boolean().is_(True),
            recorded,
            and_(~button_dial(), data["duration_seconds"].as_integer() > 0),
            marked(TIMED_CALL, talk),
            marked(EVIDENCE, or_(talk, said)),
            and_(data["confirmation"].as_string() == "not_confirmed", marked(MANUAL, said)),
        ),
    )


async def summarize(
    desk: LeadDesk, *, days: int = 30, team: bool = False, person: UUID | None = None
) -> ActivitySummary:
    from ac_platform.lead_desk.store import IST, NOT_OUT, person_name

    if not 1 <= days <= 90:
        raise DeskError(422, "Choose between 1 and 90 days.")
    today = desk.now.astimezone(IST).date()
    start = today - timedelta(days=days - 1)
    prior = start - timedelta(days=days)
    after = desk._day_start() - timedelta(days=days * 2 - 1)
    # Match Analytics' previous <= now fence (the feed allows a minute of clock skew).
    window = activity_window(
        desk, after, desk.now + timedelta(microseconds=1), person=person, team=team
    )
    # A dial never placed is no call, as on Home (store.dial_placed).
    alone = None if team and person is None else person or desk.viewer.person_id
    window.append(~await never_placed(desk, after, who=alone))
    local_day = cast(func.timezone(str(IST), LeadEvent.created_at), Date)
    # Calls out only, as Home's Attempted and Seat use count them (store.call_out): a call
    # in, missed, rejected or blocked is no call made (Dipak's honest numbers; ux-audit N8,
    # 8 Nov 2026: Rohan Patil 346 calls here, 316 in Seat use, the 30 his phone's calls in).
    call_out = and_(
        LeadEvent.kind == "call",
        func.coalesce(LeadEvent.data["direction"].as_string(), "").not_in(sorted(NOT_OUT)),
    )
    connected = connected_call(desk, after)
    rows = (
        await desk.db.execute(
            select(
                LeadEvent.actor_person_id,
                local_day,
                func.count().filter(call_out),
                func.count().filter(and_(call_out, connected)),
                func.count().filter(LeadEvent.kind == "note"),
                func.count().filter(LeadEvent.kind == "stage"),
                func.count(),
            )
            .join(Lead, and_(Lead.id == LeadEvent.lead_id, Lead.tenant_id == LeadEvent.tenant_id))
            # Work on a test lead is no one's activity in the numbers (owner, 17 Nov 2026).
            .where(*window, LeadEvent.kind != "captured", *await desk._counted_leads())
            .group_by(LeadEvent.actor_person_id, local_day)
        )
    ).all()
    actors = {row[0] for row in rows if row[0] is not None}
    who = person or desk.viewer.person_id
    directory = and_(
        Membership.tenant_id == desk.tenant_id,
        Membership.status == "active",
        Membership.ended_at.is_(None),
        Membership.role != "processing",
        *(() if team and person is None else (Membership.person_id == who,)),
    )
    names = dict(
        (
            person.id,
            person_name(person),
        )
        for person in (
            await desk.db.scalars(
                select(Person)
                .outerjoin(Membership, and_(Membership.person_id == Person.id, directory))
                .where(or_(Membership.person_id.is_not(None), Person.id.in_(actors)))
            )
        ).all()
    )
    # Only grouped actor/day counts are materialized, never the raw event history.
    keys = ("calls", "conversations", "notes", "moves", "work")
    daily_counts: dict[UUID | None, dict[date, dict[str, int]]] = {actor: {} for actor in names}
    for actor, day, *grouped_counts in rows:
        daily_counts.setdefault(actor, {})[day] = {
            key: int(value) for key, value in zip(keys, grouped_counts, strict=True)
        }
    current, previous = dict.fromkeys(keys, 0), dict.fromkeys(keys, 0)
    people: list[PersonActivity] = []
    for actor, daily in daily_counts.items():
        member_current, member_previous = dict.fromkeys(keys, 0), dict.fromkeys(keys, 0)
        for day, counts in daily.items():
            period = member_current if day >= start else member_previous
            total = current if day >= start else previous
            for key, value in counts.items():
                period[key] += value
                total[key] += value
        people.append(
            PersonActivity(
                id=actor,
                # Rules and imports have no person; a removed member has no name now.
                name=names.get(actor, "Former member") if actor else "Automatic updates",
                current=ActivityCounts(**member_current),
                previous=ActivityCounts(**member_previous),
                daily=tuple(
                    ActivityDaily(day=day, **daily.get(day, {}))
                    for day in (prior + timedelta(days=i) for i in range(days * 2))
                ),
            )
        )
    return ActivitySummary(
        days=days,
        timezone=str(IST),
        now=desk.now,
        start=start,
        prior=prior,
        today=today,
        current=ActivityCounts(**current),
        previous=ActivityCounts(**previous),
        people=tuple(people),
    )
