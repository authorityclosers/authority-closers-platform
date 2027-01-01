"""One organisation's leads, read for the leakage report: leads first, then what happened to
them, a thousand leads at a time, so the number of questions to the database grows with the
thousands and never with the leads.

Which leads: the Inbound ones, as Growth counts them. Cold lists and old leads brought in as
history never asked for anything; a lead merged into another counts there; test leads stay
out as everywhere. A closed lead somebody archived is still a result and stays; an open one
is in no work list any more and is left out, and so is everything in the Bin (it opens
nowhere, and every number here opens the leads it counts)."""

from __future__ import annotations

import asyncio
import json
import logging
from collections import Counter, defaultdict
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import datetime
from decimal import Decimal, InvalidOperation
from typing import TYPE_CHECKING, Any, Final
from uuid import UUID

from sqlalchemy import func, or_, select, text

from ac_platform.lead_desk import allocation, revenue, worth, worths
from ac_platform.lead_desk.history import NOT_INBOUND
from ac_platform.lead_desk.journey.model import MAIN_PIPELINE
from ac_platform.lead_desk.leakage import settings, story
from ac_platform.lead_desk.leakage.facts import Concern, Heard, LeadPath, Rules
from ac_platform.lead_desk.leakage.judge import fault
from ac_platform.lead_desk.leakage.words import concern_key
from ac_platform.lead_desk.models import Lead
from ac_platform.lead_desk.older_leads import META_TEST_LEAD
from ac_platform.lead_desk.one_sale import one_sale
from ac_platform.lead_desk.vocabulary import CLOSED_STAGES

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

log = logging.getLogger(__name__)

# The newest leads one report reads; with more, ``Rules.cut`` says so.
MAX_LEADS: Final = 20_000
CHUNK: Final = 1_000
KINDS: Final[tuple[str, ...]] = (
    "captured",
    "repeat",
    "assigned",
    "reassigned",
    "call",
    "result",
    "message",
    "email",
    "scheduled",
    "stage",
    "meeting",
    "task",
)
OBJECTION: Final = "friction.objection"
QUESTION: Final = "friction.question"
PRICE: Final = "money.price_quoted"
NEXT_STEPS: Final[tuple[str, ...]] = ("commitment.next_step", "commitment.follow_up")
SAID: Final[tuple[str, ...]] = (OBJECTION, QUESTION, PRICE, *NEXT_STEPS)
QUOTE: Final = 300
# From here on it is some other number, not what anybody asks for a course.
NO_PRICE: Final = 10**12


@dataclass(slots=True)
class Loaded:
    paths: list[LeadPath]
    rules: Rules
    # Everybody named in these leads: who had one, called one or agreed a time.
    names: dict[UUID, str] = field(default_factory=dict)
    revision: int = 0


# ----- the questions --------------------------------------------------------------------

# A thousand leads' histories, one row each: far fewer rows to carry than one for each line.
_LINES: Final = text("""
    SELECT e.lead_id, CAST(json_agg(
        json_build_array(e.id, e.kind, e.actor_person_id, e.created_at,
            CASE WHEN e.kind = 'repeat' THEN json_build_object(
                'source', e.data -> 'source', 'source_label', e.data -> 'source_label',
                'asked_from', e.data -> 'asked_from', 'reopened', e.data -> 'reopened',
                'to_inbound', e.data -> 'to_inbound', 'v', e.data -> 'v',
                'from_kind', e.data -> 'from_kind', 'to_kind', e.data -> 'to_kind')
            ELSE e.data END)
        ORDER BY e.created_at, e.id) AS text)
    FROM lead_desk_events e
    WHERE e.tenant_id = :tenant AND e.lead_id = ANY(:leads)
      AND (e.kind = ANY(:kinds) OR (e.kind = 'edited' AND EXISTS (
          SELECT 1 FROM json_object_keys(e.data) key WHERE key = ANY(:marks))))
    GROUP BY e.lead_id
""")

_AMOUNTS: Final = text("""
    SELECT DISTINCT ON (lead_id) lead_id, amount FROM lead_desk_deal_amounts
    WHERE tenant_id = :tenant AND lead_id = ANY(:leads)
      AND NOT EXISTS (
          SELECT 1 FROM lead_desk_events e
          WHERE e.tenant_id = :tenant AND e.lead_id = lead_desk_deal_amounts.lead_id
            AND e.kind = 'stage'
            AND CAST(e.data -> 'refund' ->> 'won_at' AS timestamptz)
                = lead_desk_deal_amounts.won_at)
    ORDER BY lead_id, created_at DESC, id DESC
""")

_WROTE: Final = text("""
    SELECT lead_id, coalesce(meta_time, created_at) FROM lead_desk_whatsapp_messages
    WHERE tenant_id = :tenant AND lead_id = ANY(:leads) AND direction = 'in'
    UNION ALL
    SELECT lead_id, coalesce(meta_time, created_at) FROM lead_desk_social_messages
    WHERE tenant_id = :tenant AND lead_id = ANY(:leads) AND direction = 'in'
    UNION ALL
    SELECT lead_id, received_at FROM lead_desk_touch_replies
    WHERE tenant_id = :tenant AND lead_id = ANY(:leads)
""")

_RECORDINGS: Final = text("""
    SELECT s.submission_id, s.recording_id, s.created_at, s.person_id
    FROM conversation_guest_submissions s
    JOIN conversation_recordings r ON r.id = s.recording_id AND r.tenant_id = s.tenant_id
    WHERE s.tenant_id = :tenant AND s.submission_id = ANY(:submissions)
      AND r.deleted_at IS NULL
""")

# What the buyer said and what both agreed on, as it stands today: never a fact that was
# taken back, replaced, erased or refused by a person.
_FACTS: Final = text("""
    SELECT o.recording_id, o.submission_id, o.lead_id, o.person_id, o.type_key,
           CASE WHEN d.decision = 'edited' AND d.value IS NOT NULL THEN d.value ELSE o.value END,
           o.evidence, o.created_at
    FROM call_objects o
    JOIN conversation_recordings r ON r.id = o.recording_id AND r.deleted_at IS NULL
    LEFT JOIN LATERAL (
        SELECT a.decision, a.value FROM call_object_decisions a
        WHERE a.object_id = o.id AND a.erased_at IS NULL
        ORDER BY a.created_at DESC, a.id DESC LIMIT 1
    ) d ON true
    WHERE o.tenant_id = :tenant AND o.type_key = ANY(:kinds)
      AND (o.lead_id = ANY(:leads) OR o.recording_id = ANY(:recordings))
      AND o.erased_at IS NULL AND NOT o.retracted
      AND d.decision IS DISTINCT FROM 'rejected'
      AND NOT EXISTS (SELECT 1 FROM call_objects n WHERE n.supersedes_id = o.id)
    ORDER BY o.created_at, o.id
""")

# The 18 skills of each call: its newest saved read of the audio it has now, the calls that
# asked for a skill only. A read that came with the coaching review stands in where a call
# has none of its own, as on the call's report.
_SKILLS: Final = text("""
    WITH newest AS (
        SELECT DISTINCT ON (b.recording_id) b.recording_id, b.id, 'own' AS made
        FROM conversation_brain4_reviews b
        JOIN conversation_recordings r ON r.id = b.recording_id AND r.deleted_at IS NULL
        WHERE b.recording_id = ANY(:recordings) AND b.tenant_id = :tenant
          AND b.state = 'saved' AND b.erased_at IS NULL AND b.payload IS NOT NULL
          AND b.source_sha256 = r.source_sha256
        ORDER BY b.recording_id, b.created_at DESC
    ), bundled AS (
        SELECT DISTINCT ON (p.recording_id) p.recording_id, p.id
        FROM conversation_pointer_reviews p
        JOIN conversation_recordings r ON r.id = p.recording_id AND r.deleted_at IS NULL
        WHERE p.recording_id = ANY(:recordings) AND p.tenant_id = :tenant
          AND p.erased_at IS NULL AND p.source_sha256 = r.source_sha256
          AND json_typeof(p.payload -> 'brain4') = 'object'
          AND NOT EXISTS (SELECT 1 FROM newest n WHERE n.recording_id = p.recording_id)
        ORDER BY p.recording_id, p.created_at DESC
    )
    SELECT found.recording_id, (
        SELECT json_object_agg(skill ->> 'id', skill -> 'rating')
        FROM json_array_elements(
            CASE WHEN json_typeof(found.skills) = 'array' THEN found.skills ELSE '[]'::json END
        ) skill
        WHERE skill ->> 'applicability' = 'applicable' AND skill ->> 'id' IS NOT NULL
          AND json_typeof(skill -> 'rating') = 'number'
    )
    FROM (
        SELECT b.recording_id, b.payload -> 'dimensions' AS skills
        FROM newest n JOIN conversation_brain4_reviews b ON b.id = n.id
        UNION ALL
        SELECT p.recording_id, p.payload -> 'brain4' -> 'dimensions'
        FROM bundled n JOIN conversation_pointer_reviews p ON p.id = n.id
    ) found
""")

# The parts of a call somebody marked as private: nothing said there is repeated here.
_MARKED: Final = text("""
    SELECT recording_id, segment_id FROM (
        SELECT DISTINCT ON (recording_id, segment_id) recording_id, segment_id, action
        FROM conversation_sensitive_segment_marks
        WHERE tenant_id = :tenant AND recording_id = ANY(:recordings)
        ORDER BY recording_id, segment_id, created_at DESC
    ) newest WHERE action = 'mark'
""")


async def _which(desk: LeadDesk) -> tuple[Any, ...]:
    return (
        Lead.tenant_id == desk.tenant_id,
        *await desk._counted_leads(),
        Lead.name.not_like(META_TEST_LEAD),
        Lead.merged_into_id.is_(None),
        Lead.merged_at.is_(None),
        Lead.binned_at.is_(None),
        func.coalesce(Lead.pipeline, "live").not_in(NOT_INBOUND),
        or_(Lead.archived_at.is_(None), Lead.stage.in_(CLOSED_STAGES)),
    )


async def _leads(
    desk: LeadDesk, only: Collection[UUID] | None = None
) -> tuple[list[story.LeadRow], bool]:
    """The newest leads, or only these; and whether there are more than one report reads."""
    rule = await desk.interest()
    rows = (
        await desk.db.execute(
            select(
                Lead.id,
                Lead.stage,
                Lead.owner_person_id,
                Lead.source,
                Lead.source_label,
                Lead.created_at,
                Lead.received_at,
                Lead.stage_at,
                Lead.updated_at,
                Lead.assigned_at,
                Lead.outcome_reason,
                Lead.interest,
                Lead.last_submission_id,
                Lead.pipeline_key,
                rule.unheard,
            )
            .where(*await _which(desk), *(() if only is None else (Lead.id.in_(only),)))
            .order_by(Lead.created_at.desc(), Lead.id)
            .limit(MAX_LEADS + 1)
        )
    ).all()
    found = [
        story.LeadRow._make(
            (
                *row,
                rule.acts.get(key or MAIN_PIPELINE, frozenset()) if unheard else frozenset(),
            )
        )
        for *row, key, unheard in rows[:MAX_LEADS]
    ]
    return found, len(rows) > MAX_LEADS


async def _lines(desk: LeadDesk, ids: Sequence[UUID]) -> list[tuple[UUID, str]]:
    """These leads' history lines, the oldest first, one row for each lead (``_history``
    reads it). A note's words, and what a form sent again, stay in the database."""
    rows = await desk.db.execute(
        _LINES,
        {
            "tenant": desk.tenant_id,
            "leads": list(ids),
            "kinds": list(KINDS),
            "marks": list(story.MARKS),
        },
    )
    return [(lead_id, lines) for lead_id, lines in rows.tuples()]


def _history(lines: str, people: dict[str | None, UUID | None]) -> list[story.Line]:
    told: list[story.Line] = []
    for key, kind, actor, at, data in json.loads(lines):
        if actor not in people:
            people[actor] = UUID(actor)
        told.append(
            story.Line(
                key,
                kind,
                people[actor],
                datetime.fromisoformat(at),
                data if isinstance(data, dict) else {},
            )
        )
    return told


async def _amounts(desk: LeadDesk, ids: Sequence[UUID]) -> dict[UUID, int]:
    """What each Won lead was worth: the newest amount somebody gave it."""
    rows = await desk.db.execute(_AMOUNTS, {"tenant": desk.tenant_id, "leads": list(ids)})
    return {lead_id: amount for lead_id, amount in rows.tuples() if amount > 0}


async def _wrote(desk: LeadDesk, ids: Sequence[UUID]) -> dict[UUID, list[datetime]]:
    """When each buyer wrote: WhatsApp, Instagram and Messenger, and replies a connected
    sender reported. (Their emails are lines of the lead's own history.)"""
    rows = await desk.db.execute(_WROTE, {"tenant": desk.tenant_id, "leads": list(ids)})
    found: dict[UUID, list[datetime]] = defaultdict(list)
    for lead_id, at in rows.tuples():
        found[lead_id].append(at)
    return found


# ----- the calls the AI listened to -----------------------------------------------------


@dataclass(slots=True)
class _Listened:
    lead_id: UUID
    at: datetime
    by: UUID | None
    submission_id: UUID | None
    skills: dict[str, int] = field(default_factory=dict)
    concerns: dict[str, Concern] = field(default_factory=dict)
    next_step: bool = False
    unanswered: list[str] = field(default_factory=list)
    prices: list[int] = field(default_factory=list)

    def heard(self) -> Heard:
        return Heard(
            at=self.at,
            by=self.by,
            submission_id=self.submission_id,
            skills=self.skills,
            concerns=tuple(self.concerns.values()),
            next_step=self.next_step,
            unanswered=tuple(self.unanswered),
            prices=tuple(self.prices),
        )


async def _heard(desk: LeadDesk, told: _Told) -> dict[UUID, list[Heard]]:
    """Each lead's recorded calls: how the 18 skills went, what the buyer held against
    buying, what was left unanswered and whether a next step was agreed."""
    ids = [lead.id for lead in told.leads]
    # A recording added from the lead's page before its history named it.
    last = {
        lead.last_submission_id: lead.id
        for lead in told.leads
        if lead.last_submission_id is not None
        and lead.last_submission_id not in told.spoken
        and lead.last_submission_id not in told.hidden
    }
    ours = {"tenant": desk.tenant_id}
    calls: dict[UUID, _Listened] = {}
    for submission, recording, at, by in (
        await desk.db.execute(_RECORDINGS, {**ours, "submissions": [*told.spoken, *last]})
    ).tuples():
        call = told.spoken.get(submission) or story.Spoken(last[submission], at, by)
        calls[recording] = _Listened(call.lead_id, call.at, call.by or by, submission)
    facts = (
        await desk.db.execute(
            _FACTS, {**ours, "kinds": list(SAID), "leads": ids, "recordings": list(calls)}
        )
    ).all()
    for recording, submission, lead_id, by, _, _, _, at in facts:
        if recording not in calls and lead_id is not None and submission not in told.hidden:
            calls[recording] = _Listened(lead_id, at, by, submission)
    if not calls:
        return {}
    recordings = {**ours, "recordings": list(calls)}
    marked = (await desk.db.execute(_MARKED, recordings)).all()
    skills = (await desk.db.execute(_SKILLS, recordings)).all()
    return await asyncio.to_thread(_listen, calls, facts, marked, skills)


def _listen(
    calls: Mapping[UUID, _Listened],
    facts: Sequence[Any],
    marked: Sequence[Any],
    skills: Sequence[Any],
) -> dict[UUID, list[Heard]]:
    private = {(recording, segment) for recording, segment in marked}
    listened: set[UUID] = set()
    for recording, ratings in skills:
        listened.add(recording)
        calls[recording].skills = {
            skill: round(rating) for skill, rating in (ratings or {}).items()
        }
    for recording, _, _, _, kind, value, evidence, _ in facts:
        if recording not in calls or not isinstance(value, dict):
            continue
        listened.add(recording)
        proof = [item for item in evidence or () if isinstance(item, dict)]
        if any((recording, item.get("segment_id")) in private for item in proof):
            continue
        said(calls[recording], kind, value, proof[0] if proof else {})
    found: dict[UUID, list[Heard]] = defaultdict(list)
    for recording in listened:
        found[calls[recording].lead_id].append(calls[recording].heard())
    return found


def said(call: _Listened, kind: str, value: Mapping[str, Any], proof: Mapping[str, Any]) -> None:
    """One fact of a call, added to what is known of it."""
    words = value.get("text") if isinstance(value.get("text"), str) else None
    if kind in NEXT_STEPS:
        call.next_step = True
    elif kind == QUESTION:
        if value.get("answered") is False and words:
            call.unanswered.append(words[:QUOTE])
    elif kind == PRICE:
        price = rupees(value)
        if price is not None:
            call.prices.append(price)
    elif kind == OBJECTION:
        quote = proof.get("quote") if isinstance(proof.get("quote"), str) else None
        key = concern_key(words, str(value.get("kind") or ""), quote)
        if key is None:
            return
        before = call.concerns.get(key)
        # Said twice in one call: it is settled only when every time was.
        if before is not None and not before.resolved:
            return
        call.concerns[key] = Concern(
            key,
            value.get("resolved") is True,
            (quote or words or "")[:QUOTE] or None,
            _whole(proof.get("start_ms")),
            _whole(proof.get("end_ms")),
        )


def _whole(value: Any) -> int | None:
    return round(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def rupees(value: Mapping[str, Any]) -> int | None:
    """A price somebody said, in whole rupees; another currency is none."""
    if str(value.get("currency_code") or "INR").upper() != "INR":
        return None
    for name in ("upper", "lower"):
        try:
            amount = Decimal(str(value.get(name)))
        except InvalidOperation:
            continue
        if amount.is_finite() and 0 < amount < NO_PRICE:
            return int(amount)
    return None


# ----- one name for each course ---------------------------------------------------------


def courses(interests: Iterable[str | None]) -> dict[str, str]:
    """Each course by its cleaned words (case, hyphens and spaces aside), in the spelling the
    company uses most."""
    spellings: dict[str, Counter[str]] = defaultdict(Counter)
    for interest in interests:
        shown = " ".join((interest or "").split())
        if shown:
            spellings[allocation.key(shown)][shown] += 1
    return {
        key: min(found, key=lambda shown: (-found[shown], shown))
        for key, found in spellings.items()
    }


# ----- everything together --------------------------------------------------------------


@dataclass(slots=True)
class _Told:
    """A thousand leads' ways, and their recorded calls by submission."""

    leads: Sequence[story.LeadRow]
    paths: list[LeadPath] = field(default_factory=list)
    spoken: dict[UUID, story.Spoken] = field(default_factory=dict)
    hidden: set[UUID] = field(default_factory=set)


def _tell(
    leads: Sequence[story.LeadRow], lines: Sequence[tuple[UUID, str]], beside: story.Beside
) -> _Told:
    told, written = _Told(leads), dict(lines)
    people: dict[str | None, UUID | None] = {None: None}
    for lead in leads:
        try:
            history = _history(written[lead.id], people) if lead.id in written else ()
            path, calls = story.tell(lead, history, beside)
        except (ArithmeticError, AttributeError, LookupError, TypeError, ValueError) as error:
            # One line nobody can read must not cost the company its whole report: that lead
            # is left out, and which one it was is in the log, by its id alone.
            log.error(
                "leakage: the history of lead %s could not be read: %s",
                lead.id,
                fault(error),
                extra={"lead": lead.id},
            )
            continue
        told.hidden |= calls.hidden
        if path is not None:
            told.paths.append(path)
            told.spoken.update(calls.recorded)
    return told


async def _ways(desk: LeadDesk, leads: Sequence[story.LeadRow]) -> list[_Told]:
    """Every lead's way. One thousand are read in a thread while the next are fetched, so
    the desk keeps answering everybody else and nothing waits twice."""
    synced = await desk._phones_synced()
    told: list[_Told] = []
    reading: asyncio.Task[_Told] | None = None
    try:
        for first in range(0, len(leads), CHUNK):
            part = leads[first : first + CHUNK]
            ids = [lead.id for lead in part]
            lines = await _lines(desk, ids)
            beside = story.Beside(synced, await _amounts(desk, ids), await _wrote(desk, ids))
            if reading is not None:
                told.append(await reading)
            reading = asyncio.create_task(asyncio.to_thread(_tell, part, lines, beside))
        if reading is not None:
            told.append(await reading)
    finally:
        if reading is not None and not reading.done():
            reading.cancel()
    return told


async def _paths(desk: LeadDesk, leads: Sequence[story.LeadRow]) -> list[LeadPath]:
    paths: list[LeadPath] = []
    for told in await _ways(desk, leads):
        heard = await _heard(desk, told)
        paths += [story.with_heard(path, heard.get(path.lead_id, ())) for path in told.paths]
    return paths


async def heard_now(desk: LeadDesk, ids: Collection[UUID]) -> dict[UUID, tuple[Heard, ...]]:
    """What a few leads' recorded calls say as they stand at this moment, by the same rules."""
    leads, _ = await _leads(desk, ids)
    return {path.lead_id: path.heard for path in await _paths(desk, leads)}


async def load(desk: LeadDesk, now: datetime) -> Loaded:
    """The organisation's leads as facts, its own rules, and who the people are."""
    revision, config = await desk.settings()
    leads, cut = await _leads(desk)
    paths = await asyncio.to_thread(_with_courses, await _paths(desk, leads), leads)
    names = await desk._names(people_of(paths))
    rules = replace(settings.rules_of(config, cut=cut), sales=await revenue.last_sales(desk))
    paths = await _with_worth(desk, paths, rules, config)
    return Loaded(paths, rules, names, revision)


def _with_courses(paths: Iterable[LeadPath], leads: Sequence[story.LeadRow]) -> list[LeadPath]:
    """Each lead with its course in the company's own spelling."""
    usual = courses(lead.interest for lead in leads)
    shown = {
        interest: usual.get(allocation.key(interest))
        for interest in {lead.interest for lead in leads if lead.interest}
    }
    wanted = {lead.id: shown[lead.interest] for lead in leads if lead.interest}
    return [
        replace(path, course=wanted[path.lead_id]) if path.lead_id in wanted else path
        for path in paths
    ]


async def _with_worth(
    desk: LeadDesk, paths: list[LeadPath], rules: Rules, config: Mapping[str, Any]
) -> list[LeadPath]:
    """Each lead with what is known of what it would bring, by the rule Home counts with."""
    book = worth.Book(
        usual=one_sale(rules.sales or (), rules.typical_deal, earns=rules.earns),
        prices=worth.prices_of(config, rules.earns),
        earns=rules.earns,
    )
    facts = await worths.facts_of(desk, await _which(desk), book)
    own = {
        lead_id: found.amount
        for lead_id, known in facts.items()
        if (found := book.own(known)) is not None
    }
    return [
        replace(path, worth=own[path.lead_id]) if own.get(path.lead_id) else path for path in paths
    ]


def people_of(paths: Iterable[LeadPath]) -> set[UUID]:
    found: set[UUID | None] = set()
    for path in paths:
        found.update(owner for _, owner in path.owners)
        found.update(call.by for call in path.calls)
        found.update(promise.by for promise in path.promises)
        found.update(heard.by for heard in path.heard)
    return {someone for someone in found if someone is not None and someone != story.NOBODY}
