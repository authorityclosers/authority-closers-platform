"""Session/record/field-bound reveal leases, dormant until protected integration.

Ported TTL/reason/expiry logic: Growth OS privacy-controls.ts @67bc5d1c.
SX adds a hard cap, current canonical checks, permission rechecks and immutable
receipts. A lease never supplies baseline permission, an export or a PII value.
All writes and the caller's protected read share one caller-owned transaction.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from sqlalchemy import exists, insert, select
from sqlalchemy.orm import Session

from ac_platform.identity.models import Person
from ac_platform.identity.models import Session as AuthSession
from ac_platform.lead_desk.models import Lead
from ac_platform.lead_desk.reveal_models import reveal_receipts, reveal_sessions
from ac_platform.tenancy.models import Membership, Tenant

MAX_TTL_MINUTES = 15
FIELDS = frozenset({"phone", "email"})
REASONS = frozenset({"CALL_FOLLOW_UP", "CONTACT_CHECK", "CUSTOMER_REQUEST"})


class RevealDenied(PermissionError):
    def __init__(self) -> None:
        super().__init__("This field is unavailable.")


@dataclass(frozen=True, slots=True)
class RevealScope:
    tenant_id: UUID
    actor_person_id: UUID
    session_id: UUID
    lead_id: UUID
    field_id: str


@dataclass(frozen=True, slots=True)
class RevealSession:
    id: UUID
    scope: RevealScope
    reason_code: str
    created_at: datetime
    expires_at: datetime


# A server adapter must run integrated L3-01's current field/record policy here.
# No adapter means deny. Never bind this to a browser or cached actor claim.
PermissionCheck = Callable[[Session, RevealScope, datetime], bool]


def _utc(at: datetime) -> datetime:
    if at.tzinfo is None or at.utcoffset() is None:
        raise ValueError("Use a time with a time zone.")
    return at.astimezone(UTC)


def _stored_utc(at: datetime) -> datetime:
    # SQLite drops timezone information; PostgreSQL TIMESTAMPTZ does not.
    return at.replace(tzinfo=UTC) if at.tzinfo is None else at.astimezone(UTC)


def _require_current(
    db: Session, scope: RevealScope, now: datetime, permission: PermissionCheck | None
) -> None:
    # Column selects bypass an ORM identity-map's cached status/role. No PII is selected.
    current = db.scalar(
        select(Person.id)
        .join(AuthSession, AuthSession.person_id == Person.id)
        .join(Membership, Membership.person_id == Person.id)
        .join(Tenant, Tenant.id == Membership.tenant_id)
        .join(Lead, Lead.tenant_id == Tenant.id)
        .where(
            Person.id == scope.actor_person_id,
            Person.status == "active",
            AuthSession.id == scope.session_id,
            AuthSession.audience == "account",
            AuthSession.selected_tenant_id == scope.tenant_id,
            AuthSession.revoked_at.is_(None),
            AuthSession.created_at <= now,
            AuthSession.expires_at > now,
            Membership.tenant_id == scope.tenant_id,
            Membership.status == "active",
            Membership.ended_at.is_(None),
            Membership.role.in_(("owner", "admin", "manager", "member", "viewer")),
            Tenant.status == "active",
            Lead.id == scope.lead_id,
            Lead.binned_at.is_(None),
            Lead.test_data.is_(False),
        )
    )
    if (
        current is None
        or scope.field_id not in FIELDS
        or permission is None
        or permission(db, scope, now) is not True
    ):
        raise RevealDenied()


def _receipt(db: Session, reveal: RevealSession, action: str, now: datetime) -> None:
    db.execute(
        insert(reveal_receipts).values(
            id=uuid4(),
            tenant_id=reveal.scope.tenant_id,
            reveal_id=reveal.id,
            action=action,
            occurred_at=now,
        )
    )


def create_reveal(
    db: Session,
    scope: RevealScope,
    *,
    reason_code: str,
    now: datetime,
    ttl_minutes: int = MAX_TTL_MINUTES,
    permission: PermissionCheck | None = None,
) -> RevealSession:
    now = _utc(now)
    reason = reason_code.strip().upper()
    if reason not in REASONS:
        raise ValueError("Choose a reason for viewing this field.")
    if type(ttl_minutes) is not int or not 1 <= ttl_minutes <= MAX_TTL_MINUTES:
        raise ValueError("Reveal time must be from 1 to 15 minutes.")
    _require_current(db, scope, now, permission)
    reveal = RevealSession(uuid4(), scope, reason, now, now + timedelta(minutes=ttl_minutes))
    # A failed receipt cannot leave a usable lease even if the caller catches it.
    with db.begin_nested():
        db.execute(
            insert(reveal_sessions).values(
                id=reveal.id,
                tenant_id=scope.tenant_id,
                actor_person_id=scope.actor_person_id,
                session_id=scope.session_id,
                lead_id=scope.lead_id,
                field_id=scope.field_id,
                reason_code=reason,
                created_at=now,
                expires_at=reveal.expires_at,
            )
        )
        _receipt(db, reveal, "CREATED", now)
    return reveal


def _load_locked(db: Session, reveal_id: UUID, scope: RevealScope) -> RevealSession:
    row = (
        db.execute(
            select(reveal_sessions)
            .where(
                reveal_sessions.c.id == reveal_id,
                reveal_sessions.c.tenant_id == scope.tenant_id,
                reveal_sessions.c.actor_person_id == scope.actor_person_id,
                reveal_sessions.c.session_id == scope.session_id,
                reveal_sessions.c.lead_id == scope.lead_id,
                reveal_sessions.c.field_id == scope.field_id,
            )
            .with_for_update()
        )
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise RevealDenied()
    return RevealSession(
        row["id"],
        scope,
        row["reason_code"],
        _stored_utc(row["created_at"]),
        _stored_utc(row["expires_at"]),
    )


def _revoked(db: Session, reveal_id: UUID) -> bool:
    return bool(
        db.scalar(
            select(
                exists().where(
                    reveal_receipts.c.reveal_id == reveal_id, reveal_receipts.c.action == "REVOKED"
                )
            )
        )
    )


def require_reveal(
    db: Session,
    reveal_id: UUID,
    scope: RevealScope,
    *,
    now: datetime,
    purpose: str,
    permission: PermissionCheck | None = None,
) -> RevealSession:
    """Check immediately before the protected detail projection; never cache result."""
    now = _utc(now)
    if purpose != "detail":
        raise RevealDenied()
    reveal = _load_locked(db, reveal_id, scope)
    if (
        not reveal.created_at <= now < reveal.expires_at
        or reveal.expires_at - reveal.created_at > timedelta(minutes=MAX_TTL_MINUTES)
        or reveal.reason_code not in REASONS
        or _revoked(db, reveal_id)
    ):
        raise RevealDenied()
    _require_current(db, scope, now, permission)
    _receipt(db, reveal, "USED", now)
    return reveal


def revoke_reveal(db: Session, reveal_id: UUID, scope: RevealScope, *, now: datetime) -> None:
    """An exact-bound lease holder can reduce access even after losing permission.

    No user or field values are returned. Logout already prevents all use. A
    protected endpoint must authenticate this actor; guessing an ID grants nothing.
    """
    now = _utc(now)
    reveal = _load_locked(db, reveal_id, scope)
    if not _revoked(db, reveal_id):
        _receipt(db, reveal, "REVOKED", now)
