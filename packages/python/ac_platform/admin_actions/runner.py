"""Run one admin action: permission, input, rate limit, dry run or apply, audit, undo.

Every channel (REST, MCP, CLI) calls :func:`run`; nothing else runs a handler.
"""

from __future__ import annotations

import hashlib
import re
import time
from collections import defaultdict
from typing import Any
from uuid import UUID, uuid5

from pydantic import Field, ValidationError
from sqlalchemy import select

from ac_platform.admin_actions.core import (
    REGISTRY,
    Action,
    ActionError,
    Caller,
    Ctx,
    Input,
    Outcome,
    TenantInput,
    action,
)
from ac_platform.audit.models import AuditEvent
from ac_platform.audit.service import append_audit_event
from ac_platform.tenancy.models import Organisation

APPLIED = "admin_action.applied"
READ = "admin_action.read"
_NAMESPACE = UUID("2b8f6f4e-7d0c-4a55-9a51-5d1f0c7e3a10")
# Writes and reads a caller may make in a minute (per person, per process; the HTTP layer's
# own per-key limits still apply in front of this).
WRITES_PER_MINUTE = 30
# A bulk change over this many rows needs a production snapshot reference first.
BULK_SNAPSHOT_ABOVE = 200
READS_PER_MINUTE = 120
# Never echoed back or kept in an audit row as given.
_SECRET_FIELD = re.compile(r"password|secret|token|api_key|private", re.I)
_BLOB_FIELD = re.compile(r"_base64$")
_SECRET_VALUE = re.compile(r"\b(?:sxk_(?:live|test)_|sxa_|ac_(?:live|stg|dev)_)[A-Za-z0-9_\-]{8,}")
_PROTECTED_MESSAGE = "This workspace is the platform's own and is changed only in Admin."


class _Bucket:
    def __init__(self) -> None:
        self._seen: dict[tuple[UUID, bool], list[float]] = defaultdict(list)

    def take(self, person_id: UUID, writes: bool) -> None:
        now = time.monotonic()
        limit = WRITES_PER_MINUTE if writes else READS_PER_MINUTE
        window = [t for t in self._seen[(person_id, writes)] if now - t < 60.0]
        if len(window) >= limit:
            raise ActionError(429, "rate_limited", "Too many admin actions; wait a minute.")
        window.append(now)
        self._seen[(person_id, writes)] = window

    def reset(self) -> None:
        self._seen.clear()


LIMITS = _Bucket()


def scrub(value: Any, *, key: str = "") -> Any:
    """Input or output made safe to print and to keep: secrets dropped, blobs summarised,
    key-shaped strings masked."""
    if key and _SECRET_FIELD.search(key):
        return "[redacted]"
    if key and _BLOB_FIELD.search(key) and isinstance(value, str):
        return {"sha256": hashlib.sha256(value.encode()).hexdigest()[:16], "chars": len(value)}
    if isinstance(value, dict):
        return {k: scrub(v, key=str(k)) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [scrub(v) for v in value]
    if isinstance(value, str):
        return _SECRET_VALUE.sub("[redacted]", value)
    if isinstance(value, UUID):
        return str(value)
    return value


def catalog(caller: Caller | None = None) -> list[dict[str, Any]]:
    """Every action this caller may run (all of them without a caller), with its schema."""
    rows = []
    for item in sorted(REGISTRY.values(), key=lambda a: a.name):
        if caller is not None and not _may(caller, item):
            continue
        rows.append(item.describe())
    return rows


def _may(caller: Caller, item: Action) -> bool:
    if not caller.at_least(item.tier):
        return False
    if caller.tier != "org_admin":
        return True
    if item.org_scope is None:
        return False
    return item.org_scope == "*" or item.org_scope in caller.scopes


def command_id(caller: Caller, name: str, request_id: str) -> UUID:
    return uuid5(_NAMESPACE, f"{caller.person_id}:{caller.tenant_id}:{name}:{request_id}")


async def _tenant(
    ctx_db: Any, caller: Caller, item: Action, data: Input, settings: Any
) -> UUID | None:
    if not isinstance(data, TenantInput):
        return caller.tenant_id if caller.tier == "org_admin" else None
    given = data.tenant_id
    if caller.tier == "org_admin":
        if given is not None and given != caller.tenant_id:
            raise ActionError(403, "other_organisation", "A key reaches only its own organisation.")
        return caller.tenant_id
    if given is None:
        if data.TENANT_OPTIONAL:
            return None
        raise ActionError(422, "tenant_id_required", f"{item.name} needs tenant_id.")
    protected = {
        getattr(settings, "operations_tenant_id", None),
        getattr(settings, "public_learner_tenant_id", None),
    }
    if given in protected:
        raise ActionError(403, "protected_workspace", _PROTECTED_MESSAGE)
    if await ctx_db.get(Organisation, given) is None:
        raise ActionError(404, "organisation_not_found", "Organisation not found.")
    return given


async def _prior(db: Any, request_id: str) -> AuditEvent | None:
    row: AuditEvent | None = await db.scalar(
        select(AuditEvent)
        .where(AuditEvent.action == APPLIED, AuditEvent.request_id == request_id)
        .limit(1)
    )
    return row


def _audit_tenant(tenant_id: UUID | None, caller: Caller, settings: Any) -> UUID:
    chosen = tenant_id or caller.tenant_id or getattr(settings, "operations_tenant_id", None)
    if chosen is None:
        raise ActionError(503, "not_ready", "Admin actions aren't set up on this server yet.")
    return chosen


async def run(
    db: Any,
    caller: Caller,
    name: str,
    payload: dict[str, Any] | None,
    *,
    apply: bool = False,
    reason: str = "",
    request_id: str = "",
    snapshot_reference: str | None = None,
    settings: Any = None,
    state: Any = None,
) -> dict[str, Any]:
    """Run ``name`` for ``caller``. A dry run unless ``apply``; see the module note."""
    item = REGISTRY.get(name)
    if item is None or not _may(caller, item):
        # Unknown and not-yours look the same: a caller learns nothing about other tiers.
        raise ActionError(404, "unknown_action", f"No admin action {name} for you.")
    try:
        data = item.input.model_validate(payload or {})
    except ValidationError as error:
        problems = [
            {"field": ".".join(str(p) for p in e["loc"]), "problem": e["msg"]}
            for e in error.errors()
        ]
        raise ActionError(422, "invalid_input", f"Input does not fit {name}: {problems}") from None
    writes = item.writes
    # A dry run needs neither; applying a change needs both.
    if writes and apply:
        reason = (reason or "").strip()
        if len(reason) < 3:
            raise ActionError(422, "reason_required", "Say why (reason, 3-200 characters).")
        if not request_id:
            raise ActionError(422, "request_id_required", "Send a request_id (any unique text).")
    LIMITS.take(caller.person_id, writes)
    tenant_id = await _tenant(db, caller, item, data, settings)
    environment = getattr(settings, "environment", "test")
    needs_snapshot = (
        (item.bulk or item.snapshot_always)
        and environment in {"production", "staging"}
        and not (snapshot_reference or "").strip()
    )
    key = command_id(caller, name, request_id or f"read:{time.time_ns()}")
    if isinstance(data, UndoInput):
        # A run is undone once, whoever asks and whatever request_id they send.
        key = uuid5(_NAMESPACE, f"undo:{data.run_id}")
    audit_request = f"adm:{key}"
    if apply and writes:
        prior = await _prior(db, audit_request)
        if prior is not None:
            return {**dict(prior.payload.get("result", {})), "replayed": True}
    ctx = Ctx(
        db=db,
        caller=caller,
        tenant_id=tenant_id,
        settings=settings,
        apply=bool(apply and writes),
        command_id=key,
        reason=reason[:200] if reason else "dry run",
        state=state,
    )
    if not writes:
        outcome = await item.handler(ctx, data)
        answer = {"action": name, "result": scrub(outcome.after)}
        if item.audit_reads:
            await append_audit_event(
                db,
                tenant_id=_audit_tenant(tenant_id, caller, settings),
                actor_person_id=caller.person_id,
                session_id=caller.session_id,
                action=READ,
                resource_type="admin_action",
                resource_id=name,
                payload={
                    "action": name,
                    "channel": caller.channel,
                    "tier": caller.tier,
                    "key_prefix": caller.key_prefix,
                    "input": scrub(data.model_dump(mode="json")),
                },
                reason=(reason or "admin read")[:200],
            )
        return answer
    savepoint = await db.begin_nested()
    try:
        outcome = await item.handler(ctx, data)
    except BaseException:
        if savepoint.is_active:
            await savepoint.rollback()
        raise
    if (
        ctx.apply
        and needs_snapshot
        and (item.snapshot_always or outcome.rows > BULK_SNAPSHOT_ABOVE)
    ):
        await savepoint.rollback()
        raise ActionError(
            428,
            "snapshot_required",
            f"{name} would change {outcome.rows} rows: take a production snapshot first "
            "and pass snapshot_reference (nothing was changed).",
        )
    if not ctx.apply:
        await savepoint.rollback()
        return {
            "action": name,
            "dry_run": True,
            "would_change": outcome.changed,
            "rows": outcome.rows,
            "summary": outcome.summary,
            "before": scrub(outcome.before),
            "after": scrub(outcome.after),
            "undo": scrub(outcome.undo),
            "undo_note": outcome.undo_note,
            "next": "Send the same request with apply=true to make this change.",
        }
    await savepoint.commit()
    result = {
        "action": name,
        "applied": outcome.changed,
        "rows": outcome.rows,
        "summary": outcome.summary,
        "before": scrub(outcome.before),
        "after": scrub(outcome.after),
        "undo": scrub(outcome.undo),
        "undo_note": outcome.undo_note,
    }
    event = await append_audit_event(
        db,
        # A handler may name the organisation it found (a key, a webhook): its chain.
        tenant_id=_audit_tenant(ctx.tenant_id or tenant_id, caller, settings),
        actor_person_id=caller.person_id,
        session_id=caller.session_id,
        action=APPLIED,
        resource_type="admin_action",
        resource_id=name,
        payload={
            "action": name,
            "channel": caller.channel,
            "tier": caller.tier,
            "key_prefix": caller.key_prefix,
            "tenant_id": str(ctx.tenant_id or tenant_id) if (ctx.tenant_id or tenant_id) else None,
            "input": scrub(data.model_dump(mode="json")),
            "snapshot_reference": snapshot_reference,
            "result": result,
        },
        reason=ctx.reason,
        request_id=audit_request,
    )
    result["run_id"] = str(event.id)
    return result


# ----- undo -----------------------------------------------------------------------------------


class UndoInput(Input):
    run_id: UUID = Field(description="The run_id an applied action returned.")


@action(
    "admin.undo",
    area="Admin",
    title="Undo an applied admin action (dry run first)",
    input=UndoInput,
    writes=True,
    tier="org_admin",
    org_scope="*",
    example={"run_id": "00000000-0000-4000-8000-000000000000"},
    notes="Runs the undo the original run recorded, through the same checks. Each run can be "
    "undone once; an image change records the old image's id, not the image.",
)
async def undo(ctx: Ctx, data: UndoInput) -> Outcome:
    event = await ctx.db.get(AuditEvent, data.run_id)
    if event is None or event.action != APPLIED:
        raise ActionError(404, "run_not_found", "No applied admin action with that run_id.")
    payload = dict(event.payload)
    if ctx.caller.tier == "org_admin" and payload.get("tenant_id") != str(ctx.caller.tenant_id):
        raise ActionError(404, "run_not_found", "No applied admin action with that run_id.")
    spec = (payload.get("result") or {}).get("undo")
    if not spec:
        note = (payload.get("result") or {}).get("undo_note") or "This change has no undo."
        raise ActionError(409, "no_undo", note)
    inner = REGISTRY.get(spec["action"])
    if inner is None or not _may(ctx.caller, inner) or inner.name == "admin.undo":
        raise ActionError(403, "undo_not_yours", "You may not run this run's undo.")
    inner_input = inner.input.model_validate(spec["input"])
    tenant_id = getattr(inner_input, "tenant_id", None) or ctx.tenant_id
    inner_ctx = Ctx(
        db=ctx.db,
        caller=ctx.caller,
        tenant_id=tenant_id,
        settings=ctx.settings,
        apply=ctx.apply,
        command_id=ctx.command_id,
        reason=f"undo {data.run_id}: {ctx.reason}"[:200],
        state=ctx.state,
    )
    outcome = await inner.handler(inner_ctx, inner_input)
    outcome.summary = f"Undo of {payload.get('action')}: {outcome.summary}"
    # An undo is itself undone by running the original again, never by undoing the undo.
    outcome.undo, outcome.undo_note = None, "Run the original action again to redo it."
    return outcome


__all__ = ["APPLIED", "LIMITS", "catalog", "command_id", "run", "scrub"]
