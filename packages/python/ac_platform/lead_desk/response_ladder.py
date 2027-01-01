"""Opt-in three-step response ladder (Sales XRay parity P0-6).

Settings are organisation data. Existing contact-based SLA stays unchanged for
workspaces that have not enabled this answered-call ladder. Each cycle/step has a
stable command id; lead locks and one transaction keep tasks, notices and moves once.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, Literal
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from pydantic import Field, model_validator
from sqlalchemy import exists, or_, select

from ac_platform.audit.service import AuditRepository
from ac_platform.lead_desk import allocation, call_marks, hours, leave, permission
from ac_platform.lead_desk.company_marks import open_company
from ac_platform.lead_desk.contracts import AlertText, Command, Model, TaskCommand
from ac_platform.lead_desk.contracts import SlaSignal as Signal
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadDevice, LeadEvent
from ac_platform.lead_desk.sides import on_side
from ac_platform.product_updates.models import Notification
from ac_platform.tenancy.models import Membership
from ac_platform.tenancy.roles import roles_with

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

    from ac_platform.lead_desk.store import LeadDesk

KEY = "response_ladder"
PRESETS = {"Fast": (5, 10, 15), "Standard": (15, 30, 60), "Relaxed": (30, 60, 120)}


class Settings(Command):
    on: bool = False
    working_hours_only: bool = True
    agent_minutes: int = Field(default=5, ge=1, le=120, strict=True)
    manager_minutes: int = Field(default=10, ge=2, le=180, strict=True)
    final_minutes: int = Field(default=15, ge=3, le=240, strict=True)
    mode: Literal["notify_only", "routing_rules", "pool"] = "notify_only"
    agents: list[UUID] = Field(default_factory=list, max_length=500)
    strategy: Literal["fewest_open", "turns"] = "fewest_open"

    @model_validator(mode="after")
    def ordered(self) -> Settings:
        if not self.agent_minutes < self.manager_minutes < self.final_minutes:
            raise ValueError("Each step must be later than the previous step.")
        if self.on and self.mode == "pool" and not self.agents:
            raise ValueError("Choose at least one backup agent.")
        return self


def read(config: Mapping[str, Any]) -> Settings:
    raw = config.get(KEY)
    if not isinstance(raw, dict):
        return Settings()
    return Settings.model_validate({k: v for k, v in raw.items() if k != "enabled_at"})


class Agent(Model):
    person_id: UUID
    name: str
    role: str


class View(Model):
    settings: Settings
    agents: tuple[Agent, ...]


async def view(desk: LeadDesk) -> View:
    desk._require_team_view()
    return View(
        settings=read((await desk.settings())[1]),
        agents=tuple(
            Agent(person_id=r.state.person_id, name=r.state.name, role=r.role)
            for r in await desk._reps()
        ),
    )


async def save(desk: LeadDesk, command: Settings) -> View:
    desk._require_manager()
    active = {r.state.person_id for r in await desk._reps()}
    cleaned = list(dict.fromkeys(p for p in command.agents if p in active))
    if command.on and command.mode == "pool" and not cleaned:
        raise DeskError(422, "Choose at least one active backup agent.")
    command = command.model_copy(update={"agents": cleaned})
    row = await desk.db.get(LeadDeskSettings, desk.tenant_id, with_for_update=True)
    if row is None:
        row = LeadDeskSettings(
            tenant_id=desk.tenant_id,
            revision=1,
            config={},
            updated_by_person_id=desk.viewer.person_id,
            updated_at=desk.now,
        )
        desk.db.add(row)
    previous = (row.config or {}).get(KEY) or {}
    enabled = (previous.get("enabled_at") if previous.get("on") else None) or desk.now.isoformat()
    stored = {**command.model_dump(mode="json"), "enabled_at": enabled}
    row.config = {**(row.config or {}), KEY: stored}
    row.updated_at, row.updated_by_person_id = desk.now, desk.viewer.person_id
    await AuditRepository(desk.db).append(
        tenant_id=desk.tenant_id,
        actor_person_id=desk.viewer.person_id,
        actor_type="person",
        action="lead_desk.response_ladder.saved",
        resource_type="lead_desk_settings",
        resource_id=desk.tenant_id,
        payload=stored,
        now=desk.now,
    )
    await desk.db.flush()
    return await view(desk)


class Summary(Model):
    connected_calls: int = 0
    re_enquiry_count: int = 0
    latest_source: str | None = None
    last_enquiry_at: datetime | None = None
    sla: Signal | None = None


@dataclass(frozen=True)
class HistoryEvent:
    """Read projection; appended call evidence never changes the stored event."""

    id: UUID
    lead_id: UUID
    kind: str
    data: dict[str, Any]
    created_at: datetime


def answered(event: LeadEvent | HistoryEvent) -> bool:
    data = event.data or {}
    return (
        event.kind == "call"
        and data.get("via") in ("phone", "dialler_recording")
        and data.get("connected") is True
    )


def stopped(event: LeadEvent | HistoryEvent) -> bool:
    return answered(event) or (
        event.kind in ("stage", "result")
        and event.data.get("to_kind", event.data.get("stage", "new")) != "new"
    )


def clock_state(work: hours.WorkHours | None, now: datetime) -> tuple[bool, datetime | None]:
    if work is None:
        return False, None
    local = now.astimezone(hours.IST)
    if not hours.inside(work, now):
        return True, hours.next_start(work, now)
    for start, end in work.breaks:
        if start <= local.time() < end:
            return True, datetime.combine(local.date(), end, tzinfo=hours.IST).astimezone(UTC)
    closes = min([work.end, *[start for start, _ in work.breaks if start > local.time()]])
    return False, datetime.combine(local.date(), closes, tzinfo=hours.IST).astimezone(UTC)


def cycle(lead: Lead, events: Sequence[LeadEvent | HistoryEvent]) -> datetime:
    starts = [
        e.created_at
        for e in events
        if e.kind == "repeat"
        and (e.data.get("reopened") or e.data.get("to_inbound"))
        and e.data.get("source") not in ("csv", "sheet", "synthetic")
    ]
    return max(starts, default=lead.received_at or lead.created_at)


def summarize(
    lead: Lead, events: Sequence[LeadEvent | HistoryEvent], config: Mapping[str, Any], now: datetime
) -> Summary:
    settings = read(config)
    repeats = sorted(
        (
            e
            for e in events
            if e.kind == "repeat"
            and e.data.get("source") not in ("manual", "csv", "sheet", "synthetic")
        ),
        key=lambda e: (e.created_at, e.id),
    )
    latest = repeats[-1] if repeats else None
    signal = None
    start = cycle(lead, events)
    enabled = (config.get(KEY) or {}).get("enabled_at")
    if (
        settings.on
        and (enabled is None or start >= datetime.fromisoformat(enabled))
        and lead.stage == "new"
        and lead.pipeline not in ("cold", "history")
        and (
            lead.source not in ("csv", "sheet", "synthetic")
            or start > (lead.received_at or lead.created_at)
        )
        and not any(stopped(e) and e.created_at >= start for e in events)
    ):
        work = hours.parse(config) if settings.working_hours_only else None
        paused, boundary = clock_state(work, now)
        signal = Signal(
            started_at=start,
            elapsed_minutes=hours.working_minutes(work, start, now),
            target_minutes=settings.agent_minutes,
            paused=paused,
            computed_at=now,
            refresh_at=boundary,
        )
    return Summary(
        connected_calls=sum(answered(e) for e in events),
        re_enquiry_count=len(repeats),
        latest_source=latest.data.get("source_label") if latest else None,
        last_enquiry_at=latest.created_at if latest else None,
        sla=signal,
    )


async def histories(
    db: AsyncSession, tenant: UUID, leads: Sequence[Lead]
) -> dict[UUID, list[HistoryEvent]]:
    from .call_evidence import evidence_for, overlay

    out: dict[UUID, list[HistoryEvent]] = defaultdict(list)
    if leads:
        events = (
            await db.scalars(
                select(LeadEvent).where(
                    LeadEvent.tenant_id == tenant,
                    LeadEvent.lead_id.in_([lead.id for lead in leads]),
                    LeadEvent.kind.in_(("repeat", "call", "stage", "result")),
                )
            )
        ).all()
        markers = await evidence_for(
            db, tenant, [event.id for event in events if event.kind == "call"]
        )
        wrong = await call_marks.mistakes(db, tenant, lead_ids=[lead.id for lead in leads])
        for event in events:
            if str(event.id) in wrong:
                continue  # Called by mistake: nobody reached for the lead (19 Dec 2026).
            out[event.lead_id].append(
                HistoryEvent(
                    id=event.id,
                    lead_id=event.lead_id,
                    kind=event.kind,
                    data=overlay(event.data, markers.get(str(event.id), ()))
                    if event.kind == "call"
                    else event.data,
                    created_at=event.created_at,
                )
            )
    return out


async def signals(desk: LeadDesk, leads: Sequence[Lead]) -> dict[UUID, Summary]:
    config = (await desk.settings())[1]
    events = await histories(desk.db, desk.tenant_id, leads)
    return {lead.id: summarize(lead, events[lead.id], config, desk.now) for lead in leads}


async def words(desk: LeadDesk, lead_id: UUID) -> AlertText | None:
    """Phone pushes read the step's words on the recipient's authenticated session."""
    notice = await desk.db.scalar(
        select(Notification)
        .where(
            Notification.tenant_id == desk.tenant_id,
            Notification.person_id == desk.viewer.person_id,
            Notification.href == f"/leads?lead={lead_id}",
            Notification.dedupe_key.like("response-ladder:%"),
            Notification.created_at >= desk.now - timedelta(minutes=5),
            Notification.created_at <= desk.now,
        )
        # A delayed sweep can emit several steps at once: show the final step first.
        .order_by(Notification.created_at.desc(), Notification.dedupe_key.desc())
        .limit(1)
    )
    if notice is None:
        return None
    await desk._lead(lead_id)
    return AlertText(
        title=notice.title,
        body=notice.body,
        lead_id=lead_id,
        url=f"/leads#lead={lead_id}",
        urgency="urgent",
    )


async def _pick(desk: LeadDesk, lead: Lead, settings: Settings) -> allocation.Allocation | None:
    team = await desk._reps()
    excluded = frozenset([lead.owner_person_id]) if lead.owner_person_id else frozenset()
    if settings.mode == "pool":
        candidates = [
            r.state
            for r in team
            if r.state.person_id in settings.agents
            and r.state.person_id not in excluded
            and r.state.available
            and (r.state.max_open is None or r.state.open_leads < r.state.max_open)
        ]
        if not candidates:
            return None
        chosen = min(
            candidates,
            key=lambda r: (
                r.open_leads if settings.strategy == "fewest_open" else 0,
                r.last_assigned_at.timestamp() if r.last_assigned_at else float("-inf"),
                str(r.person_id),
            ),
        )
        return allocation.Allocation(
            chosen.person_id, "Response target passed: backup agent.", "sla_pool"
        )
    routed = await desk._routed(lead, team, excluded)
    if routed and routed.person_id:
        return routed
    return allocation.allocate(
        allocation.LeadFacts(
            language=lead.language, city=lead.city, interest=lead.interest, exclude=excluded
        ),
        [r.state for r in team if r.role == "member"],
        strict_language=bool((await desk.settings())[1].get("strict_language")),
    )


async def sweep(db: AsyncSession, *, now: datetime) -> list[Any]:
    """Called under the SLA runner's advisory lock. Caller commits before phone pushes."""
    from ac_platform.lead_desk import sla
    from ac_platform.lead_desk.store import LeadDesk, Viewer
    from ac_platform.lead_desk.tasks import TaskBook

    out: list[sla.Breached] = []
    # One workspace at a time in a fixed order, and never wait on a row someone else holds:
    # a settings save, a capture-health write or a commitment push locks one workspace's row,
    # and waiting on every row at once deadlocked with them at each container start (18 Dec
    # 2026, psycopg DeadlockDetected here after every release). A skipped workspace is
    # swept on the next tick, a minute later, like the other all-workspace sweeps.
    rows = await db.scalars(
        select(LeadDeskSettings)
        .where(open_company(LeadDeskSettings.tenant_id))
        .order_by(LeadDeskSettings.tenant_id)
        .with_for_update(skip_locked=True)
    )
    for row in rows.all():
        config = row.config or {}
        settings = read(config)
        if not settings.on:
            continue
        enabled = datetime.fromisoformat(config[KEY]["enabled_at"])
        work = hours.parse(config) if settings.working_hours_only else None
        if clock_state(work, now)[0]:
            continue
        desk = LeadDesk(
            db,
            Viewer(
                person_id=UUID(int=0), tenant_id=row.tenant_id, role="owner", name="Response ladder"
            ),
            now=now,
        )
        absent = await leave.away(db, row.tenant_id, now)
        leads = (
            await db.scalars(
                select(Lead)
                .where(
                    Lead.tenant_id == row.tenant_id,
                    or_(
                        Lead.created_at >= enabled,
                        exists().where(
                            LeadEvent.tenant_id == Lead.tenant_id,
                            LeadEvent.lead_id == Lead.id,
                            LeadEvent.kind == "repeat",
                            LeadEvent.created_at >= enabled,
                            or_(
                                LeadEvent.data["reopened"].as_boolean().is_(True),
                                LeadEvent.data["to_inbound"].as_boolean().is_(True),
                            ),
                        ),
                    ),
                    Lead.stage == "new",
                    on_side("inbound"),
                    sla.counted(row.tenant_id),
                    Lead.archived_at.is_(None),
                    Lead.binned_at.is_(None),
                    Lead.merged_into_id.is_(None),
                    *permission.not_refused(config, row.tenant_id),
                )
                .order_by(Lead.created_at, Lead.id)
                .with_for_update(skip_locked=True)
            )
        ).all()
        events = await histories(db, row.tenant_id, leads)
        managers = list(
            (
                await db.scalars(
                    select(Membership.person_id).where(
                        Membership.tenant_id == row.tenant_id,
                        Membership.status == "active",
                        Membership.ended_at.is_(None),
                        Membership.role.in_(roles_with("leads.manage")),
                    )
                )
            ).all()
        )
        rule = permission.read(config)
        said = await permission.states(db, row.tenant_id, leads) if rule.on else {}
        for lead in leads:
            summary = summarize(lead, events[lead.id], config, now)
            # Not asked yet, where people are asked first: answer them, but no call.
            may_ring = not rule.on or permission.callable_state(rule, said[lead.id][0])
            signal = summary.sla
            if signal is None or signal.started_at < enabled:
                continue
            for step, minutes in enumerate(
                (settings.agent_minutes, settings.manager_minutes, settings.final_minutes), 1
            ):
                if signal.elapsed_minutes < minutes:
                    continue
                command = uuid5(
                    NAMESPACE_URL,
                    f"sx:ladder:{row.tenant_id}:{lead.id}:{signal.started_at.isoformat()}:{step}",
                )
                if await db.scalar(
                    select(LeadEvent.id).where(
                        LeadEvent.tenant_id == row.tenant_id, LeadEvent.command_id == command
                    )
                ):
                    continue
                owner = lead.owner_person_id
                # A new seller whose calls aren't open yet isn't told to call.
                learns = owner is not None and not await permission.may_call(
                    db, row.tenant_id, owner
                )
                event = desk._event(
                    lead,
                    "edited",
                    {"response_ladder_step": step, "started_at": signal.started_at.isoformat()},
                    actor=None,
                    command_id=command,
                )
                await db.flush()
                if step == 1 and owner not in absent and not learns and may_ring:
                    await TaskBook(desk).create(
                        lead.id,
                        TaskCommand(
                            command_id=uuid5(command, "call-task"),
                            kind="call_back",
                            starts_at=now,
                            title=f"Call {lead.name}: response due"[:200],
                            source="rule",
                            source_event_id=event.id,
                        ),
                    )
                if step == 3 and settings.mode != "notify_only":
                    decision = await _pick(desk, lead, settings)
                    if decision and decision.person_id:
                        await desk._set_owner(
                            lead,
                            decision.person_id,
                            decision.reason,
                            decision.rule,
                            kind="reassigned",
                            split=decision.split,
                            extra={"response_ladder_step": step},
                        )
                people = list(
                    dict.fromkeys(
                        p
                        for p in (
                            managers if step == 2 else [owner, *managers] if step == 3 else [owner]
                        )
                        if p is not None and p not in absent and not (learns and p == owner)
                    )
                )
                title = (
                    ("Call this lead now" if may_ring else "Answer this lead now")
                    if step == 1
                    else "Lead waiting for a first call"
                    if step == 2
                    else "Response target passed"
                )
                body = f"Step {step}: {minutes} work minutes without an answered call. " + (
                    "Lead moved to a backup agent."
                    if lead.owner_person_id != owner
                    else "The lead stays with its current agent."
                )
                for person in people:
                    db.add(
                        Notification(
                            id=uuid4(),
                            tenant_id=row.tenant_id,
                            person_id=person,
                            kind="lead_assigned",
                            dedupe_key=f"response-ladder:{step}:{event.id}",
                            title=title,
                            body=body,
                            href=f"/leads?lead={lead.id}",
                            urgent=True,
                            created_at=now,
                        )
                    )
                tokens = (
                    list(
                        (
                            await db.scalars(
                                select(LeadDevice.token).where(
                                    LeadDevice.tenant_id == row.tenant_id,
                                    LeadDevice.person_id.in_(people),
                                )
                            )
                        ).all()
                    )
                    if people
                    else []
                )
                out.append(sla.Breached(row.tenant_id, lead.id, people, tokens))
                await AuditRepository(db).append(
                    tenant_id=row.tenant_id,
                    actor_person_id=None,
                    actor_type="system",
                    action="lead_desk.response_ladder.step",
                    resource_type="lead",
                    resource_id=lead.id,
                    payload={
                        "step": step,
                        "mode": settings.mode,
                        "from": str(owner) if owner else None,
                        "to": str(lead.owner_person_id) if lead.owner_person_id else None,
                    },
                    now=now,
                )
                await db.flush()
    return out
