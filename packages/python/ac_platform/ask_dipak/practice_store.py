"""Where practice results are kept: the existing practice tables, one row a result.

``practice_set_versions`` holds what was asked and ``practice_responses`` each answer; the
database refuses to change either, so a result cannot be edited afterwards. A result is one
per key (``claim``): the unique digest stops a second one even when two phones start at the
same moment. No words of a talk are ever kept here, only lesson IDs, picks and marks.

These rows are practice, never an official score of a person.
"""

from __future__ import annotations

import hashlib
from collections.abc import Sequence
from datetime import date, datetime, timedelta, timezone
from typing import Any, Final
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.identity.models import Person
from ac_platform.practice.models import PracticeAttempt, PracticeResponse, PracticeSetVersion

IST: Final = timezone(timedelta(hours=5, minutes=30))
WEEKLY_TEST: Final = "sales_xray_weekly_test"
ROLE_PLAY: Final = "sales_xray_role_play"


def week_of(now: datetime) -> date:
    """The Monday of this week in India."""
    today = now.astimezone(IST).date()
    return today - timedelta(days=today.weekday())


def digest(*parts: object) -> str:
    return hashlib.sha256("\x1f".join(str(part) for part in parts).encode()).hexdigest()


async def hold(db: AsyncSession, person_id: UUID) -> None:
    """One change of a person's practice at a time, whichever phone it comes from."""
    await db.execute(select(Person.id).where(Person.id == person_id).with_for_update())


async def find(
    db: AsyncSession, *, tenant_id: UUID, person_id: UUID, claim: str, lock: bool = False
) -> tuple[PracticeAttempt, PracticeSetVersion] | None:
    query = (
        select(PracticeAttempt, PracticeSetVersion)
        .join(PracticeSetVersion, PracticeSetVersion.id == PracticeAttempt.set_version_id)
        .where(
            PracticeSetVersion.tenant_id == tenant_id,
            PracticeSetVersion.content_digest == claim,
            PracticeAttempt.tenant_id == tenant_id,
            PracticeAttempt.person_id == person_id,
        )
    )
    if lock:
        query = query.with_for_update(of=PracticeAttempt)
    row = (await db.execute(query)).first()
    return None if row is None else (row[0], row[1])


async def begin(
    db: AsyncSession,
    *,
    tenant_id: UUID,
    person_id: UUID,
    family: str,
    claim: str,
    snapshot: dict[str, Any],
    now: datetime,
) -> tuple[PracticeAttempt, PracticeSetVersion]:
    version = PracticeSetVersion(
        id=uuid4(),
        tenant_id=tenant_id,
        family_id=family,
        definition_version="1",
        content_digest=claim,
        snapshot=snapshot,
        created_at=now,
    )
    db.add(version)
    await db.flush()
    attempt = PracticeAttempt(
        id=uuid4(),
        tenant_id=tenant_id,
        person_id=person_id,
        set_version_id=version.id,
        revision=0,
        state="in_progress",
        issued_at=now,
        updated_at=now,
        completed_at=None,
    )
    db.add(attempt)
    await db.flush()
    return attempt, version


def answer(
    db: AsyncSession,
    attempt: PracticeAttempt,
    *,
    item: str,
    sequence: int,
    selections: list[int],
    feedback: dict[str, Any],
    now: datetime,
) -> PracticeResponse:
    row = PracticeResponse(
        id=uuid4(),
        tenant_id=attempt.tenant_id,
        person_id=attempt.person_id,
        attempt_id=attempt.id,
        item_id=item,
        sequence=sequence,
        selections=selections,
        feedback=feedback,
        created_at=now,
    )
    db.add(row)
    attempt.revision += 1
    attempt.updated_at = now
    return row


def finish(attempt: PracticeAttempt, now: datetime) -> None:
    attempt.state = "completed"
    attempt.completed_at = now
    attempt.updated_at = now


async def answers(db: AsyncSession, attempts: Sequence[UUID]) -> dict[UUID, list[PracticeResponse]]:
    """Each result's answers, in the order they were given."""
    out: dict[UUID, list[PracticeResponse]] = {}
    if not attempts:
        return out
    rows = await db.scalars(
        select(PracticeResponse)
        .where(PracticeResponse.attempt_id.in_(attempts))
        .order_by(PracticeResponse.attempt_id, PracticeResponse.sequence)
    )
    for row in rows:
        out.setdefault(row.attempt_id, []).append(row)
    return out


async def results(
    db: AsyncSession,
    *,
    tenant_id: UUID,
    people: Sequence[UUID],
    family: str,
    since: datetime,
) -> list[tuple[PracticeAttempt, dict[str, Any]]]:
    """The results of these people in this workspace since then, newest first."""
    if not people:
        return []
    rows = await db.execute(
        select(PracticeAttempt, PracticeSetVersion.snapshot)
        .join(PracticeSetVersion, PracticeSetVersion.id == PracticeAttempt.set_version_id)
        .where(
            PracticeAttempt.tenant_id == tenant_id,
            PracticeAttempt.person_id.in_(people),
            PracticeAttempt.issued_at >= since,
            PracticeSetVersion.family_id == family,
        )
        .order_by(PracticeAttempt.issued_at.desc(), PracticeAttempt.id.desc())
    )
    return [(attempt, dict(snapshot or {})) for attempt, snapshot in rows.all()]
