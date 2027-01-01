"""Training a new seller from the company's own answers (a customer's founder, 26 Dec 2026;
owner's order, 27 Dec 2026).

A path of seven days made only of approved answers the whole team may read. The owner moves,
adds and removes them, marks the ones a seller must know, and writes the questions of the
checks with their wrong answers. Nothing here is written by an AI and nothing is marked by one:
an answer is right when it is the one the owner wrote as right.

Everything is off until the owner switches it on (``seller_path`` in the Lead Desk settings,
beside the brain's own switch). ``may_call`` is what Start calling asks.

Where it is kept, without a table of its own:

- the path and each question: versions in the brain's store, behind the entry nobody holds;
- who is on the path, since when, and who let them call: the settings;
- what a person read and answered: their practice rows (``practice_store``), which the database
  never lets anybody change. They hold ids and marks, never a word of an answer.

An answer that ends, is put away or becomes the owner's alone leaves the path by itself, for
everybody, and nothing tells the seller that it was there. When the words of an answer change,
its question rests until somebody who may say yes looks at it again, and whoever learned the
old words gets one "This changed" step. Nothing done is done again.

A must-know has a question. One whose question rests holds nobody up, and the owner gets one
line to look at it. A must-know that comes later is learned too: whoever was Ready is not until
they have it right, and calls that were opened stay open.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any, Final
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.ask_dipak import founders_brain as brain
from ac_platform.ask_dipak import founders_brain_asks as asks
from ac_platform.ask_dipak import founders_brain_match as match
from ac_platform.ask_dipak import founders_brain_notice as notice
from ac_platform.ask_dipak import founders_brain_review as review
from ac_platform.ask_dipak import practice_store
from ac_platform.lead_desk.models import LeadDeskSettings
from ac_platform.practice.models import PracticeAttempt, PracticeResponse
from ac_platform.tenancy.roles import can

FAMILY: Final = "sales_xray_seller_path"
PATH_KEY: Final = "founders-brain-path:"
PATH_KIND: Final = "seller_path"
CHECK_KEY: Final = "founders-brain-check:"
CHECK_KIND: Final = "seller_path_question"
HREF: Final = "/ask-dipak?view=train"

DAYS: Final = 7
A_DAY: Final = 40
PROPOSED: Final = 8
LEAST, MOST = 3, 5
WRONG: Final = (2, 3)
MAX_OPTION: Final = 160
MAX_TITLE: Final = 60
MOST_PEOPLE: Final = 200
LETTERS: Final = "abcd"
_CHUNK: Final = 7000
_FIRST: Final = 10

TITLES: Final[tuple[str, ...]] = (
    "Our story and what we sell",
    "Who buys, and who does not",
    "Price, payment and dates",
    "The first talk",
    "The call",
    "When they bargain or wait",
    "Follow-up and payment",
)
# Where the interview's parts belong in a seller's first week.
_PARTS: Final[dict[str, int]] = {
    "How the company began": 1,
    "What we stand for": 1,
    "Learn what we sell": 1,
    "Results we can explain": 1,
    "Meet the customer": 2,
    "How customers decide": 2,
    "Explain the price": 3,
    "My first customer call": 4,
    "From listening to advice": 5,
    "Let me try the call": 5,
    "Discounts and objections": 6,
    "Follow up and ask for a decision": 7,
    "From a yes to delivery": 7,
    "Keep answers up to date": 7,
}
# The company's own questions, by the words in their topic, else in the question.
_WORDS: Final[tuple[tuple[int, re.Pattern[str]], ...]] = tuple(
    (day, re.compile(rf"\b(?:{words})", re.IGNORECASE))
    for day, words in (
        (6, r"bargain|discount|object|doubt|delay|expensive|costly|cheaper|too high"),
        (7, r"follow.?up|remind|collect|after the (?:call|order)|refund"),
        (3, r"price|cost|fee|rate|pay|instal|date|deliver|deadline|closing|closes|when "),
        (2, r"who buys|buyer|customer|audience|segment|who (?:is|are)|not for"),
        (5, r"call|phone|pitch|script"),
        (4, r"first (?:talk|message|contact)|permission|whatsapp|greet|introduc|never say"),
        (1, r"story|about|company|product|what we sell|book|service|founder|value"),
    )
)


class NotNow(ValueError):
    """What was asked for can't be done; the words are for the screen."""

    def __init__(self, status: int, words: str) -> None:
        super().__init__(words)
        self.status = status


# ----- may they call ----------------------------------------------------------------------------


def _people(chosen: Mapping[str, Any]) -> dict[str, dict[str, Any]]:
    found = chosen.get("people")
    if not isinstance(found, Mapping):
        return {}
    return {key: dict(row) for key, row in found.items() if isinstance(row, Mapping)}


def _on_path(chosen: Mapping[str, Any], person: UUID) -> dict[str, Any] | None:
    row = _people(chosen).get(str(person))
    return row if row is not None and not row.get("ended") else None


async def may_call(db: AsyncSession, tenant_id: UUID, person_id: UUID) -> bool:
    """Whether this person may start calling. True for everybody who is not on a path, and in
    every company that has no path switched on; for a seller on one, from the moment the owner
    lets them."""
    row = await db.get(LeadDeskSettings, tenant_id)
    config = row.config if row else {}
    chosen = config.get(review.KEY)
    if (
        not config.get(brain.FLAG)
        or not isinstance(chosen, Mapping)
        or chosen.get("on") is not True
    ):
        return True
    found = _on_path(chosen, person_id)
    return found is None or isinstance(found.get("call"), Mapping)


# ----- what the path is made of -----------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Fact:
    """One approved answer that the whole team may read now. ``words`` names its wording."""

    key: str
    topic: str
    question: str
    answer: str
    words: str
    approved_by: UUID
    approved_at: datetime


async def facts(db: AsyncSession, tenant: UUID) -> dict[str, Fact]:
    """The approved answers, by key: never one that is the owner's alone, ended, a draft, or
    that nobody has said yes to."""
    found: dict[str, Fact] = {}

    def add(key: str, topic: str, question: str, answer: str, yes: brain.Approval | None) -> None:
        if yes is not None:
            words = practice_store.digest(question, answer)[:16]
            found[key] = Fact(key, topic, question, answer, words, yes.by, yes.at)

    for qid, kept in (await brain.kept(db, tenant)).items():
        guide = brain.BY_ID.get(qid)
        if guide is not None:
            add(qid, guide.part, guide.text, kept.text, kept.approval)
    for one in await brain.own(db, tenant):
        add(f"own:{one.id}", one.topic, one.question, one.answer, one.approval)
    order = {question.id: at for at, question in enumerate(brain.QUESTIONS)}
    # The interview in its own order, then the company's own, the oldest first, and what it
    # numbered itself ("Training day one", "day two") by those numbers.
    rows = sorted(
        found.values(), key=lambda fact: (order.get(fact.key, 999), fact.approved_at, fact.key)
    )
    rows = match.in_parts(rows, lambda fact: fact.topic, lambda fact: fact.question)
    return {fact.key: fact for fact in rows}


@dataclass(frozen=True, slots=True)
class Check:
    """A question about one answer, with its right and wrong options, as somebody who may say
    yes wrote them for the wording ``words``."""

    key: str
    question: str
    right: str
    wrong: tuple[str, ...]
    words: str
    by: UUID
    at: datetime

    @property
    def options(self) -> tuple[str, ...]:
        """The right one stands first here; ``shown`` mixes them."""
        return (self.right, *self.wrong)


@dataclass(frozen=True, slots=True)
class Day:
    title: str
    steps: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class Path:
    days: tuple[Day, ...]
    must: tuple[str, ...] = ()
    # Which version this is; nothing while it is only our proposal.
    version: str = ""

    @property
    def steps(self) -> list[str]:
        return [key for day in self.days for key in day.steps]


async def _keep(
    db: AsyncSession, tenant: UUID, key: str, kind: str, title: str, value: Any
) -> None:
    packed = json.dumps(value, ensure_ascii=False, sort_keys=True)
    await brain._write(
        db,
        tenant,
        key,
        {
            _FIRST + at: packed[start : start + _CHUNK]
            for at, start in enumerate(range(0, len(packed), _CHUNK))
        },
        title=title,
        locator=key.replace(":", "/"),
        kind=kind,
        backdated=timedelta(hours=1),
    )


def _open(passages: Mapping[int, str]) -> Any:
    return json.loads("".join(passages[place] for place in sorted(passages)))


async def checks(db: AsyncSession, tenant: UUID) -> dict[str, Check]:
    return {
        key: Check(
            key,
            value["question"],
            value["right"],
            tuple(value["wrong"]),
            value["words"],
            UUID(value["by"]),
            datetime.fromisoformat(value["at"]),
        )
        for key, passages, _ in await brain._active(db, tenant, CHECK_KEY)
        for value in (_open(passages),)
    }


def named_day(fact: Fact) -> tuple[int, str] | None:
    """The day the company itself gave an answer, in its topic or question ("Training day
    five: First talks"), and what it calls that day."""
    if fact.key in brain.BY_ID:
        return None
    for text in (fact.topic, fact.question):
        part = match.named_part(text)
        if part is not None and part[0] == "day" and part[1] <= DAYS:
            return part[1], part[2]
    return None


def proposed_day(fact: Fact) -> int | None:
    """Where an answer belongs in the week: the day the company gave it, else by the
    interview's part or by plain words."""
    if fact.key in brain.BY_ID:
        return _PARTS.get(fact.topic)
    if (named := named_day(fact)) is not None:
        return named[0]
    for text in (fact.topic, fact.question):
        for day, words in _WORDS:
            if words.search(text):
                return day
    return None


def propose(known: Mapping[str, Fact]) -> Path:
    """Seven days from the approved answers, a few a day; the rest is for the owner to add.
    Where the company numbered its days, those come first and in its own words. Its own
    questions stand before the interview's: they are about this company only."""
    days: list[list[str]] = [[] for _ in range(DAYS)]
    names: list[set[str]] = [set() for _ in range(DAYS)]
    given = {key: named for key, fact in known.items() if (named := named_day(fact)) is not None}
    for fact in sorted(
        known.values(), key=lambda one: (one.key not in given, one.key in brain.BY_ID)
    ):
        day = proposed_day(fact)
        if day is not None and len(days[day - 1]) < PROPOSED:
            days[day - 1].append(fact.key)
    for day, name in given.values():
        if name:
            names[day - 1].add(name)
    titles = [
        name if len(said) == 1 and len(name := min(said)) <= MAX_TITLE else title
        for title, said in zip(TITLES, names, strict=True)
    ]
    return Path(tuple(Day(title, tuple(day)) for title, day in zip(titles, days, strict=True)))


async def path(db: AsyncSession, tenant: UUID, known: Mapping[str, Fact]) -> Path:
    """The path as the owner saved it, else our proposal."""
    for _, passages, version in await brain._active(db, tenant, PATH_KEY):
        value = _open(passages)
        return Path(
            tuple(Day(day["title"], tuple(day["steps"])) for day in value["days"]),
            tuple(value["must"]),
            version.id.hex,
        )
    return propose(known)


async def save_path(
    db: AsyncSession,
    tenant: UUID,
    days: Sequence[tuple[str, Sequence[str]]],
    must: Sequence[str],
    seen: str,
) -> None:
    """Keeps the path as somebody who may say yes arranged it. An answer that is no longer
    approved can't come in, but one that is on it already may stay: it comes back by itself."""
    await brain.lock(db, tenant)
    known = await facts(db, tenant)
    before = await path(db, tenant, known)
    if before.version != seen:
        raise NotNow(409, "Somebody changed the path meanwhile. Look at it again.")
    steps = [key for _, keys in days for key in keys]
    if len(days) != DAYS or any(len(keys) > A_DAY for _, keys in days):
        raise NotNow(422, f"A day has {A_DAY} steps at most.")
    if len(set(steps)) != len(steps):
        raise NotNow(422, "An answer stands on the path twice.")
    if not set(steps) <= known.keys() | set(before.steps):
        raise NotNow(422, "Only approved answers can be on the path.")
    if not set(must) <= set(steps):
        raise NotNow(422, "A must-know has to be on the path.")
    written = await checks(db, tenant)
    bare = next((key for key in steps if key in set(must) & (known.keys() - written.keys())), None)
    if bare is not None:
        raise NotNow(
            422, f"Write a question for “{known[bare].question}” before it is a must-know."
        )
    titles = [" ".join(title.split()) for title, _ in days]
    if any(not title or len(title) > MAX_TITLE for title in titles):
        raise NotNow(422, f"A day needs a name of {MAX_TITLE} letters at most.")
    await _keep(
        db,
        tenant,
        f"{PATH_KEY}main",
        PATH_KIND,
        "The training path",
        {
            "days": [
                {"title": title, "steps": list(keys)}
                for title, (_, keys) in zip(titles, days, strict=True)
            ],
            "must": [key for key in steps if key in set(must)],
        },
    )


async def save_check(
    db: AsyncSession,
    tenant: UUID,
    yes: brain.Approval,
    key: str,
    *,
    question: str,
    right: str,
    wrong: Sequence[str],
    words: str,
) -> None:
    """Keeps the question about an answer, its wrong options too, with this person's yes.
    ``words`` is the wording of the answer they had before them."""
    await brain.lock(db, tenant)
    fact = (await facts(db, tenant)).get(key)
    if fact is None:
        raise NotNow(404, "This answer is not approved any more.")
    if fact.words != words:
        raise NotNow(409, "The answer changed meanwhile. Look at it again.")
    question = " ".join(question.split())
    options = [" ".join(one.split()) for one in (right, *wrong)]
    if not question or len(question) > brain.MAX_QUESTION:
        raise NotNow(422, "Write the question.")
    if any(not one or len(one) > MAX_OPTION for one in options):
        raise NotNow(422, f"Write each choice in {MAX_OPTION} letters at most.")
    if not WRONG[0] <= len(wrong) <= WRONG[1]:
        raise NotNow(422, "Write two or three wrong choices.")
    if len({one.casefold() for one in options}) != len(options):
        raise NotNow(422, "Two choices are the same.")
    await _keep(
        db,
        tenant,
        f"{CHECK_KEY}{key}",
        CHECK_KIND,
        "A question of the training path",
        {
            "question": question,
            "right": options[0],
            "wrong": options[1:],
            "words": words,
            "by": str(yes.by),
            "at": yes.at.isoformat(),
        },
    )


async def drop_check(db: AsyncSession, tenant: UUID, key: str) -> None:
    await brain.lock(db, tenant)
    known = await facts(db, tenant)
    if key in known and key in (await path(db, tenant, known)).must:
        raise NotNow(409, "Sellers must know this one, so it needs its question.")
    if not await brain._withdraw(db, tenant, f"{CHECK_KEY}{key}"):
        raise NotNow(404, "There is no question here.")


async def rests(db: AsyncSession, tenant: UUID, key: str, now: datetime) -> None:
    """An answer changed: when sellers must know it and its question speaks of the old words,
    the owner gets one line to look at it."""
    check = (await checks(db, tenant)).get(key)
    if check is None:
        return
    known = await facts(db, tenant)
    fact = known.get(key)
    if fact is None or fact.words == check.words or key not in (await path(db, tenant, known)).must:
        return
    for owner in await notice.owners(db, tenant):
        await notice.tell(
            db,
            tenant,
            owner,
            f"rests:{tenant}:{key}:{fact.words}",
            "A must-know changed",
            f"{fact.question}\nLook at its question again. Nobody is asked it until then.",
            HREF,
            now,
        )


# ----- the week, as a seller meets it -----------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Asked:
    """One question of a check. ``again``: it comes back from an earlier day, to fill it."""

    key: str
    again: bool = False


def rounds(week: Sequence[Sequence[str]]) -> tuple[list[list[list[Asked]]], int]:
    """The checks of each day, 3 to 5 questions each, from the keys that have a question; and
    how many questions are missing before there can be any check at all. A day with fewer than
    three is filled from the days before it, else its questions wait for the next day."""
    out: list[list[list[Asked]]] = []
    carried: list[str] = []
    asked: list[str] = []
    for day in week:
        pool = [*carried, *day]
        carried = []
        if pool and len(pool) < LEAST:
            back = [key for key in reversed(asked) if key not in pool][: LEAST - len(pool)]
            if len(pool) + len(back) < LEAST:
                carried, pool = pool, []
            # What they know already comes first.
            questions = [*(Asked(key, True) for key in back), *map(Asked, pool)] if pool else []
        else:
            questions = [Asked(key) for key in pool]
        asked.extend(pool)
        parts = -(-len(questions) // MOST)
        # Six are three and three, never five and one.
        out.append([questions[at::parts] for at in range(parts)])
    return out, max(0, LEAST - sum(map(len, week)))


@dataclass(slots=True)
class Done:
    """What a person did, read from their rows."""

    read: set[str] = field(default_factory=set)
    # The wording they saw last, for "This changed".
    words: dict[str, str] = field(default_factory=dict)
    first: dict[str, bool] = field(default_factory=dict)
    right: set[str] = field(default_factory=set)
    # Asked again on a later day: (day, key).
    again: set[tuple[int, str]] = field(default_factory=set)
    # The last pick of each question, and the wording it was given for.
    picked: dict[tuple[int, str], tuple[int, bool, str]] = field(default_factory=dict)
    last: datetime | None = None


def done_of(rows: Iterable[PracticeResponse]) -> Done:
    done = Done()
    for row in rows:
        key, mark = row.item_id, row.feedback
        done.words[key] = str(mark.get("words", ""))
        done.last = row.created_at
        if mark.get("kind") == "read":
            done.read.add(key)
        if mark.get("kind") == "check":
            right, day = mark.get("right") is True, int(mark.get("day", 0))
            done.first.setdefault(key, right)
            place = (day if mark.get("again") else 0, key)
            done.picked[place] = (int(row.selections[0]), right, str(mark.get("words", "")))
            if right:
                done.right.add(key)
                if done.first[key]:
                    # They knew it without reading it: that step is behind them.
                    done.read.add(key)
            if mark.get("again"):
                done.again.add((day, key))
    return done


@dataclass(frozen=True, slots=True)
class Week:
    """The path as it can be used now: approved answers and questions that fit them only."""

    path: Path
    facts: dict[str, Fact]
    checks: dict[str, Check]
    rounds: list[list[list[Asked]]]
    short: int

    def steps(self, day: int) -> list[Fact]:
        return [self.facts[key] for key in self.path.days[day].steps if key in self.facts]

    @property
    def must(self) -> list[str]:
        """What has to be right before Ready: only what can be asked now."""
        return [key for key in self.path.must if key in self.checks]


async def week(db: AsyncSession, tenant: UUID) -> Week:
    known = await facts(db, tenant)
    found = await path(db, tenant, known)
    usable = {
        key: one
        for key, one in (await checks(db, tenant)).items()
        if key in known and one.words == known[key].words
    }
    asked, short = rounds([[key for key in day.steps if key in usable] for day in found.days])
    return Week(found, known, usable, asked, short)


@dataclass(frozen=True, slots=True)
class Stand:
    """How far a person is. ``ready``: everything on the path is behind them and every
    must-know was answered right."""

    steps: int
    steps_done: int
    questions: int
    questions_done: int
    must: list[str]
    passed: list[str]
    day: int  # the first day with something left, 1 to 7; 8 when none has
    changed: list[str]
    ready: bool


def day_done(here: Week, done: Done, day: int) -> bool:
    return all(fact.key in done.read for fact in here.steps(day)) and all(
        answered(done, day + 1, part) == len(part) for part in here.rounds[day]
    )


def answered(done: Done, day: int, part: Sequence[Asked]) -> int:
    """How many questions of one check are behind them. Those from earlier days only warm up:
    with the day's own answered the check is done, so a path that changes later, or a question
    that rests, never opens a finished day again."""
    if all(one.again or one.key in done.first for one in part):
        return len(part)
    return sum((day, one.key) in done.again if one.again else one.key in done.first for one in part)


def stand(here: Week, done: Done) -> Stand:
    steps = [fact.key for day in range(DAYS) for fact in here.steps(day)]
    parts = [(day + 1, part) for day in range(DAYS) for part in here.rounds[day]]
    asked = sum(len(part) for _, part in parts)
    must = here.must
    passed = [key for key in must if key in done.right]
    left = [day for day in range(DAYS) if not day_done(here, done, day)]
    changed = [
        key for key in steps if key in done.words and done.words[key] != here.facts[key].words
    ]
    return Stand(
        steps=len(steps),
        steps_done=sum(key in done.read for key in steps),
        questions=asked,
        questions_done=sum(answered(done, day, part) for day, part in parts),
        must=must,
        passed=passed,
        day=(left[0] if left else DAYS) + 1,
        changed=changed,
        # Without a single check nobody can be ready by themselves.
        ready=asked > 0 and not left and len(passed) == len(must),
    )


def shown(person: UUID, check: Check) -> list[int]:
    """The order of the options on this person's screen: always the same for them."""
    return sorted(
        range(len(check.options)),
        key=lambda at: practice_store.digest(person, check.key, check.words, at),
    )


# ----- a person on the path ---------------------------------------------------------------------


def _claim(tenant: UUID, person: UUID) -> str:
    return practice_store.digest(FAMILY, tenant, person)


async def _rows(
    db: AsyncSession, tenant: UUID, people: Sequence[UUID]
) -> dict[UUID, tuple[PracticeAttempt, list[PracticeResponse]]]:
    found: dict[UUID, tuple[PracticeAttempt, list[PracticeResponse]]] = {}
    attempts = await practice_store.results(
        db,
        tenant_id=tenant,
        people=people,
        family=FAMILY,
        since=datetime.fromisoformat("2026-01-01T00:00:00+00:00"),
    )
    rows = await practice_store.answers(db, [attempt.id for attempt, _ in attempts])
    for attempt, _ in attempts:
        found[attempt.person_id] = (attempt, rows.get(attempt.id, []))
    return found


async def _mark(
    db: AsyncSession,
    tenant: UUID,
    person: UUID,
    here: Week,
    now: datetime,
    key: str,
    selections: list[int],
    mark: dict[str, Any],
) -> None:
    """Writes down one thing this person did, and that they are Ready when it was the last."""
    found = await practice_store.find(
        db, tenant_id=tenant, person_id=person, claim=_claim(tenant, person), lock=True
    )
    attempt = found[0] if found else None
    if attempt is None:
        attempt, _ = await practice_store.begin(
            db,
            tenant_id=tenant,
            person_id=person,
            family=FAMILY,
            claim=_claim(tenant, person),
            snapshot={},
            now=now,
        )
    given = (await practice_store.answers(db, [attempt.id])).get(attempt.id, [])
    row = practice_store.answer(
        db,
        attempt,
        item=key,
        sequence=len(given) + 1,
        selections=selections,
        feedback={**mark, "words": here.facts[key].words},
        now=now,
    )
    if attempt.state != "completed" and stand(here, done_of([*given, row])).ready:
        practice_store.finish(attempt, now)
        await _tell_owners(db, tenant, person, now)
    await db.flush()


async def _tell_owners(db: AsyncSession, tenant: UUID, person: UUID, now: datetime) -> None:
    name = (await asks.names(db, {person})).get(person, "Your new seller")
    for owner in await notice.owners(db, tenant):
        await notice.tell(
            db,
            tenant,
            owner,
            f"ready:{tenant}:{person}",
            f"{name} is ready to call",
            "They know what they must know. Let them call.",
            HREF,
            now,
        )


async def _begin(
    db: AsyncSession, tenant: UUID, person: UUID, key: str
) -> tuple[Week, list[PracticeResponse]]:
    """Holds this person's practice while one thing is written, and checks that they are on
    the path and the answer is."""
    if (
        not await review.is_on(db, tenant)
        or _on_path(await review.config(db, tenant), person) is None
    ):
        raise NotNow(404, "Not found.")
    await practice_store.hold(db, person)
    here = await week(db, tenant)
    if key not in here.facts or key not in here.path.steps:
        raise NotNow(404, "This is no longer part of your training.")
    found = (await _rows(db, tenant, [person])).get(person)
    return here, found[1] if found else []


async def read_step(
    db: AsyncSession, tenant: UUID, person: UUID, key: str, words: str, now: datetime
) -> None:
    """They read an answer, or its new words. The same again changes nothing."""
    here, rows = await _begin(db, tenant, person, key)
    if here.facts[key].words != words:
        raise NotNow(409, "The answer changed just now. Read it again.")
    done = done_of(rows)
    if key in done.read and done.words.get(key) == words:
        return
    kind = "changed" if key in done.words and done.words[key] != words else "read"
    if kind == "changed" and key not in done.read:
        # They had only answered its question before; now they read it as well.
        kind = "read"
    await _mark(db, tenant, person, here, now, key, [0], {"kind": kind})


async def answer_check(
    db: AsyncSession, tenant: UUID, person: UUID, day: int, key: str, choice: str, now: datetime
) -> None:
    """Marks one answer by the owner's own right one. The first counts as the first try; one
    that was right stays right."""
    here, rows = await _begin(db, tenant, person, key)
    one = next(
        (
            asked
            for part in (here.rounds[day - 1] if 1 <= day <= DAYS else [])
            for asked in part
            if asked.key == key
        ),
        None,
    )
    check = here.checks.get(key)
    if one is None or check is None:
        raise NotNow(404, "This question is no longer asked.")
    order = shown(person, check)
    place = LETTERS.find(choice)
    if not 0 <= place < len(order):
        raise NotNow(422, "Pick one of the answers.")
    before = done_of(rows).picked.get((day if one.again else 0, key))
    if before is not None and before[1]:
        return
    await _mark(
        db,
        tenant,
        person,
        here,
        now,
        key,
        [order[place]],
        {
            "kind": "check",
            "right": order[place] == 0,
            "day": day,
            **({"again": True} if one.again else {}),
        },
    )


def _minutes(texts: Iterable[str], questions: int) -> int:
    """About how long a day takes: calm reading, twice, and half a minute a question."""
    words = sum(len(text.split()) for text in texts)
    return max(1, round(words / 90 + questions / 2))


def _calling(row: Mapping[str, Any], who: Mapping[UUID, str]) -> dict[str, Any] | None:
    call = row.get("call")
    if not isinstance(call, Mapping):
        return None
    return {
        "by": who.get(UUID(str(call["by"])), "Your founder"),
        "at": call["at"],
        "early": call.get("early") is True,
    }


def _finished(attempt: PracticeAttempt | None) -> bool:
    return attempt is not None and attempt.state == "completed"


def _state(row: Mapping[str, Any], attempt: PracticeAttempt | None, at: Stand) -> str:
    """``learning``, ``ready``, or ``early``: they may call and aren't ready. Whoever finished
    the path stays ready while it grows, but for a must-know they don't have right yet."""
    if at.ready or (_finished(attempt) and len(at.passed) == len(at.must)):
        return "ready"
    return "early" if isinstance(row.get("call"), Mapping) else "learning"


def _new(here: Week, attempt: PracticeAttempt | None, at: Stand) -> list[str]:
    """The must-knows that came after they were Ready, by their question."""
    if not _finished(attempt):
        return []
    return [here.facts[key].question for key in at.must if key not in at.passed]


async def mine(db: AsyncSession, tenant: UUID, person: UUID) -> dict[str, Any] | None:
    """The path as this seller walks it; None when they are not on it."""
    row = _on_path(await review.config(db, tenant), person)
    if row is None:
        return None
    here = await week(db, tenant)
    attempt, rows = (await _rows(db, tenant, [person])).get(person, (None, []))
    done = done_of(rows)
    at = stand(here, done)
    call = row.get("call")
    who = await asks.names(db, {UUID(str(call["by"]))} if isinstance(call, Mapping) else set())
    must = set(here.path.must)

    def question(day: int, one: Asked) -> dict[str, Any]:
        check = here.checks[one.key]
        order = shown(person, check)
        pick = done.picked.get((day if one.again else 0, one.key))
        # A wrong pick from other options than these says nothing about them.
        if pick is not None and not pick[1] and pick[2] != check.words:
            pick = None
        if pick is not None and pick[0] >= len(order):
            pick = None
        return {
            "key": one.key,
            "question": check.question,
            "must": one.key in must,
            "options": [
                {"id": LETTERS[place], "text": check.options[index]}
                for place, index in enumerate(order)
            ],
            "result": None
            if pick is None
            else {
                "picked": LETTERS[order.index(pick[0])],
                "right": pick[1],
                # The founder's own words, once they answered.
                "answer": here.facts[one.key].answer,
            },
        }

    days = []
    for day in range(DAYS):
        steps = here.steps(day)
        parts = here.rounds[day]
        if not steps and not parts:
            continue
        days.append(
            {
                "day": day + 1,
                "title": here.path.days[day].title,
                "minutes": _minutes(
                    [f"{fact.question} {fact.answer}" for fact in steps], sum(map(len, parts))
                ),
                "done": day_done(here, done, day),
                "steps": [
                    {
                        "key": fact.key,
                        "question": fact.question,
                        "answer": fact.answer,
                        "words": fact.words,
                        "must": fact.key in must,
                        "read": fact.key in done.read,
                    }
                    for fact in steps
                ],
                "checks": [[question(day + 1, one) for one in part] for part in parts],
            }
        )
    return {
        "state": _state(row, attempt, at),
        "calling": _calling(row, who),
        "new": _new(here, attempt, at),
        "day": at.day,
        "days": days,
        "changed": [
            {
                "key": key,
                "question": here.facts[key].question,
                "answer": here.facts[key].answer,
                "words": here.facts[key].words,
            }
            for key in at.changed
        ],
        "left": {
            "steps": at.steps - at.steps_done,
            "questions": at.questions - at.questions_done,
            "must": len(at.must) - len(at.passed),
        },
        "must": {"total": len(at.must), "right": len(at.passed)},
    }


async def brief(db: AsyncSession, tenant: UUID, person: UUID) -> dict[str, Any] | None:
    """One line of it for the app's own doors: which day, and whether an answer changed. None
    for whoever is not on the path, and where no company path is switched on."""
    chosen = await review.config(db, tenant)
    row = _on_path(chosen, person) if chosen.get("on") is True else None
    if row is None:
        return None
    here = await week(db, tenant)
    attempt, given = (await _rows(db, tenant, [person])).get(person, (None, []))
    at = stand(here, done_of(given))
    return {
        "state": _state(row, attempt, at),
        "may_call": isinstance(row.get("call"), Mapping),
        "day": min(at.day, DAYS),
        "title": here.path.days[min(at.day, DAYS) - 1].title,
        "changed": len(at.changed),
    }


# ----- what the owner reads and does ------------------------------------------------------------


async def manage(db: AsyncSession, tenant: UUID, person: UUID, now: datetime) -> dict[str, Any]:
    """The path to arrange, its questions, and everybody on it."""
    here = await week(db, tenant)
    gate = await review.gate(db, tenant, person, now)
    every = await checks(db, tenant)
    who = await asks.names(
        db,
        {fact.approved_by for fact in here.facts.values()} | {one.by for one in every.values()},
    )
    must = set(here.path.must)
    placed = set(here.path.steps)
    return {
        "approves": gate.approval is not None,
        "owner": await review.role_of(db, tenant, person) == "owner",
        "version": here.path.version,
        "waiting": (await review.summary(db, tenant, gate))["waiting"],
        "short": here.short,
        "days": [
            {
                "day": at + 1,
                "title": day.title,
                # Also what rests now: the owner sees that it is no longer approved.
                "steps": list(day.steps),
                "checks": [len(part) for part in here.rounds[at]],
            }
            for at, day in enumerate(here.path.days)
        ],
        "must": [key for key in here.path.steps if key in must],
        "facts": {
            key: {
                "topic": fact.topic,
                "question": fact.question,
                "answer": fact.answer,
                "words": fact.words,
                "by": who.get(fact.approved_by, "A teammate"),
                "at": fact.approved_at.isoformat(),
                "day": proposed_day(fact),
            }
            for key, fact in here.facts.items()
        },
        # On the path, but nobody meets them now: why, for the owner.
        "rests": {
            key: {"question": words, "why": why}
            for key, words, why in await _resting(db, tenant, here)
        },
        "spare": [key for key in here.facts if key not in placed],
        "checks": {
            key: {
                "question": one.question,
                "right": one.right,
                "wrong": list(one.wrong),
                # The answer changed since: it is not asked until somebody looks at it.
                "rests": key not in here.checks,
            }
            for key, one in every.items()
            if key in here.facts
        },
        "people": await people(db, tenant, here),
        "team": await _team(db, tenant),
    }


async def _resting(db: AsyncSession, tenant: UUID, here: Week) -> list[tuple[str, str, str]]:
    known = await review.standing(db, tenant)
    out = []
    for key in here.path.steps:
        if key in here.facts:
            continue
        one = known.get(key)
        if one is None:
            why = "gone"
        elif one.ended:
            why = "ended"
        else:
            why = "owner_only" if one.owner_only else "no_yes"
        question = brain.BY_ID[key].text if key in brain.BY_ID else getattr(one, "question", "")
        out.append((key, question or "An answer that was put away", why))
    return out


async def _team(db: AsyncSession, tenant: UUID) -> list[dict[str, str]]:
    """Who could start: people who sell and are not on the path."""
    here = await notice.members(db, tenant)
    chosen = await review.config(db, tenant)
    free = [
        person
        for person, role in here.items()
        if role != "owner" and can(role, "leads.work") and _on_path(chosen, person) is None
    ]
    who = await asks.names(db, set(free))
    return sorted(
        ({"id": str(person), "name": who.get(person, "A teammate")} for person in free),
        key=lambda one: one["name"].lower(),
    )


async def people(db: AsyncSession, tenant: UUID, here: Week) -> list[dict[str, Any]]:
    """Each person on the path: how far, what is missing, and whether they may call. The
    latest to start comes first."""
    chosen = await review.config(db, tenant)
    active = await notice.members(db, tenant)
    on = {
        UUID(key): row
        for key, row in _people(chosen).items()
        if not row.get("ended") and UUID(key) in active
    }
    rows = await _rows(db, tenant, list(on))
    callers = {UUID(str(row["call"]["by"])) for row in on.values() if row.get("call")}
    who = await asks.names(db, set(on) | callers)
    out = []
    for person, row in on.items():
        attempt, given = rows.get(person, (None, []))
        done = done_of(given)
        at = stand(here, done)
        state = _state(row, attempt, at)
        ready_at = (attempt.completed_at if attempt is not None else None) or done.last
        out.append(
            {
                "id": str(person),
                "name": who.get(person, "A teammate"),
                "since": row.get("at"),
                "state": state,
                "ready_at": ready_at.isoformat() if ready_at and state == "ready" else None,
                "calling": _calling(row, who),
                "day": min(at.day, DAYS),
                "steps": at.steps,
                "steps_done": at.steps_done,
                "must": len(at.must),
                "must_right": len(at.passed),
                # Which ones, by the question: the list behind the number.
                "missing": [here.facts[key].question for key in at.must if key not in at.passed],
                "new": _new(here, attempt, at),
                "asked": len(done.first),
                "first_try": sum(done.first.values()),
                "wrong_first": [
                    here.facts[key].question
                    for key, right in done.first.items()
                    if not right and key in here.facts
                ],
                "last": done.last.isoformat() if done.last else None,
            }
        )
    return sorted(out, key=lambda one: str(one["since"]), reverse=True)


async def _change_person(
    db: AsyncSession, tenant: UUID, person: UUID, part: Mapping[str, Any]
) -> None:
    rows = _people(await review.config(db, tenant))
    rows[str(person)] = {**rows.get(str(person), {}), **part}
    await review.change(db, tenant, {"people": rows})


async def _held(db: AsyncSession, tenant: UUID) -> None:
    await db.get(LeadDeskSettings, tenant, with_for_update=True, populate_existing=True)


async def start(db: AsyncSession, tenant: UUID, by: UUID, person: UUID, now: datetime) -> None:
    """Puts a seller on the path. What they did there before still counts."""
    await _held(db, tenant)
    chosen = await review.config(db, tenant)
    role = (await notice.members(db, tenant)).get(person)
    if role is None or role == "owner" or not can(role, "leads.work"):
        raise NotNow(422, "Pick somebody of your team who sells.")
    if _on_path(chosen, person) is not None:
        return
    if len(_people(chosen)) >= MOST_PEOPLE:
        raise NotNow(409, "The list of people in training is full.")
    if not (await path(db, tenant, await facts(db, tenant))).version:
        raise NotNow(409, "Look at the path and save it first.")
    await _change_person(
        db,
        tenant,
        person,
        {"by": str(by), "at": now.isoformat(), "ended": None, "call": None},
    )
    name = (await asks.names(db, {by})).get(by, "Your founder")
    await notice.tell(
        db,
        tenant,
        person,
        f"train:{tenant}:{person}:{now.isoformat()}",
        "Your training is ready",
        f"{name} made it for you. Start with day 1.",
        HREF,
        now,
    )


async def stop(db: AsyncSession, tenant: UUID, by: UUID, person: UUID, now: datetime) -> None:
    """Takes a person off the path; they work as everybody else does."""
    await _held(db, tenant)
    if _on_path(await review.config(db, tenant), person) is None:
        raise NotNow(404, "They are not in training.")
    await _change_person(db, tenant, person, {"ended": {"by": str(by), "at": now.isoformat()}})


async def let_call(
    db: AsyncSession, tenant: UUID, by: UUID, person: UUID, on: bool, now: datetime
) -> None:
    """The owner lets a seller call, also before they are ready, and may take it back. Who,
    when and whether it was early stays with it."""
    await _held(db, tenant)
    row = _on_path(await review.config(db, tenant), person)
    if row is None:
        raise NotNow(404, "They are not in training.")
    if on == isinstance(row.get("call"), Mapping):
        return
    here = await week(db, tenant)
    attempt, given = (await _rows(db, tenant, [person])).get(person, (None, []))
    ready = _state({}, attempt, stand(here, done_of(given))) == "ready"
    said = {"by": str(by), "at": now.isoformat(), "early": not ready}
    log = [*row.get("log", []), {**said, "on": on}][-20:]
    await _change_person(db, tenant, person, {"call": said if on else None, "log": log})
    if on:
        await notice.tell(
            db,
            tenant,
            person,
            f"call:{tenant}:{person}:{now.isoformat()}",
            "You can start calling",
            "Your founder opened calling for you.",
            HREF,
            now,
        )


async def switch(db: AsyncSession, tenant: UUID, on: bool) -> None:
    await review.change(db, tenant, {"on": on})
