"""Whether somebody waits in front of a call's screen while it is heard or written up.

A route on Flex (``gemini_tiers``) may stay in the half-price queue for minutes.
That suits a call that came from the phone by itself. It does not suit a call somebody added
by hand, started with a tap, tried again or asked the full report of: that one goes on
standard at once, its listening and its text alike.

The worker asks when it sends the request, from records that are already there. Nothing is
stored for it: a call queued before this rule is read the same way, and a recording whose
records do not say how it came keeps the older rule (``FLEX_MIN_AUDIO_MS`` alone).
"""

from __future__ import annotations

from typing import Any, Final
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.audit.models import AuditEvent
from ac_platform.call_ai.models import CallAiDecision
from ac_platform.conversation_intelligence.capture_source import upload_kind
from ac_platform.conversation_intelligence.guest_models import ConversationGuestSubmission
from ac_platform.conversation_intelligence.models import (
    ConversationPlanStageAuthorization,
    ConversationRecording,
)
from ac_platform.conversation_intelligence.safe_stage_retry import predecessor_id

# Written in the same transaction as the plan's acceptance whenever nobody tapped: by the
# server's starter (``auto_start.STARTED``), by an app under standing consent, by telephony.
AUTO_STARTED: Final = "conversation.auto_analysis_started"


async def person_waits(
    database: AsyncSession,
    recording: ConversationRecording,
    *,
    quote_id: UUID,
    checkpoint: dict[str, Any],
) -> bool:
    if predecessor_id(checkpoint) is not None:
        return True  # "Try again" is always somebody's tap.
    if await database.scalar(
        select(CallAiDecision.id)
        .where(
            CallAiDecision.tenant_id == recording.tenant_id,
            CallAiDecision.recording_id == recording.id,
            CallAiDecision.decision == "upgraded",
        )
        .limit(1)
    ):
        return True  # "Get full report" on a call that had stopped early.
    submission = await database.scalar(
        select(ConversationGuestSubmission).where(
            ConversationGuestSubmission.tenant_id == recording.tenant_id,
            ConversationGuestSubmission.recording_id == recording.id,
        )
    )
    if submission is None:
        return False
    if upload_kind(submission.capture_source) == "manual":
        return True
    plan_id = await database.scalar(
        select(ConversationPlanStageAuthorization.plan_id).where(
            ConversationPlanStageAuthorization.quote_id == quote_id
        )
    )
    if plan_id is None:
        return False
    started_by_itself = await database.scalar(
        select(AuditEvent.id)
        .where(
            AuditEvent.tenant_id == recording.tenant_id,
            AuditEvent.action == AUTO_STARTED,
            AuditEvent.resource_type == "conversation_submission",
            AuditEvent.resource_id == str(submission.submission_id),
            AuditEvent.payload["plan_id"].as_string() == str(plan_id),
        )
        .limit(1)
    )
    return started_by_itself is None
