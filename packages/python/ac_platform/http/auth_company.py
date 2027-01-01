"""Apply company scope to both read-only and writing requests."""

from dataclasses import replace
from uuid import UUID

from fastapi import HTTPException, Request
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.application.settings import Settings
from ac_platform.identity.application import AsyncIdentityApplication, ResolvedActorContext
from ac_platform.identity.company import company_platform, eligible_companies
from ac_platform.identity.models import Session
from ac_platform.identity.services import (
    CompanyScope,
    InvalidSessionTokenError,
    IssuedSession,
    TenantScopeDeniedError,
)

_ENTRY = {
    "/v1/context",
    "/v1/me",
    "/v1/me/workspaces",
    "/v1/me/sales-xray-workspaces",
    "/v1/auth/google/completion",
    "/v1/organisation/invites",
    "/v1/me/company-access",
}
_CRM = (
    "/v1/lead-desk",
    "/v1/sales-xray",
    "/v1/native",
    "/v1/conversation/acquisition",
    "/v1/conversation/prospects",
    "/v1/me/sales-xray-workspaces",
    "/v1/people",
    "/v1/me/app-updates",
    "/v1/me/coaching",
    "/v1/bug-reports",
    "/v1/updates",
    "/v1/telemetry",
    "/v1/notifications",
)


def allowed_route(path: str, method: str, scope: CompanyScope, selected: bool) -> bool:
    invite = path.startswith("/v1/organisation/invites/") and path.endswith("/accept")
    if path == "/v1/organisation/invites" or invite:
        return scope.login_id is None
    if path == "/v1/me/account-deletion":
        return method in {"GET", "POST"} and (scope.login_id is None or selected)
    if path in _ENTRY:
        return True
    if not selected or path.startswith(
        (
            "/v1/organisation/billing",
            "/v1/organisation/usage",
            "/v1/me/analysis-time",
            "/v1/organisation/seats",
            "/v1/billing",
            "/v1/checkout",
            "/v1/orders",
            "/v1/subscriptions",
            "/v1/payments",
            "/v1/invoices",
            "/v1/credit-notes",
            "/v1/platform/billing",
            "/v1/me/usage",
            "/v1/me/billing",
            "/v1/me/plan",
        )
    ):
        return False
    if scope.login_id is None:
        return not (path == "/v1/organisation" and method == "POST")
    if path.startswith("/v1/sales-xray/ask-dipak/conversations"):
        return False
    # A password controlled by a company is never an account-management credential.
    if method == "PUT" and path == "/v1/me/sales-xray-profile":
        return True
    if method == "GET" and (
        path == "/v1/organisation"
        or path.startswith(
            ("/v1/organisation/members", "/v1/me/sales-xray-profile", "/v1/me/consent")
        )
    ):
        return True
    return any(path == root or path.startswith(root + "/") for root in _CRM)


async def admit_company(
    request: Request, db: AsyncSession, resolved: ResolvedActorContext, settings: Settings
) -> ResolvedActorContext:
    scope = resolved.company
    platform = company_platform(request.headers.get("user-agent"))
    if scope is None:
        if platform:
            raise InvalidSessionTokenError("Sign in with your company account.")
        return resolved
    if platform and platform != scope.platform:
        raise InvalidSessionTokenError("Sign in again on this phone.")
    actor = resolved.actor
    allowed = await eligible_companies(db, actor.person_id, scope, settings)
    if actor.tenant_id is not None and actor.tenant_id not in allowed:
        raise InvalidSessionTokenError("Company access ended.")
    if not allowed_route(request.url.path, request.method, scope, actor.tenant_id is not None):
        raise HTTPException(403, "Ask your administrator.")
    return replace(
        resolved, companies=allowed, actor=replace(actor, company_login=scope.login_id is not None)
    )


async def issue_phone(
    db: AsyncSession,
    identity: AsyncIdentityApplication,
    request: Request,
    settings: Settings,
    person_id: UUID,
    scope: CompanyScope,
) -> IssuedSession:
    if scope.login_id is None and not scope.email:
        raise InvalidSessionTokenError("Use a verified sign-in method.")
    allowed = await eligible_companies(db, person_id, scope, settings)
    if scope.login_id and not allowed:
        raise TenantScopeDeniedError("Ask your administrator.")
    selected = next(iter(allowed)) if len(allowed) == 1 else None
    if len(allowed) > 1:
        selected = await db.scalar(
            select(Session.selected_tenant_id)
            .where(
                Session.person_id == person_id,
                Session.company_platform.is_not(None),
                Session.company_login_id.is_(None),
                Session.selected_tenant_id.in_(allowed),
            )
            .order_by(func.coalesce(Session.last_seen_at, Session.created_at).desc())
            .limit(1)
        )
    return await identity.issue_company_session(
        person_id,
        scope,
        tenant_id=selected,
        user_agent=request.headers.get("user-agent"),
        ip_address=request.client.host if request.client else None,
    )
