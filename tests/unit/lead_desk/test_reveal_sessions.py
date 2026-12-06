"""Synthetic DB-backed core acceptance, including the approved source TTL case."""

from collections.abc import Iterator
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import create_engine, event, func, insert, select, update
from sqlalchemy.orm import Session

from ac_platform.db.base import Base
from ac_platform.identity.models import Person
from ac_platform.identity.models import Session as AuthSession
from ac_platform.lead_desk import reveal_sessions as core
from ac_platform.lead_desk.models import Lead
from ac_platform.lead_desk.reveal_models import metadata, reveal_receipts, reveal_sessions
from ac_platform.tenancy.models import Membership, Tenant

NOW = datetime(2026, 5, 9, 10, tzinfo=UTC)
SCOPE = core.RevealScope(UUID(int=101), UUID(int=201), UUID(int=301), UUID(int=401), "phone")


def allow(_db: Session, _scope: core.RevealScope, _now: datetime) -> bool:
    return True


@pytest.fixture
def db() -> Iterator[Session]:
    engine = create_engine("sqlite:///:memory:")
    with engine.begin() as conn:
        conn.exec_driver_sql("PRAGMA foreign_keys=ON")
        Base.metadata.create_all(
            conn,
            tables=[
                Person.__table__,
                Tenant.__table__,
                Membership.__table__,
                AuthSession.__table__,
                Lead.__table__,
            ],
        )
        metadata.create_all(conn)
    with Session(engine) as session:
        session.execute(insert(Person), {"id": SCOPE.actor_person_id, "status": "active"})
        session.execute(
            insert(Tenant), {"id": SCOPE.tenant_id, "slug": "synthetic", "name": "Test"}
        )
        session.execute(
            insert(Membership),
            {
                "tenant_id": SCOPE.tenant_id,
                "person_id": SCOPE.actor_person_id,
                "role": "member",
                "status": "active",
            },
        )
        session.execute(
            insert(AuthSession),
            {
                "id": SCOPE.session_id,
                "person_id": SCOPE.actor_person_id,
                "token_hash": bytes(32),
                "created_at": NOW - timedelta(hours=1),
                "expires_at": NOW + timedelta(days=1),
                "selected_tenant_id": SCOPE.tenant_id,
            },
        )
        session.execute(
            insert(Lead),
            {
                "id": SCOPE.lead_id,
                "tenant_id": SCOPE.tenant_id,
                "revision": 1,
                "source": "synthetic",
                "payload": {},
                "name": "Synthetic Contact",
                "phone": "+12025550101",
                "email": "synthetic@example.invalid",
                "stage": "new",
                "owner_person_id": SCOPE.actor_person_id,
                "assigned_at": NOW,
                "attempts": 0,
                "calls": 0,
                "repeats": 0,
                "test_data": False,
                "created_at": NOW,
                "updated_at": NOW,
            },
        )
        session.commit()
        yield session
    engine.dispose()


def make(db: Session, **overrides: object) -> core.RevealSession:
    options = {"reason_code": " call_follow_up ", "now": NOW, "permission": allow, **overrides}
    return core.create_reveal(db, SCOPE, **options)  # type: ignore[arg-type]


def use(db: Session, reveal: core.RevealSession, **overrides: object) -> core.RevealSession:
    options = {"now": NOW, "purpose": "detail", "permission": allow, **overrides}
    return core.require_reveal(db, reveal.id, reveal.scope, **options)  # type: ignore[arg-type]


def test_ported_fifteen_minute_reveal_case_and_exact_boundaries(db: Session) -> None:
    # privacy-controls.test.ts @67bc5d1c: 10:00 -> 10:15, active 10:14, inactive 10:16.
    reveal = make(db)
    assert reveal.reason_code == "CALL_FOLLOW_UP"
    assert reveal.expires_at == datetime(2026, 5, 9, 10, 15, tzinfo=UTC)
    assert use(db, reveal, now=NOW + timedelta(minutes=14)) == reveal
    for at in [NOW - timedelta(microseconds=1), reveal.expires_at, NOW + timedelta(minutes=16)]:
        with pytest.raises(core.RevealDenied, match=r"^This field is unavailable\.$"):
            use(db, reveal, now=at)


@pytest.mark.parametrize("ttl", [0, -1, 16, 99999, True, 1.5, "15", None])
def test_invalid_ttl_never_creates_a_lease(db: Session, ttl: object) -> None:
    with pytest.raises(ValueError, match="1 to 15"):
        make(db, ttl_minutes=ttl)
    assert db.scalar(select(func.count()).select_from(reveal_sessions)) == 0


@pytest.mark.parametrize("reason", ["", "  ", "arbitrary@example.invalid", "x" * 500])
def test_reason_is_an_allowlisted_code_never_free_text(db: Session, reason: str) -> None:
    with pytest.raises(ValueError, match="Choose a reason"):
        make(db, reason_code=reason)


@pytest.mark.parametrize("purpose", ["export", "export_basic", "export_full", "ai", "list", ""])
def test_no_reuse_for_export_ai_or_collections(db: Session, purpose: str) -> None:
    reveal = make(db)
    with pytest.raises(core.RevealDenied):
        use(db, reveal, purpose=purpose)


@pytest.mark.parametrize(
    "field,value",
    [
        ("tenant_id", UUID(int=999)),
        ("actor_person_id", UUID(int=999)),
        ("session_id", UUID(int=999)),
        ("lead_id", UUID(int=999)),
        ("field_id", "email"),
    ],
)
def test_lease_cannot_move_to_another_scope(db: Session, field: str, value: object) -> None:
    reveal = make(db)
    scope = replace(SCOPE, **{field: value})
    with pytest.raises(core.RevealDenied):
        core.require_reveal(db, reveal.id, scope, now=NOW, purpose="detail", permission=allow)
    with pytest.raises(core.RevealDenied):
        core.revoke_reveal(db, reveal.id, scope, now=NOW)


@pytest.mark.parametrize(
    "table,changes",
    [
        (Person.__table__, {"status": "suspended"}),
        (Tenant.__table__, {"status": "suspended"}),
        (Membership.__table__, {"status": "inactive", "ended_at": NOW}),
        (Membership.__table__, {"role": "finance"}),
        (AuthSession.__table__, {"revoked_at": NOW}),
        (AuthSession.__table__, {"expires_at": NOW}),
        (AuthSession.__table__, {"selected_tenant_id": None}),
        (Lead.__table__, {"binned_at": NOW}),
        (Lead.__table__, {"test_data": True}),
    ],
)
def test_each_use_reloads_canonical_state(
    db: Session, table: object, changes: dict[str, object]
) -> None:
    reveal = make(db)
    # Prime the identity map; subsequent SQL must still observe the revocation.
    cached = db.get(Person, SCOPE.actor_person_id)
    assert cached is not None
    db.execute(update(table).values(**changes))  # type: ignore[arg-type]
    with pytest.raises(core.RevealDenied):
        use(db, reveal)
    with pytest.raises(core.RevealDenied):
        make(db)


def test_permission_is_rechecked_and_missing_adapter_denies(db: Session) -> None:
    with pytest.raises(core.RevealDenied):
        make(db, permission=None)
    reveal = make(db)
    for permission in [None, lambda *_: False, lambda *_: "true"]:
        with pytest.raises(core.RevealDenied):
            use(db, reveal, permission=permission)
    assert use(db, reveal) == reveal


def test_immediate_idempotent_revoke_and_receipts_have_no_values(db: Session) -> None:
    reveal = make(db)
    use(db, reveal)
    core.revoke_reveal(db, reveal.id, SCOPE, now=NOW)
    core.revoke_reveal(db, reveal.id, SCOPE, now=NOW)
    with pytest.raises(core.RevealDenied):
        use(db, reveal)
    rows = db.execute(select(reveal_receipts)).mappings().all()
    assert [row["action"] for row in rows] == ["CREATED", "USED", "REVOKED"]
    serialized = repr(rows) + repr(db.execute(select(reveal_sessions)).mappings().all())
    for value in ["+12025550101", "synthetic@example.invalid", "Synthetic Contact"]:
        assert value not in serialized
    assert set(reveal_receipts.c.keys()) == {
        "id",
        "tenant_id",
        "reveal_id",
        "action",
        "occurred_at",
    }


def test_failed_receipt_leaves_no_lease_even_if_caller_catches_error(db: Session) -> None:
    def reject_receipt(_conn: object, _cursor: object, statement: str, *_: object) -> None:
        if statement.startswith("INSERT INTO lead_pii_reveal_receipts"):
            raise RuntimeError("Synthetic receipt failure")

    engine = db.get_bind()
    event.listen(engine, "before_cursor_execute", reject_receipt)
    try:
        with pytest.raises(RuntimeError, match="Synthetic receipt failure"):
            make(db)
    finally:
        event.remove(engine, "before_cursor_execute", reject_receipt)
    db.commit()
    assert db.scalar(select(func.count()).select_from(reveal_sessions)) == 0


def test_timezone_required_and_shorter_ttl_works(db: Session) -> None:
    with pytest.raises(ValueError, match="time zone"):
        make(db, now=NOW.replace(tzinfo=None))
    reveal = make(db, ttl_minutes=1)
    assert reveal.expires_at == NOW + timedelta(minutes=1)


def test_unknown_field_and_unknown_id_deny(db: Session) -> None:
    with pytest.raises(core.RevealDenied):
        core.create_reveal(
            db,
            replace(SCOPE, field_id="payload"),
            reason_code="CONTACT_CHECK",
            now=NOW,
            permission=allow,
        )
    with pytest.raises(core.RevealDenied):
        core.require_reveal(db, UUID(int=999), SCOPE, now=NOW, purpose="detail", permission=allow)


def test_record_permission_adapter_sees_ownership_loss_on_next_use(db: Session) -> None:
    def owned(current: Session, scope: core.RevealScope, _now: datetime) -> bool:
        return current.scalar(select(Lead.owner_person_id).where(Lead.id == scope.lead_id)) == (
            scope.actor_person_id
        )

    reveal = make(db, permission=owned)
    assert use(db, reveal, permission=owned) == reveal
    db.execute(update(Lead).values(owner_person_id=None, assigned_at=None))
    with pytest.raises(core.RevealDenied):
        use(db, reveal, permission=owned)


def test_tampered_overlong_stored_lease_is_not_accepted(db: Session) -> None:
    reveal = make(db)
    db.execute(update(reveal_sessions).values(expires_at=NOW + timedelta(days=1)))
    with pytest.raises(core.RevealDenied):
        use(db, reveal)


def test_permission_adapter_is_not_called_for_a_foreign_scope(db: Session) -> None:
    def unexpected(*_: object) -> bool:
        raise AssertionError("Do not pass foreign records to the permission adapter")

    with pytest.raises(core.RevealDenied):
        core.create_reveal(
            db,
            replace(SCOPE, tenant_id=UUID(int=999)),
            reason_code="CONTACT_CHECK",
            now=NOW,
            permission=unexpected,
        )
