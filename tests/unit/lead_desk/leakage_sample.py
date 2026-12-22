"""A made-up company for the leakage report: two hundred days of leads, five salespeople,
three courses, and habits that cost sales. The same numbers every time, for the tests and
for the example the screens are built on."""

from __future__ import annotations

import random
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from typing import Final
from uuid import UUID, uuid5

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk.leakage import clock
from ac_platform.lead_desk.leakage.facts import (
    Concern,
    Heard,
    LeadPath,
    Promise,
    Rules,
    Try,
)

SPACE: Final = UUID("5a1e5a1e-0000-4000-8000-000000000001")
NOW: Final = datetime(2026, 12, 22, 9, 30, tzinfo=UTC)
PEOPLE: Final[tuple[tuple[str, float, float, float, float, float], ...]] = (
    # Name; how often a first call is late, a promised call missed, a talk weak, a buyer's
    # worry left open, nothing planned after a talk.
    ("Meera Kulkarni", 0.04, 0.04, 0.05, 0.10, 0.03),
    ("Rohan Deshpande", 0.33, 0.07, 0.08, 0.16, 0.05),
    ("Ishita Banerjee", 0.07, 0.26, 0.08, 0.18, 0.04),
    ("Kabir Sethi", 0.14, 0.08, 0.30, 0.22, 0.05),
    ("Ananya Raghunathan", 0.06, 0.07, 0.10, 0.58, 0.09),
)
COURSES: Final[tuple[tuple[str, float, int], ...]] = (
    ("Spoken English, 3 months", 0.5, 24_000),
    ("Interview coaching", 0.3, 36_000),
    ("Public speaking weekend", 0.2, 48_000),
)
SOURCES: Final[tuple[tuple[str, float, float], ...]] = (
    # Source; its share of leads; how many of them are no leads.
    ("Instagram ads", 0.55, 0.05),
    ("Website", 0.30, 0.03),
    ("Partner list", 0.15, 0.21),
)
SAYS: Final[Mapping[str, tuple[str, ...]]] = {
    "price": ("The fees are a bit too high for me.", "Itna mehenga kyon hai?"),
    "think": ("I will think about it and tell you.", "Main soch ke batata hoon."),
    "details": ("Mail me the syllabus, then we talk.",),
    "family": ("I have to ask my father first.", "Ghar pe pooch ke bataungi."),
    "budget": ("Can I pay in instalments?", "Ek saath itna nahi de sakta, do part mein chalega?"),
    "compare": ("I am also looking at another institute.",),
    "time": ("Not this month, maybe after my exams.",),
    "trust": ("How do I know this really works?",),
}
RULES: Final = Rules(
    hours=work_hours.WorkHours(
        days=(0, 1, 2, 3, 4, 5),
        start=datetime(2026, 1, 1, 10, 0, tzinfo=UTC).time(),
        end=datetime(2026, 1, 1, 19, 0, tzinfo=UTC).time(),
        pause_leads=False,
    ),
    hours_set=True,
    first_call_minutes=15,
    first_call_set=True,
)


def person(index: int) -> UUID:
    return uuid5(SPACE, f"person:{index}")


def _pick(rng: random.Random, rows: tuple[tuple[object, ...], ...]) -> int:
    return rng.choices(range(len(rows)), [float(str(row[1])) for row in rows])[0]


# What buyers bring up, the most frequent first.
WORRIES: Final[Mapping[str, int]] = {
    "price": 36,
    "budget": 19,
    "think": 14,
    "details": 9,
    "family": 7,
    "compare": 4,
    "time": 3,
    "trust": 2,
}
# Why a lead that spoke of it is closed when it doesn't buy.
CLOSED_FOR: Final[Mapping[str, str]] = {
    "price": "price",
    "budget": "price",
    "compare": "chose_other",
    "time": "not_now",
}


def company(leads: int = 6400, days: int = 240, seed: int = 212) -> list[LeadPath]:
    """The company's leads; every habit above lowers the chance that a lead buys."""
    rng = random.Random(seed)  # noqa: S311  (made-up data)
    return [_lead(rng, index, days) for index in range(leads)]


def _lead(rng: random.Random, index: int, days: int) -> LeadPath:
    asked = NOW - timedelta(minutes=rng.randrange(20, days * 1440))
    source, _, junk = SOURCES[_pick(rng, SOURCES)]
    course, _, price = COURSES[_pick(rng, COURSES)]
    seller = rng.randrange(len(PEOPLE))
    base = {
        "lead_id": uuid5(SPACE, f"lead:{index}"),
        "arrived_at": asked,
        "filed_at": asked,
        "source": source,
        "course": course,
    }
    if rng.random() < junk:
        return LeadPath(
            **base, valid=False, result="not_paid", result_at=asked + timedelta(hours=9)
        )  # type: ignore[arg-type]
    way = _Way(rng, seller)
    given: datetime | None = asked + timedelta(minutes=1)
    if rng.random() < 0.03:
        way.chance *= 0.1
        given = None
        if rng.random() < 0.4:
            given = clock.deadline(RULES.hours, asked, rng.randrange(400, 3000))
    if given is None or rng.random() < 0.02:
        way.chance *= 0.05
    else:
        late = rng.random() < PEOPLE[seller][1]
        if late:
            way.chance *= 0.45
        wait = rng.randrange(40, 700) if late else rng.randrange(1, 14)
        way.talk(clock.deadline(RULES.hours, given, wait))
    paid = bool(way.calls) and rng.random() < way.chance
    last = max((call.at for call in way.calls), default=asked)
    if not way.calls:
        ends = asked + timedelta(days=rng.uniform(5, 24))
    elif paid or rng.random() < 0.86:
        ends = last + timedelta(hours=rng.uniform(1, 40))
    else:
        ends = last + timedelta(days=rng.uniform(8, 24))
    still_open = ends > NOW or (not paid and rng.random() < 0.02)
    until = NOW if still_open else ends
    spoke = any(call.answered for call in way.calls)
    why = "no_response"
    if spoke or not way.calls:
        why = (
            CLOSED_FOR.get(way.worry or "")
            or rng.choices(
                ("not_interested", "no_response", "not_now", "chose_other"), (64, 20, 9, 7)
            )[0]
        )
    return LeadPath(
        **base,  # type: ignore[arg-type]
        owners=((asked, None),) if given is None else ((asked, None), (given, person(seller))),
        calls=tuple(call for call in way.calls if call.at <= until),
        heard=tuple(item for item in way.heard if item.at <= until),
        promises=tuple(item for item in way.promises if item.made_at <= until),
        result="open" if still_open else "paid" if paid else "not_paid",
        result_at=None if still_open else ends,
        lost_reason=None if still_open or paid else why,
        amount=price + rng.randrange(-4, 5) * 500 if paid and not still_open else None,
    )


class _Way:
    """One lead's calls with one salesperson, and what they do to its chance to buy."""

    def __init__(self, rng: random.Random, seller: int) -> None:
        self.rng, self.who = rng, person(seller)
        _, _, self.missed, self.weak, self.leaves, self.no_plan = PEOPLE[seller]
        self.chance = 0.26
        self.worry: str | None = None
        self.calls: list[Try] = []
        self.heard: list[Heard] = []
        self.promises: list[Promise] = []

    def talk(self, at: datetime) -> None:
        for _ in range(5):
            answered = self.rng.random() < 0.6
            self.calls.append(Try(at, self.who, True, answered))
            if answered:
                self._spoke(at)
                return
            later = at + timedelta(hours=self.rng.randrange(3, 30))
            at = clock.deadline(RULES.hours, later, self.rng.randrange(1, 200))
        self.chance *= 0.05

    def _spoke(self, at: datetime) -> None:
        rng = self.rng
        first = len(self.heard) == 0
        asked = range(1, 19) if first else (16, 17, 18)
        skills = {
            f"D{number:02d}": rng.choice((3, 4, 4, 5))
            for number in asked
            if number != 3 and rng.random() < 0.88
        }
        if first and rng.random() < self.weak:
            # One habit per talk is weak: mostly the decision never asked for.
            weak = rng.choices((17, 5, 9, 14, 11), (48, 26, 10, 9, 7))[0]
            skills[f"D{weak:02d}"] = rng.choice((1, 2, 2))
            self.chance *= {17: 0.25, 5: 0.35}.get(weak, 0.75)
        concerns: tuple[Concern, ...] = ()
        goes_on = first or (len(self.promises) < 3 and rng.random() < 0.4)
        agreed = goes_on and rng.random() < 0.95
        if first and rng.random() < 0.66:
            key = self.worry = rng.choices(tuple(WORRIES), tuple(WORRIES.values()))[0]
            begins = rng.randrange(60_000, 400_000)
            settled = rng.random() < 0.42
            if not settled and rng.random() < self.leaves:
                agreed = False
                skills["D16"] = rng.choice((1, 2, 2))
                self.chance *= 0.22
            elif not settled:
                agreed = goes_on
                skills["D16"] = max(3, skills.get("D16", 3))
                self.chance *= 0.2 if key == "budget" else 0.85
            concerns = (Concern(key, settled, rng.choice(SAYS[key]), begins, begins + 4200),)
        if rng.random() < 0.92:
            call = uuid5(SPACE, f"call:{at.isoformat()}:{self.who}")
            self.heard.append(Heard(at, self.who, call, skills, concerns, agreed))
        if agreed:
            self._agreed(at)

    def _agreed(self, at: datetime) -> None:
        """A next call both want: planned or forgotten, kept or missed."""
        rng = self.rng
        if rng.random() < self.no_plan:
            self.chance *= 0.45
            if rng.random() < 0.5:
                self.talk(clock.deadline(RULES.hours, at + timedelta(days=rng.randrange(3, 14)), 5))
            return
        due = clock.deadline(
            RULES.hours, at + timedelta(days=rng.randrange(1, 4)), rng.randrange(1, 400)
        )
        self.promises.append(Promise(at, due, self.who))
        if rng.random() >= self.missed:
            self.calls.append(Try(due + timedelta(minutes=rng.randrange(0, 40)), self.who))
            self.calls[-1] = Try(self.calls[-1].at, self.who, True, True)
            self._spoke(self.calls[-1].at)
            return
        self.chance *= 0.4
        if rng.random() < 0.6:
            self.talk(clock.deadline(RULES.hours, due + timedelta(days=rng.randrange(1, 12)), 5))
