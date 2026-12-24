"""A month that is over, on PostgreSQL: its calls and moves are read from end to end, each
number opens exactly the leads it counts, and a lead that was interested or had its demo long
ago stays in its stage's list and count however quiet it has been since."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, time, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, update

from ac_platform.lead_desk import months, store
from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.models import Lead, LeadEvent
from ac_platform.lead_desk.store import PRIVATE_CALL
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def test_a_past_month_and_its_lists(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            today = datetime.now(IST).date()
            # Two months back: past the 30 days after which a quiet lead is out of the way.
            month = months.before(months.before(today))
            of = month.strftime("%Y-%m")
            _, last = months.window(month, today)
            inside = datetime.combine(month + timedelta(days=9), time(12), tzinfo=IST).astimezone(
                UTC
            )
            # The last minute of the month and the first of the next, India time.
            edge = datetime.combine(last, time(23, 59), tzinfo=IST).astimezone(UTC)
            outside = edge + timedelta(minutes=2)
            keen, shown, sold, talking, later = [
                UUID(await here.add(f"Fictional Month {n}", f"98760 6805{n}")) for n in range(1, 6)
            ]
            journey = (await here.client.get(f"{BASE}/journey")).json()["stages"]
            step = {stage["kind"]: stage["key"] for stage in reversed(journey)}
            demo = next((s for s in journey if s["milestone"] == "appointment_done"), None)
            assert demo is not None

            def moved(lead: UUID, at: datetime, stage: str, to: str, came: str) -> LeadEvent:
                return LeadEvent(
                    id=uuid4(),
                    tenant_id=here.tenant_id,
                    lead_id=lead,
                    kind="stage",
                    actor_person_id=here.seller.person_id,
                    data={"stage": stage, "step": to, "from_stage": came, "from_step": step[came]},
                    created_at=at,
                )

            async with here.setup.sessions() as db, db.begin():
                for lead, stage, to in (
                    (keen, "interested", step["interested"]),
                    (shown, "interested", demo["key"]),
                    (sold, "won", step["won"]),
                    (talking, "follow_up", step["follow_up"]),
                    (later, "interested", step["interested"]),
                ):
                    await db.execute(
                        update(Lead)
                        .where(Lead.id == lead)
                        .values(
                            stage=stage,
                            step=to,
                            next_action_at=None,
                            created_at=inside,
                            received_at=inside,
                            stage_at=inside,
                            assigned_at=inside,
                            last_contact_at=inside,
                            first_contact_at=inside,
                        )
                    )
                db.add_all(
                    [
                        moved(keen, inside, "interested", step["interested"], "new"),
                        moved(shown, edge, "interested", demo["key"], "interested"),
                        moved(sold, inside, "won", step["won"], "interested"),
                        moved(later, outside, "interested", step["interested"], "new"),
                        LeadEvent(
                            id=uuid4(),
                            tenant_id=here.tenant_id,
                            lead_id=keen,
                            kind="call",
                            actor_person_id=here.seller.person_id,
                            data={"via": "phone", "direction": "outgoing", "duration_seconds": 40},
                            created_at=inside,
                        ),
                    ]
                )

            async def read(path: str, **query: str) -> dict[str, Any]:
                answer = await here.client.get(f"{BASE}{path}", params=query)
                assert answer.status_code == 200, answer.text
                body: dict[str, Any] = answer.json()
                return body

            here.as_admin()
            seen = await read("/performance/months")
            first = {row["month"]: row for row in seen["months"]}
            assert seen["months"][0]["month"] == today.replace(day=1).isoformat()
            assert (first[month.isoformat()]["leads"], first[month.isoformat()]["calls"]) == (5, 1)

            whole = await read("/performance/sellers", of=of)
            assert whole["days"] == (last - month).days + 1
            assert whole["held_label"] == demo["label"]
            hot = whole["inbound"]
            assert (hot["attempted"], hot["connected"]) == (1, 1)
            assert (hot["interested"], hot["held"], hot["won"]) == (1, 1, 1)
            # The day's own first call, never one of a lead that came in later.
            assert hot["first_call_minutes"] == 0

            # Each number opens exactly its leads, for the team and for the one who moved them.
            days = {"moved_from": month.isoformat(), "moved_to": last.isoformat()}
            for scope in ({"scope": "team"}, {"scope": "team", "owner": here.seller.person_id}):
                for what, lead in (("interested", keen), ("held", shown), ("won", sold)):
                    page = await read(
                        "/leads", **{k: str(v) for k, v in scope.items()}, moved=what, **days
                    )
                    assert [row["lead_id"] for row in page["leads"]] == [str(lead)], what
                    assert page["total"] == 1
            assert (await here.client.get(f"{BASE}/leads?moved=won")).status_code == 422
            for bad in ("2026-13", "october", "2999-01"):
                refused = await here.client.get(f"{BASE}/performance/sellers?of={bad}")
                assert refused.status_code == 422, bad

            report = await read("/reports/performance", of=of)
            assert (report["start"], report["end"]) == (month.isoformat(), last.isoformat())
            assert (report["current"]["calls"], report["current"]["new_leads"]) == (1, 5)
            assert report["previous"]["new_leads"] == 0
            assert len(report["daily"]) == whole["days"]
            assert sum(day["interested"] for day in report["daily"]) == 1

            # Quiet for two months: the leads in talks are out of the way on the lists that
            # leave them out; those that were interested or had the demo are not.
            page = await read("/leads", scope="team", view="all", side="inbound", fresh="1")
            assert {row["lead_id"] for row in page["leads"]} >= {str(keen), str(shown), str(later)}
            assert str(talking) not in {row["lead_id"] for row in page["leads"]}
            assert page["step_counts"][demo["key"]] == 1
            came = {"since": month.isoformat(), "until": last.isoformat()}
            asked = await read("/leads", scope="team", view="all", fresh="1", **came)
            assert asked["total"] == sum(asked["step_counts"].values()) == 5
            demos = await read(
                "/leads", scope="team", view="all", side="inbound", fresh="1", step=demo["key"]
            )
            assert [row["lead_id"] for row in demos["leads"]] == [str(shown)]
            tab = await read("/leads", scope="team", view="interested", side="inbound", fresh="1")
            assert tab["total"] == tab["view_counts"]["interested"] == 3
            assert page["view_counts"]["all"] == page["total"]

    run(exercise())


def test_every_moved_number_is_as_long_as_its_list(postgres_harness: Any, tmp_path: Path) -> None:
    """An archived lead, one in the Bin and an old one filed as history: each is in both the
    number and the list it opens, or in neither."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            now = datetime.now(UTC)
            today = now.astimezone(IST).date().isoformat()
            plain, archived, binned, old, cold = [
                UUID(await here.add(f"Fictional Moved {n}", f"98760 6815{n}")) for n in range(1, 6)
            ]
            mover = here.seller.person_id
            async with here.setup.sessions() as db, db.begin():
                for lead, values in (
                    (archived, {"archived_at": now}),
                    (binned, {"binned_at": now}),
                    (old, {"pipeline": "history"}),
                    (cold, {"pipeline": "cold"}),
                ):
                    await db.execute(update(Lead).where(Lead.id == lead).values(**values))
                for stage in ("interested", "won"):
                    for lead in (plain, archived, binned, old, cold):
                        db.add(
                            LeadEvent(
                                id=uuid4(),
                                tenant_id=here.tenant_id,
                                lead_id=lead,
                                kind="stage",
                                actor_person_id=None if lead == old else mover,
                                data={"stage": stage, "from_stage": "new"},
                                created_at=now,
                            )
                        )
            here.as_admin()

            async def read(path: str, **query: str) -> dict[str, Any]:
                answer = await here.client.get(f"{BASE}{path}", params=query)
                assert answer.status_code == 200, answer.text
                body: dict[str, Any] = answer.json()
                return body

            effort = await read("/performance/sellers", days="1")
            report = await read("/reports/performance", days="1")
            for what in ("interested", "won"):
                ask = {"scope": "team", "moved": what, "moved_from": today, "moved_to": today}
                whole = await read("/leads", view="all", **ask)
                assert report["current"][what] == whole["total"] == 3, what
                for side, leads in (("inbound", {plain, archived}), ("cold", {cold})):
                    page = await read("/leads", view="all", side=side, **ask)
                    assert {UUID(row["lead_id"]) for row in page["leads"]} == leads, (what, side)
                    assert effort[side][what] == page["total"], (what, side)

    run(exercise())


def test_a_months_calls_are_as_many_as_their_number(postgres_harness: Any, tmp_path: Path) -> None:
    """The calls a month's Growth counts are the ones its list holds, page after page: a call
    in, a missed one, one made private, one on a test lead and the days beside the month are
    in neither."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            today = datetime.now(IST).date()
            month = months.before(months.before(today))
            of = month.strftime("%Y-%m")
            _, last = months.window(month, today)
            begin = datetime.combine(month, time.min, tzinfo=IST).astimezone(UTC)
            end = datetime.combine(last, time(23, 59, 59), tzinfo=IST).astimezone(UTC)
            busy = begin + timedelta(days=9, hours=6)
            lead, trial = [
                UUID(await here.add(f"Fictional Calls {n}", f"98760 6825{n}")) for n in (1, 2)
            ]
            talked = {"via": "phone", "direction": "outgoing", "duration_seconds": 40}
            rang = {"via": "phone", "direction": "outgoing", "duration_seconds": 0}
            other = here.setup.state.person_id

            def call(at: datetime, data: dict[str, Any], of_lead: UUID = lead, by: Any = None):
                return LeadEvent(
                    id=uuid4(),
                    tenant_id=here.tenant_id,
                    lead_id=of_lead,
                    kind="call",
                    actor_person_id=by or here.seller.person_id,
                    data=dict(data),
                    created_at=at,
                )

            # Four at one moment: they stay on one page.
            made = [
                *(call(busy + timedelta(minutes=n), talked if n % 3 else rang) for n in range(9)),
                *(call(busy, talked) for _ in range(3)),
                call(begin, talked),
                call(end, rang),
                call(busy, talked, by=other),
            ]
            hidden = call(busy + timedelta(hours=1), talked)
            left_out = [
                hidden,
                call(begin - timedelta(seconds=1), talked),
                call(end + timedelta(seconds=1), talked),
                call(busy, {**talked, "direction": "incoming"}),
                call(busy, {"via": "phone", "direction": "missed"}),
                call(busy, talked, of_lead=trial),
            ]
            marker = LeadEvent(
                id=uuid4(),
                tenant_id=here.tenant_id,
                lead_id=lead,
                kind="edited",
                actor_person_id=here.seller.person_id,
                data={PRIVATE_CALL: str(hidden.id), "private": True},
                created_at=busy + timedelta(hours=2),
            )
            async with here.setup.sessions() as db, db.begin():
                await db.execute(update(Lead).where(Lead.id == trial).values(test_data=True))
                db.add_all([*made, *left_out, marker])

            async def listed(**query: str) -> list[UUID]:
                found: list[UUID] = []
                before: dict[str, str] = {}
                for _ in range(20):
                    answer = await here.client.get(
                        f"{BASE}/activity", params={"kind": "call", "of": of, **query, **before}
                    )
                    assert answer.status_code == 200, answer.text
                    page = answer.json()
                    # Growth has the month's numbers: no page counts them again.
                    assert page["counts"] == {}
                    assert page["last_call_at"] is None
                    found += [UUID(item["event_id"]) for item in page["items"]]
                    if page["next_before"] is None:
                        return found
                    before = {"before": page["next_before"]}
                raise AssertionError("no last page")

            async def number(who: UUID | None = None) -> tuple[int, int]:
                answer = await here.client.get(f"{BASE}/performance/sellers", params={"of": of})
                assert answer.status_code == 200, answer.text
                seen = answer.json()
                sides = (
                    [seen["inbound"], seen["cold"]]
                    if who is None
                    else [
                        seat[side]
                        for seat in seen["sellers"]
                        if seat["person_id"] == str(who)
                        for side in ("inbound", "cold")
                    ]
                )
                return (
                    sum(side["attempted"] for side in sides),
                    sum(side["connected"] for side in sides),
                )

            mine = [one for one in made if one.actor_person_id == here.seller.person_id]
            connected = [one for one in made if one.data["duration_seconds"]]
            monkeypatch = pytest.MonkeyPatch()
            # Pages of four, read three at a time: the ends of both fall between the calls.
            monkeypatch.setattr(store, "WORK_PAGE", 4)
            monkeypatch.setattr(months, "READ", 3)
            try:
                here.as_admin()
                every, answered = (
                    await listed(team="1"),
                    await listed(team="1", outcome="connected"),
                )
                assert sorted(every) == sorted(one.id for one in made)
                assert sorted(answered) == sorted(one.id for one in connected)
                assert await number() == (len(every), len(answered))
                theirs = await listed(person=str(here.seller.person_id))
                assert sorted(theirs) == sorted(one.id for one in mine)
                assert (await number(here.seller.person_id))[0] == len(theirs)

                here.as_seller()
                own = await listed()
                assert sorted(own) == sorted(one.id for one in mine)
                assert await number() == (len(own), len(await listed(outcome="connected")))
                refused = {"of": of, "kind": "call", "team": "1"}
                answer = await here.client.get(f"{BASE}/activity", params=refused)
                assert answer.status_code == 403
                for bad in (
                    {"of": of},
                    {"kind": "call", "of": "2026-13"},
                    {"kind": "call", "of": "2999-01"},
                    {"kind": "call", "outcome": "connected"},
                ):
                    answer = await here.client.get(f"{BASE}/activity", params=bad)
                    assert answer.status_code == 422, bad
            finally:
                monkeypatch.undo()

    run(exercise())


def test_a_days_numbers_and_the_lists_they_open_agree(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """Today's calls opened from a number leave out a test lead's, as the number does; the
    team's leads still new are counted from their own list, which has one with no seller."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            ours, trial, nobodys = [
                UUID(await here.add(f"Fictional Same {n}", f"98760 6835{n}")) for n in (1, 2, 3)
            ]
            now = datetime.now(UTC)
            async with here.setup.sessions() as db, db.begin():
                await db.execute(update(Lead).where(Lead.id == trial).values(test_data=True))
                await db.execute(
                    update(Lead)
                    .where(Lead.id == nobodys)
                    .values(owner_person_id=None, assigned_at=None)
                )
                for lead in (ours, trial):
                    db.add(
                        LeadEvent(
                            id=uuid4(),
                            tenant_id=here.tenant_id,
                            lead_id=lead,
                            kind="call",
                            actor_person_id=here.seller.person_id,
                            data={"via": "phone", "direction": "outgoing", "duration_seconds": 40},
                            created_at=now - timedelta(seconds=5),
                        )
                    )
            here.as_admin()

            async def read(path: str) -> Any:
                answer = await here.client.get(f"{BASE}{path}")
                assert answer.status_code == 200, answer.text
                return answer.json()

            number = (await read("/performance/sellers?days=1"))["inbound"]
            for day in ("today", "week"):
                calls = await read(f"/activity?day={day}&team=1&kind=call")
                assert [item["lead_id"] for item in calls["items"]] == [str(ours)]
            assert number["attempted"] == 1
            # What a team did still shows the test lead's call.
            everything = await read("/activity?day=today&team=1")
            assert sum(item["event"]["kind"] == "call" for item in everything["items"]) == 2
            still_new = "/leads?scope=team&side=inbound&view=all&stage=new"
            listed = {lead["lead_id"] for lead in (await read(still_new))["leads"]}
            assert str(nobodys) in listed
            assert (await read(f"{still_new}&offset=100000"))["total"] == len(listed)

    run(exercise())
