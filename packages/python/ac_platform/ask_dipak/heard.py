"""Was a pinned lesson heard in real calls? Read from the reports that are already there.

A finished report says, for eight parts of selling and for each objection, what it heard and
where. ``how_to_improve`` sends a report's weak part to Dipak's lessons; this reads the same
table backwards: which part of a report can hear a lesson. Nothing is sent to an AI and no
report is written again.

The report listens to a part of the call, not to one sentence, so each answer names that part.
A lesson no report listens for says so (``cannot_hear``) and the seller's own word stands. A
lesson that was not heard is "not heard yet", never a failure, and a call where the moment did
not come counts against nobody.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Final, Literal

from ac_platform.ask_dipak import catalogue
from ac_platform.ask_dipak.how_to_improve import OBJECTIONS, SKILLS
from ac_platform.ask_dipak.practice_store import IST
from ac_platform.conversation_intelligence.sensitive_segments import WITHHELD_MARKER

WINDOW: Final = timedelta(days=28)
MOMENTS: Final = 3
State = Literal["heard", "not_heard", "no_moment", "no_calls", "cannot_hear"]

#: Which part of a report listens for a lesson's group of codes. Lessons about mindset,
#: opening, follow-up messages, cold starts, leadership and growth have none.
_GROUPS: Final[Mapping[str, str]] = {
    "RP": "human_connection_trust",
    "TP": "communication_tonality",
    "LI": "discovery_deep_understanding",
    "AQ": "discovery_deep_understanding",
    "PG": "discovery_deep_understanding",
    "CS": "discovery_deep_understanding",
    "IM": "problem_impact_desire",
    "DM": "qualification",
    "DP": "qualification",
    "MS": "solution_relevance_presentation",
    "EX": "solution_relevance_presentation",
    "OB": "certainty_objection_intelligence",
    "CL": "closing_decision_management",
    "NX": "closing_decision_management",
}
_NEW: Final[Mapping[str, tuple[str, ...]]] = {
    "human_connection_trust": ("NEW-005", "NEW-006", "NEW-007", "NEW-008", "NEW-009"),
    "discovery_deep_understanding": ("NEW-010", "NEW-013", "NEW-014", "NEW-015", "NEW-016"),
    "problem_impact_desire": ("NEW-017", "NEW-018", "NEW-019", "NEW-020", "NEW-021"),
    "qualification": ("NEW-022", "NEW-023", "NEW-024"),
    "solution_relevance_presentation": ("NEW-025", "NEW-026", "NEW-027", "NEW-028"),
    "certainty_objection_intelligence": ("NEW-030",),
    "closing_decision_management": ("NEW-034",),
}
_PARTS: Final[Mapping[str, str]] = {
    **{code: part for part, codes in _NEW.items() for code in codes},
    **{code: part for part, codes in SKILLS.items() for code in codes},
}
#: What a report listens for, in a seller's words: "The report listens for ...".
KINDS: Final[Mapping[str, str]] = {
    "price_concern": "your answer when the price is too high",
    "affordability_gap": "your answer when they can’t pay now",
    "time_constraint": "your answer when they have no time",
    "stall": "your answer when they want to think about it",
    "competitor_or_status_quo": "your answer when they already have someone",
    "decision_maker_absent": "your answer when someone else decides",
    "trust_concern": "your answer when they are not sure about you",
}
PARTS: Final[Mapping[str, str]] = {
    "human_connection_trust": "how you built trust",
    "communication_tonality": "how you spoke",
    "discovery_deep_understanding": "the questions you asked",
    "qualification": "their need, their budget and who decides",
    "problem_impact_desire": "what the problem costs them",
    "solution_relevance_presentation": "how you showed what helps them",
    "certainty_objection_intelligence": "how you answered a doubt",
    "closing_decision_management": "the next step you agreed",
}
_HEARD: Final = frozenset({"strongly_demonstrated", "observed"})
_ANSWERED: Final = frozenset({"answered", "question_back"})


@dataclass(frozen=True, slots=True)
class Ear:
    """What can hear a lesson: an objection of these kinds, else a part of the report."""

    kinds: tuple[str, ...]
    part: str | None

    @property
    def label(self) -> str | None:
        if self.kinds:
            return KINDS[self.kinds[0]]
        return PARTS[self.part] if self.part else None


def ear(code: str) -> Ear:
    # Best first: the objection this lesson is offered first for.
    kinds = tuple(
        kind
        for _, kind in sorted(
            (codes.index(code), kind)
            for kind, codes in OBJECTIONS.items()
            if kind in KINDS and code in codes
        )
    )
    # A lesson for one objection is heard when that objection comes, not in the whole part.
    return Ear(kinds, None if kinds else _PARTS.get(code, _GROUPS.get(code[:2])))


@dataclass(frozen=True, slots=True)
class Moment:
    heard: bool
    start_ms: int
    end_ms: int
    quote: str
    said: str | None


def _ref(refs: Any) -> tuple[int, int, str] | None:
    """The first place that may be shown: a quote with its second, never a withheld one."""
    for ref in refs if isinstance(refs, list) else []:
        if not isinstance(ref, Mapping):
            continue
        quote, start, end = ref.get("quote"), ref.get("start_ms"), ref.get("end_ms")
        if (
            isinstance(quote, str)
            and quote.strip()
            and WITHHELD_MARKER not in quote
            and type(start) is int
            and start >= 0
        ):
            until = end if type(end) is int and end > start else start
            return start, until, " ".join(quote.split())[:300]
    return None


def _words(value: Any) -> str | None:
    if not isinstance(value, str) or not value.strip() or WITHHELD_MARKER in value:
        return None
    return " ".join(value.split())[:300]


def listen(report: Mapping[str, Any], by: Ear) -> Moment | None:
    """The moment for this lesson on one call, or None when it did not come."""
    if by.kinds:
        call_map = report.get("call_map")
        rows = call_map.get("objections") if isinstance(call_map, Mapping) else None
        missed: Moment | None = None
        for row in rows if isinstance(rows, list) else []:
            if not isinstance(row, Mapping) or row.get("kind") not in by.kinds:
                continue
            answered = row.get("handling") in _ANSWERED
            place = (_ref(row.get("reply")) if answered else None) or _ref(row.get("evidence"))
            if place is None:
                continue
            moment = Moment(answered, *place, _words(row.get("text")))
            if answered:
                return moment
            missed = missed or moment
        return missed
    for row in report.get("dimensions") or []:
        if not isinstance(row, Mapping) or row.get("dimension_id") != by.part:
            continue
        place = _ref(row.get("evidence"))
        state = row.get("call_state")
        if place is None or state not in {*_HEARD, "needs_attention"}:
            return None
        return Moment(state in _HEARD, *place, _words(row.get("observation")))
    return None


@dataclass(frozen=True, slots=True)
class Call:
    submission_id: str
    name: str
    at: datetime
    report: Mapping[str, Any]


def lesson_heard(
    code: str,
    calls: Sequence[Call],
    own: Mapping[str, Any],
    *,
    with_words: bool,
) -> dict[str, Any]:
    """One lesson over these calls (newest first), beside the seller's own word."""
    by = ear(code)
    found = catalogue.question(code)
    out: dict[str, Any] = {
        "question_id": code,
        "title": found.label if found else code,
        "category": found.category_name if found else None,
        "part": by.label,
        "calls_heard": 0,
        "calls_with_moment": 0,
        "moments": [],
        "own": dict(own),
    }
    if by.label is None:
        return {**out, "state": "cannot_hear"}
    if not calls:
        return {**out, "state": "no_calls"}
    moments = [(call, moment) for call in calls if (moment := listen(call.report, by)) is not None]
    heard = [pair for pair in moments if pair[1].heard]
    state: State = "heard" if heard else "not_heard" if moments else "no_moment"
    shown = (heard or moments)[:MOMENTS]
    return {
        **out,
        "state": state,
        "calls_heard": len(heard),
        "calls_with_moment": len(moments),
        "moments": [
            {
                "submission_id": call.submission_id,
                "call": call.name,
                # The day is India's: a call at one in the night is not of the day before.
                "at": call.at.astimezone(IST).isoformat(),
                "start_ms": moment.start_ms,
                "end_ms": moment.end_ms,
                "heard": moment.heard,
                # A team reader gets where it is; the words stay on the report itself.
                "quote": moment.quote if with_words else None,
                "said": moment.said if with_words else None,
            }
            for call, moment in shown
        ],
    }


def fold(
    codes: Iterable[str],
    calls: Sequence[Call],
    own: Mapping[str, Mapping[str, Any]],
    *,
    with_words: bool = True,
) -> dict[str, Any]:
    none = {"yes": 0, "partly": 0, "not_yet": 0, "no_opportunity": 0}
    return {
        "days": WINDOW.days,
        "calls_read": len(calls),
        "lessons": [
            lesson_heard(code, calls, {**none, **own.get(code, {})}, with_words=with_words)
            for code in codes
        ],
    }
