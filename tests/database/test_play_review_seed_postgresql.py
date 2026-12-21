"""scripts/data-changes/play-review-seed.py on PostgreSQL: dry run, apply, again, undo.

SX-PLAY-REVIEW-A (21 Dec 2026): sample leads with call-history calls for Google Play's reviewer.
"""

import importlib.util
import json
import sys
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk.contracts import DeleteLeads
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadEvent
from ac_platform.lead_desk.store import LeadDesk
from ac_platform.tenancy.models import Tenant
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, World, world

SCRIPT = ROOT / "scripts/data-changes/play-review-seed.py"
SPEC = importlib.util.spec_from_file_location("play_review_seed", SCRIPT)
assert SPEC and SPEC.loader
tool = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = tool  # dataclasses look the module up while it loads
SPEC.loader.exec_module(tool)


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def target(here: World, person: UUID | None = None) -> Any:
    async with here.setup.sessions() as db:
        name = (await db.get(Tenant, here.tenant_id)).name
    return tool.Target(
        tenant_id=here.tenant_id, tenant_name=name, person_id=person or here.setup.state.person_id
    )


async def counts(db: AsyncSession, tenant_id: UUID) -> dict[str, int]:
    """Rows per table that carries this workspace's id."""
    tables = (
        await db.execute(
            text(
                "SELECT table_name FROM information_schema.columns WHERE table_schema = "
                "current_schema() AND column_name = 'tenant_id' ORDER BY table_name"
            )
        )
    ).scalars()
    found: dict[str, int] = {}
    for table in list(tables):
        found[table] = int(
            await db.scalar(
                # Table names come from the catalogue just read, never from input.
                text(f'SELECT count(*) FROM "{table}" WHERE tenant_id = :tenant'),  # noqa: S608
                {"tenant": tenant_id},
            )
            or 0
        )
    return found


async def phone_entries(db: AsyncSession, tenant_id: UUID, person: UUID) -> Any:
    row = await db.get(LeadDeskSettings, tenant_id)
    config = row.config if row is not None else {}
    return {key: (config.get(key) or {}).get(str(person)) for key in ("phones", "phone_devices")}


def test_lock_takes_only_a_mode() -> None:
    assert tool.lock({}) == "dry-run"
    assert tool.lock({"mode": "undo"}) == "undo"
    for raw in (
        {"mode": "wipe"},
        {"tenant": "00000000-0000-0000-0000-000000000001"},
        {"person": "x"},
    ):
        with pytest.raises(tool.Refused):
            tool.lock(raw)
    # The command line itself names only the reviewer's workspace.
    assert tool.Target().tenant_id == UUID("d7f46df7-41d2-48bc-b213-4a81f0289c9a")
    assert tool.Target().tenant_name == "QA Sandbox persona tests"
    assert tool.Target().person_id == UUID("b9c164dc-d89c-4cd7-be7c-dd3eeff42f84")


def test_sample_data_is_fictional_and_in_the_set_aside_range() -> None:
    assert len(tool.LEADS) == 8 and len(tool.CALLS) == 7 and len(tool.ANSWERS) == 3
    assert all(lead.phone.startswith("+9198000000") for lead in tool.LEADS)
    assert len({lead.phone for lead in tool.LEADS}) == 8
    assert {call.lead for call in tool.CALLS} <= {lead.key for lead in tool.LEADS}
    assert all(call.minutes_ago < tool.LEADS_ADDED_MINUTES_AGO for call in tool.CALLS)


def test_refuses_another_workspace_or_a_member(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            now = datetime.now(UTC)
            right = await target(here)
            wrong_name = tool.Target(
                tenant_id=here.tenant_id,
                tenant_name="QA Sandbox persona tests",
                person_id=right.person_id,
            )
            member = await seed(here.setup.engine, tenant_id=here.tenant_id, role="member")
            for bad in (wrong_name, await target(here, member.person_id)):
                for mode in ("dry-run", "apply", "undo"):
                    with pytest.raises(tool.Refused):
                        await tool.run_mode(here.setup.sessions, mode, bad, now)
            async with here.setup.sessions() as db:
                assert not await db.scalar(
                    select(func.count()).select_from(Lead).where(Lead.tenant_id == here.tenant_id)
                )

    run(exercise())


def test_dry_run_apply_again_and_undo(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            now = datetime.now(UTC)
            me = await target(here)
            async with here.setup.sessions() as db:
                start = await counts(db, here.tenant_id)
                phones = await phone_entries(db, here.tenant_id, me.person_id)

            planned = await tool.run_mode(here.setup.sessions, "dry-run", me, now)
            print("\nDRY RUN\n" + json.dumps(planned.__dict__, indent=1, ensure_ascii=False))
            assert len(planned.leads) == 8 and len(planned.calls) == 7 and len(planned.answers) == 3
            assert "DRY RUN: rolled back, nothing written" in planned.notes
            async with here.setup.sessions() as db:
                assert await counts(db, here.tenant_id) == start

            done = await tool.run_mode(here.setup.sessions, "apply", me, now)
            print("\nAPPLY\n" + json.dumps(done.__dict__, indent=1, ensure_ascii=False))
            assert all(call["event_id"] for call in done.calls)
            async with here.setup.sessions() as db:
                leads = (
                    await db.scalars(select(Lead).where(Lead.tenant_id == here.tenant_id))
                ).all()
                assert len(leads) == 8
                assert {lead.owner_person_id for lead in leads} == {me.person_id}
                calls = (
                    await db.scalars(
                        select(LeadEvent).where(
                            LeadEvent.tenant_id == here.tenant_id, LeadEvent.kind == "call"
                        )
                    )
                ).all()
                logged = [event for event in calls if event.data.get("via") == "phone"]
                assert len(logged) == 7
                assert all(event.data.get("confirmation") == "call_log" for event in logged)
                assert all(event.actor_person_id == me.person_id for event in logged)
                connected = sorted(
                    event.data["duration_seconds"] for event in logged if event.data["connected"]
                )
                assert connected == [107, 125, 198, 272, 372]
                stages = {lead.name: lead.stage for lead in leads}
                assert stages["Rohan Deshpande"] == "interested"
                assert stages["Kavya Raman"] == "follow_up"
                assert stages["Imran Qureshi"] == "new"
                # The sample phone never became the reviewer's phone on Team.
                assert await phone_entries(db, here.tenant_id, me.person_id) == phones
                after_apply = await counts(db, here.tenant_id)

            # The lead page shows the call-history calls (what the reviewer opens).
            here.as_admin()
            arjun = next(lead for lead in done.leads if lead["name"] == "Arjun Bhatt")
            page = await here.client.get(f"{BASE}/leads/{arjun['lead_id']}")
            assert page.status_code == 200, page.text
            shown = [
                event
                for event in page.json()["events"]
                if event["kind"] == "call" and event.get("via") == "phone"
            ]
            assert sorted((event["direction"], event["duration_seconds"]) for event in shown) == [
                ("incoming", 198),
                ("outgoing", 0),
            ]
            assert {event.get("confirmation") for event in shown} == {"call_log"}

            # Again, two hours later: the same leads, calls and answers, nothing new.
            again = await tool.run_mode(here.setup.sessions, "apply", me, now + timedelta(hours=2))
            assert "already seeded: replayed at the first run's time, nothing new" in again.notes
            assert [call["event_id"] for call in again.calls] == [
                call["event_id"] for call in done.calls
            ]
            assert all(lead["already"] for lead in again.leads)
            assert [lead["lead_id"] for lead in again.leads] == [
                lead["lead_id"] for lead in done.leads
            ]
            async with here.setup.sessions() as db:
                assert await counts(db, here.tenant_id) == after_apply

            undone = await tool.run_mode(here.setup.sessions, "undo", me, now)
            print("\nUNDO\n" + json.dumps(undone.__dict__, indent=1, ensure_ascii=False))
            assert undone.removed["deleted"] == 8
            async with here.setup.sessions() as db:
                end = await counts(db, here.tenant_id)
                left = {
                    table: end[table] - start[table]
                    for table in end
                    if end[table] != start.get(table, 0)
                }
                print("\nROWS LEFT AFTER UNDO (vs before the seed)\n" + json.dumps(left, indent=1))
                assert end["lead_desk_leads"] == start["lead_desk_leads"]
                assert end["lead_desk_events"] == start["lead_desk_events"]
                assert set(left) <= ALLOWED_AFTER_UNDO, left
                assert await phone_entries(db, here.tenant_id, me.person_id) == phones
            assert (await tool.run_mode(here.setup.sessions, "undo", me, now)).removed[
                "deleted"
            ] == 0

    run(exercise())


def test_half_seeded_workspace_is_refused_and_undo_still_cleans(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            now = datetime.now(UTC)
            me = await target(here)
            done = await tool.run_mode(here.setup.sessions, "apply", me, now)
            gone = UUID(done.leads[0]["lead_id"])
            async with here.setup.sessions() as db, db.begin():
                admin = await tool.viewer(db, me)
                await LeadDesk(db, admin, now=now).delete_leads(
                    DeleteLeads(command_id=uuid4(), lead_ids=(gone,))
                )
            with pytest.raises(tool.Refused, match="run undo first"):
                await tool.run_mode(here.setup.sessions, "apply", me, now)
            assert (await tool.run_mode(here.setup.sessions, "undo", me, now)).removed[
                "deleted"
            ] == 7

    run(exercise())


# What the app's own lead delete keeps by design (lead_desk/deletion.py): the audit trail,
# bell lines (retired, kept in the bell's history) and outreach touch counters.
ALLOWED_AFTER_UNDO = {
    "audit_events",
    "notifications",
    "lead_desk_touches",
    "lead_desk_outreach_touches",
}
