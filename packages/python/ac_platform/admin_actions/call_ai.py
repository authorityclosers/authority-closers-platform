"""AI on calls for one organisation: read its settings, and set what its short calls get.

Dipak, 20 Dec 2026: calls under a minute must not get a report, for our own company. The
rule is the organisation's ``short_calls`` choice (``call_ai/policy.py``): ``report`` (the
default, owner 11 Dec 2026) or ``hold`` (transcript and lead details, "Get full report" on
tap). Setting it saves exactly as the app's PUT /v1/sales-xray/call-ai/short-calls does
(``call_ai.store.set_short_calls``): a new settings revision and its own audit event.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Literal

from ac_platform.admin_actions.core import ActionError, Ctx, Outcome, TenantInput, action
from ac_platform.admin_actions.people import EXAMPLE_TENANT
from ac_platform.call_ai import policy, store

AREA = "Calls & reports"


def _seen(settings: store.Settings) -> dict[str, Any]:
    return {
        "revision": settings.revision,
        "default": settings.config["default"],
        "people": dict(settings.config["people"]),
        "short_calls": policy.short_calls_of(settings.config),
    }


@action(
    "calls.read_call_ai",
    area=AREA,
    title="Read AI on calls: default level, sellers' own levels, what short calls get",
    input=TenantInput,
    writes=False,
    tier="org_admin",
    org_scope="team:read",
    covers=("calls.read_call_ai_settings",),
    example={"tenant_id": EXAMPLE_TENANT},
    notes="short_calls: report (the default) or hold. Levels: off, data_only, auto, full.",
)
async def calls_read_call_ai(ctx: Ctx, data: TenantInput) -> Outcome:
    assert ctx.tenant_id is not None
    return Outcome(after=_seen(await store.read(ctx.db, ctx.tenant_id)))


class ShortCallsInput(TenantInput):
    short_calls: Literal["report", "hold"]


@action(
    "calls.set_short_calls",
    area=AREA,
    title="Set what calls under a minute get: the full report, or transcript and lead details",
    input=ShortCallsInput,
    writes=True,
    tier="org_admin",
    org_scope="org:manage",
    covers=("calls.set_short_calls",),
    example={"tenant_id": EXAMPLE_TENANT, "short_calls": "hold"},
    notes=(
        "report (the default): a call under a minute where both sides talk gets its full"
        " report as it arrives. hold: it keeps its transcript and lead details, and Get full"
        " report works on tap. Only new calls follow a change; reports already made stay."
    ),
)
async def calls_set_short_calls(ctx: Ctx, data: ShortCallsInput) -> Outcome:
    assert ctx.tenant_id is not None
    current = await store.read(ctx.db, ctx.tenant_id)
    before = _seen(current)
    if before["short_calls"] == data.short_calls:
        return Outcome(
            before=before,
            after=before,
            summary=f"Short calls already get: {policy.SHORT_CALL_NAMES[data.short_calls]}.",
            changed=False,
            undo_note="Nothing changed.",
        )
    try:
        _, after = await store.set_short_calls(
            ctx.db,
            ctx.tenant_id,
            data.short_calls,
            expected_revision=current.revision,
            actor_person_id=ctx.caller.person_id,
            session_id=ctx.caller.session_id,
            now=datetime.now(UTC),
        )
    except store.SettingsConflict:
        raise ActionError(409, "conflict", "Someone changed these settings. Try again.") from None
    return Outcome(
        before=before,
        after=_seen(after),
        summary=f"Short calls now get: {policy.SHORT_CALL_NAMES[data.short_calls]}.",
        undo={
            "action": "calls.set_short_calls",
            "input": {"tenant_id": str(ctx.tenant_id), "short_calls": before["short_calls"]},
        },
        rows=1,
    )
