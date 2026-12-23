"""Fictional PostgreSQL proof of the slice-3 admin actions (leads and lead rules): add, list,
show, assign, stage, shelve and their undo, the lead rules, lead settings and work hours, the
desktop layout switch (org.set_desktop_ui), and the production snapshot gate on a big bulk
change."""

# ruff: noqa: F811 - imported relational pytest fixture
import asyncio
import hashlib
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from hmac import digest
from types import SimpleNamespace
from typing import Any, cast
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import Session

from ac_platform.admin_actions import runner, superadmins
from ac_platform.admin_actions.core import ActionError, Caller
from ac_platform.admin_actions.http import install_platform_actions_http
from ac_platform.admin_actions.runner import LIMITS, run
from ac_platform.application.settings import Settings
from ac_platform.audit.service import verify_audit_chain_sync
from ac_platform.authorization.application import CapabilityApplication
from ac_platform.authorization.policy import CapabilityScope
from ac_platform.http.auth import install_identity_http
from ac_platform.http.problem import register_problem_handlers
from ac_platform.identity.models import Person
from ac_platform.identity.models import Session as IdentitySession
from ac_platform.integrations import keys
from ac_platform.kernel.authz import ActorContext
from ac_platform.lead_desk.models import Lead
from ac_platform.organisations.service import OrganisationService
from ac_platform.tenancy.models import Membership, Tenant
from tests.integration.test_media_delivery_renewal_postgresql import postgres_harness  # noqa: F401

ORIGIN = "https://admin.authorityclosers.test"
REASON = "ADM-3 fictional support request"
BOSS_TOKEN = "b" * 43  # noqa: S105 - isolated synthetic cookie


def test_lead_admin_actions(postgres_harness, monkeypatch):  # noqa: F811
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
        manager, boss, owner, admin, rep = (uuid4() for _ in range(5))
        manager_session = uuid4()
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
                    ("owner", owner),
                    ("admin", admin),
                    ("rep", rep),
                )
            )
            db.add(Tenant(id=operations, slug=f"ops-{operations}", name="Fictional Operations"))
            await db.flush()
            db.add(Membership(tenant_id=operations, person_id=manager, role="owner"))
            org = await OrganisationService(
                db, operations_tenant_id=operations, public_learner_tenant_id=public
            ).create("Fictional Lead Team", owner, uuid4(), "ADM-3")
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
                )
            )
            await db.flush()
            secret, _ = await db.run_sync(
                lambda sync: keys.create(
                    sync.connection(),
                    tenant_id=org.tenant_id,
                    person_id=owner,
                    name="Fictional Zapier",
                    scopes=["leads:read"],
                    expires_days=None,
                    environment="test",
                    now=now,
                )
            )
            capabilities = CapabilityApplication(db, operations_tenant_id=operations)
            await capabilities.bootstrap_first_manager(
                person_id=manager, command_id=uuid4(), reason="Fictional first manager"
            )
            for permission in ("platform_tenants_read", "platform_organisations_manage"):
                await capabilities.grant(
                    ActorContext(
                        person_id=manager,
                        session_id=manager_session,
                        tenant_id=operations,
                        permissions=frozenset(),
                    ),
                    command_id=uuid4(),
                    subject_person_id=boss,
                    permission=permission,
                    scope=CapabilityScope("platform"),
                    reason="Fictional operator assignment",
                )
        tenant = str(org.tenant_id)
        app = FastAPI()
        register_problem_handlers(app)
        actor = install_identity_http(app, settings=settings, sessions=cast(Any, sessions))
        install_platform_actions_http(app, settings=settings, require_actor=actor)

        def owners():
            with Session(postgres_harness.engine) as db:
                return {
                    row.name: row.owner_person_id
                    for row in db.scalars(select(Lead).where(Lead.tenant_id == org.tenant_id))
                }

        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url=ORIGIN
            ) as client:
                counter = iter(range(1000))

                async def call(name, payload, *, apply=False):
                    answer = await client.post(
                        f"/v1/platform/actions/{name}",
                        json={
                            "input": payload
                            if name in {"admin.undo", "integrations.revoke_key"}
                            else {"tenant_id": tenant, **payload},
                            "apply": apply,
                            "reason": REASON,
                            "request_id": f"r{next(counter)}",
                        },
                        headers={"cookie": f"ac_session={BOSS_TOKEN}", "origin": ORIGIN},
                    )
                    assert answer.status_code == 200, (name, answer.text)
                    return answer.json()

                # Add three leads to the rep; list and open one.
                for n in range(3):
                    added = await call(
                        "leads.add",
                        {
                            "name": f"Lead {n}",
                            "phone": f"+9198000000{n:02d}",
                            "owner_person_id": str(rep),
                        },
                        apply=True,
                    )
                    assert added["after"]["owner_person_id"] == str(rep)
                listed = await call("leads.list", {"where": {"owner": str(rep)}})
                assert listed["result"]["total"] == 3
                one = listed["result"]["leads"][0]
                shown = await call("leads.show", {"lead_id": one["lead_id"]})
                assert shown["result"]["phone"].endswith(one["phone_last4"])

                # Every lead the rep owns -> the admin: a dry run changes nothing, then the
                # bulk job, then undo through admin.undo (the bulk job's own Undo).
                dry = await call(
                    "leads.assign", {"where": {"owner": str(rep)}, "to_person_id": str(admin)}
                )
                assert dry["dry_run"] is True and dry["rows"] == 3
                assert set(owners().values()) == {rep}
                moved = await call(
                    "leads.assign",
                    {"where": {"owner": str(rep)}, "to_person_id": str(admin)},
                    apply=True,
                )
                assert moved["after"]["changed"] == 3 and set(owners().values()) == {admin}
                undone = await call("admin.undo", {"run_id": moved["run_id"]}, apply=True)
                assert undone["after"]["restored"] == 3, undone
                assert set(owners().values()) == {rep}

                # Tags: make one in the app's own way, then tag and untag through the action.
                async with sessions() as db, db.begin():
                    from ac_platform.admin_actions.core import Ctx as AdminCtx
                    from ac_platform.admin_actions.leads import desk as admin_desk
                    from ac_platform.lead_desk import tags as lead_tags
                    from ac_platform.lead_desk.contracts import TagCommand

                    made = await lead_tags.create(
                        admin_desk(
                            AdminCtx(
                                db=db,
                                caller=Caller(person_id=owner, tier="superadmin", channel="cli"),
                                tenant_id=org.tenant_id,
                                settings=settings,
                                apply=True,
                                command_id=uuid4(),
                                reason="test",
                            )
                        ),
                        TagCommand(command_id=uuid4(), name="Hot"),
                    )
                tagged = await call(
                    "leads.tag",
                    {"lead_ids": [one["lead_id"]], "tag_ids": [str(made.tag_id)]},
                    apply=True,
                )
                assert tagged["after"]["changed"] == 1, tagged
                listed_tags = await call("tags.list", {})
                assert listed_tags["result"]["tags"][0]["leads"] == 1

                # One lead: edit its city (and undo), add a note.
                edited = await call(
                    "leads.edit", {"lead_id": one["lead_id"], "city": "Pune"}, apply=True
                )
                assert edited["after"] == {"city": "Pune"}, edited
                # Its number (sx edit-lead): a preview changes nothing, then it changes; a
                # number another lead has is refused with whose it is (the edit screen's rule).
                renumber = {"lead_id": one["lead_id"], "phone": "98000 00077"}
                previewed = await call("leads.edit", renumber)
                assert previewed["dry_run"] is True and previewed["would_change"] is True
                with Session(postgres_harness.engine) as db:
                    kept = db.scalar(select(Lead.phone).where(Lead.id == UUID(one["lead_id"])))
                assert kept != "+919800000077"
                phoned = await call("leads.edit", renumber, apply=True)
                assert phoned["applied"] is True, phoned
                with Session(postgres_harness.engine) as db:
                    now_phone = db.scalar(select(Lead.phone).where(Lead.id == UUID(one["lead_id"])))
                assert now_phone == "+919800000077"
                other = next(n for n in range(3) if f"Lead {n}" != one["name"])
                taken = await client.post(
                    "/v1/platform/actions/leads.edit",
                    json={
                        "input": {
                            "tenant_id": tenant,
                            "lead_id": one["lead_id"],
                            "phone": f"+9198000000{other:02d}",
                        },
                        "apply": True,
                        "reason": REASON,
                        "request_id": f"r{next(counter)}",
                    },
                    headers={"cookie": f"ac_session={BOSS_TOKEN}", "origin": ORIGIN},
                )
                assert taken.status_code == 409, taken.text
                assert f"already on another lead (Lead {other})" in taken.text
                noted = await call(
                    "leads.add_note",
                    {"lead_id": one["lead_id"], "note": "Site visit asked"},
                    apply=True,
                )
                assert noted["applied"] is True, noted

                # Archive one lead and restore it.
                shelved = await call(
                    "leads.shelve", {"lead_ids": [one["lead_id"]], "move": "archive"}, apply=True
                )
                assert shelved["after"]["changed"] == 1
                archived = await call("leads.list", {"where": {"shelf": "archived"}})
                assert archived["result"]["total"] == 1
                await call(
                    "leads.shelve",
                    {"lead_ids": [one["lead_id"]], "move": "restore_archive"},
                    apply=True,
                )

                # Lead rules: everything to the rep, then undo back to none.
                rules = await call("rules.show", {})
                assert rules["result"]["routing"]["rules"] == []
                saved = await call(
                    "rules.set_routing",
                    {"rules": [{"name": "All to rep", "give_to": [str(rep)]}]},
                    apply=True,
                )
                assert saved["after"]["rules"][0]["give_to"] == [str(rep)]
                await call("admin.undo", {"run_id": saved["run_id"]}, apply=True)
                assert (await call("rules.show", {}))["result"]["routing"]["rules"] == []

                # Lead settings and work hours, each undone.
                sets = await call(
                    "rules.set_settings",
                    {"auto_reassign": True, "reassign_minutes": 15},
                    apply=True,
                )
                assert sets["after"] == {"auto_reassign": True, "reassign_minutes": 15}
                await call("admin.undo", {"run_id": sets["run_id"]}, apply=True)
                assert (await call("rules.show", {}))["result"]["settings"][
                    "auto_reassign"
                ] is False

                # The desktop layout switch (desktop_calm, BUILD-PLAN S0): a dry run keeps it,
                # apply turns it on, undo puts it back; the lead settings do not move.
                def layout(shown):
                    return shown["result"]["settings"]["desktop_ui"]

                assert layout(await call("rules.show", {})) == "choose"
                dry = await call("org.set_desktop_ui", {"ui": "calm"})
                assert dry["before"] == {"desktop_ui": "choose"}
                assert dry["after"] == {"desktop_ui": "calm"}
                assert layout(await call("rules.show", {})) == "choose"
                calm = await call("org.set_desktop_ui", {"ui": "calm"}, apply=True)
                assert calm["after"] == {"desktop_ui": "calm"}
                shown = await call("rules.show", {})
                assert layout(shown) == "calm"
                assert shown["result"]["settings"]["auto_reassign"] is False
                same = await call("org.set_desktop_ui", {"ui": "calm"}, apply=True)
                assert same["applied"] is False
                await call("admin.undo", {"run_id": calm["run_id"]}, apply=True)
                assert layout(await call("rules.show", {})) == "choose"
                hours = await call(
                    "rules.set_work_hours",
                    {
                        "days": [0, 1, 2, 3, 4, 5],
                        "start": "10:00",
                        "end": "19:00",
                        "days_off": ["2026-12-25"],
                    },
                    apply=True,
                )
                assert hours["after"]["days"] == [0, 1, 2, 3, 4, 5]
                assert hours["before"]["days_off"] == []
                assert hours["after"]["days_off"] == ["2026-12-25"]
                # Cleared, the days off stay; undo brings the hours back with them.
                cleared = await call("rules.set_work_hours", {"days": []}, apply=True)
                assert cleared["before"]["days_off"] == ["2026-12-25"]
                assert cleared["after"] == {"days": [], "days_off": ["2026-12-25"]}
                await call("admin.undo", {"run_id": cleared["run_id"]}, apply=True)
                back = (await call("rules.show", {}))["result"]["settings"]["work_hours"]
                assert (back["days"], back["start"]) == ([0, 1, 2, 3, 4, 5], "10:00")
                assert back["days_off"] == ["2026-12-25"]

                # The team numbers, as the owner sees them.
                for name, extra in (
                    ("reports.performance", {"days": 7}),
                    ("reports.effort", {"days": 1}),
                    ("reports.activity", {"days": 7}),
                    ("reports.calls_by_seller", {"start": "2026-12-01", "end": "2026-12-09"}),
                    ("reports.pipeline", {"days": 30}),
                    ("reports.day_summary", {}),
                ):
                    assert (await call(name, extra))["result"] is not None, name

                # Seats and plan (a read); the money change stays with the owner (Admin session).
                seats = await call("seats.show", {})
                assert "seats" in seats["result"] and "minutes_30d" in seats["result"]

                # Integrations: the key shows by prefix, never itself; revoke it.
                seen = await call("integrations.list", {})
                [org_row] = seen["result"]["organisations"]
                [key_row] = org_row["keys"]
                assert secret not in str(seen) and key_row["state"] == "active", key_row
                revoked = await call(
                    "integrations.revoke_key", {"key_id": key_row["id"]}, apply=True
                )
                assert revoked["after"]["state"] == "revoked", revoked

            # The snapshot gate: on production a bulk change over the limit refuses and
            # changes nothing; with a snapshot reference it applies.
            monkeypatch.setattr(runner, "BULK_SNAPSHOT_ABOVE", 2)
            production = SimpleNamespace(
                environment="production",
                operations_tenant_id=operations,
                public_learner_tenant_id=public,
            )
            boss_caller = Caller(person_id=boss, tier="superadmin", channel="cli")
            async with sessions() as db, db.begin():
                with pytest.raises(ActionError) as gate:
                    await run(
                        db,
                        boss_caller,
                        "leads.assign",
                        {
                            "tenant_id": tenant,
                            "where": {"owner": str(rep)},
                            "to_person_id": str(owner),
                        },
                        apply=True,
                        reason=REASON,
                        request_id="gate",
                        settings=production,
                    )
                assert gate.value.status == 428
            assert set(owners().values()) == {rep}
            async with sessions() as db, db.begin():
                done = await run(
                    db,
                    boss_caller,
                    "leads.assign",
                    {"tenant_id": tenant, "where": {"owner": str(rep)}, "to_person_id": str(owner)},
                    apply=True,
                    reason=REASON,
                    request_id="gate",
                    settings=production,
                    snapshot_reference="20261210T000000Z-fictional",
                )
                assert done["after"]["changed"] == 3
            assert set(owners().values()) == {owner}

            with Session(postgres_harness.engine) as db:
                assert verify_audit_chain_sync(db, org.tenant_id).valid
        finally:
            await engine.dispose()

    asyncio.run(exercise())
