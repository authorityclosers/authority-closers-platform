"""The weekly test: five of Dipak's own situations, once a week, marked at once.

The questions come from the lessons a seller pinned, was given, practised or saved; Dipak's
starting lessons fill the gap. Each is the lesson's own situation with its three answers. His
file says which answer fits in his word on each one, not in a mark, so the key was read for
every lesson and is kept in ``practice_key.json`` with a digest of the text it was read from.
A lesson whose text has changed since is not asked until its key is read again.

A test keeps its five lessons as they stood when it was started, each with the answer that
fits: lessons brought in later change neither its questions nor how it is marked.

No AI marks anything here, so the test works with the AI off. The first answer counts. A week
starts on Monday, India time.
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Mapping, Sequence
from datetime import datetime, timedelta
from functools import cache
from importlib import resources
from typing import Any, Final
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.ask_dipak import catalogue, library, practice_store
from ac_platform.ask_dipak.practice_store import WEEKLY_TEST, digest, week_of
from ac_platform.practice.models import PracticeAttempt, PracticeResponse

QUESTIONS: Final = 5
REPEATS: Final = 2
LETTERS: Final = "abc"
#: Dipak's "छोटा example" is for the lesson; the test shows his reason only.
_EXAMPLE: Final = "छोटा example"


class NoTest(LookupError):
    """There is no test of this week to answer."""


class NotInTest(ValueError):
    """The lesson is not one of this week's questions."""


@cache
def key() -> dict[str, tuple[int, str]]:
    text = resources.files("ac_platform.ask_dipak").joinpath("practice_key.json").read_text("utf-8")
    return {code: (int(right), str(mark)) for code, (right, mark) in json.loads(text).items()}


def text_digest(lesson: Mapping[str, Any]) -> str:
    """What the key was read from: the situation, the answers and his word on each."""
    options = [part for option in lesson["options"] for part in option[:2]]
    return digest(lesson["scenario"], *options)[:16]


def right_answer(code: str, lessons: Mapping[str, Any]) -> int | None:
    """The answer that fits, or None while this lesson's text has no key."""
    kept, lesson = key().get(code), lessons.get(code)
    if kept is None or lesson is None or len(lesson["options"]) != len(LETTERS):
        return None
    return kept[0] if text_digest(lesson) == kept[1] else None


def pick(
    own: Iterable[Sequence[str]],
    filler: Iterable[Sequence[str]],
    lessons: Mapping[str, Any],
    *,
    recent: Iterable[str] = (),
    seed: str,
) -> list[str]:
    """Five lessons: the seller's own that last week did not ask, then at most two of their
    own again, then starting lessons. The order changes from week to week."""
    asked = set(recent)

    def usable(sources: Iterable[Sequence[str]]) -> list[str]:
        codes = [
            code
            for source in sources
            for code in sorted(dict.fromkeys(source), key=lambda one: digest(seed, one))
            if right_answer(code, lessons) is not None
        ]
        return list(dict.fromkeys(codes))

    mine, others = usable(own), usable(filler)
    again = [code for code in mine if code in asked]
    ranked = [
        *(code for code in mine if code not in asked),
        *again[:REPEATS],
        *(code for code in others if code not in asked),
        *again,
        *others,
    ]
    return list(dict.fromkeys(ranked))[:QUESTIONS]


def order(attempt_id: UUID, code: str) -> list[int]:
    """The answers' order on screen, the same for the whole test."""
    return sorted(range(len(LETTERS)), key=lambda index: digest(attempt_id, code, index))


def reason(why: str) -> str:
    return why.split(_EXAMPLE)[0].strip()


def _asked(chosen: Sequence[str], lessons: Mapping[str, Any]) -> dict[str, Any]:
    """The words and the right answer of each question, kept with the test."""
    return {
        code: {
            "scenario": lessons[code]["scenario"],
            "options": [list(option[:2]) for option in lessons[code]["options"]],
            "cue": lessons[code]["cue"],
            "right": right_answer(code, lessons),
        }
        for code in chosen
    }


def _codes(snapshot: Mapping[str, Any]) -> list[str]:
    return [str(code) for code in snapshot.get("lessons") or []]


def item(
    attempt_id: UUID,
    code: str,
    lessons: Mapping[str, Any],
    given: PracticeResponse | None,
) -> dict[str, Any] | None:
    """One question. Which answer fits, and why, is in it only once it has been answered."""
    lesson = lessons.get(code)
    found = catalogue.question(code)
    if lesson is None or found is None or len(lesson["options"]) != len(LETTERS):
        return None
    shown = order(attempt_id, code)
    out: dict[str, Any] = {
        "lesson_id": code,
        "title": found.label,
        "situation": lesson["scenario"],
        "answers": [
            {"id": LETTERS[place], "text": lesson["options"][index][0]}
            for place, index in enumerate(shown)
        ],
        "result": None,
    }
    if given is not None:
        picked, right = int(given.selections[0]), int(given.feedback["right"])
        out["result"] = {
            "picked": LETTERS[shown.index(picked)],
            "fits": LETTERS[shown.index(right)],
            "right": picked == right,
            "reason": reason(lesson["options"][picked][1]),
            "remember": lesson["cue"],
        }
    return out


def public(
    attempt: PracticeAttempt,
    snapshot: Mapping[str, Any],
    given: Sequence[PracticeResponse],
) -> dict[str, Any]:
    lessons = snapshot.get("asked") or {}
    by_code = {row.item_id: row for row in given}
    items = [
        shown
        for code in _codes(snapshot)
        if (shown := item(attempt.id, code, lessons, by_code.get(code))) is not None
    ]
    return {
        "week": snapshot.get("week"),
        "state": "done" if attempt.state == "completed" else "open",
        "questions": items,
        "answered": len(given),
        "right": right_count(given),
        "total": len(_codes(snapshot)),
    }


def right_count(given: Sequence[PracticeResponse]) -> int:
    return sum(int(row.selections[0]) == int(row.feedback["right"]) for row in given)


def _claim(person_id: UUID, now: datetime) -> str:
    return digest(WEEKLY_TEST, person_id, week_of(now))


async def current(
    db: AsyncSession, *, tenant_id: UUID, person_id: UUID, now: datetime
) -> dict[str, Any] | None:
    """This week's test of this person, or None before it is started."""
    found = await practice_store.find(
        db, tenant_id=tenant_id, person_id=person_id, claim=_claim(person_id, now)
    )
    if found is None:
        return None
    attempt, version = found
    given = (await practice_store.answers(db, [attempt.id])).get(attempt.id, [])
    return public(attempt, version.snapshot, given)


async def start(
    db: AsyncSession,
    *,
    tenant_id: UUID,
    person_id: UUID,
    sources: Iterable[Sequence[str]],
    now: datetime,
) -> dict[str, Any]:
    """Start this week's test, or go on with it: a second start changes nothing."""
    await practice_store.hold(db, person_id)
    standing = await current(db, tenant_id=tenant_id, person_id=person_id, now=now)
    if standing is not None:
        return standing
    lessons = (await library.served(db)).lessons
    before = await practice_store.results(
        db,
        tenant_id=tenant_id,
        people=[person_id],
        family=WEEKLY_TEST,
        since=now - timedelta(days=21),
    )
    week = week_of(now).isoformat()
    chosen = pick(
        sources,
        [catalogue.SUGGESTIONS, tuple(sorted(key()))],
        lessons,
        recent=_codes(before[0][1]) if before else (),
        seed=f"{person_id}{week}",
    )
    if not chosen:
        raise NoTest("no lesson has a key")
    attempt, version = await practice_store.begin(
        db,
        tenant_id=tenant_id,
        person_id=person_id,
        family=WEEKLY_TEST,
        claim=_claim(person_id, now),
        snapshot={"week": week, "lessons": chosen, "asked": _asked(chosen, lessons)},
        now=now,
    )
    return public(attempt, version.snapshot, [])


async def answer(
    db: AsyncSession,
    *,
    tenant_id: UUID,
    person_id: UUID,
    lesson_id: str,
    choice: str,
    now: datetime,
) -> dict[str, Any]:
    """Mark one answer. The first one counts; the same question again shows how it stands."""
    await practice_store.hold(db, person_id)
    found = await practice_store.find(
        db, tenant_id=tenant_id, person_id=person_id, claim=_claim(person_id, now), lock=True
    )
    if found is None:
        raise NoTest("not started")
    attempt, version = found
    codes = _codes(version.snapshot)
    asked = (version.snapshot.get("asked") or {}).get(lesson_id)
    if lesson_id not in codes or asked is None:
        raise NotInTest(lesson_id)
    given = (await practice_store.answers(db, [attempt.id])).get(attempt.id, [])
    if attempt.state != "completed" and all(row.item_id != lesson_id for row in given):
        picked = order(attempt.id, lesson_id)[LETTERS.index(choice)]
        given = [
            *given,
            practice_store.answer(
                db,
                attempt,
                item=lesson_id,
                sequence=len(given) + 1,
                selections=[picked],
                feedback={"right": asked["right"]},
                now=now,
            ),
        ]
        if len(given) == len(codes):
            practice_store.finish(attempt, now)
        await db.flush()
    return public(attempt, version.snapshot, given)
