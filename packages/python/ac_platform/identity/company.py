"""Company phone authentication. A client marker never supplies a membership."""

import re
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.application.settings import Settings
from ac_platform.identity.models import CompanyLogin, Person, Session
from ac_platform.identity.password_auth import (
    _DUMMY_PASSWORD_HASH,
    InvalidPasswordCredentials,
    PasswordPolicyError,
    _hash_password,
    _verify_password,
)
from ac_platform.identity.person_emails import verified_emails
from ac_platform.identity.services import CompanyScope, VerifiedProviderAssertion
from ac_platform.lead_desk.models import LeadDevice
from ac_platform.tenancy.models import (
    Membership,
    Organisation,
    OrganisationDomainSetting,
    OrganisationInvite,
    Tenant,
)
from ac_platform.tenancy.roles import ORG_ROLES

_MARK = re.compile(r"(?:^|\s)SalesXrayApp/\d\S*\s+SalesXrayCompany/1(?=\s|$)")


def company_platform(agent: str | None) -> str | None:
    if not agent or not _MARK.search(agent):
        return None
    return "ios" if re.search(r"\b(?:iPhone|iPad|iPod)\b", agent) else "android"


def login_name(value: str) -> str:
    name = value.strip(" ")
    if not 3 <= len(name) <= 64 or not re.fullmatch(r"[a-zA-Z0-9]+(?:[._-][a-zA-Z0-9]+)*", name):
        raise ValueError("Use 3 to 64 letters or digits, separated by dots, dashes or underscores.")
    return name.lower()


def provider_address(assertion: VerifiedProviderAssertion) -> str | None:
    if not assertion.email_verified or not assertion.email:
        return None
    address = assertion.email.strip().lower()
    if assertion.hosted_domain and assertion.hosted_domain.lower() != address.rsplit("@", 1)[-1]:
        return None
    return address


async def domain_allowed(
    db: AsyncSession, tenant_id: UUID, address: str, platform: str, settings: Settings
) -> bool:
    policy = getattr(settings.company_app_login_policy, platform, "company_only")
    if policy in {"invited_any", "member"}:
        return True
    domains = await db.scalar(
        select(OrganisationDomainSetting.verified_domains)
        .where(OrganisationDomainSetting.tenant_id == tenant_id)
        .order_by(OrganisationDomainSetting.version.desc())
        .limit(1)
    )
    return address.rsplit("@", 1)[-1] in (domains or ())


async def eligible_companies(
    db: AsyncSession, person_id: UUID, scope: CompanyScope, settings: Settings
) -> frozenset[UUID]:
    query = (
        select(Organisation.tenant_id)
        .join(Tenant, Tenant.id == Organisation.tenant_id)
        .join(Membership, Membership.tenant_id == Organisation.tenant_id)
        .where(
            Tenant.status == "active",
            Membership.person_id == person_id,
            Membership.status == "active",
            Membership.ended_at.is_(None),
            Membership.role.in_(ORG_ROLES),
            Tenant.id.not_in(
                [
                    v
                    for v in (settings.public_learner_tenant_id, settings.operations_tenant_id)
                    if v is not None
                ]
            ),
        )
    )
    if scope.login_id is not None:
        return frozenset(
            await db.scalars(
                query.join(CompanyLogin, CompanyLogin.tenant_id == Organisation.tenant_id).where(
                    CompanyLogin.id == scope.login_id,
                    CompanyLogin.person_id == person_id,
                    CompanyLogin.blocked_at.is_(None),
                    CompanyLogin.start_expires_at.is_(None),
                )
            )
        )
    person = await db.get(Person, person_id)
    if not person or not scope.email or scope.email not in await verified_emails(db, person):
        return frozenset()
    tenants = set(await db.scalars(query))
    if (
        not tenants
        or getattr(settings.company_app_login_policy, scope.platform, "company_only") == "member"
    ):
        return frozenset(tenants)
    accepted: set[UUID] = set()
    if getattr(settings.company_app_login_policy, scope.platform, "company_only") == "invited_any":
        accepted.update(
            await db.scalars(
                select(OrganisationInvite.tenant_id).where(
                    OrganisationInvite.tenant_id.in_(tenants),
                    OrganisationInvite.status == "accepted",
                    OrganisationInvite.accepted_person_id == person_id,
                    func.lower(OrganisationInvite.email_normalized) == scope.email,
                )
            )
        )
    rows = await db.execute(
        select(OrganisationDomainSetting.tenant_id, OrganisationDomainSetting.verified_domains)
        .where(OrganisationDomainSetting.tenant_id.in_(tenants))
        .order_by(OrganisationDomainSetting.tenant_id, OrganisationDomainSetting.version.desc())
    )
    latest: dict[UUID, list[str]] = {}
    for tenant, domains in rows:
        latest.setdefault(tenant, domains)
    domain = scope.email.rsplit("@", 1)[-1]
    return frozenset(accepted | {key for key, values in latest.items() if domain in values})


async def end_company_sessions(
    db: AsyncSession, tenant_id: UUID, person_id: UUID, *, issued_only: bool = False
) -> None:
    now = datetime.now(UTC)
    stmt = update(Session).where(
        Session.person_id == person_id,
        Session.company_platform.is_not(None),
        Session.selected_tenant_id == tenant_id,
        Session.revoked_at.is_(None),
    )
    if issued_only:
        stmt = stmt.where(Session.company_login_id.is_not(None))
    await db.execute(
        stmt.values(
            revoked_at=now,
            revocation_reason="Company access changed",
            revision=Session.revision + 1,
        )
    )
    await db.execute(
        delete(LeadDevice).where(
            LeadDevice.tenant_id == tenant_id, LeadDevice.person_id == person_id
        )
    )
    if not issued_only:
        await db.execute(
            update(CompanyLogin)
            .where(CompanyLogin.person_id == person_id, CompanyLogin.tenant_id == tenant_id)
            .values(blocked_at=now)
        )


async def authenticate_login(
    db: AsyncSession, login: str, password: str, replacement: str | None
) -> CompanyLogin:
    """No session on first use until the member sets a different password."""
    name = login_name(login)
    row = await db.scalar(select(CompanyLogin).where(CompanyLogin.login == name).with_for_update())
    valid = await _verify_password(password, row.password_hash if row else _DUMMY_PASSWORD_HASH)
    if (
        not valid
        or not row
        or row.blocked_at
        or (row.start_expires_at and row.start_expires_at.replace(tzinfo=UTC) <= datetime.now(UTC))
    ):
        raise InvalidPasswordCredentials("Company login or password is not valid.")
    if replacement is not None:
        if row.start_expires_at is None or replacement == password:
            raise PasswordPolicyError("Choose a different password.")
        row.password_hash = await _hash_password(replacement)
        row.start_expires_at = None
        await db.flush()
    return row


async def active_company_login(
    db: AsyncSession, tenant_id: UUID, person_id: UUID, *, login_id: UUID | None = None
) -> bool:
    """Recheck company credentials for work that runs after request admission."""
    query = (
        select(CompanyLogin.id)
        .join(Organisation, Organisation.tenant_id == CompanyLogin.tenant_id)
        .where(
            CompanyLogin.person_id == person_id,
            CompanyLogin.tenant_id == tenant_id,
            CompanyLogin.blocked_at.is_(None),
            CompanyLogin.start_expires_at.is_(None),
        )
    )
    if login_id is not None:
        query = query.where(CompanyLogin.id == login_id)
    return await db.scalar(query) is not None
