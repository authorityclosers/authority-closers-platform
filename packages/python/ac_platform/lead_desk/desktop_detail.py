"""Additive reads for the New desktop lead page."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from uuid import UUID

from ac_platform.conversation_intelligence.acquisition_library import library_row_summary
from ac_platform.conversation_intelligence.acquisition_reports import AcquisitionReports
from ac_platform.conversation_intelligence.acquisition_sessions import AcquisitionSessions
from ac_platform.conversation_intelligence.application import ConversationError
from ac_platform.conversation_intelligence.guest_ownership import GuestOwnership
from ac_platform.conversation_intelligence.pointer_review import latest_review
from ac_platform.conversation_intelligence.sensitive_segments import WITHHELD_MARKER
from ac_platform.kernel.authz import ActorContext
from ac_platform.lead_desk.contracts import (
    LeadEventView,
    LeadReportMoment,
    LeadReportSummary,
)

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk


def _object(value: object) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _moments(content: dict[str, Any]) -> tuple[LeadReportMoment, ...]:
    overview = _object(content.get("overview"))
    rewatch = overview.get("rewatch")
    if isinstance(rewatch, list):
        candidates = rewatch
    else:
        candidates = [
            item
            for key in (
                "strengths",
                "improvements",
                "missed_opportunities",
                "objection_analysis",
                "closing_analysis",
            )
            if isinstance(values := content.get(key), list)
            for item in values
        ]
    moments: dict[tuple[int, int], LeadReportMoment] = {}
    for item in candidates:
        moment = _object(item)
        label = moment.get("text") or moment.get("title")
        evidence = moment.get("evidence")
        if (
            not isinstance(label, str)
            or not label.strip()
            or label == WITHHELD_MARKER
            or not isinstance(evidence, list)
        ):
            continue
        for value in evidence:
            clip = _object(value)
            if clip.get("quote") == WITHHELD_MARKER:
                continue
            start, end = clip.get("start_ms"), clip.get("end_ms")
            if type(start) is not int or type(end) is not int or not 0 <= start < end:
                continue
            interval = start, end
            if interval not in moments:
                moments[interval] = LeadReportMoment(
                    start_ms=start, end_ms=end, label=label.strip()
                )
            if len(moments) == 2:
                return tuple(moments.values())
    return tuple(moments.values())


async def report_summaries(
    desk: LeadDesk, events: tuple[LeadEventView, ...]
) -> dict[UUID, LeadReportSummary]:
    """Read the newest ready calls through the normal report access and withholding rules.

    Keep the first load bounded. Older calls retain their ordinary report links.
    """
    caller = desk.viewer
    if caller.session_id is None:
        return {}
    ready = list(
        dict.fromkeys(
            event.report.id
            for event in events
            if event.report is not None and event.report.state == "ready" and event.report.id
        )
    )[:8]
    if not ready:
        return {}

    actor = ActorContext(caller.person_id, caller.session_id, caller.tenant_id)
    reports = AcquisitionReports(
        GuestOwnership(
            AcquisitionSessions(
                desk.db,
                tenant_id=desk.tenant_id,
                policy_revision="lead-desktop-read",
                trial_enabled=False,
            )
        )
    )
    result: dict[UUID, LeadReportSummary] = {}
    for submission_id in ready:
        try:
            envelope = await reports.report(
                submission_id,
                actor=actor,
                allow_organisation_read=True,
                previous_context=False,
                shared_identity_locks=True,
            )
        except ConversationError:
            continue
        content = _object(_object(envelope.get("report")).get("content"))
        if not content:
            continue
        review = _object(await latest_review(desk.db, envelope))
        score = _object(review.get("overall")).get("score")
        words = library_row_summary(content) or {}
        result[submission_id] = LeadReportSummary(
            score=score if type(score) is int and 0 <= score <= 100 else None,
            assessment=words.get("assessment"),
            moments=_moments(content),
        )
    return result
