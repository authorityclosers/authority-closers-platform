"""Bounded account library over immutable upload ownership and explicit claims."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Final, Literal
from uuid import UUID

from sqlalchemy import Select, and_, bindparam, case, func, or_, select, text, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.conversation_intelligence.acquisition_models import (
    ConversationAcquisitionUsage,
    ConversationVisitorClaim,
)
from ac_platform.conversation_intelligence.acquisition_reports import AcquisitionReports
from ac_platform.conversation_intelligence.application import ConversationNotFound
from ac_platform.conversation_intelligence.canary import recording_is_canary
from ac_platform.conversation_intelligence.capture_source import upload_kind
from ac_platform.conversation_intelligence.guest_models import ConversationGuestSubmission
from ac_platform.conversation_intelligence.guest_ownership import GuestOwnership, SubmissionScope
from ac_platform.conversation_intelligence.models import (
    ConversationPermission,
    ConversationProcessingPlan,
    ConversationRecording,
    ConversationReportDraft,
    ConversationRun,
)
from ac_platform.conversation_intelligence.recovery_models import ConversationRetainedC5Version
from ac_platform.conversation_intelligence.report_saves import saved_submissions
from ac_platform.conversation_intelligence.sensitive_segment_models import (
    ConversationSensitiveSegmentMark,
)
from ac_platform.conversation_intelligence.sensitive_segments import withhold
from ac_platform.conversation_intelligence.sensitive_segments_store import withheld_plan_for
from ac_platform.conversation_intelligence.submission_label_models import (
    ConversationSubmissionLabelRevision,
)
from ac_platform.identity.models import Person
from ac_platform.kernel.authz import ActorContext

PAGE_SIZE = 20
# The largest page a caller may ask for (Reports V4, 13 Nov 2026: the whole report library
# for search and filters in a few reads, never one read per 20 calls).
MAX_PAGE_SIZE = 100
# The lead each listed call belongs to, read as plain SQL so the call library does not
# depend on the Lead Desk's models (slice 7, 22 Oct 2026). First the lead history's call
# events (index ix_lead_desk_event_call_submission, migration 0122), then each lead's
# latest call (last_submission_id) for calls the history doesn't name.
_CALL_LEADS = text(
    """
    SELECT e.data ->> 'submission_id' AS submission_id, l.id, l.name, l.stage, l.step,
           l.pipeline_key, l.pipeline, e.created_at AS named_at, 0 AS fallback
    FROM lead_desk_events e
    JOIN lead_desk_leads l ON l.tenant_id = e.tenant_id AND l.id = e.lead_id
    WHERE e.tenant_id = :tenant AND e.kind = 'call'
      AND e.data ->> 'submission_id' IN :submissions
    UNION ALL
    SELECT CAST(l.last_submission_id AS text), l.id, l.name, l.stage, l.step,
           l.pipeline_key, l.pipeline, l.updated_at, 1
    FROM lead_desk_leads l
    WHERE l.tenant_id = :tenant AND l.last_submission_id IN :ids
    """
).bindparams(bindparam("submissions", expanding=True), bindparam("ids", expanding=True))
# How the Report's Overview says the call ended (report_overview.ObservedOutcome).
_OUTCOMES = frozenset({"closed", "follow_up", "no_sale", "future_date", "disqualified", "unclear"})


def _submission_owner_filter(
    usage: Any,
    claim: Any,
    *,
    person_id: UUID | None,
    visitor_id: UUID | None,
) -> Any:
    """Use the same direct/claimed account and visitor scope as the library."""
    return (
        or_(usage.person_id == person_id, claim.person_id == person_id)
        if person_id is not None
        else usage.visitor_id == visitor_id
    )


async def earlier_report_submission_id(
    ownership: GuestOwnership,
    *,
    submission_id: UUID,
    source_sha256: str,
    token: str | None = None,
    actor: ActorContext | None = None,
    shared_identity_locks: bool = False,
    any_order: bool = False,
) -> str | None:
    """Find the latest earlier retained report owned by this account or guest session;
    ``any_order``: on any other upload, a later one too."""
    now = await ownership.sessions._admit()
    visitor_id, person_id = await ownership.sessions._owner(
        None if actor is not None else token,
        actor,
        now,
        shared_identity_locks=shared_identity_locks,
    )
    current = await ownership.database.scalar(
        select(ConversationAcquisitionUsage).where(
            ConversationAcquisitionUsage.tenant_id == ownership.tenant_id,
            ConversationAcquisitionUsage.submission_id == submission_id,
            ConversationAcquisitionUsage.source_sha256 == source_sha256,
        )
    )
    if current is None:
        return None
    usage = ConversationAcquisitionUsage
    claim = ConversationVisitorClaim
    query = (
        select(usage)
        .outerjoin(
            claim, and_(claim.visitor_id == usage.visitor_id, claim.tenant_id == usage.tenant_id)
        )
        .where(
            usage.tenant_id == ownership.tenant_id,
            usage.source_sha256 == source_sha256,
            _submission_owner_filter(usage, claim, person_id=person_id, visitor_id=visitor_id),
            usage.submission_id != submission_id
            if any_order
            else tuple_(usage.created_at, usage.submission_id)
            < (current.created_at, current.submission_id),
        )
    )
    rows = (
        await ownership.database.scalars(
            query.order_by(usage.created_at.desc(), usage.submission_id.desc()).limit(PAGE_SIZE)
        )
    ).all()
    reports = AcquisitionReports(ownership)
    for row in rows:
        try:
            progress = await reports.progress(
                row.submission_id,
                token=None if actor is not None else token,
                actor=actor,
                shared_identity_locks=shared_identity_locks,
            )
        except ConversationNotFound:
            continue
        if progress["has_report"]:
            return str(row.submission_id)
    return None


async def heard_already(
    ownership: GuestOwnership, scope: SubmissionScope, *, actor: ActorContext
) -> bool:
    """Whether another upload of this seller's same recording has its report, or is being
    analysed now: a start without a tap then leaves this one to its seller, so one recording
    is analysed once. One that failed or was deleted does not count, nor does another
    person's; a call that was started before stays started."""
    plan, link = ConversationProcessingPlan, ConversationGuestSubmission
    usage, claim = ConversationAcquisitionUsage, ConversationVisitorClaim
    started = select(plan.id).where(
        plan.tenant_id == scope.tenant_id,
        plan.recording_id == scope.recording_id,
        plan.acceptance_command_id.is_not(None),
    )
    if await ownership.database.scalar(started.limit(1)) is not None:
        return False
    running = (
        select(plan.id)
        .join(link, and_(link.tenant_id == plan.tenant_id, link.recording_id == plan.recording_id))
        .join(usage, usage.id == link.usage_id)
        .outerjoin(
            claim, and_(claim.visitor_id == usage.visitor_id, claim.tenant_id == usage.tenant_id)
        )
        .where(
            usage.tenant_id == scope.tenant_id,
            usage.source_sha256 == scope.source_sha256,
            usage.submission_id != scope.submission_id,
            _submission_owner_filter(usage, claim, person_id=actor.person_id, visitor_id=None),
            plan.state == "active",
            plan.erased_at.is_(None),
        )
    )
    if await ownership.database.scalar(running.limit(1)) is not None:
        return True
    earlier = await earlier_report_submission_id(
        ownership,
        submission_id=scope.submission_id,
        source_sha256=scope.source_sha256,
        actor=actor,
        shared_identity_locks=True,
        any_order=True,
    )
    return earlier is not None


def _account_library_query(
    actor: ActorContext, now: datetime | None = None, *, every_owner: bool = False
) -> Select[tuple[ConversationAcquisitionUsage]]:
    """Share the library scope; omit availability only for immutable cursor lookup.

    ``every_owner`` widens the person filter to every account-owned call in the
    actor's tenant; the caller must already hold organisation-wide authority.
    """
    usage, claim = ConversationAcquisitionUsage, ConversationVisitorClaim
    link, recording = ConversationGuestSubmission, ConversationRecording
    permission = ConversationPermission
    query = (
        select(usage)
        .outerjoin(
            claim, and_(claim.visitor_id == usage.visitor_id, claim.tenant_id == usage.tenant_id)
        )
        .join(
            link,
            and_(
                link.usage_id == usage.id,
                link.tenant_id == usage.tenant_id,
                link.submission_id == usage.submission_id,
            ),
        )
        .join(
            recording,
            and_(
                recording.id == link.recording_id,
                recording.tenant_id == link.tenant_id,
                recording.person_id == link.person_id,
                recording.source_sha256 == link.source_sha256,
                recording.source_sha256 == usage.source_sha256,
            ),
        )
        .join(
            permission,
            and_(
                permission.id == recording.permission_id,
                permission.tenant_id == recording.tenant_id,
                permission.person_id == recording.person_id,
                permission.source_sha256 == recording.source_sha256,
            ),
        )
        .where(
            usage.tenant_id == actor.tenant_id,
            func.coalesce(usage.person_id, claim.person_id).is_not(None)
            if every_owner
            else _submission_owner_filter(usage, claim, person_id=actor.person_id, visitor_id=None),
            ~recording_is_canary(),
        )
    )
    if now is not None:
        query = query.where(
            recording.state.in_(("awaiting_upload", "ready")),
            permission.revoked_at.is_(None),
            permission.retention_until > now,
        )
    return query


async def account_library(
    ownership: GuestOwnership,
    actor: ActorContext,
    *,
    before: UUID | None = None,
    shared_identity_locks: bool = False,
    include_owners: bool = False,
    order: Literal["newest", "reports_first"] = "newest",
    include_summary: bool = False,
    include_leads: bool = False,
    include_kind: bool = False,
    include_saved: bool = False,
    include_outcome: bool = False,
    include_report: bool = False,
    limit: int | None = None,
) -> dict[str, Any]:
    """Read retained direct/claimed uploads without renewing or assigning ownership.

    ``order="reports_first"`` lists calls whose analysis started (a Report, in
    progress or paused) before calls never analysed, each newest first. A call
    only moves when its analysis starts, and then only ahead of the cursor, so
    a page never repeats an earlier page's call.

    The cursor is a selector into the permitted immutable receipts, never an
    owner assertion. It remains usable after deletion of a previous page's last
    call. Rounded duration comes from the immutable source allowance receipt.
    The page is rechecked in one statement under the recording read fence
    (``_page_rows``), never call by call. Organisation owners/admins can read
    all account-owned calls; this grants no write/audio access.

    ``include_summary`` adds each row's ``summary`` (``_row_summaries``): what
    a list row shows from its Report, so a list never reads whole Reports.

    ``include_leads`` adds ``lead`` to each call a lead names (``call_leads``,
    one more statement for the page); a call no lead names has no ``lead``.

    ``include_kind`` adds each row's ``upload`` ("auto": the phone or desktop app
    captured and uploaded it; "manual": someone chose the file, ``upload_kind``) and
    ``lead_side``: "inbound" or "cold" for a call a lead names (the lead's side, as
    Lead Desk reads it: only Cold and history leads are not Inbound), else null.
    Reports V4 files each report under them (Dipak's spec, 13 Nov 2026).

    ``include_saved`` adds ``saved``: whether the signed-in person saved the call's
    report (``report_saves``; Saved Reports in the Reports filter).

    ``include_outcome`` adds ``outcome``: "no_conversation" when the AI held the call as no
    conversation (a voicemail or a network message; B07, 10 Dec 2026), else null. Opt-in for
    the desktop and list readers: the phone's list and report read exactly what they did.

    ``include_report`` adds ``report``: ``{"id", "state", "eta_s"}`` (``report_state``), so
    a calls row can open its report in one tap or say it is being read (after-call spec,
    11 Dec 2026). Opt-in like ``outcome``: the list's strict readers see what they did.

    ``limit`` is the page size, from 1 to ``MAX_PAGE_SIZE`` (none: ``PAGE_SIZE``).
    """
    if limit is None:
        limit = PAGE_SIZE
    if not 1 <= limit <= MAX_PAGE_SIZE:
        raise ValueError("limit must be between 1 and MAX_PAGE_SIZE")
    now = await ownership.sessions._admit()
    await ownership.sessions._owner(
        None,
        actor,
        now,
        shared_identity_locks=shared_identity_locks,
    )
    every_owner = await ownership.organisation_call_reader(actor)
    usage = ConversationAcquisitionUsage
    query = _account_library_query(actor, now, every_owner=every_owner)
    started = _analysis_started() if order == "reports_first" else None
    if before is not None:
        lookup = _account_library_query(actor, every_owner=every_owner).where(
            usage.submission_id == before
        )
        found = (
            await ownership.database.execute(
                lookup if started is None else lookup.add_columns(started)
            )
        ).first()
        if found is None:
            raise ConversationNotFound("This saved-call page is unavailable.")
        cursor = found[0]
        if started is None:
            query = query.where(
                tuple_(usage.created_at, usage.submission_id)
                < (cursor.created_at, cursor.submission_id)
            )
        else:
            query = query.where(
                tuple_(started, usage.created_at, usage.submission_id)
                < (found[1], cursor.created_at, cursor.submission_id)
            )
    ordering: tuple[Any, ...] = (usage.created_at.desc(), usage.submission_id.desc())
    if started is not None:
        ordering = (started.desc(), *ordering)
    rows = (await ownership.database.scalars(query.order_by(*ordering).limit(limit + 1))).all()
    page = rows[:limit]
    current = await _page_rows(
        ownership, actor, now, every_owner=every_owner, receipt_ids=[row.id for row in page]
    )
    owners = include_owners and every_owner
    if owners:
        from ac_platform.organisations.activity import _mask_email
    summaries = (
        await _row_summaries(ownership.database, list(current.values())) if include_summary else {}
    )
    lead_rows = (
        await _call_lead_rows(
            ownership.database,
            actor.tenant_id,
            [row.submission_id for row in page],
            person_id=actor.person_id,
        )
        if include_leads or include_kind
        else {}
    )
    saved = (
        await saved_submissions(
            ownership.database,
            tenant_id=actor.tenant_id,
            person_id=actor.person_id,
            submission_ids=[row.submission_id for row in page],
        )
        if include_saved and actor.tenant_id is not None
        else set()
    )
    silent = (
        await _no_conversation(ownership.database, list(current.values()))
        if include_outcome
        else set()
    )
    entries = []
    for row in page:
        found = current.get(row.id)
        if found is None:
            # A concurrent deletion may win before the record locks.
            # Never return the stale selector; pagination still advances past it.
            continue
        entry: dict[str, Any] = {
            "submission_id": str(row.submission_id),
            "created_at": row.created_at.isoformat(),
            "duration_seconds": row.reserved_seconds,
            "display_name": found.display_name,
            "display_name_revision": found.display_name_revision,
            "state": "report_ready"
            if found.has_report
            else found.plan_state
            if found.plan_state is not None
            else found.recording_state,
            "has_report": bool(found.has_report),
            **(
                dict(
                    owner_person_id=str(found.owner_id),
                    owner_name=found.owner_name or _mask_email(found.owner_email),
                )
                if owners and found.owner_id is not None
                else {}
            ),
        }
        if include_summary:
            entry["summary"] = summaries.get(found.recording_id) if found.has_report else None
        named = lead_rows.get(row.submission_id)
        if named is not None and include_leads:
            entry["lead"] = _public_lead(named)
        if include_kind:
            entry["upload"] = upload_kind(found.capture_source)
            entry["lead_side"] = None if named is None else _lead_side(named.pipeline)
        if include_saved:
            entry["saved"] = row.submission_id in saved
        if include_outcome:
            entry["outcome"] = "no_conversation" if found.recording_id in silent else None
        if include_report:
            entry["report"] = report_state(
                row.submission_id,
                has_report=bool(found.has_report),
                plan_state=found.plan_state,
                seconds=row.reserved_seconds,
                since=row.created_at,
                now=now,
            )
        entries.append(entry)
    return {
        "submissions": entries,
        "next_cursor": str(rows[limit - 1].submission_id) if len(rows) > limit else None,
    }


# A full report takes about 1.5 min (production, 30 days to 11 Dec 2026: median 83 s,
# 90th percentile 108 s from its plan to its report); longer calls take a little longer.
REPORT_BASE_SECONDS: Final = 90
REPORT_SECONDS_PER_CALL_SECOND: Final = 0.3
REPORT_MIN_ETA: Final = 15


def report_state(
    submission_id: UUID | None,
    *,
    has_report: bool,
    plan_state: str | None,
    seconds: int | None,
    since: datetime | None,
    now: datetime,
) -> dict[str, Any]:
    """A call's report as a calls row shows it: ``ready`` (open it), ``reading`` (being
    made; ``eta_s`` is a calm estimate of the seconds left), ``short`` (a short call or no
    conversation: no full report by design), ``no_recording`` (talked, nothing uploaded) or
    ``none`` (not analysed: AI off, data only, stopped, never started)."""
    eta: int | None = None
    if submission_id is None:
        state = "no_recording"
    elif has_report:
        state = "ready"
    elif plan_state == "active":
        state = "reading"
        total = REPORT_BASE_SECONDS + REPORT_SECONDS_PER_CALL_SECOND * max(0, seconds or 0)
        spent = max(0.0, (now - since).total_seconds()) if since is not None else 0.0
        eta = max(REPORT_MIN_ETA, round(total - spent))
    elif plan_state == "short_call":
        state = "short"
    else:
        state = "none"
    return {
        "id": str(submission_id) if submission_id is not None else None,
        "state": state,
        "eta_s": eta,
    }


# AI on calls: a call its seller's level stopped reads as that level, not as a held call
# that needs attention. Short calls (owner, 21 Oct 2026): transcript and lead details only.
_HELD_BY_LEVEL: Final = {
    "ai_data_only": "data_only",
    "ai_off": "ai_off",
    "ai_short_call": "short_call",
    "ai_no_conversation": "short_call",
}


def latest_plan_state(plan: ConversationProcessingPlan | None) -> str | None:
    """One loaded plan's state as ``_report_columns`` reads it for a list row."""
    if plan is None:
        return None
    code = plan.progress.get("failure_code") if isinstance(plan.progress, dict) else None
    if plan.state == "held" and isinstance(code, str) and code in _HELD_BY_LEVEL:
        return _HELD_BY_LEVEL[code]
    return plan.state


async def report_states(
    database: AsyncSession, tenant_id: UUID, submission_ids: list[UUID], now: datetime
) -> dict[UUID, dict[str, Any]]:
    """``report_state`` for calls the caller may already show (the phone's call rows), in
    one statement; a call gone (deleted) is left out. Reads only."""
    if not submission_ids:
        return {}
    usage, link, recording = (
        ConversationAcquisitionUsage,
        ConversationGuestSubmission,
        ConversationRecording,
    )
    has_report, latest_plan = _report_columns()
    rows = await database.execute(
        select(
            link.submission_id,
            has_report.label("has_report"),
            latest_plan.label("plan_state"),
            usage.reserved_seconds,
            usage.created_at,
        )
        .select_from(link)
        .join(
            recording,
            and_(
                recording.id == link.recording_id,
                recording.tenant_id == link.tenant_id,
                recording.person_id == link.person_id,
                recording.source_sha256 == link.source_sha256,
            ),
        )
        .join(
            usage,
            and_(
                usage.id == link.usage_id,
                usage.tenant_id == link.tenant_id,
                usage.submission_id == link.submission_id,
            ),
        )
        .where(
            link.tenant_id == tenant_id,
            link.submission_id.in_(submission_ids),
            recording.state.not_in(("deleting", "deleted")),
        )
    )
    return {
        row.submission_id: report_state(
            row.submission_id,
            has_report=bool(row.has_report),
            plan_state=row.plan_state,
            seconds=row.reserved_seconds,
            since=row.created_at,
            now=now,
        )
        for row in rows
    }


async def _no_conversation(database: AsyncSession, rows: list[Any]) -> set[UUID]:
    """The page's calls whose newest plan the AI held as no conversation (B07): only calls
    the list already reads as ``short_call`` (``_report_columns``), one statement."""
    short = {
        row.recording_id: row.generation
        for row in rows
        if not row.has_report and row.plan_state == "short_call"
    }
    if not short:
        return set()
    plan = ConversationProcessingPlan
    newest: dict[UUID, str | None] = {}
    for recording_id, generation, code in (
        await database.execute(
            select(plan.recording_id, plan.generation, plan.progress["failure_code"].as_string())
            .where(
                plan.recording_id.in_(list(short)),
                plan.state == "held",
                plan.erased_at.is_(None),
            )
            .order_by(plan.created_at.desc(), plan.id.desc())
        )
    ).all():
        if generation == short[recording_id] and recording_id not in newest:
            newest[recording_id] = code
    return {recording_id for recording_id, code in newest.items() if code == "ai_no_conversation"}


async def call_leads(
    database: AsyncSession, tenant_id: UUID | None, submission_ids: list[UUID]
) -> dict[UUID, dict[str, Any]]:
    """The lead each call belongs to, in one statement (slice 7, 22 Oct 2026): for a page
    of the Calls list, or for one call's own read (the Report).

    A call belongs to the lead whose history recorded it (a ``call`` event naming its
    submission, newest first), else to the lead whose latest call it is
    (``last_submission_id``). The call shows that lead's name and where the lead stands
    now: its stage, the business's own step and its pipeline. A call no lead names has
    none. Only the actor's tenant is read, so another organisation's lead never shows.
    """
    rows = await _call_lead_rows(database, tenant_id, submission_ids)
    return {submission_id: _public_lead(row) for submission_id, row in rows.items()}


async def _call_lead_rows(
    database: AsyncSession,
    tenant_id: UUID | None,
    submission_ids: list[UUID],
    *,
    person_id: UUID | None = None,
) -> dict[UUID, Any]:
    """The row of the lead each call belongs to (``call_leads``), in one statement. With
    ``person_id``, only leads whose list this person may open."""
    if tenant_id is None or not submission_ids:
        return {}
    rows = (
        await database.execute(
            _CALL_LEADS,
            {
                "tenant": tenant_id,
                "submissions": [str(submission_id) for submission_id in submission_ids],
                "ids": submission_ids,
            },
        )
    ).all()
    found: dict[str, Any] = {}
    for row in sorted(rows, key=lambda row: (row.fallback, -row.named_at.timestamp())):
        found.setdefault(row.submission_id, row)
    keys = {row.pipeline_key for row in found.values()} - {None, "main"}
    if person_id is not None and keys:
        from ac_platform.lead_desk import purposes
        from ac_platform.lead_desk.models import LeadDeskSettings

        config = await database.scalar(
            select(LeadDeskSettings.config).where(LeadDeskSettings.tenant_id == tenant_id)
        )
        shut = {
            key
            for key in keys
            if not await purposes.opens(database, tenant_id, config, key, person_id)
        }
        found = {key: row for key, row in found.items() if row.pipeline_key not in shut}
    return {UUID(submission_id): row for submission_id, row in found.items()}


def _public_lead(row: Any) -> dict[str, Any]:
    """A call's lead as the list and the Report send it: exactly these five fields."""
    return {
        "lead_id": str(row.id),
        "name": row.name,
        "stage": row.stage,
        "step": row.step,
        "pipeline": row.pipeline_key or "main",
    }


def _lead_side(pipeline: str | None) -> str:
    """Inbound or Cold, as Lead Desk reads a lead (lead_desk.history: only Cold and
    history leads are not Inbound; an empty side reads Inbound)."""
    from ac_platform.lead_desk.history import NOT_INBOUND

    return "cold" if pipeline in NOT_INBOUND else "inbound"


async def _page_rows(
    ownership: GuestOwnership,
    actor: ActorContext,
    now: datetime,
    *,
    every_owner: bool,
    receipt_ids: list[UUID],
) -> dict[UUID, Any]:
    """Recheck one page under the recording read fence; one statement for every row.

    The same scope as the page query is re-evaluated with each recording share-locked,
    so a call deleted after the page was chosen drops out: deletion updates the
    recording row, which PostgreSQL re-checks after waiting for its lock. Report
    presence and plan state are the library summary's own columns (an unerased draft
    or retained version counts as a report; the Report read verifies it); the call
    name is the latest label revision (none: no name, revision 0).
    """
    if not receipt_ids:
        return {}
    usage, label = ConversationAcquisitionUsage, ConversationSubmissionLabelRevision
    recording = ConversationRecording
    has_report, latest_plan = _report_columns()

    def latest_label(column: Any) -> Any:
        return (
            select(column)
            .where(label.tenant_id == usage.tenant_id, label.submission_id == usage.submission_id)
            .order_by(label.revision.desc())
            .limit(1)
            .correlate(usage)
            .scalar_subquery()
        )

    statement = (
        _account_library_query(actor, now, every_owner=every_owner)
        .outerjoin(
            Person,
            Person.id == func.coalesce(usage.person_id, ConversationVisitorClaim.person_id),
        )
        .where(usage.id.in_(receipt_ids))
        .with_only_columns(
            usage.id.label("receipt_id"),
            has_report.label("has_report"),
            latest_plan.label("plan_state"),
            recording.state.label("recording_state"),
            recording.id.label("recording_id"),
            ConversationGuestSubmission.capture_source.label("capture_source"),
            recording.tenant_id.label("recording_tenant_id"),
            recording.person_id.label("recording_person_id"),
            recording.generation.label("generation"),
            latest_label(label.display_name).label("display_name"),
            func.coalesce(latest_label(label.revision), 0).label("display_name_revision"),
            Person.id.label("owner_id"),
            Person.display_name.label("owner_name"),
            Person.email.label("owner_email"),
            maintain_column_froms=True,
        )
        .with_for_update(read=True, of=recording)
    )
    return {row.receipt_id: row for row in await ownership.database.execute(statement)}


async def _row_summaries(
    database: AsyncSession, rows: list[Any]
) -> dict[UUID, dict[str, Any] | None]:
    """What each report-ready row shows from its Report, by recording, in three statements.

    The source is the Report read's own (``AcquisitionReports.render_report``):
    the latest retained version of the current generation, else the latest unerased
    draft once its run completed for that generation (otherwise the Report read
    answers 409, and the row has no summary). Where any sensitive-segment mark
    names the recording or its transcript revision, the summary passes the Report's
    own withholding, so a list never shows text the Report withholds.
    """
    ready = {row.recording_id: row for row in rows if row.has_report}
    if not ready:
        return {}
    retained, draft, run = ConversationRetainedC5Version, ConversationReportDraft, ConversationRun
    payloads: dict[UUID, Any] = {}
    for recording_id, tenant_id, person_id, generation, payload in await database.execute(
        select(
            retained.recording_id,
            retained.tenant_id,
            retained.person_id,
            retained.generation,
            retained.payload,
        )
        .where(
            retained.recording_id.in_(list(ready)),
            retained.erased_at.is_(None),
            retained.payload.is_not(None),
        )
        .order_by(retained.recording_id, retained.created_at.desc(), retained.id.desc())
    ):
        row = ready[recording_id]
        if recording_id not in payloads and (tenant_id, person_id, generation) == (
            row.recording_tenant_id,
            row.recording_person_id,
            row.generation,
        ):
            payloads[recording_id] = payload
    drafted = [recording_id for recording_id in ready if recording_id not in payloads]
    latest: set[UUID] = set()
    if drafted:
        for (
            recording_id,
            tenant_id,
            person_id,
            payload,
            run_generation,
            run_state,
        ) in await database.execute(
            select(
                draft.recording_id,
                draft.tenant_id,
                draft.person_id,
                draft.payload,
                run.generation,
                run.state,
            )
            .outerjoin(
                run,
                and_(
                    run.id == draft.run_id,
                    run.recording_id == draft.recording_id,
                    run.tenant_id == draft.tenant_id,
                    run.person_id == draft.person_id,
                ),
            )
            .where(draft.recording_id.in_(drafted), draft.erased_at.is_(None))
            .order_by(draft.recording_id, draft.created_at.desc(), draft.id.desc())
        ):
            row = ready[recording_id]
            if recording_id in latest or (tenant_id, person_id) != (
                row.recording_tenant_id,
                row.recording_person_id,
            ):
                continue
            latest.add(recording_id)
            if run_state == "completed" and run_generation == row.generation:
                payloads[recording_id] = payload
    revisions: dict[UUID, str] = {}
    for recording_id, payload in payloads.items():
        revision = payload.get("transcript_revision") if isinstance(payload, dict) else None
        if isinstance(revision, str):
            revisions[recording_id] = revision
    if not revisions:
        return {}
    mark = ConversationSensitiveSegmentMark
    marked = {
        (recording_id, revision)
        for recording_id, revision in await database.execute(
            select(mark.recording_id, mark.transcript_revision).where(
                or_(
                    mark.recording_id.in_(list(revisions)),
                    mark.transcript_revision.in_(sorted(set(revisions.values()))),
                )
            )
        )
    }
    marked_recordings = {recording_id for recording_id, _ in marked}
    marked_revisions = {revision for _, revision in marked}
    summaries: dict[UUID, dict[str, Any] | None] = {}
    for recording_id, revision in revisions.items():
        summary = library_row_summary(payloads[recording_id])
        if summary is not None and (
            recording_id in marked_recordings or revision in marked_revisions
        ):
            plan = await withheld_plan_for(
                database, recording_id=recording_id, served_revisions=(revision,)
            )
            summary = withhold(summary, plan)
        summaries[recording_id] = summary
    return summaries


def _mapping(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _text(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    return value.strip() or None


def _count(value: Any) -> int | None:
    return len(value) if isinstance(value, list) else None


def library_row_summary(payload: Any) -> dict[str, Any] | None:
    """A list row's Report facts: how the call ended, the assessment and its counts.

    The same fields, in the same order of preference, as the Calls page reads
    from the whole Report (calls-insights.ts ``extractInsight``). Null when the
    stored Report is not an object.
    """
    if not isinstance(payload, dict):
        return None
    overview = _mapping(payload.get("overview"))
    final = _mapping(overview.get("final_assessment"))
    outcome = _mapping(overview.get("outcome"))
    improvements = payload.get("improvements")
    first = improvements[0] if isinstance(improvements, list) and improvements else None
    next_action = _mapping(first)
    kind = outcome.get("kind")
    return {
        "outcome": kind if isinstance(kind, str) and kind in _OUTCOMES else None,
        "assessment": _text(final.get("assessment"))
        or _text(outcome.get("text"))
        or _text(payload.get("verdict")),
        "fix_first": _text(final.get("fix_first")),
        "next_focus": _text(final.get("next_focus"))
        or _text(_mapping(overview.get("next_call_focus")).get("behavior"))
        or _text(next_action.get("title")),
        "strengths": _count(payload.get("strengths")),
        "missed": _count(payload.get("missed_opportunities")),
    }


def _analysis_started() -> Any:
    """1 when the call has a Report or a processing plan (analysis started), else 0."""
    has_report, latest_plan = _report_columns()
    return case((or_(has_report, latest_plan.is_not(None)), 1), else_=0)


def _report_columns() -> tuple[Any, Any]:
    """Per-row report presence and latest plan state for the library scope."""
    recording, link = ConversationRecording, ConversationGuestSubmission
    draft, retained, plan = (
        ConversationReportDraft,
        ConversationRetainedC5Version,
        ConversationProcessingPlan,
    )
    has_report = or_(
        select(draft.id)
        .where(
            draft.recording_id == recording.id,
            draft.tenant_id == recording.tenant_id,
            draft.person_id == recording.person_id,
            draft.erased_at.is_(None),
        )
        .exists(),
        select(retained.id)
        .where(
            retained.recording_id == recording.id,
            retained.tenant_id == recording.tenant_id,
            retained.person_id == recording.person_id,
            retained.erased_at.is_(None),
            retained.payload.is_not(None),
            retained.generation == recording.generation,
        )
        .exists(),
    )
    failure = plan.progress["failure_code"].as_string()
    held = plan.state == "held"
    latest_plan = (
        select(
            case(
                *((held & (failure == code), state) for code, state in _HELD_BY_LEVEL.items()),
                else_=plan.state,
            )
        )
        .where(
            plan.recording_id == recording.id,
            plan.tenant_id == recording.tenant_id,
            plan.person_id == recording.person_id,
            plan.processing_lease_id == link.processing_lease_id,
            plan.generation == recording.generation,
            plan.erased_at.is_(None),
        )
        .order_by(plan.created_at.desc(), plan.id.desc())
        .limit(1)
        .correlate(recording, link)
        .scalar_subquery()
    )
    return has_report, latest_plan


async def account_library_summary(
    ownership: GuestOwnership, actor: ActorContext, *, shared_identity_locks: bool = False
) -> dict[str, int]:
    """Count all visible submissions in one statement, skipping per-row report re-validation."""
    now = await ownership.sessions._admit()
    await ownership.sessions._owner(None, actor, now, shared_identity_locks=shared_identity_locks)
    every_owner = await ownership.organisation_call_reader(actor)
    has_report, latest_plan = _report_columns()
    rows = (
        _account_library_query(actor, now, every_owner=every_owner)
        .with_only_columns(
            has_report.label("has_report"), latest_plan.label("state"), maintain_column_froms=True
        )
        .subquery()
    )
    counts = (
        await ownership.database.execute(
            select(
                func.count().label("total"),
                func.count().filter(rows.c.has_report).label("completed"),
                func.count()
                .filter(~rows.c.has_report, rows.c.state == "active")
                .label("processing"),
                func.count()
                .filter(~rows.c.has_report, rows.c.state == "held")
                .label("needs_attention"),
            ).select_from(rows)
        )
    ).one()
    return dict(counts._mapping)
