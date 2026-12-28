"""The connection to a company's own Razorpay account.

Both secrets are sealed like every other key a company pastes (``integrations.sealed``): the key
secret, and the secret that signs Razorpay's messages, which we make. The settings keep only
their names, the public key id and who connected it when. Each is said once, when it is made or
typed, and never again: who lost the second makes a new one. Disconnecting puts the key away;
the messages of links that are still out keep coming in, so a late payment is never missed.

At Razorpay a test account and a live one each have their own webhooks. So keys of the other
kind begin with a new address and secret, to be added there; the addresses from before stay
open for the links that were made with them."""

from __future__ import annotations

import re
import secrets
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Final
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.integrations import sealed
from ac_platform.integrations.models import IntegrationSecret
from ac_platform.lead_desk.contracts import Command, Model
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.products import wants
from ac_platform.lead_desk.store import LeadDesk
from ac_platform.tenancy.roles import can

KEY: Final = wants.PAY
META: Final = {"for": "razorpay"}
_KEY_ID: Final = re.compile(r"^rzp_(test|live)_[A-Za-z0-9]{8,40}$")
NOT_HERE: Final = "Razorpay can't be connected on this server yet."
FIRST: Final = "Connect Razorpay first."
MOST_OLD: Final = 6  # addresses of the other kind of keys that stay open


class Connect(Command):
    """No limits here: ``checked`` refuses in its own words, which never hold the key."""

    key_id: str
    key_secret: str


class Account(Model):
    connected: bool
    # An owner or an admin.
    can_change: bool
    # Whether this server can keep keys at all.
    ready: bool
    key: str | None = None
    test: bool = False
    since: datetime | None = None
    by_name: str | None = None
    # Where Razorpay sends its messages, and which.
    webhook: str | None = None
    events: tuple[str, ...] = ()
    heard_at: datetime | None = None


@dataclass(frozen=True, slots=True)
class Keys:
    key_id: str
    secret: str
    test: bool


def read(config: Mapping[str, Any]) -> dict[str, Any]:
    raw = config.get(KEY)
    return dict(raw) if isinstance(raw, Mapping) else {}


def checked(command: Connect) -> Keys:
    """The keys as Razorpay writes them; two that can't be right are refused before it is
    asked."""
    key_id, secret = command.key_id.strip(), command.key_secret.strip()
    found = _KEY_ID.fullmatch(key_id)
    if found is None:
        raise DeskError(422, "The key ID starts with rzp_live_ or rzp_test_. Copy it again.")
    if not re.fullmatch(r"[!-~]{8,200}", secret):
        raise DeskError(422, "That isn't a key secret. Copy it again.")
    return Keys(key_id, secret, found.group(1) == "test")


def may_change(desk: LeadDesk) -> None:
    if not can(desk.viewer.role, "org.manage"):
        raise DeskError(403, "Ask an owner or an admin to connect Razorpay.")


def _seal_key() -> sealed.SealKey:
    key = sealed.load_key()
    if key is None:
        raise DeskError(409, NOT_HERE)
    return key


async def _seal(desk: LeadDesk, purpose: str, value: str) -> str:
    key = _seal_key()
    secret_id = await desk.db.run_sync(
        lambda sync: sealed.create(
            sync.connection(),
            key,
            tenant_id=desk.tenant_id,
            purpose=purpose,
            value=value,
            person_id=desk.viewer.person_id,
            meta=dict(META),
            now=desk.now,
        )
    )
    return sealed.ref_for(secret_id)


async def _retire(desk: LeadDesk, ref: Any) -> None:
    found = sealed.id_from_ref(str(ref) if ref else None)
    if found is not None:
        by = f"settings:person:{desk.viewer.person_id}"
        await desk.db.run_sync(
            lambda sync: sealed.retire(sync.connection(), found, by=by, now=desk.now)
        )


async def _value(db: AsyncSession, tenant_id: UUID, ref: Any) -> str | None:
    if not ref:
        return None
    found = await db.run_sync(
        lambda sync: sealed.resolve(sync.connection(), str(ref), tenant_id=tenant_id)
    )
    return found.decode() if found is not None else None


async def keys(desk: LeadDesk) -> Keys:
    """The keys of a connected company."""
    _, config = await desk.settings()
    mine = read(config)
    if not wants.connected(config):
        raise DeskError(409, FIRST)
    secret = await _value(desk.db, desk.tenant_id, mine.get("secret"))
    if secret is None:
        raise DeskError(409, "Razorpay's keys can't be read here. Connect it again.")
    return Keys(str(mine.get("key_id") or ""), secret, mine.get("test") is True)


def _refs(value: Any) -> list[str]:
    """Kept addresses, the newest first."""
    listed = value if isinstance(value, list) else [value]
    return [str(one) for one in listed if one]


def hook_id(config: Mapping[str, Any]) -> UUID | None:
    """The address Razorpay is told now."""
    return sealed.id_from_ref(str(read(config).get("hook") or ""))


async def connect(desk: LeadDesk, found: Keys) -> str | None:
    """Keeps keys that Razorpay accepted. Says the secret of its messages the first time, and
    when test keys give way to live ones or the other way round; with new keys of the same kind
    the address and its secret stay, so nothing has to be set up again there."""
    may_change(desk)
    row = await desk.settings_for_edit()
    mine = read(row.config or {})
    fresh = None
    hook, before, other = (
        mine.get("hook"),
        _refs(mine.get("hook_before")),
        _refs(mine.get("hook_other")),
    )
    if hook and (mine.get("test") is True) is not found.test:
        before, other, hook = other, [str(hook), *before], None
        for old in other[MOST_OLD:]:
            await _retire(desk, old)
        other = other[:MOST_OLD]
    if not hook or await _value(desk.db, desk.tenant_id, hook) is None:
        fresh = secrets.token_urlsafe(24)
        hook = await _seal(desk, "webhook_signing", fresh)
    secret = await _seal(desk, "partner_key", found.secret)
    await _retire(desk, mine.get("secret"))
    row.config = {
        **(row.config or {}),
        KEY: {
            "key_id": found.key_id,
            "secret": secret,
            "hook": hook,
            **({"hook_before": before} if before else {}),
            **({"hook_other": other} if other else {}),
            "test": found.test,
            "since": desk.now.isoformat(),
            "by": str(desk.viewer.person_id),
            "by_name": desk.viewer.name,
        },
    }
    row.updated_at = desk.now
    await desk.db.flush()
    return fresh


async def disconnect(desk: LeadDesk) -> None:
    may_change(desk)
    row = await desk.settings_for_edit()
    mine = read(row.config or {})
    if not mine:
        return
    await _retire(desk, mine.get("secret"))
    mine.pop("secret", None)
    row.config = {**(row.config or {}), KEY: {**mine, "off": True}}
    row.updated_at = desk.now
    await desk.db.flush()


async def new_hook(desk: LeadDesk) -> str:
    """A new address with a new secret, for who lost the one before. The old address works on
    until Razorpay is heard at the new one."""
    may_change(desk)
    row = await desk.settings_for_edit()
    mine = read(row.config or {})
    if not wants.connected(row.config or {}):
        raise DeskError(409, FIRST)
    fresh = secrets.token_urlsafe(24)
    hook = await _seal(desk, "webhook_signing", fresh)
    # The one before stays; one from before that is put away.
    for old in _refs(mine.get("hook_before")):
        await _retire(desk, old)
    row.config = {
        **(row.config or {}),
        KEY: {**mine, "hook": hook, "hook_before": _refs(mine.get("hook"))},
    }
    row.updated_at = desk.now
    await desk.db.flush()
    return fresh


async def heard_at(desk: LeadDesk, at: UUID) -> None:
    """Razorpay writes to this address now: the one before it is put away."""
    _, config = await desk.settings()
    if not read(config).get("hook_before"):
        return
    row = await desk.settings_for_edit()
    mine = read(row.config or {})
    if mine.get("hook") != sealed.ref_for(at) or not mine.get("hook_before"):
        return
    for old in _refs(mine.pop("hook_before")):
        await _retire(desk, old)
    row.config = {**(row.config or {}), KEY: mine}
    await desk.db.flush()


async def by_hook(db: AsyncSession, hook_id: UUID) -> tuple[UUID, UUID, bytes] | None:
    """Whose messages come to this address: the company, who connected it, and the secret that
    signs them."""
    row = await db.get(IntegrationSecret, hook_id)
    if (
        row is None
        or row.purpose != "webhook_signing"
        or dict(row.meta or {}) != META
        or row.created_by_person_id is None
    ):
        return None
    value = await _value(db, row.tenant_id, sealed.ref_for(hook_id))
    return (row.tenant_id, row.created_by_person_id, value.encode()) if value else None


async def view(
    desk: LeadDesk, *, origin: str, heard_at: datetime | None, events: tuple[str, ...]
) -> Account:
    _, config = await desk.settings()
    mine = read(config)
    on = wants.connected(config)
    change = can(desk.viewer.role, "org.manage")
    hook = hook_id(config)
    key_id = str(mine.get("key_id") or "")
    return Account(
        connected=on,
        can_change=change,
        ready=sealed.load_key() is not None,
        key=f"{key_id[:9]}…{key_id[-4:]}" if on and key_id else None,
        test=on and mine.get("test") is True,
        since=mine.get("since") if on else None,
        by_name=str(mine.get("by_name") or "") or None if on else None,
        webhook=f"{origin}/v1/lead-desk/razorpay/{hook.hex}/webhook"
        if on and change and hook is not None
        else None,
        events=events if on and change else (),
        heard_at=heard_at,
    )
