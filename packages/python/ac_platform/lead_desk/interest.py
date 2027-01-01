"""A letter is not interest (26 Dec 2026). Who counts as Interested, for every number and
list that says so.

A company may have a stage that names its own act: Offer sent, Quote shared. Standing there
is interest when the person asked for it. It is none when a program put a thousand people
there because a letter went out. So a lead is Interested when its stage says so, unless all
of these hold:

- the stage it stands in names our own act (``our_act``);
- an API, an app or an import put it there;
- nothing has come from them: no reply, no message or email in, no call they answered, no
  click to pay (a STOP is an answer, not interest);
- nobody marked it: a person's own move counts, one lead at a time or many together, and so
  does any move to a stage that says more than our letter.

Such a lead is "contacted, no reply yet". Nothing is stored and no history is rewritten: it
is worked out each time a number is counted, so a reply makes the lead Interested by itself.
Moves in the history are held to the same test, and once a reply comes a move counts on the
day it was made. Reads only: nothing here writes.

For numbers over all leads the answer is asked in one question (``_only_written_to``) and kept
in memory, by company. It is used again only while the database says that no row it was read
from came, went or changed since (``_stand``), so it is never older than the question."""

from __future__ import annotations

import re
from collections import OrderedDict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final, NamedTuple
from uuid import UUID

from sqlalchemy import (
    ARRAY,
    BigInteger,
    String,
    Uuid,
    and_,
    bindparam,
    case,
    cast,
    column,
    exists,
    false,
    func,
    literal,
    literal_column,
    null,
    or_,
    select,
    true,
    union_all,
)
from sqlalchemy.dialects.postgresql import aggregate_order_by
from sqlalchemy.orm import aliased

from ac_platform.lead_desk.call_marks import not_mistake
from ac_platform.lead_desk.email.models import EmailMessage
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.lead_desk.journey import transitions
from ac_platform.lead_desk.journey.engine import not_undone
from ac_platform.lead_desk.models import (
    Lead,
    LeadEvent,
    LeadJourneyVersion,
    LeadSocialMessage,
    LeadTouch,
    LeadTouchReply,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.vocabulary import OPEN_STAGES

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

    from ac_platform.lead_desk.store import LeadDesk

# Said in the stage's own words: what we did, not what they did.
_OUR_WORDS: Final = re.compile(r"\b(?:sent|mailed|e-?mailed|shared|bheja)\b|पाठव|भेज", re.IGNORECASE)
# Stages that mean something of theirs whatever else their name says.
_THEIRS: Final = frozenset({"application", "appointment_booked", "appointment_done", "negotiation"})
# One event of a lead's history that says a reply or a click reached the company elsewhere.
SIGNAL: Final = "signal"
PAY_CLICK: Final = "pay_click"
# A STOP and the line that notes it are written together.
_TOGETHER: Final = timedelta(minutes=1)
_STOP_WORDS: Final = ("stop", "unsubscribe", "stop promotions", "band karo", "बंद करो", "थांबवा")
_NOT_SENT: Final = ("failed", "expired", "queued")


def our_act(journey: journeys.Journey) -> tuple[str, ...]:
    """The keys of the stages of interest that name our own act: an offer or a letter sent."""
    return tuple(
        stage.key
        for stage in journey.stages
        if stage.kind == "interested"
        and stage.milestone not in _THEIRS
        and (
            stage.milestone == "proposal"
            or (stage.milestone != "qualified" and _OUR_WORDS.search(stage.label) is not None)
        )
    )


class Interest(NamedTuple):
    """One company's rule as SQL. With no stage of our own act each part is what it was
    before: the stage alone decides."""

    # On Lead: in a stage of interest because of a letter alone.
    sent_only: Any
    # On Lead: Interested, for a number or a list that says so.
    interested: Any
    # On LeadEvent: this move into interest counts (true of every other move). Asked of a few
    # leads (``rule``, ``of`` without ``written_to``) the line is joined to its Lead. Asked of
    # all, those that don't count are one list made once, however the line is joined.
    move_counts: Any
    # The same, read off the line itself: for a query on the history alone.
    line_counts: Any
    # On Lead: nothing has come from them and no person marked them.
    unheard: Any = false()
    # On Lead: nothing has come from them, where one list of who did suits better than a
    # look-up for each lead.
    silent: Any = None
    # The stages that name our act, by list.
    acts: Mapping[str, frozenset[str]] = {}

    @property
    def plain(self) -> bool:
        """No stage here names our act, so nothing differs from the stage."""
        return self.sent_only is NOTHING

    @property
    def quiet(self) -> Any:
        """On Lead: contacted in any way, open, and nothing has come from them (the filter)."""
        return and_(
            Lead.stage.in_(OPEN_STAGES),
            or_(self.sent_only, _contacted()),
            and_(*(~sign for sign in _signs())) if self.silent is None else self.silent,
        )

    @property
    def not_a_letter(self) -> Any:
        """On Lead: not one of those only written to; nothing to say where no stage names
        our act."""
        return true() if self.plain else ~self.sent_only

    def stage(self) -> Any:
        """Lead.stage as the numbers read it: a letter alone is a follow-up."""
        if self.plain:
            return Lead.stage
        return case((self.sent_only, "follow_up"), else_=Lead.stage).label("counts_as")


NOTHING: Final = false()


def by_app(event: Any = LeadEvent) -> Any:
    """SQL for a move an API key, a connected app or an import made."""
    return or_(
        event.data["by_app"].as_string().is_not(None),
        func.coalesce(event.data["source"].as_string(), "") == "import",
    )


def by_app_line(data: Mapping[str, Any]) -> bool:
    """``by_app`` for one history line that was read already."""
    return data.get("by_app") is not None or data.get("source") == "import"


def _moves(event: Any) -> tuple[Any, ...]:
    """This lead's own moves: never the stage list's, a merge's or a change of list."""
    return (
        event.tenant_id == Lead.tenant_id,
        event.lead_id == Lead.id,
        event.kind.in_(("stage", "result")),
        event.data["from_pipeline"].as_string().is_(None),
        func.coalesce(event.data["source"].as_string(), "").not_in(sorted(transitions.BOOKKEEPING)),
        not_undone(event),
    )


def _put_by_app() -> Any:
    """The newest move into interest was an app's, not a person's."""
    move = aliased(LeadEvent, name="interest_move")
    newest = (
        select(by_app(move))
        .where(*_moves(move), move.data["stage"].as_string() == "interested")
        .order_by(move.created_at.desc(), move.id.desc())
        .limit(1)
        .correlate(Lead)
        .scalar_subquery()
    )
    return func.coalesce(newest, false())


def _list_of(event: Any) -> Any:
    """The list the line's lead is on, looked up by the lead's own key and nothing else: a
    query on the history needs no join for it."""
    lead = aliased(Lead, name="interest_lead")
    return (
        select(lead.pipeline_key).where(lead.id == event.lead_id).correlate(event).scalar_subquery()
    )


def _letter(
    event: Any, ours: Sequence[tuple[str, tuple[str, ...]]], on_list: Any = Lead.pipeline_key
) -> Any:
    """This move into interest was an app's or an import's, to a stage that names our act. A
    line that says no stage is no letter; one that names no list means ``on_list``."""
    into = or_(
        *(
            and_(
                func.coalesce(event.data["pipeline"].as_string(), on_list, journeys.MAIN_PIPELINE)
                == key,
                event.data["step"].as_string().in_(acts),
            )
            for key, acts in ours
        )
    )
    return func.coalesce(
        and_(event.data["stage"].as_string() == "interested", by_app(event), into), false()
    )


def _marked(ours: Sequence[tuple[str, tuple[str, ...]]]) -> Any:
    """Somebody said they are interested, or won them: a person's own move, or any move to a
    stage that is not only our letter."""
    move = aliased(LeadEvent, name="interest_mark")
    return (
        exists()
        .where(
            *_moves(move),
            move.data["stage"].as_string().in_(("interested", "won")),
            ~_letter(move, ours),
        )
        .correlate(Lead)
    )


class _Sign(NamedTuple):
    """One way something can have come from them: the rows it is read from, what the row says
    at a glance, and all that makes it a sign."""

    row: Any
    glance: Any
    that: tuple[Any, ...]

    def of(self, lead: Any) -> Any:
        """SQL on this lead: one look-up by the lead."""
        return (
            exists()
            .where(self.row.tenant_id == lead.tenant_id, self.row.lead_id == lead.id)
            .where(self.glance, *self.that)
            .correlate(lead)
        )


def _answered() -> _Sign:
    """A call they answered, by the one rule every screen counts with
    (``activity_summary.connected_call``), or a talk a person noted."""
    from ac_platform.lead_desk.activity_summary import button_dial
    from ac_platform.lead_desk.call_evidence import EVIDENCE, MANUAL, OUTCOME
    from ac_platform.lead_desk.store import TIMED_CALL

    call = aliased(LeadEvent, name="interest_call")
    data = call.data

    def beside(key: str, *, talk: bool = False, said: bool = False) -> Any:
        marker = aliased(LeadEvent)
        proof = [
            *([marker.data["duration_seconds"].as_integer() > 0] if talk else []),
            *([marker.data["connected"].as_boolean().is_(True)] if said else []),
        ]
        return exists().where(
            marker.tenant_id == call.tenant_id,
            marker.lead_id == call.lead_id,
            marker.kind == "edited",
            marker.data[key].as_string() == cast(call.id, String),
            *([or_(*proof)] if proof else []),
        )

    spoke = and_(
        call.kind == "call",
        ~beside(OUTCOME),
        or_(
            data["connected"].as_boolean().is_(True),
            func.coalesce(data["submission_id"].as_string(), "").not_in(("", "false")),
            and_(~button_dial(call), data["duration_seconds"].as_integer() > 0),
            beside(TIMED_CALL, talk=True),
            beside(EVIDENCE, talk=True, said=True),
            and_(data["confirmation"].as_string() == "not_confirmed", beside(MANUAL, said=True)),
        ),
        not_mistake(call),
    )
    noted = and_(call.kind == "result", data["connected"].as_boolean().is_(True), not_undone(call))
    clicked = and_(call.kind == "edited", data[SIGNAL].as_string() == PAY_CLICK)
    return _Sign(call, call.kind.in_(("call", "result", "edited")), (or_(clicked, noted, spoke),))


def _stopped(row: Any, at: Any) -> Any:
    """The message was a STOP: the line that notes it was written with it."""
    from ac_platform.lead_desk.outreach import OPT_OUT, WHATSAPP_OPT_IN

    note = aliased(LeadEvent)
    return exists().where(
        note.tenant_id == row.tenant_id,
        note.lead_id == row.lead_id,
        note.kind == "edited",
        note.created_at >= at - _TOGETHER,
        note.created_at <= at + _TOGETHER,
        or_(
            note.data[WHATSAPP_OPT_IN].as_string() == "false",
            note.data[OPT_OUT].as_string().is_not(None),
        ),
    )


def heard() -> Any:
    """SQL on Lead: anything has come from them."""
    return or_(*_signs())


def _signs() -> tuple[Any, ...]:
    """On Lead: each way something can have come from them."""
    return tuple(sign.of(Lead) for sign in _all_signs())


def _all_signs() -> tuple[_Sign, ...]:
    said: list[_Sign] = []
    for model in (LeadWhatsAppMessage, LeadSocialMessage):
        line: Any = aliased(model)
        words = func.lower(func.btrim(func.coalesce(line.body, ""), " .!"))
        said.append(
            _Sign(
                line,
                line.direction == "in",
                (words.not_in(_STOP_WORDS), ~_stopped(line, line.created_at)),
            )
        )
    mail, reply = aliased(EmailMessage), aliased(LeadTouchReply)
    touch, refused = aliased(LeadTouch), aliased(LeadTouchReply)
    return (
        *said,
        _Sign(mail, mail.direction == "inbound", (~_stopped(mail, mail.created_at),)),
        _Sign(reply, reply.opt_out.is_(False), ()),
        _Sign(
            touch,
            touch.replied_at.is_not(None),
            (
                ~_stopped(touch, touch.replied_at),
                ~exists().where(
                    refused.tenant_id == touch.tenant_id,
                    refused.lead_id == touch.lead_id,
                    refused.touch_id == touch.id,
                    refused.opt_out.is_(True),
                ),
            ),
        ),
        _answered(),
    )


def _contacted() -> Any:
    """SQL on Lead: we reached out to them at least once."""
    touch, sent, wrote, mail = (
        aliased(LeadTouch),
        aliased(LeadWhatsAppMessage),
        aliased(LeadSocialMessage),
        aliased(EmailMessage),
    )

    def ours(row: Any, *that: Any) -> Any:
        return (
            exists()
            .where(row.tenant_id == Lead.tenant_id, row.lead_id == Lead.id, *that)
            .correlate(Lead)
        )

    return or_(
        Lead.first_contact_at.is_not(None),
        ours(touch, touch.status.not_in(_NOT_SENT)),
        ours(sent, sent.direction == "out", sent.status.not_in(_NOT_SENT)),
        ours(wrote, wrote.direction == "out", wrote.status.not_in(_NOT_SENT)),
        ours(mail, mail.direction == "outbound", mail.status.not_in(_NOT_SENT)),
    )


Lists = Sequence[tuple[str, journeys.Journey]]


def _ours(lists: Lists) -> list[tuple[str, journeys.Journey, tuple[str, ...]]]:
    return [(key, journey, acts) for key, journey in lists if (acts := our_act(journey))]


@dataclass(frozen=True, slots=True)
class WrittenTo:
    """Of everybody who got a letter or stands at one: those who only got it, or (whichever are
    fewer) those of them it does not hold for."""

    tenant_id: UUID
    only: tuple[UUID, ...] | None = None
    but: tuple[UUID, ...] = ()

    def sql(self, lead_id: Any = Lead.id) -> Any:
        """On a lead that got a letter or stands at one, or on the line that says its letter."""

        def these(ids: Sequence[UUID]) -> Any:
            return bindparam(None, list(ids), type_=ARRAY(Uuid(as_uuid=True)), unique=True)

        if self.only is not None:
            return lead_id == func.any(these(self.only))
        return lead_id != func.all(these(self.but)) if self.but else true()


# Everything the rule reads, by table.
_READ: Final = (
    Lead,
    LeadEvent,
    LeadWhatsAppMessage,
    LeadSocialMessage,
    EmailMessage,
    LeadTouch,
    LeadTouchReply,
)
_KEEP: Final = 64
_MOST_KEPT: Final = 20_000
_kept: OrderedDict[tuple[UUID, str], tuple[str, WrittenTo]] = OrderedDict()


def _stand(tenant_id: UUID) -> Any:
    """How the company's rows stand: each row with the transaction that wrote it, as one number
    a table. A row that comes, goes or changes changes this; none of their words are read.
    None once this transaction wrote one of them itself: it can change a row twice under one
    number, so what it reads is neither kept nor taken from memory."""
    tables = []
    for place, model in enumerate(_READ):
        table: Any = model.__table__
        wrote = cast(cast(literal_column(f"{table.name}.xmin"), String), BigInteger)
        tables.append(
            select(
                literal(place).label("place"),
                func.concat_ws(
                    ":", func.count(), func.sum(func.uuid_hash_extended(table.c.id, wrote))
                ).label("rows"),
                func.max(wrote).label("newest"),
            ).where(table.c.tenant_id == tenant_id)
        )
    each = union_all(*tables).subquery("interest_rows")
    whole = 2**32  # Rows carry the lower half of a transaction's number.
    ours = cast(cast(func.pg_current_xact_id_if_assigned(), String), BigInteger) % whole
    return select(
        case(
            (
                func.coalesce(func.max(each.c.newest), 0) < func.coalesce(ours, whole),
                func.string_agg(each.c.rows, aggregate_order_by(literal(" "), each.c.place)),
            )
        )
    ).scalar_subquery()


def _here(ours: Sequence[tuple[str, journeys.Journey, tuple[str, ...]]]) -> Any:
    """On Lead: it stands in a stage that names our act. One with no step of its own is NULL
    in ``in_step``, and in no such stage."""
    from ac_platform.lead_desk.work_views import in_step

    return and_(
        Lead.stage == "interested",
        func.coalesce(
            or_(
                *(
                    and_(journeys.lead_in(key), or_(*(in_step(journey, step) for step in acts)))
                    for key, journey, acts in ours
                )
            ),
            false(),
        ),
    )


async def _only_written_to(
    db: AsyncSession, tenant_id: UUID, lists: Lists
) -> tuple[str | None, WrittenTo]:
    """Everybody a program put there because a letter went out, and who has said nothing and
    whom nobody marked: one question for all the numbers of one answer, which reads each move
    once however many people there are. The same rule as ``of`` asks of one lead. With it, how
    the rows stood (``_stand``) in the same look at the database."""
    ours = _ours(lists)
    move = aliased(LeadEvent, name="interest_move")
    undo = aliased(LeadEvent, name="interest_undo")
    # A line's words are JSON as text: taken apart once, not once for each word.
    said = (
        func.json_to_record(move.data)
        .table_valued(
            *(column(key, String) for key in ("stage", "step", "source", "pipeline")),
            column("from_pipeline", String),
            column("by_app", String),
            name="said",
        )
        .render_derived(with_types=True)
        .lateral("said")
    )
    undone = select(undo.data[transitions.UNDONE_RESULT].as_string()).where(
        undo.tenant_id == tenant_id,
        undo.kind == "edited",
        undo.data[transitions.UNDONE_RESULT].as_string().is_not(None),
    )
    source = func.coalesce(said.c.source, "")
    letter = and_(
        said.c.stage == "interested",
        or_(said.c.by_app.is_not(None), source == "import"),
        or_(
            *(
                and_(
                    func.coalesce(said.c.pipeline, _list_of(move), journeys.MAIN_PIPELINE) == key,
                    func.coalesce(said.c.step, "").in_(acts),
                )
                for key, _, acts in ours
            )
        ),
    )
    counts = and_(
        said.c.from_pipeline.is_(None),
        source.not_in(sorted(transitions.BOOKKEEPING)),
        cast(move.id, String).not_in(undone),
    )
    moved = (
        select(
            move.lead_id.label("lead_id"),
            func.bool_or(letter).label("letter"),
            func.bool_or(and_(letter, counts)).label("sent"),
            func.bool_or(and_(~letter, counts)).label("marked"),
        )
        .select_from(move)
        .join(said, true())
        .where(
            move.tenant_id == tenant_id,
            move.kind.in_(("stage", "result")),
            said.c.stage.in_(("interested", "won")),
        )
        .group_by(move.lead_id)
        .cte("interest_moved")
    )
    maybe = select(moved.c.lead_id).where(moved.c.sent, ~moved.c.marked)
    # What is known of each lead, one under the other, and then together by lead. Joined
    # instead, the database pairs everybody with everybody for as long as it doesn't know yet
    # how many there are, as after an import.
    no = false()
    known = union_all(
        select(moved.c.lead_id, moved.c.letter, moved.c.sent, moved.c.marked, no.label("heard")),
        # ``letter`` here: it stands at one.
        select(Lead.id, true(), no, no, no).where(Lead.tenant_id == tenant_id, _here(ours)),
        *(
            select(sign.row.lead_id, no, no, no, true()).where(
                sign.row.tenant_id == tenant_id,
                sign.glance,
                # IS TRUE keeps it a look-up in one list, made once.
                sign.row.lead_id.in_(maybe).is_(True),
                *sign.that,
            )
            for sign in _all_signs()
        ),
    ).subquery("interest_known")
    both = (
        select(
            known.c.lead_id.label("id"),
            and_(
                func.bool_or(known.c.sent),
                ~func.bool_or(known.c.marked),
                ~func.bool_or(known.c.heard),
            ).label("only"),
        )
        .group_by(known.c.lead_id)
        .having(func.bool_or(known.c.letter))
        .cte("interest_both")
    )
    only, but = both.c.only, ~both.c.only
    fewer = func.count().filter(only) <= func.count().filter(but)
    row = (
        await db.execute(
            select(
                _stand(tenant_id),
                fewer,
                case((fewer, func.array_agg(both.c.id).filter(only))),
                case((~fewer, func.array_agg(both.c.id).filter(but))),
            )
        )
    ).one()
    stood, few, only_ids, but_ids = row
    return stood, (
        WrittenTo(tenant_id, only=tuple(only_ids or ()))
        if few
        else WrittenTo(tenant_id, but=tuple(but_ids or ()))
    )


async def _written_to(db: AsyncSession, tenant_id: UUID, lists: Lists) -> WrittenTo:
    """``_only_written_to``, kept while nothing it was read from changed."""
    stages = [
        (key, acts, [(stage.key, stage.kind) for stage in journey.stages])
        for key, journey, acts in _ours(lists)
    ]
    place = (tenant_id, repr(stages))
    known = _kept.get(place)
    # The database would first compile questions like these for a second or more, to save
    # less than it costs. For the rest of this transaction it answers at once.
    at_once = func.set_config("jit", "off", True)
    stands = _stand(tenant_id) if known is not None else null()
    _, now = (await db.execute(select(at_once, stands))).one()
    if known is not None and now == known[0]:
        _kept[place] = known  # Another request may have let go of it meanwhile.
        _kept.move_to_end(place)
        return known[1]
    stood, found = await _only_written_to(db, tenant_id, lists)
    if stood is not None and len(found.only or found.but) <= _MOST_KEPT:
        _kept[place] = stood, found
        while len(_kept) > _KEEP:
            _kept.popitem(last=False)
    return found


async def read(db: AsyncSession, tenant_id: UUID, lists: Lists) -> Interest:
    """The rule for numbers and lists over many leads: who only got a letter is read first."""
    if not _ours(lists):
        return of(lists)
    return of(lists, await _written_to(db, tenant_id, lists))


def of(lists: Lists, written_to: WrittenTo | None = None) -> Interest:
    """The rule for a company with these lists and their stages. ``written_to`` is who only
    got a letter where that was read before (``read``); without it each lead is asked on its
    own, which suits a few leads."""
    ours = _ours(lists)
    stands = Lead.stage == "interested"
    if not ours:
        return Interest(
            NOTHING,
            stands,
            true(),
            true(),
        )
    here = _here(ours)
    steps = [(key, acts) for key, _, acts in ours]
    if written_to is not None:
        # Their every move into interest was a letter's, so where they stand is one too.
        those = written_to.sql()
        one = aliased(LeadEvent, name="interest_sent")

        def no_interest(event: Any) -> Any:
            return and_(_letter(event, steps, _list_of(event)), written_to.sql(event.lead_id))

        sent = no_interest(LeadEvent)
        counts: Any = LeadEvent.id.not_in(
            select(one.id).where(
                one.tenant_id == written_to.tenant_id,
                one.kind.in_(("stage", "result")),
                no_interest(one),
            )
        )
        silent = Lead.id.not_in(
            union_all(
                *(
                    select(sign.row.lead_id).where(
                        sign.row.tenant_id == written_to.tenant_id, sign.glance, *sign.that
                    )
                    for sign in _all_signs()
                )
            )
        )
        alone = and_(here, those)
        letter = aliased(LeadEvent, name="interest_letter")
        unheard = and_(
            those,
            true()
            if written_to.only is not None
            else or_(
                here,
                exists()
                .where(
                    letter.tenant_id == Lead.tenant_id,
                    letter.lead_id == Lead.id,
                    letter.kind.in_(("stage", "result")),
                    _letter(letter, steps),
                )
                .correlate(Lead),
            ),
        )
    else:
        those = unheard = and_(~_marked(steps), ~heard())
        alone = and_(here, _put_by_app(), unheard)
        sent = and_(_letter(LeadEvent, steps), those)
        counts = ~sent
        silent = None
    return Interest(
        alone,
        and_(stands, ~alone),
        counts,
        ~sent,
        unheard,
        silent,
        {key: frozenset(acts) for key, _, acts in ours},
    )


async def _lists(desk: LeadDesk) -> list[tuple[str, journeys.Journey]]:
    keys = [item.key for item in await desk._pipeline_list()]
    unread = [key for key in keys if key not in desk._journeys]
    if len(unread) > 1:
        # Most lists have no stages of their own: those are not asked for one by one.
        of_list = func.coalesce(LeadJourneyVersion.pipeline_key, journeys.MAIN_PIPELINE)
        saved = set(
            await desk.db.scalars(
                select(of_list).where(LeadJourneyVersion.tenant_id == desk.tenant_id).distinct()
            )
        )
        for name in unread:
            if name not in saved:
                desk._journeys[name] = replace(journeys.default_journey(), pipeline=name)
    return [(key, await desk._labels(key)) for key in keys]


async def of_company(db: AsyncSession, tenant_id: UUID, now: datetime) -> Interest:
    """The rule where nobody is signed in: a sweep, an alert."""
    from ac_platform.lead_desk.store import LeadDesk, Viewer

    nobody = Viewer(person_id=UUID(int=0), tenant_id=tenant_id, role="system", name="Interest")
    return await whole(LeadDesk(db, nobody, now=now))


async def rule(desk: LeadDesk) -> Interest:
    """This company's rule, for a few leads."""
    return of(await _lists(desk))


async def whole(desk: LeadDesk) -> Interest:
    """This company's rule, for numbers over all its leads (``LeadDesk.interest`` keeps it
    for one request)."""
    return await read(desk.db, desk.tenant_id, await _lists(desk))
