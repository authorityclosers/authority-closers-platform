"""Team management fixes on PostgreSQL (Sales X-Ray bugs B05, B06, B15; team audit 8 Dec).

- A removed member's open leads go back to the unassigned pool through the lead desk's
  own owner change, with a history line each; closed, binned and others' leads stay.
- A new self-created company has trial seats, so its owner can invite during the trial.
- An invite can be sent again (waiting or expired), and expired invites are listed.
- Finance reads only its own row of the team, as a Seller does; an Admin may make a
  Seller a Sales manager over HTTP but not an Admin.

Fictional people and rows only; no provider or network call.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from hashlib import sha256
from hmac import digest
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from ac_platform.application.settings import Settings
from ac_platform.audit.models import AuditEvent
from ac_platform.audit.service import verify_audit_chain
from ac_platform.http.auth import install_identity_http
from ac_platform.http.organisation import install_organisation_http
from ac_platform.http.problem import register_problem_handlers
from ac_platform.identity.models import Session as IdentitySession
from ac_platform.kernel.errors import AuthorizationDenied, ResourceNotFound
from ac_platform.lead_desk.models import Lead, LeadEvent
from ac_platform.organisations.invitations import (
    active_pending_invites,
    expired_pending_invites,
)
from ac_platform.organisations.member_exit import LEFT_REASON
from ac_platform.organisations.service import OrganisationSeatsFull, OrganisationService
from ac_platform.organisations.usage import TRIAL_SEATS, organisation_seats, trial_seats
from ac_platform.outbox.models import OutboxEvent
from ac_platform.tenancy.models import Membership, OrganisationInvite
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run, seed
from tests.unit.organisations.test_service import seed_paid_seats


@pytest.fixture(scope="module")
def postgres_harness() -> Any:
    yield from _postgres_harness.__wrapped__()


def service(owner: Any, database: AsyncSession) -> OrganisationService:
    return OrganisationService(
        database, operations_tenant_id=owner.permission_id, public_learner_tenant_id=owner.tenant_id
    )


async def company(engine: Any, owner: Any, *, seats: int | None = 5) -> UUID:
    """A self-created company (so it has a trial claim), with paid seats unless None."""
    async with AsyncSession(engine) as database, database.begin():
        result = await service(owner, database).create(
            "Fictional team company",
            owner.person_id,
            uuid4(),
            "self-serve-fixture",
            actor_person_id=owner.person_id,
        )
        if seats is not None:
            await seed_paid_seats(database, result.tenant_id, owner.person_id, seats=seats)
    return result.tenant_id


async def join(engine: Any, owner: Any, tenant_id: UUID, role: str) -> Any:
    person = await seed(engine)
    async with AsyncSession(engine) as database, database.begin():
        await service(owner, database).add_member(tenant_id, person.person_id, role, uuid4())
    return person


def lead(tenant_id: UUID, owner_id: UUID | None, stage: str = "new", **extra: Any) -> Lead:
    now = datetime.now(UTC) - timedelta(hours=1)
    return Lead(
        id=uuid4(),
        tenant_id=tenant_id,
        revision=1,
        source="manual",
        payload={"name": "Fictional lead"},
        name="Fictional lead",
        stage=stage,
        owner_person_id=owner_id,
        assigned_at=now if owner_id else None,
        attempts=0,
        calls=0,
        repeats=0,
        test_data=False,
        created_at=now,
        updated_at=now,
        **extra,
    )


def test_removed_members_open_leads_return_to_the_unassigned_pool(postgres_harness):
    async def exercise():
        engine = create_async_engine(postgres_harness.url)
        try:
            owner = await seed(engine)
            tenant_id = await company(engine, owner)
            admin = await join(engine, owner, tenant_id, "admin")
            seller = await join(engine, owner, tenant_id, "manager")
            rows = {
                "new": lead(tenant_id, seller.person_id),
                "follow_up": lead(tenant_id, seller.person_id, "follow_up"),
                "won": lead(tenant_id, seller.person_id, "won"),
                "binned": lead(
                    tenant_id, seller.person_id, binned_at=datetime.now(UTC) - timedelta(minutes=5)
                ),
                "owners": lead(tenant_id, owner.person_id),
            }
            ids = {key: row.id for key, row in rows.items()}
            async with AsyncSession(engine) as database, database.begin():
                database.add_all(rows.values())
            command = uuid4()
            # An Admin removes a Sales manager (B05: refused before this fix).
            async with AsyncSession(engine) as database, database.begin():
                await service(owner, database).remove_member(
                    tenant_id, seller.person_id, command, actor_person_id=admin.person_id
                )
            async with AsyncSession(engine) as database:
                found = {
                    key: await database.get(Lead, lead_id, populate_existing=True)
                    for key, lead_id in ids.items()
                }
                for key in ("new", "follow_up"):
                    assert found[key].owner_person_id is None
                    assert found[key].assigned_at is None
                    assert found[key].owner_reason == LEFT_REASON
                    assert found[key].revision == 2
                assert found["won"].owner_person_id == seller.person_id
                assert found["binned"].owner_person_id == seller.person_id
                assert found["owners"].owner_person_id == owner.person_id
                events = (
                    await database.scalars(
                        select(LeadEvent).where(
                            LeadEvent.tenant_id == tenant_id, LeadEvent.kind == "reassigned"
                        )
                    )
                ).all()
                assert sorted(str(event.lead_id) for event in events) == sorted(
                    str(ids[key]) for key in ("new", "follow_up")
                )
                assert {event.data["rule"] for event in events} == {"member_removed"}
                assert {event.data["from"] for event in events} == {str(seller.person_id)}
                assert {event.data["to"] for event in events} == {None}
                assert {event.actor_person_id for event in events} == {admin.person_id}
                audit = await database.scalar(
                    select(AuditEvent).where(
                        AuditEvent.request_id == str(command),
                        AuditEvent.action == "organisation.member_removed",
                    )
                )
                assert audit.payload["released"]["open_leads_unassigned"] == 2
                membership = await database.get(Membership, (tenant_id, seller.person_id))
                assert membership.status == "inactive"
                assert (await verify_audit_chain(database, tenant_id)).valid
        finally:
            await engine.dispose()

    run(exercise())


def test_a_new_company_can_invite_during_its_trial(postgres_harness):
    async def exercise():
        engine = create_async_engine(postgres_harness.url)
        try:
            owner = await seed(engine)
            tenant_id = await company(engine, owner, seats=None)
            async with AsyncSession(engine) as database:
                seats = await organisation_seats(database, tenant_id)
            assert seats["paid_seats"] == seats["complimentary_seats"] == 0
            assert seats["trial_seats"] == seats["total_seats"] == TRIAL_SEATS == 3
            assert seats["active_members"] == 1 and seats["seats_available"] == 2
            for number in range(2):
                async with AsyncSession(engine) as database, database.begin():
                    await service(owner, database).request_member(
                        tenant_id,
                        f"trial-{number}-{tenant_id.hex}@example.test",
                        "member",
                        uuid4(),
                        actor_person_id=owner.person_id,
                        require_acceptance=True,
                    )
            # The trial's seats are all held now (owner and two invites).
            with pytest.raises(OrganisationSeatsFull):
                async with AsyncSession(engine) as database, database.begin():
                    await service(owner, database).request_member(
                        tenant_id,
                        f"trial-full-{tenant_id.hex}@example.test",
                        "member",
                        uuid4(),
                        actor_person_id=owner.person_id,
                        require_acceptance=True,
                    )
            # An operator-made organisation has no trial, so no trial seats (as before).
            async with AsyncSession(engine) as database, database.begin():
                operator_made = await service(owner, database).create(
                    "Fictional operator company", owner.person_id, uuid4(), "AUT-fixture"
                )
            async with AsyncSession(engine) as database:
                assert (await organisation_seats(database, operator_made.tenant_id))[
                    "total_seats"
                ] == 0
                # Paid seats decide alone once there are any.
                await seed_paid_seats(database, tenant_id, owner.person_id, seats=2)
                seats = await organisation_seats(database, tenant_id)
                assert seats["trial_seats"] == 0 and seats["total_seats"] == 2
                await database.rollback()
            # The window is the trial's: it ends 15 days after the first call. Before any
            # call it is open; a far-future reading with no call is still inside it.
            async with AsyncSession(engine) as database:
                later = datetime.now(UTC) + timedelta(days=40)
                assert await trial_seats(database, tenant_id, later) == TRIAL_SEATS
        finally:
            await engine.dispose()

    run(exercise())


def test_resend_replaces_a_waiting_invite_and_lists_expired_ones(postgres_harness):
    async def exercise():
        engine = create_async_engine(postgres_harness.url)
        try:
            owner = await seed(engine)
            tenant_id = await company(engine, owner)
            admin = await join(engine, owner, tenant_id, "admin")
            email = f"resend-{tenant_id.hex}@example.test"
            async with AsyncSession(engine) as database, database.begin():
                first = await service(owner, database).request_member(
                    tenant_id,
                    email,
                    "manager",
                    uuid4(),
                    actor_person_id=owner.person_id,
                    require_acceptance=True,
                )
                admin_invite = await service(owner, database).request_member(
                    tenant_id,
                    f"admin-{tenant_id.hex}@example.test",
                    "admin",
                    uuid4(),
                    actor_person_id=owner.person_id,
                    require_acceptance=True,
                )
            key = uuid4()
            async with AsyncSession(engine) as database, database.begin():
                again = await service(owner, database).resend_invite(
                    tenant_id, UUID(first["invite_id"]), key, actor_person_id=admin.person_id
                )
            assert again["invite_id"] != first["invite_id"]
            assert again["status"] == "invited" and again["role"] == "manager"
            # A retry with the same key answers the same, and sends nothing more.
            async with AsyncSession(engine) as database, database.begin():
                replay = await service(owner, database).resend_invite(
                    tenant_id, UUID(first["invite_id"]), key, actor_person_id=admin.person_id
                )
            assert replay == again
            async with AsyncSession(engine) as database, database.begin():
                old = await database.get(OrganisationInvite, UUID(first["invite_id"]))
                assert old.status == "revoked"
                pending = await active_pending_invites(database, tenant_id=tenant_id)
                assert {str(row.id) for row in pending} == {
                    again["invite_id"],
                    admin_invite["invite_id"],
                }
                assert (
                    await database.scalar(
                        select(func.count())
                        .select_from(OutboxEvent)
                        .where(OutboxEvent.tenant_id == tenant_id)
                    )
                    == 3
                )
                # The revoked one is not pending any more.
                with pytest.raises(ResourceNotFound):
                    await service(owner, database).resend_invite(
                        tenant_id,
                        UUID(first["invite_id"]),
                        uuid4(),
                        actor_person_id=admin.person_id,
                    )
            # An admin cannot resend an Admin invite (the owner gives Admin).
            with pytest.raises(AuthorizationDenied):
                async with AsyncSession(engine) as database, database.begin():
                    await service(owner, database).resend_invite(
                        tenant_id,
                        UUID(admin_invite["invite_id"]),
                        uuid4(),
                        actor_person_id=admin.person_id,
                    )
            # After 7 days an unanswered invite is listed as expired, not dropped.
            async with AsyncSession(engine) as database:
                now = datetime.now(UTC)
                assert await expired_pending_invites(database, tenant_id=tenant_id, at=now) == []
                later = now + timedelta(days=8)
                expired = await expired_pending_invites(database, tenant_id=tenant_id, at=later)
                assert {str(invite.id) for invite, _ in expired} == {
                    again["invite_id"],
                    admin_invite["invite_id"],
                }
                assert all(at <= later for _, at in expired)
                assert (await verify_audit_chain(database, tenant_id)).valid
        finally:
            await engine.dispose()

    run(exercise())


def test_http_finance_reads_only_itself_and_admin_changes_roles(postgres_harness):
    async def exercise():
        engine = create_async_engine(postgres_harness.url)
        try:
            owner = await seed(engine)
            tenant_id = await company(engine, owner)
            admin = await join(engine, owner, tenant_id, "admin")
            finance = await join(engine, owner, tenant_id, "finance")
            seller = await join(engine, owner, tenant_id, "member")
            origin = "https://salesxray.example.test"
            settings = Settings(
                _env_file=None,
                environment="test",
                external_side_effects_hold=False,
                public_app_url="https://learner.example.test",
                sales_xray_app_url=origin,
                operations_tenant_id=owner.permission_id,
                public_learner_tenant_id=owner.tenant_id,
            )
            sessions = async_sessionmaker(engine, expire_on_commit=False)
            app = FastAPI()
            register_problem_handlers(app)
            actor = install_identity_http(app, settings=settings, sessions=sessions)
            install_organisation_http(app, settings=settings, require_actor=actor)
            pepper = settings.session_token_pepper.get_secret_value().encode()
            cookies = {}
            async with sessions() as database, database.begin():
                for name, person in (("admin", admin), ("finance", finance)):
                    cookies[name] = (name[0] * 43)[:43]
                    identity = await database.get(IdentitySession, person.session_id)
                    identity.token_hash = digest(pepper, cookies[name].encode(), sha256)
                    identity.selected_tenant_id = tenant_id

            def headers(name, key=None):
                result = {"Origin": origin, "Cookie": f"ac_session={cookies[name]}"}
                if key is not None:
                    result["Idempotency-Key"] = str(key)
                return result

            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url=origin
            ) as client:
                # Finance (B13 in the audit) reads only its own row, as a Seller does.
                for path in ("/v1/organisation/members", "/v1/organisation/usage"):
                    read = await client.get(path, headers=headers("finance"))
                    assert read.status_code == 200, read.text
                    assert [row["person_id"] for row in read.json()["members"]] == [
                        str(finance.person_id)
                    ]
                activity = await client.get("/v1/organisation/activity", headers=headers("finance"))
                assert activity.status_code == 200, activity.text
                assert {row["person_id"] for row in activity.json()["members"]} <= {
                    str(finance.person_id)
                }
                assert (
                    await client.get(
                        f"/v1/organisation/members/{seller.person_id}/activity",
                        headers=headers("finance"),
                    )
                ).status_code == 404
                assert (
                    await client.get(
                        "/v1/organisation/members/expired-invites", headers=headers("finance")
                    )
                ).status_code == 403
                # The admin still sees everyone.
                everyone = await client.get("/v1/organisation/members", headers=headers("admin"))
                assert len(everyone.json()["members"]) == 4
                # B05: the admin makes the Seller a Sales manager; Admin stays the owner's.
                made = await client.patch(
                    f"/v1/organisation/members/{seller.person_id}",
                    json={"role": "manager"},
                    headers=headers("admin", uuid4()),
                )
                assert made.status_code == 200, made.text
                assert made.json()["role"] == "manager"
                refused = await client.patch(
                    f"/v1/organisation/members/{seller.person_id}",
                    json={"role": "admin"},
                    headers=headers("admin", uuid4()),
                )
                assert refused.status_code == 403, refused.text
                assert "Only the owner" in refused.text
                listed = await client.get(
                    "/v1/organisation/members/expired-invites", headers=headers("admin")
                )
                assert listed.status_code == 200 and listed.json() == {"invites": []}
        finally:
            await engine.dispose()

    run(exercise())
