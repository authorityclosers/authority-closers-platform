"""P0-6 integration: exactly-once steps, routing, queue, and tenant/role negatives."""

from collections.abc import Iterator
from datetime import UTC, datetime, time, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, func, select, text, update

from ac_platform.conversation_intelligence.synthetic_import_models import (
    ConversationSandboxOrganisation,
)
from ac_platform.lead_desk import permission
from ac_platform.lead_desk import response_ladder as ladder
from ac_platform.lead_desk.contracts import TaskCommand
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadEvent, LeadRep, LeadTask
from ac_platform.lead_desk.response_queue import view as work_queue
from ac_platform.lead_desk.store import LeadDesk, Viewer
from ac_platform.lead_desk.tasks import TaskBook
from ac_platform.product_updates.models import Notification
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, World, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def admin(here: World) -> Viewer:
    return Viewer(
        person_id=here.setup.state.person_id,
        tenant_id=here.tenant_id,
        role="admin",
        name="Fictional admin",
    )


async def configure(here: World, at: datetime, **values: Any) -> None:
    async with here.setup.sessions() as db, db.begin():
        await ladder.save(
            LeadDesk(db, admin(here), now=at - timedelta(minutes=1)),
            ladder.Settings(on=True, **values),
        )


async def capture(here: World, at: datetime, phone: str, **values: Any) -> UUID:
    async with here.setup.sessions() as db, db.begin():
        lead, _ = await LeadDesk(db, admin(here), now=at).ingest(
            {"name": "Fictional enquiry", "phone": phone},
            source="webhook",
            source_label="Fictional website",
            assign="person",
            person_id=here.seller.person_id,
            **values,
        )
        assert lead is not None
        return lead.id


async def sweep(here: World, at: datetime) -> list[Any]:
    async with here.setup.sessions() as db, db.begin():
        return [item for item in await ladder.sweep(db, now=at) if item.tenant_id == here.tenant_id]


def test_fast_ladder_creates_call_task_alerts_managers_and_moves_once(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            at = datetime.combine(datetime.now(UTC).date(), time(6), tzinfo=UTC)
            backup = await seed(here.setup.engine, tenant_id=here.tenant_id, role="member")
            await configure(here, at, mode="pool", agents=[backup.person_id])
            lead_id = await capture(here, at, "+919800009001")
            assert not await sweep(here, at + timedelta(minutes=4))
            first = await sweep(here, at + timedelta(minutes=5))
            assert len(first) == 1 and first[0].people == [here.seller.person_id]
            assert not await sweep(here, at + timedelta(minutes=5))
            second = await sweep(here, at + timedelta(minutes=10))
            assert len(second) == 1 and here.setup.state.person_id in second[0].people
            assert here.seller.person_id not in second[0].people
            assert len(await sweep(here, at + timedelta(minutes=15))) == 1
            assert not await sweep(here, at + timedelta(minutes=16))
            async with here.setup.sessions() as db:
                tasks = (
                    await db.scalars(select(LeadTask).where(LeadTask.lead_id == lead_id))
                ).all()
                assert len(tasks) == 1 and tasks[0].kind == "call_back"
                assert tasks[0].owner_person_id == backup.person_id
                assert (await db.get(Lead, lead_id)).owner_person_id == backup.person_id
                assert (
                    await db.scalar(
                        select(func.count())
                        .select_from(LeadEvent)
                        .where(
                            LeadEvent.lead_id == lead_id,
                            LeadEvent.data["response_ladder_step"].as_integer() > 0,
                            LeadEvent.kind == "edited",
                        )
                    )
                    == 3
                )
                assert (
                    await db.scalar(
                        select(func.count())
                        .select_from(Notification)
                        .where(
                            Notification.tenant_id == here.tenant_id,
                            Notification.dedupe_key.like("response-ladder:%"),
                        )
                    )
                    == 4
                )

    run(exercise())


def test_sweep_skips_a_workspace_whose_settings_row_is_held_and_catches_it_next_tick(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """18 Dec 2026: the sweep locked every settings row and waited, deadlocking with a
    one-workspace writer at container start. Now it skips a held row and returns at once."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            at = datetime.combine(datetime.now(UTC).date(), time(6), tzinfo=UTC)
            await configure(here, at)
            await capture(here, at, "+919800009011")
            async with here.setup.sessions() as holder, holder.begin():
                await holder.get(LeadDeskSettings, here.tenant_id, with_for_update=True)
                async with here.setup.sessions() as db, db.begin():
                    await db.execute(text("SET LOCAL lock_timeout = '2s'"))
                    held = await ladder.sweep(db, now=at + timedelta(minutes=5))
                assert not [item for item in held if item.tenant_id == here.tenant_id]
            assert len(await sweep(here, at + timedelta(minutes=5))) == 1

    run(exercise())


@pytest.mark.parametrize("strategy", ["fewest_open", "turns"])
def test_pool_selection_and_unavailable_agents(
    postgres_harness: Any, tmp_path: Path, strategy: str
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            at = datetime.now(UTC)
            backups = [
                await seed(here.setup.engine, tenant_id=here.tenant_id, role="member")
                for _ in range(2)
            ]
            await configure(
                here,
                at,
                mode="pool",
                agents=[here.seller.person_id, *[b.person_id for b in backups]],
                strategy=strategy,
            )
            picked = set()
            for n in range(2):
                lead_id = await capture(here, at, f"+91980000901{n}")
                await sweep(here, at + timedelta(minutes=15 + n))
                async with here.setup.sessions() as db:
                    owner = (await db.get(Lead, lead_id)).owner_person_id
                    assert owner in {backup.person_id for backup in backups} - picked
                    picked.add(owner)
            # Both backup agents are switched off; the current owner must stay put.
            async with here.setup.sessions() as db, db.begin():
                for backup in backups:
                    db.add(
                        LeadRep(
                            tenant_id=here.tenant_id,
                            person_id=backup.person_id,
                            revision=1,
                            available=False,
                            max_open=None,
                            languages=[],
                            areas=[],
                            interests=[],
                            updated_at=at,
                        )
                    )
            next_id = await capture(here, at + timedelta(minutes=17), "+919800009019")
            await sweep(here, at + timedelta(minutes=32))
            async with here.setup.sessions() as db:
                assert (await db.get(Lead, next_id)).owner_person_id == here.seller.person_id

    run(exercise())


def test_phone_alert_uses_ladder_step_words_for_its_recipient(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            at = datetime.now(UTC) - timedelta(minutes=10)
            await configure(here, at)
            lead_id = await capture(here, at, "+919800009061")
            await sweep(here, at + timedelta(minutes=5))
            async with here.setup.sessions() as db:
                seller = Viewer(
                    person_id=here.seller.person_id,
                    tenant_id=here.tenant_id,
                    role="member",
                    name="Fictional seller",
                )
                message = await ladder.words(
                    LeadDesk(db, seller, now=at + timedelta(minutes=5)), lead_id
                )
                assert message is not None and message.title == "Call this lead now"
                assert (
                    await ladder.words(
                        LeadDesk(db, admin(here), now=at + timedelta(minutes=5)), lead_id
                    )
                    is None
                )
            await sweep(here, at + timedelta(minutes=10))
            here.as_admin()
            response = await here.client.get(f"{BASE}/leads/{lead_id}/alert")
            assert response.status_code == 200, response.text
            assert response.json()["title"] == "Lead waiting for a first call"
            assert "Step 2" in response.json()["body"]
            async with here.setup.sessions() as db:
                assert (
                    await ladder.words(
                        LeadDesk(db, admin(here), now=at + timedelta(minutes=16)), lead_id
                    )
                    is None
                )

            catchup_id = await capture(here, at + timedelta(seconds=1), "+919800009062")
            await sweep(here, at + timedelta(minutes=16))
            async with here.setup.sessions() as db:
                message = await ladder.words(
                    LeadDesk(db, admin(here), now=at + timedelta(minutes=16)), catchup_id
                )
                assert message is not None and message.title == "Response target passed"
                assert "Step 3" in message.body

    run(exercise())


def test_notify_only_and_hours_pause_and_answered_call(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            at = datetime(2026, 12, 7, 12, 25, tzinfo=UTC)  # Monday 17:55 India
            await configure(here, at)
            async with here.setup.sessions() as db, db.begin():
                row = await db.get(LeadDeskSettings, here.tenant_id)
                row.config = {
                    **row.config,
                    "work_hours": {
                        "days": [0, 1, 2, 3, 4],
                        "start": "09:00",
                        "end": "18:00",
                        "pause_leads": False,
                    },
                }
            lead_id = await capture(here, at, "+919800009021")
            assert len(await sweep(here, at + timedelta(minutes=4, seconds=59))) == 0
            assert not await sweep(here, at + timedelta(hours=5))
            # 5 work minutes yesterday + 5 today reaches the manager step.
            tomorrow = datetime(2026, 12, 8, 3, 35, tzinfo=UTC)
            assert len(await sweep(here, tomorrow)) == 2
            async with here.setup.sessions() as db, db.begin():
                lead = await db.get(Lead, lead_id)
                desk = LeadDesk(db, admin(here), now=tomorrow)
                desk._event(
                    lead, "call", {"via": "phone", "connected": False}, actor=here.seller.person_id
                )
            assert len(await sweep(here, tomorrow + timedelta(minutes=5))) == 1
            async with here.setup.sessions() as db, db.begin():
                lead = await db.get(Lead, lead_id)
                assert lead.owner_person_id == here.seller.person_id
                desk = LeadDesk(db, admin(here), now=tomorrow + timedelta(minutes=6))
                desk._event(
                    lead, "call", {"via": "phone", "connected": True}, actor=here.seller.person_id
                )
                detail = await desk.detail(lead_id)
                assert detail.lead.sla is None
            assert not await sweep(here, tomorrow + timedelta(minutes=20))

    run(exercise())


def test_api_reenquiry_queue_and_permission_boundaries(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            at = datetime.now(UTC)
            here.as_admin()
            saved = await here.client.put(
                f"{BASE}/response-ladder", json={"on": True}, headers=WRITE
            )
            assert saved.status_code == 200, saved.text
            lead_id = await capture(here, at + timedelta(seconds=1), "+919800009031")
            await capture(here, at + timedelta(seconds=2), "+919800009031")
            here.as_seller()
            detail = await here.detail(str(lead_id))
            assert detail["lead"]["re_enquiry_count"] == 1
            assert detail["lead"]["source_label"] == "Fictional website"
            assert detail["lead"]["latest_source"] == "Fictional website"
            queue = await here.client.get(f"{BASE}/work-queue")
            assert queue.status_code == 200, queue.text
            assert queue.json()["counts"]["hot"] == 1
            assert len(queue.json()["fresh"]) == 1
            refused = await here.client.put(
                f"{BASE}/response-ladder", json={"on": False}, headers=WRITE
            )
            assert refused.status_code == 403
            # A second tenant's lead is never in this seller's queue.
            outsider = await seed(here.setup.engine, role="member")
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == lead_id)
                    .values(owner_person_id=None, assigned_at=None)
                )
            queue = await here.client.get(f"{BASE}/work-queue")
            assert queue.json()["counts"]["fresh"] == 0
            here.as_admin()
            invalid = await here.client.put(
                f"{BASE}/response-ladder",
                json={"on": True, "mode": "pool", "agents": [str(outsider.person_id)]},
                headers=WRITE,
            )
            assert invalid.status_code == 422

    run(exercise())


def test_routing_rules_no_candidate_retains_owner_and_imports_do_not_escalate(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            at = datetime.now(UTC)
            await configure(here, at, mode="routing_rules")
            lead_id = await capture(here, at, "+919800009041")
            old_id = await capture(here, at - timedelta(hours=1), "+919800009042")
            async with here.setup.sessions() as db, db.begin():
                imported, _ = await LeadDesk(db, admin(here), now=at).ingest(
                    {"name": "Fictional import", "phone": "+919800009043"},
                    source="csv",
                    assign="person",
                    person_id=here.seller.person_id,
                )
                assert imported is not None
            assert len(await sweep(here, at + timedelta(minutes=15))) == 3
            async with here.setup.sessions() as db:
                lead = await db.get(Lead, lead_id)
                assert lead.owner_person_id == here.seller.person_id
                assert (await db.get(Lead, old_id)).owner_person_id == here.seller.person_id
                tasks = (
                    await db.scalars(select(LeadTask).where(LeadTask.tenant_id == here.tenant_id))
                ).all()
                assert len(tasks) == 1 and tasks[0].lead_id == lead_id
            # Current owner is skipped; fallback routing chooses another seller, never the admin.
            backup = await seed(here.setup.engine, tenant_id=here.tenant_id, role="member")
            next_id = await capture(here, at + timedelta(minutes=16), "+919800009044")
            await sweep(here, at + timedelta(minutes=31))
            async with here.setup.sessions() as db:
                assert (await db.get(Lead, next_id)).owner_person_id == backup.person_id

    run(exercise())


@pytest.mark.parametrize("strategy,expected", [("fewest_open", 1), ("turns", 0)])
def test_pool_strategy_is_distinct_for_load_and_turns(
    postgres_harness: Any, tmp_path: Path, strategy: str, expected: int
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            at = datetime.now(UTC)
            backups = [
                await seed(here.setup.engine, tenant_id=here.tenant_id, role="member")
                for _ in range(2)
            ]
            # Backup 0 has one open lead but has waited longer; backup 1 has no open leads.
            async with here.setup.sessions() as db, db.begin():
                for n in range(2):
                    lead, _ = await LeadDesk(
                        db, admin(here), now=at - timedelta(minutes=2 - n)
                    ).ingest(
                        {"name": "Fictional load", "phone": f"+91980000905{n}"},
                        source="webhook",
                        assign="person",
                        person_id=backups[n].person_id,
                    )
                    assert lead is not None
                    if n == 1:
                        lead.stage = "won"
            await configure(
                here, at, mode="pool", agents=[b.person_id for b in backups], strategy=strategy
            )
            lead_id = await capture(here, at, "+919800009053")
            await sweep(here, at + timedelta(minutes=15))
            async with here.setup.sessions() as db:
                assert (await db.get(Lead, lead_id)).owner_person_id == backups[expected].person_id

    run(exercise())


@pytest.mark.parametrize("answer", ["measured", "manual_yes", "manual_no"])
def test_appended_native_call_evidence_controls_ladder_without_rewriting_history(
    postgres_harness: Any, tmp_path: Path, answer: str
) -> None:
    from ac_platform.lead_desk.call_evidence import confirm
    from ac_platform.lead_desk.contracts import CallConfirmation, PhoneLog, PhoneLogCall

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            at = datetime.now(UTC)
            await configure(here, at, working_hours_only=False)
            lead_id = await capture(here, at, "+919800009071")
            pin, device = uuid4(), uuid4()
            viewer = Viewer(
                person_id=here.seller.person_id,
                tenant_id=here.tenant_id,
                role="member",
                name="Fictional seller",
            )
            async with here.setup.sessions() as db, db.begin():
                desk = LeadDesk(db, viewer, now=at + timedelta(minutes=1))
                await desk.record_call(
                    lead_id,
                    command_id=pin,
                    submission_id=None,
                    simulated=False,
                    duration_seconds=None,
                    tracked_started_at=at + timedelta(seconds=30),
                )
                detail = await desk.detail(lead_id)
                assert detail.lead.sla is not None
                assert detail.lead.connected_calls == 0
            async with here.setup.sessions() as db, db.begin():
                desk = LeadDesk(db, viewer, now=at + timedelta(minutes=2))
                await desk.log_phone_calls(
                    PhoneLog(
                        device_id=device,
                        calls=(
                            PhoneLogCall(
                                log_id="fictional-log",
                                number="+919800009071",
                                started_at=at + timedelta(seconds=30),
                                duration_seconds=42,
                                direction="outgoing",
                                in_app=True,
                                app_call_id=pin,
                                lead_id=lead_id,
                                confirmation="call_log"
                                if answer == "measured"
                                else "not_confirmed",
                            ),
                        ),
                    )
                )
                if answer != "measured":
                    assert (await desk.detail(lead_id)).lead.sla is not None
                    event = await desk._command_seen(pin)
                    assert event is not None
                    await confirm(
                        desk,
                        lead_id,
                        event.id,
                        CallConfirmation(
                            command_id=uuid4(),
                            connected=answer == "manual_yes",
                        ),
                    )
                detail = await desk.detail(lead_id)
                stops = answer != "manual_no"
                assert (detail.lead.sla is None) is stops
                assert detail.lead.connected_calls == int(stops)
                # Signal projection must never mutate the original audit event.
                stored = await desk._command_seen(pin)
                assert stored is not None and stored.data["confirmation"] == "not_confirmed"
                assert stored.data.get("connected") is None
            fired = await sweep(here, at + timedelta(minutes=5))
            assert bool(fired) is (answer == "manual_no")
            async with here.setup.sessions() as db:
                stored = await db.scalar(select(LeadEvent).where(LeadEvent.command_id == pin))
                assert stored.data["confirmation"] == "not_confirmed"

    run(exercise())


@pytest.mark.parametrize("sandbox", [False, True])
def test_home_queue_excludes_test_work_except_in_a_sandbox(
    postgres_harness: Any, tmp_path: Path, sandbox: bool
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            # 05:17 India: no calls today, three open tasks from yesterday.
            now = datetime(2026, 12, 4, 23, 47, tzinfo=UTC)
            seller = Viewer(
                person_id=here.seller.person_id,
                tenant_id=here.tenant_id,
                role="member",
                name="Fictional seller",
            )
            ids: list[UUID] = []
            async with here.setup.sessions() as db, db.begin():
                if sandbox:
                    db.add(
                        ConversationSandboxOrganisation(
                            tenant_id=here.tenant_id,
                            approved_by_person_id=here.setup.state.person_id,
                            approval_reference="test: fictional Home queue sandbox",
                            created_at=now,
                        )
                    )
                for n, test_data in enumerate((False, False, True, True)):
                    at = now - (timedelta(hours=12) if n % 2 == 0 else timedelta(days=2))
                    lead, _ = await LeadDesk(db, admin(here), now=at).ingest(
                        {
                            "name": "Fictional testing buyer" if n == 1 else "Fictional buyer",
                            "phone": f"+91980000908{n}",
                        },
                        source="manual",
                        assign="person",
                        person_id=here.seller.person_id,
                        test_data=test_data,
                    )
                    assert lead is not None
                    ids.append(lead.id)
                book = TaskBook(LeadDesk(db, seller, now=now - timedelta(hours=10)))
                for n in (0, 2, 3):
                    await book.create(
                        ids[n],
                        TaskCommand(
                            command_id=uuid4(),
                            kind="whatsapp",
                            title="Fictional overdue work",
                            starts_at=now - timedelta(hours=8),
                        ),
                    )
            async with here.setup.sessions() as db:
                desk = LeadDesk(db, seller, now=now)
                queue = await work_queue(desk)
                assert {row.lead_id for row in queue.fresh} == set(ids[::2] if sandbox else ids[:1])
                assert {row.lead_id for row in queue.stale} == set(
                    ids[1::2] if sandbox else ids[1:2]
                )
                assert queue.counts["fresh"] == (4 if sandbox else 2)
                assert queue.counts["overdue"] == (3 if sandbox else 1)
                assert {task.lead_id for task in queue.overdue} == set(
                    (ids[0], ids[2], ids[3]) if sandbox else (ids[0],)
                )
                assert queue.counts["due"] == 0
                # Hand-added leads and names containing "testing" are valid work unless flagged.
                assert ids[1] in {row.lead_id for row in queue.stale}
                # Completed follow-ups / talk today differ from open overdue tasks.
                day = await desk.desk()
                assert day.numbers.follow_ups_done == 0
                assert day.numbers.talk_seconds == 0

    run(exercise())


async def noted(here: World, lead: UUID, state: str) -> None:
    done = await here.client.post(
        f"{BASE}/leads/{lead}/permission",
        json={"command_id": str(uuid4()), "channel": "call", "state": state},
        headers=WRITE,
    )
    assert done.status_code == 200, done.text


async def titles(here: World, person: UUID) -> list[str]:
    """What the ladder told this person, beside "is your lead now"."""
    async with here.setup.sessions() as db:
        told = await db.scalars(
            select(Notification.title).where(
                Notification.tenant_id == here.tenant_id, Notification.person_id == person
            )
        )
        return [title for title in told if not title.endswith("is your lead now")]


def test_nobody_is_told_to_call_who_said_no_or_was_not_asked(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            at = datetime.combine(datetime.now(UTC).date(), time(6), tzinfo=UTC)
            await configure(here, at)
            async with here.setup.sessions() as db, db.begin():
                row = await db.get(LeadDeskSettings, here.tenant_id)
                assert row is not None
                row.config = {**row.config, permission.KEY: {"on": True, "calls": "only_yes"}}
            seller, boss = here.seller.person_id, here.setup.state.person_id
            for end, state in (("21", "no"), ("22", "stop")):
                here.as_seller()
                await noted(here, await capture(here, at, f"+9198000090{end}"), state)
            assert await sweep(here, at + timedelta(minutes=10)) == []
            # Not asked yet: they wait for an answer, not for a call.
            await capture(here, at, "+919800009023")
            await sweep(here, at + timedelta(minutes=5))
            assert await titles(here, seller) == ["Answer this lead now"]
            async with here.setup.sessions() as db:
                assert not await db.scalar(
                    select(func.count())
                    .select_from(LeadTask)
                    .where(LeadTask.tenant_id == here.tenant_id)
                )

            # A new seller whose calls are closed hears nothing; the managers still do.
            async def not_yet(_: Any, __: UUID, person: UUID) -> bool:
                return person != seller

            monkeypatch.setattr(permission, "may_call", not_yet)
            await capture(here, at, "+919800009024")
            await sweep(here, at + timedelta(minutes=10))
            assert await titles(here, seller) == ["Answer this lead now"]
            assert "Lead waiting for a first call" in await titles(here, boss)

    run(exercise())
