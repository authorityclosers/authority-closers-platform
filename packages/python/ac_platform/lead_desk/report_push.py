"""The "Report ready" push on the seller's phone (11 Dec 2026).

When a call's full report is ready, the seller who made the call hears it once on their
phone: "Report ready: Mandeep, 1 min call". Tapping it opens that call's report screen as it
is (``/leads#lead={lead}&report={call}``). The push itself carries ids only, like every lead
alert; the app reads the words on the seller's own session (``/leads/{id}/alert``).

- Only a call that is on a lead (the phone's call capture puts it there) and whose first
  full report was written in the last two hours. A report run again later is not news.
- Never a held call (a short call, no conversation, AI off) and never one its recording or
  the phone showed was not connected (a voicemail or a network message).
- The seller's own quiet hours apply: with them on, nothing buzzes outside working hours;
  a report that finishes then stays unannounced (it is on the lead when they look).
- Each call is decided once. The decision is written to the workspace's Lead Desk settings
  under ``report_push`` (ids only, the row locked, merged, its revision unchanged) before
  the pass commits and sends, so a retried or second pass never sends it again. A
  workspace's first look announces only the last ten minutes, so a deploy floods nobody.

It runs in the lead alerts' pass (``push.tick``), under that pass's lock.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, Final
from uuid import UUID

from sqlalchemy import and_, exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession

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
from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk import notify_prefs
from ac_platform.lead_desk.call_evidence import OUTCOME
from ac_platform.lead_desk.contracts import AlertText
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadDevice, LeadEvent
from ac_platform.tenancy.models import Membership

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

KEY: Final = "report_push"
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
    first_report_at: datetime


async def ready_reports(db: AsyncSession, now: datetime) -> list[Ready]:
    """Calls whose first full report was written in the window, one row per call."""
    draft, recording, link = (
        ConversationReportDraft,
        ConversationRecording,
        ConversationGuestSubmission,
    )
    usage, claim = ConversationAcquisitionUsage, ConversationVisitorClaim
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
    canary = exists().where(
        ConversationCanarySubmission.tenant_id == link.tenant_id,
        ConversationCanarySubmission.submission_id == link.submission_id,
    )
    rows = (
        await db.execute(
            select(
                link.tenant_id,
                link.submission_id,
                recording.id,
                func.coalesce(usage.person_id, claim.person_id),
                usage.reserved_seconds,
                func.min(draft.created_at),
            )
            .select_from(draft)
            .join(
                recording,
                and_(
                    recording.id == draft.recording_id,
                    recording.tenant_id == draft.tenant_id,
                    recording.person_id == draft.person_id,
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
                draft.created_at > now - WINDOW,
                draft.created_at <= now,
                draft.erased_at.is_(None),
                recording.state.not_in(("deleting", "deleted")),
                ~older,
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
    ).tuples()
    return [
        Ready(tenant, submission, recording_id, person, int(seconds or 0), first)
        for tenant, submission, recording_id, person, seconds, first in rows
    ]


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


async def collect(
    db: AsyncSession, now: datetime, *, every: timedelta = EVERY
) -> list[ReportAlert]:
    """The report pushes to send now, each decided in its workspace's ledger first (the
    caller commits, then sends)."""
    global _looked
    if _looked is not None and timedelta(0) <= now - _looked < every:
        return []
    _looked = now
    by_tenant: dict[UUID, list[Ready]] = defaultdict(list)
    for ready in await ready_reports(db, now):
        by_tenant[ready.tenant_id].append(ready)
    out: list[ReportAlert] = []
    for tenant_id, found in by_tenant.items():
        row = await db.get(LeadDeskSettings, tenant_id, with_for_update=True)
        if row is None:
            continue  # No Lead Desk here: no leads, so no call is on one.
        config = row.config or {}
        ledger = read(config)
        kept = [
            entry
            for entry in ledger.entries
            if (at := _when(entry.get("at"))) is not None and now - at <= WINDOW
        ]
        since = ledger.since or now - FIRST_LOOK
        decided = {str(entry.get("submission")) for entry in kept}
        for ready in sorted(found, key=lambda item: item.first_report_at):
            if ready.first_report_at <= since or str(ready.submission_id) in decided:
                continue
            decided.add(str(ready.submission_id))
            entry: dict[str, Any] = {"submission": str(ready.submission_id), "at": now.isoformat()}
            kept.append(entry)
            if ready.person_id is None:
                entry["outcome"] = "no_seller"
                continue
            entry["person"] = str(ready.person_id)
            if await _held(db, ready):
                entry["outcome"] = "held"
                continue
            lead, why = await _lead_for(db, ready)
            if lead is None:
                entry["outcome"] = why
                continue
            entry["lead"] = str(lead.id)
            entry["seconds"] = ready.seconds
            if not _hears(config, ready.person_id, now):
                entry["outcome"] = "quiet"
                continue
            tokens = await _phones(db, tenant_id, ready.person_id)
            if not tokens:
                entry["outcome"] = "no_phone"
                continue
            entry["outcome"] = SENT
            out.append(
                ReportAlert(tenant_id, ready.person_id, lead.id, ready.submission_id, tokens)
            )
        _write(row, Ledger(since=since, entries=kept))
    return out


async def latest_words(
    desk: LeadDesk, lead_id: UUID, *, now: datetime | None = None
) -> tuple[datetime, AlertText] | None:
    """The words of a report push just sent to this seller for this lead, with when it
    went; None when there is none that fresh."""
    now = now or desk.now
    _, config = await desk.settings()
    me = str(desk.viewer.person_id)
    for entry in reversed(read(config).entries):
        at = _when(entry.get("at"))
        if (
            at is None
            or entry.get("outcome") != SENT
            or entry.get("lead") != str(lead_id)
            or entry.get("person") != me
            or not timedelta(0) <= now - at <= WORDS_FOR
        ):
            continue
        lead = await desk.db.scalar(
            select(Lead).where(Lead.tenant_id == desk.tenant_id, Lead.id == lead_id)
        )
        if lead is None:
            return None
        seconds = entry.get("seconds")
        title, body = report_words(lead.name, seconds if isinstance(seconds, int) else None)
        link = url(lead.id, entry.get("submission"))
        return at, AlertText(title=title, body=body, lead_id=lead.id, url=link)
    return None


async def call_words(
    desk: LeadDesk, lead_id: UUID, *, now: datetime | None = None
) -> AlertText | None:
    """The words for this lead's newest call push to this seller (report ready, or its
    commitments), while it is the lead's latest alert; None otherwise, so the lead's usual
    words answer."""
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
