"""Queue Brain 4.0 by recording and transcript revision."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any, Literal, TypedDict
from uuid import UUID

from sqlalchemy import Connection, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

from ac_platform.conversation_intelligence.brain4_models import ConversationBrain4Job as Job
from ac_platform.conversation_intelligence.models import ConversationRecording

MAX_ATTEMPTS = 4
STALE = timedelta(minutes=15)
DEFER = timedelta(minutes=5)
# A read starts the moment its report is saved. A read the plan's own facts request already
# made is reused first, and a call that one pass is still working on is left to it (_claim).
INITIAL_DELAY = timedelta(0)
# A busy provider read nothing and charged nothing: such a read is asked again for a day.
REFUSED = frozenset(
    {
        "connect_error",
        "provider_http_429",
        "provider_http_500",
        "provider_http_502",
        "provider_http_503",
    }
)
REFUSED_FOR = timedelta(hours=24)
REFUSED_WAIT_MINUTES = 30


def retry_at(job: Job, outcome: str, now: datetime) -> datetime | None:
    """When a read that brought no answer is asked again; None when it stops."""
    wait = timedelta(minutes=min(2**job.attempts, REFUSED_WAIT_MINUTES))
    if outcome in REFUSED:
        return now + wait if now + wait < job.queued_at + REFUSED_FOR else None
    return now + timedelta(minutes=2**job.attempts) if job.attempts < MAX_ATTEMPTS else None


# The same source and transcript revision can be rendered through a newer report run.
_READ_EXISTS = """
    EXISTS (
        SELECT 1 FROM conversation_brain4_reviews b
        WHERE b.recording_id = d.recording_id AND b.source_sha256 = d.source_sha256
          AND b.transcript_revision = d.payload ->> 'transcript_revision'
          AND b.state = 'saved' AND b.erased_at IS NULL
    ) OR EXISTS (
        SELECT 1 FROM conversation_pointer_reviews p
        WHERE p.recording_id = d.recording_id AND p.source_sha256 = d.source_sha256
          AND p.transcript_revision = d.payload ->> 'transcript_revision'
          AND p.erased_at IS NULL AND p.version = 'pointer-review/1'
          AND json_typeof(p.payload -> 'brain4') = 'object'
    )
"""

# Select the same two report sources for the worker and backfill.
_LATEST_DRAFT = """
    SELECT n.draft_id, n.recording_id, n.tenant_id, n.run_id, n.source_sha256,
           n.payload, n.payload ->> 'transcript_revision' AS transcript_revision,
           n.recovered, n.checkpoint_id
    FROM (
        (SELECT d.id AS draft_id, d.recording_id, d.tenant_id, d.run_id, d.source_sha256,
                d.payload, d.created_at, false AS recovered, NULL::uuid AS checkpoint_id
         FROM conversation_report_drafts d
         WHERE d.recording_id = c.id AND d.erased_at IS NULL AND d.payload IS NOT NULL
         ORDER BY d.created_at DESC, d.id DESC LIMIT 1)
        UNION ALL
        (SELECT r.id, r.recording_id, r.tenant_id, r.run_id, r.source_sha256,
                r.payload, r.created_at, true, r.c2_checkpoint_id
         FROM conversation_retained_c5_versions r
         WHERE r.recording_id = c.id AND r.erased_at IS NULL AND r.payload IS NOT NULL
         ORDER BY r.created_at DESC, r.id DESC LIMIT 1)
    ) n
    ORDER BY n.created_at DESC, n.draft_id DESC
    LIMIT 1
"""

_MISSING = f"""
    FROM conversation_recordings c
    JOIN LATERAL ({_LATEST_DRAFT}) d ON true
    WHERE c.created_at >= :since AND c.deleted_at IS NULL
      AND d.source_sha256 = c.source_sha256
      AND d.transcript_revision IS NOT NULL
      AND NOT ({_READ_EXISTS})
"""  # noqa: S608 - fixed query fragments; the date is bound.

_DUE = text("""
    SELECT recording_id, transcript_revision FROM conversation_brain4_jobs
    WHERE state IN ('queued', 'running', 'retrying') AND next_attempt_at <= :now
    ORDER BY trigger = 'backfill', next_attempt_at, recording_id, transcript_revision
    LIMIT :limit
""")


def enqueue(
    connection: Any, recording_id: UUID, revision: str, now: datetime, *, trigger: str = "auto"
) -> bool:
    if trigger == "auto" and not connection.scalar(
        select(ConversationRecording.brain4_auto_eligible).where(
            ConversationRecording.id == recording_id
        )
    ):
        return False

    result = connection.execute(
        insert(Job)
        .values(
            recording_id=recording_id,
            transcript_revision=revision,
            trigger=trigger,
            state="queued",
            queued_at=now,
            next_attempt_at=now + INITIAL_DELAY,
        )
        .on_conflict_do_nothing()
        .returning(Job.recording_id)
    )
    return result.scalar_one_or_none() is not None


async def schedule(database: Any, draft: Any) -> None:
    """Schedule in the same transaction as the report. Replays preserve queue state."""
    revision = draft.payload["transcript_revision"]
    await database.run_sync(
        lambda sync: enqueue(sync.connection(), draft.recording_id, revision, draft.created_at)
    )


def due(connection: Any, now: datetime, limit: int) -> list[tuple[UUID, str]]:
    return [tuple(row) for row in connection.execute(_DUE, {"now": now, "limit": limit})]


def locked_job(session: Session, key: tuple[UUID, str]) -> Job | None:
    return session.scalar(
        select(Job)
        .where(Job.recording_id == key[0], Job.transcript_revision == key[1])
        .with_for_update(skip_locked=True)
        .execution_options(populate_existing=True)
    )


def latest_draft(connection: Any, recording_id: UUID) -> dict[str, Any] | None:
    row = (
        connection.execute(
            text(f"""
            SELECT d.draft_id, d.recording_id, d.tenant_id, d.run_id, d.source_sha256,
                   d.transcript_revision, d.recovered, d.checkpoint_id,
                   ({_READ_EXISTS}) AS has_read
            FROM conversation_recordings c
            JOIN LATERAL ({_LATEST_DRAFT}) d ON true
            WHERE c.id = :recording AND c.deleted_at IS NULL AND d.source_sha256 = c.source_sha256
        """),  # noqa: S608 - fixed query fragments; the recording id is bound.
            {"recording": recording_id},
        )
        .mappings()
        .first()
    )
    return dict(row) if row is not None else None


def segments(connection: Any, report: dict[str, Any]) -> list[dict[str, Any]]:
    if not report["recovered"]:
        from ac_platform.conversation_intelligence.pointer_review_cli import _segments

        return _segments(connection, report["draft_id"])
    saved = connection.execute(
        text("""
            SELECT payload -> 'segments' FROM conversation_checkpoints
            WHERE id = :checkpoint AND stage = 'C2' AND erased_at IS NULL
              AND recording_id = :recording AND payload ->> 'revision' = :revision
        """),
        {
            "checkpoint": report["checkpoint_id"],
            "recording": report["recording_id"],
            "revision": report["transcript_revision"],
        },
    ).scalar()
    return list(saved) if isinstance(saved, list) else []


def missing_count(connection: Connection, since: datetime) -> int:
    # Keep dry-run usable against the pre-queue schema.
    return int(
        connection.execute(text("SELECT count(*) " + _MISSING), {"since": since}).scalar_one()
    )


def missing_batch(connection: Any, since: datetime, size: int) -> list[tuple[UUID, str]]:
    query = f"""
        SELECT d.recording_id, d.transcript_revision
        {_MISSING}
        AND NOT EXISTS (
            SELECT 1 FROM conversation_brain4_jobs j
            WHERE j.recording_id = d.recording_id AND j.transcript_revision = d.transcript_revision
        )
        ORDER BY c.created_at, c.id
        LIMIT :size
    """  # noqa: S608 - fixed query fragments; parameters are bound.
    return [tuple(row) for row in connection.execute(text(query), {"since": since, "size": size})]


class RatingProgress(TypedDict):
    brain4_status: Literal["rating", "still_rating", "delayed", "not_rated", "saved"]
    brain4_started_at: str | None


async def rating_progress(
    database: AsyncSession,
    envelope: dict[str, Any],
    *,
    has_read: bool,
    now: datetime | None = None,
) -> RatingProgress:
    """Project the current read and its original queue time for this transcript revision."""
    try:
        key = (UUID(str(envelope["recording_id"])), str(envelope["transcript_revision"]))
    except (KeyError, ValueError):
        job = None
    else:
        job = await database.get(Job, key)

    progress: RatingProgress = {
        "brain4_status": "saved" if has_read else "not_rated",
        "brain4_started_at": job.queued_at.astimezone(UTC).isoformat() if job is not None else None,
    }
    if has_read or job is None or job.state in {"closed", "saved"} or job.next_attempt_at is None:
        return progress

    elapsed = (now or datetime.now(UTC)) - job.queued_at
    if elapsed >= timedelta(minutes=20):
        progress["brain4_status"] = "delayed"
    elif elapsed >= timedelta(minutes=10):
        progress["brain4_status"] = "still_rating"
    else:
        progress["brain4_status"] = "rating"
    return progress
