"""Founders Brain v0 (owner's order, 18 Dec 2026; pitch approved "Send it", 03:00 IST).

A company's founder answers short interview questions, one at a time. Each answer is kept as
that company's private knowledge in the existing knowledge store (``ac_platform/knowledge``:
one source per question, a new version per edit, no migration). When a seller asks Ask Dipak
something the founder has answered, the founder's answer is the answer, with the question it
belongs to; under it stand Dipak's tip, two sentences of his lesson, and the way to the lesson.
An answer that only touches on the question stands as a note above Dipak's own full answer.

It is OFF for every workspace until an operator turns it on (``org.set_founders_brain``);
the switch lives in the Lead Desk settings JSON, like ``desktop_ui``. With it off nothing in
Ask Dipak, Home or anywhere else changes.

The questions are Dipak's interview guide, "The First Seven Days in Sales"
(``founders_brain_questions``): 171 questions over seven days, asked one at a time, a few per
sitting, starting at the next open one. A question the founder skips waits until the rest
are done. Beside the 171 stand the company's own questions and answers, in the same store under
``OWN_PREFIX``. How a seller's words find an answer is in ``founders_brain_match``.

An answer can be for the owner and admins only. Every reader here leaves those out unless it
is told ``private=True``, which only ``sees_private`` may decide. In the store such an answer
is a passage at ``CLOSED`` instead of the first place, behind an access entry nobody holds, so
neither the general knowledge search nor a reader of first passages ever meets it.

An answer can have a last day (Indian time). From the next day no reader here returns it, for
anybody, unless told ``ended=True``, which is for the screen where owners and admins renew it.
Who said yes to it, and when, stands beside it once a company trains its sellers from the brain
(``founders_brain_review``); without that nothing of this is written.
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any, Final
from uuid import UUID, uuid4, uuid5

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.ask_dipak.founders_brain_match import Fit as Fit
from ac_platform.ask_dipak.founders_brain_match import closeness
from ac_platform.ask_dipak.founders_brain_match import fit as fit
from ac_platform.ask_dipak.founders_brain_questions import QUESTIONS as QUESTIONS
from ac_platform.ask_dipak.founders_brain_questions import Question as Question
from ac_platform.knowledge.contracts import canonical_knowledge_version_digest
from ac_platform.knowledge.models import (
    KnowledgeChunk,
    KnowledgeChunkACL,
    KnowledgeSource,
    KnowledgeSourceVersion,
    KnowledgeVersionPurpose,
)
from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.models import LeadDeskSettings
from ac_platform.tenancy.models import Membership
from ac_platform.tenancy.roles import can

FLAG = "founders_brain"
SKIPPED = "founders_brain_skipped"
PURPOSE = "support_assistance"
KEY_PREFIX = "founders-brain:"
SOURCE_KIND = "founder_interview"
OWN_PREFIX = "founders-brain-own:"
OWN_KIND = "founder_own_question"
MAX_ANSWER = 4000
MAX_QUESTION = 300
MAX_TOPIC = 60
MAX_HITS = 8
# Where a passage stands in its version: open to the team, for the owner and admins only, and
# what is noted beside it. An open answer with a last day stands at ``OPEN`` like any other, so a
# release that knows nothing of last days reads it; only the general knowledge search, which knows
# nothing of them either, is kept from it. ``DATED`` is where such answers stood for a while.
OPEN, CLOSED, NOTED, DATED = 0, 1, 2, 3
# Who may see an answer, or its last day, stays as it was.
AS_IT_IS: Final = object()


BY_ID = {question.id: question for question in QUESTIONS}


class Busy(RuntimeError):
    """Somebody else kept other words here at this very moment: send it again."""


async def _now(db: AsyncSession) -> datetime:
    """The database's clock, so version windows line up with its own guards."""
    now = await db.scalar(select(func.now()))
    assert now is not None
    return now


async def enabled(db: AsyncSession, tenant: UUID) -> bool:
    row = await db.get(LeadDeskSettings, tenant)
    return bool((row.config if row else {}).get(FLAG))


async def set_enabled(db: AsyncSession, tenant: UUID, on: bool, by: UUID | None) -> bool:
    """Turns the brain on or off for one workspace; returns what it was."""
    row = await db.get(LeadDeskSettings, tenant, with_for_update=True)
    config = dict(row.config if row else {})
    before = bool(config.get(FLAG))
    if before == on:
        return before
    if row is None:
        row = LeadDeskSettings(tenant_id=tenant, revision=0, config={})
        db.add(row)
    row.revision = (row.revision or 0) + 1
    row.config = {**config, FLAG: on}
    row.updated_by_person_id = by
    row.updated_at = await _now(db)
    await db.flush()
    return before


async def skipped(db: AsyncSession, tenant: UUID) -> list[str]:
    """Questions the founder chose to skip for now, oldest first."""
    row = await db.get(LeadDeskSettings, tenant)
    value = (row.config if row else {}).get(SKIPPED)
    return [item for item in value if item in BY_ID] if isinstance(value, list) else []


async def skip(db: AsyncSession, tenant: UUID, question_id: str) -> None:
    """Puts one question aside until the others are answered. Kept beside the switch in
    the settings JSON (its own key, merged under the row lock, like other machine state)."""
    if question_id not in BY_ID:
        raise KeyError(question_id)
    row = await db.get(LeadDeskSettings, tenant, with_for_update=True)
    if row is None:
        return
    config = dict(row.config or {})
    before = config.get(SKIPPED)
    kept = [item for item in before if item in BY_ID] if isinstance(before, list) else []
    if question_id not in kept:
        row.config = {**config, SKIPPED: [*kept, question_id]}
        await db.flush()


def next_open(answered: Collection[str], put_aside: list[str]) -> str | None:
    """Where the interview picks up: the first question neither answered nor skipped; once
    only skipped ones are left, the first of those; None when every question is answered."""
    aside = set(put_aside)
    for question in QUESTIONS:
        if question.id not in answered and question.id not in aside:
            return question.id
    return next((q.id for q in QUESTIONS if q.id not in answered), None)


def _passage(question: Question, answer: str) -> str:
    return f"{question.text}\n\n{answer}"


async def sees_private(db: AsyncSession, tenant: UUID, person: UUID) -> bool:
    """Whether this person is an owner or admin here: they write the answers and see them all."""
    role = await db.scalar(
        select(Membership.role).where(
            Membership.tenant_id == tenant,
            Membership.person_id == person,
            Membership.status == "active",
            Membership.ended_at.is_(None),
        )
    )
    return can(role, "org.manage")


async def _active(
    db: AsyncSession, tenant: UUID, prefix: str
) -> list[tuple[str, dict[int, str], KnowledgeSourceVersion]]:
    """Each answer kept under the prefix now: its id, its passages by place and its version,
    the newest first. Owner-only ones are among them: the callers here leave them out."""
    rows = await db.execute(
        select(
            KnowledgeSource.source_key,
            KnowledgeChunk.ordinal,
            KnowledgeChunk.passage,
            KnowledgeSourceVersion,
        )
        .join(
            KnowledgeSourceVersion,
            (KnowledgeSourceVersion.source_id == KnowledgeSource.id)
            & (KnowledgeSourceVersion.tenant_id == KnowledgeSource.tenant_id),
        )
        .join(
            KnowledgeChunk,
            (KnowledgeChunk.source_version_id == KnowledgeSourceVersion.id)
            & (KnowledgeChunk.tenant_id == KnowledgeSourceVersion.tenant_id),
        )
        .where(
            KnowledgeSource.tenant_id == tenant,
            KnowledgeSource.source_key.startswith(prefix, autoescape=True),
            KnowledgeSourceVersion.status == "active",
        )
        .order_by(KnowledgeSourceVersion.valid_from.desc(), KnowledgeSource.source_key)
    )
    found: dict[str, tuple[str, dict[int, str], KnowledgeSourceVersion]] = {}
    for key, ordinal, passage, version in rows:
        found.setdefault(key, (key.removeprefix(prefix), {}, version))[1][ordinal] = passage
    return list(found.values())


def today() -> date:
    """The day it is in India: a last day ends there."""
    return datetime.now(IST).date()


@dataclass(frozen=True, slots=True)
class Approval:
    """The yes to an answer: whose, and when."""

    by: UUID
    at: datetime


def _noted(passages: Mapping[int, str] | None) -> dict[str, Any]:
    found = json.loads((passages or {}).get(NOTED, "{}"))
    return found if isinstance(found, dict) else {}


def _approval(noted: Mapping[str, Any]) -> Approval | None:
    if not noted.get("by") or not noted.get("yes"):
        return None
    return Approval(UUID(noted["by"]), datetime.fromisoformat(noted["yes"]))


def _last_day(noted: Mapping[str, Any]) -> date | None:
    return date.fromisoformat(noted["last_day"]) if noted.get("last_day") else None


def _over(noted: Mapping[str, Any]) -> bool:
    last = _last_day(noted)
    return last is not None and last < today()


def _said(passages: Mapping[int, str]) -> str:
    return next(passages[place] for place in (CLOSED, OPEN, DATED) if place in passages)


def _answer_of(question_id: str, passage: str) -> str:
    question = BY_ID.get(question_id)
    head = f"{question.text}\n\n" if question else ""
    return passage.removeprefix(head) if head and passage.startswith(head) else passage


@dataclass(frozen=True, slots=True)
class Kept:
    """One question's current answer: its words, since when, whether it changed an earlier
    one, whether only the owner and admins may see it, who said yes to it, and its last day."""

    text: str
    at: datetime
    edited: bool
    owner_only: bool = False
    approval: Approval | None = None
    last_day: date | None = None
    ended: bool = False
    # The version these words stand in: a yes is a yes to this one.
    version: str = ""


def _since(noted: Mapping[str, Any], version: KnowledgeSourceVersion) -> datetime:
    return datetime.fromisoformat(noted["since"]) if noted.get("since") else version.valid_from


async def _open_before(db: AsyncSession, tenant: UUID) -> set[str]:
    """The interview questions with an earlier answer that the team could read."""
    keys = await db.scalars(
        select(KnowledgeSource.source_key)
        .join(KnowledgeSourceVersion, KnowledgeSourceVersion.source_id == KnowledgeSource.id)
        .join(KnowledgeChunk, KnowledgeChunk.source_version_id == KnowledgeSourceVersion.id)
        .where(
            KnowledgeSource.tenant_id == tenant,
            KnowledgeSource.source_kind == SOURCE_KIND,
            KnowledgeSourceVersion.status == "superseded",
            KnowledgeChunk.ordinal.in_((OPEN, DATED)),
        )
    )
    return {key.removeprefix(KEY_PREFIX) for key in keys}


async def kept(
    db: AsyncSession, tenant: UUID, *, private: bool = False, ended: bool = False
) -> dict[str, Kept]:
    """The founder's current answer to each interview question answered so far, with its
    date; the owner-only ones only with ``private``. Without it an answer counts as changed
    only when an earlier one was open: "edited" never tells of an owner-only one before it."""
    changed = None if private else await _open_before(db, tenant)
    found: dict[str, Kept] = {}
    for qid, passages, version in await _active(db, tenant, KEY_PREFIX):
        noted = _noted(passages)
        over = _over(noted)
        if (over and not ended) or (CLOSED in passages and not private):
            continue
        # Only a yes or a last day came with this version: the words are as old as they were.
        quiet = noted.get("edited")
        found[qid] = Kept(
            _answer_of(qid, _said(passages)),
            _since(noted, version),
            bool(quiet["all" if private else "team"])
            if isinstance(quiet, dict)
            else version.version_no > 1
            if changed is None
            else qid in changed,
            CLOSED in passages,
            _approval(noted),
            _last_day(noted),
            over,
            version.id.hex,
        )
    return found


async def answers(db: AsyncSession, tenant: UUID) -> dict[str, str]:
    """The founder's current answers that the whole team may read."""
    return {qid: answer.text for qid, answer in (await kept(db, tenant)).items()}


@dataclass(frozen=True, slots=True)
class Own:
    """One question the company wrote itself, with its answer."""

    id: str
    topic: str
    question: str
    answer: str
    owner_only: bool
    at: datetime
    language: str = ""
    source: str = ""
    # Whether the words come from an imported file, unchanged in the app since.
    imported: bool = False
    approval: Approval | None = None
    last_day: date | None = None
    ended: bool = False
    # The version these words stand in: a yes is a yes to this one.
    version: str = ""


async def own(
    db: AsyncSession, tenant: UUID, *, private: bool = False, ended: bool = False
) -> list[Own]:
    """The company's own questions with their answers, the newest first; the owner-only ones
    only with ``private``."""
    found: list[Own] = []
    for own_id, passages, version in await _active(db, tenant, OWN_PREFIX):
        closed = CLOSED in passages
        noted = _noted(passages)
        over = _over(noted)
        if (closed and not private) or (over and not ended):
            continue
        question, _, answer = _said(passages).partition("\n\n")
        found.append(
            Own(
                id=own_id,
                topic=str(noted.get("topic", "")),
                question=question,
                answer=answer,
                owner_only=closed,
                at=_since(noted, version),
                language=str(noted.get("language", "")),
                source=str(noted.get("source", "")),
                imported=noted.get("imported") is True,
                approval=_approval(noted),
                last_day=_last_day(noted),
                ended=over,
                version=version.id.hex,
            )
        )
    return found


async def ended_ids(db: AsyncSession, tenant: UUID) -> set[str]:
    """Which answers had their last day (an own question as ``own:<id>``)."""
    return {
        f"{mark}{found}"
        for prefix, mark in ((KEY_PREFIX, ""), (OWN_PREFIX, "own:"))
        for found, passages, _ in await _active(db, tenant, prefix)
        if _over(_noted(passages))
    }


async def private_ids(db: AsyncSession, tenant: UUID) -> set[str]:
    """Which answers are for the owner and admins only (an own question as ``own:<id>``),
    also those put away since."""
    keys = await db.scalars(
        select(KnowledgeSource.source_key)
        .join(KnowledgeSourceVersion, KnowledgeSourceVersion.source_id == KnowledgeSource.id)
        .join(KnowledgeChunk, KnowledgeChunk.source_version_id == KnowledgeSourceVersion.id)
        .where(
            KnowledgeSource.tenant_id == tenant,
            KnowledgeSource.source_kind.in_((SOURCE_KIND, OWN_KIND)),
            KnowledgeSourceVersion.status != "superseded",
            KnowledgeChunk.ordinal == CLOSED,
        )
    )
    return {
        f"own:{key.removeprefix(OWN_PREFIX)}"
        if key.startswith(OWN_PREFIX)
        else key.removeprefix(KEY_PREFIX)
        for key in keys
    }


async def lock(db: AsyncSession, tenant: UUID) -> None:
    """One change at a time of what is kept for this workspace, until the transaction ends:
    for a change that reads several entries before it writes, and for an entry's first words."""
    await db.execute(
        select(func.pg_advisory_xact_lock(func.hashtextextended(f"founders-brain:{tenant}", 0)))
    )


async def _source(db: AsyncSession, tenant: UUID, key: str) -> KnowledgeSource | None:
    source: KnowledgeSource | None = await db.scalar(
        select(KnowledgeSource)
        .where(KnowledgeSource.tenant_id == tenant, KnowledgeSource.source_key == key)
        .with_for_update()
    )
    return source


async def _newest(db: AsyncSession, source: KnowledgeSource) -> KnowledgeSourceVersion | None:
    version: KnowledgeSourceVersion | None = await db.scalar(
        select(KnowledgeSourceVersion)
        .where(
            KnowledgeSourceVersion.source_id == source.id,
            KnowledgeSourceVersion.tenant_id == source.tenant_id,
        )
        .order_by(KnowledgeSourceVersion.version_no.desc())
        .limit(1)
        .with_for_update()
    )
    return version


async def _passages(db: AsyncSession, version: KnowledgeSourceVersion) -> dict[int, str]:
    rows = await db.execute(
        select(KnowledgeChunk.ordinal, KnowledgeChunk.passage).where(
            KnowledgeChunk.source_version_id == version.id,
            KnowledgeChunk.tenant_id == version.tenant_id,
        )
    )
    return {ordinal: passage for ordinal, passage in rows}


async def _write(
    db: AsyncSession,
    tenant: UUID,
    key: str,
    passages: Mapping[int, str],
    *,
    title: str,
    locator: str,
    kind: str,
    backdated: timedelta = timedelta(0),
) -> bool:
    """Keeps the passages as the source's newest version; the one before is superseded, never
    rewritten. False when they are what stands already. A version has to begin before the
    next one's transaction does: ``backdated`` leaves room for several in one moment, where
    nobody reads since when it stands."""
    source = await _source(db, tenant, key)
    if source is None:
        # Two first answers at the same moment: the second finds the first and follows it.
        await lock(db, tenant)
        source = await _source(db, tenant, key)
    now = await _now(db)
    previous = None
    if source is None:
        source = KnowledgeSource(
            id=uuid4(),
            tenant_id=tenant,
            source_key=key,
            title=title,
            provenance_uri=f"sales-xray://{locator}",
            source_kind=kind,
        )
        db.add(source)
        await db.flush()
    else:
        previous = await _newest(db, source)
    if previous is not None and previous.status == "active":
        if await _passages(db, previous) == passages:
            return False
        if previous.valid_from >= now:
            raise Busy(key)
        previous.status = "superseded"
        previous.valid_until = now
        await db.flush()
    version = KnowledgeSourceVersion(
        id=uuid4(),
        source_id=source.id,
        tenant_id=tenant,
        version_no=(previous.version_no + 1) if previous is not None else 1,
        status="active",
        valid_from=now - backdated,
        valid_until=None,
        content_sha256=canonical_knowledge_version_digest(
            [(place, locator, passage) for place, passage in passages.items()]
        ),
        supersedes_version_id=previous.id if previous is not None else None,
    )
    db.add(version)
    await db.flush()
    db.add(KnowledgeVersionPurpose(source_version_id=version.id, tenant_id=tenant, purpose=PURPOSE))
    ends = kind in (SOURCE_KIND, OWN_KIND) and _last_day(_noted(passages)) is not None
    closed = []
    for place, passage in passages.items():
        chunk = KnowledgeChunk(
            id=uuid4(),
            source_version_id=version.id,
            tenant_id=tenant,
            ordinal=place,
            locator=locator,
            passage=passage,
            content_sha256=hashlib.sha256(passage.encode("utf-8")).hexdigest(),
        )
        db.add(chunk)
        if place != OPEN or ends:
            closed.append(chunk.id)
    await db.flush()
    for chunk_id in closed:
        db.add(
            KnowledgeChunkACL(
                chunk_id=chunk_id,
                tenant_id=tenant,
                # A subject nobody is ever given: the general search never returns these.
                acl_subject_id=uuid5(tenant, "founders-brain-closed"),
            )
        )
    await db.flush()
    return True


def _clean(text: str, most: int, what: str, *, line: bool = False) -> str:
    text = text.replace("\x00", "")
    text = " ".join(text.split()) if line else text.strip()
    if not text or len(text) > most:
        raise ValueError(what)
    return text


def _bare(passages: Mapping[int, str]) -> tuple[bool, str, dict[str, Any]]:
    """What an answer says, to whom, without the yes to it and its last day."""
    marks = {"by", "yes", "last_day", "since", "edited"}
    noted = {key: value for key, value in _noted(passages).items() if key not in marks}
    return CLOSED in passages, _said(passages), noted


async def _put(
    db: AsyncSession,
    tenant: UUID,
    key: str,
    words: str,
    *,
    owner_only: bool | None,
    noted: Mapping[str, Any],
    approval: Approval | None,
    last_day: Any,
    title: str,
    locator: str,
    kind: str,
) -> bool:
    """Keeps an answer, with the yes to it and its last day if it has them. Whether its words,
    or who may see them, changed: a yes or a last day alone is no news to the team."""
    source = await _source(db, tenant, key)
    version = await _newest(db, source) if source is not None else None
    before = await _passages(db, version) if version is not None else {}
    if owner_only is None:
        owner_only = CLOSED in before
    stands = version is not None and version.status == "active"
    was = _noted(before) if stands else {}
    if last_day is AS_IT_IS:
        last_day = None if _over(was) else _last_day(was)
    marks: dict[str, Any] = {"last_day": last_day.isoformat()} if last_day else {}
    if approval is not None:
        marks |= {"by": str(approval.by), "yes": approval.at.isoformat()}
    place = CLOSED if owner_only else OPEN

    def laid(marks: Mapping[str, Any]) -> dict[int, str]:
        beside = {**noted, **marks}
        return {
            place: words,
            **(
                {NOTED: json.dumps(beside, ensure_ascii=False, sort_keys=True)}
                if beside or NOTED in before
                else {}
            ),
        }

    same = stands and _bare(before) == _bare(laid(marks))
    if same:
        assert version is not None
        if _last_day(was) == last_day and (approval is None or _approval(was) is not None):
            return False
        if approval is None and _approval(was) is not None:
            marks |= {"by": was["by"], "yes": was["yes"]}
        marks["since"] = _since(was, version).isoformat()
        if kind == SOURCE_KIND:
            marks["edited"] = was.get("edited") or {
                "all": version.version_no > 1,
                "team": key.removeprefix(KEY_PREFIX) in await _open_before(db, tenant),
            }
    await _write(db, tenant, key, laid(marks), title=title, locator=locator, kind=kind)
    return not same


async def save(
    db: AsyncSession,
    tenant: UUID,
    question_id: str,
    text: str,
    owner_only: bool | None = None,
    *,
    approval: Approval | None = None,
    last_day: Any = AS_IT_IS,
) -> bool:
    """Keeps the founder's answer to an interview question; who may see it stays as it was
    unless ``owner_only`` says so, and so does its last day. Returns False when nothing
    changed for the team."""
    question = BY_ID.get(question_id)
    if question is None:
        raise KeyError(question_id)
    answer = _clean(text, MAX_ANSWER, "answer")
    return await _put(
        db,
        tenant,
        f"{KEY_PREFIX}{question.id}",
        _passage(question, answer),
        owner_only=owner_only,
        noted={},
        approval=approval,
        last_day=last_day,
        title=question.text[:200],
        locator=f"founders-brain/{question.id}",
        kind=SOURCE_KIND,
    )


async def save_own(
    db: AsyncSession,
    tenant: UUID,
    own_id: str,
    *,
    question: str,
    answer: str,
    topic: str = "",
    owner_only: bool = False,
    language: str = "",
    source: str = "",
    imported: bool = False,
    approval: Approval | None = None,
    last_day: Any = AS_IT_IS,
) -> bool:
    """Keeps one of the company's own questions with its answer. False when nothing changed
    for the team."""
    question = _clean(question, MAX_QUESTION, "question", line=True)
    answer = _clean(answer, MAX_ANSWER, "answer")
    topic = " ".join(topic.replace("\x00", "").split())
    if len(topic) > MAX_TOPIC:
        raise ValueError("topic")
    noted = {"topic": topic, "language": language, "source": source, "imported": imported}
    return await _put(
        db,
        tenant,
        f"{OWN_PREFIX}{own_id}",
        f"{question}\n\n{answer}",
        owner_only=owner_only,
        noted=noted,
        approval=approval,
        last_day=last_day,
        # The source's own line never changes and is open: it holds none of the words.
        title="A question of the company's own",
        locator=f"founders-brain/own/{own_id}",
        kind=OWN_KIND,
    )


async def _withdraw(db: AsyncSession, tenant: UUID, key: str) -> bool:
    """Puts what stands under a key away: kept in the store, shown nowhere."""
    source = await _source(db, tenant, key)
    version = await _newest(db, source) if source is not None else None
    if version is None or version.status != "active":
        return False
    now = await _now(db)
    if version.valid_from >= now:
        raise Busy(key)
    version.status = "withdrawn"
    version.valid_until = now
    await db.flush()
    return True


async def archive_own(db: AsyncSession, tenant: UUID, own_id: str) -> bool:
    """Puts one of the company's own questions away: kept in the store, shown nowhere."""
    return await _withdraw(db, tenant, f"{OWN_PREFIX}{own_id}")


async def put_away_ids(db: AsyncSession, tenant: UUID) -> set[str]:
    """The company's own questions that were put away and not kept again since."""
    keys = await db.scalars(
        select(KnowledgeSource.source_key)
        .join(KnowledgeSourceVersion, KnowledgeSourceVersion.source_id == KnowledgeSource.id)
        .where(
            KnowledgeSource.tenant_id == tenant,
            KnowledgeSource.source_kind == OWN_KIND,
            KnowledgeSourceVersion.status == "withdrawn",
        )
    )
    return {key.removeprefix(OWN_PREFIX) for key in keys}


@dataclass(frozen=True, slots=True)
class Entry:
    """One answered question, the interview's (``asked``) or the company's own."""

    id: str
    kind: str
    topic: str
    question: str
    answer: str
    owner_only: bool
    at: datetime

    def fit(self, asked: str) -> Fit | None:
        return fit(asked, self.question, self.answer, own=self.kind == "own", parts=True)


async def _entries(db: AsyncSession, tenant: UUID, private: bool) -> list[Entry]:
    """Every answer this person may see, the newest first."""
    found = [
        Entry(qid, "asked", BY_ID[qid].part, BY_ID[qid].text, item.text, item.owner_only, item.at)
        for qid, item in (await kept(db, tenant, private=private)).items()
        if qid in BY_ID
    ]
    found += [
        Entry(item.id, "own", item.topic, item.question, item.answer, item.owner_only, item.at)
        for item in await own(db, tenant, private=private)
    ]
    return sorted(found, key=lambda entry: entry.at, reverse=True)


async def answer_for(
    db: AsyncSession, tenant: UUID, question: str, *, private: bool = False
) -> dict[str, Any] | None:
    """The founder's answer that best fits a seller's question, when the workspace has the
    brain on and one fits; else None (Ask Dipak then answers exactly as before). ``alone``
    says whether it is the whole reply or only the closest one, a note above Dipak's own
    answer. An owner-only answer takes part only with ``private``."""
    if not await enabled(db, tenant):
        return None
    best: tuple[Fit, Entry] | None = None
    for entry in await _entries(db, tenant, private):
        found = entry.fit(question)
        # Of two that fit equally well the newest answer stands: they come newest first.
        if found and (best is None or (found.alone, found.score) > (best[0].alone, best[0].score)):
            best = (found, entry)
    if best is None:
        return None
    match, entry = best
    return {
        "question_id": entry.id,
        "kind": entry.kind,
        "question": entry.question,
        "text": entry.answer,
        "alone": match.alone,
        "owner_only": entry.owner_only,
    }


async def search(
    db: AsyncSession, tenant: UUID, query: str, *, private: bool = False
) -> list[dict[str, Any]]:
    """The answers that belong to what somebody types on the brain's page, best first."""
    asked = query.strip()
    if not asked:
        return []
    ranked: list[tuple[float, Entry]] = []
    for entry in await _entries(db, tenant, private):
        found = entry.fit(asked)
        score = (10 if found.alone else 5) + found.score if found else 0.0
        score += closeness(asked, entry.question, f"{entry.topic}\n{entry.answer}")
        if score > 0:
            ranked.append((score, entry))
    ranked.sort(key=lambda item: item[0], reverse=True)
    return [
        {
            "id": entry.id,
            "kind": entry.kind,
            "topic": entry.topic,
            "question": entry.question,
            "answer": entry.answer,
            "owner_only": entry.owner_only,
        }
        for _, entry in ranked[:MAX_HITS]
    ]


FOUNDER_LABEL = "Founder's answer"
CLOSEST_LABEL = "Closest answer from your founder"
OWNER_ONLY_LABEL = "only the owner and admins see this"
# What the company sells and what it costs (days 3 and 5 of the guide): a general tip never
# stands beside the founder's own words on these, only the way to the lesson.
FACT_DAYS = frozenset({3, 5})
TIP_SENTENCES = 2
# What stands in the tip's place there, so every version of the app has words to show.
GO_BY_FOUNDER = {
    "en": "For this, go by your founder's answer.",
    "hi": "इसमें अपने संस्थापक के जवाब पर चलें।",
    "mr": "यात तुमच्या संस्थापकांच्या उत्तराप्रमाणे चला.",
    "hinglish": "Isme apne founder ke jawab par chalein.",
}


def tip_text(question_id: str, lesson: str) -> str:
    """Dipak's tip under a founder's answer: the lesson's own first two sentences, as they
    are; nothing for prices, discounts and what is sold."""
    question = BY_ID.get(question_id)
    if question is None or question.day in FACT_DAYS:
        return ""
    sentences = re.findall(r"[^.!?\u0964\n]+(?:[.!?\u0964]+[\"'\u2019\u201d)]*|(?=\n)|$)", lesson)
    return " ".join(part.strip() for part in sentences[:TIP_SENTENCES] if part.strip())


def founder_message(
    found: Mapping[str, Any], created_at: str, language: str | None = None
) -> dict[str, Any]:
    """The chat message that answers with the founder's own words, with the question they
    answer; ``language`` is the chat's, so the app labels it in that language (the founder's
    words are never translated)."""
    guide = BY_ID.get(found["question_id"])
    question = found.get("question") or (guide.text if guide else None)
    closest = not found.get("alone", True)
    owner_only = bool(found.get("owner_only"))
    label = CLOSEST_LABEL if closest else FOUNDER_LABEL
    return {
        "id": str(uuid4()),
        "role": "assistant",
        "source": "founder",
        "label": f"{label} ({OWNER_ONLY_LABEL})" if owner_only else label,
        "text": found["text"],
        "founder_question_id": found["question_id"],
        **({"founder_question": question} if question else {}),
        **({"founder_kind": "own"} if found.get("kind") == "own" else {}),
        **({"closest": True} if closest else {}),
        **({"owner_only": True} if owner_only else {}),
        **({"language": language} if language else {}),
        "created_at": created_at,
    }


# What stands in an old chat where an answer is no longer this person's to read.
NOT_SHOWN = {
    "en": "This answer is no longer shown here. Please ask your founder.",
    "hi": "यह जवाब अब यहाँ नहीं दिखता। कृपया अपने संस्थापक से पूछें।",
    "mr": "हे उत्तर आता इथे दिसत नाही. कृपया तुमच्या संस्थापकांना विचारा.",
    "hinglish": "Yeh jawab ab yahan nahi dikhta. Apne founder se poochhein.",
}


def is_private(message: Mapping[str, Any], private: Collection[str]) -> bool:
    """Whether a chat message holds an answer that is, or was when given, owner-only."""
    if message.get("source") != "founder":
        return False
    own_question = "own:" if message.get("founder_kind") == "own" else ""
    return bool(message.get("owner_only")) or (
        f"{own_question}{message.get('founder_question_id')}" in private
    )


def private_places(messages: Sequence[Mapping[str, Any]], private: Collection[str]) -> set[int]:
    """Where a chat holds an owner-only answer: the answer itself, and what the AI wrote in
    later turns when it had read that answer, open at the time, in the same chat."""
    places: set[int] = set()
    read = told = False
    for at, message in enumerate(messages):
        if message.get("role") == "user":
            told = read
        elif is_private(message, private):
            places.add(at)
            # One that was owner-only when given never went to the AI.
            read = read or not message.get("owner_only")
        elif told and message.get("source") == "ai":
            places.add(at)
    return places


def without_private(
    messages: list[dict[str, Any]], private: Collection[str]
) -> list[dict[str, Any]]:
    """The chat for somebody who may not see owner-only answers (any more): one that was
    made owner-only since, or was given while they were an admin, keeps its place only."""
    places = private_places(messages, private)
    gone = {"founder_question", "founder_question_id", "founder_kind", "owner_only", "closest"}
    return [
        {
            **{key: value for key, value in message.items() if key not in gone},
            **({"label": FOUNDER_LABEL} if message.get("source") == "founder" else {}),
            "text": NOT_SHOWN.get(str(message.get("language")), NOT_SHOWN["en"]),
        }
        if at in places
        else message
        for at, message in enumerate(messages)
    ]
