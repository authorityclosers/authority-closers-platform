"""Founders Brain v0 (owner's order, 18 Dec 2026; pitch approved "Send it", 03:00 IST).

A company's founder answers short interview questions, one at a time. Each answer is kept as
that company's private knowledge in the existing knowledge store (``ac_platform/knowledge``:
one source per question, a new version per edit, no migration). When a seller asks Ask Dipak
something the founder has answered, the founder's answer comes first, then Dipak's lesson.

It is OFF for every workspace until an operator turns it on (``org.set_founders_brain``);
the switch lives in the Lead Desk settings JSON, like ``desktop_ui``. With it off nothing in
Ask Dipak, Home or anywhere else changes.

The matching is deliberately simple for v0: the founder writes a handful of answers, so they
are read in full and scored by shared words with the seller's question. Dipak's 8-topic
question set replaces the starter questions below when it arrives.
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.knowledge.contracts import canonical_knowledge_version_digest
from ac_platform.knowledge.models import (
    KnowledgeChunk,
    KnowledgeSource,
    KnowledgeSourceVersion,
    KnowledgeVersionPurpose,
)
from ac_platform.lead_desk.models import LeadDeskSettings

FLAG = "founders_brain"
PURPOSE = "support_assistance"
KEY_PREFIX = "founders-brain:"
SOURCE_KIND = "founder_interview"
MAX_ANSWER = 4000


@dataclass(frozen=True)
class Question:
    id: str
    text: str


# A starter interview, one short question at a time. Dipak's 8-topic set replaces these
# (same ids or new ones) when it arrives; answers already given stay with their id.
QUESTIONS: tuple[Question, ...] = (
    Question("fb01", "In one or two lines, what does your company sell, and to whom?"),
    Question("fb02", "Who is your ideal customer, and who should a seller not chase?"),
    Question("fb03", "Why do customers choose you over others?"),
    Question("fb04", "When a customer says the price is too high, what do you tell them?"),
    Question("fb05", "When a customer says they will think about it, what do you say?"),
    Question("fb06", "How should a seller open the first call with a new lead?"),
    Question("fb07", "What should a seller never promise or say?"),
    Question("fb08", "How do you ask for the decision and close the deal?"),
)
BY_ID = {question.id: question for question in QUESTIONS}

_STOP = frozenset(
    re.findall(
        r"\S+",
        """
        a an and are as at be but by can do does for from has have how i if in is it its me my
        no not of on or our so than that the their them then there they this to too us was we
        what when where which who why will with would you your yours ki ka ke ko hai he hain kya
        se me main mai aur ya to bhi nahi na ho kar karu kaise kyu kyun ye yeh wo woh
        """,
    )
)


def _words(text: str) -> set[str]:
    return {
        word
        for word in re.findall(r"[0-9a-z\u0900-\u097f]+", text.lower())
        if len(word) >= 3 and word not in _STOP
    }


def match_score(question: str, passage: str) -> float:
    """How well a seller's question matches one founder passage: shared words, with at
    least two, as a share of the question's own words (0 when it isn't a match)."""
    asked = _words(question)
    if not asked:
        return 0.0
    shared = asked & _words(passage)
    if len(shared) < 2 and not (len(asked) == 1 and shared):
        return 0.0
    share = len(shared) / len(asked)
    return share if share >= 0.34 else 0.0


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


def _passage(question: Question, answer: str) -> str:
    return f"{question.text}\n\n{answer}"


async def _active(db: AsyncSession, tenant: UUID) -> list[tuple[str, str, Any]]:
    """Each answered question's (question id, passage, version) for this workspace."""
    rows = await db.execute(
        select(KnowledgeSource.source_key, KnowledgeChunk.passage, KnowledgeSourceVersion)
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
            KnowledgeSource.source_key.startswith(KEY_PREFIX),
            KnowledgeSourceVersion.status == "active",
            KnowledgeChunk.ordinal == 0,
        )
    )
    return [(key.removeprefix(KEY_PREFIX), passage, version) for key, passage, version in rows]


def _answer_of(question_id: str, passage: str) -> str:
    question = BY_ID.get(question_id)
    head = f"{question.text}\n\n" if question else ""
    return passage.removeprefix(head) if head and passage.startswith(head) else passage


async def answers(db: AsyncSession, tenant: UUID) -> dict[str, str]:
    """The founder's current answer to each question answered so far."""
    return {qid: _answer_of(qid, passage) for qid, passage, _ in await _active(db, tenant)}


async def save(db: AsyncSession, tenant: UUID, question_id: str, text: str) -> bool:
    """Keeps the founder's answer as a new version of that question's source; the old one
    is superseded, never rewritten. Returns False when the answer didn't change."""
    question = BY_ID.get(question_id)
    if question is None:
        raise KeyError(question_id)
    answer = text.strip()
    if not answer or len(answer) > MAX_ANSWER:
        raise ValueError("answer")
    key = f"{KEY_PREFIX}{question.id}"
    source = await db.scalar(
        select(KnowledgeSource)
        .where(KnowledgeSource.tenant_id == tenant, KnowledgeSource.source_key == key)
        .with_for_update()
    )
    now = await _now(db)
    previous = None
    if source is None:
        source = KnowledgeSource(
            id=uuid4(),
            tenant_id=tenant,
            source_key=key,
            title=question.text[:200],
            provenance_uri=f"sales-xray://founders-brain/{question.id}",
            source_kind=SOURCE_KIND,
        )
        db.add(source)
        await db.flush()
    else:
        previous = await db.scalar(
            select(KnowledgeSourceVersion)
            .where(
                KnowledgeSourceVersion.source_id == source.id,
                KnowledgeSourceVersion.tenant_id == tenant,
            )
            .order_by(KnowledgeSourceVersion.version_no.desc())
            .limit(1)
            .with_for_update()
        )
    passage = _passage(question, answer)
    if previous is not None and previous.status == "active":
        current = await db.scalar(
            select(KnowledgeChunk.passage).where(
                KnowledgeChunk.source_version_id == previous.id,
                KnowledgeChunk.tenant_id == tenant,
                KnowledgeChunk.ordinal == 0,
            )
        )
        if current == passage:
            return False
        previous.status = "superseded"
        previous.valid_until = now
        await db.flush()
    locator = f"founders-brain/{question.id}"
    version = KnowledgeSourceVersion(
        id=uuid4(),
        source_id=source.id,
        tenant_id=tenant,
        version_no=(previous.version_no + 1) if previous is not None else 1,
        status="active",
        valid_from=now,
        valid_until=None,
        content_sha256=canonical_knowledge_version_digest([(0, locator, passage)]),
        supersedes_version_id=previous.id if previous is not None else None,
    )
    db.add(version)
    await db.flush()
    db.add(KnowledgeVersionPurpose(source_version_id=version.id, tenant_id=tenant, purpose=PURPOSE))
    db.add(
        KnowledgeChunk(
            id=uuid4(),
            source_version_id=version.id,
            tenant_id=tenant,
            ordinal=0,
            locator=locator,
            passage=passage,
            content_sha256=hashlib.sha256(passage.encode("utf-8")).hexdigest(),
        )
    )
    await db.flush()
    return True


async def answer_for(db: AsyncSession, tenant: UUID, question: str) -> dict[str, str] | None:
    """The founder's answer that best fits a seller's question, when the workspace has the
    brain on and one fits; else None (Ask Dipak then answers exactly as before)."""
    if not await enabled(db, tenant):
        return None
    best: tuple[float, str, str] | None = None
    for question_id, passage, _ in await _active(db, tenant):
        score = match_score(question, passage)
        if score and (best is None or score > best[0]):
            best = (score, question_id, passage)
    if best is None:
        return None
    return {"question_id": best[1], "text": _answer_of(best[1], best[2])}


FOUNDER_LABEL = "Founder's answer"


def founder_message(
    found: dict[str, str], created_at: str, language: str | None = None
) -> dict[str, Any]:
    """The chat message shown before Dipak's lesson; ``language`` is the chat's, so the
    app labels it in that language (the founder's own words are never translated)."""
    return {
        "id": str(uuid4()),
        "role": "assistant",
        "source": "founder",
        "label": FOUNDER_LABEL,
        "text": found["text"],
        "founder_question_id": found["question_id"],
        **({"language": language} if language else {}),
        "created_at": created_at,
    }
