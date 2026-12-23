"""A merge and its unmerge on PostgreSQL (docs/product/lead-desk/duplicates.md, section 3):
- the kept lead has the sooner next call with its note, and each lead has its own again after
  the unmerge, with its stage and since when;
- every open task is in the list of whoever has the lead, before and after;
- a person who asked again stays in To Call, also when the other lead was archived, on Cold or
  an old lead kept as history;
- a call made in between with the merged lead's number goes back to it, with its recording;
- their WhatsApp messages, a STOP and their e-mail replies go on with the kept lead, and go
  back too;
- a Won lead's amount goes with its Won; two sales stay two leads;
- merges into one lead are taken back the last one first.
Made-up people only."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, select, update

from ac_platform.lead_desk.email.models import EmailMessage
from ac_platform.lead_desk.models import (
    Lead,
    LeadDealAmount,
    LeadEvent,
    LeadMerge,
    LeadTask,
    LeadTouch,
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
)
from ac_platform.lead_desk.store import LeadDesk, Viewer
from ac_platform.lead_desk.whatsapp import cloud
from ac_platform.lead_desk.whatsapp import inbox as whatsapp
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_account_library_postgresql import _session
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_lead_desk_tasks_postgresql import act, task
from tests.database.test_lead_os_acceptance_postgresql import (
    BASE,
    ROOT,
    WRITE,
    World,
    later,
    world,
)


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def ask_merge(here: World, keep: str, other: str, **more: Any) -> Any:
    here.as_admin()
    done = await here.client.post(
        f"{BASE}/duplicates/merge",
        json={"command_id": str(uuid4()), "lead_ids": [keep, other], "keep": keep, **more},
        headers=WRITE,
    )
    here.as_seller()
    return done


async def merge(here: World, keep: str, other: str, **more: Any) -> str:
    done = await ask_merge(here, keep, other, **more)
    assert done.status_code == 200, done.text
    return str(done.json()["merge_id"])


async def undo(here: World, merge_id: str) -> Any:
    here.as_admin()
    done = await here.client.post(
        f"{BASE}/merges/{merge_id}/undo", json={"command_id": str(uuid4())}, headers=WRITE
    )
    here.as_seller()
    return done


async def change(here: World, lead_id: str, **values: Any) -> None:
    async with here.setup.sessions() as db, db.begin():
        await db.execute(update(Lead).where(Lead.id == UUID(lead_id)).values(**values))


async def standing(here: World, lead_id: str) -> dict[str, Any]:
    """What a lead must have again after an unmerge."""
    lead = await here.stored(lead_id)
    names = (
        "stage step outcome_reason stage_at next_action_at next_action_note owner_person_id"
        " assigned_at pipeline archived_at archived_by_person_id calls attempts"
        " first_contact_at last_contact_at last_submission_id phone email merged_into_id"
    )
    return {name: getattr(lead, name) for name in names.split()} | {
        "numbers": lead.payload.get("phone_numbers")
    }


async def lines(here: World, lead_id: str) -> set[UUID]:
    return {event.id for event in await here.events(lead_id)}


async def calls(here: World, lead_id: str) -> list[LeadEvent]:
    return [event for event in await here.events(lead_id) if event.kind == "call"]


async def note(here: World, lead_id: str) -> None:
    noted = await here.client.post(
        f"{BASE}/leads/{lead_id}/notes",
        json={"command_id": str(uuid4()), "note": "Fictional note"},
        headers=WRITE,
    )
    assert noted.status_code == 200, noted.text


def test_each_lead_has_its_own_next_call_again(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            kept = await here.add("Fictional Asha", "98760 61001")
            other = await here.add("Fictional Asha", "98760 61002")
            for lead, days, words in (
                (kept, 6, "Fictional: price"),
                (other, 2, "Fictional: 3 BHK"),
            ):
                moved = await here.move(
                    lead, "interested", nextActionAt=later(days=days), note=words
                )
                assert moved.is_success, moved.text
                await change(here, lead, next_action_note=words)
            await change(here, kept, attempts=1, calls=2)
            await change(here, other, attempts=2, calls=3)
            was = {lead: await standing(here, lead) for lead in (kept, other)}

            merged = await merge(here, kept, other)
            now = await here.stored(kept)
            assert now.stage == "interested"
            assert (now.attempts, now.calls) == (3, 5)
            assert now.next_action_at == was[other]["next_action_at"]
            assert now.next_action_note == "Fictional: 3 BHK"

            assert (await undo(here, merged)).status_code == 200
            for lead in (kept, other):
                assert await standing(here, lead) == was[lead]

            # A next call set while they were one stays on the kept lead; the other has its own.
            merged = await merge(here, kept, other)
            async with here.setup.sessions() as db, db.begin():
                row = await db.get(Lead, UUID(kept))
                assert row is not None
                row.next_action_at = monday = datetime.now(UTC) + timedelta(days=4)
                row.next_action_note = "Fictional: Monday"
            assert (await undo(here, merged)).status_code == 200
            assert await standing(here, other) == was[other]
            now = await here.stored(kept)
            assert (now.next_action_at, now.next_action_note) == (monday, "Fictional: Monday")

    run(exercise())


def test_a_merge_recorded_before_the_next_calls_were_is_taken_back(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            kept = await here.add("Fictional Neha", "98760 61501")
            other = await here.add("Fictional Neha", "98760 61502")
            moved = await here.move(other, "interested", nextActionAt=later(days=2))
            assert moved.is_success, moved.text
            was = {lead: await standing(here, lead) for lead in (kept, other)}
            merged = await merge(here, kept, other)
            async with here.setup.sessions() as db, db.begin():
                row = await db.get(LeadMerge, UUID(merged))
                assert row is not None
                due = was[other]["next_action_at"].isoformat()
                row.moved = {
                    key: value
                    for key, value in row.moved.items()
                    if key not in ("next", "kept_was", "gone_was", "earlier")
                } | {"filled": {"next_action_at": due}}
            assert (await undo(here, merged)).status_code == 200
            for lead in (kept, other):
                now = await standing(here, lead)
                for name in ("stage", "step", "next_action_at", "merged_into_id", "phone"):
                    assert now[name] == was[lead][name], name

    run(exercise())


def test_a_call_back_comes_back_with_its_lead(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            kept = await here.add("Fictional Ravi", "98760 62001")
            other = await here.add("Fictional Ravi", "98760 62002")
            await task(here, kept, starts_at=later(days=5), title="Fictional: send the plan")
            due = await task(here, other, starts_at=later(days=1), title="Fictional: call him")
            was = {lead: await standing(here, lead) for lead in (kept, other)}
            assert was[other]["next_action_at"] is not None

            merged = await merge(here, kept, other)
            assert (await here.stored(kept)).next_action_note == "Fictional: call him"
            assert (await undo(here, merged)).status_code == 200
            for lead in (kept, other):
                assert await standing(here, lead) == was[lead]

            # Done while they were one: it is not due again, and its line is on its own lead.
            merged = await merge(here, kept, other)
            await act(here, due, "done")
            assert (await here.stored(kept)).next_action_note == "Fictional: send the plan"
            assert (await undo(here, merged)).status_code == 200
            assert await standing(here, kept) == was[kept]
            assert (await here.stored(other)).next_action_at is None
            said = [
                event.data["action"] for event in await here.events(other) if event.kind == "task"
            ]
            assert said[-1] == "done"
            assert not [
                event
                for event in await here.events(kept)
                if event.kind == "task" and event.data["task_id"] == due["task_id"]
            ]

    run(exercise())


def test_open_tasks_are_with_whoever_has_the_lead(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            tenant = here.setup.state.tenant_id
            second = await seed(here.setup.engine, tenant_id=tenant, role="member")
            third = await seed(here.setup.engine, tenant_id=tenant, role="member")
            token = await _session(here.setup, second)

            async def owner_of_tasks(lead: str) -> set[UUID | None]:
                async with here.setup.sessions() as db:
                    rows = await db.scalars(
                        select(LeadTask.owner_person_id).where(LeadTask.lead_id == UUID(lead))
                    )
                    return set(rows.all())

            for number, more in ((1, {}), (2, {"owner_person_id": str(third.person_id)})):
                kept = await here.add("Fictional Meera", f"98760 63{number}01")
                other = await here.add("Fictional Meera", f"98760 63{number}02")
                await change(here, kept, owner_person_id=here.seller.person_id)
                await change(here, other, owner_person_id=second.person_id)
                here.client.cookies.set(here.setup.settings.session_cookie_name, token)
                await task(here, other, kind="whatsapp", starts_at=later(days=3))
                here.as_seller()
                await note(here, kept)
                await note(here, kept)
                merged = await merge(here, kept, other, **more)
                owner = (await here.stored(kept)).owner_person_id
                assert owner == (third.person_id if more else here.seller.person_id)
                assert await owner_of_tasks(kept) == {owner}
                assert (await undo(here, merged)).status_code == 200
                assert await owner_of_tasks(other) == {second.person_id}
                assert (await here.stored(kept)).owner_person_id == here.seller.person_id

    run(exercise())


def test_a_merge_is_not_the_managers_work_on_the_lead(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            kept, other, third = [
                await here.add("Fictional Kiran", f"98760 6400{at}") for at in (1, 2, 3)
            ]
            assert (await here.move(other, "interested", nextActionAt=later(days=1))).is_success
            await merge(here, kept, other)
            assert (await here.stored(kept)).stage == "interested"
            await merge(here, kept, third)
            assert (await here.stored(kept)).owner_person_id == here.seller.person_id

    run(exercise())


@pytest.mark.parametrize("place", ["archived", "cold", "history", "older"])
def test_a_person_who_asked_again_stays_in_to_call(
    postgres_harness: Any, tmp_path: Path, place: str
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            old = await here.add("Fictional Asha", "98760 65001")
            new = await here.add("Fictional Asha", "98760 65002")
            assert (await here.move(old, "interested", nextActionAt=later(days=9))).is_success
            long_ago = datetime.now(UTC) - timedelta(days=60)
            await change(
                here,
                old,
                created_at=long_ago,
                stage_at=long_ago,
                assigned_at=long_ago,
                next_action_at=None,
                next_action_note=None,
                **({"pipeline": place} if place in ("cold", "history") else {}),
            )
            # The new one came by a form, just now.
            await change(here, new, source="webhook")
            if place == "archived":
                here.as_admin()
                shelved = await here.client.post(
                    f"{BASE}/leads/archive",
                    json={"command_id": str(uuid4()), "lead_ids": [old]},
                    headers=WRITE,
                )
                assert shelved.status_code == 200, shelved.text
            here.as_seller()

            async def to_call() -> set[str]:
                page = await here.client.get(
                    f"{BASE}/leads?scope=mine&view=to_call&side=inbound&fresh=1"
                )
                assert page.status_code == 200, page.text
                return {row["lead_id"] for row in page.json()["leads"]}

            assert await to_call() == {new}
            was = {lead: await standing(here, lead) for lead in (old, new)}
            merged = await merge(here, old, new)
            assert await to_call() == {old}
            assert (await here.stored(old)).stage == "interested"

            assert (await undo(here, merged)).status_code == 200
            for lead in (old, new):
                assert await standing(here, lead) == was[lead]
            assert await to_call() == {new}

            # A call planned since keeps the old one on the desk, where it is worked.
            merged = await merge(here, old, new)
            friday = datetime.now(UTC) + timedelta(days=4)
            await change(here, old, next_action_at=friday, next_action_note="Fictional: Friday")
            assert (await undo(here, merged)).status_code == 200
            assert await standing(here, new) == was[new]
            now = await here.stored(old)
            assert (now.next_action_at, now.next_action_note) == (friday, "Fictional: Friday")
            assert now.archived_at is None and now.pipeline not in ("cold", "history")

    run(exercise())


def test_a_sooner_call_than_planned_only_for_one_who_asked_since(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            planned = await here.add("Fictional Dev", "98760 66001")
            never_called = await here.add("Fictional Dev", "98760 66002")
            moved = await here.move(planned, "interested", nextActionAt=later(days=3))
            assert moved.is_success, moved.text
            was = await standing(here, planned)
            await merge(here, planned, never_called)
            assert (await here.stored(planned)).next_action_at == was["next_action_at"]
            assert (await here.stored(planned)).stage_at == was["stage_at"]

            asked = await here.add("Fictional Dev", "98760 66003")
            await change(here, asked, source="webhook")
            await merge(here, planned, asked)
            now = await here.stored(planned)
            assert now.next_action_at is not None and now.next_action_at <= datetime.now(UTC)

    run(exercise())


async def phone_log(here: World, device: str, *rows: dict[str, Any]) -> dict[str, Any]:
    sent = await here.client.post(
        f"{BASE}/phone-log",
        json={
            "device_id": device,
            "calls": [{"duration_seconds": 40, "direction": "outgoing", **row} for row in rows],
        },
        headers=WRITE,
    )
    assert sent.status_code == 200, sent.text
    return dict(sent.json())


def test_calls_made_in_between_go_back_with_their_recording(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            kept = await here.add("Fictional Kept", "98760 67001")
            other = await here.add("Fictional Other", "98760 67002")
            was = {lead: await standing(here, lead) for lead in (kept, other)}
            merged = await merge(here, kept, other)
            device, now = str(uuid4()), datetime.now(UTC)
            theirs = {
                "number": "+919876067002",
                "log_id": "fictional-1",
                "started_at": (now - timedelta(seconds=50)).isoformat(),
            }
            own = {
                "number": "+919876067001",
                "log_id": "fictional-2",
                "started_at": (now - timedelta(seconds=5)).isoformat(),
            }
            first = await phone_log(here, device, theirs, own)
            assert first["logged"] == 2
            made = {one["log_id"]: one["event_id"] for one in first["calls"]}
            assert [call.data.get("merged_lead") for call in await calls(here, kept)] == [
                other,
                None,
            ]
            audio = uuid4()
            async with here.setup.sessions() as db, db.begin():
                seller = Viewer(here.seller.person_id, here.tenant_id, "member", "Fictional Seller")
                await LeadDesk(db, seller).attach_recording(
                    UUID(kept),
                    command_id=uuid4(),
                    submission_id=audio,
                    call_event_id=UUID(made["fictional-1"]),
                )
            await note(here, kept)
            assert (await here.stored(kept)).calls == 2

            assert (await undo(here, merged)).status_code == 200
            back, stays = await calls(here, other), await calls(here, kept)
            assert {str(call.id) for call in back if not call.data.get("recording")} == {
                made["fictional-1"]
            }
            assert [call.data["for_call"] for call in back if call.data.get("recording")] == [
                made["fictional-1"]
            ]
            assert [str(call.id) for call in stays] == [made["fictional-2"]]
            async with here.setup.sessions() as db:
                touch = await db.scalar(
                    select(LeadTouch.lead_id).where(LeadTouch.event_id == UUID(made["fictional-1"]))
                )
            assert touch == UUID(other)
            other_now, kept_now = await here.stored(other), await here.stored(kept)
            assert (other_now.calls, kept_now.calls) == (1, 1)
            assert other_now.last_submission_id == audio
            assert kept_now.last_submission_id == was[kept]["last_submission_id"]
            assert other_now.last_contact_at is not None and kept_now.last_contact_at is not None
            assert other_now.last_contact_at < kept_now.last_contact_at
            # A note written while they were one is the kept lead's.
            assert [e.kind for e in await here.events(kept)].count("note") == 1

            # The phone sends the call again: it is the same one, on its own lead.
            again = await phone_log(here, device, theirs)
            assert (again["logged"], again["already"]) == (0, 1)
            assert again["calls"][0]["lead_id"] == other
            assert len(await calls(here, other)) == 2

    run(exercise())


def test_a_recorded_call_and_a_dial_in_between_go_back(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            kept = await here.add("Fictional Kept", "98760 68001")
            other = await here.add("Fictional Other", "98760 68002")
            for lead in (kept, other):
                await change(here, lead, created_at=datetime.now(UTC) - timedelta(days=1))
            was = await standing(here, kept)
            merged = await merge(here, kept, other)
            began = datetime.now(UTC) - timedelta(seconds=30)

            async def recording(command: str, started: datetime) -> Any:
                return await here.client.post(
                    f"{BASE}/recording-call",
                    json={
                        "command_id": command,
                        "number": "+919876068002",
                        "started_at": started.isoformat(),
                        "duration_seconds": 5,
                    },
                    headers=WRITE,
                )

            command = str(uuid4())
            first = await recording(command, began - timedelta(minutes=10))
            assert first.status_code == 200, first.text
            assert first.json()["lead_id"] == kept
            # The Call button knows no number; the phone's call log says which it was.
            dialled = await here.client.post(
                f"{BASE}/leads/{kept}/calls/phone",
                json={"command_id": str(uuid4())},
                headers=WRITE,
            )
            assert dialled.status_code == 200, dialled.text
            timed = await phone_log(
                here,
                str(uuid4()),
                {
                    "number": "+919876068002",
                    "log_id": "fictional-3",
                    "started_at": datetime.now(UTC).isoformat(),
                },
            )
            assert timed["timed"] == ["fictional-3"]
            assert len(await calls(here, kept)) == 2

            assert (await undo(here, merged)).status_code == 200
            assert await calls(here, kept) == []
            assert len(await calls(here, other)) == 2
            now = await standing(here, kept)
            assert now == was
            # The same recording sent again finds its call where it is now.
            again = await recording(command, began - timedelta(minutes=10))
            assert again.status_code == 200, again.text
            assert again.json()["lead_id"] == other
            assert again.json()["event_id"] == first.json()["event_id"]
            assert len(await calls(here, other)) == 2

    run(exercise())


def test_a_phones_batch_goes_on_past_a_call_on_a_colleagues_lead(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            mine = await here.add("Fictional Mine", "98760 69001")
            theirs = await here.add("Fictional Theirs", "98760 69002")
            another = await here.add("Fictional Another", "98760 69003")
            second = await seed(
                here.setup.engine, tenant_id=here.setup.state.tenant_id, role="member"
            )
            await change(here, theirs, owner_person_id=second.person_id)
            device, now = str(uuid4()), datetime.now(UTC)
            old = {
                "number": "+919876069001",
                "log_id": "fictional-4",
                "started_at": (now - timedelta(minutes=1)).isoformat(),
            }
            assert (await phone_log(here, device, old))["logged"] == 1
            await merge(here, theirs, mine, owner_person_id=str(second.person_id))
            assert (await here.stored(theirs)).owner_person_id == second.person_id
            fresh = {
                "number": "+919876069003",
                "log_id": "fictional-5",
                "started_at": now.isoformat(),
            }
            sent = await phone_log(here, device, old, fresh)
            assert (sent["logged"], sent["already"]) == (1, 1)
            assert len(await calls(here, another)) == 1

    run(exercise())


def test_messages_go_on_with_the_kept_lead_and_go_back(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            kept = await here.add("Fictional Kept", "98760 75001")
            other = await here.add("Fictional Other", "98760 75002")
            await change(here, other, email="other@example.com")
            now = datetime.now(UTC)

            def mail(direction: str, lead: str, at: datetime) -> EmailMessage:
                ends = ("seller@example.com", "other@example.com")
                sender, recipient = ends if direction == "outbound" else ends[::-1]
                return EmailMessage(
                    id=uuid4(),
                    tenant_id=here.tenant_id,
                    lead_id=UUID(lead),
                    actor_id=here.seller.person_id,
                    command_id=uuid4(),
                    request_hash="0" * 64,
                    direction=direction,
                    status="accepted" if direction == "outbound" else "received",
                    sender=sender,
                    recipient=recipient,
                    subject="Fictional quote",
                    body="<p>Fictional</p>",
                    text_body="Fictional",
                    internet_id=f"<{uuid4().hex}@example.com>",
                    created_at=at,
                    updated_at=at,
                )

            async with here.setup.sessions() as db, db.begin():
                db.add(
                    LeadWhatsAppNumber(
                        id=uuid4(),
                        tenant_id=here.tenant_id,
                        waba_id="1000000001",
                        phone_number_id="2000000002",
                        display_number="+91 90000 00000",
                        token={},
                        status="active",
                        config={},
                        connected_by_person_id=here.setup.state.person_id,
                        created_at=now,
                        updated_at=now,
                    )
                )
                db.add(mail("outbound", other, now))

            async def writes(words: str, number: str = "919876075002") -> None:
                async with here.setup.sessions() as db, db.begin():
                    message = cloud.Inbound(
                        phone_number_id="2000000002",
                        wa_id=number,
                        wamid=f"wamid.{uuid4().hex}",
                        kind="text",
                        body=words,
                        media=None,
                        at=datetime.now(UTC),
                        profile_name="Fictional Other",
                    )
                    await whatsapp.receive(
                        db, cloud.Delivery(inbound=[message]), now=datetime.now(UTC)
                    )

            async def seen(lead_id: str) -> tuple[list[str | None], int, bool]:
                async with here.setup.sessions() as db:
                    chat = await db.scalars(
                        select(LeadWhatsAppMessage.body)
                        .where(LeadWhatsAppMessage.lead_id == UUID(lead_id))
                        .order_by(LeadWhatsAppMessage.created_at)
                    )
                    mails = await db.scalars(
                        select(EmailMessage.id).where(EmailMessage.lead_id == UUID(lead_id))
                    )
                    lead = await db.get(Lead, UUID(lead_id))
                    assert lead is not None
                    return list(chat), len(mails.all()), await whatsapp.said_no(db, lead)

            await writes("Fictional: is it free?")
            assert await seen(other) == (["Fictional: is it free?"], 1, False)
            merged = await merge(here, kept, other)
            await writes("Fictional: I will take it")
            await writes("STOP")
            async with here.setup.sessions() as db, db.begin():
                db.add(mail("inbound", kept, datetime.now(UTC)))
            words = ["Fictional: is it free?", "Fictional: I will take it", "STOP"]
            assert await seen(kept) == (words, 2, True)
            # A STOP stands on both leads of one person, whichever holds the message.
            assert await seen(other) == ([], 0, True)
            # Add lead names the lead a number is on now.
            found = await here.client.get(f"{BASE}/leads/match", params={"phone": "9876075002"})
            assert found.json()["lead_id"] == kept

            assert (await undo(here, merged)).status_code == 200
            assert await seen(other) == (words, 2, True)
            assert await seen(kept) == ([], 0, False)

            # A STOP from each number is each lead's own answer, whoever wrote first.
            third = await here.add("Fictional Third", "98760 75003")
            await writes("STOP", "919876075001")
            merged = await merge(here, kept, third)
            await writes("STOP", "919876075003")
            assert (await undo(here, merged)).status_code == 200
            assert await seen(third) == (["STOP"], 0, True)
            assert await seen(kept) == (["STOP"], 0, True)

    run(exercise())


async def won(here: World, lead_id: str, amount: int | None = None) -> None:
    assert (await here.move(lead_id, "won", **({"amount": amount} if amount else {}))).is_success


async def money(here: World) -> tuple[int, int]:
    found = await here.client.get(f"{BASE}/revenue")
    assert found.status_code == 200, found.text
    return found.json()["won"], found.json()["deals"]


def test_a_sales_amount_goes_with_its_won(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            kept = await here.add("Fictional Asha", "98760 70001")
            sold = await here.add("Fictional Asha", "98760 70002")
            # The kept lead was Won once and opened again: that amount does not count.
            await won(here, kept, 5000)
            here.as_admin()
            assert (await here.move(kept, "interested", nextActionAt=later(days=2))).is_success
            here.as_seller()
            await won(here, sold, 120000)
            assert await money(here) == (120000, 1)
            was = {lead: await standing(here, lead) for lead in (kept, sold)}

            merged = await merge(here, kept, sold)
            assert await money(here) == (120000, 1)
            assert (await here.stored(kept)).stage_at == was[sold]["stage_at"]
            here.as_admin()
            corrected = await here.client.put(
                f"{BASE}/leads/{kept}/deal-amount",
                json={"command_id": str(uuid4()), "amount": 130000},
                headers=WRITE,
            )
            assert corrected.status_code == 200, corrected.text
            here.as_seller()
            assert await money(here) == (130000, 1)

            assert (await undo(here, merged)).status_code == 200
            assert await money(here) == (130000, 1)
            for lead in (kept, sold):
                assert await standing(here, lead) == was[lead]
            async with here.setup.sessions() as db:
                rows = (await db.scalars(select(LeadDealAmount))).all()
            assert {(str(row.lead_id), row.amount) for row in rows} == {
                (kept, 5000),
                (sold, 120000),
                (sold, 130000),
            }

    run(exercise())


def test_two_sales_stay_two_leads(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            first = await here.add("Fictional Ravi", "98760 71001")
            second = await here.add("Fictional Ravi", "98760 71002")
            third = await here.add("Fictional Ravi", "98760 71003")
            await won(here, first, 40000)
            await won(here, second, 60000)
            here.as_admin()
            await change(here, third, stage="won", step="won", stage_at=datetime.now(UTC))
            here.as_seller()
            was = {lead: await standing(here, lead) for lead in (first, second)}
            refused = await ask_merge(here, first, second)
            assert refused.status_code == 422
            assert "count as two sales" in refused.text
            assert await money(here) == (100000, 2)
            for lead in (first, second):
                assert await standing(here, lead) == was[lead]
            # Won twice with one amount is one sale: the amount is the kept lead's.
            merged = await merge(here, third, second)
            assert await money(here) == (100000, 2)
            assert (await undo(here, merged)).status_code == 200
            assert await money(here) == (100000, 2)
            assert await standing(here, second) == was[second]

    run(exercise())


def test_an_enquiry_after_the_sale_is_worked_first(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            sold = await here.add("Fictional Meera", "98760 72001")
            before = await here.add("Fictional Meera", "98760 72002")
            await won(here, sold, 90000)
            # A lead from before the sale joins it.
            await change(here, before, source="webhook")
            assert (await ask_merge(here, sold, before)).status_code == 200
            again = await here.add("Fictional Meera", "98760 72003")
            await change(here, again, source="webhook")
            refused = await ask_merge(here, sold, again)
            assert refused.status_code == 422 and "asked again after that" in refused.text
            assert (await here.stored(again)).merged_into_id is None
            assert (await here.move(again, "lost", reason="price")).is_success
            assert (await ask_merge(here, sold, again)).status_code == 200
            assert (await here.stored(sold)).stage == "won"

    run(exercise())


def test_merges_are_taken_back_the_last_one_first(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            first, second, third = [
                await here.add(f"Fictional Twin {letter}", f"98760 7300{at}")
                for at, letter in enumerate("ABC")
            ]
            await task(here, first, starts_at=later(days=1))
            assert (await here.move(first, "interested", nextActionAt=later(days=1))).is_success
            await note(here, second)
            leads = (first, second, third)
            was = {lead: await standing(here, lead) for lead in leads}
            had = {lead: await lines(here, lead) for lead in leads}

            async def back(*merges: str) -> None:
                early = await undo(here, merges[0])
                assert early.status_code == 409
                assert "Take back the later merge first" in early.text
                for merge_id in reversed(merges):
                    done = await undo(here, merge_id)
                    assert done.status_code == 200, done.text
                for lead in leads:
                    assert await standing(here, lead) == was[lead]
                    assert await lines(here, lead) >= had[lead]
                    assert not await lines(here, lead) & set().union(
                        *(had[one] for one in leads if one != lead)
                    )

            # One after the other, and two into one lead.
            await back(await merge(here, second, first), await merge(here, third, second))
            await back(await merge(here, third, first), await merge(here, third, second))

    run(exercise())
