"""After-call commitment pushes on the seller's phone (after-call spec, 11 Dec 2026).

Two pushes per call at most, each once:

- "3 things from your call with Sunil": the call's commitments are ready and the seller has
  not answered any of them two minutes later (they are not on the after-call sheet). The
  body names the kinds only ("A call-back time and a promise. Tap to review."), never times
  or amounts, because it shows on the lock screen. Items without a time, or heard below
  0.8 confidence, are not counted; a call with none of the rest sends nothing.
- "Added: call Sunil tomorrow 10:00 AM": nobody answered in the workspace's minutes, so
  Sales XRay added them (``call_data.commitments``); one tap opens them, with Undo. Only
  what changed the plan: never a next call that stays when it was, and after "3 things
  from your call" only a next call that moved, not the promises said there already.

Both open the after-call sheet for that call: ``/leads#lead={lead}&after_call={call}``
(the phone app opens only ``/leads`` addresses; a page that does not know ``after_call``
yet opens the lead). Never for a call heard as no conversation (a voicemail or a network
message) or one the phone or recording showed was not connected; never for AI-off or
data-only calls. A short call (under 60 s) still has its commitments, so it can push.
The seller's quiet hours apply, as for every alert; a push skipped then is not sent later.

Each decision is written to the workspace's Lead Desk settings under ``commitment_push``
(ids, counts and kinds only; the row locked, merged, its revision unchanged) before the
pass commits and sends. Like ``report_push`` it runs in the lead alerts' pass, and the app
reads the words on the seller's own session (``/leads/{id}/alert``).
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final
from uuid import UUID

from sqlalchemy import String, and_, cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.call_data import commitments as call_commitments
from ac_platform.call_data.models import CallObject
from ac_platform.conversation_intelligence.acquisition_models import (
    ConversationAcquisitionUsage,
    ConversationVisitorClaim,
)
from ac_platform.conversation_intelligence.models import ConversationProcessingPlan
from ac_platform.lead_desk import purposes, report_push
from ac_platform.lead_desk.call_evidence import OUTCOME as NO_CONVERSATION_FOR
from ac_platform.lead_desk.contracts import AlertText
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadEvent

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

KEY: Final = "commitment_push"
# Commitments heard longer ago than this never push.
WINDOW: Final = timedelta(hours=2)
# The seller is probably on the after-call sheet for this long after the items arrive.
GRACE: Final = timedelta(minutes=2)
WORDS_FOR: Final = timedelta(minutes=30)
EVERY: Final = timedelta(seconds=30)
FIRST_LOOK: Final = timedelta(minutes=10)
KEEP: Final = 500
SURE: Final = call_commitments.SURE
SENT: Final = "sent"
AS_PLANNED: Final = "as_planned"
# Held as these, a call pushes nothing (no conversation, or AI not run on it).
SILENT_HOLDS: Final = frozenset({"ai_no_conversation", "ai_off", "ai_data_only"})
_looked: datetime | None = None


def _first(name: str | None) -> str:
    from ac_platform.lead_desk.store import _proper

    words = (name or "").split()
    return _proper(words[0]) if words else ""


def _kind_words(who: str, kind: str, type_key: str) -> str:
    if type_key == call_commitments.FOLLOW_UP:
        return "a meeting" if kind == "meeting" else "a call-back time"
    if who == "they":
        return "their promise"
    return "a promise"


def _joined(parts: Sequence[str]) -> str:
    if len(parts) <= 1:
        return "".join(parts)
    return ", ".join(parts[:-1]) + " and " + parts[-1]


def things_words(name: str | None, kinds: Sequence[str]) -> tuple[str, str]:
    """ "3 things from your call with Sunil" and the kinds, never times or amounts."""
    who = _first(name)
    count = len(kinds)
    things = "1 thing" if count == 1 else f"{count} things"
    title = f"{things} from your call with {who}" if who else f"{things} from your call"
    listed = _joined(list(dict.fromkeys(kinds)))
    body = (listed[:1].upper() + listed[1:] + ". " if listed else "") + "Tap to review."
    return title[:120], body[:240]


def added_words(
    name: str | None, count: int, kind: str | None, due: datetime | None, now: datetime
) -> tuple[str, str]:
    """ "Added: call Sunil tomorrow 10:00 AM" (one call back), else what was added."""
    who = _first(name) or "them"
    if count == 1 and kind == "call_back" and due is not None:
        when = call_commitments.day_text(due, now)
        title = f"Added: call {who} {when[:1].lower() + when[1:]}"
    elif count == 1:
        label = call_commitments.LABELS.get(kind or "other", "Follow up")
        title = f"Added: {label.lower()} for {who}"
    else:
        title = f"Added {count} things from your call with {who}"
    return title[:120], ("Tap to see it, or Undo." if count == 1 else "Tap to see them, or Undo.")


def _url(lead_id: UUID, submission_id: str | None) -> str:
    return f"/leads#lead={lead_id}" + (f"&after_call={submission_id}" if submission_id else "")


@dataclass(slots=True)
class CommitmentAlert:
    """One push to the seller who made the call: ids only, never names or words."""

    tenant_id: UUID
    person_id: UUID
    lead_id: UUID
    reason: str  # "things" or "added"
    count: int
    tokens: list[str] = field(default_factory=list)

    def data(self) -> dict[str, str]:
        return {
            "type": "lead_desk",
            "kind": "commitments",
            "reason": self.reason,
            "lead": str(self.lead_id),
            "tenant": str(self.tenant_id),
            "alerts": "1",
            "count": str(self.count),
        }


@dataclass(frozen=True, slots=True)
class Heard:
    tenant_id: UUID
    lead_id: UUID
    recording_id: UUID
    submission_id: UUID | None
    first_at: datetime


async def heard_calls(db: AsyncSession, now: datetime) -> list[Heard]:
    """Calls on a lead with commitments heard in the window, one row per call."""
    rows = await db.execute(
        select(
            CallObject.tenant_id,
            CallObject.lead_id,
            CallObject.recording_id,
            func.max(cast(CallObject.submission_id, String)),
            func.min(CallObject.created_at),
        )
        .where(
            CallObject.type_key.in_(call_commitments.TYPES),
            CallObject.lead_id.is_not(None),
            CallObject.erased_at.is_(None),
            CallObject.retracted.is_(False),
            CallObject.created_at > now - WINDOW,
            CallObject.created_at <= now,
        )
        .group_by(CallObject.tenant_id, CallObject.lead_id, CallObject.recording_id)
    )
    return [
        Heard(tenant, lead, recording, UUID(submission) if submission else None, first)
        for tenant, lead, recording, submission, first in rows.tuples()
        if lead is not None
    ]


async def _seller(db: AsyncSession, heard: Heard, lead: Lead) -> UUID | None:
    """Who made the call: its upload's account, else the lead's seller."""
    if heard.submission_id is not None:
        usage, claim = ConversationAcquisitionUsage, ConversationVisitorClaim
        person = await db.scalar(
            select(func.coalesce(usage.person_id, claim.person_id))
            .select_from(usage)
            .outerjoin(
                claim,
                and_(claim.visitor_id == usage.visitor_id, claim.tenant_id == usage.tenant_id),
            )
            .where(usage.tenant_id == heard.tenant_id, usage.submission_id == heard.submission_id)
        )
        if person is not None:
            return person
    return lead.owner_person_id


async def _silent(db: AsyncSession, heard: Heard) -> bool:
    """No conversation, not connected, or AI not run: the call pushes nothing."""
    plan = await db.scalar(
        select(ConversationProcessingPlan)
        .where(
            ConversationProcessingPlan.tenant_id == heard.tenant_id,
            ConversationProcessingPlan.recording_id == heard.recording_id,
        )
        .order_by(
            ConversationProcessingPlan.generation.desc(),
            ConversationProcessingPlan.created_at.desc(),
        )
        .limit(1)
    )
    if plan is not None and plan.state == "held":
        code = (plan.progress or {}).get("failure_code")
        if code in SILENT_HOLDS:
            return True
    if heard.submission_id is None:
        return False
    submission = str(heard.submission_id)
    events = (
        await db.scalars(
            select(LeadEvent).where(
                LeadEvent.tenant_id == heard.tenant_id,
                LeadEvent.lead_id == heard.lead_id,
                LeadEvent.kind.in_(("call", "edited")),
            )
        )
    ).all()
    calls = {
        str(event.id)
        for event in events
        if event.kind == "call" and (event.data or {}).get("submission_id") == submission
    }
    calls |= {
        str((event.data or {})["for_call"])
        for event in events
        if event.kind == "call"
        and (event.data or {}).get("submission_id") == submission
        and (event.data or {}).get("for_call")
    }
    for event in events:
        data = event.data or {}
        if event.kind == "call" and str(event.id) in calls and data.get("connected") is False:
            return True
        if str(data.get(NO_CONVERSATION_FOR) or "") in calls:
            return True
    return False


def _cards(db_session: Any, heard: Heard, now: datetime) -> list[Any]:
    connection = db_session.connection()
    cards = call_commitments._load(
        connection,
        heard.tenant_id,
        (CallObject.recording_id == heard.recording_id) & (CallObject.lead_id == heard.lead_id),
        now,
    )
    call_commitments._tasks(connection, heard.tenant_id, cards)
    return list(cards)


def _counted(card: Any) -> bool:
    return (
        card.state == "pending"
        and card.due_at is not None
        and float(card.item.row.confidence) >= SURE
    )


def _news(card: Any, *, told: bool) -> bool:
    """Something added by itself that changed the plan, and that the seller hasn't heard."""
    if isinstance(card.answer.value, Mapping) and card.answer.value.get("as_planned"):
        return False
    return not told or card.kind in ("call_back", "meeting")


async def collect(
    db: AsyncSession, now: datetime, *, every: timedelta = EVERY
) -> list[CommitmentAlert]:
    """The commitment pushes to send now, each decided in its workspace's ledger first
    (the caller commits, then sends)."""
    global _looked
    if _looked is not None and timedelta(0) <= now - _looked < every:
        return []
    _looked = now
    by_tenant: dict[UUID, list[Heard]] = defaultdict(list)
    for heard in await heard_calls(db, now):
        by_tenant[heard.tenant_id].append(heard)
    out: list[CommitmentAlert] = []
    for tenant_id, calls in by_tenant.items():
        row = await db.get(LeadDeskSettings, tenant_id, with_for_update=True)
        if row is None:
            continue
        config = row.config or {}
        ledger = report_push.read(config, key=KEY)
        kept = [
            entry
            for entry in ledger.entries
            if (at := report_push._when(entry.get("at"))) is not None and now - at <= WINDOW
        ]
        since = ledger.since or now - FIRST_LOOK
        decided = {str(entry.get("key")) for entry in kept if entry.get("outcome") != AS_PLANNED}
        # Nothing to tell is no last word: what a deeper reading adds after it may be new.
        planned = {
            str(entry.get("key")): report_push._when(entry.get("at"))
            for entry in kept
            if entry.get("outcome") == AS_PLANNED
        }
        for heard in sorted(calls, key=lambda item: item.first_at):
            things_key, added_key = f"things:{heard.recording_id}", f"added:{heard.recording_id}"
            if things_key in decided and added_key in decided:
                continue

            def load_cards(session: Any, heard: Heard = heard) -> list[Any]:
                return _cards(session, heard, now)

            cards = await db.run_sync(load_cards)
            if not cards:
                continue
            due: list[tuple[str, int, dict[str, Any]]] = []
            if (
                things_key not in decided
                and heard.first_at > since
                and heard.first_at <= now - GRACE
            ):
                answered = any(
                    card.answer is not None and card.state not in ("pending", "auto")
                    for card in cards
                )
                counted = [card for card in cards if _counted(card)]
                kinds = [
                    _kind_words(card.who, card.kind, card.item.row.type_key) for card in counted
                ]
                outcome = "opened" if answered else SENT if counted else "none"
                due.append((things_key, len(counted), {"outcome": outcome, "kinds": kinds}))
            added = [
                card
                for card in cards
                if card.state == "auto"
                and card.answer is not None
                and card.answer.created_at > (planned.get(added_key) or since)
                and now - card.answer.created_at <= WINDOW
            ]
            told = any(
                entry.get("key") == things_key and entry.get("outcome") == SENT for entry in kept
            )
            news = [card for card in added if _news(card, told=told)]
            if added_key not in decided and added and not news:
                due.append((added_key, 0, {"outcome": AS_PLANNED}))
            elif added_key not in decided and news:
                first = min(news, key=lambda card: card.answer.created_at)
                task = first.task
                due.append(
                    (
                        added_key,
                        len(news),
                        {
                            "outcome": SENT,
                            "kind": first.kind,
                            "due": (
                                task.starts_at if task is not None else first.due_at
                            ).isoformat()
                            if (task is not None or first.due_at is not None)
                            else None,
                        },
                    )
                )
            if not due:
                continue
            lead = await db.scalar(
                select(Lead).where(Lead.tenant_id == tenant_id, Lead.id == heard.lead_id)
            )
            seller = None if lead is None else await _seller(db, heard, lead)
            if (
                lead is not None
                and seller is not None
                and not await purposes.opens(db, tenant_id, config, lead.pipeline_key, seller)
            ):
                seller = None
            silent = await _silent(db, heard)
            for key, count, entry in due:
                decided.add(key)
                record: dict[str, Any] = {
                    "key": key,
                    "at": now.isoformat(),
                    "lead": str(heard.lead_id),
                    "call": str(heard.submission_id) if heard.submission_id else None,
                    "count": count,
                    **entry,
                }
                kept.append(record)
                if record["outcome"] != SENT:
                    continue
                if lead is None or lead.binned_at is not None or seller is None:
                    record["outcome"] = "no_lead"
                    continue
                record["person"] = str(seller)
                if silent:
                    record["outcome"] = "not_connected"
                    continue
                if not report_push._hears(config, seller, now):
                    record["outcome"] = "quiet"
                    continue
                tokens = await report_push._phones(db, tenant_id, seller)
                if not tokens:
                    record["outcome"] = "no_phone"
                    continue
                out.append(
                    CommitmentAlert(
                        tenant_id,
                        seller,
                        heard.lead_id,
                        "things" if key.startswith("things:") else "added",
                        count,
                        tokens,
                    )
                )
        report_push._write(row, report_push.Ledger(since=since, entries=kept), key=KEY)
    return out


async def latest_words(
    desk: LeadDesk, lead_id: UUID, *, now: datetime | None = None
) -> tuple[datetime, AlertText] | None:
    """The words of the newest commitment push just sent to this seller for this lead."""
    now = now or desk.now
    _, config = await desk.settings()
    me = str(desk.viewer.person_id)
    for entry in reversed(report_push.read(config, key=KEY).entries):
        at = report_push._when(entry.get("at"))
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
        key = str(entry.get("key"))
        if key.startswith("things:"):
            kinds = [str(kind) for kind in entry.get("kinds") or ()]
            title, body = things_words(lead.name, kinds)
        else:
            due = report_push._when(entry.get("due"))
            count = entry.get("count")
            title, body = added_words(
                lead.name,
                count if isinstance(count, int) else 1,
                entry.get("kind") if isinstance(entry.get("kind"), str) else None,
                due,
                now,
            )
        call = entry.get("call")
        return at, AlertText(
            title=title,
            body=body,
            lead_id=lead.id,
            url=_url(lead.id, call if isinstance(call, str) else None),
        )
    return None


def ledger_entries(config: Mapping[str, Any]) -> list[dict[str, Any]]:
    """The decisions kept for this workspace (tests and support)."""
    return report_push.read(config, key=KEY).entries
