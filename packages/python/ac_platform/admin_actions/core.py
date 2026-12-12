"""One definition per admin action (owner, 10 Dec 2026: "every Sales X-Ray feature gets an
admin-level way to do it: superadmin CLI, MCP and API; org admins the same for their own org").

An :class:`Action` is defined once here, with a typed input (a strict pydantic model), the
callers who may run it, whether it changes data, and a handler that reads the state before,
makes the change through the app's own service and reads the state after. The runner
(``runner.py``) is the only way an action runs; it is exposed three ways:

- REST: ``/v1/platform/actions`` (superadmin / platform operator, Admin host, session or staff
  key) and ``/v1/api/admin/actions`` (an organisation's own API key, its organisation only);
- MCP: ``ac-admin mcp`` (superadmin, one tool per action, generated from the catalog) and the
  Sales X-Ray MCP (``admin_*`` tools for an organisation's key);
- CLI: ``ac-admin action ...`` and ``sx admin ...``.

Every run is a dry run unless ``apply`` is set: the handler runs inside a savepoint that is
rolled back, so the caller sees the exact before/after. An applied write appends one audit
event (``admin_action.applied``) naming who, which channel, the input, before, after and the
undo; ``admin.undo`` replays that undo through the same runner.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, ClassVar, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict
from sqlalchemy.ext.asyncio import AsyncSession

Tier = Literal["superadmin", "operator", "org_admin"]
Channel = Literal["api", "mcp", "cli", "web"]
TIERS: tuple[Tier, ...] = ("superadmin", "operator", "org_admin")
# Superadmin may do everything an operator may; an operator everything an org admin may (for
# any organisation). An action lists the lowest tier that may run it.
_RANK = {"org_admin": 0, "operator": 1, "superadmin": 2}


class ActionError(Exception):
    """A refusal the caller can act on: ``status`` is the HTTP status, ``code`` a stable word."""

    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


class Input(BaseModel):
    """Every action's input: strict, no unknown fields."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class TenantInput(Input):
    """An action on one organisation. An organisation's key may leave it out (its own is used)
    and may not name another. Platform callers must name it unless ``TENANT_OPTIONAL``."""

    TENANT_OPTIONAL: ClassVar[bool] = False
    tenant_id: UUID | None = None


@dataclass(frozen=True)
class Caller:
    """Who runs an action, already authenticated by the channel."""

    person_id: UUID
    tier: Tier
    channel: Channel
    # An organisation's key reaches only its own organisation.
    tenant_id: UUID | None = None
    # The key's prefix (never the key), for the audit row.
    key_prefix: str | None = None
    # A session id when there is one (audit rows carry it).
    session_id: UUID | None = None
    # An org key held by its organisation's owner (some changes are the owner's alone).
    is_owner: bool = False
    # An organisation key's scopes (org_admin only; platform tiers are checked by capability).
    scopes: frozenset[str] = frozenset()

    def at_least(self, tier: Tier) -> bool:
        return _RANK[self.tier] >= _RANK[tier]


@dataclass
class Ctx:
    """What a handler gets: the database session, the caller, the target organisation (when the
    action takes one), the settings, whether this run will be kept, and a stable command id the
    app's services use for replay."""

    db: AsyncSession
    caller: Caller
    tenant_id: UUID | None
    settings: Any
    apply: bool
    command_id: UUID
    reason: str
    # The application's state (media runtimes and the like), when the channel has one.
    state: Any = None

    @property
    def operator_reference(self) -> str | None:
        """Platform callers act as operators (OrganisationService needs no membership for them);
        an organisation's key acts as its own person, checked as in the app."""
        if self.caller.tier == "org_admin":
            return None
        return f"admin-action:{self.reason}"[:200]


@dataclass
class Outcome:
    before: Any = None
    after: Any = None
    summary: str = ""
    # The action and input that put ``before`` back; None when there is nothing to undo or the
    # change cannot be undone (then ``undo_note`` says why).
    undo: dict[str, Any] | None = None
    undo_note: str = ""
    changed: bool = True
    # How many rows the change touched (a bulk action over BULK_SNAPSHOT_ABOVE needs a
    # production snapshot reference before it applies).
    rows: int = 0


Handler = Callable[[Ctx, Any], Awaitable[Outcome]]


@dataclass(frozen=True)
class Action:
    name: str
    area: str
    title: str
    input: type[Input]
    handler: Handler
    writes: bool
    # The lowest tier that may run it (see _RANK).
    tier: Tier
    # The scope an organisation's API key needs (org_admin tier only); "*" = any key scope
    # (the inner action's own scope is checked again, e.g. for admin.undo).
    org_scope: str | None = None
    # Removes or ends something, or touches many rows: production needs a snapshot reference
    # before ``bulk`` actions apply; every destructive run records its full before-state.
    destructive: bool = False
    bulk: bool = False
    # Staging and production need a snapshot reference before it applies, whatever the
    # number of rows (people.merge, 12 Dec 2026).
    snapshot_always: bool = False
    # Reads of another person's view are audited like writes.
    audit_reads: bool = False
    example: dict[str, Any] = field(default_factory=dict)
    notes: str = ""
    # The rows of docs/ops/admin-coverage.json this action closes (scripts/admin-coverage.py).
    covers: tuple[str, ...] = ()

    @property
    def takes_tenant(self) -> bool:
        return issubclass(self.input, TenantInput)

    def describe(self) -> dict[str, Any]:
        schema = self.input.model_json_schema()
        return {
            "name": self.name,
            "area": self.area,
            "title": self.title,
            "writes": self.writes,
            "tier": self.tier,
            "org_scope": self.org_scope,
            "destructive": self.destructive,
            "bulk": self.bulk,
            "snapshot_always": self.snapshot_always,
            "input_schema": schema,
            "example": self.example,
            "notes": self.notes,
            "covers": list(self.covers),
        }


REGISTRY: dict[str, Action] = {}


def action(
    name: str,
    *,
    area: str,
    title: str,
    input: type[Input],
    writes: bool,
    tier: Tier,
    org_scope: str | None = None,
    destructive: bool = False,
    bulk: bool = False,
    snapshot_always: bool = False,
    audit_reads: bool = False,
    example: dict[str, Any] | None = None,
    notes: str = "",
    covers: tuple[str, ...] = (),
) -> Callable[[Handler], Handler]:
    """Register a handler as an action. Names are ``area.verb_object``."""

    def register(handler: Handler) -> Handler:
        if name in REGISTRY:
            raise RuntimeError(f"admin action {name} is defined twice")
        if tier == "org_admin" and org_scope is None:
            raise RuntimeError(f"admin action {name} reaches org keys without a scope")
        REGISTRY[name] = Action(
            name=name,
            area=area,
            title=title,
            input=input,
            handler=handler,
            writes=writes,
            tier=tier,
            org_scope=org_scope,
            destructive=destructive,
            bulk=bulk,
            snapshot_always=snapshot_always,
            audit_reads=audit_reads,
            example=example or {},
            notes=notes,
            covers=covers,
        )
        return handler

    return register


def mask_email(email: str | None) -> str | None:
    if not email or "@" not in email:
        return email
    return f"{email[:1]}***@{email.rsplit('@', 1)[-1]}"
