"""Leave authorization, concurrent revisions, audit and real routing on disposable PostgreSQL."""

from __future__ import annotations

import asyncio
import importlib.util
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import Engine, func, inspect, select

from ac_platform.audit.models import AuditEvent
from ac_platform.db.models import model_metadata
from ac_platform.lead_desk import leave
from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.models import Lead, LeadAvailability, LeadRep
from ac_platform.lead_desk.store import LeadDesk, Viewer
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def migration() -> Any:
    path = ROOT / "db/migrations/versions/20261203_0171_lead_desk_availability.py"
    spec = importlib.util.spec_from_file_location("leave_migration", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_migration_is_additive_and_reversible_only_while_unused(postgres_harness: Engine) -> None:
    from scripts.ci.migration_schema_gate import check_operations
    from scripts.ops.migration_safety import classify_source

    module = migration()
    assert (module.revision, module.down_revision) == ("20261203_0171", "20261203_0170")
    path = Path(module.__file__)
    verdict = classify_source(path.read_text(), str(path))
    assert verdict.verdict == "additive", verdict.reasons
    check_operations([verdict], {("public", "memberships"), ("public", "persons")})
    with postgres_harness.begin() as connection:
        with Operations.context(MigrationContext.configure(connection)):
            module.downgrade()
            assert "lead_desk_availability" not in inspect(connection).get_table_names()
            module.upgrade()
        assert compare_metadata(MigrationContext.configure(connection), model_metadata()) == []


def test_self_admin_dates_routing_distribution_return_and_preserved_history(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            person = here.seller.person_id
            today = datetime.now(IST).date()
            tomorrow = today + timedelta(days=1)

            async def put(revision: int, **values: Any) -> Any:
                return await here.client.put(
                    f"{BASE}/availability/{person}",
                    json={
                        "command_id": str(uuid4()),
                        "expected_revision": revision,
                        "status": "on_leave",
                        "starts_on": today.isoformat(),
                        **values,
                    },
                    headers=WRITE,
                )

            # Sellers see and change their own availability, never someone else's.
            mine = await here.client.get(f"{BASE}/availability/me")
            assert mine.status_code == 200 and mine.json()["revision"] == 0
            assert mine.json()["can_edit"] is True
            assert (await here.client.get(f"{BASE}/availability")).status_code == 403
            refused = await here.client.put(
                f"{BASE}/availability/{here.setup.state.person_id}",
                json={"command_id": str(uuid4()), "expected_revision": 0, "status": "available"},
                headers=WRITE,
            )
            assert refused.status_code == 403
            booked = await put(
                0,
                starts_on=tomorrow.isoformat(),
                ends_on=(tomorrow + timedelta(days=1)).isoformat(),
            )
            assert booked.status_code == 200, booked.text
            assert booked.json()["state"] == "scheduled"

            here.as_admin()
            future = await here.client.post(
                f"{BASE}/leads",
                json={
                    "command_id": str(uuid4()),
                    "name": "Fictional Future",
                    "phone": "9876085101",
                    "assign": "rules",
                },
                headers=WRITE,
            )
            assert future.status_code == 201, future.text
            assert future.json()["lead"]["owner_person_id"] == str(person)
            lead_id = UUID(future.json()["lead"]["lead_id"])
            here.as_seller()
            current = await put(1, ends_on=today.isoformat(), reason=" Annual leave ")
            assert current.status_code == 200, current.text
            assert (
                current.json()["state"] == "on_leave" and current.json()["reason"] == "Annual leave"
            )
            assert current.json()["assigned_leads"] == 1
            assert (await put(1)).status_code == 409
            for bad in (
                {"starts_on": None},
                {"ends_on": (today - timedelta(days=1)).isoformat()},
                {"reason": "x" * 201},
            ):
                assert (await put(2, **bad)).status_code == 422

            here.as_admin()
            team = (await here.client.get(f"{BASE}/team")).json()
            rep = next(row for row in team["reps"] if row["person_id"] == str(person))
            assert (
                rep["available"] is False
                and rep["taking_leads"] is True
                and rep["on_leave"] is True
            )
            routing = (await here.client.get(f"{BASE}/routing-rules")).json()
            assert (
                next(row for row in routing["people"] if row["person_id"] == str(person))[
                    "on_leave"
                ]
                is True
            )
            detail = (await here.client.get(f"{BASE}/leads/{lead_id}")).json()
            assert (
                next(row for row in detail["reps"] if row["person_id"] == str(person))["on_leave"]
                is True
            )
            edited = await here.client.put(
                f"{BASE}/team/{person}",
                json={
                    "expected_revision": rep["revision"],
                    "available": rep["taking_leads"],
                    "max_open": 60,
                },
                headers=WRITE,
            )
            assert edited.status_code == 200, edited.text
            skipped = await here.client.post(
                f"{BASE}/leads",
                json={
                    "command_id": str(uuid4()),
                    "name": "Fictional Waiting",
                    "phone": "9876085102",
                    "assign": "rules",
                },
                headers=WRITE,
            )
            assert skipped.status_code == 201, skipped.text
            assert skipped.json()["lead"]["owner_person_id"] is None
            waiting_id = skipped.json()["lead"]["lead_id"]
            spread = await here.client.post(
                f"{BASE}/leads/distribute",
                json={
                    "command_id": str(uuid4()),
                    "lead_ids": [waiting_id],
                    "sellers": [str(person)],
                    "rule": "even",
                },
                headers=WRITE,
            )
            assert spread.status_code == 200, spread.text
            assert spread.json()["moved"] == 0 and spread.json()["left"] == {"everyone_away": 1}
            async with here.setup.sessions() as db:
                assert (await db.get(Lead, lead_id)).owner_person_id == person

            # Managers can edit another member; an indefinite leave is never auto-ended.
            indefinite = await put(2, ends_on=None)
            assert indefinite.status_code == 200 and indefinite.json()["ends_on"] is None
            here.as_seller()
            # Turning Taking off during leave must survive I'm back.
            assert (
                await here.client.put(f"{BASE}/me/taking", json={"taking": False}, headers=WRITE)
            ).status_code == 200
            returned_body = {
                "command_id": str(uuid4()),
                "expected_revision": 3,
                "status": "available",
            }
            returned = await here.client.put(
                f"{BASE}/availability/{person}", json=returned_body, headers=WRITE
            )
            assert returned.status_code == 200 and returned.json()["state"] == "available"
            assert (await here.client.get(f"{BASE}/me")).json()["taking_leads"] is False
            assert (
                await here.client.put(
                    f"{BASE}/availability/{person}", json=returned_body, headers=WRITE
                )
            ).status_code == 200
            assert (
                await here.client.put(
                    f"{BASE}/availability/{person}",
                    json={**returned_body, "expected_revision": 4},
                    headers=WRITE,
                )
            ).status_code == 409
            assert (
                await here.client.put(f"{BASE}/me/taking", json={"taking": True}, headers=WRITE)
            ).status_code == 200
            here.as_admin()
            preview = await here.client.post(
                f"{BASE}/leads/distribute",
                json={
                    "command_id": str(uuid4()),
                    "lead_ids": [waiting_id],
                    "sellers": [str(person)],
                    "rule": "even",
                    "preview": True,
                },
                headers=WRITE,
            )
            assert preview.status_code == 200 and preview.json()["moved"] == 1
            listing = await here.client.get(f"{BASE}/availability")
            assert listing.status_code == 200
            assert (
                next(p for p in listing.json()["people"] if p["person_id"] == str(person))[
                    "assigned_leads"
                ]
                == 1
            )

            async with here.setup.sessions() as db:
                history = (
                    await db.scalars(
                        select(LeadAvailability)
                        .where(LeadAvailability.tenant_id == here.tenant_id)
                        .order_by(LeadAvailability.revision)
                    )
                ).all()
                assert [row.status for row in history] == [
                    "on_leave",
                    "on_leave",
                    "on_leave",
                    "available",
                ]
                assert history[1].reason == "Annual leave"
                assert history[2].actor_person_id == here.setup.state.person_id
                assert (await db.get(LeadRep, (here.tenant_id, person))).available is True
                assert (
                    await db.scalar(
                        select(func.count())
                        .select_from(AuditEvent)
                        .where(
                            AuditEvent.tenant_id == here.tenant_id,
                            AuditEvent.action == "lead_desk.availability.changed",
                        )
                    )
                    == 4
                )
            with (
                pytest.raises(RuntimeError, match="forward recovery"),
                postgres_harness.begin() as connection,
                Operations.context(MigrationContext.configure(connection)),
            ):
                migration().downgrade()

    run(exercise())


def test_tenant_isolation_safe_origin_expiry_and_backup_pool(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            other = await seed(here.setup.engine)
            second = await seed(here.setup.engine, tenant_id=here.tenant_id, role="member")
            today = datetime.now(IST).date()
            command = {
                "command_id": str(uuid4()),
                "expected_revision": 0,
                "status": "on_leave",
                "starts_on": today.isoformat(),
            }
            url = f"{BASE}/availability/{here.seller.person_id}"
            assert (
                await here.client.put(
                    url, json=command, headers={"Origin": "https://untrusted.invalid"}
                )
            ).status_code == 403
            assert (
                await here.client.put(
                    f"{BASE}/availability/{other.person_id}", json=command, headers=WRITE
                )
            ).status_code == 404
            assert (
                await here.client.put(url + "?extra=1", json=command, headers=WRITE)
            ).status_code == 422
            assert (
                await here.client.put(
                    url, json={**command, "ends_on": today.isoformat()}, headers=WRITE
                )
            ).status_code == 200
            async with here.setup.sessions() as db:
                desk = LeadDesk(
                    db,
                    Viewer(here.setup.state.person_id, here.tenant_id, "admin", "Fictional Admin"),
                    now=datetime.now(UTC),
                )
                pool = {rep.state.person_id: rep.state.available for rep in await desk._reps()}
                assert pool[here.seller.person_id] is False and pool[second.person_id] is True
                # The same pool feeds allocation, routing and SLA automatic backups.
                desk.now += timedelta(days=1)
                pool = {rep.state.person_id: rep.state.available for rep in await desk._reps()}
                assert pool[here.seller.person_id] is True
                assert not await leave.away(db, other.tenant_id, desk.now)

    run(exercise())


def test_concurrent_first_edits_have_one_winner(postgres_harness: Engine, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            person = here.seller.person_id
            body = {
                "expected_revision": 0,
                "status": "on_leave",
                "starts_on": datetime.now(IST).date().isoformat(),
            }
            answers = await asyncio.gather(
                *(
                    here.client.put(
                        f"{BASE}/availability/{person}",
                        json={**body, "command_id": str(uuid4())},
                        headers=WRITE,
                    )
                    for _ in range(2)
                )
            )
            assert sorted(answer.status_code for answer in answers) == [200, 409]
            async with here.setup.sessions() as db:
                assert (
                    await db.scalar(
                        select(func.count())
                        .select_from(LeadAvailability)
                        .where(LeadAvailability.tenant_id == here.tenant_id)
                    )
                    == 1
                )

    run(exercise())


def test_sales_manager_cannot_change_teammate_leave(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    from tests.database.test_conversation_account_library_postgresql import _session

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            manager = await seed(here.setup.engine, tenant_id=here.tenant_id, role="manager")
            token = await _session(here.setup, manager)
            here.client.cookies.set(here.setup.settings.session_cookie_name, token)
            body = {
                "command_id": str(uuid4()),
                "expected_revision": 0,
                "status": "on_leave",
                "starts_on": datetime.now(IST).date().isoformat(),
            }
            denied = await here.client.put(
                f"{BASE}/availability/{here.seller.person_id}", json=body, headers=WRITE
            )
            assert denied.status_code == 403
            assert (await here.client.get(f"{BASE}/availability")).status_code == 200
            assert (
                await here.client.put(
                    f"{BASE}/availability/{manager.person_id}", json=body, headers=WRITE
                )
            ).status_code == 200
            viewer = await seed(here.setup.engine, tenant_id=here.tenant_id, role="viewer")
            viewer_token = await _session(here.setup, viewer)
            here.client.cookies.set(here.setup.settings.session_cookie_name, viewer_token)
            own = await here.client.get(f"{BASE}/availability/me")
            assert own.status_code == 200 and own.json()["can_edit"] is False
            assert (
                await here.client.put(
                    f"{BASE}/availability/{viewer.person_id}", json=body, headers=WRITE
                )
            ).status_code == 403

    run(exercise())


def test_automatic_reassignment_skips_leave_backup(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    import httpx

    from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
    from tests.database.test_lead_desk_reassign_guard_postgresql import (
        _add,
        _given,
        _lead,
        _noon,
        _seen,
        _sweep,
        _world,
    )

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            now = _noon()
            first, absent, backup = await _world(setup, since=now - timedelta(hours=2))
            for seller in (first, absent, backup):
                await _seen(setup, seller, now)
            async with setup.sessions() as db, db.begin():
                desk = LeadDesk(
                    db,
                    Viewer(
                        setup.state.person_id, setup.state.tenant_id, "admin", "Fictional Admin"
                    ),
                    now=now,
                )
                await leave.save(
                    desk,
                    absent,
                    leave.AvailabilityCommand(
                        command_id=uuid4(),
                        expected_revision=0,
                        status="on_leave",
                        starts_on=now.astimezone(IST).date(),
                    ),
                )
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                lead_id = await _add(client, "Fictional Leave Backup", "9876085201")
            await _given(setup, lead_id, now - timedelta(minutes=31), owner=first)
            assert (await _sweep(setup, now))[0] == 1
            assert (await _lead(setup, lead_id)).owner_person_id == backup
        finally:
            await setup.engine.dispose()

    run(exercise())
