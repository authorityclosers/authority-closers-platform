"""One lead's history lines become the facts the leakage report judges: what was agreed, what
was only the desk's own next try, who had the lead, and where it came from."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest

from ac_platform.lead_desk.leakage.facts import Ended, LeadPath, Promise, Try
from ac_platform.lead_desk.leakage.story import (
    Beside,
    LeadRow,
    Line,
    source_name,
    tell,
)

ASKED = datetime(2026, 12, 1, 5, 0, tzinfo=UTC)
HOUR = timedelta(hours=1)
DAY = timedelta(days=1)
SELLER = UUID(int=7)
LEAD = UUID(int=1)


def lead(**fields: Any) -> LeadRow:
    return LeadRow(
        **{
            "id": LEAD,
            "stage": "new",
            "owner_person_id": SELLER,
            "source": "webhook",
            "source_label": "Website · main form",
            "created_at": ASKED,
            "received_at": None,
            "stage_at": None,
            "updated_at": ASKED,
            "assigned_at": ASKED,
            "outcome_reason": None,
            "interest": None,
            "last_submission_id": None,
            **fields,
        }
    )


def line(kind: str, after: timedelta, by: UUID | None = SELLER, /, **data: Any) -> Line:
    return Line(str(uuid4()), kind, by, ASKED + after, data)


def way(*lines: Line, beside: Beside | None = None, **fields: Any) -> LeadPath:
    path, _ = tell(lead(**fields), lines, beside or Beside())
    assert path is not None
    return path


def at(after: timedelta) -> str:
    return (ASKED + after).isoformat()


def answer(after: timedelta, /, **data: Any) -> Line:
    return line("result", after, **{"connected": True, **data})


def phone(after: timedelta, seconds: int = 60, /, **data: Any) -> Line:
    return line(
        "call",
        after,
        **{"via": "phone", "direction": "outgoing", "duration_seconds": seconds, **data},
    )


def test_the_desks_own_next_try_is_no_promise() -> None:
    retry = at(DAY)
    path = way(
        phone(HOUR, 0),
        answer(HOUR, connected=False, follow_up_at=retry),
        # Moved on the board later: the line carries the same automatic time.
        line(
            "stage",
            2 * HOUR,
            v=2,
            to_kind="follow_up",
            from_kind="not_connected",
            source="manual",
            next_action_at=retry,
        ),
    )
    assert path.promises == ()
    assert path.calls == (Try(ASKED + HOUR, SELLER, True, False),)


def test_a_time_said_twice_is_one_promise_and_a_new_one_takes_its_place() -> None:
    path = way(
        phone(HOUR),
        answer(HOUR, follow_up_at=at(2 * DAY)),
        line("scheduled", HOUR, follow_up_at=at(2 * DAY)),
        line("scheduled", DAY, follow_up_at=at(3 * DAY)),
        line("scheduled", DAY + HOUR, None, follow_up_at=at(4 * DAY)),  # nobody of the team
    )
    assert path.promises == (
        Promise(ASKED + HOUR, ASKED + 2 * DAY, SELLER, ASKED + DAY),
        Promise(ASKED + DAY, ASKED + 3 * DAY, SELLER),
    )


def test_tasks_to_speak_are_promises_and_the_others_steps() -> None:
    call, file_, auto = str(uuid4()), str(uuid4()), str(uuid4())
    path = way(
        phone(timedelta(minutes=30)),
        line("task", HOUR, action="created", task_id=call, kind="call_back", due_at=at(DAY)),
        line(
            "task",
            2 * HOUR,
            action="snoozed",
            task_id=call,
            kind="call_back",
            from_due_at=at(DAY),
            due_at=at(2 * DAY),
        ),
        line(
            "task", 3 * HOUR, action="cancelled", task_id=call, kind="call_back", due_at=at(2 * DAY)
        ),
        line("task", 4 * HOUR, action="created", task_id=file_, kind="send_file", due_at=at(DAY)),
        line(
            "task",
            5 * HOUR,
            action="created",
            task_id=auto,
            kind="call_back",
            auto=True,
            due_at=at(DAY),
        ),
        line("task", 6 * HOUR, action="done", task_id=file_, kind="send_file"),
    )
    assert path.promises == (
        Promise(ASKED + HOUR, ASKED + DAY, SELLER, ASKED + 2 * HOUR),
        Promise(ASKED + 2 * HOUR, ASKED + 2 * DAY, SELLER, ASKED + 3 * HOUR),
    )
    assert path.steps == ((ASKED + 4 * HOUR, ASKED + DAY), (ASKED + 5 * HOUR, ASKED + DAY))
    assert path.contacts == (ASKED + 6 * HOUR,)


def test_a_meeting_is_a_step_shows_interest_and_counts_as_contact_once_held() -> None:
    path = way(
        phone(timedelta(minutes=3)),
        line("scheduled", timedelta(minutes=5), follow_up_at=at(3 * DAY)),
        line("meeting", HOUR, action="scheduled", starts_at=at(DAY)),
        line(
            "meeting", 2 * HOUR, action="rescheduled", from_starts_at=at(DAY), starts_at=at(2 * DAY)
        ),
        line("meeting", 2 * DAY + HOUR, action="done", starts_at=at(2 * DAY)),
    )
    assert path.steps == ((ASKED + HOUR, ASKED + DAY), (ASKED + 2 * HOUR, ASKED + 2 * DAY))
    assert path.warm_at == ASKED + HOUR
    assert path.contacts == (ASKED + 2 * DAY,)
    # The time agreed before gave way to the meeting.
    assert path.promises == (
        Promise(ASKED + timedelta(minutes=5), ASKED + 3 * DAY, SELLER, ASKED + HOUR),
    )


def test_a_time_nobody_has_told_the_buyer_yet_is_only_a_plan() -> None:
    task = {"action": "created", "task_id": str(uuid4()), "kind": "call_back"}
    board = {"v": 2, "to_kind": "follow_up", "from_kind": "new", "source": "manual"}
    path = way(
        phone(HOUR, 0),  # nobody picked up
        line("scheduled", 2 * HOUR, follow_up_at=at(DAY)),
        line("task", 3 * HOUR, due_at=at(2 * DAY), **task),
        line("stage", 4 * HOUR, next_action_at=at(3 * DAY), **board),
        phone(5 * HOUR),
        line("scheduled", 6 * HOUR, follow_up_at=at(4 * DAY)),
    )
    assert path.steps == tuple(
        (ASKED + made * HOUR, ASKED + due * DAY) for made, due in ((2, 1), (3, 2), (4, 3))
    )
    assert path.promises == (Promise(ASKED + 6 * HOUR, ASKED + 4 * DAY, SELLER),)
    # What the buyer wrote counts as a word with them; a new enquiry doesn't.
    planned = line("scheduled", 2 * HOUR, follow_up_at=at(DAY))
    wrote = Beside(wrote={LEAD: [ASKED + HOUR]})
    assert len(way(planned, beside=wrote).promises) == 1
    mail = line("email", HOUR, None, direction="inbound")
    assert len(way(mail, planned).promises) == 1
    asked_again = line("repeat", HOUR, None, source="webhook")
    assert way(asked_again, planned).promises == ()


def test_who_had_the_lead_and_when() -> None:
    other = UUID(int=8)
    path = way(
        line("assigned", timedelta(0), None, to=str(SELLER)),
        line("reassigned", DAY, None, to=None),
        line("reassigned", 2 * DAY, None, to=str(other)),
        owner_person_id=other,
        assigned_at=ASKED + 2 * DAY,
    )
    assert path.owners == ((ASKED, SELLER), (ASKED + DAY, None), (ASKED + 2 * DAY, other))
    assert way(owner_person_id=None, assigned_at=None).owners == ((ASKED, None),)
    # Given out before the history said so.
    assert way(assigned_at=ASKED + HOUR).owners == ((ASKED + HOUR, SELLER),)


def test_whoever_calls_a_lead_nobody_was_given_has_it() -> None:
    owner, other = UUID(int=8), UUID(int=9)
    minutes = timedelta(minutes=1)
    call = {"via": "phone", "direction": "outgoing", "duration_seconds": 60}
    nobody: dict[str, Any] = {"owner_person_id": None, "assigned_at": None}
    path = way(line("call", 5 * minutes, owner, **call), **nobody)
    assert path.owners == ((ASKED, None), (ASKED + 5 * minutes, owner))
    # Until it is given to somebody.
    given = way(
        line("call", 5 * minutes, owner, **call),
        line("assigned", HOUR, None, to=str(other)),
        owner_person_id=other,
    )
    assert given.owners[-1] == (ASKED + HOUR, other)
    # Taken from its salesperson: only a call after that is somebody taking it up.
    taken = way(
        line("assigned", timedelta(0), None, to=str(SELLER)),
        phone(HOUR),
        line("reassigned", DAY, None, to=None),
        line("call", 2 * DAY, owner, **call),
        **nobody,
    )
    assert taken.owners == (
        (ASKED, SELLER),
        (ASKED + DAY, None),
        (ASKED + 2 * DAY, owner),
    )


def test_a_call_from_another_phone_that_nobody_picked_up_is_a_call() -> None:
    quiet = {"connected": False}
    tries = way(*(answer(n * DAY, **quiet) for n in (1, 2, 3)))
    assert tries.calls == tuple(Try(ASKED + n * DAY, SELLER, True, False) for n in (1, 2, 3))
    # Said of the call the phone sent, however late: one call, not two.
    minutes = timedelta(minutes=1)
    assert len(way(phone(HOUR, 0), answer(HOUR + 5 * minutes, **quiet)).calls) == 1
    assert len(way(phone(HOUR, 0), answer(6 * HOUR, **quiet)).calls) == 1
    # That call has its answer; the next one was made somewhere else.
    twice = way(phone(HOUR, 0), answer(HOUR + 5 * minutes, **quiet), answer(6 * HOUR, **quiet))
    assert [call.at for call in twice.calls] == [ASKED + HOUR, ASKED + 6 * HOUR]
    # They left the dialler before it rang: no call, whatever was tapped after it.
    dial = line("call", HOUR, simulated=False, duration_seconds=30)
    synced = Beside(synced={SELLER: ASKED + 2 * HOUR})
    assert way(dial, answer(HOUR + minutes, **quiet), beside=synced).calls == ()
    # The buyer's own missed call is not the one that was answered here.
    theirs = way(phone(HOUR, 0, direction="missed"), answer(2 * HOUR, **quiet))
    assert theirs.calls == (Try(ASKED + 2 * HOUR, SELLER, True, False),)


def test_a_call_the_phone_never_told_about_is_unknown_and_a_missing_one_never_placed() -> None:
    dial = {"simulated": False, "duration_seconds": 30}
    placed = ASKED + HOUR - timedelta(seconds=30)
    assert way(line("call", HOUR, **dial)).calls == (Try(placed, SELLER, True, None),)
    # Their phone's calls were read an hour later, and this one was not among them.
    synced = Beside(synced={SELLER: ASKED + 2 * HOUR})
    assert way(line("call", HOUR, **dial), beside=synced).calls == ()
    # They answered "We talked": placed, and it is their word that counts here.
    talked = way(line("call", HOUR, **dial), answer(HOUR + timedelta(minutes=3)), beside=synced)
    assert talked.calls == (Try(placed, SELLER, True, True),)


def test_the_phones_own_seconds_win_over_an_answer_given_for_a_later_call() -> None:
    minutes = timedelta(minutes=1)
    path = way(phone(HOUR, 0), phone(HOUR + 10 * minutes, 90), answer(HOUR + 12 * minutes))
    assert [call.answered for call in path.calls] == [False, True]
    # Nobody answered here, and still they talked: from another phone.
    spoke = way(phone(HOUR, 0), answer(HOUR + 12 * minutes))
    assert spoke.calls == (
        Try(ASKED + HOUR, SELLER, True, False),
        Try(ASKED + HOUR + 12 * minutes, SELLER, True, True),
    )
    # The phone could not tell; the salesperson says nobody picked up.
    unsure = way(
        phone(HOUR, 0, confirmation="not_confirmed"), answer(HOUR + minutes, connected=False)
    )
    assert [call.answered for call in unsure.calls] == [False]


def test_the_buyers_own_calls() -> None:
    path = way(
        phone(HOUR, 0, direction="missed"),
        phone(2 * HOUR, 0, direction="rejected"),
        phone(3 * HOUR, 0, direction="blocked"),
        phone(4 * HOUR, 45, direction="incoming"),
        line("repeat", 5 * HOUR, None, source="webhook"),
        line("repeat", 6 * HOUR, None, source="csv"),
    )
    assert path.from_buyer == tuple(ASKED + n * HOUR for n in (1, 2, 4, 5))
    assert path.calls == (Try(ASKED + 4 * HOUR, SELLER, False, True),)


def test_how_a_lead_ended() -> None:
    won = line("stage", DAY, v=2, to_kind="won", from_kind="interested", source="manual")
    paid = way(won, stage="won", beside=Beside(amounts={LEAD: 40_000}))
    assert (paid.result, paid.result_at, paid.amount) == ("paid", ASKED + DAY, 40_000)
    # An older lead whose stage has no time and no line of its own.
    old = way(stage="lost", outcome_reason="price", updated_at=ASKED + 3 * DAY)
    assert (old.result, old.result_at, old.lost_reason) == ("not_paid", ASKED + 3 * DAY, "price")
    assert old.valid and way(stage="lost", outcome_reason="not_a_lead").valid is False
    # Closed, then opened again: no result.
    again = way(
        won,
        line("stage", 2 * DAY, v=2, to_kind="follow_up", from_kind="won", source="manual"),
        stage="follow_up",
    )
    assert (again.result, again.result_at, again.amount) == ("open", None, None)


def test_a_new_list_of_stages_does_not_move_a_sale_to_today() -> None:
    won = line("stage", DAY, v=2, to_kind="won", from_kind="interested", source="manual")
    renamed = line("stage", 60 * DAY, v=2, to_kind="won", from_kind="won", source="stages")
    path = way(won, renamed, stage="won", stage_at=ASKED + 60 * DAY)
    assert (path.result, path.result_at, path.ended) == ("paid", ASKED + DAY, ())


def test_a_lead_that_was_closed_and_came_back_was_closed_in_between() -> None:
    lost = answer(DAY, v=2, to_kind="lost", from_kind="new", outcome_reason="not_interested")
    back = line(
        "repeat",
        50 * DAY,
        None,
        v=2,
        source="capture",
        asked_from="webhook",
        reopened=True,
        from_kind="lost",
        to_kind="new",
    )
    first = Ended(ASKED + DAY, ASKED + 50 * DAY, "not_paid", "not_interested")
    path = way(lost, back, stage="new", stage_at=ASKED + 50 * DAY)
    assert (path.result, path.result_at, path.ended) == ("open", None, (first,))
    assert path.from_buyer == (ASKED + 50 * DAY,)
    # And buys in the end; or its loss is corrected to a sale without coming back.
    won = line("stage", 60 * DAY, v=2, to_kind="won", from_kind="new", source="manual")
    bought = way(lost, back, won, stage="won", stage_at=ASKED + 60 * DAY)
    assert (bought.result, bought.result_at, bought.ended) == ("paid", ASKED + 60 * DAY, (first,))
    mended = line("stage", 2 * DAY, v=2, to_kind="won", from_kind="lost", source="manual")
    assert way(lost, mended, stage="won").ended == (
        Ended(ASKED + DAY, ASKED + 2 * DAY, "not_paid", "not_interested"),
    )


@pytest.mark.parametrize(
    ("known", "theirs"),
    [
        ({"asked_from": "webhook"}, True),
        ({"asked_from": "manual"}, False),
        ({"asked_from": "csv"}, False),
        # Lines from before the real source had a place of its own.
        ({"source_label": "Website · main form"}, True),
        ({"source_label": "Meta lead form"}, True),
        ({"source_label": "Added by hand"}, False),
        ({"source_label": "File: october.csv"}, False),
        ({"source_label": "Sheet: Fair"}, False),
    ],
)
def test_a_lost_lead_typed_in_again_is_not_the_buyer_asking(
    known: dict[str, Any], theirs: bool
) -> None:
    moved = {"v": 2, "from_kind": "lost", "to_kind": "new", "reopened": True}
    path = way(line("repeat", DAY, None, source="capture", **moved, **known))
    assert path.from_buyer == ((ASKED + DAY,) if theirs else ())


def test_an_old_customer_who_asks_again_starts_a_way_of_its_own() -> None:
    came = line("captured", timedelta(0), None, source="csv", **{"import": True})
    bought = line(
        "stage", timedelta(minutes=2), v=2, to_kind="won", from_kind="new", source="import"
    )
    asks = line(
        "repeat",
        90 * DAY,
        None,
        source="webhook",
        source_label="Website · main form",
        to_inbound=True,
    )
    old: dict[str, Any] = {
        "source": "csv",
        "stage": "won",
        "stage_at": ASKED,
        "updated_at": ASKED + 90 * DAY,
    }
    beside = Beside(amounts={LEAD: 40_000})
    path = way(
        came,
        bought,
        phone(DAY),
        line("message", 2 * DAY),
        asks,
        phone(91 * DAY),
        beside=beside,
        **old,
    )
    assert (path.arrived_at, path.filed_at) == (ASKED + 90 * DAY, ASKED + 90 * DAY)
    assert (path.source, path.came) == ("Website", "itself")
    assert (path.result, path.result_at, path.amount) == ("open", None, None)
    assert [call.at for call in path.calls] == [ASKED + 91 * DAY]
    assert path.contacts == () and path.from_buyer == (ASKED + 90 * DAY,)
    # And buys again.
    again = way(
        came,
        bought,
        asks,
        line("stage", 95 * DAY, v=2, to_kind="won", from_kind="follow_up", source="manual"),
        beside=beside,
        **{**old, "stage_at": ASKED + 95 * DAY},
    )
    assert (again.result, again.result_at, again.amount) == ("paid", ASKED + 95 * DAY, 40_000)


def test_a_lead_its_own_file_closed_tells_nothing() -> None:
    came = line("captured", timedelta(0), None, source="csv", **{"import": True})
    closing = line(
        "stage", timedelta(minutes=2), v=2, to_kind="won", from_kind="new", source="import"
    )
    path, _ = tell(lead(source="csv", stage="won"), [came, closing], Beside())
    assert path is None


@pytest.mark.parametrize(
    ("source", "label", "file_name", "shown"),
    [
        ("meta", "Ad seven", None, "Meta ads"),
        ("webhook", "Website · main form", None, "Website"),
        ("webhook", "WhatsApp · our number", None, "WhatsApp"),
        ("webhook", "Instagram · our page", None, "Instagram"),
        ("webhook", "A partner", None, "A partner"),
        ("webhook", None, None, "Website"),
        ("csv", "File: october.csv", None, "october.csv"),
        ("csv", "File: october.csv", "October  list", "October list"),
        ("csv", None, None, "File upload"),
        ("sheet", "Sheet: Fair", None, "Fair"),
        ("manual", None, None, "Added by hand"),
    ],
)
def test_one_name_for_each_real_source(
    source: str, label: str | None, file_name: str | None, shown: str
) -> None:
    assert source_name(source, label, file_name) == shown
