"""Scoped lead exports, audit evidence, source filters and note follow-ups."""

from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, func, select, update

from ac_platform.audit.models import AuditEvent
from ac_platform.lead_desk.capture import read_file
from ac_platform.lead_desk.models import Lead, LeadTask
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, later, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def test_filters_export_audit_and_note_task_are_scoped_and_idempotent(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead_id = await here.add("Fictional Export", "9876543210")
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(lead_id))
                    .values(
                        payload={
                            "campaign_name": "Spring",
                            "ad_id": "ad-one",
                            "form_id": "form-one",
                            "phone_numbers": ["9123456780"],
                        }
                    )
                )
            here.as_admin()
            found = await here.client.get(
                f"{BASE}/leads?scope=team&campaign=Spring&ad=ad-one&form=form-one"
            )
            assert found.status_code == 200, found.text
            assert found.json()["total"] == 1
            assert (await here.client.get(f"{BASE}/leads?scope=team&campaign=Other")).json()[
                "total"
            ] == 0
            for format in ("csv", "xlsx"):
                exported = await here.client.post(
                    f"{BASE}/leads/export",
                    headers=WRITE,
                    json={"filter": {"scope": "team", "campaign": "Spring"}, "format": format},
                )
                assert exported.status_code == 200, exported.text
                assert "no-store" in exported.headers["cache-control"]
                rows = read_file(f"leads.{format}", exported.content).rows
                assert len(rows) == 1
                assert rows[0]["name"] == "Fictional Export"
                imported = await here.client.post(
                    f"{BASE}/imports",
                    headers=WRITE,
                    json={
                        "command_id": str(uuid4()),
                        "file_name": f"leads.{format}",
                        "mapping": {key: key for key in rows[0]},
                        "rows": list(rows),
                        "assign": "none",
                        "duplicates": "skip",
                    },
                )
                assert imported.status_code == 200, imported.text
                assert imported.json()["created"] == 0
            async with here.setup.sessions() as db:
                audits = (
                    await db.scalars(
                        select(AuditEvent).where(
                            AuditEvent.tenant_id == here.tenant_id,
                            AuditEvent.action == "lead_desk.leads.exported",
                        )
                    )
                ).all()
                assert len(audits) == 2
                assert all(
                    event.payload["count"] == 1 and "phone" not in event.payload for event in audits
                )
            here.as_seller()
            denied = await here.client.post(
                f"{BASE}/leads/export", headers=WRITE, json={"filter": {"scope": "team"}}
            )
            assert denied.status_code == 403
            own = await here.client.post(
                f"{BASE}/leads/export", headers=WRITE, json={"filter": {"scope": "mine"}}
            )
            assert own.status_code == 200
            command = {
                "command_id": str(uuid4()),
                "note": "**Call tomorrow**",
                "follow_up_at": later(1),
            }
            for _ in range(2):
                note = await here.client.post(
                    f"{BASE}/leads/{lead_id}/notes", headers=WRITE, json=command
                )
                assert note.status_code == 200, note.text
            async with here.setup.sessions() as db:
                assert (
                    await db.scalar(
                        select(func.count())
                        .select_from(LeadTask)
                        .where(LeadTask.lead_id == UUID(lead_id))
                    )
                    == 1
                )
            detail = await here.detail(lead_id)
            assert len(detail["phone_numbers"]) == 2
            assert detail["attribution"]["campaign"] == "Spring"
            here.as_admin()
            preview = await here.client.post(
                f"{BASE}/leads/removal-impact", headers=WRITE, json={"lead_ids": [lead_id]}
            )
            assert preview.status_code == 200
            assert preview.json()["notes"] == 1 and preview.json()["tasks"] == 1
            starter = {
                "command_id": str(uuid4()),
                "name": "Starter follow-up",
                "starter_pack": "services",
                "starter_version": 1,
            }
            tag = await here.client.post(f"{BASE}/tags", headers=WRITE, json=starter)
            assert tag.status_code == 201, tag.text
            tag_id = tag.json()["tag_id"]
            renamed = await here.client.put(
                f"{BASE}/tags/{tag_id}",
                headers=WRITE,
                json={"expected_revision": tag.json()["revision"], "name": "My follow-up"},
            )
            assert renamed.status_code == 200, renamed.text
            again = await here.client.post(f"{BASE}/tags", headers=WRITE, json=starter)
            assert again.status_code == 201 and again.json()["name"] == "My follow-up"
            async with here.setup.sessions() as db:
                recorded = await db.scalar(
                    select(AuditEvent).where(
                        AuditEvent.tenant_id == here.tenant_id,
                        AuditEvent.resource_id == tag_id,
                        AuditEvent.action == "lead_desk.tag.created",
                    )
                )
                assert recorded is not None and recorded.payload["origin"] == {
                    "kind": "starter_tags",
                    "pack": "services",
                    "version": 1,
                }

    run(exercise())
