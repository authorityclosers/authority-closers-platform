"""After-call commitments and the prospect profile on PostgreSQL (owner, 11 Dec 2026).

"It must be asked IMMEDIATELY after the call ends ... confirmation must come from the
seller who made the call." A fictional call promises a call back and a file; the seller
confirms one (one task, the lead's next call and its note), says no to the other; an
unanswered one adds itself after the workspace's minutes, keeps the time the seller
typed, and one tap undoes it. The same call fills the lead's interest and the profile's
timeline and objection, each undoable. Disposable loopback PostgreSQL, fictional rows
only, a local fake model.
"""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import Engine, func, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from ac_platform.call_data import commitments, facts, profile, undo
from ac_platform.call_data.models import CallObject, CallObjectDecision
from ac_platform.lead_desk.contracts import Disposition, LeadEdit
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadEvent, LeadTask
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer
from tests.database.conversation_harness import conversation_harness
from tests.database.test_call_data_postgresql import ANSWER, ROOT, FakeModel, _call, _process
from tests.database.test_conversation_postgresql import run

IST = ZoneInfo("Asia/Kolkata")
AHEAD = (datetime.now(IST) + timedelta(days=2)).date()
FOLLOW_AT = datetime.combine(AHEAD, datetime.min.time().replace(hour=16), tzinfo=IST)
# The fixture call, as Dipak's calls read: the agreed follow-up (ahead), what we promised
# (a file), the prospect's context, what was discussed, a timeline and an objection.
CALL = {
    **ANSWER,
    "facts": [
        {
            "type": "person.name",
            "value": {"text": "Amit"},
            "confidence": 0.96,
            "basis": "observed",
            "segments": ["s2"],
        },
        {
            "type": "commitment.follow_up",
            "value": {
                "text": f"{AHEAD:%A} 4 PM",
                "date": AHEAD.isoformat(),
                "time": "16:00",
                "purpose": "Decision after partner talk",
            },
            "confidence": 0.95,
            "basis": "observed",
            "segments": ["s4"],
        },
        {
            "type": "commitment.seller_promise",
            "value": {"text": "Send a case study", "due": {"text": "before Friday"}},
            "confidence": 0.9,
            "basis": "observed",
            "segments": ["s5"],
        },
        {
            "type": "person.personal_context",
            "value": {"text": "Talks to his partner first"},
            "confidence": 0.9,
            "basis": "observed",
            "segments": ["s4"],
        },
        {
            "type": "offer.product_mentioned",
            "value": {"text": "Sales team training"},
            "confidence": 0.95,
            "basis": "observed",
            "segments": ["s3"],
        },
        {
            "type": "decision.timeline",
            "value": {"text": "After the partner talk on Friday"},
            "confidence": 0.9,
            "basis": "observed",
            "segments": ["s4"],
        },
        {
            "type": "friction.objection",
            "value": {"text": "Needs his partner's yes", "kind": "authority", "resolved": False},
            "confidence": 0.9,
            "basis": "observed",
            "segments": ["s4"],
        },
    ],
}


@pytest.fixture
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def _owned_call(postgres_harness: Engine, said: dict[str, Any] = CALL) -> dict[str, Any]:
    """The call on a lead its seller owns, read by the fast pipeline."""
    seeded = _call(postgres_harness, lead_name="Amit Sharma")
    owner = seeded["owner"]
    now = datetime.now(UTC)
    with postgres_harness.begin() as connection:
        connection.execute(
            update(Lead)
            .where(Lead.id == seeded["lead_id"])
            .values(owner_person_id=owner.person_id, assigned_at=now, stage="interested")
        )
    line = _process(postgres_harness, seeded, FakeModel(said))
    assert line["outcome"] == "succeeded", line
    return {
        **seeded,
        "viewer": Viewer(
            person_id=owner.person_id, tenant_id=owner.tenant_id, role="owner", name="Rohan"
        ),
    }


async def _in_session(postgres_harness: Engine, work: Any) -> Any:
    engine = create_async_engine(postgres_harness.url)
    try:
        async with AsyncSession(engine, expire_on_commit=False) as database, database.begin():
            return await work(database)
    finally:
        await engine.dispose()


def _desk(postgres_harness: Engine, viewer: Viewer, work: Any, now: datetime | None = None) -> Any:
    async def inner(database: AsyncSession) -> Any:
        return await work(LeadDesk(database, viewer, now=now))

    return run(_in_session(postgres_harness, inner))


def _view(postgres_harness: Engine, seeded: dict[str, Any], now: datetime | None = None) -> Any:
    return _desk(
        postgres_harness,
        seeded["viewer"],
        lambda desk: commitments.lead_view(desk, seeded["lead_id"]),
        now,
    )


def _items(view: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {item["type"]: item for item in view["items"]}


def _lead(postgres_harness: Engine, lead_id: UUID) -> Any:
    with postgres_harness.connect() as connection:
        return connection.execute(select(Lead).where(Lead.id == lead_id)).one()


def _tasks(postgres_harness: Engine, lead_id: UUID) -> list[Any]:
    with postgres_harness.connect() as connection:
        return list(
            connection.execute(
                select(LeadTask).where(LeadTask.lead_id == lead_id).order_by(LeadTask.created_at)
            ).all()
        )


def _answer(
    postgres_harness: Engine, seeded: dict[str, Any], item_id: str, answer: commitments.Answer
) -> UUID:
    result: UUID = _desk(
        postgres_harness,
        seeded["viewer"],
        lambda desk: commitments.answer(desk, UUID(item_id), answer),
    )
    return result


def test_tomorrow_is_the_day_after_the_call_however_late_it_was_uploaded(
    postgres_harness: Engine,
) -> None:
    """A phone that was offline sends the recording two days after the call. "Tomorrow at
    11", dated by the upload, is saved and shown as the day after the call."""
    seeded = _call(postgres_harness, lead_name="Amit Sharma")
    owner, phone_call = seeded["owner"], uuid4()
    uploaded = datetime.now(UTC)
    made = uploaded - timedelta(days=2)
    with postgres_harness.begin() as connection:
        connection.execute(
            update(Lead)
            .where(Lead.id == seeded["lead_id"])
            .values(owner_person_id=owner.person_id, assigned_at=made, stage="interested")
        )
        connection.execute(
            insert(LeadEvent).values(
                id=phone_call,
                tenant_id=owner.tenant_id,
                lead_id=seeded["lead_id"],
                kind="call",
                data={"direction": "out", "seconds": 90},
                created_at=made,
            )
        )
        connection.execute(
            update(LeadEvent)
            .where(LeadEvent.data["submission_id"].as_string() == str(seeded["submission_id"]))
            .values(
                data={
                    "submission_id": str(seeded["submission_id"]),
                    "recording": True,
                    "for_call": str(phone_call),
                }
            )
        )
    heard = {
        "text": "Tomorrow at 11 AM",
        "date": f"{uploaded.astimezone(IST) + timedelta(days=1):%Y-%m-%d}",
        "time": "11:00",
    }
    answer = {
        **CALL,
        "facts": [
            {**fact, "value": heard} if fact["type"] == "commitment.follow_up" else fact
            for fact in CALL["facts"]
        ],
    }
    assert _process(postgres_harness, seeded, FakeModel(answer))["outcome"] == "succeeded"
    day = (made.astimezone(IST) + timedelta(days=1)).date()
    with postgres_harness.connect() as connection:
        saved = connection.scalar(
            select(CallObject.value).where(
                CallObject.recording_id == seeded["recording_id"],
                CallObject.type_key == commitments.FOLLOW_UP,
            )
        )
        assert saved == {**heard, "date": day.isoformat()}
        # A fact saved before is read by the same rule.
        cards = commitments._load(
            connection,
            owner.tenant_id,
            CallObject.recording_id == seeded["recording_id"],
            uploaded,
        )
    follow = next(card for card in cards if card.item.row.type_key == commitments.FOLLOW_UP)
    assert follow.due_at == datetime.combine(day, datetime.min.time().replace(hour=11), tzinfo=IST)
    assert follow.root_at >= uploaded  # the card itself is as new as the reading of it


def test_the_seller_confirms_a_call_back_once_and_says_no_to_a_file(
    postgres_harness: Engine,
) -> None:
    seeded = _owned_call(postgres_harness)
    view = _view(postgres_harness, seeded)
    assert view["schema"] == "call-commitments/1" and view["auto_minutes"] == 15
    items = _items(view)
    follow = items["commitment.follow_up"]
    assert (follow["state"], follow["kind"], follow["who"]) == ("pending", "call_back", "we")
    assert datetime.fromisoformat(follow["due_at"]) == FOLLOW_AT
    assert follow["purpose"] == "Decision after partner talk"
    assert follow["context"] == ["Talks to his partner first"]
    assert follow["evidence"][0]["role"] == "prospect"
    # The moment it was said, so the phone can play it (segment s4: 15.1 s to 20 s).
    assert (follow["evidence"][0]["start_ms"], follow["evidence"][0]["end_ms"]) == (15100, 20000)
    assert follow["auto_at"] is not None and follow["task"] is None
    assert follow["seller_time"] is None
    promise = items["commitment.seller_promise"]
    assert (promise["kind"], promise["label"]) == ("send_file", "Send a file")
    assert promise["due_at"] is not None  # "before Friday", read from the call's day

    command = commitments.Answer(command_id=uuid4(), decision="confirm")
    assert _answer(postgres_harness, seeded, follow["id"], command) == seeded["lead_id"]
    tasks = _tasks(postgres_harness, seeded["lead_id"])
    assert len(tasks) == 1
    task = tasks[0]
    assert (task.kind, task.source, task.status) == ("call_back", "commitment", "open")
    assert task.starts_at == FOLLOW_AT
    assert task.created_by_person_id == seeded["owner"].person_id
    assert task.note.startswith("Decision after partner talk")
    lead = _lead(postgres_harness, seeded["lead_id"])
    assert lead.next_action_at == FOLLOW_AT
    assert lead.next_action_note == task.note[:500]

    # A retry changes nothing; another answer is refused.
    _answer(postgres_harness, seeded, follow["id"], command)
    assert len(_tasks(postgres_harness, seeded["lead_id"])) == 1
    with pytest.raises(commitments.CommitmentError, match="already_answered"):
        _answer(
            postgres_harness,
            seeded,
            follow["id"],
            commitments.Answer(command_id=uuid4(), decision="dismiss"),
        )
    with pytest.raises(commitments.CommitmentError, match="command_reused"):
        _answer(postgres_harness, seeded, promise["id"], command)

    _answer(
        postgres_harness,
        seeded,
        promise["id"],
        commitments.Answer(command_id=uuid4(), decision="dismiss"),
    )
    after = _items(_view(postgres_harness, seeded))
    assert after["commitment.follow_up"]["state"] == "confirmed"
    assert after["commitment.follow_up"]["task"]["status"] == "open"
    assert after["commitment.follow_up"]["decided"]["by"] == "person"
    assert after["commitment.seller_promise"]["state"] == "dismissed"
    assert len(_tasks(postgres_harness, seeded["lead_id"])) == 1

    # The lead's call facts stop asking them; the task's history line names the call.
    with postgres_harness.connect() as connection:
        lead_now = _lead(postgres_harness, seeded["lead_id"])
        columns = {"name": lead_now.name, "company": None, "city": None, "interest": None}
        questions = facts.lead_facts(
            connection, seeded["owner"].tenant_id, seeded["lead_id"], columns
        )["questions"]
        assert not {q["type"] for q in questions} & set(commitments.TYPES)
        line = connection.execute(
            select(LeadEvent.data).where(
                LeadEvent.lead_id == seeded["lead_id"], LeadEvent.kind == "task"
            )
        ).scalar_one()
    assert (line["via"], line["object_id"], line["auto"]) == (
        "call_commitment",
        follow["id"],
        False,
    )


def test_a_changed_time_and_note_are_the_sellers(postgres_harness: Engine) -> None:
    seeded = _owned_call(postgres_harness)
    follow = _items(_view(postgres_harness, seeded))["commitment.follow_up"]
    moved = FOLLOW_AT + timedelta(days=1, hours=-5)
    _answer(
        postgres_harness,
        seeded,
        follow["id"],
        commitments.Answer(
            command_id=uuid4(), decision="edit", due_at=moved, note="Ask about team size"
        ),
    )
    (task,) = _tasks(postgres_harness, seeded["lead_id"])
    assert task.starts_at == moved and "Ask about team size" in task.note
    card = _items(_view(postgres_harness, seeded))["commitment.follow_up"]
    assert card["state"] == "edited"
    with postgres_harness.connect() as connection:
        edited = connection.execute(
            select(CallObjectDecision.value).where(
                CallObjectDecision.object_id == UUID(follow["id"]),
                CallObjectDecision.decision == "edited",
            )
        ).scalar_one()
    assert edited["date"] == moved.astimezone(IST).date().isoformat()
    assert edited["purpose"] == "Ask about team size"


def _typed_next_call(postgres_harness: Engine, seeded: dict[str, Any], at: datetime) -> None:
    """The after-call sheet: the seller typed the next call and a remark."""
    now = datetime.now(UTC)
    with postgres_harness.begin() as connection:
        connection.execute(
            update(Lead)
            .where(Lead.id == seeded["lead_id"])
            .values(next_action_at=at, next_action_note="Call after his meeting")
        )
        connection.execute(
            insert(LeadEvent).values(
                id=uuid4(),
                tenant_id=seeded["owner"].tenant_id,
                lead_id=seeded["lead_id"],
                kind="result",
                actor_person_id=seeded["owner"].person_id,
                data={
                    "connected": True,
                    "stage": "interested",
                    "follow_up_at": at.isoformat(),
                    "remark": "Call after his meeting",
                },
                created_at=now,
            )
        )


def _add(postgres_harness: Engine, now: datetime) -> int:
    async def work(database: AsyncSession) -> int:
        return await commitments.add_unanswered(database, now)

    added: int = run(_in_session(postgres_harness, work))
    return added


def _heard_at(postgres_harness: Engine, seeded: dict[str, Any]) -> datetime:
    with postgres_harness.connect() as connection:
        heard: datetime = connection.scalar(
            select(func.min(CallObject.created_at)).where(
                CallObject.recording_id == seeded["recording_id"]
            )
        )
    return heard


def test_unanswered_cards_add_themselves_at_the_sellers_time_and_undo_in_one_tap(
    postgres_harness: Engine,
) -> None:
    seeded = _owned_call(postgres_harness)
    typed = FOLLOW_AT + timedelta(hours=2)
    _typed_next_call(postgres_harness, seeded, typed)
    heard = _heard_at(postgres_harness, seeded)
    card = _items(_view(postgres_harness, seeded))["commitment.follow_up"]
    assert card["seller_time"] == {"at": typed.astimezone(IST).isoformat(), "same": False}

    # Not yet: 14 minutes.
    assert _add(postgres_harness, heard + timedelta(minutes=14)) == 0
    assert _add(postgres_harness, heard + timedelta(minutes=16)) == 2
    assert _add(postgres_harness, heard + timedelta(minutes=17)) == 0  # once
    tasks = {task.kind: task for task in _tasks(postgres_harness, seeded["lead_id"])}
    call_back = tasks["call_back"]
    # Never over the time the seller typed; the call's time is in the note.
    assert call_back.starts_at == typed
    assert call_back.note.startswith("Auto from call · Decision after partner talk")
    assert "The call said" in call_back.note
    assert call_back.created_by_person_id is None
    assert tasks["send_file"].note.startswith("Auto from call · We promised: Send a case study")
    lead = _lead(postgres_harness, seeded["lead_id"])
    assert (lead.next_action_at, lead.next_action_note) == (typed, "Call after his meeting")

    view = _items(_view(postgres_harness, seeded, heard + timedelta(minutes=18)))
    auto = view["commitment.follow_up"]
    assert (auto["state"], auto["can_undo"], auto["decided"]["by"]) == ("auto", True, "auto")

    async def tap(database: AsyncSession) -> UUID:
        return await commitments.undo(
            LeadDesk(database, seeded["viewer"], now=heard + timedelta(minutes=19)),
            UUID(auto["id"]),
            uuid4(),
        )

    run(_in_session(postgres_harness, tap))
    undone = {task.kind: task for task in _tasks(postgres_harness, seeded["lead_id"])}
    assert undone["call_back"].status == "cancelled"
    lead = _lead(postgres_harness, seeded["lead_id"])
    # The seller's own next call and remark come back.
    assert (lead.next_action_at, lead.next_action_note) == (typed, "Call after his meeting")
    after = _items(_view(postgres_harness, seeded))
    assert after["commitment.follow_up"]["state"] == "dismissed"
    assert after["commitment.seller_promise"]["state"] == "auto"
    with pytest.raises(commitments.CommitmentError, match="not_auto"):
        run(_in_session(postgres_harness, tap))


def test_the_lead_keeps_what_its_calls_left_open(postgres_harness: Engine) -> None:
    seeded = _owned_call(postgres_harness)
    heard = _heard_at(postgres_harness, seeded)

    def left(now: datetime) -> dict[str, dict[str, Any]]:
        return _items(
            _desk(
                postgres_harness,
                seeded["viewer"],
                lambda desk: commitments.open_view(desk, seeded["lead_id"]),
                now,
            )
        )

    both = {"commitment.follow_up", "commitment.seller_promise"}
    # Nobody answered: asked on the lead for a week, longer than the day's own cards.
    assert set(left(heard + timedelta(minutes=5))) == both
    assert {item["state"] for item in left(heard + timedelta(days=3)).values()} == {"expired"}
    assert left(heard + timedelta(days=8)) == {}
    # Added by itself: there for as long as its task is open, and it can be taken back.
    assert _add(postgres_harness, heard + timedelta(minutes=16)) == 2
    later = left(heard + timedelta(days=12))
    assert {(item["state"], item["can_undo"]) for item in later.values()} == {("auto", True)}
    assert set(later) == both

    async def tap(database: AsyncSession) -> UUID:
        return await commitments.undo(
            LeadDesk(database, seeded["viewer"], now=heard + timedelta(minutes=19)),
            UUID(later["commitment.follow_up"]["id"]),
            uuid4(),
        )

    run(_in_session(postgres_harness, tap))
    assert set(left(heard + timedelta(minutes=20))) == {"commitment.seller_promise"}
    # Answered: gone.
    promise = later["commitment.seller_promise"]["id"]
    _answer(postgres_harness, seeded, promise, commitments.Answer(uuid4(), "confirm"))
    assert left(heard + timedelta(minutes=30)) == {}


def _left(postgres_harness: Engine, seeded: dict[str, Any], now: datetime) -> set[str]:
    """The kinds of things the lead's calls leave open at ``now``."""
    return set(
        _items(
            _desk(
                postgres_harness,
                seeded["viewer"],
                lambda desk: commitments.open_view(desk, seeded["lead_id"]),
                now,
            )
        )
    )


def test_the_lead_counts_what_the_calls_own_sheet_asks(postgres_harness: Engine) -> None:
    """A promise with no time never adds itself. It stays beside the call back that did, for
    as long as that one is open: the line on the lead says as many as its sheet shows."""
    undated = {
        **CALL,
        "facts": [
            {**fact, "value": {"text": "Send a case study"}}
            if fact["type"] == "commitment.seller_promise"
            else fact
            for fact in CALL["facts"]
        ],
    }
    seeded = _owned_call(postgres_harness, undated)
    heard = _heard_at(postgres_harness, seeded)
    assert _add(postgres_harness, heard + timedelta(minutes=16)) == 1
    later = heard + timedelta(days=9)
    sheet = _items(
        _desk(
            postgres_harness,
            seeded["viewer"],
            lambda desk: commitments.call_view(desk, seeded["submission_id"]),
            later,
        )
    )
    assert {kind: item["state"] for kind, item in sheet.items()} == {
        "commitment.follow_up": "auto",
        "commitment.seller_promise": "expired",
    }
    assert _left(postgres_harness, seeded, later) == set(sheet)


def test_a_private_calls_later_recording_leaves_nothing_open(postgres_harness: Engine) -> None:
    """The phone logs the call, its recording comes after and names it: what the seller says
    of the call holds for both."""
    seeded = _owned_call(postgres_harness)
    heard = _heard_at(postgres_harness, seeded)
    owner, phone_call = seeded["owner"], uuid4()

    def add(kind: str, data: dict[str, Any], at: datetime, event_id: UUID) -> None:
        with postgres_harness.begin() as connection:
            connection.execute(
                insert(LeadEvent).values(
                    id=event_id,
                    tenant_id=owner.tenant_id,
                    lead_id=seeded["lead_id"],
                    kind=kind,
                    actor_person_id=owner.person_id,
                    data=data,
                    created_at=at,
                )
            )

    add("call", {"via": "phone", "direction": "outgoing"}, heard - timedelta(minutes=9), phone_call)
    with postgres_harness.begin() as connection:
        connection.execute(
            update(LeadEvent)
            .where(LeadEvent.data["submission_id"].as_string() == str(seeded["submission_id"]))
            .values(
                data={
                    "submission_id": str(seeded["submission_id"]),
                    "recording": True,
                    "for_call": str(phone_call),
                }
            )
        )
    soon = heard + timedelta(minutes=5)
    both = {"commitment.follow_up", "commitment.seller_promise"}
    assert _left(postgres_harness, seeded, soon) == both
    said = {"private_call": str(phone_call), "private": True}
    add("edited", said, heard + timedelta(minutes=1), uuid4())
    assert _left(postgres_harness, seeded, soon) == set()
    add("edited", {**said, "private": False}, heard + timedelta(minutes=2), uuid4())
    assert _left(postgres_harness, seeded, soon) == both


def _save_answer(
    postgres_harness: Engine, seeded: dict[str, Any], at: datetime, **more: Any
) -> Any:
    """The after-call sheet's Save: they talked, the lead stays interested."""
    lead_id = seeded["lead_id"]
    return _desk(
        postgres_harness,
        seeded["viewer"],
        lambda desk: desk.dispose(
            lead_id,
            Disposition(
                command_id=uuid4(),
                expected_revision=_lead(postgres_harness, lead_id).revision,
                connected=True,
                stage="interested",
                follow_up_at=at,
                **more,
            ),
        ),
    )


def test_the_day_agreed_in_the_call_beats_the_time_the_question_opened_with(
    postgres_harness: Engine,
) -> None:
    """The seller saved "We talked" and left the next call as it stood. The call agreed a
    day: that is the next call. One tap puts the question's time back."""
    seeded = _owned_call(postgres_harness)
    opened_with = FOLLOW_AT - timedelta(days=1, hours=6)
    detail = _save_answer(
        postgres_harness, seeded, opened_with, follow_up_chosen=False, remark="Liked the demo"
    )
    assert detail.takes_follow_up_chosen is True
    assert detail.lead.next_action_at == opened_with
    # Nobody typed it, so the card doesn't show it as the seller's own.
    card = _items(_view(postgres_harness, seeded))["commitment.follow_up"]
    assert card["seller_time"] is None

    heard = _heard_at(postgres_harness, seeded)
    assert _add(postgres_harness, heard + timedelta(minutes=16)) == 2
    tasks = {task.kind: task for task in _tasks(postgres_harness, seeded["lead_id"])}
    assert tasks["call_back"].starts_at == FOLLOW_AT
    assert "The call said" not in tasks["call_back"].note
    lead = _lead(postgres_harness, seeded["lead_id"])
    assert (lead.next_action_at, lead.next_action_note) == (FOLLOW_AT, "Liked the demo")

    _desk(
        postgres_harness,
        seeded["viewer"],
        lambda desk: commitments.undo(desk, UUID(card["id"]), uuid4()),
    )
    lead = _lead(postgres_harness, seeded["lead_id"])
    assert (lead.next_action_at, lead.next_action_note) == (opened_with, "Liked the demo")


def test_a_time_the_seller_chose_still_beats_the_one_heard(postgres_harness: Engine) -> None:
    seeded = _owned_call(postgres_harness)
    chosen = FOLLOW_AT + timedelta(hours=2)
    _save_answer(postgres_harness, seeded, chosen)
    heard = _heard_at(postgres_harness, seeded)
    assert _add(postgres_harness, heard + timedelta(minutes=16)) == 2
    assert _lead(postgres_harness, seeded["lead_id"]).next_action_at == chosen


def test_a_day_heard_unsurely_leaves_the_time_the_question_opened_with(
    postgres_harness: Engine,
) -> None:
    seeded = _owned_call(postgres_harness)
    with postgres_harness.begin() as connection:
        connection.execute(
            update(CallObject)
            .where(
                CallObject.recording_id == seeded["recording_id"],
                CallObject.type_key == commitments.FOLLOW_UP,
            )
            .values(confidence=0.7)
        )
    opened_with = FOLLOW_AT - timedelta(days=1, hours=6)
    _save_answer(postgres_harness, seeded, opened_with, follow_up_chosen=False)
    heard = _heard_at(postgres_harness, seeded)
    assert _add(postgres_harness, heard + timedelta(minutes=16)) == 2
    tasks = {task.kind: task for task in _tasks(postgres_harness, seeded["lead_id"])}
    assert tasks["call_back"].starts_at == opened_with
    assert "The call said" in tasks["call_back"].note


def test_an_answer_saved_late_keeps_the_day_the_call_agreed(postgres_harness: Engine) -> None:
    """The day was added by itself first; the seller answers after it."""
    seeded = _owned_call(postgres_harness)
    heard = _heard_at(postgres_harness, seeded)
    assert _add(postgres_harness, heard + timedelta(minutes=16)) == 2
    opened_with = FOLLOW_AT - timedelta(days=1, hours=6)
    detail = _save_answer(postgres_harness, seeded, opened_with, follow_up_chosen=False)
    assert detail.lead.next_action_at == FOLLOW_AT
    assert detail.next_action_note.startswith("Auto from call · Decision after partner talk")
    chosen = _save_answer(postgres_harness, seeded, opened_with)
    assert chosen.lead.next_action_at == opened_with


def test_the_call_back_promised_for_today_is_not_set_again_by_the_call_that_made_it(
    postgres_harness: Engine,
) -> None:
    """Agreed in the first call: call back today. The seller answers it, calls back a
    little early and leaves the next call as it stood: not the hour just called at."""
    seeded = _owned_call(postgres_harness)
    heard = _heard_at(postgres_harness, seeded)
    assert _add(postgres_harness, heard + timedelta(minutes=16)) == 2
    lead_id, tenant = seeded["lead_id"], seeded["owner"].tenant_id
    noon = datetime.combine(
        datetime.now(IST).date() + timedelta(days=1), datetime.min.time().replace(hour=12), IST
    )
    with postgres_harness.begin() as connection:
        connection.execute(
            update(LeadTask)
            .where(LeadTask.lead_id == lead_id, LeadTask.kind == "call_back")
            .values(starts_at=noon + timedelta(minutes=10), created_at=noon - timedelta(hours=2))
        )

    def answer(at: datetime) -> Any:
        return _desk(
            postgres_harness,
            seeded["viewer"],
            lambda desk: desk.dispose(
                lead_id,
                Disposition(
                    command_id=uuid4(),
                    expected_revision=_lead(postgres_harness, lead_id).revision,
                    connected=True,
                    stage="interested",
                    follow_up_at=noon + timedelta(hours=22),
                    follow_up_chosen=False,
                ),
            ),
            at,
        )

    # The call that agreed it, answered late: its hour stands.
    first = answer(noon - timedelta(minutes=90))
    assert first.lead.next_action_at == noon + timedelta(minutes=10)
    with postgres_harness.begin() as connection:
        connection.execute(
            insert(LeadEvent).values(
                id=uuid4(),
                tenant_id=tenant,
                lead_id=lead_id,
                kind="call",
                data={"direction": "out", "seconds": 90},
                created_at=noon - timedelta(minutes=3),
            )
        )
    assert answer(noon).lead.next_action_at == noon + timedelta(hours=22)


def test_a_day_agreed_without_a_time_is_at_the_teams_opening(postgres_harness: Engine) -> None:
    seeded = _owned_call(postgres_harness)
    tenant = seeded["owner"].tenant_id
    with postgres_harness.begin() as connection:
        connection.execute(
            update(CallObject)
            .where(
                CallObject.recording_id == seeded["recording_id"],
                CallObject.type_key == commitments.FOLLOW_UP,
            )
            .values(value={"text": f"{AHEAD:%A}", "date": AHEAD.isoformat()})
        )
    due = _items(_view(postgres_harness, seeded))["commitment.follow_up"]["due_at"]
    assert datetime.fromisoformat(due) == FOLLOW_AT.replace(hour=10)

    _desk(postgres_harness, seeded["viewer"], lambda desk: commitments.save_auto_minutes(desk, 15))
    hours = {"days": list(range(7)), "start": "09:30", "end": "19:00"}
    with postgres_harness.begin() as connection:
        config = connection.scalar(
            select(LeadDeskSettings.config).where(LeadDeskSettings.tenant_id == tenant)
        )
        connection.execute(
            update(LeadDeskSettings)
            .where(LeadDeskSettings.tenant_id == tenant)
            .values(config={**config, "work_hours": hours})
        )
    due = _items(_view(postgres_harness, seeded))["commitment.follow_up"]["due_at"]
    assert datetime.fromisoformat(due) == FOLLOW_AT.replace(hour=9, minute=30)


def test_auto_add_respects_the_workspace_setting_and_fresh_calls_only(
    postgres_harness: Engine,
) -> None:
    seeded = _owned_call(postgres_harness)
    heard = _heard_at(postgres_harness, seeded)
    # A day-old call is never added by a release.
    assert _add(postgres_harness, heard + timedelta(hours=3)) == 0

    async def off(database: AsyncSession) -> int:
        return await commitments.save_auto_minutes(LeadDesk(database, seeded["viewer"]), 0)

    assert run(_in_session(postgres_harness, off)) == 0
    assert _add(postgres_harness, heard + timedelta(minutes=30)) == 0
    assert _view(postgres_harness, seeded)["auto_minutes"] is None
    with postgres_harness.connect() as connection:
        config = connection.scalar(
            select(LeadDeskSettings.config).where(
                LeadDeskSettings.tenant_id == seeded["owner"].tenant_id
            )
        )
    assert config[commitments.SETTINGS_KEY] == 0

    async def thirty(database: AsyncSession) -> int:
        return await commitments.save_auto_minutes(LeadDesk(database, seeded["viewer"]), 30)

    run(_in_session(postgres_harness, thirty))
    assert _add(postgres_harness, heard + timedelta(minutes=20)) == 0
    assert _add(postgres_harness, heard + timedelta(minutes=31)) == 2

    seller = Viewer(
        person_id=seeded["owner"].person_id,
        tenant_id=seeded["owner"].tenant_id,
        role="member",
        name="Rohan",
    )

    async def refused(database: AsyncSession) -> int:
        return await commitments.save_auto_minutes(LeadDesk(database, seller), 10)

    with pytest.raises(commitments.CommitmentError, match="managers_only"):
        run(_in_session(postgres_harness, refused))


def test_the_call_fills_the_profile_and_one_tap_undoes_a_fill(postgres_harness: Engine) -> None:
    seeded = _owned_call(postgres_harness)

    def read() -> dict[str, Any]:
        async def work(database: AsyncSession) -> dict[str, Any]:
            lead = (await LeadDesk(database, seeded["viewer"]).detail(seeded["lead_id"])).lead
            result: dict[str, Any] = await database.run_sync(
                lambda session: profile.lead_profile(
                    session.connection(), seeded["owner"].tenant_id, lead
                )
            )
            return result

        result: dict[str, Any] = run(_in_session(postgres_harness, work))
        return result

    fields = {field["key"]: field for field in read()["fields"]}
    # The stored full name stays; the shorter heard one was never asked.
    assert (fields["name"]["value"], fields["name"]["source"]) == ("Amit Sharma", "seller")
    assert fields["name"]["heard"] == "Amit"
    assert (fields["interest"]["value"], fields["interest"]["source"]) == (
        "Sales team training",
        "call",
    )
    assert fields["interest"]["can_undo"] is True
    assert fields["timeline"]["value"] == "After the partner talk on Friday"
    assert fields["timeline"]["source"] == "call"
    (objection,) = fields["objections"]["values"]
    assert objection["value"].startswith("Needs his partner's yes")
    assert (objection["kind"], objection["resolved"], objection["source"]) == (
        "authority",
        False,
        "call",
    )
    assert fields["budget"] == {"key": "budget", "label": "Budget", "value": None, "source": None}
    assert fields["interest"]["evidence"][0]["start_ms"] == 9100  # said in s3
    assert fields["timeline"]["evidence"] == [
        {
            "quote": "Partner se baat karke Friday chaar baje bataunga.",
            "role": "prospect",
            "start_ms": 15100,
            "end_ms": 20000,
        }
    ]
    (family,) = fields["family"]["values"]
    assert (fields["family"]["label"], family["value"], family["source"]) == (
        "Family & personal",
        "Talks to his partner first",
        "call",
    )
    assert family["can_undo"] is True and family["evidence"][0]["start_ms"] == 15100
    lead = _lead(postgres_harness, seeded["lead_id"])
    assert lead.interest == "Sales team training"
    with postgres_harness.connect() as connection:
        asked = {
            row.type_key
            for row in connection.execute(
                select(CallObject.type_key)
                .join(CallObjectDecision, CallObjectDecision.object_id == CallObject.id)
                .where(
                    CallObject.recording_id == seeded["recording_id"],
                    CallObjectDecision.decision == "asked",
                )
            )
        }
        fills = connection.execute(
            select(LeadEvent.data).where(
                LeadEvent.lead_id == seeded["lead_id"],
                LeadEvent.kind == "edited",
                LeadEvent.data["profile"].as_string().is_not(None),
            )
        ).scalars()
        changed = sorted(data["changed"][0] for data in fills)
    assert "person.name" not in asked and "decision.timeline" not in asked
    assert changed == ["family", "objections", "timeline"]

    async def undo_timeline(database: AsyncSession) -> UUID:
        return await undo.undo_fill(
            database,
            seeded["viewer"],
            UUID(fields["timeline"]["object_id"]),
            uuid4(),
            datetime.now(UTC),
        )

    assert run(_in_session(postgres_harness, undo_timeline)) == seeded["lead_id"]
    after = {field["key"]: field for field in read()["fields"]}
    assert after["timeline"]["value"] is None
    with pytest.raises(facts.FactsError, match="already_answered"):
        run(_in_session(postgres_harness, undo_timeline))

    # The lead's history shows the interest fill, not the undone timeline fill.
    async def history(database: AsyncSession) -> Any:
        return await LeadDesk(database, seeded["viewer"]).detail(seeded["lead_id"])

    detail = run(_in_session(postgres_harness, history))
    shown = sorted(
        event.changed[0] for event in detail.events if event.kind == "edited" and event.changed
    )
    assert shown == ["family", "interest", "objections"]


def test_the_due_alert_carries_what_the_call_is_for(postgres_harness: Engine) -> None:
    seeded = _owned_call(postgres_harness)
    follow = _items(_view(postgres_harness, seeded))["commitment.follow_up"]
    _answer(
        postgres_harness,
        seeded,
        follow["id"],
        commitments.Answer(command_id=uuid4(), decision="confirm"),
    )
    alert = _desk(
        postgres_harness,
        seeded["viewer"],
        lambda desk: desk.alert_text(seeded["lead_id"]),
        FOLLOW_AT,
    )
    assert alert.title.startswith("Call back Amit Sharma at")
    assert "Decision after partner talk" in alert.body

    # A next call with a note and no task near: the note is in the alert too.
    with postgres_harness.begin() as connection:
        connection.execute(
            update(LeadTask).where(LeadTask.lead_id == seeded["lead_id"]).values(status="cancelled")
        )
        connection.execute(
            update(Lead)
            .where(Lead.id == seeded["lead_id"])
            .values(next_action_at=FOLLOW_AT, next_action_note="Was travelling; asked for 4 PM")
        )
    later = _desk(
        postgres_harness,
        seeded["viewer"],
        lambda desk: desk.alert_text(seeded["lead_id"]),
        FOLLOW_AT + timedelta(minutes=1),
    )
    assert "Was travelling; asked for 4 PM" in later.body


def test_the_after_call_sheet_saves_on_the_revision_it_opened(postgres_harness: Engine) -> None:
    """The sheet stays open while the call is read: the call's own fills, a commitment
    confirmed and one added by itself, and a fill undone never refuse its save (v1.114.0's
    call-revision rule). A person's own change still does."""
    seeded = _call(postgres_harness, lead_name="Amit Sharma")
    owner = seeded["owner"]
    with postgres_harness.begin() as connection:
        connection.execute(
            update(Lead)
            .where(Lead.id == seeded["lead_id"])
            .values(
                owner_person_id=owner.person_id,
                assigned_at=datetime.now(UTC),
                stage="interested",
            )
        )
    opened = _lead(postgres_harness, seeded["lead_id"]).revision
    assert _process(postgres_harness, seeded, FakeModel(CALL))["outcome"] == "succeeded"
    seeded = {
        **seeded,
        "viewer": Viewer(
            person_id=owner.person_id, tenant_id=owner.tenant_id, role="owner", name="Rohan"
        ),
    }
    items = _items(_view(postgres_harness, seeded))
    # A confirm, an auto add and an undone fill while the sheet is open.
    _answer(
        postgres_harness,
        seeded,
        items["commitment.follow_up"]["id"],
        commitments.Answer(command_id=uuid4(), decision="confirm"),
    )
    heard = _heard_at(postgres_harness, seeded)
    assert _add(postgres_harness, heard + timedelta(minutes=16)) == 1  # the promise

    async def undo_interest(database: AsyncSession) -> UUID:
        with_fill = (
            await database.execute(
                select(CallObject.id).where(
                    CallObject.recording_id == seeded["recording_id"],
                    CallObject.type_key == "offer.product_mentioned",
                )
            )
        ).scalar_one()
        return await undo.undo_fill(
            database, seeded["viewer"], with_fill, uuid4(), datetime.now(UTC)
        )

    run(_in_session(postgres_harness, undo_interest))
    lead = _lead(postgres_harness, seeded["lead_id"])
    assert lead.revision == opened + 2  # the interest fill and its undo, both the call's

    saved_at = FOLLOW_AT + timedelta(days=1)

    def save(revision: int) -> Any:
        return _desk(
            postgres_harness,
            seeded["viewer"],
            lambda desk: desk.dispose(
                seeded["lead_id"],
                Disposition(
                    command_id=uuid4(),
                    expected_revision=revision,
                    connected=True,
                    stage="interested",
                    follow_up_at=saved_at,
                    remark="Saved after the card",
                ),
            ),
        )

    detail = save(opened)
    assert detail.lead.next_action_at == saved_at
    assert detail.lead.interest is None

    # A person's own change in between still refuses a save on the older revision.
    before = _lead(postgres_harness, seeded["lead_id"]).revision
    _desk(
        postgres_harness,
        seeded["viewer"],
        lambda desk: desk.edit(
            seeded["lead_id"],
            LeadEdit(command_id=uuid4(), expected_revision=before, company="XYZ Digital"),
        ),
    )
    with pytest.raises(DeskError, match="changed while you were on it"):
        save(before)
