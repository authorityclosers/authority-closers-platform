"""Slice 6 (first part): every organisation's API keys, webhooks, connected apps and API lead
imports, through Admin's own functions (integrations/admin_http.py), so the same checks,
audit rows and "never a secret" rule hold. Keys show by prefix, webhooks by scheme and host."""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from uuid import UUID

from pydantic import Field

from ac_platform.admin_actions.core import ActionError, Ctx, Input, Outcome, action

AREA = "Integrations, keys & webhooks"


def _actor(ctx: Ctx) -> Any:
    return SimpleNamespace(person_id=ctx.caller.person_id, session_id=ctx.caller.session_id)


async def _admin(change: Any, what: str) -> Any:
    from ac_platform.integrations.errors import IntegrationError

    try:
        return await change
    except IntegrationError:
        raise ActionError(404, "not_found", f"That {what} is not here.") from None


class IntegrationsInput(Input):
    tenant_id: UUID | None = Field(default=None, description="One organisation, or all.")


@action(
    "integrations.list",
    area=AREA,
    title="Every organisation's API keys, webhooks and connected apps (no secrets)",
    input=IntegrationsInput,
    writes=False,
    tier="operator",
    covers=("integrations.list_all_org_integrations",),
    example={"tenant_id": "11111111-1111-4111-8111-111111111111"},
)
async def integrations_list(ctx: Ctx, data: IntegrationsInput) -> Outcome:
    from ac_platform.integrations.admin_http import overview

    seen = await overview(
        ctx.db,
        operations_tenant_id=getattr(ctx.settings, "operations_tenant_id", None),
        personal_tenant_id=getattr(ctx.settings, "public_learner_tenant_id", None),
        environment=getattr(ctx.settings, "environment", "test"),
        now=datetime.now(UTC),
    )
    if data.tenant_id is not None:
        seen["organisations"] = [o for o in seen["organisations"] if o["id"] == str(data.tenant_id)]
    return Outcome(after=seen)


class KeyInput(Input):
    key_id: UUID


@action(
    "integrations.revoke_key",
    area=AREA,
    title="Revoke an organisation's API key at once",
    input=KeyInput,
    writes=True,
    tier="operator",
    destructive=True,
    covers=("integrations.revoke_org_api_key", "integrations.revoke_api_key"),
    example={"key_id": "77777777-7777-4777-8777-777777777777"},
    notes="A revoked key cannot come back; the organisation makes a new one.",
)
async def integrations_revoke_key(ctx: Ctx, data: KeyInput) -> Outcome:
    from ac_platform.integrations.admin_http import revoke_key
    from ac_platform.integrations.models import IntegrationApiKey

    row = await ctx.db.get(IntegrationApiKey, data.key_id)
    if row is None:
        raise ActionError(404, "not_found", "That key is not here.")
    ctx.tenant_id = row.tenant_id
    before = {"key": f"{row.prefix}…", "revoked": row.revoked_at is not None}
    after = await _admin(
        revoke_key(ctx.db, key_id=data.key_id, actor=_actor(ctx), now=datetime.now(UTC)), "key"
    )
    return Outcome(
        before=before,
        after=after,
        summary=f"Key {row.prefix}… revoked",
        changed=not before["revoked"],
        undo_note="A revoked key cannot come back; the organisation makes a new one.",
    )


class WebhookInput(Input):
    endpoint_id: UUID


@action(
    "integrations.disable_webhook",
    area=AREA,
    title="Turn an organisation's webhook off at once",
    input=WebhookInput,
    writes=True,
    tier="operator",
    destructive=True,
    covers=("integrations.disable_org_webhook", "integrations.disable_webhook"),
    example={"endpoint_id": "88888888-8888-4888-8888-888888888888"},
    notes="The organisation turns it on again in Settings > Developers.",
)
async def integrations_disable_webhook(ctx: Ctx, data: WebhookInput) -> Outcome:
    from ac_platform.integrations.admin_http import disable_webhook
    from ac_platform.partner_events.models import PartnerWebhookEndpoint

    endpoint = await ctx.db.get(PartnerWebhookEndpoint, data.endpoint_id)
    if endpoint is None:
        raise ActionError(404, "not_found", "That webhook is not here.")
    ctx.tenant_id = endpoint.tenant_id
    before = {"status": endpoint.status}
    after = await _admin(
        disable_webhook(
            ctx.db, endpoint_id=data.endpoint_id, actor=_actor(ctx), now=datetime.now(UTC)
        ),
        "webhook",
    )
    return Outcome(
        before=before,
        after=after,
        summary="Webhook off",
        changed=before["status"] == "active",
        undo_note="The organisation turns it on again in Settings > Developers.",
    )


class GrantInput(Input):
    grant_id: UUID


@action(
    "integrations.revoke_connection",
    area=AREA,
    title="Disconnect an app a person connected (Claude, ChatGPT, Vitals OS...)",
    input=GrantInput,
    writes=True,
    tier="operator",
    destructive=True,
    covers=("integrations.revoke_org_connection", "integrations.revoke_org_app_connection"),
    example={"grant_id": "99999999-9999-4999-8999-999999999999"},
    notes="The person connects it again when they want.",
)
async def integrations_revoke_connection(ctx: Ctx, data: GrantInput) -> Outcome:
    from ac_platform.integrations import oauth
    from ac_platform.integrations.admin_http import revoke_connection

    found = await ctx.db.run_sync(
        lambda session: oauth.connection_row(session.connection(), data.grant_id)
    )
    if found is None:
        raise ActionError(404, "not_found", "That connection is not here.")
    ctx.tenant_id = UUID(str(found["tenant_id"]))
    before = {"revoked": found.get("revoked_at") is not None}
    after = await _admin(
        revoke_connection(ctx.db, grant_id=data.grant_id, actor=_actor(ctx), now=datetime.now(UTC)),
        "connection",
    )
    return Outcome(
        before=before,
        after=after,
        summary="App disconnected",
        changed=not before["revoked"],
        undo_note="The person connects the app again when they want.",
    )


class NoInput(Input):
    pass


@action(
    "imports.list",
    area=AREA,
    title="Every organisation's last 100 API lead imports, with what waits or failed",
    input=NoInput,
    writes=False,
    tier="operator",
    covers=("integrations.list_import_jobs",),
)
async def imports_list(ctx: Ctx, data: NoInput) -> Outcome:
    from ac_platform.integrations.admin_http import imports_overview

    return Outcome(
        after=await imports_overview(
            ctx.db,
            operations_tenant_id=getattr(ctx.settings, "operations_tenant_id", None),
            personal_tenant_id=getattr(ctx.settings, "public_learner_tenant_id", None),
            now=datetime.now(UTC),
        )
    )


class ImportInput(Input):
    import_id: UUID


@action(
    "imports.problems",
    area=AREA,
    title="An API import's skipped and failed rows and why (no lead details)",
    input=ImportInput,
    writes=False,
    tier="operator",
    covers=("integrations.list_import_jobs",),
    example={"import_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"},
)
async def imports_problems(ctx: Ctx, data: ImportInput) -> Outcome:
    from ac_platform.integrations.admin_http import import_problems

    return Outcome(after=await _admin(import_problems(ctx.db, data.import_id), "import"))


@action(
    "imports.stop",
    area=AREA,
    title="Stop an API lead import: rows still waiting are not filed",
    input=ImportInput,
    writes=True,
    tier="operator",
    destructive=True,
    covers=("integrations.stop_import_job",),
    example={"import_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"},
    notes="Leads already filed stay; their owners undo them in the app.",
)
async def imports_stop(ctx: Ctx, data: ImportInput) -> Outcome:
    from ac_platform.integrations.admin_http import stop_import
    from ac_platform.integrations.import_models import IntegrationLeadImport

    job = await ctx.db.get(IntegrationLeadImport, data.import_id)
    if job is None:
        raise ActionError(404, "not_found", "That import is not here.")
    ctx.tenant_id = job.tenant_id
    after = await _admin(
        stop_import(ctx.db, import_id=data.import_id, actor=_actor(ctx), now=datetime.now(UTC)),
        "import",
    )
    return Outcome(
        before={"import_id": str(data.import_id)},
        after=after,
        summary="Import stopped",
        undo_note="Rows not filed are gone; send them again to import them.",
    )
