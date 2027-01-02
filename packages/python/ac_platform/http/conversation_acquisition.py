"""Guest session and canonical claim HTTP boundary for the acquisition funnel.

Composition is intentionally explicit: this installer is not an upload or
provider activation switch. The source/worker adapter must use this ledger
before the release composition enables the public funnel.
"""

from __future__ import annotations

import asyncio
import json
import re
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from typing import Any
from uuid import UUID

from fastapi import APIRouter, FastAPI, HTTPException, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.application.settings import Settings
from ac_platform.billing.current_plan import current_personal_plan
from ac_platform.conversation_intelligence.acquisition_challenge import UploadChallenge
from ac_platform.conversation_intelligence.acquisition_sessions import AcquisitionSessions
from ac_platform.conversation_intelligence.acquisition_usage import (
    LONGEST_CALL_SECONDS,
    account_usage,
)
from ac_platform.conversation_intelligence.application import (
    ConversationConflict,
    ConversationError,
)
from ac_platform.conversation_intelligence.sales_xray_tenants import (
    CLAIM_PERSONAL_ONLY_MESSAGE,
    WORKSPACE_UNAVAILABLE_MESSAGE,
    sales_xray_workspace_served,
)
from ac_platform.conversation_intelligence.team_analysis_time import manages, members_used
from ac_platform.http.auth import (
    AuthenticatedTransaction,
    RequireActor,
    _InvalidRawCookie,
    _session_cookie,
    _single_raw_cookie,
    require_safe_origin,
)
from ac_platform.http.conversation_intake import ConversationIntakeRuntime
from ac_platform.kernel.authz import ActorContext
from ac_platform.kernel.errors import DomainError

# One service per request, bound to the caller's selected workspace: Personal
# (the public tenant, where guests also live) or an approved organisation.
Factory = Callable[[AsyncSession, UUID], AcquisitionSessions]
_TOKEN = re.compile(r"[A-Za-z0-9_-]{43}\Z")
_PRIVATE = {"cache-control": "private, no-store", "vary": "Cookie"}


def install_acquisition_http(
    application: FastAPI,
    *,
    settings: Settings,
    sessions: async_sessionmaker[AsyncSession],
    require_actor: RequireActor,
    factory: Factory,
    challenge: UploadChallenge,
    intake: ConversationIntakeRuntime | None = None,
) -> None:
    if (
        settings.sales_xray_app_url is None
        or settings.public_learner_tenant_id is None
        or challenge.hostname != settings.sales_xray_app_url.host
    ):
        raise ValueError("The public Academy and exact Sales XRay challenge host are required.")
    router = APIRouter(prefix="/v1/conversation/acquisition", tags=["conversation-acquisition"])
    me_router = APIRouter(prefix="/v1/me", tags=["conversation-acquisition"])
    cookie_name = "__Host-ac_xray_guest" if settings.secure_cookies else "ac_xray_guest"
    public = settings.public_learner_tenant_id

    def service(database: AsyncSession, tenant_id: UUID = public) -> AcquisitionSessions:
        """Guest paths stay on Personal; account paths use the selected workspace."""
        app = factory(database, tenant_id)
        if app.tenant_id != tenant_id:
            raise RuntimeError("Acquisition must use the selected Sales XRay workspace.")
        return app

    def fail(status: int, message: str) -> HTTPException:
        return HTTPException(status, message, headers=_PRIVATE)

    async def workspace(database: AsyncSession, actor: ActorContext) -> UUID:
        """The selected tenant, when Sales XRay serves it; operations never qualifies."""
        if not await sales_xray_workspace_served(database, settings, actor.tenant_id):
            raise fail(403, WORKSPACE_UNAVAILABLE_MESSAGE)
        assert actor.tenant_id is not None
        return actor.tenant_id

    def can_claim(request: Request) -> bool:
        from ac_platform.identity.company import company_platform

        return not settings.sales_xray_companies_only and not company_platform(
            request.headers.get("user-agent")
        )

    def surface(request: Request) -> str | None:
        if settings.is_sales_xray_host(request.url.hostname):
            return "sales"
        if request.url.hostname == settings.public_app_url.host:
            return "learner"
        return None

    def admit(request: Request, response: Response, *, mutation: bool = False) -> str:
        response.headers.update(_PRIVATE)
        host = surface(request)
        if host is None:
            raise fail(404, "Upload entry not found.")
        if request.query_params:
            raise fail(422, "Upload access comes from your current session.")
        if mutation:
            try:
                require_safe_origin(
                    request,
                    settings,
                    allow_missing_sales_xray_origin=True,
                )
            except DomainError:
                raise fail(403, "Use this Sales XRay page to continue.") from None
        return host

    @asynccontextmanager
    async def learner_account(request: Request) -> AsyncIterator[AuthenticatedTransaction]:
        try:
            async with asynccontextmanager(require_actor)(request) as auth:
                await workspace(auth.database, auth.resolved.actor)
                yield auth
        except DomainError:
            raise fail(
                401,
                "Sign in to the public Academy to use this upload workspace.",
            ) from None

    read_require_actor = getattr(require_actor, "read_only", require_actor)

    @asynccontextmanager
    async def learner_read_account(request: Request) -> AsyncIterator[AuthenticatedTransaction]:
        try:
            async with asynccontextmanager(read_require_actor)(request) as auth:
                await workspace(auth.database, auth.resolved.actor)
                yield auth
        except DomainError:
            raise fail(
                401,
                "Sign in to the public Academy to use this upload workspace.",
            ) from None

    def token(request: Request, *, required: bool = True) -> str | None:
        try:
            return _single_raw_cookie(request, name=cookie_name, pattern=_TOKEN, required=required)
        except _InvalidRawCookie:
            raise fail(401, "This upload session is unavailable.") from None

    async def result(operation: Awaitable[Any]) -> Any:
        try:
            return await operation
        except ConversationError as error:
            raise fail(error.status, str(error)) from None

    @router.post("/session", status_code=201)
    async def start_session(request: Request, response: Response) -> Any:
        if admit(request, response, mutation=True) != "sales":
            raise fail(404, "Upload entry not found.")
        # Parse a small, explicitly selected field ourselves. FastAPI's default
        # request-validation errors may include the input challenge token.
        if request.headers.get("content-type", "").split(";", 1)[0] != "application/json":
            raise fail(415, "Supply an upload check.")
        raw = bytearray()
        try:
            async with asyncio.timeout(10):
                async for chunk in request.stream():
                    if len(raw) + len(chunk) > 4096:
                        raise fail(413, "The upload check is too large.")
                    raw.extend(chunk)
        except TimeoutError:
            raise fail(408, "The upload check timed out. Try again.") from None
        try:
            body = json.loads(raw)
        except (ValueError, UnicodeError):
            raise fail(422, "Supply a valid upload check.") from None
        if (
            type(body) is not dict
            or set(body) != {"challenge_token"}
            or not isinstance(body["challenge_token"], str)
            or not 1 <= len(body["challenge_token"]) <= 2048
        ):
            raise fail(422, "Supply a valid upload check.")
        current = token(request, required=False)
        if current is not None:
            async with sessions() as database, database.begin():
                allowance = await result(service(database).allowance(token=current))
            response.status_code = 200
            return {
                "state": "guest",
                "claim_enabled": can_claim(request),
                "allowance": allowance,
            }
        await result(challenge.verify(body["challenge_token"]))
        async with sessions() as database, database.begin():
            issued = await result(service(database).issue())
            allowance = await result(service(database).allowance(token=issued.token))
        response.set_cookie(
            cookie_name,
            issued.token,
            httponly=True,
            secure=settings.secure_cookies,
            samesite="lax",
            path="/",
            expires=issued.expires_at,
        )
        return {
            "state": "guest",
            "claim_enabled": can_claim(request),
            "allowance": allowance,
        }

    @router.get("/session")
    async def read_session(request: Request, response: Response) -> Any:
        host = admit(request, response)
        if host == "learner":
            async with learner_read_account(request) as auth:
                actor = auth.resolved.actor
                allowance = await result(
                    service(auth.database, await workspace(auth.database, actor)).allowance(
                        actor=actor,
                        shared_identity_locks=True,
                    )
                )
            return {"state": "account", "allowance": allowance}
        # The account cookie is optional for this read, but if it is present
        # it must be resolved before considering the guest cookie.  An invalid
        # account cannot silently fall back to a guest bearer.
        account_token = _session_cookie(request, settings, required=False)
        current = token(request, required=False)
        if account_token is not None:
            async with asynccontextmanager(read_require_actor)(request) as auth:
                actor = auth.resolved.actor
                app = service(auth.database, await workspace(auth.database, actor))
                if current is None:
                    allowance = await result(app.allowance(actor=actor, shared_identity_locks=True))
                    return {"state": "account", "allowance": allowance}
                if app.tenant_id != public:
                    # Guest uploads live in Personal. An organisation session
                    # reports an unclaimed visitor so the person can switch to
                    # Personal and claim it; a claimed, expired or unknown guest
                    # cookie never blocks the organisation account.
                    try:
                        allowance = await service(auth.database).allowance(
                            token=current, shared_identity_locks=True
                        )
                    except ConversationError:
                        allowance = await result(
                            app.allowance(actor=actor, shared_identity_locks=True)
                        )
                        return {"state": "account", "allowance": allowance}
                    return {
                        "state": "claim_required",
                        "claim_enabled": can_claim(request),
                        "allowance": allowance,
                    }
                try:
                    allowance = await app.allowance(
                        token=current,
                        actor=auth.resolved.actor,
                        shared_identity_locks=True,
                    )
                except ConversationConflict:
                    # An unclaimed visitor remains the current owner until
                    # the explicit POST /claim action.  Resolve its allowance
                    # without granting the account any visitor ownership.
                    allowance = await result(
                        app.allowance(
                            token=current,
                            shared_identity_locks=True,
                        )
                    )
                    return {
                        "state": "claim_required",
                        "claim_enabled": can_claim(request),
                        "allowance": allowance,
                    }
                except ConversationError as error:
                    raise fail(error.status, str(error)) from None
                return {"state": "account", "allowance": allowance}
        if current is None:
            raise fail(401, "Start an upload session to continue.")
        async with sessions() as database, database.begin():
            allowance = await result(service(database).allowance(token=current))
        return {
            "state": "guest",
            "claim_enabled": can_claim(request),
            "allowance": allowance,
        }

    @router.post("/claim")
    async def claim_session(
        request: Request,
        response: Response,
    ) -> Any:
        if admit(request, response, mutation=True) != "sales":
            raise fail(404, "Upload entry not found.")
        async with asynccontextmanager(require_actor)(request) as auth:
            actor = auth.resolved.actor
            tenant_id = await workspace(auth.database, actor)
            current = token(request)
            if current is None:
                raise fail(401, "This upload session is unavailable.")
            if tenant_id != public:
                raise fail(409, CLAIM_PERSONAL_ONLY_MESSAGE)
            app = service(auth.database)
            identifier = await result(app.claim(current, actor))
            allowance = await result(app.allowance(actor=actor))
        response.delete_cookie(
            cookie_name, httponly=True, secure=settings.secure_cookies, samesite="lax", path="/"
        )
        return {"state": "claimed", "visitor_id": str(identifier), "allowance": allowance}

    @me_router.get("/plan")
    async def read_plan(request: Request, response: Response) -> Any:
        admit(request, response)
        async with learner_read_account(request) as auth:
            actor = auth.resolved.actor
            app = service(auth.database, await workspace(auth.database, actor))
            allowance = await result(app.allowance(actor=actor, shared_identity_locks=True))
            trial_lot = await result(app.trial_lot(actor=actor, shared_identity_locks=True))
            current = await current_personal_plan(
                auth.database, tenant_id=app.tenant_id, person_id=actor.person_id, now=app.clock()
            )
        # The free trial's size and end (null under trial policy v1, which has none). Its
        # length is in the plan's name (owner, 25 Nov 2026: "fifteen days or three hours";
        # a month for trials that started before): "15 days free" or "1 month free". The
        # trial object keeps its two keys, which web apps already running parse strictly.
        trial_days = None if trial_lot is None else app.trial_policy.days(trial_lot)
        trial = (
            {
                "seconds": trial_lot.seconds,
                "ends_at": None
                if trial_lot.expires_at is None
                else trial_lot.expires_at.isoformat(),
            }
            if current is None and trial_lot is not None
            else None
        )
        return {
            "plan": (
                {"key": current.key, "name": current.name}
                if current is not None
                else {
                    "key": "trial",
                    "name": "Trial"
                    if trial is None or trial["ends_at"] is None
                    else "1 month free"
                    if trial_days == 30
                    else f"{trial_days} days free",
                }
                if app.trial_enabled or trial_lot is not None
                else {"key": "none", "name": "No plan"}
            ),
            "allowance": allowance,
            "longest_call_seconds": LONGEST_CALL_SECONDS,
            "trial": trial,
        }

    @me_router.get("/usage")
    async def read_usage(request: Request, response: Response) -> Any:
        admit(request, response)
        async with learner_read_account(request) as auth:
            actor = auth.resolved.actor
            app = service(auth.database, await workspace(auth.database, actor))
            allowance = await result(app.allowance(actor=actor, shared_identity_locks=True))
            usage = await account_usage(
                auth.database, tenant_id=app.tenant_id, person_id=actor.person_id, now=app.clock()
            )
        return {"allowance": allowance, **usage}

    @me_router.get("/analysis-time/team")
    async def read_team_analysis_time(request: Request, response: Response) -> Any:
        """The organisation's shared analysis time and what each member used of it, for
        its owner and admins (orchestrator, 13 Nov 2026). Time only, never a price."""
        admit(request, response)
        async with learner_read_account(request) as auth:
            actor = auth.resolved.actor
            app = service(auth.database, await workspace(auth.database, actor))
            if app.trial_enabled or not await manages(auth.database, actor, app.tenant_id):
                raise fail(403, "Your organisation's owner or admin sees its team's analysis time.")
            allowance = await result(app.allowance(actor=actor, shared_identity_locks=True))
            people = await members_used(auth.database, app.ledger, tenant_id=app.tenant_id)
        return {"allowance": allowance, "people": people}

    application.include_router(router)
    application.include_router(me_router)
