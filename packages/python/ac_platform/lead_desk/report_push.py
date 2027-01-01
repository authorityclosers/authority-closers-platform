"""The report pushes on the seller's phone: "Report ready" (11 Dec 2026) and "Report didn't
finish" (23 Dec 2026).

When a call's full report is ready, the seller who made the call hears it once on their
phone: "Report ready: Mandeep, 1 min call". When its analysis stopped on an error, they hear
that once too: "Report didn't finish: Mandeep", "Tap to try again.". Tapping either opens
that call's report screen as it is (``/leads#lead={lead}&report={call}``). The push itself
carries ids only, like every lead alert; the app reads the words on the seller's own session
(``/leads/{id}/alert``).

- Only a call that is on a lead (the phone's call capture puts it there) and whose first
  full report was written in the last two hours. A report run again later is not news.
- Never a held call (a short call, no conversation, AI off) and never one its recording or
  the phone showed was not connected (a voicemail or a network message).
- "Didn't finish": its newest accepted analysis stopped on an error three minutes to two
  hours ago, with no newer try and no report. A call held on purpose is not one, and a later
  try that works still says "Report ready".
- The seller's own quiet hours apply: with them on, nothing buzzes outside working hours.
- The bell says it to the same person whatever their phone does (``_tell``): one quiet
  "Report ready" line, also in quiet hours, on an iPhone or a computer, and for a call on no
  lead, whose line opens the report itself. Opening the report marks it read.
- Each call is decided once. The decision is written to the workspace's Lead Desk settings
  under ``report_push`` or ``report_failed_push`` (ids only, the row locked, merged, its
  revision unchanged) before the pass commits and sends, so a retried or second pass never
  sends it again. A workspace's first look announces only the last ten minutes, so a deploy
  floods nobody.

It runs in the lead alerts' pass (``push.tick``), under that pass's lock.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, Final
from uuid import UUID

from sqlalchemy import and_, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from ac_platform.call_ai import policy as call_ai_policy
from ac_platform.conversation_intelligence.acquisition_models import (
    ConversationAcquisitionUsage,
    ConversationVisitorClaim,
)
from ac_platform.conversation_intelligence.canary_models import ConversationCanarySubmission
from ac_platform.conversation_intelligence.guest_models import ConversationGuestSubmission
from ac_platform.conversation_intelligence.models import (
    ConversationProcessingPlan,
    ConversationRecording,
    ConversationReportDraft,
)
from ac_platform.conversation_intelligence.recovery_models import ConversationRetainedC5Version
from ac_platform.conversation_intelligence.safe_stage_retry import retry_open
from ac_platform.lead_desk import bell, notify_prefs, purposes
from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk.call_evidence import OUTCOME
from ac_platform.lead_desk.contracts import AlertText
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadDevice, LeadEvent
from ac_platform.product_updates.models import Notification
from ac_platform.tenancy.models import Membership

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

KEY: Final = "report_push"
FAILED_KEY: Final = "report_failed_push"
# An analysis stopped for this long, with no newer try, did not finish.
STOPPED_FOR: Final = timedelta(minutes=3)
# Held on purpose, or waiting for its person: nothing failed (usage-metrics-export.sql's list).
NOT_FAILED: Final = (
    *sorted(call_ai_policy.FAILURE_CODES),
    "account_profile_required",
    "needs_new_acceptance",
)
# A report older than this never pushes (a late pass or a phone that registers late).
WINDOW: Final = timedelta(hours=2)
# The app reads the words as the push arrives; they answer for this long.
WORDS_FOR: Final = timedelta(minutes=30)
# Reports are looked for at most this often per process (the alerts' pass runs every 10 s).
EVERY: Final = timedelta(seconds=30)
# The most calls one workspace remembers deciding (two hours of reports).
KEEP: Final = 500
# A workspace's first look announces only reports this fresh (a deploy announces nothing old).
FIRST_LOOK: Final = timedelta(minutes=10)
SENT: Final = "sent"
_looked: datetime | None = None


def _when(value: Any) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def length_words(seconds: int | None) -> str:
    """ "1 min call", "12 min call", "40 sec call"; "call" when the length is unknown."""
    if not seconds or seconds <= 0:
        return "call"
    if seconds < 30:
        return f"{seconds} sec call"
    return f"{max(1, round(seconds / 60))} min call"


def url(lead_id: UUID, submission_id: object) -> str:
    """The push's link: the lead, and the call whose report opens (the web's deep link)."""
    return f"/leads#lead={lead_id}" + (f"&report={submission_id}" if submission_id else "")


def report_words(name: str, seconds: int | None) -> tuple[str, str]:
    """The alert's title and body: plain and short (owner, 11 Dec 2026)."""
    from ac_platform.lead_desk.store import _proper, _short

    who = _proper(_short(name or "", 40))
    length = length_words(seconds)
    return (
        (f"Report ready: {who}, {length}" if who else f"Report ready: {length}")[:120],
        "Tap to open the report.",
    )


def stopped_words(name: str, *, again: bool) -> tuple[str, str]:
    """The alert when the report didn't finish; ``again``: the call offers "Try again"."""
    from ac_platform.lead_desk.store import _proper, _short

    who = _proper(_short(name or "", 40))
    return (
        (f"Report didn't finish: {who}" if who else "Report didn't finish")[:120],
        "Tap to try again." if again else "Tap to open the call.",
    )


@dataclass(frozen=True, slots=True)
class Ledger:
    since: datetime | None
    entries: list[dict[str, Any]]


def read(config: Mapping[str, Any], *, key: str = KEY) -> Ledger:
    raw = config.get(key)
    state: Mapping[str, Any] = raw if isinstance(raw, Mapping) else {}
    entries = [entry for entry in state.get("calls") or () if isinstance(entry, Mapping)]
    return Ledger(since=_when(state.get("since")), entries=[dict(entry) for entry in entries])


def _write(row: LeadDeskSettings, ledger: Ledger, *, key: str = KEY) -> None:
    """Merge into ``report_push`` (or ``key``); the settings' revision stays (like
    ``owner_alerts``)."""
    current = dict(row.config.get(key) or {}) if isinstance(row.config.get(key), Mapping) else {}
    current.update(
        since=ledger.since.isoformat() if ledger.since else None,
        calls=ledger.entries[-KEEP:],
    )
    row.config = {**row.config, key: current}


@dataclass(slots=True)
class ReportAlert:
    """One push to the seller who made the call: ids only, never names or words."""

    tenant_id: UUID
    person_id: UUID
    lead_id: UUID
    submission_id: UUID
    tokens: list[str] = field(default_factory=list)

    def data(self) -> dict[str, str]:
        return {
            "type": "lead_desk",
            "kind": "report",
            "lead": str(self.lead_id),
            "tenant": str(self.tenant_id),
            "alerts": "1",
            "count": "0",
        }


@dataclass(frozen=True, slots=True)
class Ready:
    tenant_id: UUID
    submission_id: UUID
    recording_id: UUID
    person_id: UUID | None
    seconds: int
    at: datetime  # its first report was written, or its analysis stopped


def _calls(source: Any, at: Any) -> Any:
    """Each call of ``source`` (its reports, or its analyses) with its seller, its length and
    the first ``at``, one row per call; deleted recordings and release checks aside."""
    recording, link = ConversationRecording, ConversationGuestSubmission
    usage, claim = ConversationAcquisitionUsage, ConversationVisitorClaim
    canary = exists().where(
        ConversationCanarySubmission.tenant_id == link.tenant_id,
        ConversationCanarySubmission.submission_id == link.submission_id,
    )
    return (
        select(
            link.tenant_id,
            link.submission_id,
            recording.id,
            func.coalesce(usage.person_id, claim.person_id),
            usage.reserved_seconds,
            func.min(at),
        )
        .select_from(source)
        .join(
            recording,
            and_(
                recording.id == source.recording_id,
                recording.tenant_id == source.tenant_id,
                recording.person_id == source.person_id,
            ),
        )
        .join(
            link,
            and_(
                link.recording_id == recording.id,
                link.tenant_id == recording.tenant_id,
                link.person_id == recording.person_id,
                link.source_sha256 == recording.source_sha256,
            ),
        )
        .join(
            usage,
            and_(
                usage.id == link.usage_id,
                usage.tenant_id == link.tenant_id,
                usage.submission_id == link.submission_id,
                usage.source_sha256 == link.source_sha256,
            ),
        )
        .outerjoin(
            claim,
            and_(claim.visitor_id == usage.visitor_id, claim.tenant_id == usage.tenant_id),
        )
        .where(
            source.erased_at.is_(None),
            recording.state.not_in(("deleting", "deleted")),
            ~canary,
        )
        .group_by(
            link.tenant_id,
            link.submission_id,
            recording.id,
            usage.person_id,
            claim.person_id,
            usage.reserved_seconds,
        )
    )


async def _read(db: AsyncSession, calls: Any) -> list[Ready]:
    return [
        Ready(tenant, submission, recording_id, person, int(seconds or 0), at)
        for tenant, submission, recording_id, person, seconds, at in await db.execute(calls)
    ]


async def ready_reports(db: AsyncSession, now: datetime) -> list[Ready]:
    """Calls whose first full report was written in the window, one row per call."""
    draft = ConversationReportDraft
    older = (
        select(ConversationReportDraft.id)
        .where(
            ConversationReportDraft.recording_id == draft.recording_id,
            ConversationReportDraft.tenant_id == draft.tenant_id,
            ConversationReportDraft.created_at <= now - WINDOW,
        )
        .correlate(draft)
        .exists()
    )
    return await _read(
        db,
        _calls(draft, draft.created_at).where(
            draft.created_at > now - WINDOW, draft.created_at <= now, ~older
        ),
    )


async def stopped_reports(db: AsyncSession, now: datetime) -> list[Ready]:
    """Calls whose newest accepted analysis stopped on an error in the window and have no
    report, one row per call. A quote nobody accepted is not one: nothing was started."""
    plan, later = ConversationProcessingPlan, aliased(ConversationProcessingPlan)
    draft, kept = ConversationReportDraft, ConversationRetainedC5Version
    return await _read(
        db,
        _calls(plan, plan.next_check_at).where(
            plan.state == "held",
            plan.acceptance_command_id.is_not(None),
            plan.next_check_at > now - WINDOW,
            plan.next_check_at <= now - STOPPED_FOR,
            func.coalesce(plan.progress["failure_code"].as_string(), "").not_in(NOT_FAILED),
            ~exists().where(
                later.recording_id == plan.recording_id,
                later.created_at > plan.created_at,
                later.erased_at.is_(None),
            ),
            ~exists().where(draft.recording_id == plan.recording_id, draft.erased_at.is_(None)),
            ~exists().where(
                kept.recording_id == plan.recording_id,
                kept.erased_at.is_(None),
                kept.payload.is_not(None),
            ),
        ),
    )


async def _held(db: AsyncSession, ready: Ready) -> bool:
    """The recording's latest plan is held (short call, no conversation, AI off)."""
    state = await db.scalar(
        select(ConversationProcessingPlan.state)
        .where(
            ConversationProcessingPlan.tenant_id == ready.tenant_id,
            ConversationProcessingPlan.recording_id == ready.recording_id,
        )
        .order_by(
            ConversationProcessingPlan.generation.desc(),
            ConversationProcessingPlan.created_at.desc(),
        )
        .limit(1)
    )
    return state == "held"


async def _lead_for(db: AsyncSession, ready: Ready) -> tuple[Lead | None, str]:
    """The open lead the call is on, or why there is none to tell: ``no_lead``, or
    ``not_connected`` (a voicemail or a network message, by its recording or the phone)."""
    calls = (
        await db.scalars(
            select(LeadEvent)
            .where(
                LeadEvent.tenant_id == ready.tenant_id,
                LeadEvent.kind == "call",
                LeadEvent.data["submission_id"].as_string() == str(ready.submission_id),
            )
            .order_by(LeadEvent.created_at)
        )
    ).all()
    if not calls:
        return None, "no_lead"
    ids = {str(call.id) for call in calls} | {
        str(call.data["for_call"]) for call in calls if call.data.get("for_call")
    }
    related = (
        await db.scalars(
            select(LeadEvent).where(
                LeadEvent.tenant_id == ready.tenant_id,
                LeadEvent.lead_id.in_({call.lead_id for call in calls}),
                LeadEvent.kind.in_(("call", "edited")),
            )
        )
    ).all()
    for event in related:
        data = event.data or {}
        if event.kind == "call" and str(event.id) in ids and data.get("connected") is False:
            return None, "not_connected"
        if str(data.get(OUTCOME) or "") in ids:
            return None, "not_connected"
    lead = await db.scalar(
        select(Lead).where(Lead.tenant_id == ready.tenant_id, Lead.id == calls[0].lead_id)
    )
    if lead is None or lead.merged_into_id is not None or lead.binned_at is not None:
        return None, "no_lead"
    return lead, SENT


async def _phones(db: AsyncSession, tenant_id: UUID, person_id: UUID) -> list[str]:
    """The seller's phones, while they are an active member of the workspace."""
    return list(
        (
            await db.scalars(
                select(LeadDevice.token)
                .join(
                    Membership,
                    and_(
                        Membership.tenant_id == LeadDevice.tenant_id,
                        Membership.person_id == LeadDevice.person_id,
                    ),
                )
                .where(
                    LeadDevice.tenant_id == tenant_id,
                    LeadDevice.person_id == person_id,
                    Membership.status == "active",
                    Membership.ended_at.is_(None),
                )
            )
        ).all()
    )


def _hears(config: Mapping[str, Any], person_id: UUID, now: datetime) -> bool:
    """Quiet hours (when the seller keeps them) and a seller who switched every alert off."""
    prefs = notify_prefs.read(config, person_id)
    if not any(prefs.on.values()):
        return False
    return not prefs.quiet or work_hours.inside(work_hours.parse(config), now)


async def _tell(db: AsyncSession, ready: Ready, lead: Lead | None, now: datetime) -> None:
    """The bell's quiet "Report ready" line for the person who made the call, once per call.
    A company call has its own already (telephony.pipeline)."""
    person_id = ready.person_id
    if person_id is None or not await db.scalar(
        select(Membership.person_id)
        .where(
            Membership.tenant_id == ready.tenant_id,
            Membership.person_id == person_id,
            Membership.status == "active",
            Membership.ended_at.is_(None),
        )
        .limit(1)
    ):
        return
    dedupe, own = (
        f"{bell.REPORT_KEY}{ready.submission_id}",
        f"/analysis/calls/{ready.submission_id}",
    )
    if await db.scalar(
        select(Notification.id)
        .where(
            Notification.person_id == person_id,
            or_(
                Notification.dedupe_key == dedupe,
                and_(Notification.kind == "report_ready", Notification.href == own),
            ),
        )
        .limit(1)
    ):
        return
    title, body = report_words(lead.name if lead is not None else "", ready.seconds)
    db.add(
        Notification(
            person_id=person_id,
            tenant_id=ready.tenant_id,
            kind="report_ready",
            dedupe_key=dedupe,
            title=title,
            body=body,
            href=url(lead.id, ready.submission_id) if lead is not None else own,
            urgent=False,
            created_at=now,
        )
    )


async def _offers_again(db: AsyncSession, ready: Ready, now: datetime) -> bool:
    """Whether the call's own screen offers "Try again" (``retry_open``, its rule). One call's
    odd history never stops the pass: it carries everyone's alerts."""
    recording = await db.get(ConversationRecording, ready.recording_id)
    if recording is None:
        return False
    try:
        async with db.begin_nested():
            return await retry_open(db, recording, now=now)
    except Exception:  # noqa: BLE001 - "Tap to open the call." is true either way
        return False


async def collect(
    db: AsyncSession, now: datetime, *, every: timedelta = EVERY
) -> list[ReportAlert]:
    """The report pushes to send now, each decided in its workspace's ledger first (the
    caller commits, then sends)."""
    global _looked
    if _looked is not None and timedelta(0) <= now - _looked < every:
        return []
    _looked = now
    return [
        *await _decide(db, now, await ready_reports(db, now), key=KEY),
        *await _decide(db, now, await stopped_reports(db, now), key=FAILED_KEY),
    ]


async def _decide(
    db: AsyncSession, now: datetime, calls: list[Ready], *, key: str
) -> list[ReportAlert]:
    by_tenant: dict[UUID, list[Ready]] = defaultdict(list)
    for ready in calls:
        by_tenant[ready.tenant_id].append(ready)
    out: list[ReportAlert] = []
    for tenant_id, found in by_tenant.items():
        row = await db.get(LeadDeskSettings, tenant_id, with_for_update=True)
        if row is None:
            continue  # No Lead Desk here: no leads, so no call is on one.
        config = row.config or {}
        ledger = read(config, key=key)
        kept = [
            entry
            for entry in ledger.entries
            if (at := _when(entry.get("at"))) is not None and now - at <= WINDOW
        ]
        since = ledger.since or now - FIRST_LOOK
        decided = {str(entry.get("submission")) for entry in kept}
        for ready in sorted(found, key=lambda item: item.at):
            if ready.at <= since or str(ready.submission_id) in decided:
                continue
            decided.add(str(ready.submission_id))
            entry: dict[str, Any] = {"submission": str(ready.submission_id), "at": now.isoformat()}
            kept.append(entry)
            if ready.person_id is None:
                entry["outcome"] = "no_seller"
                continue
            entry["person"] = str(ready.person_id)
            if key == KEY and await _held(db, ready):
                entry["outcome"] = "held"
                continue
            lead, why = await _lead_for(db, ready)
            if key == KEY and why != "not_connected":
                await _tell(db, ready, lead, now)
            if lead is None:
                entry["outcome"] = why
                continue
            entry["lead"] = str(lead.id)
            entry["seconds"] = ready.seconds
            if not await purposes.opens(db, tenant_id, config, lead.pipeline_key, ready.person_id):
                entry["outcome"] = "no_lead"
                continue
            if not _hears(config, ready.person_id, now):
                entry["outcome"] = "quiet"
                continue
            tokens = await _phones(db, tenant_id, ready.person_id)
            if not tokens:
                entry["outcome"] = "no_phone"
                continue
            if key == FAILED_KEY:
                entry["again"] = await _offers_again(db, ready, now)
            entry["outcome"] = SENT
            out.append(
                ReportAlert(tenant_id, ready.person_id, lead.id, ready.submission_id, tokens)
            )
        # A call the ledger no longer remembers is never looked at again.
        cut = {str(entry.get("submission")) for entry in kept[:-KEEP]}
        since = max([since, *(one.at for one in found if str(one.submission_id) in cut)])
        _write(row, Ledger(since=since, entries=kept), key=key)
    return out


async def latest_words(
    desk: LeadDesk, lead_id: UUID, *, now: datetime | None = None
) -> tuple[datetime, AlertText] | None:
    """The words of a report push just sent to this seller for this lead, with when it
    went; None when there is none that fresh."""
    now = now or desk.now
    _, config = await desk.settings()
    me = str(desk.viewer.person_id)
    fresh = [
        (at, key, entry)
        for key in (KEY, FAILED_KEY)
        for entry in read(config, key=key).entries
        if (at := _when(entry.get("at"))) is not None
        and entry.get("outcome") == SENT
        and entry.get("lead") == str(lead_id)
        and entry.get("person") == me
        and timedelta(0) <= now - at <= WORDS_FOR
    ]
    if not fresh:
        return None
    # The newest; a report that is ready speaks before a try that stopped.
    at, key, entry = max(fresh, key=lambda item: (item[0], item[1] == KEY))
    lead = await desk.db.scalar(
        select(Lead).where(Lead.tenant_id == desk.tenant_id, Lead.id == lead_id)
    )
    if lead is None:
        return None
    seconds = entry.get("seconds")
    title, body = (
        report_words(lead.name, seconds if isinstance(seconds, int) else None)
        if key == KEY
        else stopped_words(lead.name, again=entry.get("again") is True)
    )
    link = url(lead.id, entry.get("submission"))
    return at, AlertText(title=title, body=body, lead_id=lead.id, url=link)


async def call_words(
    desk: LeadDesk, lead_id: UUID, *, now: datetime | None = None
) -> AlertText | None:
    """The words for this lead's newest call push to this seller (its report ready or not
    finished, or its commitments), while it is the lead's latest alert; None otherwise, so
    the lead's usual words answer."""
    from ac_platform.lead_desk import commitment_push

    found = [
        words
        for words in (
            await latest_words(desk, lead_id, now=now),
            await commitment_push.latest_words(desk, lead_id, now=now),
        )
        if words is not None
    ]
    if not found:
        return None
    at, text = max(found, key=lambda item: item[0])
    lead = await desk.db.scalar(
        select(Lead).where(Lead.tenant_id == desk.tenant_id, Lead.id == lead_id)
    )
    # A due or new-lead alert for this lead sent after it speaks instead.
    if lead is not None and any(
        moment is not None and moment > at
        for moment in (lead.alerted_due_at, lead.alerted_assigned_at)
    ):
        return None
    return text


async def words(desk: LeadDesk, lead_id: UUID, *, now: datetime | None = None) -> AlertText | None:
    """The report push's own words (``call_words`` picks between the call pushes)."""
    found = await latest_words(desk, lead_id, now=now)
    return None if found is None else found[1]
