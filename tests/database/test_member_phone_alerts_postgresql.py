"""Lead and task alerts for member phones (PostgreSQL)."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, select, update

from ac_platform.lead_desk import push
from ac_platform.lead_desk.models import Lead, LeadDevice, LeadTask
from ac_platform.lead_desk.store import token_digest
from ac_platform.lead_desk.whatsapp.runner import sla_pass
from ac_platform.tenancy.models import Membership
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, later, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


class Phones:
    """Stands in for the push service: remembers who was sent what."""

    def __init__(self) -> None:
        self.sent: list[tuple[str, dict[str, str]]] = []

    async def send(self, _client: Any, token: str, data: dict[str, str]) -> str:
        self.sent.append((token, data))
        return "sent"


@pytest.mark.parametrize("active", [True, False])
def test_lead_and_task_alerts_follow_the_membership(
    postgres_harness: Any, tmp_path: Path, active: bool
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead_id = await here.add("Asha", "+919800000021")
            task = await here.client.post(
                f"{BASE}/tasks",
                json={
                    "command_id": str(uuid4()),
                    "kind": "other",
                    "title": "Call the supplier",
                    "starts_at": later(minutes=30),
                },
                headers=WRITE,
            )
            assert task.status_code == 200, task.text
            seller, token, now = here.seller.person_id, "phone" + uuid4().hex, datetime.now(UTC)
            async with here.setup.sessions() as db, db.begin():
                db.add(
                    LeadDevice(
                        id=uuid4(),
                        tenant_id=here.tenant_id,
                        person_id=seller,
                        platform="android",
                        token=token,
                        token_sha256=token_digest(token),
                        created_at=now,
                        last_seen_at=now,
                    )
                )
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(lead_id))
                    .values(
                        owner_person_id=seller,
                        assigned_at=now - timedelta(days=1),
                        next_action_at=now - timedelta(minutes=1),
                    )
                )
                await db.execute(
                    update(LeadTask)
                    .where(LeadTask.owner_person_id == seller, LeadTask.lead_id.is_(None))
                    .values(starts_at=now, remind_before_minutes=0)
                )
                if not active:
                    await db.execute(
                        update(Membership)
                        .where(
                            Membership.tenant_id == here.tenant_id, Membership.person_id == seller
                        )
                        .values(status="inactive", ended_at=now)
                    )
            phones: Any = Phones()
            await push.tick(here.setup.sessions, phones, None, now=now)  # type: ignore[arg-type]
            await sla_pass(here.setup.sessions, phones, None, now=now)  # type: ignore[arg-type]
            received = [data for sent, data in phones.sent if sent == token]
            if active:
                # Nudges and summaries vary by time. The personal task has no lead ID.
                due = [data.get("lead", "") for data in received if data.get("reminder") == "1"]
                assert sorted(due) == ["", lead_id]
            else:
                assert not received
            async with here.setup.sessions() as db:
                kept = await db.scalar(select(LeadDevice.id).where(LeadDevice.person_id == seller))
                lead = await db.get(Lead, UUID(lead_id))
                assert (kept is not None) is active
                assert lead is not None and lead.owner_person_id == seller

    run(exercise())
