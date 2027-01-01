"""Owner bug #81: one aggregate, calendar boundaries and the feed's access fences."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine
from sqlalchemy import event as sql_event

from ac_platform.lead_desk.activity_summary import summarize
from ac_platform.lead_desk.call_evidence import EVIDENCE, MANUAL, OUTCOME
from ac_platform.lead_desk.call_marks import NOT_PLACED
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.journey.transitions import UNDONE_RESULT
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadEvent
from ac_platform.lead_desk.store import (
    PHONES_KEY,
    PRIVATE_CALL,
    TIMED_CALL,
    LeadDesk,
    Viewer,
    call_answered,
    call_out,
)
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, world

NOW = datetime(2026, 10, 28, 12, tzinfo=UTC)
# In a made-up marker: the id of the call it stands beside.
THIS = "this call"


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def test_summary_counts_boundaries_and_actor_not_lead_owner(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = UUID(await here.add("Fictional Summary", "98760 81001"))
            actor = here.seller.person_id
            current_start = datetime(2026, 9, 28, 18, 30, tzinfo=UTC)
            prior_start = datetime(2026, 8, 29, 18, 30, tzinfo=UTC)
            async with here.setup.sessions() as db, db.begin():

                def event(kind: str, at: datetime = NOW, **data: Any) -> None:
                    db.add(
                        LeadEvent(
                            id=uuid4(),
                            tenant_id=here.tenant_id,
                            lead_id=lead,
                            kind=kind,
                            actor_person_id=actor,
                            data=data,
                            created_at=at,
                        )
                    )

                event("call", connected=True)
                event("call", duration_seconds=23)
                event("call", connected=False)
                event("note", current_start)
                event("note", current_start - timedelta(microseconds=1))
                event("stage", prior_start)
                event("stage", prior_start - timedelta(microseconds=1))
                event("call", NOW + timedelta(microseconds=1))
                event("message")
                event("meeting")
                event("result")
                event("captured")
                event("stage", source="template")
                await db.flush()
                desk = LeadDesk(
                    db,
                    Viewer(here.setup.state.person_id, here.tenant_id, "admin", "Fictional Admin"),
                    now=NOW,
                )
                queries: list[str] = []

                def record(_conn: Any, _cursor: Any, statement: str, *_args: Any) -> None:
                    queries.append(statement)

                sql_event.listen(here.setup.engine.sync_engine, "before_cursor_execute", record)
                try:
                    summary = await summarize(desk, team=True)
                finally:
                    sql_event.remove(here.setup.engine.sync_engine, "before_cursor_execute", record)
                # One grouped event read, one people directory read, two checks whether every lead
                # here is a test (a sandbox organisation, or one made as a test company; owner,
                # 17 Nov 2026), and one look at when each phone last sent its call history.
                assert len(queries) == 5
                assert sum("GROUP BY" in query for query in queries) == 1
                assert summary.current.model_dump() == dict(
                    calls=3, conversations=2, notes=1, moves=0, work=7
                )
                assert summary.previous.model_dump() == dict(
                    calls=0, conversations=0, notes=1, moves=1, work=2
                )
                seller = next(p for p in summary.people if p.id == actor)
                assert seller.current == summary.current
                assert seller.daily[30].notes == 1
                assert seller.daily[29].notes == 1
                assert seller.daily[0].moves == 1
                assert seller.daily[-1].calls == 3
                assert len(seller.daily) == 60
                # Admin's totals stay zero even though they created/own other leads.
                admin = next(p for p in summary.people if p.id == here.setup.state.person_id)
                assert admin.current.work == 0
                assert summary.timezone == "Asia/Kolkata"
                assert summary.start.isoformat() == "2026-09-29"
                assert summary.prior.isoformat() == "2026-08-30"

    run(exercise())


def test_summary_matches_feed_privacy_undo_attachments_and_permissions(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = UUID(await here.add("Fictional Private", "98760 81002"))
            other_lead = UUID(await here.add("Fictional Hidden Desk", "98760 81003"))
            outsider = await seed(here.setup.engine, role="member")
            seller_id, admin_id = here.seller.person_id, here.setup.state.person_id
            async with here.setup.sessions() as db, db.begin():

                def event(kind: str, actor: UUID | None = seller_id, **data: Any) -> UUID:
                    key = uuid4()
                    db.add(
                        LeadEvent(
                            id=key,
                            tenant_id=here.tenant_id,
                            lead_id=lead,
                            kind=kind,
                            actor_person_id=actor,
                            data=data,
                            created_at=NOW - timedelta(hours=1),
                        )
                    )
                    return key

                private = event("call", via="phone", connected=True)
                public = event("call", via="phone", duration_seconds=12)
                event("call", for_call=str(public), recording=True)
                # An orphan recording remains one call.
                event("call", for_call=str(uuid4()))
                undone = event("note")
                event("note", actor=admin_id)
                event("message", actor=None)
                for index, (key, value) in enumerate(
                    ((private, True), (public, True), (public, False))
                ):
                    db.add(
                        LeadEvent(
                            id=uuid4(),
                            tenant_id=here.tenant_id,
                            lead_id=lead,
                            kind="edited",
                            actor_person_id=seller_id,
                            data={PRIVATE_CALL: str(key), "private": value},
                            created_at=NOW + timedelta(minutes=index + 1),
                        )
                    )
                event("edited", undo_of=str(undone))
                # Someone else's lead is unreadable to the seller, even with their actor id.
                from ac_platform.lead_desk.models import Lead

                hidden = await db.get(Lead, other_lead)
                assert hidden is not None
                hidden.owner_person_id = admin_id
                db.add(
                    LeadEvent(
                        id=uuid4(),
                        tenant_id=here.tenant_id,
                        lead_id=other_lead,
                        kind="note",
                        actor_person_id=seller_id,
                        data={},
                        created_at=NOW,
                    )
                )
                await db.flush()
                for viewer, team in (
                    (Viewer(admin_id, here.tenant_id, "admin", "Fictional Admin"), True),
                    (Viewer(seller_id, here.tenant_id, "member", "Fictional Seller"), False),
                    (Viewer(admin_id, here.tenant_id, "viewer", "Fictional Viewer"), True),
                ):
                    desk = LeadDesk(db, viewer, now=NOW)
                    summary = await summarize(desk, team=team)
                    feed = await desk.activity(day="recent", team=team)
                    visible = [item for item in feed.items if item.event.kind != "captured"]
                    assert summary.current.work == len(visible)
                    assert summary.current.calls == sum(
                        item.event.kind == "call" for item in visible
                    )
                    assert summary.current.calls == (3 if viewer.person_id == seller_id else 2)
                admin_desk = LeadDesk(
                    db, Viewer(admin_id, here.tenant_id, "admin", "Fictional Admin"), now=NOW
                )
                assert (await summarize(admin_desk, team=True)).current.notes == 2
                assert (await summarize(admin_desk, team=True, person=seller_id)).current.notes == 1
                mine = LeadDesk(
                    db, Viewer(seller_id, here.tenant_id, "member", "Fictional Seller"), now=NOW
                )
                assert (await summarize(mine)).current.notes == 0
                for options in ({"team": True}, {"person": admin_id}):
                    with pytest.raises(DeskError) as denied:
                        await summarize(mine, **options)
                    assert denied.value.status == 403
                empty = await summarize(
                    LeadDesk(
                        db,
                        Viewer(
                            outsider.person_id, outsider.tenant_id, "admin", "Fictional Outsider"
                        ),
                        now=NOW,
                    ),
                    team=True,
                )
                assert empty.current.work == empty.previous.work == 0
                assert all(p.current.work == 0 for p in empty.people)

    run(exercise())


def test_a_recordings_own_call_is_found_by_its_id(postgres_harness: Any, tmp_path: Path) -> None:
    """The team's phones and Home read a quarter of calls with this: a recording's call is
    one look at the index, never a read of the whole history for each recording."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = UUID(await here.add("Fictional Recording", "98760 81009"))
            async with here.setup.sessions() as db, db.begin():

                def call(**data: Any) -> UUID:
                    key = uuid4()
                    db.add(
                        LeadEvent(
                            id=key,
                            tenant_id=here.tenant_id,
                            lead_id=lead,
                            kind="call",
                            actor_person_id=here.seller.person_id,
                            data=data,
                            created_at=NOW - timedelta(hours=1),
                        )
                    )
                    return key

                placed = call(via="phone", duration_seconds=12)
                call(for_call=str(placed), recording=True)  # the same call, not a second one
                alone = {call(for_call=str(uuid4())), call(for_call="not an id"), call(for_call="")}
                await db.flush()
                queries: list[str] = []

                def record(_conn: Any, _cursor: Any, statement: str, *_args: Any) -> None:
                    queries.append(statement)

                viewer = Viewer(
                    here.setup.state.person_id, here.tenant_id, "admin", "Fictional Admin"
                )
                sql_event.listen(here.setup.engine.sync_engine, "before_cursor_execute", record)
                try:
                    rows = await LeadDesk(db, viewer, now=NOW)._call_rows(
                        NOW - timedelta(days=90), NOW, team=True
                    )
                finally:
                    sql_event.remove(here.setup.engine.sync_engine, "before_cursor_execute", record)
                assert {row.event_id for row in rows} == {placed, *alone}
                looked = [query for query in queries if "activity_parent" in query]
                assert looked
                assert not any("CAST(activity_parent.id" in query for query in looked)

    run(exercise())


def test_summary_api_contract_and_query_guards(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            response = await here.client.get(f"{BASE}/activity/summary?days=30&team=true")
            assert response.status_code == 200, response.text
            body = response.json()
            assert body["schema"] == "lead-desk/1" and body["days"] == 30
            assert body["timezone"] == "Asia/Kolkata"
            assert (
                body["current"]
                == body["previous"]
                == dict(calls=0, conversations=0, notes=0, moves=0, work=0)
            )
            assert len(body["people"]) == 2
            assert len(body["people"][0]["daily"]) == 60
            assert "no-store" in response.headers["cache-control"]
            assert "next_before" not in body
            for query in ("days=0", "days=91", "days=no", "before=2026-01-01", "person=no"):
                assert (
                    await here.client.get(f"{BASE}/activity/summary?{query}")
                ).status_code == 422
            here.as_seller()
            assert (await here.client.get(f"{BASE}/activity/summary?team=true")).status_code == 403
            assert (
                await here.client.get(
                    f"{BASE}/activity/summary?person={here.setup.state.person_id}"
                )
            ).status_code == 403
            assert (await here.client.get(f"{BASE}/activity/summary")).status_code == 200
            here.client.cookies.clear()
            assert (await here.client.get(f"{BASE}/activity/summary")).status_code == 401

    run(exercise())


def test_summary_counts_calls_out_as_seat_use_does(postgres_harness: Any, tmp_path: Path) -> None:
    """ux-audit N8 (8 Nov 2026): one fictional seller had 346 calls in Analytics beside 316 in
    Seat use (Performance's Attempted); the 30 were his phone's calls in, missed and
    rejected. Both now count the calls he made."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = UUID(await here.add("Fictional Directions", "98760 81004"))
            seller = here.seller.person_id
            async with here.setup.sessions() as db, db.begin():
                for data in (
                    {"via": "phone", "duration_seconds": 30},
                    {"via": "phone", "direction": "incoming", "duration_seconds": 40},
                    {"via": "phone", "direction": "missed"},
                    {"via": "phone", "direction": "rejected"},
                ):
                    db.add(
                        LeadEvent(
                            id=uuid4(),
                            tenant_id=here.tenant_id,
                            lead_id=lead,
                            kind="call",
                            actor_person_id=seller,
                            data=data,
                            created_at=NOW - timedelta(hours=1),
                        )
                    )
                await db.flush()
                admin = Viewer(
                    here.setup.state.person_id, here.tenant_id, "admin", "Fictional Admin"
                )
                desk = LeadDesk(db, admin, now=NOW)
                summary = await summarize(desk, team=True)
                effort = await desk.effort(30)
            mine = next(p for p in summary.people if p.id == seller)
            seat = next(s for s in effort.sellers if s.person_id == seller)
            assert (mine.current.calls, mine.current.conversations) == (1, 1)
            assert seat.inbound.attempted + seat.cold.attempted == mine.current.calls
            # Growth's Calls by day draws these daily rows beside its Calls attempted tile
            # (Redmi QA on production, 13 Nov 2026: the bars said 9 where the tile said 7).
            assert sum(day.calls for day in mine.daily) == mine.current.calls

    run(exercise())


def test_open_and_late_numbers_leave_out_archived_and_binned_leads(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """Live check of v1.167.0 (19 Dec 2026): Home said 22 overdue follow-ups and its list
    showed 20; the other two were archived leads whose follow-up time had passed."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            on_list, archived, binned = [
                UUID(await here.add(f"Fictional Late {n}", f"98760 8101{n}")) for n in range(3)
            ]
            seller = here.seller.person_id
            async with here.setup.sessions() as db, db.begin():
                for key in (on_list, archived, binned):
                    lead = await db.get_one(Lead, key)
                    lead.owner_person_id = seller
                    lead.pipeline = None
                    lead.stage = "new"
                    lead.next_action_at = NOW - timedelta(hours=2)
                await db.flush()
                admin = Viewer(
                    here.setup.state.person_id, here.tenant_id, "admin", "Fictional Admin"
                )

                async def numbers() -> tuple[int, int, int]:
                    side = (await LeadDesk(db, admin, now=NOW).effort(1)).inbound
                    return side.late, side.eligible, side.backlog

                before = await numbers()
                (await db.get_one(Lead, archived)).archived_at = NOW - timedelta(hours=1)
                (await db.get_one(Lead, binned)).binned_at = NOW - timedelta(hours=1)
                await db.flush()
                after = await numbers()
            assert before[0] == 3
            assert after == tuple(number - 2 for number in before)

    run(exercise())


def test_connected_is_the_same_number_as_on_home(postgres_harness: Any, tmp_path: Path) -> None:
    """Analytics counts a connected call by the rule Home and Calls use (store.call_answered):
    each made-up call here is read by both."""

    out = {"via": "phone", "direction": "outgoing"}
    unsure = {**out, "confirmation": "not_confirmed", "duration_seconds": 0, "connected": None}
    log = {"confirmation": "call_log", "duration_seconds": 22, "connected": True}
    calls: tuple[tuple[bool, dict[str, Any], dict[str, Any] | None], ...] = (
        # Away in the phone's dialler for 40 seconds: nobody said they talked.
        (False, {"estimated": True, "simulated": False, "duration_seconds": 40}, None),
        (False, {"simulated": False, "duration_seconds": 55}, None),
        # The phone's call log timed that dial later: 50 seconds of talk, or none.
        (
            True,
            {"estimated": True, "duration_seconds": 70},
            {TIMED_CALL: THIS, "duration_seconds": 50},
        ),
        (
            False,
            {"estimated": True, "duration_seconds": 30},
            {TIMED_CALL: THIS, "duration_seconds": 0},
        ),
        # Logged by the phone itself, with and without talk.
        (True, {**out, "duration_seconds": 30}, None),
        (False, {**out, "duration_seconds": 0, "connected": False}, None),
        # A recording: a talk, or one the AI heard as nobody there.
        (True, {"via": "dialler_recording", "connected": True, "duration_seconds": 20}, None),
        (True, {"simulated": False, "submission_id": str(uuid4())}, None),
        (False, {**out, "duration_seconds": 12}, {OUTCOME: THIS, "connected": False}),
        # Not in the call history at first: it came later, or the seller said so.
        (True, unsure, {EVIDENCE: THIS, **log}),
        (True, unsure, {MANUAL: THIS, "connected": True}),
        (False, unsure, {MANUAL: THIS, "connected": False}),
    )
    dial = {"estimated": True, "simulated": False, "duration_seconds": 12}
    # Dials the seller's phone has nothing of, though it read its call history after them:
    # backed out of the dialler, so no call at all. Below, the ones that still count.
    never: tuple[tuple[dict[str, Any], dict[str, Any] | None], ...] = (
        (dial, None),
        ({"simulated": False, "duration_seconds": 9}, None),
        # Asked about later: still not in the call history.
        (dial, {EVIDENCE: THIS, "confirmation": "not_confirmed", "connected": None}),
        # Their seller said so, on a phone whose call history can't.
        (
            {**out, "duration_seconds": 5},
            {PRIVATE_CALL: THIS, "private": True, "reason": NOT_PLACED},
        ),
    )

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = UUID(await here.add("Fictional Connected", "98760 81006"))
            seller = here.seller.person_id

            def event(kind: str, data: dict[str, Any], minutes: int) -> LeadEvent:
                return LeadEvent(
                    id=uuid4(),
                    tenant_id=here.tenant_id,
                    lead_id=lead,
                    kind=kind,
                    actor_person_id=seller,
                    data=data,
                    created_at=NOW - timedelta(minutes=minutes),
                )

            async with here.setup.sessions() as db, db.begin():
                expected = {}
                for n, (connected, data, beside) in enumerate(calls):
                    call = event("call", data, 600 - n * 20)
                    db.add(call)
                    expected[call.id] = connected
                    if beside is not None:
                        marker = {k: str(call.id) if v == THIS else v for k, v in beside.items()}
                        db.add(event("edited", marker, 600 - n * 20 - 5))
                for n, (data, beside) in enumerate(never):
                    call = event("call", data, 1000 - n * 50)
                    db.add(call)
                    if beside is not None:
                        marker = {k: str(call.id) if v == THIS else v for k, v in beside.items()}
                        db.add(event("edited", marker, 1000 - n * 50 - 5))
                # Answered "We talked" right after: that dial counts, as on Home.
                spoken = event("call", dial, 800)
                db.add_all((spoken, event("result", {"connected": True}, 795)))
                expected[spoken.id] = False
                # The same answer taken back says nothing: that dial was never placed.
                undone = event("result", {"connected": True}, 745)
                db.add_all((event("call", dial, 750), undone))
                db.add(event("edited", {UNDONE_RESULT: str(undone.id)}, 744))
                # The phone's last look, before the calls above: those dials still count.
                read_at = (NOW - timedelta(minutes=620)).isoformat()
                settings = await db.get(LeadDeskSettings, here.tenant_id)
                phones = {PHONES_KEY: {str(seller): {"synced_at": read_at}}}
                if settings is None:
                    db.add(
                        LeadDeskSettings(
                            tenant_id=here.tenant_id, revision=1, config=phones, updated_at=NOW
                        )
                    )
                else:
                    settings.config = {**settings.config, **phones}
                await db.flush()
                desk = LeadDesk(
                    db, Viewer(seller, here.tenant_id, "member", "Fictional Seller"), now=NOW
                )
                rows = await desk._call_rows(NOW - timedelta(days=1), NOW)
                home = {row.event_id: call_answered(row.data) for row in rows if call_out(row.data)}
                assert home == expected
                mine = (await summarize(desk)).current
                assert (mine.calls, mine.conversations) == (len(home), sum(home.values()))
                # The seller's answer "We talked" alone connects no call and adds none.
                db.add(event("result", {"connected": True, "outcome": "interested"}, 30))
                # The team page and the daily report say the same for this seller.
                manager = Viewer(
                    here.setup.state.person_id, here.tenant_id, "admin", "Fictional Admin"
                )
                team = LeadDesk(db, manager, now=NOW)
                shown = {rep.person_id: rep for rep in (await team.team()).reps}[seller]
                everywhere = (len(home), sum(home.values()))
                assert (shown.calls_today, shown.connected_today) == everywhere
                day = NOW.date()
                report = await team.call_report(day - timedelta(days=1), day)
                row = next(item for item in report.sellers if item.person_id == seller)
                assert (row.calls, row.connected) == everywhere

    run(exercise())
