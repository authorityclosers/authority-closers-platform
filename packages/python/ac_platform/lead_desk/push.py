"""Phone alerts for the Lead Desk: a new lead for you, or a call that is due now.

The API sends Firebase Cloud Messaging (FCM) data messages to the seller's Sales
Xray Android app. A message carries no lead details, only the lead's id and how
many calls are waiting. The app then asks Sales XRay for the words to show, on
the seller's own session (``GET /v1/lead-desk/leads/{id}/alert``), so names and
numbers never pass through Google.

A new lead's owner and admins in the organisation (its managers) hear of it too, in the
same pass (owner, 26 Oct 2026, dev report #3): the app reads "New lead for Rohan: Asha" for
one, and "5 new leads" or "40+ new leads" for several, counts only. A new lead the rules
could give to nobody (everyone at their open-lead limit, or nobody taking leads) "waits for
a manager": its managers hear "New lead waiting: Asha" (Wise Life, 17 Nov 2026: such leads
told nobody, and admins never heard of any new lead). A lead held for work hours is not
waiting: its seller hears at opening. Leads someone typed in by hand don't alert the
managers. The sender looks every 10 seconds.

Each assignment and each due time alerts once (``Lead.alerted_assigned_at`` and
``Lead.alerted_due_at``). A booked meeting reminds its seller before it starts, once per
start time (``LeadMeeting.reminded_for``; Lead OS, 24 Oct 2026); it goes as a "due"
alert, whose words say it is a meeting. A task reminds once per due, through its ledger
(``task_push``; work-memory engine), also as a "due" alert whose words name the task.
Several alerts for one seller in one pass become one "3 leads to call now". Nothing older
than two hours is sent, so a phone that registers late is not flooded.

Off until the FCM settings exist (``AC_FCM_SERVICE_ACCOUNT`` and the app's client
settings ``AC_FCM_APP_ID``, ``AC_FCM_API_KEY``, ``AC_FCM_SENDER_ID``). They live in
Infisical, never in git.

Nudges (team engine) go in the same pass, under the same lock, as their own urgent push
with no lead in it (``nudge_push``).
So do the day's 10:00 digest and the two-hourly sweep, counts only (``digest_push``).
So do payments and sales, once each (``paid_push``).
So do revenue milestones, half and all of the month's target (``revenue_push``).
So do owners' and admins' alerts and their 7 PM summary, counts only (``owner_alerts``).
So do "Report ready" and "Report didn't finish" for the seller who made a call, once per call
(``report_push``).
So do a call's commitments: ready and unanswered, then added by themselves (``commitment_push``).

A second run of the same loop sends gold review alerts to the same phones (``review_push``).

The duplicate scan (``duplicate_scan``) runs beside them every six hours.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import json
import logging
import os
from collections import defaultdict
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping, Sequence
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, Final, Literal
from uuid import UUID

import httpx
from fastapi import FastAPI
from sqlalchemy import and_, delete, exists, func, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.lead_desk import (
    apns,
    chat_push,
    commitment_push,
    digest_push,
    hours,
    notify_prefs,
    nudge_push,
    outbound,
    outreach,
    permission,
    purposes,
    reassign,
    report_push,
    revenue_push,
    sheet_sync,
    task_push,
)
from ac_platform.lead_desk.company_marks import open_ones
from ac_platform.lead_desk.connectors import google_ads_api, google_files
from ac_platform.lead_desk.contracts import PushConfig
from ac_platform.lead_desk.history import inbound_only
from ac_platform.lead_desk.meetings import REMIND_BEFORE
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadDevice, LeadMeeting
from ac_platform.lead_desk.store import MANAGERS, LeadDesk, Viewer
from ac_platform.lead_desk.vocabulary import OPEN_STAGES
from ac_platform.tenancy.models import Membership

if TYPE_CHECKING:
    from ac_platform.ask_dipak.founders_brain_notice import BrainAlert
    from ac_platform.call_ai.capture_stopped import StoppedAlert
    from ac_platform.lead_desk import owner_alerts
    from ac_platform.lead_desk.paid_push import PaidAlert

log = logging.getLogger(__name__)

SCOPE = "https://www.googleapis.com/auth/firebase.messaging"
WINDOW = timedelta(hours=2)
BATCH = 200
_TICK = 30
_ALERTS_TICK = 10  # new leads reach the phone within seconds (dev report #3)
_LOCK = (1802, 1262)  # one sender across API processes and slots
_HOURS_TICK = 60
_HOURS_LOCK = (1802, 1263)  # one work-hours release across processes

Kind = Literal["new", "due"]

# A reminder on an iPhone (owner, 22 Nov 2026): time-sensitive, so it breaks through a Focus
# and stays on the lock screen; plain words only, the lead's name is read in the app. For an
# iPhone reached through FCM; the app's own way is Apple's service (``apns``). Android ignores it.
APNS_REMINDER: Final[dict[str, Any]] = {
    "headers": {"apns-priority": "10", "apns-push-type": "alert"},
    "payload": {
        "aps": {
            "alert": {"title": "Reminder", "body": "A follow-up is due now. Tap to open it."},
            "sound": "default",
            "interruption-level": "time-sensitive",
            "mutable-content": 1,
        }
    },
}


@dataclass(frozen=True, slots=True)
class FcmConfig:
    project_id: str
    service_account: dict[str, Any]
    app_id: str
    api_key: str
    sender_id: str


def _service_account(raw: str) -> dict[str, Any] | None:
    text_value = raw.strip()
    if not text_value:
        return None
    if not text_value.startswith("{"):
        try:
            text_value = base64.b64decode(text_value, validate=True).decode()
        except (binascii.Error, UnicodeDecodeError):
            return None
    try:
        value = json.loads(text_value)
    except json.JSONDecodeError:
        return None
    if not isinstance(value, dict) or value.get("type") != "service_account":
        return None
    if not all(isinstance(value.get(name), str) for name in ("project_id", "client_email")):
        return None
    return value


def config(env: Mapping[str, str] | None = None) -> FcmConfig | None:
    """The FCM settings, or None while any is missing (alerts stay off)."""
    env = os.environ if env is None else env
    account = _service_account(env.get("AC_FCM_SERVICE_ACCOUNT") or "")
    client = {
        name: (env.get(f"AC_FCM_{name.upper()}") or "").strip()
        for name in ("app_id", "api_key", "sender_id")
    }
    if account is None or not all(client.values()):
        return None
    return FcmConfig(
        project_id=str(account["project_id"]),
        service_account=account,
        app_id=client["app_id"],
        api_key=client["api_key"],
        sender_id=client["sender_id"],
    )


def client_config(cfg: FcmConfig | None, *, iphone: bool = False) -> PushConfig:
    """What the app needs to start Firebase: public client settings, no secrets. ``iphone``:
    alerts on iPhones are on here (``apns``; they need no settings in the app)."""
    if cfg is None:
        return PushConfig(enabled=False)
    return PushConfig(
        enabled=True,
        iphone=iphone,
        project_id=cfg.project_id,
        app_id=cfg.app_id,
        api_key=cfg.api_key,
        sender_id=cfg.sender_id,
    )


class Fcm:
    """FCM HTTP v1 with a service account; one short-lived access token at a time."""

    def __init__(self, cfg: FcmConfig) -> None:
        from google.oauth2 import service_account

        self.cfg = cfg
        self._credentials = service_account.Credentials.from_service_account_info(  # type: ignore[no-untyped-call]
            cfg.service_account, scopes=[SCOPE]
        )
        self._lock = asyncio.Lock()

    async def _token(self) -> str:
        async with self._lock:
            if not self._credentials.valid:
                from google.auth.transport.requests import Request

                await asyncio.to_thread(self._credentials.refresh, Request())
            return str(self._credentials.token)

    async def send(
        self, client: httpx.AsyncClient, token: str, data: Mapping[str, str]
    ) -> Literal["sent", "gone", "failed"]:
        if apns.is_address(token):
            return await apns.send(token, data)
        url = f"https://fcm.googleapis.com/v1/projects/{self.cfg.project_id}/messages:send"
        message: dict[str, Any] = {
            "token": token,
            "data": dict(data),
            "android": {"priority": "HIGH", "ttl": "3600s"},
        }
        if data.get("reminder") == "1":
            message["apns"] = APNS_REMINDER
        body = {"message": message}
        try:
            response = await client.post(
                url,
                json=body,
                headers={"Authorization": f"Bearer {await self._token()}"},
                timeout=15,
            )
        except (httpx.HTTPError, OSError):
            return "failed"
        if response.status_code == 200:
            return "sent"
        if response.status_code == 404 or (
            response.status_code == 400 and "registration token" in response.text.lower()
        ):
            return "gone"
        log.warning("fcm send refused: %s", response.status_code)
        return "failed"


@dataclass(slots=True)
class Alert:
    tenant_id: UUID
    person_id: UUID
    leads: list[tuple[Kind, UUID]] = field(default_factory=list)
    to_call: int = 0
    tokens: list[str] = field(default_factory=list)
    # Several are due and none of them may be called (permission.py).
    no_calls: bool = False

    def data(self) -> dict[str, str]:
        """The FCM data: ids and a count only, never a lead's name or number."""
        first_kind, first = self.leads[0]
        kind = first_kind if len(self.leads) == 1 else "many"
        data = {
            "type": "lead_desk",
            "kind": kind,
            "lead": str(first),
            "tenant": str(self.tenant_id),
            "alerts": str(len(self.leads)),
            "count": str(self.to_call),
        }
        # A follow-up or task that is due: the phone's Reminders channel (owner, 22 Nov 2026).
        if any(item == "due" for item, _ in self.leads):
            data["reminder"] = "1"
        if self.no_calls:
            data["no_calls"] = "1"
        return data


def _has_device() -> Any:
    return exists().where(
        LeadDevice.tenant_id == Lead.tenant_id, LeadDevice.person_id == Lead.owner_person_id
    )


def _manager_has_device() -> Any:
    """An owner or admin of the lead's organisation has a phone for alerts."""
    return exists().where(
        LeadDevice.tenant_id == Lead.tenant_id,
        Membership.tenant_id == Lead.tenant_id,
        Membership.person_id == LeadDevice.person_id,
        Membership.role.in_(MANAGERS),
        Membership.status == "active",
        Membership.ended_at.is_(None),
    )


async def _managers(database: AsyncSession, tenant_ids: set[UUID]) -> dict[UUID, list[UUID]]:
    """Each organisation's owners and admins."""
    if not tenant_ids:
        return {}
    found: dict[UUID, list[UUID]] = defaultdict(list)
    for tenant_id, person_id in (
        await database.execute(
            select(Membership.tenant_id, Membership.person_id).where(
                Membership.tenant_id.in_(tenant_ids),
                Membership.role.in_(MANAGERS),
                Membership.status == "active",
                Membership.ended_at.is_(None),
            )
        )
    ).tuples():
        found[tenant_id].append(person_id)
    return found


async def collect(database: AsyncSession, now: datetime) -> list[Alert]:
    """Finds the alerts to send now and marks them sent (the caller commits)."""
    since = now - WINDOW
    owned = and_(Lead.owner_person_id.is_not(None), Lead.stage.in_(OPEN_STAGES), _has_device())
    assigned = (
        await database.scalars(
            select(Lead)
            .where(
                Lead.owner_person_id.is_not(None),
                Lead.stage.in_(OPEN_STAGES),
                or_(_has_device(), _manager_has_device()),
                Lead.assigned_at > since,
                Lead.assigned_at <= now,
                # Cold leads come in lists: a new one is never an alert (phone personas,
                # 1 Nov 2026, ph1-16: 900 imported fired "New lead" on two phones). Nor is
                # an old lead brought in as history.
                inbound_only(),
                or_(
                    Lead.alerted_assigned_at.is_(None),
                    Lead.alerted_assigned_at < Lead.assigned_at,
                ),
            )
            .order_by(Lead.assigned_at)
            .limit(BATCH)
            .with_for_update(skip_locked=True)
        )
    ).all()
    # New leads the rules gave to nobody: they wait for a manager, who hears of them once.
    waiting = (
        await database.scalars(
            select(Lead)
            .where(
                Lead.owner_person_id.is_(None),
                Lead.assigned_at.is_(None),
                Lead.alerted_assigned_at.is_(None),
                Lead.stage.in_(OPEN_STAGES),
                Lead.merged_into_id.is_(None),
                Lead.created_by_person_id.is_(None),
                Lead.created_at > since,
                Lead.created_at <= now,
                # Just in: an old lead brought in later is no news (dev report #7).
                func.coalesce(Lead.received_at, Lead.created_at) > since,
                # A lead held for work hours goes to a seller at opening, who hears then.
                or_(Lead.owner_reason.is_(None), ~Lead.owner_reason.startswith(hours.HELD)),
                _manager_has_device(),
                inbound_only(),
                # Managers hear of new sales leads; another list fills by hand.
                purposes.sales_everywhere(),
            )
            .order_by(Lead.created_at)
            .limit(BATCH)
            .with_for_update(skip_locked=True)
        )
    ).all()
    due = (
        await database.scalars(
            select(Lead)
            .where(
                owned,
                Lead.next_action_at > since,
                # Up to an hour ahead: for someone who hears follow-ups early.
                Lead.next_action_at <= now + notify_prefs.MAX_DUE_LEAD,
                or_(Lead.alerted_due_at.is_(None), Lead.alerted_due_at != Lead.next_action_at),
            )
            .order_by(Lead.next_action_at)
            .limit(BATCH)
            .with_for_update(skip_locked=True)
        )
    ).all()
    meetings = (
        await database.execute(
            select(LeadMeeting, Lead)
            .join(
                Lead,
                and_(Lead.tenant_id == LeadMeeting.tenant_id, Lead.id == LeadMeeting.lead_id),
            )
            .where(
                owned,
                LeadMeeting.status == "scheduled",
                LeadMeeting.starts_at > now,
                LeadMeeting.starts_at <= now + REMIND_BEFORE,
                or_(
                    LeadMeeting.reminded_for.is_(None),
                    LeadMeeting.reminded_for != LeadMeeting.starts_at,
                ),
            )
            .order_by(LeadMeeting.starts_at)
            .limit(BATCH)
            .with_for_update(of=LeadMeeting, skip_locked=True)
        )
    ).all()
    promised = await task_push.collect(database, now)
    # Each person's own choices (Notifications, competitor teardown 26, 1 Nov 2026): a
    # follow-up reaches its owner at the time, or 15 minutes or an hour before; one not due
    # for its owner yet stays unmarked until it is. By default everyone hears it at the time.
    configs: dict[UUID, Any] = {
        tenant_id: config or {}
        for tenant_id, config in (
            await database.execute(
                select(LeadDeskSettings.tenant_id, LeadDeskSettings.config).where(
                    LeadDeskSettings.tenant_id.in_(
                        {
                            lead.tenant_id
                            for lead in (
                                *assigned,
                                *waiting,
                                *due,
                                *(lead for _, lead in meetings),
                                *promised,
                            )
                        }
                    )
                )
            )
        ).tuples()
    }
    due = [
        lead
        for lead in due
        if lead.owner_person_id is not None
        and lead.next_action_at is not None
        and lead.next_action_at
        - notify_prefs.due_lead(configs.get(lead.tenant_id, {}), lead.owner_person_id)
        <= now
    ]
    follow_ups = {lead.id for lead in due}
    for lead in due:
        lead.alerted_due_at = lead.next_action_at
    # A new seller whose calls aren't open yet is told of no follow-up either.
    open_calls = {
        key: await permission.may_call(database, *key)
        for key in {(lead.tenant_id, lead.owner_person_id) for lead in due if lead.owner_person_id}
    }
    due = [
        lead
        for lead in due
        if lead.owner_person_id and open_calls[lead.tenant_id, lead.owner_person_id]
    ]
    reminded: list[Lead] = []
    for meeting, lead in meetings:
        meeting.reminded_for = meeting.starts_at
        reminded.append(lead)
    managers = await _managers(
        database,
        {lead.tenant_id for lead in (*assigned, *waiting) if lead.created_by_person_id is None},
    )
    alerts: dict[tuple[UUID, UUID], Alert] = {}
    seen: set[UUID] = set()
    batches = (("new", assigned), ("new", waiting), ("due", due), ("due", reminded))
    for kind, leads in (*batches, ("due", promised)):
        for lead in leads:
            if kind == "new":
                # A waiting lead is marked at its arrival: once it is given out, its
                # seller still hears (assigned later than this).
                lead.alerted_assigned_at = lead.assigned_at or lead.created_at
            # Marked either way: an assignment that is also due alerts once.
            if lead.next_action_at is not None and lead.next_action_at <= now:
                lead.alerted_due_at = lead.next_action_at
            if lead.id in seen or (lead.owner_person_id is None and kind != "new"):
                continue
            seen.add(lead.id)
            hear: list[UUID] = []
            # A lead someone added for themselves needs no alert.
            if lead.owner_person_id is not None and (
                kind != "new" or lead.created_by_person_id != lead.owner_person_id
            ):
                hear.append(lead.owner_person_id)
            # The organisation's owners and admins hear of a lead that came in by itself,
            # and just now: an old lead brought in later is no news (dev report #7).
            arrived = lead.received_at or lead.created_at
            list_config = configs.get(lead.tenant_id)
            other = purposes.purpose_of(list_config, lead.pipeline_key) != purposes.SALES
            if other:
                # Reminders are for who may open the list; managers hear of Sales alone.
                hear = [
                    person
                    for person in hear
                    if await purposes.opens(
                        database, lead.tenant_id, list_config, lead.pipeline_key, person
                    )
                ]
            elif kind == "new" and lead.created_by_person_id is None and arrived > since:
                hear.extend(p for p in managers.get(lead.tenant_id, ()) if p not in hear)
            # Each person hears this kind or not, by their own choice (teardown 26).
            choice: notify_prefs.Kind | None = (
                "new_enquiry"
                if kind == "new"
                else "follow_up_due"
                if lead.id in follow_ups
                else None
            )
            if choice is not None:
                config = configs.get(lead.tenant_id, {})
                hear = [p for p in hear if notify_prefs.allows(config, p, choice, now)]
            for person_id in hear:
                key = (lead.tenant_id, person_id)
                alert = alerts.setdefault(key, Alert(tenant_id=key[0], person_id=key[1]))
                alert.leads.append((kind, lead.id))  # type: ignore[arg-type]
    if not alerts:
        return []
    devices: dict[tuple[UUID, UUID], list[str]] = defaultdict(list)
    for tenant_id, person_id, token in (
        await database.execute(
            select(LeadDevice.tenant_id, LeadDevice.person_id, LeadDevice.token).where(
                or_(
                    *(
                        and_(LeadDevice.tenant_id == tenant, LeadDevice.person_id == person)
                        for tenant, person in alerts
                    )
                )
            )
        )
    ).tuples():
        devices[(tenant_id, person_id)].append(token)
    for key, alert in alerts.items():
        alert.tokens = devices.get(key, [])
        desk = LeadDesk(
            database, Viewer(person_id=key[1], tenant_id=key[0], role="member", name=""), now=now
        )
        alert.to_call = (await desk.badge()).to_call
        alert.no_calls = not alert.to_call and bool(await desk._to_ring())
    return [alert for alert in alerts.values() if alert.tokens]


async def send(
    alerts: Sequence[
        Alert
        | nudge_push.NudgeAlert
        | digest_push.DigestAlert
        | revenue_push.RevenueAlert
        | owner_alerts.OwnerAlert
        | report_push.ReportAlert
        | commitment_push.CommitmentAlert
        | chat_push.ChatAlert
        | task_push.PersonalTaskAlert
        | BrainAlert
        | StoppedAlert
        | PaidAlert
    ],
    fcm: Fcm,
    client: httpx.AsyncClient,
) -> tuple[int, list[str]]:
    """Sends each alert to each of its phones; returns how many went and the dead tokens."""
    sent = 0
    gone: list[str] = []
    for alert in alerts:
        data = alert.data()
        for token in alert.tokens:
            outcome = await fcm.send(client, token, data)
            sent += outcome == "sent"
            if outcome == "gone":
                gone.append(token)
    return sent, gone


async def tick(
    sessions: async_sessionmaker[AsyncSession],
    fcm: Fcm,
    client: httpx.AsyncClient,
    *,
    now: datetime | None = None,
) -> int:
    """One pass: collect and mark under a lock, commit, then send."""
    now = now or datetime.now(UTC)
    async with sessions() as database, database.begin():
        if not await database.scalar(
            text("SELECT pg_try_advisory_xact_lock(:a, :b)"), {"a": _LOCK[0], "b": _LOCK[1]}
        ):
            return 0
        from ac_platform.ask_dipak import founders_brain_notice
        from ac_platform.call_ai import capture_stopped
        from ac_platform.lead_desk import owner_alerts, paid_push, task_given

        alerts: list[
            Alert
            | nudge_push.NudgeAlert
            | digest_push.DigestAlert
            | revenue_push.RevenueAlert
            | owner_alerts.OwnerAlert
            | report_push.ReportAlert
            | commitment_push.CommitmentAlert
            | chat_push.ChatAlert
            | task_push.PersonalTaskAlert
            | BrainAlert
            | StoppedAlert
            | PaidAlert
        ] = [
            *await collect(database, now),
            *await chat_push.collect(database, now),
            *await nudge_push.collect(database, now),
            *await digest_push.collect(database, now),
            *await paid_push.collect(database, now),
            *await revenue_push.collect(database, now),
            *await owner_alerts.collect(database, now),
            *await report_push.collect(database, now),
            *await commitment_push.collect(database, now),
            *await task_push.collect_personal(database, now),
            *await task_given.collect(database, now),
            *await founders_brain_notice.collect(database, now),
            *await capture_stopped.collect(database, now),
        ]
        # A closed company alerts nobody.
        working = await open_ones(database, {alert.tenant_id for alert in alerts})
        alerts = [alert for alert in alerts if alert.tenant_id in working]
    if not alerts:
        return 0
    sent, gone = await send(alerts, fcm, client)
    if gone:
        from ac_platform.lead_desk.store import token_digest

        async with sessions() as database, database.begin():
            await database.execute(
                delete(LeadDevice).where(
                    LeadDevice.token_sha256.in_([token_digest(token) for token in gone])
                )
            )
    return sent


Pass = Callable[[async_sessionmaker[AsyncSession], Fcm, httpx.AsyncClient], Awaitable[int]]


async def run_push_sender(
    sessions: async_sessionmaker[AsyncSession],
    stop: asyncio.Event,
    *,
    first_delay: int = _TICK,
    send_pass: Pass = tick,
    what: str = "lead desk",
    every: int = _TICK,
) -> None:
    """Every ``every`` seconds (30 by default), send the alerts that are due. Does nothing
    until FCM is set up."""
    with suppress(TimeoutError):
        await asyncio.wait_for(stop.wait(), timeout=first_delay)
    fcm: Fcm | None = None
    async with httpx.AsyncClient(verify=await outbound.trusted()) as client:
        while not stop.is_set():
            cfg = config()
            if cfg is not None:
                try:
                    if fcm is None or fcm.cfg != cfg:
                        fcm = Fcm(cfg)
                    sent = await send_pass(sessions, fcm, client)
                    if sent:
                        log.info("%s sent %d phone alerts", what, sent)
                except Exception:  # noqa: BLE001 - the loop must survive a bad tick
                    log.warning("%s alert tick failed", what)
            with suppress(TimeoutError):
                await asyncio.wait_for(stop.wait(), timeout=every)


def _app_url() -> str:
    from ac_platform.application.settings import get_settings

    return str(get_settings().sales_xray_app_url or "").rstrip("/")


async def run_hours_release(
    sessions: async_sessionmaker[AsyncSession],
    stop: asyncio.Event,
    *,
    first_delay: int = _HOURS_TICK,
) -> None:
    """Every minute: leads that waited for work hours go out once work starts, and new leads
    nobody called in time move on where auto-reassign is on."""
    with suppress(TimeoutError):
        await asyncio.wait_for(stop.wait(), timeout=first_delay)
    while not stop.is_set():
        try:
            async with sessions() as database, database.begin():
                if await database.scalar(
                    text("SELECT pg_try_advisory_xact_lock(:a, :b)"),
                    {"a": _HOURS_LOCK[0], "b": _HOURS_LOCK[1]},
                ):
                    released = await hours.release_held(database, datetime.now(UTC))
                    if released:
                        log.info("lead desk gave out %d leads at the start of work", released)
                    # Outreach reservations nobody used end by themselves (v1.95).
                    lapsed = await outreach.expire_reservations(database, datetime.now(UTC))
                    if lapsed:
                        log.info("lead desk ended %d unused outreach reservations", lapsed)
                    # Auto-reassign on its own, not only on "Check now" (27 Oct 2026).
                    moved = await reassign.reassign_due(database, datetime.now(UTC))
                    if moved:
                        log.info("lead desk moved %d leads nobody called in time", moved)
        except Exception:  # noqa: BLE001 - the loop must survive a bad pass
            log.warning("lead desk work-hours release failed")
        # Connected Google Sheets, every 10 minutes (27 Oct 2026). Outside the lock above:
        # Google is asked first, and nothing waits on it.
        try:
            filed = await sheet_sync.sync_due(sessions, datetime.now(UTC))
            if filed:
                log.info("lead desk filed %d new rows from Google Sheets", filed)
        except Exception:  # noqa: BLE001 - the loop must survive a bad pass
            log.warning("lead desk sheet sync failed")
        # The organisation's copy in Google Sheets gets its new leads (27 Oct 2026).
        try:
            sent = await google_files.send_copies(
                sessions, google_ads_api.config(), datetime.now(UTC), app_url=_app_url()
            )
            if sent:
                log.info("lead desk added %d leads to Google Sheets copies", sent)
        except Exception:  # noqa: BLE001 - the loop must survive a bad pass
            log.warning("lead desk Google Sheets copy failed")
        with suppress(TimeoutError):
            await asyncio.wait_for(stop.wait(), timeout=_HOURS_TICK)


def attach(
    application: FastAPI, sessions: async_sessionmaker[AsyncSession], environment: str
) -> None:
    """Run the sender for the API's lifetime by wrapping the app's own lifespan."""
    if environment in {"local", "test"}:
        return
    from ac_platform.call_data import commitments as call_commitments
    from ac_platform.lead_desk import capture_guard_nudges, duplicate_scan, review_push

    inner = application.router.lifespan_context

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[Any]:
        async with inner(app) as state:
            stop = asyncio.Event()
            tasks = [
                asyncio.create_task(
                    capture_guard_nudges.run(sessions, stop), name="capture-guard-nudges"
                ),
                asyncio.create_task(
                    run_push_sender(sessions, stop, every=_ALERTS_TICK), name="lead-desk-alerts"
                ),
                asyncio.create_task(
                    run_push_sender(sessions, stop, send_pass=review_push.tick, what="gold review"),
                    name="gold-review-alerts",
                ),
                asyncio.create_task(run_hours_release(sessions, stop), name="lead-desk-hours"),
                asyncio.create_task(
                    duplicate_scan.run_scans(sessions, stop), name="lead-desk-duplicates"
                ),
                # A call's commitments nobody answered add themselves (owner, 11 Dec 2026).
                asyncio.create_task(
                    call_commitments.run_auto(sessions, stop), name="call-commitments"
                ),
            ]
            try:
                yield state
            finally:
                stop.set()
                for task in tasks:
                    task.cancel()
                for task in tasks:
                    with suppress(asyncio.CancelledError):
                        await task

    application.router.lifespan_context = lifespan
