"""What went wrong on one lead's way to a sale, judged from its facts alone.

Each reason answers three ways: it happened, it was done well, or it cannot be judged on
this lead (then the lead is in neither group). A person is named only where they had the
lead at that moment; a lead nobody had is the company's own matter.

A lead can show many reasons. All of them stay as evidence, but it counts in money once,
under the first thing that went wrong: nobody had it, nobody called, the first call was
late, a promised call was missed, then what happened in the conversation, then what happened
after it.

For money every lead is judged once per reason, at its first chance of it: its first promise
that came due, its first talk, the first call that asked for a skill. A lead that was over
before that moment is not judged. So a lead that stays open for weeks has no more chances to
go wrong than one that buys the next day, and the two groups can be compared."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from traceback import extract_tb
from typing import Final, Literal
from uuid import UUID

from ac_platform.lead_desk.leakage import clock
from ac_platform.lead_desk.leakage.facts import Concern, Finding, Heard, LeadPath, Rules, Try

Category = Literal["process", "skill", "business"]

FIRST: Final[tuple[str, ...]] = ("unassigned", "never_called", "late_first_call", "missed_promise")
LATER: Final[tuple[str, ...]] = ("no_next_step", "gone_quiet", "routine_incomplete")
# Shown for a person to look at; never an amount.
REVIEW: Final = "rejected_early"
# What buyers say, the clearest first: one buyer who says two things counts under the first.
CONCERNS: Final[tuple[str, ...]] = (
    "price",
    "think",
    "details",
    "family",
    "budget",
    "compare",
    "trust",
    "time",
    "fit",
)
OBJECTIONS: Final[tuple[str, ...]] = tuple(f"objection_{key}" for key in CONCERNS)
SKILLS: Final[tuple[str, ...]] = tuple(f"skill_{number:02d}" for number in range(1, 19))
# Tone and pauses are never scored high enough to compare.
NO_AMOUNT_SKILLS: Final[frozenset[str]] = frozenset({"skill_03"})
# A concern the salesperson handled well and that still stands is the business's to answer.
BUSINESS_OF: Final[dict[str, str]] = {
    "price": "pricing",
    "budget": "payment_options",
    "fit": "course_fit",
    "compare": "weak_offer",
    "trust": "proof",
    "time": "timing",
}
BUSINESS: Final[tuple[str, ...]] = (
    "payment_options",
    "pricing",
    "course_fit",
    "weak_offer",
    "proof",
    "timing",
    "lead_quality",
    "mixed_information",
    "missing_information",
)
REASONS: Final[tuple[str, ...]] = (*FIRST, *LATER, REVIEW, *OBJECTIONS, *SKILLS, *BUSINESS)
# The one business reason a company's own leads can price: those who got a way to pay.
PRICED: Final[frozenset[str]] = frozenset({"payment_options"})
# A lead closed for one of these is the business's to look at.
_CLOSED_FOR: Final[tuple[tuple[str, str], ...]] = (
    ("not_a_fit", "course_fit"),
    ("chose_other", "weak_offer"),
    ("not_now", "timing"),
)
_CONCERNS: Final[frozenset[str]] = frozenset(CONCERNS)
_SKILL_OF: Final[dict[str, str]] = {f"D{key[-2:]}": key for key in SKILLS}
# A skill that was used well: most of them are, so they share one (``first_call_with``).
WELL: Final = Finding(False)
# Leads given up early never bought, and neither did those tried to the end: nothing to
# compare, so it is shown and counted, without an amount.
ROUTINE: Final = "routine_incomplete"
# The reasons that can carry an amount, in the order they happen on a lead's way.
_RANK: Final[dict[str, int]] = {
    key: place
    for place, key in enumerate(
        (*FIRST, *OBJECTIONS, "payment_options", "skill", "no_next_step", "gone_quiet")
    )
}
# Reasons for closing a lead that only a talk with the buyer can give.
NEEDS_A_TALK: Final[frozenset[str]] = frozenset(
    {
        "not_interested",
        "chose_other",
        "declined_offer",
        "decided_not_to_proceed",
        "price",
        "not_now",
        "not_a_fit",
    }
)
WEAK: Final = 2
STRONG: Final = 4
# A call this much before the promised time is the promised call.
EARLY: Final = timedelta(hours=2)
# What the seller plans right after a call is saved a little later.
PLANNED_WITHIN: Final = timedelta(hours=24)
# A call and what was heard in it are the same call when they begin this close together.
SAME_CALL: Final = timedelta(minutes=30)


def fault(error: Exception) -> str:
    """What went wrong and where, for the log. The error's own words are left out: they can
    repeat what somebody typed or said."""
    last = extract_tb(error.__traceback__)[-1]
    return f"{type(error).__name__} in {last.name}, line {last.lineno}"


def category_of(reason: str) -> Category:
    if reason in BUSINESS:
        return "business"
    if reason in OBJECTIONS or reason in SKILLS:
        return "skill"
    return "process"


def rank(reason: str) -> int | None:
    """The reason's place on a lead's way, None when it never carries an amount."""
    if reason in SKILLS:
        return None if reason in NO_AMOUNT_SKILLS else _RANK["skill"]
    return _RANK.get(reason)


@dataclass(frozen=True, slots=True)
class Judged:
    path: LeadPath
    # All that happened on its way, for the lists of leads.
    found: dict[str, Finding]
    # Each reason at the lead's first chance of it: what the amounts compare.
    first: dict[str, Finding]
    # The one reason this lead counts under in money.
    primary: str | None

    def hit(self, reason: str) -> bool:
        finding = self.found.get(reason)
        return finding is not None and finding.hit


@dataclass(slots=True)
class _Way:
    """One lead's way, in order, up to its result."""

    path: LeadPath
    rules: Rules
    end: datetime
    given: tuple[datetime, UUID] | None
    tries: list[Try]
    talks: list[Try]
    heard: list[Heard]
    # Every moment a person of the team was in touch, or the buyer was.
    touched: list[datetime]
    found: dict[str, Finding] = field(default_factory=dict)
    first: dict[str, Finding] = field(default_factory=dict)

    def note(self, reason: str, finding: Finding) -> None:
        self.first[reason] = finding

    def over_after(self, at: datetime) -> datetime:
        """When the lead was closed the next time after this moment, for good or not."""
        return next((rest.at for rest in self.path.ended if rest.at >= at), self.end)

    def was_closed(self, at: datetime) -> bool:
        return any(rest.at <= at < rest.until for rest in self.path.ended)

    def waited(self, since: datetime, until: datetime) -> int:
        """Work minutes the lead waited: none while it was closed."""
        hours = self.rules.hours
        minutes = clock.waited(hours, since, until)
        for rest in self.path.ended:
            low, high = max(since, rest.at), min(until, rest.until)
            if low < high:
                minutes -= clock.waited(hours, low, high)
        return minutes

    def limit(self, since: datetime, minutes: int) -> datetime:
        """When the lead had waited this many of them."""
        hours = self.rules.hours
        found = clock.deadline(hours, since, minutes)
        for rest in self.path.ended:
            if rest.at >= found or rest.until <= since:
                continue
            minutes -= clock.waited(hours, since, max(since, rest.at))
            since = rest.until
            found = clock.deadline(hours, since, minutes)
        return found


def judge(path: LeadPath, rules: Rules, now: datetime) -> Judged:
    """Every reason that can be judged on this lead, and the one it counts under."""
    end = path.result_at if path.result != "open" and path.result_at is not None else now
    calls = [call for call in path.calls if call.at <= end]
    calls.sort(key=lambda call: call.at)
    way = _Way(
        path,
        rules,
        end,
        next(
            ((at, person) for at, person in path.owners if person is not None and at <= end), None
        ),
        [call for call in calls if call.out],
        [call for call in calls if call.answered],
        sorted([item for item in path.heard if item.at <= end], key=lambda item: item.at),
        _touched(path, end),
    )
    _share(way)
    _first_call(way)
    _promises(way)
    _next_step(way)
    _quiet(way)
    _routine(way)
    _rejected(way)
    _skills(way)
    _concerns(way)
    for reason, finding in way.first.items():
        if finding.hit or reason not in way.found:
            way.found[reason] = finding
    return Judged(path, way.found, way.first, primary(way.first))


def primary(first: dict[str, Finding]) -> str | None:
    """The first thing that went wrong. In one conversation the weakest skill is the cause;
    with two equally weak, the one the call needed first."""
    weak = [
        (finding.figure or 0.0, key)
        for key, finding in first.items()
        if finding.hit and key in SKILLS and key not in NO_AMOUNT_SKILLS
    ]
    candidates = [
        (place, key)
        for key, finding in first.items()
        if finding.hit and key not in SKILLS and (place := rank(key)) is not None
    ]
    if weak:
        candidates.append((_RANK["skill"], min(weak)[1]))
    return min(candidates)[1] if candidates else None


def _touched(path: LeadPath, end: datetime | None) -> list[datetime]:
    moments = {*(call.at for call in path.calls), *path.contacts, *path.from_buyer}
    return sorted(moments if end is None else (at for at in moments if at <= end))


def _share(way: _Way) -> None:
    """Whether somebody was given the lead in time."""
    path, rules = way.path, way.rules
    if path.came != "itself":
        return
    if way.waited(path.filed_at, way.end) <= rules.share_minutes:
        return  # closed, or still inside the time
    until = way.end if way.given is None else max(way.given[0], path.filed_at)
    minutes = way.waited(path.filed_at, until)
    if way.given is not None and minutes <= rules.share_minutes:
        way.note("unassigned", Finding(False, None, until, minutes))
        return
    limit = way.limit(path.filed_at, rules.share_minutes)
    way.note("unassigned", Finding(True, None, limit, minutes))


def _first_call(way: _Way) -> None:
    """Whether anybody called, and whether the first call came in time. A first call tried
    counts, answered or not: a buyer who doesn't pick up is nobody's fault."""
    path, rules, given = way.path, way.rules, way.given
    if path.came == "file" or given is None:
        return
    if way.waited(path.filed_at, way.end) <= rules.first_call_minutes:
        return  # closed, or still inside the time
    limit = way.limit(path.filed_at, rules.first_call_minutes)
    begun = [calls[0].at for calls in (way.tries, way.talks) if calls]
    first = min(begun) if begun else None
    if first is None:
        if any(at <= way.end for at in path.contacts):
            return  # worked another way: not called, but not left alone either
        person = path.owner_at(limit)
        if person is None and way.waited(given[0], way.end) > rules.first_call_minutes:
            person = given[1]  # got it late, and had the time to call
        minutes = way.waited(path.filed_at, way.end)
        way.note("never_called", Finding(True, person, limit, minutes))
        return
    way.note("never_called", Finding(False, given[1], first))
    if path.came != "itself" or first < path.filed_at:
        return  # somebody spoke to them before the lead came in: no wait to measure
    minutes = way.waited(path.filed_at, first)
    way.note(
        "late_first_call",
        Finding(
            minutes > rules.first_call_minutes, path.owner_at(min(limit, first)), first, minutes
        ),
    )


def _promises(way: _Way) -> None:
    """Calls agreed with the buyer: kept, or missed. A time moved before it was due was
    neither, nor one the lead didn't live to see. A try keeps it, answered or not, and so
    does speaking to the buyer before the time."""
    path, rules = way.path, way.rules
    if not path.promises:
        return
    for promise in sorted(path.promises, key=lambda item: item.due_at):
        if promise.moved_at is not None and promise.moved_at <= promise.due_at:
            continue
        begin = promise.due_at - EARLY
        over = way.over_after(promise.made_at)
        if begin > over:
            continue  # the lead was over, or it isn't due yet
        limit = clock.in_time(rules.hours, promise.due_at, rules.grace_minutes)
        kept = any(begin <= at < limit and at > promise.made_at for at in way.touched) or any(
            promise.made_at < call.at < limit for call in way.talks
        )
        if not kept and limit > over:
            continue  # closed or still open inside the hour that counts as kept
        person = path.owner_at(promise.due_at) or promise.by
        if kept:
            finding = Finding(False, person, promise.due_at)
        else:
            after = next((at for at in _touched(path, None) if at >= limit), None)
            finding = Finding(
                True,
                person,
                promise.due_at,
                None if after is None else way.waited(promise.due_at, after),
            )
        if "missed_promise" not in way.first:
            way.note("missed_promise", finding)
        if not kept:
            way.found["missed_promise"] = finding
            return


def _next_step(way: _Way) -> None:
    """After a talk with the buyer, something planned by the end of the next work day: a
    call, a task, a meeting. In money only after a call that was heard and ended with a next
    step both sides wanted; where no step was agreed, that is the talk's own matter."""
    path, rules = way.path, way.rules
    for index, talk in enumerate(way.talks):
        limit = clock.deadline(rules.hours, talk.at + PLANNED_WITHIN, 0)
        if limit > way.over_after(talk.at) or way.was_closed(talk.at):
            continue  # closed before then or already, or the day isn't over
        heard = next((item for item in way.heard if abs(item.at - talk.at) <= SAME_CALL), None)
        if heard is not None and not heard.next_step:
            continue
        planned = (
            any(promise.made_at <= limit and promise.due_at > talk.at for promise in path.promises)
            or any(made <= limit and (due is None or due > talk.at) for made, due in path.steps)
            or any(talk.at < at <= limit for at in way.touched)
        )
        finding = Finding(not planned, talk.by or path.owner_at(talk.at), talk.at, None, heard)
        if heard is not None and "no_next_step" not in way.first:
            way.note("no_next_step", finding)
        # Without a recording a later talk says enough: they did go on.
        if not planned and (heard is not None or index + 1 == len(way.talks)):
            way.found.setdefault("no_next_step", finding)


def _quiet(way: _Way) -> None:
    """An interested lead nobody touched for days, with no later call agreed. While it was
    closed nobody had to; once it is back the days begin again."""
    path, rules = way.path, way.rules
    starts = [at for at in (path.warm_at, way.talks[0].at if way.talks else None) if at is not None]
    if not starts:
        return
    allowed = timedelta(days=rules.quiet_days)
    for before, after, end in _gaps(way, min(starts)):
        begin = max(
            (
                promise.due_at
                for promise in path.promises
                if promise.made_at <= before + PLANNED_WITHIN and promise.due_at > before
            ),
            default=before,
        )
        # A call agreed for after the end, however far off, is not added to: the calendar ends.
        if begin >= end or (at := begin + allowed) >= end:
            continue  # closed before it could go quiet, or not long enough yet
        quiet = after > at
        finding = Finding(
            quiet,
            path.owner_at(at),
            at if quiet else after,
            (after - begin).days if quiet else None,
        )
        if "gone_quiet" not in way.first:
            way.note("gone_quiet", finding)
        if quiet:
            way.found["gone_quiet"] = finding
            return


def _gaps(way: _Way, since: datetime) -> Iterator[tuple[datetime, datetime, datetime]]:
    """Each time between two contacts while the lead was open, and when it was closed next."""
    begins = [since, *(rest.until for rest in way.path.ended if rest.until > since)]
    for begin in begins:
        if way.was_closed(begin):
            continue
        over = way.over_after(begin)
        moments = [begin, *(at for at in way.touched if begin < at < over), over]
        for before, after in zip(moments, moments[1:], strict=False):
            yield before, after, over


def _routine(way: _Way) -> None:
    """Given up before the company's own number of tries. Only where the buyer never said no."""
    path, rules = way.path, way.rules
    if rules.routine_tries is None or path.result != "not_paid":
        return
    if path.lost_reason != "no_response":
        return
    way.found[ROUTINE] = Finding(
        len(way.tries) < rules.routine_tries, path.owner_at(way.end), path.result_at, len(way.tries)
    )


def _rejected(way: _Way) -> None:
    """Closed for a reason only the buyer can give, without a word with the buyer; or right
    after a call where both agreed on a next step. For a person to look at, never blame."""
    path = way.path
    if path.result != "not_paid" or path.lost_reason not in NEEDS_A_TALK:
        return
    spoke = bool(way.talks or path.from_buyer or path.contacts or way.heard)
    agreed = way.heard[-1] if way.heard and way.heard[-1].next_step else None
    cut_short = (
        agreed is not None
        and path.result_at is not None
        and path.result_at - agreed.at <= timedelta(days=2)
        and not any(agreed.at < call.at <= path.result_at for call in path.calls)
    )
    way.found[REVIEW] = Finding(
        not spoke or cut_short,
        path.owner_at(way.end),
        path.result_at,
        None,
        agreed if cut_short else None,
    )


def _skills(way: _Way) -> None:
    """Each skill on the first call that asked for it. In between (3 of 5) is neither."""
    seen: set[str] = set()
    first = way.first
    for heard in way.heard:
        for dimension, score in heard.skills.items():
            if dimension in seen or (key := _SKILL_OF.get(dimension)) is None:
                continue
            seen.add(dimension)
            if score <= WEAK:
                first[key] = Finding(True, heard.by, heard.at, score, heard)
            elif score >= STRONG:
                first[key] = WELL


def first_call_with(path: LeadPath, skill: str) -> Finding | None:
    """The first call that asked for this skill, and its score."""
    dimension = f"D{skill[-2:]}"
    calls = [heard for heard in path.heard if dimension in heard.skills]
    if not calls:
        return None
    heard = min(calls, key=lambda item: item.at)
    score = heard.skills[dimension]
    return Finding(score <= WEAK, heard.by, heard.at, score, heard)


def _handled(heard: Heard) -> bool:
    """The salesperson did their part: a good answer to it, or a next step agreed."""
    score = heard.skills.get("D16")
    if score is not None and score <= WEAK:
        return False
    return heard.next_step or (score is not None and score >= STRONG)


def _concerns(way: _Way) -> None:
    """Each thing the buyer held against buying, in the call it first came up: answered,
    handled but still standing (the business's to solve), or left open without a next step."""
    path = way.path
    said: dict[str, tuple[Heard, Concern]] = {}
    last: dict[str, tuple[Heard, Concern]] = {}
    for heard in way.heard:
        for concern in heard.concerns:
            if concern.key in _CONCERNS:
                said.setdefault(concern.key, (heard, concern))
                last[concern.key] = (heard, concern)
    for key, (heard, concern) in said.items():
        handled = concern.resolved or _handled(heard)
        way.note(f"objection_{key}", Finding(not handled, heard.by, heard.at, None, heard, concern))
        business = BUSINESS_OF.get(key)
        if business in PRICED:
            if handled:
                person = heard.by if concern.resolved else None
                way.note(
                    business,
                    Finding(not concern.resolved, person, heard.at, None, heard, concern),
                )
        elif business is not None:
            # What still stands is what the last call that spoke of it left standing.
            heard, concern = last[key]
            if concern.resolved or _handled(heard):
                way.found[business] = Finding(
                    not concern.resolved, None, heard.at, None, heard, concern
                )
    if path.result == "not_paid":
        for reason, business in _CLOSED_FOR:
            if path.lost_reason == reason:
                finding = way.found.get(business)
                if finding is None or not finding.hit:
                    way.found[business] = Finding(True, None, path.result_at)
