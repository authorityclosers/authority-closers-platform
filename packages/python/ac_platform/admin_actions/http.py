"""The admin actions over REST.

- ``/v1/platform/actions`` on the Admin host: a signed-in platform operator or a staff key
  (``ac_live_``) with operator:read (reads) / operator:write (changes). The superadmin tier is
  the owner's accounts only (superadmins.py).
- ``/v1/api/admin/actions`` on the Sales X-Ray API host: an organisation's own API key
  (``sxk_``) held by an owner or admin, for that organisation only, with each action's scope.

Both: ``GET`` lists the actions you may run with their input schemas; ``POST /{name}`` runs
one with ``{"input": {...}, "apply": false, "reason": "...", "request_id": "..."}``. A dry run
unless ``apply`` is true.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, FastAPI, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

# Registering the actions is importing their modules.
import ac_platform.admin_actions  # noqa: F401  (registers every action)
from ac_platform.admin_actions.core import REGISTRY, ActionError, Caller
from ac_platform.admin_actions.runner import catalog, run
from ac_platform.admin_actions.superadmins import is_owner_account
from ac_platform.application.settings import Settings
from ac_platform.authorization.platform import platform_projection
from ac_platform.http.auth import (
    AuthenticatedTransaction,
    RequireActor,
    require_admin_surface,
    require_safe_origin,
)
from ac_platform.identity.models import Person
from ac_platform.tenancy.models import Membership

READ_CAPABILITY = "platform_tenants_read"
MANAGE_CAPABILITY = "platform_organisations_manage"
PRIVATE = {"cache-control": "no-store"}


class RunBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    input: dict[str, Any] = Field(default_factory=dict)
    apply: bool = False
    reason: str = Field(default="", max_length=200)
    request_id: str = Field(default="", max_length=100)
    snapshot_reference: str | None = Field(default=None, max_length=200)


def refused(error: ActionError) -> JSONResponse:
    return JSONResponse(
        {"error": {"code": error.code, "message": error.message}},
        status_code=error.status,
        headers=PRIVATE,
    )


def install_platform_actions_http(
    application: FastAPI, *, settings: Settings, require_actor: RequireActor
) -> None:
    def require_surface(request: Request) -> None:
        require_admin_surface(request, settings)

    router = APIRouter(
        prefix="/v1/platform/actions",
        tags=["platform-admin-actions"],
        dependencies=[Depends(require_surface)],
    )
    actor_dependency = Depends(require_actor, scope="function")

    async def caller_for(request: Request, auth: AuthenticatedTransaction) -> tuple[Caller, bool]:
        """The caller's tier, and whether they may change things."""
        actor = auth.resolved.actor
        permissions = await platform_projection(
            auth.database, actor, operations_tenant_id=settings.operations_tenant_id
        )
        if READ_CAPABILITY not in permissions and MANAGE_CAPABILITY not in permissions:
            raise ActionError(404, "not_found", "Not found.")
        person = await auth.database.get(Person, actor.person_id)
        owner = person is not None and is_owner_account(
            person.email, person.email_verified_at is not None
        )
        may_write = MANAGE_CAPABILITY in permissions
        key = getattr(request.state, "staff_key_row", None)
        if key is not None and "operator:write" not in key.scopes:
            may_write = False
        tier = "superadmin" if owner and MANAGE_CAPABILITY in permissions else "operator"
        caller = Caller(
            person_id=actor.person_id,
            tier=tier,  # type: ignore[arg-type]
            channel="api" if key is not None else "web",
            key_prefix=getattr(key, "prefix", None),
            session_id=actor.session_id,
        )
        return caller, may_write

    @router.get("")
    async def list_actions(
        request: Request, auth: AuthenticatedTransaction = actor_dependency
    ) -> JSONResponse:
        try:
            caller, may_write = await caller_for(request, auth)
        except ActionError as error:
            return refused(error)
        rows = [r for r in catalog(caller) if may_write or not r["writes"]]
        return JSONResponse(
            {"tier": caller.tier, "may_write": may_write, "actions": rows}, headers=PRIVATE
        )

    @router.post("/{name}")
    async def run_action(
        name: str,
        body: RunBody,
        request: Request,
        auth: AuthenticatedTransaction = actor_dependency,
    ) -> JSONResponse:
        require_safe_origin(request, settings)
        try:
            caller, may_write = await caller_for(request, auth)
            item = REGISTRY.get(name)
            if item is not None and item.writes and not may_write:
                raise ActionError(
                    403,
                    "read_only",
                    "Changes need platform_organisations_manage and operator:write.",
                )
            if request.headers.get("x-admin-channel") in {"mcp", "cli"}:
                caller = Caller(
                    **{**caller.__dict__, "channel": request.headers["x-admin-channel"]}
                )
            answer = await run(
                auth.database,
                caller,
                name,
                body.input,
                apply=body.apply,
                reason=body.reason,
                request_id=body.request_id,
                snapshot_reference=body.snapshot_reference,
                settings=settings,
                state=request.app.state,
            )
        except ActionError as error:
            return refused(error)
        return JSONResponse(answer, headers=PRIVATE)

    application.include_router(router)


def install_admin_actions_api(application: FastAPI, ctx: Any) -> None:
    """``/v1/api/admin/actions`` for an organisation's own key (see the module note)."""
    from ac_platform.integrations.api_http import ApiError, make_opener

    router = APIRouter(prefix="/v1/api/admin/actions", tags=["sales-xray-api"])
    open_reader = make_opener(ctx)

    async def caller_for(reader: Any, request: Request) -> Caller:
        if not await reader._manager_key():
            raise ActionError(
                403,
                "managers_only",
                "Admin actions need an organisation's API key held by an owner or admin.",
            )
        role = await reader.session.scalar(
            select(Membership.role).where(
                Membership.tenant_id == reader.key.tenant_id,
                Membership.person_id == reader.key.acting_person_id,
                Membership.status == "active",
                Membership.ended_at.is_(None),
            )
        )
        channel = request.headers.get("x-admin-channel")
        return Caller(
            person_id=reader.key.acting_person_id,
            tier="org_admin",
            channel=channel if channel in {"mcp", "cli"} else "api",  # type: ignore[arg-type]
            tenant_id=reader.key.tenant_id,
            key_prefix=reader.key.prefix,
            is_owner=role == "owner",
            scopes=frozenset(reader.key.scopes),
        )

    @router.get("")
    async def list_actions(request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            try:
                caller = await caller_for(reader, request)
            except ActionError as error:
                return refused(error)
            return JSONResponse(
                {
                    "tier": caller.tier,
                    "tenant_id": str(caller.tenant_id),
                    "actions": catalog(caller),
                },
                headers=PRIVATE,
            )

    @router.post("/{name}")
    async def run_action(name: str, body: RunBody, request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            try:
                caller = await caller_for(reader, request)
                item = REGISTRY.get(name)
                if item is not None and item.org_scope not in (None, "*"):
                    # The plan and read-only-role checks every API write goes through.
                    try:
                        reader.require(item.org_scope)
                    except ApiError as error:
                        raise ActionError(error.status, error.code, error.message) from None
                answer = await run(
                    reader.session,
                    caller,
                    name,
                    body.input,
                    apply=body.apply,
                    reason=body.reason,
                    request_id=body.request_id,
                    snapshot_reference=body.snapshot_reference,
                    settings=reader.settings,
                    state=request.app.state,
                )
            except ActionError as error:
                return refused(error)
            return JSONResponse(answer, headers=PRIVATE)

    application.include_router(router)


async def run_for_reader(reader: Any, name: str, args: dict[str, Any], state: Any = None) -> Any:
    """The Sales X-Ray MCP's ``admin_*`` tools: the same run, for the reader's key."""
    from ac_platform.integrations.api_http import ApiError

    if not await reader._manager_key():
        raise ApiError(
            403,
            "managers_only",
            "Admin actions need an organisation's API key held by an owner or admin.",
        )
    item = REGISTRY.get(name)
    if item is not None and item.org_scope not in (None, "*"):
        reader.require(item.org_scope)
    role = await reader.session.scalar(
        select(Membership.role).where(
            Membership.tenant_id == reader.key.tenant_id,
            Membership.person_id == reader.key.acting_person_id,
            Membership.status == "active",
            Membership.ended_at.is_(None),
        )
    )
    caller = Caller(
        person_id=reader.key.acting_person_id,
        tier="org_admin",
        channel="mcp",
        tenant_id=reader.key.tenant_id,
        key_prefix=reader.key.prefix,
        is_owner=role == "owner",
        scopes=frozenset(reader.key.scopes),
    )
    args = dict(args)
    try:
        return await run(
            reader.session,
            caller,
            name,
            args.pop("input", None) or {k: v for k, v in args.items() if k not in _RUN_KEYS},
            apply=bool(args.get("apply", False)),
            reason=str(args.get("reason", "")),
            request_id=str(args.get("request_id", "")),
            settings=reader.settings,
            state=state,
        )
    except ActionError as error:
        raise ApiError(error.status, error.code, error.message) from None


_RUN_KEYS = {"apply", "reason", "request_id", "snapshot_reference"}


def _uuid(value: str) -> UUID:
    return UUID(value)
