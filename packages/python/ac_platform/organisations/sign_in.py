"""Verified sign-in joins use row state for idempotency, never command-ID scans."""

import logging
from datetime import UTC, datetime, timedelta
from typing import Final
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.application.settings import Settings
from ac_platform.audit.service import append_audit_event
from ac_platform.identity.models import Person, ProviderIdentity
from ac_platform.identity.person_emails import canonical, verified_emails
from ac_platform.identity.services import VerifiedProviderAssertion, normalize_email
from ac_platform.organisations.invitations import invitation_policies
from ac_platform.organisations.seats import seat_exempt
from ac_platform.organisations.usage import organisation_seats
from ac_platform.tenancy.models import (
    Membership,
    Organisation,
    OrganisationDomainSetting,
    OrganisationInvite,
    Tenant,
)

_LOGGER = logging.getLogger(__name__)
# Facebook names its person's email without saying it was checked (http/auth.py), so an
# address known only from a Facebook sign-up joins no organisation yet.
UNCHECKED_ISSUER: Final = "https://www.facebook.com"
# The sign-up that made an account links its provider at the same moment.
SIGN_UP: Final = timedelta(minutes=2)


async def join_at_sign_in_best_effort(
    database: AsyncSession,
    person_id: UUID,
    *,
    settings: Settings,
    assertion: VerifiedProviderAssertion | None = None,
    proved: str | None = None,
    internal_tester_policy: object = None,
) -> None:
    """``proved``: the address whose email code signed this person in just now."""
    try:
        async with database.begin_nested():
            await _join(database, person_id, settings, assertion, proved, internal_tester_policy)
    except Exception:
        # No email, domain, resolver response or exception content in logs.
        _LOGGER.warning("organisation_sign_in_join_failed")


async def _checked(
    database: AsyncSession, person: Person, emails: list[str], proved: str | None
) -> list[str]:
    """The addresses that may join this person to an organisation: all of them, except a
    main one that came with a Facebook sign-up, until this sign-in or another provider
    shows it is theirs."""
    main = canonical(person.email) if person.email else None
    if main is None or main not in emails or main == proved:
        return emails
    links = (
        await database.scalars(
            select(ProviderIdentity).where(ProviderIdentity.person_id == person.id)
        )
    ).all()
    signed_up_there = any(
        link.issuer == UNCHECKED_ISSUER and abs(link.created_at - person.created_at) <= SIGN_UP
        for link in links
    )
    checked = any(
        link.issuer != UNCHECKED_ISSUER and link.email and canonical(link.email) == main
        for link in links
    )
    return (
        [email for email in emails if email != main] if signed_up_there and not checked else emails
    )


async def _join(
    database: AsyncSession,
    person_id: UUID,
    settings: Settings,
    assertion: VerifiedProviderAssertion | None,
    proved: str | None,
    internal_tester_policy: object,
) -> None:
    person = await database.get(Person, person_id)
    if person is None or person.status != "active":
        return
    # Every address proven to be this person's: the main one and each extra one they linked
    # (owner, 12 Dec 2026: an invite to hr@ reaches the account that signs in with Gmail).
    emails = await verified_emails(database, person)
    if not emails:
        return
    if assertion is not None:
        if not assertion.email_verified or not assertion.email:
            return
        asserted = canonical(normalize_email(assertion.email))
        if asserted not in emails:
            return
        if (
            assertion.hosted_domain is not None
            and assertion.hosted_domain.lower() != asserted.rsplit("@", 1)[1]
        ):
            return
        proved = asserted
    emails = await _checked(database, person, emails, canonical(proved) if proved else None)
    domains = {address.rsplit("@", 1)[1] for address in emails}
    latest = (
        select(
            OrganisationDomainSetting.tenant_id,
            func.max(OrganisationDomainSetting.version).label("version"),
        )
        .group_by(OrganisationDomainSetting.tenant_id)
        .subquery()
    )
    domain_tenants = {
        row.tenant_id
        for row in await database.scalars(
            select(OrganisationDomainSetting).join(
                latest,
                (OrganisationDomainSetting.tenant_id == latest.c.tenant_id)
                & (OrganisationDomainSetting.version == latest.c.version),
            )
        )
        if row.auto_join and domains & set(row.verified_domains)
    }
    invite_tenants = set(
        await database.scalars(
            select(OrganisationInvite.tenant_id).where(
                func.lower(OrganisationInvite.email_normalized).in_(emails),
                OrganisationInvite.status == "pending",
            )
        )
    )
    # Match management commands' registry fence and deterministic lock order.
    organisations = await database.scalars(
        select(Organisation)
        .join(Tenant, Tenant.id == Organisation.tenant_id)
        .where(
            Organisation.tenant_id.in_(domain_tenants | invite_tenants),
            Organisation.tenant_id.not_in(
                [
                    value
                    for value in (settings.operations_tenant_id, settings.public_learner_tenant_id)
                    if value is not None
                ]
            ),
            Tenant.status == "active",
        )
        .order_by(Organisation.tenant_id)
        .with_for_update(of=Organisation)
    )
    for organisation in organisations:
        tenant_id = organisation.tenant_id
        invite = await database.scalar(
            select(OrganisationInvite)
            .where(
                OrganisationInvite.tenant_id == tenant_id,
                func.lower(OrganisationInvite.email_normalized).in_(emails),
                OrganisationInvite.status == "pending",
            )
            .order_by(OrganisationInvite.created_at, OrganisationInvite.id)
            .limit(1)
        )
        member = await database.get(Membership, (tenant_id, person_id))
        if invite is not None:
            policy = (await invitation_policies(database, [invite]))[invite.id]
            if policy.explicit_acceptance or policy.expired(datetime.now(UTC)):
                # The person must choose this invitation after sign-in. Domain
                # auto-join cannot bypass that choice or its reserved seat.
                continue
        if invite is None:
            current = await database.scalar(
                select(OrganisationDomainSetting)
                .where(OrganisationDomainSetting.tenant_id == tenant_id)
                .order_by(OrganisationDomainSetting.version.desc())
                .limit(1)
                .execution_options(populate_existing=True)
            )
            if (
                member is not None
                or current is None
                or not current.auto_join
                or not domains & set(current.verified_domains)
            ):
                continue
            if not seat_exempt(
                tenant_id, policy=internal_tester_policy, environment=settings.environment
            ):
                seats = await organisation_seats(database, tenant_id)
                if seats["active_members"] + seats["pending_invites"] + 1 > seats["total_seats"]:
                    _LOGGER.info("organisation_domain_auto_join_seats_full")
                    continue
        if member is not None and member.role == "owner":
            continue  # An old invite cannot remove the organisation's owner.
        reason = "domain_auto_join" if invite is None else "invite_accepted"
        role = "member" if invite is None else invite.role
        if member is None:
            member = Membership(tenant_id=tenant_id, person_id=person_id, role=role)
            database.add(member)
        else:
            member.role, member.status, member.ended_at = role, "active", None
            member.revision += 1
        if invite is not None:
            invite.status, invite.closed_at, invite.accepted_person_id = (
                "accepted",
                datetime.now(UTC),
                person_id,
            )
        await database.flush()
        await append_audit_event(
            database,
            tenant_id=tenant_id,
            actor_person_id=person_id,
            actor_type="person",
            action="organisation.member_joined",
            resource_type="organisation_membership",
            resource_id=person_id,
            payload={"role": role, "invite_id": None if invite is None else str(invite.id)},
            reason=reason,
        )
