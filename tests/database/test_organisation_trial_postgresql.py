"""Fictional PostgreSQL proof of the one shared, abuse-protected organisation trial."""

from __future__ import annotations

import asyncio
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from ac_platform.audit.models import AuditEvent
from ac_platform.billing.ledger import BillingLedger
from ac_platform.billing.models import (
    BillingLedgerEntry,
    OrganisationTrialClaim,
    OrganisationTrialHistoryError,
)
from ac_platform.billing.trial import TrialPolicy
from ac_platform.conversation_intelligence.acquisition_sessions import AcquisitionSessions
from ac_platform.conversation_intelligence.application import ConversationDenied
from ac_platform.identity.models import Person
from ac_platform.identity.models import Session as IdentitySession
from ac_platform.organisations.seat_grants import GrantCommand, record_grant
from ac_platform.organisations.service import OrganisationService
from ac_platform.tenancy.models import Membership, Tenant
from tests.database.test_billing_ledger_postgresql import source
from tests.database.test_conversation_postgresql import seed
from tests.integration.test_media_delivery_renewal_postgresql import postgres_harness  # noqa: F401


def service(db):
    return OrganisationService(db, operations_tenant_id=uuid4(), public_learner_tenant_id=uuid4())


async def create(sessions, person, *, key=None, self_serve=True):
    async with sessions() as db, db.begin():
        return await service(db).create(
            "Fictional shared trial",
            person,
            key or uuid4(),
            "test:public-ready",
            actor_person_id=person if self_serve else None,
        )


def acquisition(db, actor, now):
    return AcquisitionSessions(
        db,
        tenant_id=actor.tenant_id,
        policy_revision="test-org-trial",
        trial_enabled=False,
        clock=lambda: now,
    )


async def select_org(sessions, owner, tenant):
    async with sessions() as db, db.begin():
        await db.execute(
            update(IdentitySession)
            .where(IdentitySession.id == owner.session_id)
            .values(selected_tenant_id=tenant)
        )
    return replace(owner, tenant_id=tenant)


def test_verified_creation_replay_concurrent_second_and_existing_org(postgres_harness):  # noqa: F811
    async def exercise():
        engine = create_async_engine(postgres_harness.schema_url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            owner = await seed(engine)
            # Existing/operator-created orgs get no retroactive eligibility.
            old = await create(sessions, owner.person_id, self_serve=False)
            key = uuid4()
            first = await create(sessions, owner.person_id, key=key)
            assert (await create(sessions, owner.person_id, key=key)).tenant_id == first.tenant_id
            others = await asyncio.wait_for(
                asyncio.gather(
                    create(sessions, owner.person_id), create(sessions, owner.person_id)
                ),
                timeout=15,
            )
            async with sessions() as db:
                claim = await db.get(OrganisationTrialClaim, owner.person_id)
                assert claim.tenant_id == first.tenant_id and claim.creation_command_id == key
                for org in [old, *others]:
                    view = await BillingLedger(db, trial_enabled=False).project_organisation(
                        tenant_id=org.tenant_id, now=owner.now
                    )
                    assert view.trial is None and view.available_seconds == 0
                # Even a reader with old Personal settings gets exactly the new org policy.
                view = await BillingLedger(
                    db, trial_policy=TrialPolicy("v1"), trial_enabled=False
                ).project_organisation(tenant_id=first.tenant_id, now=owner.now)
                assert view.available_seconds == 10800
                assert view.trial.expires_at == owner.now + timedelta(days=15)
                assert (
                    await db.scalar(select(func.count()).select_from(OrganisationTrialClaim)) == 1
                )
                assert await db.scalar(select(func.count()).select_from(BillingLedgerEntry)) == 0
                event = await db.scalar(
                    select(AuditEvent).where(AuditEvent.tenant_id == first.tenant_id)
                )
                assert event.payload["organisation_trial"] == "organisation-v1"
            # Transfer/deletion keep the original identity's claim.
            async with sessions() as db, db.begin():
                await db.execute(
                    update(Tenant).where(Tenant.id == first.tenant_id).values(status="deleted")
                )
            later = await create(sessions, owner.person_id)
            async with sessions() as db:
                assert (
                    await BillingLedger(db, trial_enabled=False).project_organisation(
                        tenant_id=later.tenant_id, now=owner.now
                    )
                ).trial is None
            for statement in (
                update(OrganisationTrialClaim).values(policy="organisation-v1"),
                delete(OrganisationTrialClaim),
            ):
                with pytest.raises(OrganisationTrialHistoryError, match="immutable"):
                    async with sessions() as db, db.begin():
                        await db.execute(statement)
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_simultaneous_first_creates_issue_one_claim(postgres_harness):  # noqa: F811
    async def exercise():
        engine = create_async_engine(postgres_harness.schema_url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            owner = await seed(engine)
            pair = await asyncio.wait_for(
                asyncio.gather(
                    create(sessions, owner.person_id), create(sessions, owner.person_id)
                ),
                timeout=15,
            )
            async with sessions() as db:
                results = [
                    (
                        await BillingLedger(db, trial_enabled=False).project_organisation(
                            tenant_id=org.tenant_id, now=owner.now
                        )
                    ).available_seconds
                    for org in pair
                ]
                assert sorted(results) == [0, 10800]
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_member_shares_pool_prior_use_blocks_creation_and_personal_unchanged(postgres_harness):  # noqa: F811
    async def exercise():
        engine = create_async_engine(postgres_harness.schema_url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            owner = await seed(engine)
            first = await create(sessions, owner.person_id)
            owner_org = await select_org(sessions, owner, first.tenant_id)
            member = await seed(engine)
            async with sessions() as db, db.begin():
                # Existing complimentary-seat fixture only; no analysis-minute lot.
                # The trial feature itself never changes seats.
                await record_grant(
                    db,
                    tenant_id=first.tenant_id,
                    command=GrantCommand(
                        seats=2,
                        until=(datetime.now(UTC) + timedelta(days=30)).date(),
                        reason="Disposable invitation fixture",
                    ),
                    person_id=owner.person_id,
                    now=datetime.now(UTC),
                )
                invited = await service(db).request_member(
                    first.tenant_id,
                    f"worker-{member.person_id.hex}@example.test",
                    "member",
                    uuid4(),
                    actor_person_id=owner.person_id,
                    require_acceptance=True,
                )
                assert await db.get(Membership, (first.tenant_id, member.person_id)) is None
            async with sessions() as db, db.begin():
                accepted = await service(db).accept_invite(
                    UUID(str(invited["invite_id"])), uuid4(), actor_person_id=member.person_id
                )
                assert accepted["status"] == "accepted"
            member = await select_org(sessions, member, first.tenant_id)
            now = datetime.now(UTC)
            # A join alone mints no trial or creator claim, and keeps their eligibility.
            async with sessions() as db:
                assert await db.get(OrganisationTrialClaim, member.person_id) is None
                assert not await BillingLedger(db, trial_enabled=False).consumed_organisation_trial(
                    person_id=member.person_id, now=now
                )
            async with sessions() as db, db.begin():
                await acquisition(db, member, now).reserve(source(3600), actor=member.actor)
            async with sessions() as db, db.begin():
                await acquisition(db, owner_org, now + timedelta(seconds=1)).reserve(
                    source(3600), actor=owner_org.actor
                )
            async with sessions() as db, db.begin():
                assert (await acquisition(db, member, now).allowance(actor=member.actor))[
                    "available_seconds"
                ] == 3600
                assert (await acquisition(db, owner_org, now).allowance(actor=owner_org.actor))[
                    "available_seconds"
                ] == 3600
                assert (
                    await BillingLedger(db).project_person(
                        tenant_id=owner.tenant_id, person_id=owner.person_id, now=now
                    )
                ).available_seconds == 10800
            # Former members' consumption counts, but membership never gets duplicated capacity.
            async with sessions() as db, db.begin():
                await db.execute(
                    update(Membership)
                    .where(
                        Membership.tenant_id == first.tenant_id,
                        Membership.person_id == member.person_id,
                    )
                    .values(status="inactive", ended_at=now)
                )
            second = await create(sessions, member.person_id)
            async with sessions() as db:
                assert await db.get(OrganisationTrialClaim, member.person_id) is None
                assert (
                    await BillingLedger(db, trial_enabled=False).project_organisation(
                        tenant_id=second.tenant_id, now=now
                    )
                ).available_seconds == 0
                pool = await BillingLedger(db, trial_enabled=False).project_organisation(
                    tenant_id=first.tenant_id, now=now
                )
                assert pool.available_seconds == 3600
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_three_hours_or_fifteen_days_and_concurrent_reservations(postgres_harness):  # noqa: F811
    async def exercise():
        engine = create_async_engine(postgres_harness.schema_url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            owner = await seed(engine)
            first = await create(sessions, owner.person_id)
            owner = await select_org(sessions, owner, first.tenant_id)
            member = await seed(engine, tenant_id=first.tenant_id, role="member")
            now = datetime.now(UTC)
            async with sessions() as db, db.begin():
                await acquisition(db, owner, now).reserve(source(3600), actor=owner.actor)
                lot = await acquisition(db, owner, now).trial_lot(actor=owner.actor)
                assert lot.expires_at == now + timedelta(days=15)
            async with sessions() as db:
                ledger = BillingLedger(db, trial_enabled=False)
                assert (
                    await ledger.project_organisation(
                        tenant_id=first.tenant_id,
                        now=now + timedelta(days=15) - timedelta(microseconds=1),
                    )
                ).available_seconds == 7200
                assert (
                    await ledger.project_organisation(
                        tenant_id=first.tenant_id, now=now + timedelta(days=15)
                    )
                ).available_seconds == 0

            async def reserve(actor):
                try:
                    async with sessions() as db, db.begin():
                        await acquisition(db, actor, now + timedelta(seconds=1)).reserve(
                            source(3600), actor=actor.actor
                        )
                    return True
                except ConversationDenied:
                    return False

            results = await asyncio.wait_for(
                asyncio.gather(reserve(owner), reserve(member), reserve(owner)), timeout=15
            )
            assert sorted(results) == [False, True, True]
            async with sessions() as db:
                view = await BillingLedger(db, trial_enabled=False).project_organisation(
                    tenant_id=first.tenant_id, now=now + timedelta(seconds=2)
                )
                assert view.available_seconds == 0 and view.committed_seconds == 10800
                assert view.projection.overdraft == 0
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_http_self_create_select_and_plan_for_shared_trial(postgres_harness):  # noqa: F811
    from hashlib import sha256
    from hmac import digest

    import httpx
    from fastapi import FastAPI

    from ac_platform.application.settings import Settings
    from ac_platform.conversation_intelligence.acquisition_challenge import UploadChallenge
    from ac_platform.http.auth import install_identity_http
    from ac_platform.http.conversation_acquisition import install_acquisition_http
    from ac_platform.http.organisation import install_organisation_http
    from ac_platform.http.problem import register_problem_handlers

    async def exercise():
        engine = create_async_engine(postgres_harness.schema_url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            owner = await seed(engine)
            settings = Settings(
                _env_file=None,
                environment="test",
                public_learner_tenant_id=owner.tenant_id,
                operations_tenant_id=uuid4(),
                sales_xray_app_url="https://salesxray.example.test",
                public_app_url="https://learner.example.test",
            )
            token = "p" * 43
            now = datetime.now(UTC)
            async with sessions() as db, db.begin():
                await db.execute(
                    update(IdentitySession)
                    .where(IdentitySession.id == owner.session_id)
                    .values(
                        token_hash=digest(
                            settings.session_token_pepper.get_secret_value().encode(),
                            token.encode(),
                            sha256,
                        )
                    )
                )
            app = FastAPI()
            register_problem_handlers(app)
            require_actor = install_identity_http(app, settings=settings, sessions=sessions)
            install_organisation_http(app, settings=settings, require_actor=require_actor)
            install_acquisition_http(
                app,
                settings=settings,
                sessions=sessions,
                require_actor=require_actor,
                factory=lambda db, tenant: AcquisitionSessions(
                    db,
                    tenant_id=tenant,
                    policy_revision="org-http-test",
                    trial_enabled=tenant == owner.tenant_id,
                    clock=lambda: now,
                ),
                challenge=UploadChallenge(
                    secret=settings.session_token_pepper, hostname="salesxray.example.test"
                ),
            )
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="https://salesxray.example.test",
                headers={
                    "Cookie": f"{settings.session_cookie_name}={token}",
                    "Origin": "https://salesxray.example.test",
                },
            ) as client:
                created = await client.post(
                    "/v1/organisation",
                    json={"name": "Fictional HTTP trial"},
                    headers={"Idempotency-Key": str(uuid4())},
                )
                assert created.status_code == 201, created.text
                tenant = UUID(created.json()["tenant_id"])
                selected = await client.post("/v1/context", json={"tenant_id": str(tenant)})
                assert selected.status_code == 200, selected.text
                plan = await client.get("/v1/me/plan")
                assert plan.status_code == 200, plan.text
                assert plan.json()["plan"] == {"key": "trial", "name": "15 days free"}
                assert plan.json()["trial"] == {
                    "seconds": 10800,
                    "ends_at": (now + timedelta(days=15)).isoformat(),
                }
                assert plan.json()["allowance"]["available_seconds"] == 10800
                assert plan.headers["cache-control"] == "private, no-store"
                second = await client.post(
                    "/v1/organisation",
                    json={"name": "Fictional second org"},
                    headers={"Idempotency-Key": str(uuid4())},
                )
                assert second.status_code == 201, second.text
                selected = await client.post(
                    "/v1/context", json={"tenant_id": second.json()["tenant_id"]}
                )
                assert selected.status_code == 200, selected.text
                plan = await client.get("/v1/me/plan")
                assert plan.json()["plan"] == {"key": "none", "name": "No plan"}
                assert plan.json()["trial"] is None
                assert plan.json()["allowance"]["available_seconds"] == 0
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_consumed_personal_trial_still_gets_one_organisation_trial(postgres_harness):  # noqa: F811
    async def exercise():
        engine = create_async_engine(postgres_harness.schema_url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            owner = await seed(engine)
            async with sessions() as db, db.begin():
                personal = AcquisitionSessions(
                    db,
                    tenant_id=owner.tenant_id,
                    policy_revision="personal-unchanged",
                    clock=lambda: owner.now,
                )
                for _ in range(3):
                    await personal.reserve(source(3600), actor=owner.actor)
                assert (await personal.allowance(actor=owner.actor))["available_seconds"] == 0
            first = await create(sessions, owner.person_id)
            async with sessions() as db:
                org = await BillingLedger(db, trial_enabled=False).project_organisation(
                    tenant_id=first.tenant_id, now=owner.now
                )
                assert org.available_seconds == 10800
                assert (
                    await BillingLedger(db).project_person(
                        tenant_id=owner.tenant_id, person_id=owner.person_id, now=owner.now
                    )
                ).available_seconds == 0
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_migration_empty_downgrade_preserves_claimed_history_and_metadata(postgres_harness):  # noqa: F811
    import importlib.util

    from alembic.autogenerate import compare_metadata
    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from sqlalchemy import text

    from ac_platform.db.models import model_metadata
    from tests.database.test_conversation_postgresql import ROOT

    spec = importlib.util.spec_from_file_location(
        "org_trial_migration",
        ROOT / "db/migrations/versions/20261203_0170_organisation_trial_claims.py",
    )
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    schema = "trial_rehearsal_" + uuid4().hex
    with postgres_harness.engine.begin() as connection:
        diffs = compare_metadata(
            MigrationContext.configure(
                connection,
                opts={
                    "include_object": lambda obj, name, type_, reflected, compare_to: (
                        name == "organisation_trial_claims" if type_ == "table" else True
                    )
                },
            ),
            model_metadata(),
        )
        assert diffs == []
        original = connection.scalar(text("SELECT current_schema()"))
        person = connection.scalar(select(Person.id).limit(1))
        tenant = connection.scalar(select(Tenant.id).limit(1))
        connection.execute(text(f'CREATE SCHEMA "{schema}"'))
        connection.execute(text(f'SET LOCAL search_path TO "{schema}", "{original}"'))
        with Operations.context(MigrationContext.configure(connection)):
            migration.upgrade()
            migration.downgrade()
            migration.upgrade()
            connection.execute(
                OrganisationTrialClaim.__table__.insert().values(
                    creator_person_id=person,
                    tenant_id=tenant,
                    creation_command_id=uuid4(),
                    policy="organisation-v1",
                    created_at=datetime.now(UTC),
                )
            )
            with pytest.raises(RuntimeError, match="forward recovery"):
                migration.downgrade()
            assert connection.scalar(select(func.count()).select_from(OrganisationTrialClaim)) == 1
        connection.execute(text(f'SET LOCAL search_path TO "{original}"'))
        connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
