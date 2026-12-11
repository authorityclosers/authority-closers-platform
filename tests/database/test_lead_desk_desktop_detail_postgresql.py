"""New desktop detail adds completed tasks and audits phone access in the same workspace."""

from collections.abc import Iterator
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, select

from ac_platform.audit.models import AuditEvent
from ac_platform.audit.service import verify_audit_chain
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_desk_tasks_postgresql import act, task
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, later, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def test_desktop_page_and_phone_access(postgres_harness: Engine, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Desktop Lead", "98760 60900")
            item = await task(here, lead, starts_at=later(hours=1))
            await act(here, item, "done")

            original = await here.detail(lead)
            assert "completed_tasks" not in original
            assert all("report_summary" not in event for event in original["events"])
            response = await here.client.get(f"{BASE}/leads/{lead}?desktop_page=1")
            assert response.status_code == 200, response.text
            desktop = response.json()
            assert desktop["phone"] == original["phone"]
            assert desktop["tasks"] == []
            assert [row["task_id"] for row in desktop["completed_tasks"]] == [item["task_id"]]

            path = f"{BASE}/leads/{lead}/phone-access"
            shown = {"command_id": str(uuid4()), "action": "shown"}
            for body in (shown, shown, {"command_id": str(uuid4()), "action": "copied"}):
                audit = await here.client.post(path, json=body, headers=WRITE)
                assert audit.status_code == 200, audit.text
                assert audit.json() == {"recorded": True}

            here.as_admin()
            hidden = await here.client.post(
                f"{BASE}/leads",
                json={
                    "command_id": str(uuid4()),
                    "name": "Fictional Private Lead",
                    "phone": "98760 60901",
                    "assign": "me",
                },
                headers=WRITE,
            )
            assert hidden.status_code == 201, hidden.text
            here.as_seller()
            hidden_id = hidden.json()["lead"]["lead_id"]
            forbidden = await here.client.post(
                f"{BASE}/leads/{hidden_id}/phone-access", json=shown, headers=WRITE
            )
            assert forbidden.status_code == 404

            async with here.setup.sessions() as db:
                events = (
                    await db.scalars(
                        select(AuditEvent)
                        .where(
                            AuditEvent.tenant_id == here.tenant_id,
                            AuditEvent.action.in_(["lead.phone_shown", "lead.phone_copied"]),
                        )
                        .order_by(AuditEvent.sequence_no)
                    )
                ).all()
                assert [event.action for event in events] == [
                    "lead.phone_shown",
                    "lead.phone_copied",
                ]
                assert all(UUID(event.resource_id or "") == UUID(lead) for event in events)
                assert all(event.actor_person_id == here.seller.person_id for event in events)
                assert all(event.payload == {} for event in events)
                assert (await verify_audit_chain(db, here.tenant_id)).valid

    run(exercise())
