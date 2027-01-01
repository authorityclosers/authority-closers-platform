"""Settings -> Security -> Sign-in methods: what can sign an account in, and removing one.

Orchestrator, 19 Oct 2026 (the owner wants it self-serve): the list shows email code,
password, Google, Apple and Facebook with when each was added and last used. A
provider can be removed only right after a fresh sign-in (10 minutes), never the
last way in, and every removal is audited and emailed (http/routes/sign_in_methods.py).

18 Nov 2026 (Wise Life: one person, two Google logins): Google may hold more than one
account. Each account is listed under its provider and can be removed on its own;
every account is a way in.

20 Nov 2026 (owner, 19 Nov: "more than one Gmail account to log in with"): up to
MAX_PROVIDER_ACCOUNTS Google accounts per person, each listed with the email Google
last gave for it (migration 0164) so the person can tell them apart.

12 Dec 2026 (owner: "like Vitals OS, let one account have multiple sign-ins"): extra
email addresses (person_emails, identity/person_emails.py). Each one that signs in is a
way in of its own, listed under ``email_addresses`` beside the main address.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal
from uuid import UUID

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.identity.application import has_platform_staff_membership
from ac_platform.identity.models import (
    PasswordCredential,
    Person,
    PersonEmail,
    PersonStatus,
    ProviderIdentity,
)
from ac_platform.identity.models import Session as IdentitySession
from ac_platform.identity.person_emails import extra_emails
from ac_platform.pulse.addresses import PULSE_PRODUCTION_ISSUER

Provider = Literal["google", "apple", "facebook", "pulse"]
MethodKind = Literal["email_code", "password", "google", "apple", "facebook", "pulse"]
PROVIDER_ISSUERS: dict[Provider, tuple[str, ...]] = {
    "google": ("https://accounts.google.com", "accounts.google.com"),
    "apple": ("https://appleid.apple.com",),
    "facebook": ("https://www.facebook.com",),
    # Each environment's Pulse; register_pulse_issuer adds a configured one not listed.
    "pulse": (
        PULSE_PRODUCTION_ISSUER,
        "https://pulse.estateautopilots.com",
        "https://pulse.authorityclosers.com",
        "https://pulse-staging.estateautopilots.com",
        "https://pulse-dev.estateautopilots.com",
    ),
}
FRESH_SIGN_IN = timedelta(minutes=10)
# Providers one person may connect more than one account of.
MULTI_ACCOUNT_PROVIDERS: frozenset[Provider] = frozenset({"google"})
# How many accounts of one such provider a person may connect (owner, 19 Nov 2026: work
# and personal Gmails; five covers a person in several companies).
MAX_PROVIDER_ACCOUNTS = 5


def register_pulse_issuer(issuer: str) -> None:
    """Count this environment's configured Pulse issuer as Pulse (a test or local one)."""
    if issuer not in PROVIDER_ISSUERS["pulse"]:
        PROVIDER_ISSUERS["pulse"] = (*PROVIDER_ISSUERS["pulse"], issuer)


class SignInMethodError(Exception):
    """A removal the rules refuse; ``code`` is what the screen explains."""

    def __init__(self, code: Literal["not_found", "fresh_sign_in", "last_method"]) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True, slots=True)
class ProviderAccount:
    """One linked provider account (one key) under its provider."""

    id: UUID
    added_at: datetime | None
    last_used_at: datetime | None
    removable: bool
    # The email the provider last gave for this account; None until it is next used.
    email: str | None = None


@dataclass(frozen=True, slots=True)
class EmailAddress:
    """One address that may get a sign-in code: the main one (``id`` None) or an extra one."""

    id: UUID | None
    email: str
    main: bool
    # Signs in now (the main one: verified; an extra one: proven or vouched for).
    signs_in: bool
    # An extra address whose code hasn't been confirmed yet.
    pending: bool
    added_at: datetime | None
    last_used_at: datetime | None
    removable: bool


@dataclass(frozen=True, slots=True)
class SignInMethod:
    kind: MethodKind
    added_at: datetime | None
    last_used_at: datetime | None
    removable: bool
    accounts: tuple[ProviderAccount, ...] = ()


def _provider_of(issuer: str) -> Provider | None:
    for provider, issuers in PROVIDER_ISSUERS.items():
        if issuer in issuers:
            return provider
    return None


async def _email_code_works(database: AsyncSession, person: Person) -> bool:
    """Email codes reach any active, verified account except platform staff."""

    return (
        person.status == PersonStatus.ACTIVE.value
        and person.email is not None
        and person.email_verified_at is not None
        and not await has_platform_staff_membership(database, person.id)
    )


async def _linked_ways_in(database: AsyncSession, person: Person) -> list[PersonEmail]:
    """The extra addresses that sign this person in (codes never reach platform staff)."""

    if person.status != PersonStatus.ACTIVE.value:
        return []
    rows = [row for row in await extra_emails(database, person.id) if row.signs_in]
    if rows and await has_platform_staff_membership(database, person.id):
        return []
    return rows


async def _ways_in(database: AsyncSession, person: Person) -> int:
    """Every way into the account: email codes to each address, password, provider keys."""

    email_code = await _email_code_works(database, person)
    password = await database.scalar(
        select(func.count())
        .select_from(PasswordCredential)
        .where(PasswordCredential.person_id == person.id)
    )
    keys = 0
    for issuer in await database.scalars(
        select(ProviderIdentity.issuer).where(ProviderIdentity.person_id == person.id)
    ):
        keys += int(_provider_of(issuer) is not None)
    return (
        int(email_code) + int(bool(password)) + keys + len(await _linked_ways_in(database, person))
    )


async def email_addresses(database: AsyncSession, person_id: UUID) -> list[EmailAddress]:
    """The main address first, then each extra one, oldest first."""

    person = await database.get(Person, person_id)
    if person is None:
        return []
    ways_in = await _ways_in(database, person)
    found: list[EmailAddress] = []
    if person.email:
        found.append(
            EmailAddress(
                id=None,
                email=person.email.lower(),
                main=True,
                signs_in=await _email_code_works(database, person),
                pending=False,
                added_at=person.email_verified_at,
                last_used_at=None,
                removable=False,
            )
        )
    linked = {row.id for row in await _linked_ways_in(database, person)}
    for row in await extra_emails(database, person.id):
        signs_in = row.id in linked
        found.append(
            EmailAddress(
                id=row.id,
                email=row.email,
                main=False,
                signs_in=signs_in,
                pending=not row.signs_in,
                added_at=row.verified_at or row.created_at,
                last_used_at=row.last_used_at,
                # A pending one can always be cancelled; a working one never if it is the
                # last way in.
                removable=(not signs_in) or ways_in > 1,
            )
        )
    return found


async def sign_in_methods(database: AsyncSession, person_id: UUID) -> list[SignInMethod]:
    person = await database.get(Person, person_id)
    if person is None:
        return []
    email_code = await _email_code_works(database, person)
    linked_emails = len(await _linked_ways_in(database, person))
    password = await database.scalar(
        select(PasswordCredential).where(PasswordCredential.person_id == person_id)
    )
    keys: dict[Provider, list[ProviderIdentity]] = {}
    for row in await database.scalars(
        select(ProviderIdentity)
        .where(ProviderIdentity.person_id == person_id)
        .order_by(ProviderIdentity.created_at, ProviderIdentity.id)
    ):
        kind = _provider_of(row.issuer)
        if kind is not None:
            keys.setdefault(kind, []).append(row)
    # Every linked account is a way in.
    ways_in = (
        int(email_code)
        + int(password is not None)
        + sum(len(rows) for rows in keys.values())
        + linked_emails
    )
    methods: list[SignInMethod] = []
    if email_code:
        methods.append(SignInMethod("email_code", None, None, removable=False))
    if password is not None:
        methods.append(SignInMethod("password", password.created_at, None, removable=False))
    for provider in ("google", "apple", "facebook", "pulse"):
        rows = keys.get(provider)
        if not rows:
            continue
        added = min((row.created_at for row in rows if row.created_at), default=None)
        used = max(
            (row.last_authenticated_at for row in rows if row.last_authenticated_at),
            default=None,
        )
        methods.append(
            SignInMethod(
                provider,
                added,
                used,
                # Removing the provider takes all its accounts: something must stay.
                removable=ways_in > len(rows),
                accounts=tuple(
                    ProviderAccount(
                        row.id,
                        row.created_at,
                        row.last_authenticated_at,
                        ways_in > 1,
                        row.email,
                    )
                    for row in rows
                ),
            )
        )
    return methods


async def provider_account_count(
    database: AsyncSession, person_id: UUID, provider: Provider
) -> int:
    """How many accounts of ``provider`` the person has connected."""

    return int(
        await database.scalar(
            select(func.count())
            .select_from(ProviderIdentity)
            .where(
                ProviderIdentity.person_id == person_id,
                ProviderIdentity.issuer.in_(PROVIDER_ISSUERS[provider]),
            )
        )
        or 0
    )


def may_add_account(provider: Provider, linked: int) -> bool:
    """Whether one more account of ``provider`` may be connected, given ``linked``."""

    if linked == 0:
        return True
    return provider in MULTI_ACCOUNT_PROVIDERS and linked < MAX_PROVIDER_ACCOUNTS


async def session_is_fresh(database: AsyncSession, session_id: UUID | None, now: datetime) -> bool:
    if session_id is None:
        return False
    created = await database.scalar(
        select(IdentitySession.created_at).where(IdentitySession.id == session_id)
    )
    if created is None:
        return False
    if created.tzinfo is None:
        created = created.replace(tzinfo=UTC)
    return timedelta(0) <= now - created <= FRESH_SIGN_IN


async def remove_provider(
    database: AsyncSession,
    *,
    person_id: UUID,
    session_id: UUID | None,
    provider: Provider,
    now: datetime,
    account_id: UUID | None = None,
) -> None:
    """Remove one provider (or one ``account_id`` of it), in the caller's transaction."""

    # The person row is the lock: two removals can't leave an account without a way in.
    person = await database.scalar(select(Person).where(Person.id == person_id).with_for_update())
    if person is None:
        raise SignInMethodError("not_found")
    if not await session_is_fresh(database, session_id, now):
        raise SignInMethodError("fresh_sign_in")
    methods = await sign_in_methods(database, person_id)
    target = next((method for method in methods if method.kind == provider), None)
    if target is None:
        raise SignInMethodError("not_found")
    if account_id is not None:
        account = next((item for item in target.accounts if item.id == account_id), None)
        if account is None:
            raise SignInMethodError("not_found")
        if not account.removable:
            raise SignInMethodError("last_method")
        await database.execute(
            delete(ProviderIdentity).where(
                ProviderIdentity.person_id == person_id,
                ProviderIdentity.id == account_id,
            )
        )
        return
    if not target.removable:
        raise SignInMethodError("last_method")
    await database.execute(
        delete(ProviderIdentity).where(
            ProviderIdentity.person_id == person_id,
            ProviderIdentity.issuer.in_(PROVIDER_ISSUERS[provider]),
        )
    )


async def remove_email(
    database: AsyncSession,
    *,
    person_id: UUID,
    session_id: UUID | None,
    email_id: UUID,
    now: datetime,
) -> str:
    """Remove one extra address (or cancel a pending one), in the caller's transaction;
    returns the removed address. A working address needs a fresh sign-in and never goes
    if it is the last way in."""

    person = await database.scalar(select(Person).where(Person.id == person_id).with_for_update())
    if person is None:
        raise SignInMethodError("not_found")
    row = next(
        (item for item in await email_addresses(database, person_id) if item.id == email_id),
        None,
    )
    if row is None:
        raise SignInMethodError("not_found")
    if row.signs_in:
        if not await session_is_fresh(database, session_id, now):
            raise SignInMethodError("fresh_sign_in")
        if not row.removable:
            raise SignInMethodError("last_method")
    await database.execute(
        delete(PersonEmail).where(PersonEmail.id == email_id, PersonEmail.person_id == person_id)
    )
    return row.email


__all__ = [
    "EmailAddress",
    "FRESH_SIGN_IN",
    "email_addresses",
    "remove_email",
    "MAX_PROVIDER_ACCOUNTS",
    "MULTI_ACCOUNT_PROVIDERS",
    "PROVIDER_ISSUERS",
    "ProviderAccount",
    "may_add_account",
    "provider_account_count",
    "register_pulse_issuer",
    "SignInMethod",
    "SignInMethodError",
    "remove_provider",
    "session_is_fresh",
    "sign_in_methods",
]
