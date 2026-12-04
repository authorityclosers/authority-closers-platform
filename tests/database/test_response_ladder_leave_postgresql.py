"""Combined P0-6/P0-7: real short-ladder pools and alerts respect dated leave."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, select

from ac_platform.lead_desk import leave, sla
from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.models import Lead, LeadDevice, LeadSlaBreach, LeadTask
from ac_platform.lead_desk.store import LeadDesk
from ac_platform.product_updates.models import Notification
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_lead_os_acceptance_postgresql import ROOT, World, world
from tests.database.test_response_ladder_postgresql import admin, capture, configure, sweep


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def book(
    here: World, person: UUID, at: datetime, *, revision: int = 0, **values: Any
) -> None:
    async with here.setup.sessions() as db, db.begin():
        await leave.save(
            LeadDesk(db, admin(here), now=at),
            person,
            leave.AvailabilityCommand(
                command_id=uuid4(),
                expected_revision=revision,
                **values,
            ),
        )


@pytest.mark.parametrize("strategy", ["fewest_open", "turns"])
@pytest.mark.parametrize("mode", ["pool", "routing_rules"])
def test_short_ladder_skips_leave_and_resumes_after_return(
    postgres_harness: Engine, tmp_path: Path, strategy: str, mode: str
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            at = datetime(2026, 12, 7, 6, tzinfo=UTC)
            today = at.astimezone(IST).date()
            backup = await seed(here.setup.engine, tenant_id=here.tenant_id, role="member")
            await configure(
                here,
                at,
                mode=mode,
                agents=[backup.person_id],
                strategy=strategy,
                agent_minutes=1,
                manager_minutes=2,
                final_minutes=3,
                working_hours_only=False,
            )
            # Tomorrow's leave remains eligible today.
            await book(
                here, backup.person_id, at, status="on_leave", starts_on=today + timedelta(days=1)
            )
            first = await capture(here, at, "+919800008001")
            await sweep(here, at + timedelta(minutes=3))
            async with here.setup.sessions() as db:
                assert (await db.get(Lead, first)).owner_person_id == backup.person_id
            # A current indefinite leave removes the only backup; existing leads stay.
            await book(
                here,
                backup.person_id,
                at + timedelta(minutes=4),
                revision=1,
                status="on_leave",
                starts_on=today,
            )
            second = await capture(here, at + timedelta(minutes=4), "+919800008002")
            await sweep(here, at + timedelta(minutes=7))
            async with here.setup.sessions() as db:
                assert (await db.get(Lead, first)).owner_person_id == backup.person_id
                assert (await db.get(Lead, second)).owner_person_id == here.seller.person_id
            await book(
                here, backup.person_id, at + timedelta(minutes=8), revision=2, status="available"
            )
            third = await capture(here, at + timedelta(minutes=8), "+919800008003")
            await sweep(here, at + timedelta(minutes=11))
            assert not await sweep(here, at + timedelta(minutes=11))
            async with here.setup.sessions() as db:
                assert (await db.get(Lead, third)).owner_person_id == backup.person_id

    run(exercise())


def test_short_ladder_sends_no_tasks_alerts_or_pushes_to_absent_people(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            at = datetime(2026, 12, 7, 6, tzinfo=UTC)
            backup = await seed(here.setup.engine, tenant_id=here.tenant_id, role="member")
            manager = await seed(here.setup.engine, tenant_id=here.tenant_id, role="admin")
            await configure(
                here,
                at,
                mode="pool",
                agents=[backup.person_id],
                agent_minutes=1,
                manager_minutes=2,
                final_minutes=3,
                working_hours_only=False,
            )
            lead_id = await capture(here, at, "+919800008011")
            absent = {here.seller.person_id, here.setup.state.person_id}
            for person in absent:
                await book(here, person, at, status="on_leave", starts_on=at.astimezone(IST).date())
            async with here.setup.sessions() as db, db.begin():
                for person in [*absent, manager.person_id]:
                    db.add(
                        LeadDevice(
                            tenant_id=here.tenant_id,
                            person_id=person,
                            id=uuid4(),
                            platform="android",
                            token=f"fictional-{person}",
                            token_sha256=sha256(f"fictional-{person}".encode()).hexdigest(),
                            created_at=at,
                            last_seen_at=at,
                        )
                    )
            for step in (1, 2, 3):
                breaches = await sweep(here, at + timedelta(minutes=step))
                assert len(breaches) == 1
                assert not absent.intersection(breaches[0].people)
                assert not {f"fictional-{p}" for p in absent}.intersection(breaches[0].tokens)
                assert breaches[0].people == ([] if step == 1 else [manager.person_id])
            assert not await sweep(here, at + timedelta(minutes=4))
            async with here.setup.sessions() as db:
                assert (await db.get(Lead, lead_id)).owner_person_id == backup.person_id
                assert not (
                    await db.scalars(select(LeadTask).where(LeadTask.lead_id == lead_id))
                ).all()
                notices = (
                    await db.scalars(
                        select(Notification).where(
                            Notification.tenant_id == here.tenant_id,
                            Notification.dedupe_key.like("response-ladder:%"),
                        )
                    )
                ).all()
                assert len(notices) == 2
                assert {n.person_id for n in notices} == {manager.person_id}

    run(exercise())


def test_legacy_sla_preserves_breach_without_alerting_absent_people(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            at = datetime(2026, 12, 7, 6, tzinfo=UTC)
            lead_id = await capture(here, at, "+919800008021")
            for person in (here.seller.person_id, here.setup.state.person_id):
                await book(here, person, at, status="on_leave", starts_on=at.astimezone(IST).date())
            async with here.setup.sessions() as db, db.begin():
                assert not await sla._tenant_breaches(
                    db,
                    here.tenant_id,
                    sla.SlaSettings(on=True, minutes=5, alert_managers=True),
                    {},
                    now=at + timedelta(minutes=5),
                )
            async with here.setup.sessions() as db:
                breach = await db.scalar(
                    select(LeadSlaBreach).where(LeadSlaBreach.lead_id == lead_id)
                )
                assert breach is not None
                assert breach.owner_person_id == here.seller.person_id
                assert breach.alerted == [] and breach.alerted_at is None

    run(exercise())
