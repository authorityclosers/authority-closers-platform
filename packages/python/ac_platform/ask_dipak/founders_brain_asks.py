"""What the team asks the founder: a seller's own question the brain has no answer to, sent by
that seller, answered once by the owner or an admin (owner's order, 25 Dec 2026).

Nothing is asked by itself: a chat with Ask Dipak stays private, and only the words a seller
sends from here go to the founder. The same question of several people is one ask, counted in
people and days; one about pay, leave or a teammate is never put together with another
person's. The answer goes to everyone who asked, either as the brain's own answer, open to the
team like any other, or to the people who asked and nobody else.

An ask is kept in the brain's store under ``ASK_PREFIX``, a new version at every step, and
always behind the entry nobody holds: neither the general search nor the brain's own readers
ever meet it. An answer meant for the askers alone lives only there: it is in no search, no
other chat, and it never goes to an AI. An answer for everyone is one of the company's own
questions, read live, so a later change or withdrawal counts here too.

One person at a time changes a workspace's asks (``founders_brain.lock``).
"""

from __future__ import annotations

import json
import re
from collections.abc import Mapping, Sequence, Set
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from typing import Any, Final
from uuid import UUID, uuid4, uuid5

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.ask_dipak import founders_brain as brain
from ac_platform.ask_dipak.founders_brain_match import fit
from ac_platform.identity.models import Person
from ac_platform.lead_desk.hours import IST
from ac_platform.tenancy.models import Membership

ASK_PREFIX: Final = "founders-brain-ask:"
ASK_KIND: Final = "founder_team_ask"
# Where an ask's parts stand in its version: what is asked and how it stands, the words meant
# for the askers alone, and who asked, ``_PEOPLE`` to a passage.
_ABOUT, _ANSWER, _ASKERS = 2, 3, 10
_PEOPLE: Final = 50
_SAID: Final = 12
A_DAY: Final = 10
MOST_OPEN: Final = 200
# Answered ones are listed this long, then only kept.
LISTED: Final = timedelta(days=30)
SHOWN: Final = 50

# A price cut: preset to the person who asked.
_DISCOUNT: Final = re.compile(
    r"\b(?:discount\w*|sawlat|savlat|sawalat|chh?oot|chhut|concession|price cut|lowest price|"
    r"last price|best price|(?:reduce|lower|cut|kam) (?:the |my |our )?(?:price|rate|fees?)|"
    r"(?:price|rate|fees?|daam|bhav) kam)\b"
    r"|छूट|सवलत|डिस्काउंट|डिस्काऊंट|(?:दाम|कीमत|किंमत|फीस|फी|भाव|रेट) कम",
    re.IGNORECASE,
)
# About one person's own work: pay, leave, their manager or a teammate.
_PEOPLE_WORDS: Final = re.compile(
    r"\b(?:salar(?:y|ies)|pagar|incentives?|bonus|increment|appraisal|promotion for me|payslip|"
    r"(?:my|our|mera|meri|maza|mazi|majha|majhi) (?:manager|boss|team ?lead|leader|colleague|"
    r"teammate|target|commission|incentive|shift|performance|chutt?i|rajaa?)|colleagues?|"
    r"teammates?|harass\w*|resign\w*|notice period|"
    r"(?:take|get|on|my|sick|casual|paid|half ?day|need|want|apply for) leave|"
    r"chh?utt?i|sutt?i|sick)\b"
    r"|सैलरी|वेतन|पगार|इंसेंटिव|इन्सेंटिव्ह|बोनस|छुट्टी|सुट्टी|इस्तीफ|राजीनामा",
    re.IGNORECASE,
)


class Refused(ValueError):
    """An ask or an answer that can't be taken; ``code`` says why."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True, slots=True)
class Asker:
    """One person who asked: on how many days, the first and the latest, and in which words."""

    person: UUID
    days: int
    first: datetime
    last: datetime
    said: int = 0


@dataclass(frozen=True, slots=True)
class Ask:
    id: str
    said: tuple[str, ...]
    askers: tuple[Asker, ...]
    about: str = ""  # "discount", "people" or nothing special
    to: str = ""  # "" while open, then "everyone" or "askers"
    own_id: str = ""
    answer: str = ""  # only the words meant for the askers alone
    by: UUID | None = None
    at: datetime | None = None

    @property
    def open(self) -> bool:
        return not self.to

    @property
    def times(self) -> int:
        return sum(one.days for one in self.askers)

    @property
    def last(self) -> datetime:
        return max(one.last for one in self.askers)

    def asker(self, person: UUID) -> Asker | None:
        return next((one for one in self.askers if one.person == person), None)


def about(text: str, names: Sequence[str] = ()) -> str:
    """What a question touches that is better answered to one person: ``people`` (pay, leave, a
    manager or teammate, also one of ``names``) or ``discount``."""
    if _PEOPLE_WORDS.search(text):
        return "people"
    words = {word.lower() for word in re.findall(r"[^\W\d_]+", text)}
    if words & {name.lower() for name in names if len(name) >= 3}:
        return "people"
    return "discount" if _DISCOUNT.search(text) else ""


def worth_asking(text: str) -> bool:
    """Whether a message to Ask Dipak can stand as a question to the founder: "yes" or "hi" is
    none, and neither is a pasted page."""
    return len(text.split()) >= 3 and len(text) <= brain.MAX_QUESTION


def same(one: str, other: str) -> bool:
    """Whether two people asked the same thing, in whatever words or language."""
    return any(
        (found := fit(first, second, own=True)) is not None and found.alone
        for first, second in ((one, other), (other, one))
    )


def _when(value: str) -> datetime:
    return datetime.fromisoformat(value)


def _read(ask_id: str, passages: Mapping[int, str]) -> Ask:
    kept = json.loads(passages[_ABOUT])
    askers = [
        Asker(UUID(row["p"]), row["n"], _when(row["f"]), _when(row["l"]), row["s"])
        for place in sorted(passages)
        if place >= _ASKERS
        for row in json.loads(passages[place])
    ]
    return Ask(
        id=ask_id,
        said=tuple(kept["said"]),
        askers=tuple(askers),
        about=kept["about"],
        to=kept["to"],
        own_id=kept["own"],
        answer=passages.get(_ANSWER, ""),
        by=UUID(kept["by"]) if kept["by"] else None,
        at=_when(kept["at"]) if kept["at"] else None,
    )


def _passages(ask: Ask) -> dict[int, str]:
    def packed(value: Any) -> str:
        return json.dumps(value, ensure_ascii=False, sort_keys=True)

    rows = [
        {
            "p": str(one.person),
            "n": one.days,
            "f": one.first.isoformat(),
            "l": one.last.isoformat(),
            "s": one.said,
        }
        for one in ask.askers
    ]
    return {
        _ABOUT: packed(
            {
                "said": ask.said,
                "about": ask.about,
                "to": ask.to,
                "own": ask.own_id,
                "by": str(ask.by) if ask.by else "",
                "at": ask.at.isoformat() if ask.at else "",
            }
        ),
        **({_ANSWER: ask.answer} if ask.answer else {}),
        **{
            _ASKERS + at // _PEOPLE: packed(rows[at : at + _PEOPLE])
            for at in range(0, len(rows), _PEOPLE)
        },
    }


async def _keep(db: AsyncSession, tenant: UUID, ask: Ask) -> Ask:
    await brain._write(
        db,
        tenant,
        f"{ASK_PREFIX}{ask.id}",
        _passages(ask),
        # The source's own line never changes and is open: it holds none of the words.
        title="A question from the team",
        locator=f"founders-brain/ask/{ask.id}",
        kind=ASK_KIND,
        # Two teammates may ask the same thing in the same second.
        backdated=timedelta(hours=1),
    )
    return ask


async def kept(db: AsyncSession, tenant: UUID) -> list[Ask]:
    """Every ask that stands, open or answered, the latest changed first."""
    return [
        _read(ask_id, passages)
        for ask_id, passages, _ in await brain._active(db, tenant, ASK_PREFIX)
    ]


async def get(db: AsyncSession, tenant: UUID, ask_id: str) -> Ask | None:
    return next((ask for ask in await kept(db, tenant) if ask.id == ask_id), None)


async def _first_names(db: AsyncSession, tenant: UUID) -> list[str]:
    rows = await db.scalars(
        select(Person.display_name)
        .join(Membership, Membership.person_id == Person.id)
        .where(
            Membership.tenant_id == tenant,
            Membership.status == "active",
            Membership.ended_at.is_(None),
        )
    )
    return [name.split()[0] for name in rows if name and name.strip()]


@dataclass(frozen=True, slots=True)
class Asked:
    """What came of asking: the ask it is now part of, or an answer that stands already."""

    ask: Ask | None = None
    known: Mapping[str, str] | None = None
    new: bool = False


async def _known(
    db: AsyncSession, tenant: UUID, text: str, asks: Sequence[Ask]
) -> dict[str, str] | None:
    """The answer the whole team may read that is there already."""
    found = await brain.answer_for(db, tenant, text)
    if found is not None and found["alone"]:
        return {"question": found["question"], "answer": found["text"]}
    shared = {
        ask.own_id
        for ask in asks
        if ask.to == "everyone" and any(same(text, said) for said in ask.said)
    }
    if not shared:
        return None
    return next(
        (
            {"question": entry.question, "answer": entry.answer}
            for entry in await brain.own(db, tenant)
            if entry.id in shared
        ),
        None,
    )


async def ask(
    db: AsyncSession,
    tenant: UUID,
    person: UUID,
    text: str,
    now: datetime,
    *,
    anyway: bool = False,
) -> Asked:
    """Takes a seller's question to the founder: with the same open one, or as a new one.
    Asked twice on one day it counts once. An answer that is there already comes back instead,
    unless they say it isn't what they asked (``anyway``)."""
    words = brain._clean(text, brain.MAX_QUESTION, "question", line=True)
    await brain.lock(db, tenant)
    asks = await kept(db, tenant)
    today = now.astimezone(IST).date()

    def alike(one: Ask) -> bool:
        return any(words.lower() == said.lower() or same(words, said) for said in one.said)

    mine = [one for one in asks if one.asker(person)]
    if not anyway:
        told = next((one for one in mine if one.to == "askers" and alike(one)), None)
        if told is not None:
            return Asked(ask=told)
        known = await _known(db, tenant, words, asks)
        if known is not None:
            return Asked(known=known)
    topic = about(words, await _first_names(db, tenant))
    near = next(
        (
            one
            for one in asks
            if one.open and alike(one) and (one.asker(person) or "people" not in (topic, one.about))
        ),
        None,
    )
    before = near.asker(person) if near else None
    if near and before and before.last.astimezone(IST).date() == today:
        return Asked(ask=near)
    asked_today = sum(
        1 for one in mine if (row := one.asker(person)) and row.last.astimezone(IST).date() == today
    )
    if asked_today >= A_DAY:
        raise Refused("day_full")
    if near is None:
        if sum(1 for one in asks if one.open) >= MOST_OPEN:
            raise Refused("full")
        fresh = Ask(
            id=uuid4().hex,
            said=(words,),
            askers=(Asker(person, 1, now, now),),
            about=topic,
        )
        return Asked(ask=await _keep(db, tenant, fresh), new=True)
    said = near.said
    if words not in said and len(said) < _SAID:
        said = (*said, words)
    row = Asker(
        person,
        before.days + 1 if before else 1,
        before.first if before else now,
        now,
        said.index(words) if words in said else 0,
    )
    others = tuple(one for one in near.askers if one.person != person)
    joined = replace(near, said=said, askers=(*others, row), about=near.about or topic)
    return Asked(ask=await _keep(db, tenant, joined), new=before is None)


async def take_back(db: AsyncSession, tenant: UUID, person: UUID, ask_id: str) -> None:
    """The asker no longer asks it. With nobody left asking, it is put away."""
    await brain.lock(db, tenant)
    found = await get(db, tenant, ask_id)
    if found is None or found.asker(person) is None:
        raise KeyError(ask_id)
    if not found.open:
        raise Refused("answered")
    left = tuple(one for one in found.askers if one.person != person)
    if left:
        await _keep(db, tenant, replace(found, askers=left))
    else:
        await brain._withdraw(db, tenant, f"{ASK_PREFIX}{ask_id}")


def own_id_of(tenant: UUID, ask_id: str) -> str:
    """The company's own question that an answer for everyone becomes."""
    return uuid5(tenant, f"{ASK_PREFIX}{ask_id}").hex


async def settle(
    db: AsyncSession, tenant: UUID, own_id: str, by: UUID, now: datetime
) -> Ask | None:
    """The answer kept for everyone under ``own_id`` got its yes: the ask it belongs to is
    answered now. None when it belongs to no open ask."""
    found = next(
        (one for one in await kept(db, tenant) if own_id_of(tenant, one.id) == own_id), None
    )
    if found is None or not found.open:
        return None
    done = replace(found, to="everyone", own_id=own_id, answer="", by=by, at=now)
    return await _keep(db, tenant, done)


async def put_away(db: AsyncSession, tenant: UUID, ask_id: str) -> None:
    """The founder leaves a question unanswered: it leaves the list."""
    await brain.lock(db, tenant)
    found = await get(db, tenant, ask_id)
    if found is None:
        raise KeyError(ask_id)
    if not found.open:
        raise Refused("answered")
    await brain._withdraw(db, tenant, f"{ASK_PREFIX}{ask_id}")


async def answer(
    db: AsyncSession,
    tenant: UUID,
    person: UUID,
    ask_id: str,
    now: datetime,
    *,
    text: str,
    everyone: bool,
    question: str | None = None,
    topic: str = "",
    change: bool = False,
    approval: brain.Approval | None = None,
) -> tuple[Ask, bool]:
    """Answers an ask once; whether anything changed is the second part. An ask somebody has
    answered meanwhile stays as it is unless this is a ``change`` of that answer. ``approval``
    is this person's yes, where answers need one."""
    words = brain._clean(text, brain.MAX_ANSWER, "answer")
    await brain.lock(db, tenant)
    found = await get(db, tenant, ask_id)
    if found is None:
        raise KeyError(ask_id)
    if not found.open and not change:
        raise Refused("answered")
    own_id = own_id_of(tenant, ask_id)
    if everyone:
        changed = await brain.save_own(
            db,
            tenant,
            own_id,
            question=question or found.said[0],
            answer=words,
            topic=topic,
            approval=approval,
        )
        if approval is not None and changed:
            from ac_platform.ask_dipak import seller_path

            await seller_path.rests(db, tenant, f"own:{own_id}", now)
        if not changed and found.to == "everyone":
            return found, False
        done = replace(found, to="everyone", own_id=own_id, answer="", by=person, at=now)
    else:
        if found.to == "askers" and found.answer == words:
            return found, False
        if found.to == "everyone":
            await brain.archive_own(db, tenant, own_id)
        done = replace(found, to="askers", own_id="", answer=words, by=person, at=now)
    return await _keep(db, tenant, done), True


# ----- what each side reads ----------------------------------------------------------------


async def names(db: AsyncSession, people: set[UUID]) -> dict[UUID, str]:
    from ac_platform.lead_desk.store import person_name  # the store is heavy

    if not people:
        return {}
    rows = await db.scalars(select(Person).where(Person.id.in_(people)))
    return {person.id: person_name(person) for person in rows}


def _live(ask: Ask, own: Mapping[str, brain.Own], *, private: bool) -> tuple[str, str] | None:
    """The question and answer as they stand now; None where the answer is no longer theirs to
    read: put away, or made the owner's alone."""
    if ask.to == "askers":
        return ask.said[0], ask.answer
    entry = own.get(ask.own_id)
    if entry is None or (entry.owner_only and not private):
        return None
    return entry.question, entry.answer


def _mine(ask: Ask, person: UUID, own: Mapping[str, brain.Own], who: Mapping[UUID, str]) -> Any:
    """An ask as its asker sees it: their own words, and the answer. Never who else asked."""
    row = ask.asker(person)
    assert row is not None
    live = None if ask.open else _live(ask, own, private=False)
    return {
        "id": ask.id,
        "question": ask.said[row.said],
        "asked_at": row.last.isoformat(),
        "answered": not ask.open,
        "answer": live[1] if live else None,
        "by": who.get(ask.by, "A teammate") if ask.by else None,
        "answered_at": ask.at.isoformat() if ask.at else None,
        "only_you": ask.to == "askers",
    }


def _own(entries: Sequence[brain.Own]) -> dict[str, brain.Own]:
    return {entry.id: entry for entry in entries}


async def for_seller(
    db: AsyncSession, tenant: UUID, person: UUID, own: Sequence[brain.Own], now: datetime
) -> dict[str, Any]:
    """This person's own questions, those answered last first. One whose answer is no longer
    theirs to read is left out: nothing says that there was one."""
    entries = _own(own)
    mine = [
        one
        for one in await kept(db, tenant)
        if one.asker(person)
        and (one.open or (one.at and now - one.at <= LISTED and _live(one, entries, private=False)))
    ]
    mine.sort(key=lambda one: one.at or one.last, reverse=True)
    who = await names(db, {one.by for one in mine if one.by})
    return {"mine": [_mine(one, person, entries, who) for one in mine[:SHOWN]]}


async def for_founder(
    db: AsyncSession,
    tenant: UUID,
    own: Sequence[brain.Own],
    now: datetime,
    drafts: Set[str] = frozenset(),
) -> dict[str, Any]:
    """What waits for an answer, the most asked first, and what was answered lately. One whose
    answer is written and waits for its yes (``drafts``, by own id) says so."""
    asks = await kept(db, tenant)
    waiting = sorted(
        (one for one in asks if one.open), key=lambda one: (one.times, one.last), reverse=True
    )
    done = [one for one in asks if not one.open and one.at and now - one.at <= LISTED]
    done.sort(key=lambda one: one.at or now, reverse=True)
    waiting, done = waiting[:SHOWN], done[:SHOWN]
    people = {row.person for one in (*waiting, *done) for row in one.askers}
    who = await names(db, people | {one.by for one in done if one.by})
    entries = _own(own)

    def shown(one: Ask) -> dict[str, Any]:
        askers = sorted(one.askers, key=lambda row: row.last, reverse=True)
        return {
            "id": one.id,
            "question": one.said[0],
            "also": list(one.said[1:]),
            "who": [who.get(row.person, "A teammate") for row in askers[:8]],
            "people": len(askers),
            "times": one.times,
            "asked_at": one.last.isoformat(),
            "only_them": bool(one.about),
            **({"drafted": True} if one.open and own_id_of(tenant, one.id) in drafts else {}),
        }

    return {
        "waiting": [shown(one) for one in waiting],
        "answered": [
            {
                **shown(one),
                "question": live[0],
                "answer": live[1],
                "only_them": one.to == "askers",
                "by": who.get(one.by, "A teammate") if one.by else None,
                "answered_at": one.at.isoformat() if one.at else None,
            }
            for one in done
            if (live := _live(one, entries, private=True))
        ],
    }


async def in_chat(
    db: AsyncSession, tenant: UUID, person: UUID, wanted: set[str]
) -> dict[str, dict[str, Any]]:
    """The asks a person's own chat points at, as they see them now: not one whose answer is no
    longer theirs to read."""
    found = [one for one in await kept(db, tenant) if one.id in wanted and one.asker(person)]
    who = await names(db, {one.by for one in found if one.by})
    own = _own(await brain.own(db, tenant)) if any(one.own_id for one in found) else {}
    return {
        one.id: _mine(one, person, own, who)
        for one in found
        if one.open or _live(one, own, private=False)
    }


async def one_for(db: AsyncSession, tenant: UUID, person: UUID, found: Ask) -> dict[str, Any]:
    return (await in_chat(db, tenant, person, {found.id}))[found.id]
