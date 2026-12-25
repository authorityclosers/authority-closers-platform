"""Who never becomes a lead by writing to the workspace's WhatsApp number (sx-wa-inbound-ignore).

A connected number files every new 1:1 sender as a lead (``inbox.lead_for``). Team
members, partners and test phones write to it too, so before a sender becomes a NEW lead
we skip them when their number is:

1. the profile phone (``Person.whatsapp_number``) of an active member of the same
   workspace ("team"); or
2. on the workspace's "Not leads" list ("list"), kept in its lead-desk settings
   (``lead_desk_settings.config["whatsapp_not_leads"]``, no migration) and edited by
   owners and admins in Settings → WhatsApp.

A skipped sender's messages are still kept in the WhatsApp inbox, on a thread marked as
team/partner and linked to no lead, so nothing is lost. With no lead there is no
allocation, no push, no automatic first reply, no after-hours reply and no Meta
conversion event.

The explicit list also applies when the phone belongs to an existing lead. New
messages go to Team & partners and the lead keeps its linked history.

Numbers are compared the way the inbox files them: ``+`` and WhatsApp's digits
(``cloud.e164(wa_id)``). A number typed on the list, or a member's profile phone, is
normalised with the workspace's default country (``capture.normalise_phone``).
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any, Final, Literal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.audit.service import AuditRepository
from ac_platform.identity.models import Person
from ac_platform.lead_desk.capture import normalise_phone
from ac_platform.lead_desk.models import LeadDeskSettings
from ac_platform.lead_desk.store import DEFAULT_SETTINGS, DeskError, LeadDesk, person_name
from ac_platform.lead_desk.whatsapp import cloud
from ac_platform.tenancy.models import Membership
from ac_platform.tenancy.roles import can

KEY: Final = "whatsapp_not_leads"
MOST: Final = 200
LABEL_MAX: Final = 60
ACTION: Final = "lead_desk.whatsapp.not_leads_changed"

Why = Literal["team", "list"]


@dataclass(frozen=True, slots=True)
class Skip:
    """Why a sender is not filed as a lead, and the name the inbox shows for them."""

    why: Why
    label: str | None = None


@dataclass(frozen=True, slots=True)
class NotLeads:
    revision: int
    entries: list[dict[str, str | None]]
    team: int  # members' profile phones, never leads either
    can_edit: bool


def country_of(config: Mapping[str, Any] | None) -> str:
    value = (config or {}).get("default_country") or DEFAULT_SETTINGS["default_country"]
    return str(value)


def phone_key(raw: object, country: str) -> str | None:
    """A number as the inbox files a sender: ``+`` and WhatsApp's 6-20 digits."""
    found = normalise_phone(raw, default_country=country)
    wa = cloud.wa_id(found) if found else None
    return cloud.e164(wa) if wa else None


def _stored(config: Mapping[str, Any] | None) -> dict[str, Any]:
    raw = (config or {}).get(KEY)
    if isinstance(raw, list):  # a bare list of entries is read too
        return {"entries": raw, "revision": 0}
    return dict(raw) if isinstance(raw, Mapping) else {}


def revision_of(config: Mapping[str, Any] | None) -> int:
    value = _stored(config).get("revision")
    return value if type(value) is int and value >= 0 else 0


def entries(config: Mapping[str, Any] | None) -> list[dict[str, str | None]]:
    """The saved list, as saved (already normalised); anything malformed is left out."""
    out: list[dict[str, str | None]] = []
    seen: set[str] = set()
    for item in _stored(config).get("entries") or []:
        if not isinstance(item, Mapping):
            continue
        number = item.get("number")
        if not isinstance(number, str) or not number.startswith("+") or number in seen:
            continue
        if cloud.wa_id(number) is None:
            continue
        label = item.get("label")
        seen.add(number)
        out.append({"number": number, "label": label if isinstance(label, str) else None})
    return out[:MOST]


def clean(values: Iterable[Mapping[str, Any]], country: str) -> list[dict[str, str | None]]:
    """A list an owner or admin typed: each number normalised (the same way the inbox files
    a sender), repeats dropped (the first label kept), at most ``MOST``."""
    out: list[dict[str, str | None]] = []
    seen: set[str] = set()
    for value in values:
        raw = str(value.get("number") or "").strip()
        if not raw:
            continue
        number = phone_key(raw, country)
        if number is None:
            raise DeskError(422, "Use full phone numbers, e.g. +91 98765 43210.")
        if number in seen:
            continue
        seen.add(number)
        label = " ".join(str(value.get("label") or "").split())[:LABEL_MAX] or None
        out.append({"number": number, "label": label})
    if len(out) > MOST:
        raise DeskError(422, f"Up to {MOST} numbers on Not leads.")
    return out


async def _config(db: AsyncSession, tenant_id: UUID) -> dict[str, Any]:
    row = await db.get(LeadDeskSettings, tenant_id)
    return dict(row.config or {}) if row is not None else {}


async def country(db: AsyncSession, tenant_id: UUID) -> str:
    """The workspace's country, for a number written without its code."""
    return country_of(await _config(db, tenant_id))


async def team_phones(db: AsyncSession, tenant_id: UUID, country: str) -> dict[str, str]:
    """Every active member's profile phone (normalised) and their name."""
    rows = (
        await db.execute(
            select(Person)
            .join(Membership, Membership.person_id == Person.id)
            .where(
                Membership.tenant_id == tenant_id,
                Membership.status == "active",
                Membership.ended_at.is_(None),
                Person.whatsapp_number.is_not(None),
            )
        )
    ).scalars()
    found: dict[str, str] = {}
    for person in rows:
        number = phone_key(person.whatsapp_number, country)
        if number:
            found.setdefault(number, person_name(person))
    return found


async def ignored(db: AsyncSession, tenant_id: UUID) -> dict[str, Skip]:
    """Numbers excluded by the workspace. An explicit list entry takes precedence."""
    config = await _config(db, tenant_id)
    out: dict[str, Skip] = {
        str(item["number"]): Skip("list", item.get("label")) for item in entries(config)
    }
    for number, name in (await team_phones(db, tenant_id, country_of(config))).items():
        out.setdefault(number, Skip("team", name))
    return out


async def listed(db: AsyncSession, tenant_id: UUID, phone: str) -> bool:
    return phone in await listed_numbers(db, tenant_id)


async def listed_numbers(db: AsyncSession, tenant_id: UUID) -> set[str]:
    """The workspace's Not leads list, as ``+`` and digits."""
    return {str(item["number"]) for item in entries(await _config(db, tenant_id))}


async def skip_for(db: AsyncSession, tenant_id: UUID, phone: str) -> Skip | None:
    """Why this sender (``+`` and digits, as ``inbox.lead_for`` has it) is not a new lead,
    or None to file them as usual."""
    return (await ignored(db, tenant_id)).get(phone)


# ----- Settings → WhatsApp: the list (owners and admins) ------------------------------------


def _require_admin(desk: LeadDesk) -> None:
    if not can(desk.viewer.role, "org.manage"):
        raise DeskError(403, "Only owners and admins see and change the Not leads list.")


async def view(desk: LeadDesk) -> NotLeads:
    _require_admin(desk)
    config = await _config(desk.db, desk.tenant_id)
    team = await team_phones(desk.db, desk.tenant_id, country_of(config))
    return NotLeads(
        revision=revision_of(config), entries=entries(config), team=len(team), can_edit=True
    )


async def take_off(desk: LeadDesk, phone: str, command_id: UUID) -> str | None:
    """One number off the list, as somebody said in its chat that they are a lead. Returns the
    name the list had for it."""
    _require_admin(desk)
    row = await desk.db.get(LeadDeskSettings, desk.tenant_id, with_for_update=True)
    config = dict(row.config or {}) if row is not None else {}
    found = next((item for item in entries(config) if item["number"] == phone), None)
    if found is None:
        return None
    await save(
        desk,
        [item for item in entries(config) if item is not found and item["number"] != phone],
        expected_revision=revision_of(config),
        command_id=command_id,
    )
    return found.get("label")


async def save(
    desk: LeadDesk,
    values: Iterable[Mapping[str, Any]],
    *,
    expected_revision: int,
    command_id: UUID,
) -> NotLeads:
    """Replace the list. ``expected_revision`` is the one the page read (409 when someone
    saved since); the same ``command_id`` again is the same save (a retry) and changes
    nothing. The settings row's own revision stays: this is its own part of the settings,
    like the SLA and the send controls."""
    _require_admin(desk)
    row = await desk.db.get(LeadDeskSettings, desk.tenant_id, with_for_update=True)
    config = dict(row.config or {}) if row is not None else {}
    wanted = clean(values, country_of(config))
    stored = _stored(config)
    current = revision_of(config)
    if stored.get("command_id") == str(command_id):
        if stored.get("entries") != wanted:
            raise DeskError(409, "That save request was already used. Reload and try again.")
        return await view(desk)
    if current != expected_revision:
        raise DeskError(409, "Someone changed the Not leads list. Reload and try again.")
    before = {str(item["number"]) for item in entries(config)}
    after = {str(item["number"]) for item in wanted}
    if row is None:
        row = LeadDeskSettings(
            tenant_id=desk.tenant_id,
            revision=1,
            config={},
            updated_by_person_id=None,
            updated_at=desk.now,
        )
        desk.db.add(row)
    row.config = {
        **(row.config or {}),
        KEY: {
            "entries": wanted,
            "revision": current + 1,
            "command_id": str(command_id),
            "changed_by": str(desk.viewer.person_id),
            "changed_at": desk.now.isoformat(),
        },
    }
    await desk.db.flush()
    # Counts only: the numbers are people's contact details and stay in the settings.
    await AuditRepository(desk.db).append(
        tenant_id=desk.tenant_id,
        actor_person_id=desk.viewer.person_id,
        session_id=desk.viewer.session_id,
        action=ACTION,
        resource_type="lead_desk_settings",
        resource_id=str(desk.tenant_id),
        payload={
            "revision": current + 1,
            "count": len(wanted),
            "added": len(after - before),
            "removed": len(before - after),
            "command_id": str(command_id),
        },
        request_id=str(command_id),
        now=desk.now,
    )
    await desk.db.flush()
    return await view(desk)
