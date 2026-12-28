"""Persisted number policy and the last boundary before a Cloud message leaves.

Rollout is explicit: AC_WHATSAPP_DISPATCH_POLICY_ON=1 enables the new ladder.
The emergency stop applies even before rollout. A shared stop file lets operators
stop running workers without waiting for a process restart or queued job refresh.
"""

from __future__ import annotations

import os
import re
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any, Final
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.audit.service import AuditRepository
from ac_platform.lead_desk.company_marks import is_open
from ac_platform.lead_desk.models import LeadWhatsAppNumber
from ac_platform.lead_desk.store import DeskError, LeadDesk
from ac_platform.lead_desk.whatsapp import cloud

MODES = frozenset({"MANUAL_ONLY", "DRY_RUN", "ALLOWLIST_ONLY", "LIVE"})
E164 = re.compile(r"\+[1-9][0-9]{7,14}")
KEY = "dispatch_policy"
REASONS = frozenset({"test", "rollout", "incident", "review"})
# What a held-back message keeps as its error (``reach.cause`` reads it back).
STOPPED = "WhatsApp sends are stopped. Ask an admin before trying again."
UNCLEAR = "Sends are paused. Ask an admin to check the send controls."
TEST_ONLY = "Test only: no WhatsApp message was sent."
PAUSED = "Sends are paused for this number. Check its send controls."
PEOPLE_ONLY = "This number allows replies by people only."
TEST_PHONES = "This number can send only to its saved test numbers."


def enabled() -> bool:
    # Unknown settings show controls as enforced, but check() refuses all sends.
    return os.environ.get("AC_WHATSAPP_DISPATCH_POLICY_ON", "0") != "0"


def stopped() -> bool:
    if os.environ.get("AC_WHATSAPP_SEND_STOP", "0") != "0":
        return True
    try:
        Path(os.environ.get("AC_WHATSAPP_STOP_FILE", "/run/ac/whatsapp-stop")).stat()
    except FileNotFoundError:
        return False
    except OSError:
        return True
    return True


def policy(config: Mapping[str, Any] | None) -> dict[str, Any]:
    raw = (config or {}).get(KEY)
    raw = raw if isinstance(raw, dict) else {}
    return {
        "mode": raw.get("mode")
        if isinstance(raw.get("mode"), str) and raw.get("mode") in MODES
        else None,
        "allowlist": raw.get("allowlist") if isinstance(raw.get("allowlist"), list) else [],
        "paused": raw.get("paused") is not False,
        "revision": raw.get("revision")
        if type(raw.get("revision")) is int and raw["revision"] >= 0
        else 0,
    }


def validate_allowlist(values: Sequence[str]) -> list[str]:
    if len(values) > 100 or any(not E164.fullmatch(value) for value in values):
        raise DeskError(422, "Use full phone numbers with + and the country code.")
    return sorted(set(values))


def check(config: Mapping[str, Any] | None, *, to: str, automatic: bool) -> None:
    if stopped():
        raise cloud.WhatsAppError(STOPPED)
    if not enabled():
        return
    if os.environ.get("AC_WHATSAPP_DISPATCH_POLICY_ON") != "1":
        raise cloud.WhatsAppError(UNCLEAR)
    current = policy(config)
    if current["mode"] == "DRY_RUN":
        raise cloud.WhatsAppError(TEST_ONLY)
    if current["paused"] or current["mode"] is None:
        raise cloud.WhatsAppError(PAUSED)
    if current["mode"] == "MANUAL_ONLY" and automatic:
        raise cloud.WhatsAppError(PEOPLE_ONLY)
    if current["mode"] == "ALLOWLIST_ONLY":
        target = f"+{to}"
        # Validate persisted entries as well: malformed or old suffix lists never match.
        entries = current["allowlist"]
        if not E164.fullmatch(target) or target not in {
            value for value in entries if isinstance(value, str) and E164.fullmatch(value)
        }:
            raise cloud.WhatsAppError(TEST_PHONES)


CLOSED_WORDS: Final = "This organisation is closed: nothing goes out in its name."


async def guard(
    db: AsyncSession,
    *,
    tenant_id: UUID,
    number_id: UUID,
    to: str,
    automatic: bool,
    message_id: UUID | None = None,
) -> None:
    """The last check before Meta is asked. ``message_id``: the stored message; under a monthly
    limit only one that has its place in the month leaves (budget.place)."""
    from ac_platform.lead_desk.whatsapp import budget

    # Read scalar columns to bypass the ORM identity map. Jobs may have loaded the
    # number before an admin paused it. Do not hold a row lock over network I/O.
    found = (
        await db.execute(
            select(LeadWhatsAppNumber.config, LeadWhatsAppNumber.status).where(
                LeadWhatsAppNumber.id == number_id,
                LeadWhatsAppNumber.tenant_id == tenant_id,
            )
        )
    ).one_or_none()
    if found is None or found.status != "active":
        raise cloud.WhatsAppError("This WhatsApp number is no longer connected here.")
    if not await is_open(db, tenant_id):
        raise cloud.WhatsAppError(CLOSED_WORDS)
    check(found.config, to=to, automatic=automatic)
    budget.check(db, found.config, message_id)


async def change(
    desk: LeadDesk,
    number_id: UUID,
    *,
    mode: str,
    allowlist: Sequence[str],
    paused: bool,
    revision: int,
    command_id: UUID,
    reason: str,
    confirm_live: bool = False,
) -> LeadWhatsAppNumber:
    desk._require_manager()
    if mode not in MODES or reason not in REASONS:
        raise DeskError(422, "Pick a send mode and a reason.")
    entries = validate_allowlist(allowlist)
    if mode == "ALLOWLIST_ONLY" and not entries:
        raise DeskError(422, "Add at least one full test phone number.")
    if mode == "LIVE" and not paused and not confirm_live:
        raise DeskError(422, "Confirm that you want to allow live sends.")
    row = await desk.db.scalar(
        select(LeadWhatsAppNumber)
        .where(
            LeadWhatsAppNumber.id == number_id,
            LeadWhatsAppNumber.tenant_id == desk.tenant_id,
            LeadWhatsAppNumber.status == "active",
        )
        # NO KEY UPDATE serializes policy writers without waiting for the KEY
        # SHARE lock held by a message's number FK during upload/bulk dispatch.
        .with_for_update(key_share=True)
        .execution_options(populate_existing=True)
    )
    if row is None:
        raise DeskError(404, "That WhatsApp number isn't connected here.")
    raw = dict(row.config or {})
    previous = policy(raw)
    stored = raw.get(KEY)
    stored = stored if isinstance(stored, dict) else {}
    intent = {"mode": mode, "allowlist": entries, "paused": paused, "reason": reason}
    if stored.get("command_id") == str(command_id):
        if stored.get("intent") != intent:
            raise DeskError(409, "That save request was already used. Refresh and try again.")
        return row
    if previous["revision"] != revision:
        raise DeskError(409, "These controls changed. Refresh before saving.")
    raw[KEY] = {
        **intent,
        "revision": revision + 1,
        "command_id": str(command_id),
        "intent": intent,
        "changed_by": str(desk.viewer.person_id),
        "changed_at": desk.now.isoformat(),
    }
    row.config = raw
    row.updated_at = desk.now
    await AuditRepository(desk.db).append(
        tenant_id=desk.tenant_id,
        actor_person_id=desk.viewer.person_id,
        session_id=desk.viewer.session_id,
        action="whatsapp.dispatch_policy.changed",
        resource_type="whatsapp_number",
        resource_id=row.id,
        payload={
            "before_mode": previous["mode"],
            "mode": mode,
            "paused": paused,
            "revision": revision + 1,
            "test_numbers": len(entries),
            "command_id": str(command_id),
            "enforced": enabled(),
        },
        reason=reason,
        now=desk.now,
    )
    await desk.db.flush()
    return row
