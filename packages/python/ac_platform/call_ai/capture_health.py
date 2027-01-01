"""Capture observations, distinct from uploaded audio. No personal numbers or file metadata."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any, Literal
from uuid import UUID, uuid5

from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.call_ai import capture_stopped
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadEvent

KEY = "capture_health"
FOUND = "capture_found_for"
NAMESPACE = UUID("5be0d19d-6606-43e7-99e2-685fcd781478")
State = Literal[
    "ready",
    "needs_folder",
    "not_recording",
    "switch_dialer",
    "third_party_dialer",
    "google_share",
    "no_recorder",
    "permission_lost",
    "off",
]


class StateReport(BaseModel):
    model_config = ConfigDict(extra="forbid")
    device: UUID
    state: State
    cause: Literal[
        "uploads_off",
        "no_recorder",
        "folder_access_lost",
        "call_permission_lost",
        "private_dialer",
        "third_party_dialer",
        "dialer_changed",
        "needs_folder",
        "recorder_off",
        "wrong_folder",
        "no_recordings",
        "recording_found",
        "waiting_first_call",
    ]
    consecutive_misses: int = Field(ge=0, le=300, strict=True)

    @model_validator(mode="after")
    def consistent(self) -> StateReport:
        causes = {
            "off": {"uploads_off"},
            "no_recorder": {"no_recorder"},
            "permission_lost": {"folder_access_lost", "call_permission_lost"},
            "switch_dialer": {"private_dialer", "dialer_changed"},
            "google_share": {"private_dialer"},
            "third_party_dialer": {"third_party_dialer"},
            "needs_folder": {"needs_folder"},
            "not_recording": {"recorder_off", "wrong_folder", "no_recordings"},
            "ready": {"recording_found", "waiting_first_call"},
        }
        if self.cause not in causes[self.state]:
            raise ValueError("The recording cause does not match its state.")
        return self


def utc(at: datetime) -> datetime:
    return at.replace(tzinfo=UTC) if at.tzinfo is None else at.astimezone(UTC)


CALL_LOG_KEY = "call_log_health"


class CallLogHealth(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, hide_input_in_errors=True)
    state: Literal[
        "on", "paused_signed_out", "paused_permission", "paused_other_company", "off", "unsupported"
    ]
    last_checked_at: int | None = Field(alias="lastCheckedAt", ge=0, le=253402300799999)
    waiting: int = Field(ge=0, le=2147483647)
    app_version: str = Field(
        alias="appVersion",
        max_length=64,
        pattern=r"^[0-9]{1,6}(\.[0-9]{1,6})+([-+][a-zA-Z0-9.+-]+)?$",
    )


async def _locked_settings(db: AsyncSession, tenant: UUID, now: datetime) -> LeadDeskSettings:
    row = await db.get(LeadDeskSettings, tenant, with_for_update=True)
    if row is None:
        # Serialize concurrent first reports on the tenant, before creating settings.
        from ac_platform.tenancy.models import Tenant

        await db.scalar(select(Tenant.id).where(Tenant.id == tenant).with_for_update())
        row = await db.get(LeadDeskSettings, tenant, with_for_update=True)
        if row is None:
            row = LeadDeskSettings(
                tenant_id=tenant, revision=1, config={}, updated_by_person_id=None, updated_at=now
            )
            db.add(row)
    return row


async def heartbeat(
    db: Any, tenant: UUID, person: UUID, command: CallLogHealth, now: datetime
) -> None:
    # A snapshot per member. Never mix this with recording permissions or trigger alerts.
    row = await _locked_settings(db, tenant, now)
    config = row.config or {}
    people = dict(config.get(CALL_LOG_KEY) or {})
    if command.state in {"off", "unsupported"}:
        people.pop(str(person), None)
    else:
        people[str(person)] = {**command.model_dump(by_alias=True), "received": now.isoformat()}
    row.config = {**config, CALL_LOG_KEY: people}
    await db.flush()


def phone_state(config: dict[str, Any], person: UUID, now: datetime) -> str:
    report = (config.get(CALL_LOG_KEY) or {}).get(str(person))
    if not report:
        return "never"
    if now - utc(datetime.fromisoformat(report["received"])) >= timedelta(days=1):
        return "silent"
    return str(report["state"])


async def report(db: Any, tenant: UUID, person: UUID, command: StateReport, now: datetime) -> None:
    # The shared settings row serializes phone reports and manager edits; never replace peers.
    from ac_platform.lead_desk.store import PHONE_DEVICES_KEY, keep_device

    row = await _locked_settings(db, tenant, now)
    config = row.config or {}
    people = dict(config.get(PHONE_DEVICES_KEY) or {})
    before = ((people.get(str(person)) or {}).get(str(command.device)) or {}).get(KEY)
    people[str(person)] = keep_device(
        people.get(str(person)),
        {
            "device_id": str(command.device),
            "recording_reported_at": now.isoformat(),
            KEY: {
                "state": command.state,
                "cause": command.cause,
                "consecutive_misses": command.consecutive_misses,
                "reported_at": now.isoformat(),
            },
        },
        now,
    )
    # A phone that worked and lost a permission: its seller is told, once (capture_stopped).
    row.config = capture_stopped.noted(
        {**config, PHONE_DEVICES_KEY: people},
        str(person),
        before,
        device=str(command.device),
        state=command.state,
        cause=command.cause,
        now=now,
    )
    await db.flush()


def device_health(entry: dict[str, Any], now: datetime) -> dict[str, Any] | None:
    health = entry.get(KEY)
    if not isinstance(health, dict):
        return None
    return {
        **health,
        "stale": now - utc(datetime.fromisoformat(health["reported_at"])) > timedelta(hours=24),
    }


async def recording_found(desk: Any, event_id: UUID, lead_id: UUID) -> None:
    """Called ONLY after recording_call authorises a lead/call, including all replay paths.

    A deterministic append-only observation records discovery without claiming an upload.
    The recording-call method already holds the lead lock, so retries serialize.
    """
    key = uuid5(NAMESPACE, f"{desk.tenant_id}:{desk.viewer.person_id}:{event_id}")
    if await desk._command_seen(key) is not None:
        return
    lead = await desk._lead(lead_id, lock=True)
    desk._event(lead, "edited", {FOUND: str(event_id)}, actor=desk.viewer.person_id, command_id=key)
    await desk.db.flush()


async def coverage(
    db: Any,
    tenant: UUID,
    person: UUID,
    role: str,
    now: datetime,
    people: list[UUID],
    config: dict[str, Any],
    *,
    team: bool = False,
) -> dict[UUID, dict[str, Any]]:
    """Use the Calls privacy and evidence projection; return no lead fields."""
    from ac_platform.call_ai.missing_recordings import recorded_calls
    from ac_platform.lead_desk.capture_refusals import refused_by_person
    from ac_platform.lead_desk.store import (
        CALL_ROWS,
        LeadDesk,
        Viewer,
        call_answered,
        is_dial,
        outcome_known,
        phone_devices,
    )

    desk = LeadDesk(db, Viewer(person_id=person, tenant_id=tenant, role=role, name=""), now=now)
    rows = await desk._call_rows(
        now - timedelta(days=90),
        now + timedelta(microseconds=1),
        team=team,
    )
    from ac_platform.lead_desk.activity_summary import activity_window

    # _call_rows filters private rows after its SQL limit. Count its bounded input
    # too, so that filtering cannot silently hide a truncated result.
    window = activity_window(
        desk,
        now - timedelta(days=90),
        now + timedelta(microseconds=1),
        person=None,
        team=team,
    )
    inputs = (
        select(LeadEvent.id)
        .join(Lead, (Lead.id == LeadEvent.lead_id) & (Lead.tenant_id == LeadEvent.tenant_id))
        .where(*window, LeadEvent.kind == "call", *await desk._counted_leads())
        .limit(CALL_ROWS + 1)
        .subquery()
    )
    truncated = (await db.scalar(select(func.count()).select_from(inputs)) or 0) > CALL_ROWS
    ids = [str(row.event_id) for row in rows]
    observed = (
        set(
            (
                await db.scalars(
                    select(LeadEvent.data[FOUND].as_string()).where(
                        LeadEvent.tenant_id == tenant,
                        LeadEvent.kind == "edited",
                        LeadEvent.data[FOUND].as_string().in_(ids),
                    )
                )
            ).all()
        )
        if ids
        else set()
    )
    observed |= await recorded_calls(db, tenant, rows)
    refused = await refused_by_person(db, tenant, now - timedelta(days=7))
    result: dict[UUID, dict[str, Any]] = {}
    for owner in people:
        mine = [
            r
            for r in rows
            if r.actor == owner
            and not r.data.get("recording")
            and not r.data.get("for_call")
            and not r.data.get("simulated")
        ]
        periods = []
        for days in (7, 30, 90):
            calls = [r for r in mine if utc(r.at) >= now - timedelta(days=days)]
            answered = [r for r in calls if outcome_known(r.data) and call_answered(r.data)]
            found = sum(
                str(r.event_id) in observed
                or r.data.get("via") == "dialler_recording"
                or bool(r.data.get("submission_id"))
                for r in answered
            )
            periods.append(
                {
                    "days": days,
                    "answered": len(answered),
                    "found": found,
                    "rate": round(100 * found / len(answered), 1) if answered else None,
                }
            )
        recent = [r for r in mine if utc(r.at) >= now - timedelta(days=7)]
        devices = phone_devices(config, str(owner), now)
        syncs = [utc(datetime.fromisoformat(e["synced_at"])) for e in devices if e.get("synced_at")]
        result[owner] = {
            "periods": periods,
            "truncated": truncated,
            "notes": {
                "unmatched_calls": sum(
                    r.data.get("confirmation") == "not_confirmed" for r in recent
                ),
                "dials_without_outcome": sum(
                    is_dial(r.data) and not outcome_known(r.data) for r in recent
                ),
                "no_sync_24h": not syncs or max(syncs) < now - timedelta(hours=24),
                # Recordings the phone found that the server refused to attach (G2).
                "refused_recordings": refused.get(owner, 0),
            },
        }
    return result
