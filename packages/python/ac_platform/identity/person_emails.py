"""One account, several sign-ins: the email addresses a person signs in with (owner, 12 Dec
2026: "like Vitals OS, let one account have multiple sign-ins"; Ankita signed in with her
Gmail while her workspace knew her as hr@estateautopilots.com, a second person).

A person's main address stays ``persons.email``. Each extra address is a ``person_emails``
row (migration 0174). This module is the one place that answers "whose address is this?":

- email-code sign-in (``email_login.py``) opens the account an address belongs to;
- a Google sign-in whose verified email is an extra address joins that account;
- invitations, sign-in joins and operator adds match a person by any of their addresses, so a
  second person is no longer made for the same human.

Adding an address in Settings -> Sign-in methods: ``start_add`` keeps a pending row and sends
the address the same 6-digit email code sign-in uses (same limits); ``confirm_add`` checks the
code and only then does the address sign in. An address that is someone else's (their main
address, or an extra one) is refused with ``in_use``, never linked or merged. ``remove`` takes
an extra address off after a fresh sign-in, never the last way in. An audited operator merge
or link (``admin_actions/people_merge.py``) may vouch for an address instead of a code.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Final, Literal
from uuid import UUID

from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.identity.models import (
    Person,
    PersonEmail,
    PersonEmailSource,
    PersonStatus,
    ProviderIdentity,
)
from ac_platform.identity.password_auth import EMAIL_MAX_LENGTH, normalize_email

# Extra addresses one person may hold (main address aside): work, personal, an old one.
MAX_EXTRA_EMAILS = 5
# Facebook names its person's email without saying it was checked (http/auth.py), so an
# address known only from a Facebook sign-up waits for a sign-in code or another provider.
UNCHECKED_ISSUER: Final = "https://www.facebook.com"
# The sign-up that made an account links its provider at the same moment.
SIGN_UP: Final = timedelta(minutes=2)
# It also dates the address then; a code that reaches the address dates it anew.
SAME_MOMENT: Final = timedelta(seconds=5)


class PersonEmailError(Exception):
    """A change the rules refuse; ``code`` is what the screen explains."""

    def __init__(
        self,
        code: Literal[
            "invalid",
            "in_use",
            "already_yours",
            "limit",
            "not_found",
            "wrong_code",
            "too_soon",
            "fresh_sign_in",
            "last_method",
            "unavailable",
        ],
    ) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True, slots=True)
class EmailOwner:
    """Who an address belongs to: ``person`` (None when nobody), and the extra-address row
    when it is not the person's main address. ``pending`` is an address someone is adding
    whose code has not been confirmed yet (it signs nobody in)."""

    person: Person | None
    row: PersonEmail | None = None
    pending: bool = False


def canonical(email: str) -> str:
    """The stored form of an address (lower case); ValueError when it is not one."""

    value = normalize_email(email).lower()
    if len(value) > EMAIL_MAX_LENGTH or "@" not in value:
        raise ValueError("email is not valid")
    return value


async def owner_of(
    database: AsyncSession,
    email: str,
    *,
    now: datetime | None = None,
    lock: bool = False,
) -> EmailOwner:
    """Whose address ``email`` is. A pending row whose code has expired is released (deleted)
    when ``now`` is given, so an abandoned add never holds an address."""

    try:
        value = canonical(email)
    except ValueError:
        return EmailOwner(None)
    query = select(Person).where(func.lower(Person.email) == value)
    if lock:
        query = query.with_for_update()
    person = await database.scalar(query)
    if person is not None:
        return EmailOwner(person)
    row_query = select(PersonEmail).where(PersonEmail.email == value)
    if lock:
        row_query = row_query.with_for_update()
    row = await database.scalar(row_query)
    if row is None:
        return EmailOwner(None)
    if not row.signs_in:
        expired = row.code_expires_at is None or (now is not None and row.code_expires_at <= now)
        if expired and now is not None:
            await database.delete(row)
            await database.flush()
            return EmailOwner(None)
        return EmailOwner(None, row, pending=True)
    query = select(Person).where(Person.id == row.person_id)
    if lock:
        query = query.with_for_update()
    return EmailOwner(await database.scalar(query), row)


async def person_for_email(database: AsyncSession, email: str) -> Person | None:
    """The person an address belongs to (main address, or an extra one that signs in)."""

    return (await owner_of(database, email)).person


async def extra_emails(database: AsyncSession, person_id: UUID) -> list[PersonEmail]:
    """A person's extra addresses, oldest first (pending ones too)."""

    return list(
        await database.scalars(
            select(PersonEmail)
            .where(PersonEmail.person_id == person_id)
            .order_by(PersonEmail.created_at, PersonEmail.id)
        )
    )


async def verified_emails(database: AsyncSession, person: Person) -> list[str]:
    """Every address proven to be this person's: the main one once verified, and each extra
    one that signs in. Invitations and sign-in joins match any of them."""

    found: list[str] = []
    if person.email and person.email_verified_at is not None:
        found.append(canonical(person.email))
    for row in await extra_emails(database, person.id):
        if row.signs_in and row.email not in found:
            found.append(row.email)
    return found


def _utc(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


async def unchecked_main(database: AsyncSession, person: Person) -> str | None:
    """The person's main address while only the Facebook sign-up that made the account names
    it: no sign-in code has reached it since, and no other provider names it."""

    if not person.email or person.email_verified_at is None:
        return None
    main, dated = canonical(person.email), _utc(person.email_verified_at)
    links = (
        await database.scalars(
            select(ProviderIdentity).where(ProviderIdentity.person_id == person.id)
        )
    ).all()
    signed_up_there = any(
        link.issuer == UNCHECKED_ISSUER
        and abs(_utc(link.created_at) - _utc(person.created_at)) <= SIGN_UP
        and dated - _utc(link.created_at) <= SAME_MOMENT
        for link in links
    )
    named_elsewhere = any(
        link.issuer != UNCHECKED_ISSUER and link.email and canonical(link.email) == main
        for link in links
    )
    return main if signed_up_there and not named_elsewhere else None


async def mark_used(row: PersonEmail, now: datetime) -> None:
    """An extra address just signed its person in: it is proven now."""

    if row.verified_at is None:
        row.verified_at = now
    row.last_used_at = now
    row.revision += 1


async def start_add(
    database: AsyncSession,
    *,
    person_id: UUID,
    email: str,
    now: datetime,
    code_expires_at: datetime,
) -> PersonEmail:
    """Keep a pending address for ``person_id``; the caller then sends its code.

    Refuses an address that is anyone's already (``in_use``) or the person's own
    (``already_yours``), and more than MAX_EXTRA_EMAILS extra addresses (``limit``).
    """

    try:
        value = canonical(email)
    except ValueError:
        raise PersonEmailError("invalid") from None
    person = await database.scalar(select(Person).where(Person.id == person_id).with_for_update())
    if person is None or person.status != PersonStatus.ACTIVE.value:
        raise PersonEmailError("unavailable")
    owner = await owner_of(database, value, now=now, lock=True)
    if owner.person is not None:
        raise PersonEmailError("already_yours" if owner.person.id == person_id else "in_use")
    if owner.pending and owner.row is not None:
        if owner.row.person_id != person_id:
            raise PersonEmailError("in_use")
        # Asking again for one's own pending address refreshes it.
        owner.row.code_sent_at, owner.row.code_expires_at = now, code_expires_at
        owner.row.revision += 1
        await database.flush()
        return owner.row
    count = await database.scalar(
        select(func.count()).select_from(PersonEmail).where(PersonEmail.person_id == person_id)
    )
    if int(count or 0) >= MAX_EXTRA_EMAILS:
        raise PersonEmailError("limit")
    row = PersonEmail(
        person_id=person_id,
        email=value,
        source=PersonEmailSource.ADDED.value,
        created_at=now,
        code_sent_at=now,
        code_expires_at=code_expires_at,
    )
    try:
        async with database.begin_nested():
            database.add(row)
            await database.flush()
    except IntegrityError:
        # Someone took the address a moment ago.
        raise PersonEmailError("in_use") from None
    return row


async def pending_row(database: AsyncSession, person_id: UUID, email: str) -> PersonEmail:
    """This person's pending address ``email``, locked; ``not_found`` otherwise."""

    try:
        value = canonical(email)
    except ValueError:
        raise PersonEmailError("invalid") from None
    row = await database.scalar(
        select(PersonEmail)
        .where(PersonEmail.person_id == person_id, PersonEmail.email == value)
        .with_for_update()
    )
    if row is None or row.signs_in:
        raise PersonEmailError("not_found")
    return row


async def confirm(row: PersonEmail, now: datetime) -> PersonEmail:
    """The code proved the mailbox: the address signs this person in from now on."""

    row.verified_at = now
    row.code_sent_at = None
    row.code_expires_at = None
    row.revision += 1
    return row


async def link_vouched(
    database: AsyncSession,
    *,
    person_id: UUID,
    email: str,
    source: Literal["merge", "operator"],
    now: datetime,
    verified_at: datetime | None,
) -> PersonEmail:
    """An audited operator merge or link adds an address without a code. Refuses an address
    that is anyone else's (``in_use``) or already this person's (``already_yours``)."""

    value = canonical(email)
    owner = await owner_of(database, value, now=now, lock=True)
    if owner.person is not None:
        raise PersonEmailError("already_yours" if owner.person.id == person_id else "in_use")
    if owner.pending and owner.row is not None:
        if owner.row.person_id != person_id:
            raise PersonEmailError("in_use")
        await database.delete(owner.row)
        await database.flush()
    row = PersonEmail(
        person_id=person_id,
        email=value,
        source=source,
        created_at=now,
        verified_at=verified_at,
    )
    database.add(row)
    await database.flush()
    return row


async def remove_extra(
    database: AsyncSession,
    *,
    person_id: UUID,
    email_id: UUID,
) -> PersonEmail:
    """Delete one extra address of this person (the caller checked freshness and that
    another way in stays). Returns the removed row's last state."""

    row = await database.scalar(
        select(PersonEmail)
        .where(PersonEmail.id == email_id, PersonEmail.person_id == person_id)
        .with_for_update()
    )
    if row is None:
        raise PersonEmailError("not_found")
    await database.execute(delete(PersonEmail).where(PersonEmail.id == row.id))
    return row


__all__ = [
    "MAX_EXTRA_EMAILS",
    "UNCHECKED_ISSUER",
    "EmailOwner",
    "PersonEmailError",
    "canonical",
    "confirm",
    "extra_emails",
    "link_vouched",
    "mark_used",
    "owner_of",
    "pending_row",
    "person_for_email",
    "remove_extra",
    "start_add",
    "unchecked_main",
    "verified_emails",
]
