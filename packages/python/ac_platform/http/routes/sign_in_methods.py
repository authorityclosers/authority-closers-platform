"""Settings -> Security -> Sign-in methods on the Sales Xray account session.

- GET  /v1/me/sign-in-methods                     what can sign this account in, and
                                                  which providers can be connected
- POST /v1/me/sign-in-methods/{provider}/remove   remove Google, Apple or Facebook;
                                                  ?account=<id> removes one account
- POST /v1/me/sign-in-methods/{provider}/connect  connect one (in http/auth.py, which
                                                  holds the provider sign-in flow)
- POST /v1/me/sign-in-methods/emails/add          add an email address: sends it a
                                                  6-digit code (12 Dec 2026)
- POST /v1/me/sign-in-methods/emails/confirm      the code proves the mailbox; from now
                                                  on that address signs this account in
- POST /v1/me/sign-in-methods/emails/{id}/remove  remove an extra address (or cancel one
                                                  still waiting for its code)

Adding or removing a way in needs a session started in the last 10 minutes, and a removal
never takes the last way in. An address that is already another account's is refused with
``in_use`` and a plain sentence; nothing is linked or merged then. A removal writes
identity.provider_removed.v1 (provider, account, time, client address) and emails the
account (identity/provider_link_email.py); an added address writes
identity.provider_connected.v1 the same way. Staff keys can't change them.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from ac_platform.audit.service import AuditRepository
from ac_platform.http.auth import AuthenticatedTransaction, require_safe_origin
from ac_platform.http.rate_limits import client_identity
from ac_platform.http.routes import RouteContext
from ac_platform.identity.email_login import (
    EMAIL_LOGIN_CODE_TTL,
    EMAIL_LOGIN_REQUEST_EVENT,
    EMAIL_LOGIN_RESEND_AFTER,
    EmailLoginCodeService,
)
from ac_platform.identity.person_emails import (
    MAX_EXTRA_EMAILS,
    PersonEmailError,
    confirm,
    pending_row,
    start_add,
)
from ac_platform.identity.provider_link_email import (
    PROVIDER_CONNECTED_ACTION,
    PROVIDER_LABELS,
    PROVIDER_REMOVED_ACTION,
    enqueue_provider_notice,
)
from ac_platform.identity.sign_in_methods import (
    FRESH_SIGN_IN,
    MAX_PROVIDER_ACCOUNTS,
    MULTI_ACCOUNT_PROVIDERS,
    SignInMethodError,
    email_addresses,
    may_add_account,
    remove_email,
    remove_provider,
    session_is_fresh,
    sign_in_methods,
)
from ac_platform.kernel.errors import DomainError
from ac_platform.kernel.events import EventCategory, EventEnvelope
from ac_platform.outbox.repository import OutboxRepository

ORDER = 1265
PRIVATE = {"Cache-Control": "private, no-store", "Vary": "Cookie"}
WORDS = {
    "fresh_sign_in": "For your safety, sign in again, then remove it within 10 minutes.",
    "last_method": "This is your only way to sign in, so it can't be removed.",
    "not_found": "That sign-in method isn't on your account.",
}
EMAIL_WORDS = {
    "invalid": "That doesn't look like an email address.",
    "in_use": (
        "That email already belongs to another Sales X-Ray account. Sign in with it to use "
        "that account, or ask us to join the two."
    ),
    "already_yours": "That email already signs you in.",
    "limit": f"You can add up to {MAX_EXTRA_EMAILS} email addresses. Remove one first.",
    "not_found": "Add the email again to get a new code.",
    "wrong_code": (
        "That code didn't match or has expired. Check the latest email, or send a new code."
    ),
    "too_soon": "We just sent a code. Wait a minute before asking for another.",
    "fresh_sign_in": "For your safety, sign in again, then add it within 10 minutes.",
    "last_method": "This is your only way to sign in, so it can't be removed.",
    "unavailable": "Adding an email is unavailable right now. Try again in a moment.",
}
EMAIL_STATUS = {
    "invalid": 422,
    "in_use": 409,
    "already_yours": 409,
    "limit": 409,
    "not_found": 404,
    "wrong_code": 400,
    "too_soon": 429,
    "fresh_sign_in": 409,
    "last_method": 409,
    "unavailable": 503,
}


class AddEmailRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    email: str = Field(min_length=3, max_length=320)


class ConfirmEmailRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    email: str = Field(min_length=3, max_length=320)
    code: str = Field(min_length=6, max_length=6, pattern=r"^[0-9]{6}$")


def _email_refusal(code: str) -> HTTPException:
    return HTTPException(
        EMAIL_STATUS[code], {"code": code, "message": EMAIL_WORDS[code]}, headers=PRIVATE
    )


def install(app: FastAPI, ctx: RouteContext) -> None:
    router = APIRouter(prefix="/v1/me/sign-in-methods", tags=["identity"])
    settings = ctx.settings
    read_actor = getattr(ctx.require_actor, "read_only", ctx.require_actor)

    @asynccontextmanager
    async def account(
        request: Request, response: Response, *, write: bool = False
    ) -> AsyncIterator[AuthenticatedTransaction]:
        response.headers.update(PRIVATE)
        if not settings.is_sales_xray_host(request.url.hostname):
            raise HTTPException(404, "Sign-in methods are unavailable here.", headers=PRIVATE)
        if write:
            try:
                require_safe_origin(request, settings)
            except DomainError:
                raise HTTPException(
                    403, "Use this Sales Xray page to continue.", headers=PRIVATE
                ) from None
        try:
            async with asynccontextmanager(ctx.require_actor if write else read_actor)(
                request
            ) as auth:
                if write and getattr(request.state, "staff_key", False) is True:
                    raise HTTPException(
                        403, "Sign in to change your sign-in methods.", headers=PRIVATE
                    )
                yield auth
        except DomainError:
            raise HTTPException(401, "Sign in to see this.", headers=PRIVATE) from None

    @router.get("")
    async def listing(request: Request, response: Response) -> dict[str, Any]:
        async with account(request, response) as auth:
            actor = auth.resolved.actor
            methods = await sign_in_methods(auth.database, actor.person_id)
            fresh = await session_is_fresh(auth.database, actor.session_id, datetime.now(UTC))
            configured: frozenset[str] = getattr(
                request.app.state, "sign_in_provider_names", frozenset()
            )
            linked = {method.kind for method in methods}
            # Accounts per provider (a provider without accounts counts as one).
            counts = {method.kind: max(len(method.accounts), 1) for method in methods}
            return {
                "methods": [
                    {
                        "kind": method.kind,
                        "added_at": method.added_at.isoformat() if method.added_at else None,
                        "last_used_at": (
                            method.last_used_at.isoformat() if method.last_used_at else None
                        ),
                        "removable": method.removable,
                        # Each linked account of a provider, oldest first.
                        "accounts": [
                            {
                                "id": str(account.id),
                                "added_at": (
                                    account.added_at.isoformat() if account.added_at else None
                                ),
                                "last_used_at": (
                                    account.last_used_at.isoformat()
                                    if account.last_used_at
                                    else None
                                ),
                                "removable": account.removable,
                                # Which account it is (owner, 19 Nov 2026); null until
                                # the account is next used to sign in.
                                "email": account.email,
                            }
                            for account in method.accounts
                        ],
                    }
                    for method in methods
                ],
                # Settings -> Connect: configured here and not yet on the account
                # (Google: another account may be added, up to MAX_PROVIDER_ACCOUNTS).
                "providers": {
                    provider: {
                        "linked": provider in linked,
                        "can_connect": provider in configured
                        and may_add_account(provider, counts.get(provider, 0)),
                    }
                    for provider in ("google", "apple", "facebook", "pulse")
                },
                # The Connect list: the providers offered here, in sign-in order.
                "available": [
                    {
                        "kind": provider,
                        "label": PROVIDER_LABELS[provider],
                        "connected": provider in linked,
                        "add_another": provider in linked
                        and may_add_account(provider, counts.get(provider, 0)),
                        # Shown when add_another is off because the limit is reached.
                        "at_limit": provider in MULTI_ACCOUNT_PROVIDERS
                        and counts.get(provider, 0) >= MAX_PROVIDER_ACCOUNTS,
                    }
                    for provider in ("google", "apple", "facebook", "pulse")
                    if provider in configured
                ],
                "fresh_sign_in": fresh,
                "fresh_minutes": int(FRESH_SIGN_IN.total_seconds() // 60),
                "max_accounts": MAX_PROVIDER_ACCOUNTS,
                # Every address that may get a sign-in code (12 Dec 2026): the main one
                # first, then each extra one; ``pending`` ones wait for their code.
                "email_addresses": [
                    {
                        "id": str(item.id) if item.id else None,
                        "email": item.email,
                        "main": item.main,
                        "signs_in": item.signs_in,
                        "pending": item.pending,
                        "added_at": item.added_at.isoformat() if item.added_at else None,
                        "last_used_at": (
                            item.last_used_at.isoformat() if item.last_used_at else None
                        ),
                        "removable": item.removable,
                    }
                    for item in await email_addresses(auth.database, actor.person_id)
                ],
                "max_emails": MAX_EXTRA_EMAILS,
            }

    async def _audit_email_change(
        auth: AuthenticatedTransaction,
        request: Request,
        *,
        action: str,
        reason: str,
        now: datetime,
    ) -> None:
        actor = auth.resolved.actor
        tenant_id = actor.tenant_id or settings.public_learner_tenant_id
        if tenant_id is None:
            raise _email_refusal("unavailable")
        event = await AuditRepository(auth.database).append(
            tenant_id=tenant_id,
            actor_person_id=actor.person_id,
            session_id=actor.session_id,
            action=action,
            resource_type="person",
            resource_id=actor.person_id,
            # The address itself stays out of the audit chain and the notice (which goes
            # to the main address and names only "Email code").
            payload={
                "provider": "email",
                "ip_address": client_identity(
                    request.scope,
                    trusted_proxy_addresses=settings.rate_limit_trusted_proxy_addresses,
                ),
            },
            reason=reason,
            now=now,
        )
        await enqueue_provider_notice(auth.database, event)

    @router.post("/emails/add", status_code=202)
    async def add_email(
        request: Request, response: Response, body: AddEmailRequest
    ) -> dict[str, Any]:
        async with account(request, response, write=True) as auth:
            actor = auth.resolved.actor
            now = datetime.now(UTC)
            if not await session_is_fresh(auth.database, actor.session_id, now):
                raise _email_refusal("fresh_sign_in")
            try:
                row = await start_add(
                    auth.database,
                    person_id=actor.person_id,
                    email=body.email,
                    now=now,
                    code_expires_at=now + EMAIL_LOGIN_CODE_TTL,
                )
            except PersonEmailError as error:
                raise _email_refusal(error.code) from None
            issue = await EmailLoginCodeService(
                auth.database,
                challenge_secret=settings.email_challenge_secret.get_secret_value(),
                audit_tenant_id=settings.operations_tenant_id,
            ).begin_link(email=row.email, now=now)
            if issue is None:
                # A code went out a moment ago, or this address hit its hourly limit; the
                # pending row's refresh rolls back with this refusal.
                raise _email_refusal("too_soon")
            await OutboxRepository(auth.database).enqueue(
                EventEnvelope(
                    name=EMAIL_LOGIN_REQUEST_EVENT,
                    category=EventCategory.OPERATIONAL,
                    aggregate_type="email_login_code",
                    aggregate_id=issue.challenge_id,
                    tenant_id=None,
                    payload={
                        "challenge_id": str(issue.challenge_id),
                        "generation_id": str(issue.generation_id),
                    },
                ),
                dedupe_key=f"identity-email-login:{issue.challenge_id}:{issue.generation_id}",
            )
            return {
                "pending": row.email,
                "expires_in_seconds": int(EMAIL_LOGIN_CODE_TTL.total_seconds()),
                "resend_after_seconds": int(EMAIL_LOGIN_RESEND_AFTER.total_seconds()),
            }

    @router.post("/emails/confirm")
    async def confirm_email(
        request: Request, response: Response, body: ConfirmEmailRequest
    ) -> dict[str, Any]:
        async with account(request, response, write=True) as auth:
            actor = auth.resolved.actor
            now = datetime.now(UTC)
            try:
                row = await pending_row(auth.database, actor.person_id, body.email)
            except PersonEmailError as error:
                raise _email_refusal(error.code) from None
            if row.code_expires_at is None or row.code_expires_at <= now:
                raise _email_refusal("wrong_code")
            matched = await EmailLoginCodeService(
                auth.database,
                challenge_secret=settings.email_challenge_secret.get_secret_value(),
                audit_tenant_id=settings.operations_tenant_id,
            ).consume_link(email=row.email, code=body.code, now=now)
            if matched:
                await confirm(row, now)
                await _audit_email_change(
                    auth,
                    request,
                    action=PROVIDER_CONNECTED_ACTION,
                    reason="The person added an email address to sign in with.",
                    now=now,
                )
                return {"added": row.email}
        # A wrong guess is counted against the code's attempt limit: the transaction above
        # ends normally so that count is kept, then the screen is told.
        raise _email_refusal("wrong_code")

    @router.post("/emails/{email_id}/remove")
    async def remove_email_address(
        request: Request, response: Response, email_id: UUID
    ) -> dict[str, Any]:
        async with account(request, response, write=True) as auth:
            actor = auth.resolved.actor
            now = datetime.now(UTC)
            waiting = next(
                (
                    item
                    for item in await email_addresses(auth.database, actor.person_id)
                    if item.id == email_id
                ),
                None,
            )
            try:
                removed = await remove_email(
                    auth.database,
                    person_id=actor.person_id,
                    session_id=actor.session_id,
                    email_id=email_id,
                    now=now,
                )
            except SignInMethodError as error:
                raise _email_refusal(error.code) from None
            if waiting is not None and waiting.signs_in:
                await _audit_email_change(
                    auth,
                    request,
                    action=PROVIDER_REMOVED_ACTION,
                    reason="The person removed an email address they signed in with.",
                    now=now,
                )
            return {"removed": removed}

    @router.post("/{provider}/remove")
    async def remove(
        request: Request,
        response: Response,
        provider: Literal["google", "apple", "facebook", "pulse"],
        account_id: UUID | None = None,
    ) -> dict[str, Any]:
        async with account(request, response, write=True) as auth:
            actor = auth.resolved.actor
            tenant_id = actor.tenant_id or settings.public_learner_tenant_id
            if tenant_id is None:
                raise HTTPException(503, "Sign-in methods are unavailable here.", headers=PRIVATE)
            now = datetime.now(UTC)
            try:
                await remove_provider(
                    auth.database,
                    person_id=actor.person_id,
                    session_id=actor.session_id,
                    provider=provider,
                    now=now,
                    account_id=account_id,
                )
            except SignInMethodError as error:
                status = 404 if error.code == "not_found" else 409
                raise HTTPException(
                    status,
                    {"code": error.code, "message": WORDS[error.code]},
                    headers=PRIVATE,
                ) from None
            event = await AuditRepository(auth.database).append(
                tenant_id=tenant_id,
                actor_person_id=actor.person_id,
                session_id=actor.session_id,
                action=PROVIDER_REMOVED_ACTION,
                resource_type="person",
                resource_id=actor.person_id,
                payload={
                    "provider": provider,
                    "ip_address": client_identity(
                        request.scope,
                        trusted_proxy_addresses=settings.rate_limit_trusted_proxy_addresses,
                    ),
                },
                reason=f"The person removed {PROVIDER_LABELS[provider]} sign-in.",
                now=now,
            )
            await enqueue_provider_notice(auth.database, event)
            if account_id is not None:
                return {"removed": provider, "account": str(account_id)}
            return {"removed": provider}

    app.include_router(router)
