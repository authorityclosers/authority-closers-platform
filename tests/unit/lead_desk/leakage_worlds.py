"""Random made-up companies where the truth is known: which problems cost sales, and how many.

Every lead first gets the life it would have had: it buys on some day, or it is lost later. Then
its way is played out until that day, with problems at each company's own rates. A problem stops
a sale only with the share ``harm`` gives it, so with no harm at all nothing on a lead's way
has any effect on whether it buys, and an amount in the report is a false one."""

from __future__ import annotations

import random
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Final
from uuid import UUID

from ac_platform.lead_desk.leakage import clock
from ac_platform.lead_desk.leakage.facts import Concern, Heard, LeadPath, Promise, Rules, Try

NOW: Final = datetime(2026, 12, 22, 9, 30, tzinfo=UTC)
RULES: Final = Rules()
DAYS: Final = 135 + 10
KEYS: Final = ("price", "think", "details", "family", "budget", "compare", "trust", "time")


@dataclass(slots=True)
class World:
    paths: list[LeadPath]
    rules: Rules = RULES
    # The leads that would have bought, and the first problem on their way that stopped it.
    stopped: dict[UUID, str] = field(default_factory=dict)


def _uuid(rng: random.Random) -> UUID:
    return UUID(int=rng.getrandbits(128), version=4)


def world(seed: int, leads: int = 1500, harm: Mapping[str, float] | None = None) -> World:
    rng = random.Random(seed)  # noqa: S311  (made-up data)
    harm = harm or {}
    people = [
        # Id, how well they sell, how often they are late, miss a promise, talk weakly, plan
        # nothing.
        (
            _uuid(rng),
            rng.lognormvariate(0, 0.35),
            rng.uniform(0.05, 0.5),
            rng.uniform(0.05, 0.4),
            rng.uniform(0.03, 0.3),
            rng.uniform(0.03, 0.4),
        )
        for _ in range(rng.randint(2, 8))
    ]
    courses = [
        (f"Course {number}", rng.lognormvariate(0, 0.4), rng.randrange(8, 90) * 1000)
        for number in range(rng.randint(1, 4))
    ]
    sources = [
        (f"Source {number}", rng.lognormvariate(0, 0.4)) for number in range(rng.randint(1, 4))
    ]
    base = rng.uniform(0.05, 0.2)
    nobody, never = rng.uniform(0, 0.12), rng.uniform(0, 0.12)
    made = World([])
    for _ in range(leads):
        asked = NOW - timedelta(minutes=rng.randrange(10, DAYS * 1440))
        person = rng.choice(people)
        course, source = rng.choice(courses), rng.choice(sources)
        chance = min(0.9, base * person[1] * course[1] * source[1])
        buys = rng.random() < chance
        lost_on = asked + timedelta(days=2 + rng.expovariate(1 / 14))
        ends = asked + timedelta(days=rng.expovariate(1 / 9)) if buys else lost_on
        fate = _Fate(_uuid(rng), rng, harm, made, buys, ends, lost_on)
        made.paths.append(
            _way(rng, fate, asked, person, course, source[0], nobody=nobody, never=never)
        )
    return made


@dataclass(slots=True)
class _Fate:
    lead_id: UUID
    rng: random.Random
    harm: Mapping[str, float]
    made: World
    buys: bool
    ends: datetime
    lost_on: datetime
    first: str | None = None

    def hurt(self, reason: str, at: datetime) -> None:
        """A problem happened: with its share of harm the sale is gone, and the lead stays
        until the day it is lost."""
        if at >= self.ends:
            return
        first = self.first is None
        self.first = self.first or reason
        if self.buys and self.rng.random() < self.harm.get(reason, 0.0):
            self.buys = False
            self.ends = max(self.lost_on, at + timedelta(hours=1))
            if first:
                self.made.stopped[self.lead_id] = reason


def _way(
    rng: random.Random,
    fate: _Fate,
    asked: datetime,
    person: tuple[UUID, float, float, float, float, float],
    course: tuple[str, float, int],
    source: str,
    *,
    nobody: float,
    never: float,
) -> LeadPath:
    who, _, late, miss, weak, no_plan = person
    hours = RULES.hours
    calls: list[Try] = []
    heard: list[Heard] = []
    promises: list[Promise] = []
    steps: list[tuple[datetime, datetime | None]] = []
    owners: list[tuple[datetime, UUID | None]] = [(asked, None)]
    given: datetime | None = asked + timedelta(minutes=1)
    if rng.random() < nobody:
        given = (
            None if rng.random() < 0.5 else clock.deadline(hours, asked, rng.randrange(60, 3000))
        )
        fate.hurt("unassigned", clock.deadline(hours, asked, 16))
    if given is not None and given < fate.ends:
        owners.append((given, who))
        if rng.random() < never:
            fate.hurt("never_called", clock.deadline(hours, given, 16))
        else:
            slow = rng.random() < late
            at = clock.deadline(
                hours, given, rng.randrange(30, 900) if slow else rng.randrange(1, 13)
            )
            if slow:
                fate.hurt("late_first_call", clock.deadline(hours, given, 16))
            while at < fate.ends and len(calls) < 14:
                answered = rng.random() < 0.55
                calls.append(Try(at, who, True, answered))
                if not answered:
                    at = clock.deadline(hours, at + timedelta(days=rng.uniform(0.2, 6)), 5)
                    continue
                agreed = _talk(rng, fate, at, who, weak, heard)
                if agreed and rng.random() >= no_plan:
                    due = clock.deadline(hours, at + timedelta(days=rng.uniform(1, 6)), 5)
                    promises.append(Promise(at, due, who))
                    if rng.random() < miss:
                        fate.hurt("missed_promise", clock.deadline(hours, due, 62))
                        at = clock.deadline(hours, due + timedelta(days=rng.uniform(1, 15)), 5)
                    else:
                        at = due + timedelta(minutes=rng.randrange(0, 40))
                    continue
                if agreed:
                    fate.hurt("no_next_step", clock.deadline(hours, at + timedelta(days=1), 1))
                at = clock.deadline(hours, at + timedelta(days=rng.uniform(1.5, 16)), 5)
    result, result_at = ("paid" if fate.buys else "not_paid"), fate.ends
    still_open = fate.ends > NOW or (not fate.buys and rng.random() < 0.08)
    until = NOW if still_open else fate.ends
    return LeadPath(
        lead_id=fate.lead_id,
        arrived_at=asked,
        filed_at=asked,
        source=source,
        course=course[0],
        result="open" if still_open else result,  # type: ignore[arg-type]
        result_at=None if still_open else result_at,
        lost_reason=None if still_open or fate.buys else rng.choice(("price", "no_response")),
        amount=course[2] if fate.buys and not still_open else None,
        owners=tuple(owners),
        calls=tuple(call for call in calls if call.at <= until),
        heard=tuple(item for item in heard if item.at <= until),
        promises=tuple(item for item in promises if item.made_at <= until),
        steps=tuple(steps),
    )


def _talk(
    rng: random.Random,
    fate: _Fate,
    at: datetime,
    who: UUID,
    weak: float,
    heard: list[Heard],
) -> bool:
    skills = {
        f"D{number:02d}": rng.choice((3, 4, 4, 5))
        if rng.random() >= weak / 3
        else rng.choice((1, 2))
        for number in range(1, 19)
        if rng.random() < 0.7
    }
    agreed = rng.random() < 0.7
    concerns: tuple[Concern, ...] = ()
    if rng.random() < 0.5:
        key = rng.choice(KEYS)
        concerns = (Concern(key, rng.random() < 0.4),)
        if not concerns[0].resolved and (skills.get("D16", 3) <= 2 or not agreed):
            fate.hurt(f"objection_{key}", at + timedelta(minutes=5))
    if skills.get("D05", 3) <= 2:
        fate.hurt("skill_05", at + timedelta(minutes=5))
    if rng.random() < 0.8:
        heard.append(Heard(at, who, None, skills, concerns, agreed))
    return agreed
