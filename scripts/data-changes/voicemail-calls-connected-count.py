"""Count past voicemail calls still read as Connected (B07, Dipak 10 Dec 2026). READ-ONLY.

Before fix/sx-voicemail-truth, a call whose recording the AI held as no conversation (a
carrier voicemail, a network message) kept ``connected`` on Home. The fix marks new ones as
they are held (``lead_desk.call_evidence.held_no_conversation``). This script only counts
the older ones the same rule would mark, per workspace, and changes nothing: it opens one
read-only transaction and rolls it back. Applying a correction is a separate, owner-approved
data change (OWNER-APPROVED DATA CHANGES); it would call ``mark_no_conversation`` per call.

    docker exec -i <api> python - '<input JSON>' < voicemail-calls-connected-count.py
input: {"days": 30 (1-365), "tenant": optional workspace id}
Prints counts only: no lead names, numbers, transcripts or audio.
"""

from __future__ import annotations

import asyncio
import json
import sys
from collections import Counter
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from ac_platform.application.settings import get_settings
from ac_platform.call_ai import policy
from ac_platform.conversation_intelligence.models import (
    ConversationCheckpoint,
    ConversationProcessingPlan,
)
from ac_platform.lead_desk.call_evidence import evidence_for, overlay, recording_calls, voicemail
from ac_platform.lead_desk.models import LeadEvent
from ac_platform.lead_desk.store import call_seconds

MAX_SECONDS = policy.VOICEMAIL_MAX_MS // 1000
_SUBMISSIONS = text(
    """
    SELECT submission_id FROM conversation_guest_submissions
    WHERE tenant_id = :tenant AND recording_id = :recording
    """
)


async def _held(db: AsyncSession, since: datetime, tenant: UUID | None) -> list[tuple[UUID, UUID]]:
    """(tenant, recording) whose newest plan is held as no conversation."""
    plan = ConversationProcessingPlan
    query = (
        select(plan.tenant_id, plan.recording_id, plan.state, plan.progress)
        .where(plan.created_at >= since, plan.erased_at.is_(None))
        .order_by(plan.recording_id, plan.created_at.desc(), plan.id.desc())
        .distinct(plan.recording_id)
    )
    if tenant is not None:
        query = query.where(plan.tenant_id == tenant)
    return [
        (row.tenant_id, row.recording_id)
        for row in (await db.execute(query)).all()
        if row.state == "held"
        and isinstance(row.progress, dict)
        and row.progress.get("failure_code") == "ai_no_conversation"
    ]


async def _transcript(db: AsyncSession, recording: UUID) -> dict[str, Any]:
    payload = await db.scalar(
        select(ConversationCheckpoint.payload)
        .where(
            ConversationCheckpoint.recording_id == recording,
            ConversationCheckpoint.stage == "C2",
            ConversationCheckpoint.erased_at.is_(None),
        )
        .order_by(ConversationCheckpoint.created_at.desc())
        .limit(1)
    )
    return payload if isinstance(payload, dict) else {}


async def _calls(db: AsyncSession, tenant: UUID, recording: UUID) -> list[LeadEvent]:
    """The lead calls this recording belongs to, as mark_no_conversation finds them."""
    submissions = list(
        (await db.scalars(_SUBMISSIONS, {"tenant": tenant, "recording": recording})).all()
    )
    return await recording_calls(db, tenant, submissions)


async def count(db: AsyncSession, *, days: int, tenant: UUID | None) -> dict[str, Any]:
    since = datetime.now(UTC) - timedelta(days=days)
    totals: Counter[str] = Counter()
    per: dict[str, Counter[str]] = {}
    for workspace, recording in await _held(db, since, tenant):
        line = per.setdefault(str(workspace), Counter())
        line["held_no_conversation"] += 1
        if not policy.voicemail(await _transcript(db, recording)):
            line["longer_than_voicemail"] += 1
            continue
        calls = await _calls(db, workspace, recording)
        if not calls:
            line["no_lead_call"] += 1
            continue
        markers = await evidence_for(db, workspace, [call.id for call in calls])
        for call in calls:
            current = overlay(call.data, markers.get(str(call.id), ()))
            if voicemail(current):
                line["already_marked"] += 1
            elif call_seconds(current) > MAX_SECONDS:
                line["phone_measured_longer"] += 1
            else:
                line["would_mark_not_connected"] += 1
    for line in per.values():
        totals.update(line)
    return {
        "mode": "dry-run (read-only, nothing written)",
        "days": days,
        "totals": dict(totals),
        "workspaces": {key: dict(value) for key, value in sorted(per.items())},
    }


async def main(raw: str) -> int:
    spec = json.loads(raw or "{}")
    days = int(spec.get("days", 30))
    if not 1 <= days <= 365:
        raise SystemExit(json.dumps({"refused": "days_out_of_range"}))
    tenant = UUID(str(spec["tenant"])) if spec.get("tenant") else None
    engine = create_async_engine(get_settings().database_url)
    try:
        async with AsyncSession(engine) as db:
            await db.execute(text("SET TRANSACTION READ ONLY"))
            try:
                print(json.dumps(await count(db, days=days, tenant=tenant), indent=2))
            finally:
                await db.rollback()
    finally:
        await engine.dispose()
    return 0


if __name__ == "__main__":
    args = [arg for arg in sys.argv[1:] if not arg.startswith("--")]
    raise SystemExit(asyncio.run(main(args[0] if args else "{}")))
