"""Merging duplicate leads on PostgreSQL (docs/product/lead-desk/duplicates.md, D3):
- the lead with the most human work is kept, and the other's history and tasks move to it;
- its empty fields fill from the other, the furthest stage is kept, the other closes as
  Lost "merged" (the sales team's eight stages keep Junk in Lost) and points to the kept one;
- with two sellers active, the most recent has it and the other is named;
- an open task written twice becomes one; the bookkeeping moves are never progress or a
  conversion; one audit event; a retry is one merge; a seller may not merge;
- a new record with the merged lead's phone joins the kept lead;
- the kept lead has the numbers of both, and a call with any of them is its call;
- an unmerge puts it all back;
- the merges that can still be taken back are listed for owners and managers, the newest first.
Made-up people only."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, func, select, update

from ac_platform.audit.models import AuditEvent
from ac_platform.lead_desk import merging
from ac_platform.lead_desk.journey.transitions import stages_changed
from ac_platform.lead_desk.models import Lead, LeadEvent, LeadMerge, LeadTask
from ac_platform.lead_desk.store import LeadDesk, Viewer
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_lead_desk_import_phone_postgresql import file_in, lead_by_ref
from tests.database.test_lead_desk_tasks_postgresql import task
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, later, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def test_merge_keeps_the_story_and_an_unmerge_puts_it_back(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            kept = await here.add("Fictional Twin", "98760 79001")
            other = await here.add("Fictional Twin", "98760 79002")
            due = later(days=1)
            await task(here, kept, starts_at=due)
            await task(here, other, starts_at=due)
            kavya = (
                await seed(here.setup.engine, tenant_id=here.setup.state.tenant_id, role="member")
            ).person_id
            seller = here.seller.person_id
            stored = await here.stored(kept)
            now = stored.created_at
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(other))
                    .values(
                        owner_person_id=kavya,
                        email="twin@example.com",
                        stage="interested",
                        step="interested",
                    )
                )
                await db.execute(
                    update(LeadTask)
                    .where(LeadTask.lead_id == UUID(other))
                    .values(owner_person_id=kavya)
                )
                for lead, actor, at in (
                    (kept, seller, now),
                    (kept, seller, now + timedelta(minutes=1)),
                    (other, kavya, now - timedelta(days=1)),
                ):
                    db.add(
                        LeadEvent(
                            id=uuid4(),
                            tenant_id=here.tenant_id,
                            lead_id=UUID(lead),
                            kind="note",
                            actor_person_id=actor,
                            data={"text": "Fictional note"},
                            created_at=at,
                        )
                    )

            async def events(lead: str) -> list[LeadEvent]:
                return await here.events(lead)

            before_other = len(await events(other))
            # Who did each line, by id, for avatars; and who wrote each task.
            here.as_admin()
            shown = await here.detail(kept)
            assert {line.get("actor_person_id") for line in shown["events"]} >= {str(seller)}
            assert all(line.get("actor_photo_url") is None for line in shown["events"])
            assert all("created_by_person_id" in item for item in shown["tasks"])
            assert all(item["created_by_photo_url"] is None for item in shown["tasks"])
            here.as_seller()
            command = {"command_id": str(uuid4()), "lead_ids": [other, kept]}
            refused = await here.client.post(
                f"{BASE}/duplicates/merge", json=command, headers=WRITE
            )
            assert refused.status_code == 403
            here.as_admin()
            merged = await here.client.post(f"{BASE}/duplicates/merge", json=command, headers=WRITE)
            assert merged.status_code == 200, merged.text
            view = merged.json()
            assert view["kept_lead_id"] == kept and view["merged_lead_id"] == other
            assert view["owner_person_id"] == str(seller) and view["owner_why"] == "asked"
            assert len(view["also_worked"]) == 1 and "also worked" in view["owner_reason"]
            again = await here.client.post(f"{BASE}/duplicates/merge", json=command, headers=WRITE)
            assert again.json()["merge_id"] == view["merge_id"]

            gone, kept_lead = await here.stored(other), await here.stored(kept)
            assert gone.merged_into_id == UUID(kept) and gone.stage == "lost"
            assert gone.outcome_reason == "merged"
            assert kept_lead.email == "twin@example.com" and kept_lead.stage == "interested"
            assert kept_lead.owner_person_id == seller
            # The other lead's story is on the kept lead; the other keeps its closing lines.
            assert len(await events(other)) <= 3
            assert len(await events(kept)) >= before_other
            async with here.setup.sessions() as db:
                tasks = (
                    await db.scalars(select(LeadTask).where(LeadTask.lead_id == UUID(kept)))
                ).all()
                stage_moves = (
                    await db.scalars(
                        select(LeadEvent).where(
                            LeadEvent.tenant_id == here.tenant_id, LeadEvent.kind == "stage"
                        )
                    )
                ).all()
                audits = await db.scalar(
                    select(func.count())
                    .select_from(AuditEvent)
                    .where(AuditEvent.action == "lead_desk.leads_merged")
                )
            assert sorted(item.status for item in tasks) == ["cancelled", "open"]
            merge_moves = [e for e in stage_moves if (e.data or {}).get("source") == "merge"]
            assert len(merge_moves) == 2 and all(stages_changed(e.data) for e in merge_moves)
            assert audits == 1

            # A new record with the merged lead's phone joins the kept lead.
            joined = await here.client.post(
                f"{BASE}/leads",
                json={"command_id": str(uuid4()), "name": "Fictional Twin", "phone": "98760 79002"},
                headers=WRITE,
            )
            assert joined.status_code == 201, joined.text
            assert joined.json()["lead"]["lead_id"] == kept

            undone = await here.client.post(
                f"{BASE}/merges/{view['merge_id']}/undo",
                json={"command_id": str(uuid4())},
                headers=WRITE,
            )
            assert undone.status_code == 200, undone.text
            assert undone.json()["undone_at"] is not None
            gone, kept_lead = await here.stored(other), await here.stored(kept)
            assert gone.merged_into_id is None and gone.stage == "interested"
            assert kept_lead.email is None and kept_lead.stage == "new"
            async with here.setup.sessions() as db:
                back = (
                    await db.scalars(select(LeadTask).where(LeadTask.lead_id == UUID(other)))
                ).all()
            assert [item.status for item in back] == ["open"]
            assert len(await events(other)) > 3

    run(exercise())


def test_the_kept_lead_has_the_numbers_of_both(postgres_harness: Any, tmp_path: Path) -> None:
    first, second, third = "+919876079011", "+919876079012", "+919876079013"

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            kept = await here.add("Fictional Pair", first)
            other = await here.add("Fictional Pair", second)
            async with here.setup.sessions() as db, db.begin():
                lead = await db.scalar(select(Lead).where(Lead.id == UUID(other)))
                assert lead is not None
                lead.payload = {**lead.payload, "phone_numbers": [third]}
                started = lead.created_at
                before = (await here.stored(kept)).payload

            async def logged(**call: Any) -> dict[str, Any]:
                sent = await here.client.post(
                    f"{BASE}/phone-log",
                    json={
                        "device_id": str(uuid4()),
                        "calls": [
                            {
                                "log_id": f"both-{uuid4().hex[:8]}",
                                "started_at": datetime.now(UTC).isoformat(),
                                "duration_seconds": 30,
                                "direction": "outgoing",
                                **call,
                            }
                        ],
                    },
                    headers=WRITE,
                )
                assert sent.status_code == 200, sent.text
                body: dict[str, Any] = sent.json()
                return body

            async def change(lead_id: str, **values: Any) -> Any:
                revision = (await here.detail(lead_id))["lead"]["revision"]
                return await here.client.patch(
                    f"{BASE}/leads/{lead_id}",
                    json={"command_id": str(uuid4()), "expected_revision": revision, **values},
                    headers=WRITE,
                )

            here.as_admin()
            merged = await here.client.post(
                f"{BASE}/duplicates/merge",
                json={"command_id": str(uuid4()), "lead_ids": [kept, other], "keep": kept},
                headers=WRITE,
            )
            assert merged.status_code == 200, merged.text
            assert merged.json()["kept_lead_id"] == kept
            assert (await here.stored(kept)).payload["phone_numbers"] == [second, third]
            assert (await here.stored(other)).phone == second
            here.as_seller()
            assert (await here.detail(kept))["phone_numbers"] == [first, second, third]

            # A recording, the phone's own log, and a dial pinned to the lead that went.
            recorded = await here.client.post(
                f"{BASE}/recording-call",
                json={
                    "command_id": str(uuid4()),
                    "number": second,
                    "started_at": (started + timedelta(milliseconds=1)).isoformat(),
                    "duration_seconds": 20,
                },
                headers=WRITE,
            )
            assert recorded.status_code == 200, recorded.text
            assert recorded.json()["lead_id"] == kept
            for number, more in (
                (second, {}),
                (third, {"in_app": True, "app_call_id": str(uuid4()), "lead_id": other}),
            ):
                assert [c["lead_id"] for c in (await logged(number=number, **more))["calls"]] == [
                    kept
                ]
            assert (await here.stored(other)).calls == 0

            # Both numbers are the kept lead's: another lead may not take one, it may swap them.
            stranger = await here.add("Fictional Stranger", "+919876079014")
            refused = await change(stranger, phone=second)
            assert refused.status_code == 409 and "Fictional Pair" in refused.text
            swapped = await change(kept, phone=second, phone_numbers=[first, third])
            assert swapped.status_code == 200, swapped.text
            assert (await here.stored(kept)).phone == second
            assert (await here.stored(other)).phone is None

            here.as_admin()
            undone = await here.client.post(
                f"{BASE}/merges/{merged.json()['merge_id']}/undo",
                json={"command_id": str(uuid4())},
                headers=WRITE,
            )
            assert undone.status_code == 200, undone.text
            back, gone = await here.stored(kept), await here.stored(other)
            assert (back.phone, gone.phone) == (first, second)
            assert back.payload.get("phone_numbers", []) == before.get("phone_numbers", [])
            assert gone.payload["phone_numbers"] == [third]

    run(exercise())


def test_a_merge_says_when_a_number_has_no_room(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            kept = await here.add("Fictional Full", "+919876079021")
            other = await here.add("Fictional Full", "+919876079022")
            full = [f"+91987607903{digit}" for digit in range(5)]
            async with here.setup.sessions() as db, db.begin():
                lead = await db.scalar(select(Lead).where(Lead.id == UUID(kept)))
                assert lead is not None
                lead.payload = {**lead.payload, "phone_numbers": full}
            here.as_admin()
            merged = await here.client.post(
                f"{BASE}/duplicates/merge",
                json={"command_id": str(uuid4()), "lead_ids": [kept, other], "keep": kept},
                headers=WRITE,
            )
            assert merged.status_code == 200, merged.text
            assert (await here.stored(kept)).payload["phone_numbers"] == full
            said = [(event.data or {}).get("reason_text") for event in await here.events(kept)]
            assert "Merged with Fictional Full. No room for 1 more number" in said

    run(exercise())


def test_an_import_may_make_a_merged_leads_number_the_main_one(
    postgres_harness: Any, tmp_path: Path
) -> None:
    first, second = "+919876079041", "+919876079042"

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            other = await here.add("Fictional Import", second)
            here.as_admin()
            row = {"name": "Fictional Import", "phone": first}
            await file_in(here, [row], refs=["row-1"])
            kept = str((await lead_by_ref(here, "row-1")).id)
            merged = await here.client.post(
                f"{BASE}/duplicates/merge",
                json={"command_id": str(uuid4()), "lead_ids": [kept, other], "keep": kept},
                headers=WRITE,
            )
            assert merged.status_code == 200, merged.text
            row["phone"] = second
            done = await file_in(here, [row], duplicates="replace", refs=["row-1"])
            assert done["skipped_rows"] == [], done
            lead, gone = await here.stored(kept), await here.stored(other)
            assert (lead.phone, lead.payload["phone_numbers"]) == (second, [first])
            assert gone.phone is None

    run(exercise())


def test_the_merges_that_can_still_be_taken_back(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            ids = [
                await here.add(f"Fictional Twin {letter}", f"98760 7710{at}")
                for at, letter in enumerate("ABCDEF")
            ]
            here.as_admin()

            async def merge(keep: str, other: str) -> dict[str, Any]:
                answer = await here.client.post(
                    f"{BASE}/duplicates/merge",
                    json={"command_id": str(uuid4()), "lead_ids": [keep, other], "keep": keep},
                    headers=WRITE,
                )
                assert answer.status_code == 200, answer.text
                return dict(answer.json())

            async def listed() -> list[str]:
                answer = await here.client.get(f"{BASE}/merges")
                assert answer.status_code == 200, answer.text
                return [row["merge_id"] for row in answer.json()["merges"]]

            assert await listed() == []
            first = await merge(ids[0], ids[1])
            second = await merge(ids[2], ids[3])
            assert await listed() == [second["merge_id"], first["merge_id"]]
            shown = (await here.client.get(f"{BASE}/merges")).json()["merges"][1]
            assert shown == first
            assert (shown["kept_name"], shown["merged_name"]) == (
                "Fictional Twin A",
                "Fictional Twin B",
            )

            # A seller sees none of it, and another organisation only its own.
            here.as_seller()
            assert (await here.client.get(f"{BASE}/merges")).status_code == 403
            theirs = await seed(here.setup.engine)
            async with here.setup.sessions() as db, db.begin():
                desk = LeadDesk(
                    db,
                    Viewer(
                        person_id=theirs.person_id,
                        tenant_id=theirs.tenant_id,
                        role="owner",
                        name="Fictional Owner",
                    ),
                )
                assert (await merging.recent(desk)).merges == ()
            here.as_admin()

            # The kept lead went into a third one: that merge is taken back first.
            third = await merge(ids[4], ids[0])
            assert await listed() == [third["merge_id"], second["merge_id"]]
            for merge_id in (third["merge_id"], second["merge_id"]):
                undone = await here.client.post(
                    f"{BASE}/merges/{merge_id}/undo",
                    json={"command_id": str(uuid4())},
                    headers=WRITE,
                )
                assert undone.status_code == 200, undone.text
            assert await listed() == [first["merge_id"]]

            # Past its last day it is no longer offered.
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(LeadMerge)
                    .where(LeadMerge.id == UUID(first["merge_id"]))
                    .values(created_at=LeadMerge.created_at - timedelta(days=30, minutes=1))
                )
            assert await listed() == []

    run(exercise())
