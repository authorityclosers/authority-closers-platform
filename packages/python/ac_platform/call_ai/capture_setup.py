"""Call capture setup: the steps every seller goes through before working in an
organisation (owner, 30 Oct 2026: "simple clicks and disclosure one by one, so that all
our old as well as new users have to agree").

The steps are the seller's name and phone, what Sales XRay captures and why (agreeing is
the standing consent in ``auto_consent``, recorded there), the recordings folder, running
in the background, and uploads on. This module keeps only what the other records don't:

- A phone finished: an audit event naming the phone (this install's id, its model and app
  version) and what it found (folder, background, uploads). Nothing about a call, a lead
  or a number.
- A seller said no at the disclosure: an audit event. The app asks again after
  ``ASK_AGAIN_AFTER``; turning the consent off in Settings, Privacy counts the same way.

Append-only (resource ``sales_xray_capture_setup``, the person's id, in the organisation's
chain): the newest event is the seller's last word; nothing is overwritten. Owners, admins
and managers read everyone's in Team.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, Final, Literal
from uuid import UUID

from sqlalchemy import select

from ac_platform.audit.models import AuditEvent
from ac_platform.audit.service import AuditRepository

RESOURCE_TYPE: Final = "sales_xray_capture_setup"
ACTION: Final = "sales_xray.capture_setup.v1"
# A no at the disclosure is asked again the next day (owner: "declining is allowed,
# recorded and asked again").
ASK_AGAIN_AFTER: Final = timedelta(days=1)
# Who sells, so who goes through it: not Viewers or Finance, who change nothing.
REQUIRED_ROLES: Final = frozenset({"owner", "admin", "manager", "member"})
# Who must, whatever they do: the sellers. An owner or admin must only once they call
# leads themselves (owner, 17 Nov 2026: call upload and analysis are required, settled in
# onboarding; the app is never hard-blocked for owners and admins who don't call).
SELLER_ROLES: Final = frozenset({"manager", "member"})
# A lead call this recent makes an owner or admin a caller.
CALLER_WITHIN: Final = timedelta(days=30)
# Enough history for every phone a seller has used; older events are kept, only not read.
_READ_LIMIT: Final = 200

Outcome = Literal["completed", "declined"]
TeamState = Literal[
    "set_up",
    "recording_off",
    "phone_pending",
    "declined",
    "turned_off",
    "consent_changed",
    "not_started",
]


class SetupError(ValueError):
    """A step that can't be recorded, in words the app can show."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


@dataclass(frozen=True, slots=True)
class Phone:
    device: str
    model: str
    family: str
    app_version: str
    at: datetime
    recordings: bool
    background: bool
    uploads: bool

    def view(self) -> dict[str, Any]:
        return {
            "device": self.device,
            "model": self.model,
            "app_version": self.app_version,
            "at": self.at.isoformat(),
            "recordings": self.recordings,
            "background": self.background,
            "uploads": self.uploads,
        }


@dataclass(frozen=True, slots=True)
class Setup:
    """A seller's setup in one organisation: each phone's newest finish, newest first, and
    the newest no (None once a phone finished after it)."""

    phones: tuple[Phone, ...] = field(default_factory=tuple)
    declined_at: datetime | None = None
    key: str | None = None
    event_id: UUID | None = None


def _utc(moment: datetime) -> datetime:
    return moment.replace(tzinfo=UTC) if moment.tzinfo is None else moment.astimezone(UTC)


def _text(value: Any, limit: int) -> str:
    return value.strip()[:limit] if isinstance(value, str) else ""


# Phones whose model is the maker's code, by the name people know (phone personas, v1.21,
# 1 Nov 2026: Team listed "2406ERN9CI"). Until the app sends the phone's own marketing
# name, these, and the maker before any other code.
PHONE_NAMES: Final[dict[str, str]] = {
    "2406ERN9CI": "Redmi 13 5G",
    "M1906G7G": "Redmi Note 8 Pro",
    "M1906G7I": "Redmi Note 8 Pro",
}
MAKERS: Final[dict[str, str]] = {
    "xiaomi": "Xiaomi",
    "samsung": "Samsung",
    "vivo": "Vivo",
    "oppo": "Oppo",
    "realme": "Realme",
    "oneplus": "OnePlus",
    "huawei": "Huawei",
}
# Model names that already say what the phone is.
NAMED: Final = ("redmi", "poco", "galaxy", "mi ", "iqoo", "nord", "pixel")


def phone_name(model: str, family: str) -> str | None:
    """A phone as people know it: its marketing name where the model is a maker's code,
    else the maker and the model ("Samsung SM-A155F"), else the model."""
    model = model.strip()
    if not model:
        return None
    if known := PHONE_NAMES.get(model.upper()):
        return known
    maker = MAKERS.get(family.strip().lower())
    lowered = model.lower()
    if maker and not lowered.startswith((maker.lower(), *NAMED)):
        return f"{maker} {model}"
    return model


def phone_label(device: str | None, family: str | None, found: Setup | None) -> str:
    """A seller's phone by the name people know: the model its setup finished with,
    else its maker ("Xiaomi phone"), else "phone"."""
    for phone in found.phones if found else ():
        if device and phone.device == device and (name := phone_name(phone.model, phone.family)):
            return name
    maker = MAKERS.get((family or "").strip().lower())
    return f"{maker} phone" if maker else "phone"


def device_name(entry: Any, found: Setup | None) -> str:
    """One of a seller's phones by name (ph1-55, ph1-46): the model it reports, else the
    model its setup finished with, else its maker."""
    entry = entry if isinstance(entry, dict) else {}
    family = entry.get("family") if isinstance(entry.get("family"), str) else ""
    model = entry.get("model")
    if isinstance(model, str) and (name := phone_name(model, family)):
        return name
    device = entry.get("device_id")
    return phone_label(device if isinstance(device, str) else None, family, found)


# A phone's version is asked about only while the phone still reports it.
APP_SEEN_WITHIN: Final = timedelta(days=14)
APP_VERSION: Final = re.compile(r"(\d{1,6})\.(\d{1,6})\.(\d{1,6})", re.ASCII)


def needs_app_update(entry: Any, newest: str, now: datetime) -> bool:
    """Whether a phone runs an app older than the one its store has now (R17). False when
    that isn't known ("0.0.0"), when the phone hasn't said lately, and for the
    download-link app (0.x), which no store brings a newer one."""
    if not isinstance(entry, dict):
        return False
    said, at = entry.get("app_version"), entry.get("reported_at")
    if not isinstance(said, str) or not isinstance(at, str):
        return False
    mine, store = APP_VERSION.fullmatch(said.strip()), APP_VERSION.fullmatch(newest)
    try:
        heard = datetime.fromisoformat(at)
    except ValueError:
        return False
    heard = heard if heard.tzinfo else heard.replace(tzinfo=UTC)
    if mine is None or store is None or now - heard > APP_SEEN_WITHIN:
        return False
    version = tuple(int(part) for part in mine.groups())
    return version[0] > 0 and version < tuple(int(part) for part in store.groups())


def device_recording(entry: Any, legacy: Any) -> dict[str, Any] | None:
    """An install's newest recording, as recording_state reads it: its own (kept with the
    install), else the seller's one newest report when it came from this install."""
    if not isinstance(entry, dict):
        return None
    if isinstance(entry.get("recording_reported_at"), str):
        return {"newest_at": entry.get("newest_recording_at")}
    if isinstance(legacy, dict) and legacy.get("device") == entry.get("device_id"):
        return legacy
    return None


# Each seller's phone's newest call recording, as it reports it, kept beside the phone
# reports in the Lead Desk settings row (competitor teardown #7, 1 Nov 2026). Each
# install's own is kept with it too (lead_desk.store.PHONE_DEVICES_KEY, ph1-55).
RECORDING_KEY: Final = "recording_health"
# A recording this recent says the phone records.
RECORDING_FRESH: Final = timedelta(days=2)


def _moment(value: Any) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        return _utc(datetime.fromisoformat(value))
    except ValueError:
        return None


def recording_state(phone: Any, health: Any, now: datetime) -> dict[str, Any] | None:
    """A seller's phone recording, as Team shows it: "ok" with its last file, "late" (no
    recording lately, or none yet) or "off" (no folder, or the Phone app doesn't record),
    with the fix. None when the phone never said."""
    checks = phone.get("checks") if isinstance(phone, dict) else None
    checks = checks if isinstance(checks, dict) else {}
    newest = _moment(health.get("newest_at")) if isinstance(health, dict) else None
    if not checks and not isinstance(health, dict):
        return None
    last = newest.isoformat() if newest else None
    if checks.get("recordings") is False:
        return {"state": "off", "last_at": last, "fix": "folder"}
    if checks.get("recorder") is False:
        return {"state": "off", "last_at": last, "fix": "recorder"}
    if newest is not None and now - newest <= RECORDING_FRESH:
        return {"state": "ok", "last_at": last, "fix": None}
    return {"state": "late", "last_at": last, "fix": "recorder" if newest else "test"}


def call_log_off(entry: Any) -> bool:
    """A phone that can log work calls and has it off: the one rule Connections and Team
    share (phone personas ph1-23, 1 Nov 2026: Connections said a phone had call logging
    off while Team said everyone was set up). A build without call history (the Play
    build) never reports call logging, so it never counts as off."""
    if not isinstance(entry, dict) or not isinstance(entry.get("reported_at"), str):
        return False
    checks = entry.get("checks")
    return isinstance(checks, dict) and checks.get("callLog") is False


def _fold(rows: list[Any]) -> Setup:
    """Rows newest first: each phone's newest finish and the last word."""
    phones: dict[str, Phone] = {}
    declined_at: datetime | None = None
    newest: tuple[UUID, str | None] | None = None
    decided = False
    for row in rows:
        payload = row.payload if isinstance(row.payload, dict) else {}
        at = _utc(row.occurred_at)
        if newest is None:
            key = payload.get("idempotency_key")
            newest = (row.id, key if isinstance(key, str) else None)
        outcome = payload.get("outcome")
        if outcome == "declined" and not decided:
            declined_at = at
        if outcome in ("completed", "declined"):
            decided = True
        device = _text(payload.get("device"), 80)
        if outcome == "completed" and device and device not in phones:
            phones[device] = Phone(
                device=device,
                model=_text(payload.get("model"), 80),
                family=_text(payload.get("family"), 20),
                app_version=_text(payload.get("app_version"), 40),
                at=at,
                recordings=payload.get("recordings") is True,
                background=payload.get("background") is True,
                uploads=payload.get("uploads") is True,
            )
    return Setup(
        phones=tuple(phones.values()),
        declined_at=declined_at,
        key=newest[1] if newest else None,
        event_id=newest[0] if newest else None,
    )


def read_setup(connection: Any, *, tenant_id: UUID, person_id: UUID) -> Setup:
    rows = connection.execute(
        select(AuditEvent.id, AuditEvent.payload, AuditEvent.occurred_at)
        .where(
            AuditEvent.tenant_id == tenant_id,
            AuditEvent.resource_type == RESOURCE_TYPE,
            AuditEvent.resource_id == str(person_id),
        )
        .order_by(AuditEvent.occurred_at.desc(), AuditEvent.sequence_no.desc())
        .limit(_READ_LIMIT)
    ).all()
    return _fold(list(rows))


async def setup(database: Any, tenant_id: UUID, person_id: UUID) -> Setup:
    def read(session: Any) -> Setup:
        return read_setup(session.connection(), tenant_id=tenant_id, person_id=person_id)

    result: Setup = await database.run_sync(read)
    return result


def devices_of(payloads: list[Any]) -> list[str]:
    """Installs that finished setup with their recordings working, newest first, once each.
    An install's newest finish decides: one that finished without recordings (no folder, a
    private Phone app, no recording found) is not done, so the app asks again (orchestrator,
    1 Nov 2026: a seller's phone finished with recordings=false was never asked again and
    sent no recording in a week)."""
    devices: list[str] = []
    seen: set[str] = set()
    for payload in payloads:
        if not isinstance(payload, dict) or payload.get("outcome") != "completed":
            continue
        device = _text(payload.get("device"), 80)
        if not device or device in seen:
            continue
        seen.add(device)
        if payload.get("recordings") is True:
            devices.append(device)
    return devices


async def finished_devices(database: Any, person_id: UUID) -> list[str]:
    """The installs this person finished setup on, in any workspace. A phone's own steps
    (recordings folder, battery, uploads) belong to the phone, not to a workspace: a
    workspace switch asks only for that workspace's consent (persona QA ph2-15, 1 Nov
    2026: switching ran the whole setup again, and after every restart)."""
    payloads = (
        await database.scalars(
            select(AuditEvent.payload)
            .where(
                AuditEvent.resource_type == RESOURCE_TYPE,
                AuditEvent.resource_id == str(person_id),
            )
            .order_by(AuditEvent.occurred_at.desc(), AuditEvent.sequence_no.desc())
            .limit(_READ_LIMIT)
        )
    ).all()
    return devices_of(list(payloads))


async def team(database: Any, tenant_id: UUID, people: list[UUID]) -> dict[UUID, Setup]:
    """Everyone's setup in one read (Team), for the members asked about."""
    wanted = {str(person) for person in people}
    if not wanted:
        return {}
    rows = (
        await database.execute(
            select(
                AuditEvent.id,
                AuditEvent.payload,
                AuditEvent.occurred_at,
                AuditEvent.resource_id,
            )
            .where(
                AuditEvent.tenant_id == tenant_id,
                AuditEvent.resource_type == RESOURCE_TYPE,
                AuditEvent.resource_id.in_(wanted),
            )
            .order_by(AuditEvent.occurred_at.desc(), AuditEvent.sequence_no.desc())
        )
    ).all()
    grouped: dict[str, list[Any]] = {}
    for row in rows:
        grouped.setdefault(str(row.resource_id), []).append(row)
    return {person: _fold(grouped.get(str(person), [])[:_READ_LIMIT]) for person in people}


def required_for(role: str, *, calls_leads: bool) -> bool:
    """Whether the setup is required before Home, Leads and Calls: always for a seller
    (manager or member); for an owner or admin only when they call leads themselves."""
    if role in SELLER_ROLES:
        return True
    return role in REQUIRED_ROLES and calls_leads


async def calls_leads(database: Any, tenant_id: UUID, person_id: UUID, now: datetime) -> bool:
    """This person logged a lead call here within CALLER_WITHIN (one bounded read)."""
    from ac_platform.lead_desk.models import LeadEvent  # lead_desk imports call_ai

    found = await database.scalar(
        select(LeadEvent.id)
        .where(
            LeadEvent.tenant_id == tenant_id,
            LeadEvent.kind == "call",
            LeadEvent.actor_person_id == person_id,
            LeadEvent.created_at >= now - CALLER_WITHIN,
        )
        .limit(1)
    )
    return found is not None


def last_no(found: Setup, consent: str, consent_since: datetime | None) -> datetime | None:
    """When the seller last said no: at the disclosure, or by turning the consent off."""
    turned_off = consent_since if consent == "off" else None
    moments = [moment for moment in (found.declined_at, turned_off) if moment is not None]
    return max(moments) if moments else None


def ask_again_at(no: datetime | None) -> datetime | None:
    return no + ASK_AGAIN_AFTER if no is not None else None


def team_state(found: Setup, consent: str, recording: dict[str, Any] | None = None) -> TeamState:
    """One line per seller on Team: set up, or why not. Set up means a phone that finished
    with its recordings working and, by its newest report, still records (``recording``,
    recording_state). One that finished without them, or reports recording off now, is
    "recording_off" (orchestrator, 1 Nov 2026, phone personas ph1-46: "Everyone is set up"
    and Ready beside a red "Call recording off")."""
    if consent == "on":
        if not found.phones:
            return "phone_pending"
        working = any(phone.recordings for phone in found.phones)
        off = recording is not None and recording.get("state") == "off"
        return "set_up" if working and not off else "recording_off"
    if consent == "off":
        return "turned_off"
    if found.declined_at is not None:
        return "declined"
    # Agreed and finished once, then the words or the upload terms changed.
    return "consent_changed" if found.phones else "not_started"


def phone_payload(phone: dict[str, Any]) -> dict[str, Any]:
    """What a finished phone keeps: its install id, model and app version, and what it
    found. Refused without an install id."""
    device = _text(phone.get("device"), 80)
    if not device:
        raise SetupError(422, "Open Sales XRay on your phone to finish setting it up.")
    return {
        "device": device,
        "model": _text(phone.get("model"), 80),
        "family": _text(phone.get("family"), 20),
        "app_version": _text(phone.get("app_version"), 40),
        "recordings": phone.get("recordings") is True,
        "background": phone.get("background") is True,
        "uploads": phone.get("uploads") is True,
    }


async def record(
    database: Any,
    *,
    tenant_id: UUID,
    person_id: UUID,
    session_id: UUID | None,
    outcome: Outcome,
    phone: dict[str, Any] | None = None,
    idempotency_key: str | None = None,
    now: datetime,
) -> UUID:
    """Append a finished phone or a no. The same idempotency key again (a double tap)
    appends nothing."""
    if idempotency_key:
        found = await setup(database, tenant_id, person_id)
        if found.event_id is not None and found.key == idempotency_key:
            return found.event_id
    payload: dict[str, Any] = {"outcome": outcome}
    if idempotency_key:
        payload["idempotency_key"] = idempotency_key
    if outcome == "completed":
        payload |= phone_payload(phone or {})
    event = await AuditRepository(database).append(
        tenant_id=tenant_id,
        actor_person_id=person_id,
        session_id=session_id,
        action=ACTION,
        resource_type=RESOURCE_TYPE,
        resource_id=str(person_id),
        payload=payload,
        reason=(
            "Finished call capture setup on a phone."
            if outcome == "completed"
            else "Said no to call capture for now."
        ),
        now=now,
    )
    return UUID(str(event.id))
