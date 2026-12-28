"""One lead's history lines, read into the facts the leakage report judges.

Pure: rows in, a ``LeadPath`` out, no database. ``read`` fetches the rows. What counts as a
call, whether it was answered and when it began are the desk's own answers
(``store.call_out``, ``call_answered``, ``dial_placed``), so this report never disagrees
with Home, Calls or Growth about a call."""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from typing import Any, Final, NamedTuple
from uuid import UUID

from ac_platform.lead_desk import call_evidence
from ac_platform.lead_desk.call_marks import PRIVATE_CALL
from ac_platform.lead_desk.interest import by_app_line
from ac_platform.lead_desk.journey.transitions import BOOKKEEPING, PLACING, UNDONE_RESULT
from ac_platform.lead_desk.leakage.facts import (
    Came,
    Ended,
    Heard,
    LeadPath,
    Promise,
    Result,
    Try,
)
from ac_platform.lead_desk.store import (
    DIAL_ANSWER,
    DIAL_MATCH,
    NOT_ENQUIRIES,
    PHONE_SECONDS,
    TALKED,
    TIMED_CALL,
    call_answered,
    call_out,
    dial_placed,
    dial_start,
    is_dial,
    outcome_known,
)
from ac_platform.lead_desk.vocabulary import (
    CLOSED_STAGES,
    MERGED_DUPLICATE,
    NOT_A_LEAD,
    SOURCE_LABELS,
)

UNDO_OF: Final = "undo_of"
CAPTURE: Final = "capture"
# The history lines beside a call or an answer that correct it.
MARKS: Final[tuple[str, ...]] = (
    PRIVATE_CALL,
    TIMED_CALL,
    call_evidence.EVIDENCE,
    call_evidence.MANUAL,
    call_evidence.OUTCOME,
    UNDONE_RESULT,
    UNDO_OF,
)
FILES: Final[frozenset[str]] = frozenset({"csv", "sheet"})
BY_HAND: Final[frozenset[str]] = frozenset({"manual", "referral"})
NOBODY: Final = UUID(int=0)
# An after-call answer saved this long after a call is that call's own.
ANSWER_LATER: Final = timedelta(hours=12)
# A lead closed by its own file this soon was over before it came here.
WITH_ITS_FILE: Final = timedelta(hours=1)
SAME_TIME: Final = timedelta(minutes=1)
# What still tells whose a lead is and where it came from, from before it asked by itself.
WHOSE: Final[frozenset[str]] = frozenset({"captured", "assigned", "reassigned"})
# Tasks that are a time to speak to the buyer; every other kind is only a step.
SPEAKING: Final[frozenset[str]] = frozenset({"call_back", "meeting"})


class LeadRow(NamedTuple):
    id: UUID
    stage: str
    owner_person_id: UUID | None
    source: str
    source_label: str | None
    created_at: datetime
    received_at: datetime | None
    stage_at: datetime | None
    updated_at: datetime
    assigned_at: datetime | None
    outcome_reason: str | None
    interest: str | None
    last_submission_id: UUID | None
    # The stages where a program's move is only our letter, while nothing came from them
    # (interest.py).
    letters: frozenset[str] = frozenset()


class Line(NamedTuple):
    """One history line; its id as the lines that correct it name it."""

    id: str
    kind: str
    actor: UUID | None
    at: datetime
    data: Mapping[str, Any]


class Spoken(NamedTuple):
    """A recorded call as its history says: who was on it, and when."""

    lead_id: UUID
    at: datetime
    by: UUID | None


@dataclass(slots=True)
class Beside:
    """What other tables know of these leads, by lead."""

    # When each salesperson's phone last sent its call history.
    synced: Mapping[UUID, datetime] = field(default_factory=dict)
    # The newest deal amount of each Won lead.
    amounts: Mapping[UUID, int] = field(default_factory=dict)
    # When the buyer wrote.
    wrote: Mapping[UUID, Sequence[datetime]] = field(default_factory=dict)


def moment(value: Any) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        found = datetime.fromisoformat(value)
    except ValueError:
        return None
    return found if found.tzinfo is not None else None


def person(value: Any) -> UUID | None:
    try:
        return UUID(value) if isinstance(value, str) else None
    except ValueError:
        return None


def source_name(source: str, label: str | None, file_name: str | None) -> str:
    """Where a lead really came from, in one name for each: every ad on Meta is "Meta ads",
    a website is "Website", a file is its own name."""
    said = " ".join((label or "").split())
    if source == "meta":
        return "Meta ads"
    if source == "csv":
        return " ".join((file_name or said.removeprefix("File: ")).split()) or "File upload"
    if source == "sheet":
        return said.removeprefix("Sheet: ") or SOURCE_LABELS["sheet"]
    if source == "webhook":
        # "Website · main form", "WhatsApp · its number": the part before the dot is the source.
        return said.split(" · ")[0] or "Website"
    return SOURCE_LABELS.get(source, said or source)


def _asked_from(data: Mapping[str, Any]) -> str:
    """Where an enquiry that found its lead here already came from. The line that also took
    the lead back from Lost says "capture": who sent it is beside it, and in an older line
    only its label tells a file or a hand from a buyer."""
    source = str(data.get("asked_from") or data.get("source") or "")
    if source != CAPTURE:
        return source
    label = str(data.get("source_label") or "")
    for known, start in (("csv", "File: "), ("sheet", "Sheet: ")):
        if label.startswith(start) or label == SOURCE_LABELS[known]:
            return known
    return next((known for known, name in SOURCE_LABELS.items() if name == label), source)


# ----- calls ----------------------------------------------------------------------------


def _as_evidence(marker: Mapping[str, Any]) -> tuple[str, Mapping[str, Any]] | None:
    """The call a correction is about, and the correction as ``call_evidence.overlay`` reads
    it (``call_evidence.evidence_for`` does the same from the database)."""
    target = (
        marker.get(call_evidence.EVIDENCE)
        or marker.get(call_evidence.MANUAL)
        or marker.get(call_evidence.OUTCOME)
    )
    if target:
        return str(target), marker
    seconds = marker.get("duration_seconds")
    if (
        marker.get(TIMED_CALL)
        and marker.get("changed") == ["call_timing"]
        and marker.get("device_id")
        and isinstance(seconds, int)
        and not isinstance(seconds, bool)
    ):
        target = str(marker[TIMED_CALL])
        return target, {
            **marker,
            call_evidence.EVIDENCE: target,
            "confirmation": "call_log",
            "connected": seconds > 0,
        }
    return None


@dataclass(slots=True)
class _Marks:
    hidden: set[str] = field(default_factory=set)
    undone: set[str] = field(default_factory=set)
    timed: dict[str, int] = field(default_factory=dict)
    evidence: dict[str, list[Mapping[str, Any]]] = field(default_factory=dict)

    def read(self, data: Mapping[str, Any]) -> None:
        call = data.get(PRIVATE_CALL)
        if isinstance(call, str):
            # Private, never placed or made by mistake: in no number. The newest word stands.
            (self.hidden.add if data.get("private") is True else self.hidden.discard)(call)
        for key in (UNDONE_RESULT, UNDO_OF):
            if isinstance(data.get(key), str):
                self.undone.add(data[key])
        seconds = data.get("duration_seconds")
        timed = data.get(TIMED_CALL)
        if isinstance(timed, str) and isinstance(seconds, int):
            self.timed.setdefault(timed, max(0, seconds))
        found = _as_evidence(data)
        if found is not None:
            self.evidence.setdefault(found[0], []).append(found[1])


@dataclass(slots=True)
class Calls:
    """A lead's counted calls, the buyer's own calls, its recorded calls, and the recordings
    of calls that are private or were made by mistake."""

    tries: list[Try] = field(default_factory=list)
    from_buyer: list[datetime] = field(default_factory=list)
    recorded: dict[UUID, Spoken] = field(default_factory=dict)
    hidden: set[UUID] = field(default_factory=set)


def _calls(
    lead_id: UUID, lines: Sequence[Line], marks: _Marks, synced: Mapping[UUID, datetime]
) -> Calls:
    found = Calls()
    answers = [
        line
        for line in lines
        if line.kind == "result"
        and isinstance(line.data.get("connected"), bool)
        and line.id not in marks.undone
    ]
    rows = [line for line in lines if line.kind == "call"]
    # A recording added to a call is its own line: it names the call it belongs to.
    attached: dict[str, UUID] = {}
    for line in rows:
        submission = person(line.data.get("submission_id"))
        parent = line.data.get("for_call")
        if isinstance(parent, str) and submission is not None:
            attached[parent] = submission
    whose: dict[str, Spoken] = {}
    for line in rows:
        data = line.data
        if data.get("for_call") or data.get("simulated") is True or line.id in marks.hidden:
            continue
        key = line.id
        dial = is_dial(data)
        seen: Mapping[str, Any] = data
        if key in marks.evidence:
            seen = call_evidence.overlay(data, marks.evidence[key])
            if dial and seen.get("confirmation") == "call_log":
                seen = {**seen, PHONE_SECONDS: seen.get("duration_seconds", 0)}
        if dial and key in marks.timed:
            seen = {**seen, PHONE_SECONDS: marks.timed[key]}
        talked: bool | None = None
        for answer in answers:
            if (
                answer.actor == line.actor
                and line.at - DIAL_MATCH <= answer.at <= line.at + DIAL_ANSWER
            ):
                talked = bool(talked) or answer.data["connected"] is True
        if dial and talked is not None and PHONE_SECONDS not in seen:
            seen = {**seen, TALKED: talked}
        if not dial_placed(seen, line.at, synced.get(line.actor) if line.actor else None):
            continue
        at = call_evidence.call_started_at(seen, dial_start(line.at, data) if dial else line.at)
        whose[key] = Spoken(lead_id, at, line.actor)
        direction = seen.get("direction")
        if direction == "blocked":
            continue
        out = call_out(seen)
        # Whether the phone's own log tells how it went; if not, the salesperson's answer does.
        timed = seen.get("confirmation") != "not_confirmed" and (not dial or PHONE_SECONDS in seen)
        answered: bool | None
        if call_evidence.voicemail(seen):
            answered = False
        elif call_answered(seen) or key in attached:
            answered = True
        elif talked is not None and not timed:
            answered = talked
        else:
            answered = False if outcome_known(seen) else None
        if out:
            found.tries.append(Try(at, line.actor, True, answered))
        else:
            found.from_buyer.append(at)
            if answered:
                found.tries.append(Try(at, line.actor, False, True))
        submission = person(data.get("submission_id"))
        if submission is not None:
            found.recorded[submission] = whose[key]
    for line in rows:
        submission = person(line.data.get("submission_id"))
        if submission is None:
            continue
        parent = str(line.data.get("for_call") or "")
        if line.id in marks.hidden or parent in marks.hidden:
            found.hidden.add(submission)
        elif parent:
            found.recorded[submission] = whose.get(parent, Spoken(lead_id, line.at, line.actor))
    # "We talked" where no call here was answered: they spoke from another phone.
    for answer in answers:
        if answer.data["connected"] is True and not any(
            call.answered and answer.at - ANSWER_LATER <= call.at <= answer.at + DIAL_MATCH
            for call in found.tries
        ):
            found.tries.append(Try(answer.at, answer.actor, True, True))
    found.tries += _from_another_phone(answers, rows)
    found.tries.sort(key=lambda call: call.at)
    return found


def _from_another_phone(answers: Sequence[Line], rows: Sequence[Line]) -> list[Try]:
    """The calls somebody saved as not picked up that no phone here made. Each answer takes
    the newest call of its own person that has none yet, also one that was never placed or is
    private: what is said of that call is said already."""
    tries: list[Try] = []
    taken: set[str] = set()
    calls = [line for line in rows if not line.data.get("for_call") and call_out(line.data)]
    for answer in answers:
        own = next(
            (
                line
                for line in reversed(calls)
                if line.actor == answer.actor
                and line.id not in taken
                and line.at - DIAL_MATCH <= answer.at <= line.at + ANSWER_LATER
            ),
            None,
        )
        if own is not None:
            taken.add(own.id)
        elif answer.data["connected"] is False and _by_person(answer):
            tries.append(Try(answer.at, answer.actor, True, False))
    return tries


# ----- what was agreed ------------------------------------------------------------------


@dataclass(slots=True)
class _Agreed:
    """The times agreed with a buyer, in the order they were made. A new time takes the
    place of the one before it; the same time said twice is one."""

    promises: list[Promise] = field(default_factory=list)

    def make(self, at: datetime, due: datetime | None, by: UUID | None) -> None:
        if due is None or due <= at:
            return  # a time already gone is the lead's old one, agreed with nobody now
        if any(
            promise.moved_at is None and abs(promise.due_at - due) <= SAME_TIME
            for promise in self.promises
        ):
            return
        self.move(at)
        self.promises.append(Promise(at, due, by))

    def move(self, at: datetime, due: datetime | None = None) -> None:
        """The standing times (or the one at ``due``) no longer hold from ``at`` on."""
        self.promises = [
            promise
            if promise.moved_at is not None
            or (due is not None and abs(promise.due_at - due) > SAME_TIME)
            else Promise(promise.made_at, promise.due_at, promise.by, at)
            for promise in self.promises
        ]


def _by_person(line: Line) -> bool:
    """Somebody of the team did it, not the app by itself."""
    return line.actor is not None and line.actor != NOBODY and not line.data.get("auto")


# ----- the whole way --------------------------------------------------------------------


def _start(lead: LeadRow, lines: Sequence[Line]) -> tuple[datetime, datetime, Line | None]:
    """When the person asked, when it reached the desk, and the enquiry that made a lead of
    a cold list Inbound (its way as a buyer begins there)."""
    asked = next(
        (
            line
            for line in reversed(lines)
            if line.kind == "repeat" and line.data.get("to_inbound") is True
        ),
        None,
    )
    if asked is not None:
        return asked.at, asked.at, asked
    return lead.received_at or lead.created_at, lead.created_at, None


def tell(lead: LeadRow, lines: Sequence[Line], beside: Beside) -> tuple[LeadPath | None, Calls]:
    """One lead's way, from its lines in the order they were written, and its recorded
    calls. No path: a file brought it here already closed, so nothing of its way was seen."""
    marks = _Marks()
    for line in lines:
        if line.kind == "edited":
            marks.read(line.data)
    calls = _calls(lead.id, lines, marks, beside.synced)
    arrived_at, filed_at, asked = _start(lead, lines)

    source, label, file_name = lead.source, lead.source_label, None
    from_file = source in FILES
    owners: list[tuple[datetime, UUID | None]] = []
    contacts: list[datetime] = []
    from_buyer = [*calls.from_buyer, *beside.wrote.get(lead.id, ())]
    agreed = _Agreed()
    steps: list[tuple[datetime, datetime | None]] = []
    retries: set[str] = set()
    warm_at: datetime | None = None
    closed_by: Line | None = None
    ended: list[Ended] = []
    # When the buyer was spoken to, or wrote: before that no time was agreed with them.
    spoken = min(
        (
            *(call.at for call in calls.tries if call.answered),
            *beside.wrote.get(lead.id, ()),
            *(line.at for line in lines if _is_their_email(line)),
        ),
        default=None,
    )

    def told(at: datetime) -> bool:
        return spoken is not None and spoken <= at

    for line in lines:
        kind, data, at = line.kind, line.data, line.at
        if line.id in marks.undone:
            continue
        if asked is not None and at < filed_at and kind not in WHOSE:
            continue
        if kind == "captured":
            if data.get("import"):
                from_file = True
            name = data.get("import_file")
            file_name = name if isinstance(name, str) else file_name
        elif kind in ("assigned", "reassigned"):
            to = person(data.get("to"))
            if not owners or owners[-1][1] != to:
                owners.append((at, to))
        elif kind == "repeat":
            if _asked_from(data) not in NOT_ENQUIRIES:
                from_buyer.append(at)
        elif kind == "message":
            if _by_person(line) and data.get("failed") is not True:
                contacts.append(at)
        elif kind == "email":
            if _is_their_email(line):
                from_buyer.append(at)
            elif data.get("channel") == "email" and _by_person(line):
                contacts.append(at)
        elif kind == "scheduled":
            if _by_person(line):
                _plan(line, moment(data.get("follow_up_at")), agreed, steps, told(at))
        elif kind == "task":
            _task(line, agreed, steps, contacts, told(at))
        elif kind == "meeting":
            booked = _meeting(line, agreed, steps, contacts)
            warm_at = warm_at or booked
        if kind not in ("result", "stage", "repeat", "captured"):
            continue
        moved_to = data.get("to_kind") if data.get("v") == 2 else data.get("stage")
        moved_from = data.get("from_kind") if data.get("v") == 2 else data.get("from_stage")
        if kind == "repeat" and moved_to is None and data.get("reopened") is True:
            moved_from, moved_to = "lost", "new"  # an older line only says that it did
        placed = data.get("v") == 2 and data.get("source") in (PLACING | BOOKKEEPING)
        if moved_to is not None and moved_to != moved_from:
            if closed_by is not None:
                # Closed before, and back or ended another way now.
                ended.append(_ended(closed_by, at))
            closed_by = line if moved_to in CLOSED_STAGES else None
        letter = data.get("step") in lead.letters and by_app_line(data)
        if moved_to == "interested" and moved_from != "interested" and not placed and not letter:
            warm_at = warm_at or at
        if kind == "result":
            follow = data.get("follow_up_at")
            if data.get("connected") is not True:
                if isinstance(follow, str):
                    retries.add(follow)  # the desk's own next try, agreed with nobody
            elif data.get("meeting_id"):
                agreed.move(at)
                steps.append((at, moment(follow)))
                warm_at = warm_at or at
            else:
                agreed.make(at, moment(follow), line.actor)
        elif kind == "stage" and not placed and _by_person(line) and moved_to != "not_connected":
            following = data.get("next_action_at")
            if data.get("meeting_id"):
                agreed.move(at)
                steps.append((at, moment(following)))
                warm_at = warm_at or at
            elif following not in retries:
                _plan(line, moment(following), agreed, steps, told(at))

    if not owners or owners[-1][1] != lead.owner_person_id:
        # Given before the history says so, or taken away without a line of its own.
        since = lead.assigned_at or (owners[-1][0] if owners else filed_at)
        owners.append((max(since, owners[-1][0]) if owners else since, lead.owner_person_id))
    owners = _taken_up(owners, calls.tries)

    if asked is not None:
        from_file = False
        source = _asked_from(asked.data) or source
        said = asked.data.get("source_label")
        label = said if isinstance(said, str) else None
        file_name = None
    came: Came = "file" if from_file else "hand" if source in BY_HAND else "itself"
    result, result_at = _result(lead, closed_by)
    if asked is not None and closed_by is None:
        result, result_at = "open", None  # that ending is from before they asked again
    if (
        result != "open"
        and closed_by is not None
        and closed_by.data.get("source") == "import"
        and closed_by.at - lead.created_at <= WITH_ITS_FILE
    ):
        return None, calls
    lost = lead.stage == "lost"
    return (
        LeadPath(
            lead_id=lead.id,
            arrived_at=arrived_at,
            filed_at=filed_at,
            source=source_name(source, label, file_name),
            came=came,
            valid=lead.stage != "junk"
            and not (lost and lead.outcome_reason in (NOT_A_LEAD, MERGED_DUPLICATE)),
            result=result,
            result_at=result_at,
            lost_reason=lead.outcome_reason if result == "not_paid" else None,
            amount=beside.amounts.get(lead.id) if result == "paid" else None,
            ended=tuple(ended),
            owners=tuple(owners),
            calls=tuple(call for call in calls.tries if asked is None or call.at >= filed_at),
            contacts=tuple(sorted(contacts)),
            from_buyer=tuple(sorted(at for at in from_buyer if asked is None or at >= filed_at)),
            promises=tuple(agreed.promises),
            steps=tuple(steps),
            warm_at=warm_at,
        ),
        calls,
    )


def _result(lead: LeadRow, closed_by: Line | None) -> tuple[Result, datetime | None]:
    """How the lead ended, and when: the line that closed it says so. The lead's own time is
    only when it got the stage it has, and a new list of stages gives every lead a new one."""
    if lead.stage not in CLOSED_STAGES:
        return "open", None
    at = closed_by.at if closed_by is not None else lead.stage_at or lead.updated_at
    return ("paid" if lead.stage == "won" else "not_paid"), at


def _ended(closed_by: Line, until: datetime) -> Ended:
    data = closed_by.data
    to = data.get("to_kind") if data.get("v") == 2 else data.get("stage")
    reason = data.get("outcome_reason")
    return Ended(
        closed_by.at,
        until,
        "paid" if to == "won" else "not_paid",
        reason if isinstance(reason, str) else None,
    )


def _taken_up(
    owners: Sequence[tuple[datetime, UUID | None]], tries: Sequence[Try]
) -> list[tuple[datetime, UUID | None]]:
    """A lead nobody was given is had by whoever calls it first: in a small company the owner
    works it without giving it to anybody."""
    found: list[tuple[datetime, UUID | None]] = []
    for place, (since, person) in enumerate(owners):
        found.append((since, person))
        if person is not None:
            continue
        until = owners[place + 1][0] if place + 1 < len(owners) else None
        first = next(
            (
                call
                for call in tries
                if call.by is not None and call.at >= since and (until is None or call.at < until)
            ),
            None,
        )
        if first is not None:
            found.append((first.at, first.by))
    return found


def _is_their_email(line: Line) -> bool:
    return line.kind == "email" and line.data.get("direction") == "inbound"


def _plan(
    line: Line,
    due: datetime | None,
    agreed: _Agreed,
    steps: list[tuple[datetime, datetime | None]],
    told: bool,
) -> None:
    """A time a salesperson set for their next call: agreed with the buyer once they have
    spoken, and before that only their own plan."""
    if told:
        agreed.make(line.at, due, line.actor)
    elif due is not None and due > line.at:
        steps.append((line.at, due))


def _task(
    line: Line,
    agreed: _Agreed,
    steps: list[tuple[datetime, datetime | None]],
    contacts: list[datetime],
    told: bool,
) -> None:
    """A task for the lead: a time to speak to the buyer when a person set it after a word
    with them, else a step."""
    data, at = line.data, line.at
    action, due = data.get("action"), moment(data.get("due_at"))
    ours = _by_person(line)
    speaking = data.get("kind") in SPEAKING and told
    if action == "created":
        if speaking and ours:
            agreed.make(at, due, line.actor)
        else:
            steps.append((at, due))
    elif action in ("changed", "snoozed"):
        before = moment(data.get("from_due_at"))
        if before is None or due is None:
            return
        if speaking and ours:
            agreed.move(at, before)
            agreed.make(at, due, line.actor)
        else:
            steps.append((at, due))
    elif action == "cancelled":
        if speaking and due is not None:
            agreed.move(at, due)
    elif action == "done" and ours:
        # They say it is done: nobody is told the buyer was left waiting.
        contacts.append(at)


def _meeting(
    line: Line,
    agreed: _Agreed,
    steps: list[tuple[datetime, datetime | None]],
    contacts: list[datetime],
) -> datetime | None:
    """A meeting is a step; one that took place, or that the buyer didn't come to, was
    contact. Booking one shows interest and takes the place of a time agreed before."""
    data = line.data
    starts = moment(data.get("starts_at"))
    action = data.get("action")
    if action in ("scheduled", "rescheduled"):
        agreed.move(line.at)
        steps.append((line.at, starts))
        return line.at
    if action == "cancelled" and starts is not None:
        agreed.move(line.at, starts)
    if action in ("done", "missed"):
        contacts.append(min(starts, line.at) if starts is not None else line.at)
    return None


def with_heard(path: LeadPath, heard: Iterable[Heard]) -> LeadPath:
    """The lead's way with the calls the AI listened to, in the order they took place."""
    told = tuple(sorted(heard, key=lambda call: call.at))
    return replace(path, heard=told) if told else path
