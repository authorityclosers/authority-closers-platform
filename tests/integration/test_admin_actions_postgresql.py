"""Fictional PostgreSQL proof of the admin actions (owner, 10 Dec 2026): one definition each,
run over /v1/platform/actions by the superadmin and an operator, and by an organisation's own
key through the runner. Dry run first, apply, audit with before/after, replay, undo."""

# ruff: noqa: F811 - imported relational pytest fixture
import asyncio
import base64
import hashlib
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from hmac import digest
from typing import Any, cast
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import Session

from ac_platform.admin_actions import superadmins
from ac_platform.admin_actions.core import ActionError, Caller
from ac_platform.admin_actions.http import install_platform_actions_http
from ac_platform.admin_actions.runner import APPLIED, LIMITS, READ, run
from ac_platform.application.settings import Settings
from ac_platform.audit.models import AuditEvent
from ac_platform.audit.service import verify_audit_chain_sync
from ac_platform.authorization.application import CapabilityApplication
from ac_platform.authorization.policy import CapabilityScope
from ac_platform.http.auth import install_identity_http
from ac_platform.http.problem import register_problem_handlers
from ac_platform.identity.models import Person
from ac_platform.identity.models import Session as IdentitySession
from ac_platform.kernel.authz import ActorContext
from ac_platform.media.local_avatar_processing import LocalAvatarProcessor, LocalAvatarScanner
from ac_platform.media.local_avatar_runtime import LocalAvatarMediaService, LocalAvatarRuntime
from ac_platform.media.local_avatar_storage import LocalAvatarStorage
from ac_platform.media.signing import MediaSigner
from ac_platform.media.storage import InMemoryPrivateObjectStorage
from ac_platform.organisations.service import OrganisationService
from ac_platform.tenancy.models import Membership, Organisation, Tenant
from tests.integration.test_media_delivery_renewal_postgresql import postgres_harness  # noqa: F401
from tests.unit.http.test_organisation_settings import picture

ORIGIN = "https://admin.authorityclosers.test"
REASON = "ADM-1 fictional support request"
BOSS_TOKEN = "b" * 43  # noqa: S105 - isolated synthetic cookies
OPERATOR_TOKEN = "o" * 43  # noqa: S105


def test_admin_actions_end_to_end(postgres_harness, monkeypatch, tmp_path):  # noqa: F811
    LIMITS.reset()

    async def exercise():
        engine = create_async_engine(postgres_harness.schema_url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        operations, public = uuid4(), uuid4()
        settings = Settings(
            _env_file=None,
            environment="test",
            admin_app_url=ORIGIN,
            public_learner_tenant_id=public,
            operations_tenant_id=operations,
        )
        manager, boss, operator, owner, admin, rep = (uuid4() for _ in range(6))
        manager_session, rep_session = uuid4(), uuid4()
        boss_email = f"boss-{boss}@example.test"
        monkeypatch.setattr(
            superadmins,
            "OWNER_EMAIL_SHA256",
            frozenset({hashlib.sha256(boss_email.encode()).hexdigest()}),
        )
        now = datetime.now(UTC)
        pepper = settings.session_token_pepper.get_secret_value().encode()
        async with sessions() as db, db.begin():
            db.add_all(
                Person(
                    id=person,
                    email=boss_email if person == boss else f"{label}-{person}@example.test",
                    display_name=label.title(),
                    email_verified_at=now,
                )
                for label, person in (
                    ("manager", manager),
                    ("boss", boss),
                    ("operator", operator),
                    ("owner", owner),
                    ("admin", admin),
                    ("rep", rep),
                )
            )
            db.add(Tenant(id=operations, slug=f"ops-{operations}", name="Fictional Operations"))
            await db.flush()
            db.add(Membership(tenant_id=operations, person_id=manager, role="owner"))
            service = OrganisationService(
                db, operations_tenant_id=operations, public_learner_tenant_id=public
            )
            org = await service.create("Fictional Admin Team", owner, uuid4(), "ADM-1")
            db.add_all(
                [
                    Membership(tenant_id=org.tenant_id, person_id=admin, role="admin"),
                    Membership(tenant_id=org.tenant_id, person_id=rep, role="member"),
                ]
            )
            await db.flush()
            db.add_all(
                IdentitySession(
                    id=identity,
                    person_id=person,
                    token_hash=digest(pepper, token.encode(), sha256),
                    created_at=now,
                    expires_at=now + timedelta(days=1),
                )
                for identity, person, token in (
                    (manager_session, manager, "m" * 43),
                    (uuid4(), boss, BOSS_TOKEN),
                    (uuid4(), operator, OPERATOR_TOKEN),
                    (rep_session, rep, "r" * 43),
                )
            )
            await db.flush()
            capabilities = CapabilityApplication(db, operations_tenant_id=operations)
            await capabilities.bootstrap_first_manager(
                person_id=manager, command_id=uuid4(), reason="Fictional first manager"
            )
            for subject in (boss, operator):
                for permission in ("platform_tenants_read", "platform_organisations_manage"):
                    await capabilities.grant(
                        ActorContext(
                            person_id=manager,
                            session_id=manager_session,
                            tenant_id=operations,
                            permissions=frozenset(),
                        ),
                        command_id=uuid4(),
                        subject_person_id=subject,
                        permission=permission,
                        scope=CapabilityScope("platform"),
                        reason="Fictional operator assignment",
                    )
        tenant = org.tenant_id
        app = FastAPI()
        register_problem_handlers(app)
        actor = install_identity_http(app, settings=settings, sessions=cast(Any, sessions))
        install_platform_actions_http(app, settings=settings, require_actor=actor)
        signer = MediaSigner(b"fictional-admin-actions-signing-key")
        storage = LocalAvatarStorage(
            root=tmp_path / "avatar-objects",
            signer=signer,
            fallback=InMemoryPrivateObjectStorage(signer),
        )
        app.state.organisation_avatar_runtime = LocalAvatarRuntime(
            storage,
            LocalAvatarMediaService(
                storage=storage,
                signer=signer,
                webhook_secret=b"f" * 32,
                scanner=LocalAvatarScanner(),
                processor=LocalAvatarProcessor(),
            ),
        )

        def role_of(person):
            with Session(postgres_harness.engine) as db:
                return db.get(Membership, (tenant, person)).role

        def events(action):
            with Session(postgres_harness.engine) as db:
                return list(
                    db.scalars(
                        select(AuditEvent)
                        .where(AuditEvent.action == action)
                        .order_by(AuditEvent.sequence_no)
                    )
                )

        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url=ORIGIN
            ) as client:

                async def call(
                    name, payload=None, *, token=BOSS_TOKEN, apply=False, rid="r1", reason=REASON
                ):
                    return await client.post(
                        f"/v1/platform/actions/{name}",
                        json={
                            "input": payload or {},
                            "apply": apply,
                            "reason": reason,
                            "request_id": rid,
                        },
                        headers={"cookie": f"ac_session={token}", "origin": ORIGIN},
                    )

                # The catalog: the superadmin sees superadmin actions, an operator doesn't.
                boss_list = await client.get(
                    "/v1/platform/actions", headers={"cookie": f"ac_session={BOSS_TOKEN}"}
                )
                op_list = await client.get(
                    "/v1/platform/actions", headers={"cookie": f"ac_session={OPERATOR_TOKEN}"}
                )
                assert boss_list.status_code == 200, boss_list.text
                assert boss_list.json()["tier"] == "superadmin"
                assert op_list.json()["tier"] == "operator"
                boss_names = {a["name"] for a in boss_list.json()["actions"]}
                op_names = {a["name"] for a in op_list.json()["actions"]}
                assert {"people.view_as", "people.sign_out_everywhere"} <= boss_names - op_names
                assert {"people.set_role", "org.set_logo", "person.set_photo"} <= op_names
                # The manager has no operator capability: nothing is there for them.
                none = await client.get(
                    "/v1/platform/actions", headers={"cookie": f"ac_session={'m' * 43}"}
                )
                assert none.status_code == 404

                # Dry run: before/after shown, nothing changes, nothing audited.
                dry = await call(
                    "people.set_role",
                    {"tenant_id": str(tenant), "person_id": str(rep), "role": "manager"},
                )
                assert dry.status_code == 200, dry.text
                assert dry.json()["dry_run"] is True
                assert dry.json()["before"] == {"role": "member"}
                assert dry.json()["after"] == {"role": "manager"}
                assert role_of(rep) == "member" and events(APPLIED) == []

                # Apply: changed, one audit row with before/after and the undo.
                done = await call(
                    "people.set_role",
                    {"tenant_id": str(tenant), "person_id": str(rep), "role": "manager"},
                    apply=True,
                )
                assert done.status_code == 200, done.text
                assert role_of(rep) == "manager"
                run_id = done.json()["run_id"]
                [row] = events(APPLIED)
                assert row.actor_person_id == boss and row.reason == REASON
                assert row.payload["result"]["before"] == {"role": "member"}
                assert row.payload["tier"] == "superadmin"
                # The same request again replays: no second change, no second row.
                again = await call(
                    "people.set_role",
                    {"tenant_id": str(tenant), "person_id": str(rep), "role": "manager"},
                    apply=True,
                )
                assert again.json()["replayed"] is True and len(events(APPLIED)) == 1

                # Undo: a dry run, then the role is back; a second undo replays.
                undo_dry = await call("admin.undo", {"run_id": run_id}, rid="u1")
                assert undo_dry.json()["after"] == {"role": "member"}, undo_dry.text
                assert role_of(rep) == "manager"
                undone = await call("admin.undo", {"run_id": run_id}, apply=True, rid="u1")
                assert undone.status_code == 200, undone.text
                assert role_of(rep) == "member"
                twice = await call(
                    "admin.undo", {"run_id": run_id}, apply=True, rid="u2", token=OPERATOR_TOKEN
                )
                assert twice.json().get("replayed") is True and role_of(rep) == "member"

                # Refusals: no reason, a protected workspace, an operator asking for a
                # superadmin action, the owner's role.
                assert (
                    await call(
                        "people.set_role",
                        {"tenant_id": str(tenant), "person_id": str(rep), "role": "viewer"},
                        reason="",
                        apply=True,
                    )
                ).json()["error"]["code"] == "reason_required"
                assert (await call("people.list", {"tenant_id": str(operations)})).json()["error"][
                    "code"
                ] == "protected_workspace"
                denied = await call(
                    "people.view_as",
                    {"tenant_id": str(tenant), "person_id": str(rep)},
                    token=OPERATOR_TOKEN,
                )
                assert denied.status_code == 404
                assert (
                    await call(
                        "people.set_role",
                        {"tenant_id": str(tenant), "person_id": str(owner), "role": "admin"},
                        apply=True,
                        rid="o1",
                    )
                ).json()["error"]["code"] == "owner_role"

                # Reads: the list masks e-mails for an operator, not for the superadmin.
                boss_people = (await call("people.list", {"tenant_id": str(tenant)})).json()
                op_people = (
                    await call("people.list", {"tenant_id": str(tenant)}, token=OPERATOR_TOKEN)
                ).json()
                assert any(
                    "@example.test" in m["email"] and "***" not in m["email"]
                    for m in boss_people["result"]["members"]
                )
                assert all("***" in m["email"] for m in op_people["result"]["members"])
                found = (await call("people.find", {"query": "rep-"}, token=OPERATOR_TOKEN)).json()
                assert [p["person_id"] for p in found["result"]] == [str(rep)]

                # View as (read only, audited).
                seen = await call(
                    "people.view_as", {"tenant_id": str(tenant), "person_id": str(rep)}
                )
                assert seen.status_code == 200, seen.text
                assert seen.json()["result"]["role"] == "member"
                assert len(events(READ)) == 1

                # Sign out everywhere: the rep's session ends; operators can't.
                signed = await call(
                    "people.sign_out_everywhere", {"person_id": str(rep)}, apply=True, rid="s1"
                )
                assert signed.status_code == 200, signed.text
                assert signed.json()["before"] == {"active_sessions": 1}
                with Session(postgres_harness.engine) as db:
                    assert db.get(IdentitySession, rep_session).revoked_at is not None

                # Profile: rename the organisation and undo it; details; a person's name.
                renamed = await call(
                    "org.rename",
                    {"tenant_id": str(tenant), "name": "Renamed Team"},
                    apply=True,
                    rid="n1",
                )
                assert renamed.status_code == 200, renamed.text
                with Session(postgres_harness.engine) as db:
                    assert db.get(Tenant, tenant).name == "Renamed Team"
                await call("admin.undo", {"run_id": renamed.json()["run_id"]}, apply=True, rid="n2")
                with Session(postgres_harness.engine) as db:
                    assert db.get(Tenant, tenant).name == "Fictional Admin Team"
                details = await call(
                    "org.set_details",
                    {"tenant_id": str(tenant), "city": "Pune"},
                    apply=True,
                    rid="d1",
                )
                assert details.json()["after"] == {"city": "Pune"}, details.text
                with Session(postgres_harness.engine) as db:
                    assert db.get(Organisation, tenant).details["city"] == "Pune"
                person = await call(
                    "person.rename",
                    {"person_id": str(rep), "name": "Rep Renamed"},
                    apply=True,
                    rid="p1",
                )
                assert person.json()["before"] == {"name": "Rep"}, person.text

                # The logo: a dry run checks the image and stores nothing; apply stores it;
                # undo removes it again (there was none before).
                image = base64.b64encode(picture()).decode()
                logo_dry = await call(
                    "org.set_logo",
                    {"tenant_id": str(tenant), "image_base64": image, "content_type": "image/png"},
                    rid="l1",
                )
                assert logo_dry.json()["dry_run"] is True, logo_dry.text
                with Session(postgres_harness.engine) as db:
                    assert db.get(Organisation, tenant).logo_id is None
                logo = await call(
                    "org.set_logo",
                    {"tenant_id": str(tenant), "image_base64": image, "content_type": "image/png"},
                    apply=True,
                    rid="l1",
                )
                assert logo.status_code == 200, logo.text
                with Session(postgres_harness.engine) as db:
                    assert db.get(Organisation, tenant).logo_id is not None
                # The audit row keeps a digest of the image, never the image.
                [logo_row] = [e for e in events(APPLIED) if e.resource_id == "org.set_logo"]
                assert isinstance(logo_row.payload["input"]["image_base64"], dict)
                assert "image_base64" not in str(logo_row.payload["result"])
                await call("admin.undo", {"run_id": logo.json()["run_id"]}, apply=True, rid="l2")
                with Session(postgres_harness.engine) as db:
                    assert db.get(Organisation, tenant).logo_id is None
                bad = await call(
                    "org.set_logo",
                    {
                        "tenant_id": str(tenant),
                        "image_base64": "bm90IGFuIGltYWdl",
                        "content_type": "image/png",
                    },
                )
                assert bad.json()["error"]["code"] == "bad_image"
                photo_dry = await call(
                    "person.set_photo",
                    {"person_id": str(rep), "image_base64": image, "content_type": "image/png"},
                    rid="ph1",
                )
                assert photo_dry.json()["dry_run"] is True, photo_dry.text

                # Organisations and profiles across the platform.
                orgs = (
                    await call("org.list", {"query": "fictional admin"}, token=OPERATOR_TOKEN)
                ).json()
                assert [o["tenant_id"] for o in orgs["result"]] == [str(tenant)], orgs
                made = await call(
                    "org.create",
                    {"name": "Rep's Own Team", "owner_email": f"rep-{rep}@example.test"},
                    apply=True,
                    rid="c1",
                    token=OPERATOR_TOKEN,
                )
                assert made.status_code == 200, made.text
                assert made.json()["after"]["name"] == "Rep's Own Team"
                shown = (
                    await call("person.show", {"person_id": str(rep)}, token=OPERATOR_TOKEN)
                ).json()
                assert (
                    shown["result"]["name"] == "Rep Renamed" and "***" in shown["result"]["email"]
                )

            # An organisation's own key (through the runner): its own organisation only, the
            # owner's moves stay the owner's.
            async with sessions() as db, db.begin():
                admin_key = Caller(
                    person_id=admin,
                    tier="org_admin",
                    channel="api",
                    tenant_id=tenant,
                    key_prefix="sxk_test_abcd",
                    scopes=frozenset({"team:read", "team:manage", "org:manage"}),
                )
                listed = await run(db, admin_key, "people.list", {}, settings=settings)
                assert len(listed["result"]["members"]) == 3
                with pytest.raises(ActionError) as other:
                    await run(
                        db, admin_key, "people.list", {"tenant_id": str(uuid4())}, settings=settings
                    )
                assert other.value.code == "other_organisation"
                with pytest.raises(ActionError) as superadmin_only:
                    await run(
                        db, admin_key, "people.view_as", {"person_id": str(rep)}, settings=settings
                    )
                assert superadmin_only.value.code == "unknown_action"
                with pytest.raises(ActionError) as owner_only:
                    await run(
                        db,
                        admin_key,
                        "people.transfer_owner",
                        {"person_id": str(rep)},
                        apply=True,
                        reason=REASON,
                        request_id="t1",
                        settings=settings,
                    )
                assert owner_only.value.code == "owner_only"
                no_scope = Caller(**{**admin_key.__dict__, "scopes": frozenset({"team:read"})})
                with pytest.raises(ActionError) as scoped:
                    await run(db, no_scope, "org.rename", {"name": "X Team"}, settings=settings)
                assert scoped.value.code == "unknown_action"
                renamed_by_key = await run(
                    db,
                    admin_key,
                    "org.rename",
                    {"name": "Key Renamed"},
                    apply=True,
                    reason=REASON,
                    request_id="k1",
                    settings=settings,
                )
                assert renamed_by_key["applied"] is True
                # An admin may not rename the owner (only the owner's key may).
                with pytest.raises(ActionError) as owner_profile:
                    await run(
                        db,
                        admin_key,
                        "person.rename",
                        {"person_id": str(owner), "name": "Nope"},
                        settings=settings,
                    )
                assert owner_profile.value.code == "owner_only"

            with Session(postgres_harness.engine) as db:
                assert verify_audit_chain_sync(db, tenant).valid
                assert db.get(Tenant, tenant).name == "Key Renamed"
                # No admin action left an operator membership behind.
                assert db.get(Membership, (tenant, boss)) is None
                assert db.get(Membership, (tenant, operator)) is None
        finally:
            await engine.dispose()

    asyncio.run(exercise())
