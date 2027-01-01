"""One long free talk, kept as separate answers (owner's order, 25 Dec 2026).

The app cuts a founder's talk into pieces on the phone and shows them; what he keeps comes
here in one go. All of it is kept or none. His words are kept as they came: a question that
has an answer gets the new words under the old ones, never instead of them, and the question
stays as visible as it was. Where that can't be, because the two differ in who may read them
or together are too long, the new words stand as a question of the company's own.

What he said about one question in several pieces is one answer. Sending the same talk again
changes nothing: a piece that is there already is left alone, also where he dropped or added
another one before he sent it again.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Final
from uuid import UUID, uuid5

from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.ask_dipak import founders_brain as brain
from ac_platform.ask_dipak import founders_brain_review as review

MOST: Final = 40


@dataclass(frozen=True, slots=True)
class Piece:
    """What he said about one thing: for a question of the guide (``question_id``), or with a
    question of its own."""

    text: str
    question_id: str | None = None
    question: str = ""
    topic: str = ""
    owner_only: bool = False
    # The app's own number for it in this talk: it stays the same when he drops another.
    key: int | None = None


@dataclass(frozen=True, slots=True)
class Landed:
    """Where a piece went, and whether anything changed. ``added``: under an older answer."""

    kind: str
    id: str
    changed: bool
    added: bool = False
    owner_only: bool = False


def holds(answer: str, words: str) -> bool:
    """Whether these very words are in the answer already, as a paragraph of their own."""
    return f"\n\n{words}\n\n" in f"\n\n{answer}\n\n"


def _joined(pieces: Sequence[Piece]) -> list[Piece]:
    """What is said about the same question, to the same people, as one piece; one that would
    be too long together stays on its own."""
    out: list[Piece] = []
    for piece in pieces:
        words = piece.text.strip()
        for at, one in enumerate(out):
            if (
                piece.question_id is not None
                and (one.question_id, one.owner_only) == (piece.question_id, piece.owner_only)
                and len(one.text) + len(words) + 2 <= brain.MAX_ANSWER
            ):
                out[at] = replace(one, text=f"{one.text}\n\n{words}")
                break
        else:
            out.append(replace(piece, text=words))
    return out


async def keep(
    db: AsyncSession,
    tenant: UUID,
    talk: UUID,
    pieces: Sequence[Piece],
    gate: review.Gate = review.OPEN_GATE,
) -> list[Landed]:
    """Keeps every piece, in the order he said them; as drafts where this person's words need
    somebody's yes (``gate``)."""
    if not pieces or len(pieces) > MOST:
        raise ValueError("pieces")
    keys = [piece.key for piece in pieces if piece.key is not None]
    if len(set(keys)) != len(keys):
        raise ValueError("keys")
    await brain.lock(db, tenant)
    landed: list[Landed] = []
    before = await brain.kept(db, tenant, private=True)
    if gate.drafts:
        # Words that wait already are added to, never lost under the next talk's.
        for draft in (await review.drafts(db, tenant)).values():
            if draft.kind == "asked":
                before[draft.id] = brain.Kept(draft.answer, draft.at, False, draft.owner_only)
    for at, piece in enumerate(_joined(pieces)):
        words = brain._clean(piece.text, brain.MAX_ANSWER, "answer")
        question = piece.question
        if piece.question_id is not None:
            guide = brain.BY_ID[piece.question_id]
            old = before.get(guide.id)
            if old is None:
                changed = await review.keep(
                    db, tenant, gate, guide.id, answer=words, owner_only=piece.owner_only
                )
                before[guide.id] = brain.Kept(words, datetime.now(UTC), False, piece.owner_only)
                landed.append(Landed("asked", guide.id, changed, owner_only=piece.owner_only))
                continue
            if old.owner_only == piece.owner_only:
                both = f"{old.text}\n\n{words}"
                there = holds(old.text, words)
                if there or len(both) <= brain.MAX_ANSWER:
                    if not there:
                        await review.keep(
                            db, tenant, gate, guide.id, answer=both, owner_only=old.owner_only
                        )
                    landed.append(
                        Landed("asked", guide.id, not there, True, owner_only=piece.owner_only)
                    )
                    continue
            question = question or guide.text
        mark = at if piece.key is None else f"key-{piece.key}"
        own_id = uuid5(tenant, f"founders-brain-talk:{talk}:{mark}").hex
        changed = await review.keep(
            db,
            tenant,
            gate,
            f"own:{own_id}",
            question=question,
            answer=words,
            topic=piece.topic,
            owner_only=piece.owner_only,
        )
        landed.append(Landed("own", own_id, changed, owner_only=piece.owner_only))
    return landed
