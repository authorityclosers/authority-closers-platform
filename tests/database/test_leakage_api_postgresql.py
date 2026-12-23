"""The revenue leakage API on PostgreSQL: who may read and set what, every number opening the
leads it counts, and how much one report asks of the database. Made-up companies only."""

from __future__ import annotations

import asyncio
import threading
import time
from collections.abc import Iterator
from datetime import date, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, event, text

from ac_platform.http.bounded_session import BUSY
from ac_platform.lead_desk.leakage import contracts as view
from ac_platform.lead_desk.leakage import read, service
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_account_library_postgresql import _session
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_lead_os_acceptance_postgresql import BASE, WRITE, World, world
from tests.database.test_leakage_report_postgresql import DAY, NOW, kept, signs_in, written

ROOT = Path(__file__).resolve().parents[2]
REPORT = f"{BASE}/leakage"
LEADS = f"{BASE}/leakage/leads"
SETTINGS = f"{BASE}/leakage/settings"


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


# A company with a plain story: each lead is asked for in office hours, half are called within
# minutes and half the next day; the late ones buy less often.
COMPANY = """
    INSERT INTO lead_desk_leads (id, tenant_id, revision, source, source_label, payload, name,
        interest, stage, stage_at, outcome_reason, owner_person_id, assigned_at, attempts, calls,
        repeats, test_data, pipeline, pipeline_key, created_at, updated_at)
    SELECT CAST(md5(CAST(:tenant AS text) || :salt || n) AS uuid), CAST(:tenant AS uuid), 1,
        CASE WHEN n % 3 = 0 THEN 'meta' ELSE 'webhook' END, 'Website · main form', '{}',
        'Fictional ' || n, CASE WHEN n % 4 = 0 THEN 'Design' ELSE 'Data Science' END,
        stage, CASE WHEN stage = 'new' THEN NULL ELSE at + interval '9 days' END,
        CASE WHEN stage = 'lost' THEN 'price' END,
        CASE WHEN n % 5 = 0 THEN CAST(:second AS uuid) ELSE CAST(:first AS uuid) END, at, 1, 2,
        0, false, 'live', 'main', at, at
    FROM (
        SELECT n, at, CASE
            WHEN at > :now - interval '20 days' THEN 'new'
            WHEN n % 2 = 0 AND n % 14 < 6 THEN 'won'
            WHEN n % 2 = 1 AND n % 22 < 2 THEN 'won'
            ELSE 'lost' END AS stage
        FROM (
            SELECT n, date_trunc('day', CAST(:now AS timestamptz) AT TIME ZONE 'Asia/Kolkata')
                AT TIME ZONE 'Asia/Kolkata' - (n * :days / :leads + 1) * interval '1 day'
                + interval '11 hours' + (n % 120) * interval '1 minute' AS at
            FROM generate_series(1, :leads) n
        ) asked
    ) told
"""
HISTORY = """
    INSERT INTO lead_desk_events (id, tenant_id, lead_id, kind, actor_person_id, data, created_at)
    SELECT gen_random_uuid(), l.tenant_id, l.id, e.kind, e.actor, e.data,
        l.created_at + e.after
    FROM (
        SELECT *, right(name, -10)::int AS n FROM lead_desk_leads
        WHERE tenant_id = :tenant AND name LIKE 'Fictional %' AND NOT EXISTS (
            SELECT 1 FROM lead_desk_events told WHERE told.lead_id = lead_desk_leads.id)
    ) l
    CROSS JOIN LATERAL (VALUES
        ('captured', NULL, json_build_object('source', l.source), interval '0'),
        ('assigned', NULL, json_build_object('to', l.owner_person_id), interval '1 minute'),
        ('call', l.owner_person_id, json_build_object('via', 'phone', 'direction', 'outgoing',
            'duration_seconds', 120, 'connected', true),
            CASE WHEN l.n % 2 = 0 THEN interval '5 minutes' ELSE interval '26 hours' END),
        ('result', l.owner_person_id, json_build_object('connected', true, 'stage', 'follow_up',
            'follow_up_at', to_char((l.created_at + interval '4 days') AT TIME ZONE 'UTC',
            'YYYY-MM-DD"T"HH24:MI:SS+00:00')), interval '27 hours'),
        ('message', l.owner_person_id, json_build_object('channel', 'whatsapp'),
            interval '2 days'),
        ('call', l.owner_person_id, json_build_object('via', 'phone', 'direction', 'outgoing',
            'duration_seconds', 60 * (l.n % 3)), interval '4 days'),
        ('stage', l.owner_person_id, json_build_object('v', 2, 'from_kind', 'follow_up',
            'to_kind', 'interested', 'stage', 'interested', 'source', 'manual'),
            interval '4 days 5 minutes'),
        ('stage', l.owner_person_id, json_build_object('v', 2, 'from_kind', 'interested',
            'to_kind', l.stage, 'stage', l.stage, 'source', 'manual'), interval '9 days')
    ) AS e(kind, actor, data, after)
    WHERE l.created_at + e.after <= :now AND NOT (l.stage = 'new' AND e.after = interval '9 days')
"""
AMOUNTS = """
    INSERT INTO lead_desk_deal_amounts (id, tenant_id, lead_id, amount, currency, won_at, side,
        created_at)
    SELECT gen_random_uuid(), tenant_id, id, 40000, 'INR', stage_at, 'inbound', stage_at
    FROM lead_desk_leads WHERE tenant_id = :tenant AND stage = 'won' AND NOT EXISTS (
        SELECT 1 FROM lead_desk_deal_amounts paid WHERE paid.lead_id = lead_desk_leads.id)
"""


async def company(here: World, leads: int, *, days: int = 170, salt: str = "a") -> None:
    async with written(here) as desk:
        told = {
            "tenant": str(here.tenant_id),
            "salt": salt,
            "first": here.seller.person_id,
            "second": here.setup.state.person_id,
            "now": NOW,
            "days": days,
            "leads": leads,
        }
        await desk.db.execute(text(COMPANY), told)
        await desk.db.execute(text(HISTORY), {"tenant": here.tenant_id, "now": NOW})
        await desk.db.execute(text(AMOUNTS), {"tenant": here.tenant_id})
    async with here.setup.engine.begin() as connection:
        await connection.execute(text("ANALYZE lead_desk_leads, lead_desk_events"))


# ----- who may ask, and what an address may say -----------------------------------------


def test_owners_and_admins_read_it_and_a_salesperson_does_not(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await company(here, 40)
            cookie = here.setup.settings.session_cookie_name
            leads = f"{LEADS}?key=late_first_call"
            here.as_admin()
            for address in (REPORT, leads, SETTINGS):
                answer = await here.client.get(address)
                assert answer.status_code == 200, answer.text
                assert "no-store" in answer.headers["cache-control"]
            assert (await here.client.get(REPORT)).json()["can_manage"] is True
            here.as_seller()
            for address in (REPORT, leads, SETTINGS):
                assert (await here.client.get(address)).status_code == 403
            kept = {"expected_revision": 0, "quiet_days": 9}
            assert (await here.client.put(SETTINGS, json=kept, headers=WRITE)).status_code == 403
            # A viewer sees the team's numbers and sets nothing.
            watching = await seed(here.setup.engine, tenant_id=here.tenant_id, role="viewer")
            here.client.cookies.set(cookie, await _session(here.setup, watching))
            seen = await here.client.get(REPORT)
            assert seen.status_code == 200 and seen.json()["can_manage"] is False
            assert (await here.client.put(SETTINGS, json=kept, headers=WRITE)).status_code == 403
            here.client.cookies.clear()
            assert (await here.client.get(REPORT)).status_code == 401

    run(exercise())


def test_another_organisation_shows_nowhere(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await company(here, 60)
            other = await seed(here.setup.engine, role="admin")
            here.as_admin()
            refused = await here.client.get(f"{REPORT}?person={other.person_id}")
            assert refused.status_code == 404
            assert refused.json()["detail"] == "This person isn't in your organisation."
            ours = {str(here.seller.person_id), str(here.setup.state.person_id)}
            report = (await here.client.get(REPORT)).json()
            assert {person["person_id"] for person in report["filters"]["people"]} == ours
            elsewhere = signs_in(here, person=other.person_id, tenant=UUID(str(other.tenant_id)))
            theirs = await service.report(elsewhere, service.Asked())
            assert theirs.headline.state == "empty" and theirs.filters.people == ()

    run(exercise())


def test_an_address_that_makes_no_sense_is_refused_in_words(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            today = NOW.date()
            far = (today - timedelta(days=500)).isoformat()
            for query, words in (
                ("period=custom", "Pick a start and an end date."),
                (f"period=custom&start={today}&end={today - DAY}", "Pick up to 400 days"),
                (f"period=custom&start={far}&end={today}", "Pick up to 400 days"),
                (f"period=custom&start={today + 9 * DAY}&end={today + 9 * DAY}", "up to today"),
                ("colour=red", "Remove the extra address options."),
            ):
                answer = await here.client.get(f"{REPORT}?{query}")
                assert answer.status_code == 422 and words in answer.text, (query, answer.text)
            for query in ("key=made_up", "key=late_first_call&group=now", "key=price&after=-1"):
                assert (await here.client.get(f"{LEADS}?{query}")).status_code == 422
            for query in ("period=year", "person=somebody", f"course={'x' * 300}"):
                assert (await here.client.get(f"{REPORT}?{query}")).status_code == 422
            start = today - timedelta(days=399)
            good = await here.client.get(f"{REPORT}?period=custom&start={start}&end={today}")
            assert good.status_code == 200 and good.json()["headline"]["state"] == "empty"

    run(exercise())


# ----- every number opens its leads -----------------------------------------------------


def reasons_of(report: dict[str, Any]) -> dict[str, list[dict[str, Any]]]:
    return {row["key"]: row["people"] for row in report["reasons"]}


def test_every_count_opens_exactly_the_leads_it_counts(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await company(here, 900)
            here.as_admin()

            async def opened(query: str, key: str, group: str) -> list[dict[str, Any]]:
                rows: list[dict[str, Any]] = []
                after: int | None = 0
                while after is not None:
                    page = await here.client.get(
                        f"{LEADS}?key={key}&group={group}&after={after}{query}"
                    )
                    assert page.status_code == 200, page.text
                    body = page.json()
                    assert len(body["leads"]) <= 40
                    rows += body["leads"]
                    after = body["next"]
                    named = {person["person_id"] for person in body["people"]}
                    assert {row["person_id"] for row in body["leads"]} - {None} <= named
                assert body["total"] == len(rows) == len({row["lead_id"] for row in rows})
                return rows

            person = here.seller.person_id
            for query in (
                "",
                f"&person={person}",
                "&course=design",
                "&source=Meta ads",
                "&period=month",
            ):
                report = (await here.client.get(f"{REPORT}?{query[1:]}")).json()
                reasons = {row["key"]: row for row in report["reasons"]}
                assert reasons or query == "&period=month", query
                for key, row in reasons.items():
                    rows = await opened(query, key, "affected")
                    assert len(rows) == row["leads"], (query, key)
                    assert sum(lead["counted"] for lead in rows) == row["counted"], (query, key)
                    if row["compared"] is not None:
                        rows = await opened(query, key, "compared")
                        assert len(rows) == row["compared"]["leads"], (query, key)
                for row in report["act_now"]:
                    assert len(await opened(query, row["key"], "now")) == row["leads"]
                # The quiet leads that could still buy.
                assert report["recovery"]["leads"] or query == f"&person={person}", query
                rows = await opened(query, "recovery", "now")
                assert len(rows) == report["recovery"]["leads"], query
                # The sales that came after all.
                rows = await opened(query, "won_back", "now")
                won = report["won_back"] or {"leads": 0, "amount": 0}
                assert len(rows) == won["leads"], query
                assert sum(row["amount"] or 0 for row in rows) == won["amount"], query
                assert all(row["result"] == "paid" for row in rows), query
            whole = (await here.client.get(REPORT)).json()
            late = next(row for row in whole["reasons"] if row["key"] == "late_first_call")
            assert late["amount"] and late["state"] == "shown"
            rows = await opened("", "late_first_call", "affected")
            # Every fourth lead asked for Design, and none of those waited.
            assert {row["course"] for row in rows} == {"Data Science"}
            assert all(row["name"].startswith("Fictional ") for row in rows)
            # One person's own report says the same amount as their part of the whole one.
            for mine in (str(person), str(here.setup.state.person_id)):
                theirs = (await here.client.get(f"{REPORT}?person={mine}")).json()
                for row in theirs["reasons"]:
                    parts = {part["person_id"]: part for part in reasons_of(whole)[row["key"]]}
                    assert (row["amount"] or None) == parts[mine]["amount"], (mine, row["key"])
                    assert row["leads"] == parts[mine]["leads"], (mine, row["key"])
            # A filter counts the leads of the time that was chosen, not all there ever were.
            courses = {item["key"]: item["leads"] for item in whole["filters"]["courses"]}
            assert courses == {"Data Science": 357, "Design": 119}
            design = (await here.client.get(f"{REPORT}?course=DESIGN")).json()
            assert design["filters"]["course"] == "DESIGN"
            assert 0 < design["basis"]["leads"] < whole["basis"]["leads"]

    run(exercise())


# ----- settings -------------------------------------------------------------------------


def test_the_reports_settings_and_the_days_off(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            before = (await here.client.get(SETTINGS)).json()
            assert (before["outcome_days"], before["grace_minutes"], before["quiet_days"]) == (
                45,
                60,
                7,
            )
            assert before["hours"]["set"] is False and before["can_manage"] is True

            async def put(address: str, **body: Any) -> Any:
                return await here.client.put(address, json=body, headers=WRITE)

            off = [(date.today() + timedelta(days=n)).isoformat() for n in (3, 9)]
            saved = await put(
                SETTINGS,
                expected_revision=before["revision"],
                outcome_days=30,
                routine_tries=6,
                typical_deal=30_000,
                days_off=off,
            )
            assert saved.status_code == 200, saved.text
            kept = saved.json()
            assert (kept["outcome_days"], kept["routine_tries"], kept["typical_deal"]) == (
                30,
                6,
                30_000,
            )
            assert kept["hours"]["days_off"] == off and kept["quiet_days"] == 7
            # Somebody else changed them meanwhile.
            late = await put(SETTINGS, expected_revision=before["revision"], quiet_days=9)
            assert late.status_code == 409
            assert late.json()["detail"] == (
                "Someone changed these settings. Reload and try again."
            )
            assert (
                await put(SETTINGS, expected_revision=kept["revision"], outcome_days=7)
            ).status_code == 422
            # Work hours set for the first time take the days off along; left out they stay.
            hours = {"days": [0, 1, 2, 3, 4, 5], "start": "10:00", "end": "19:00"}
            first = await put(f"{BASE}/work-hours", expected_revision=kept["revision"], **hours)
            assert first.status_code == 200, first.text
            assert first.json()["settings"]["work_hours"]["days_off"] == off
            fewer = await put(
                f"{BASE}/work-hours",
                expected_revision=first.json()["settings"]["revision"],
                days_off=off[:1],
                **hours,
            )
            assert fewer.json()["settings"]["work_hours"]["days_off"] == off[:1]
            now = (await here.client.get(SETTINGS)).json()
            assert now["hours"]["set"] is True and now["hours"]["days_off"] == off[:1]
            assert (await here.client.get(REPORT)).json()["basis"]["outcome_days"] == 30

    run(exercise())


# ----- how much it asks -----------------------------------------------------------------


async def _asked(here: World, *, again: bool = False) -> tuple[int, float, view.LeakageReport]:
    asked: list[str] = []
    if not again:
        service.forget(here.tenant_id)

    def note(_c: Any, _cursor: Any, statement: str, *_: Any) -> None:
        asked.append(statement)

    engine = here.setup.engine.sync_engine
    event.listen(engine, "before_cursor_execute", note)
    try:
        began = time.perf_counter()
        report = await service.report(signs_in(here), service.Asked())
        return len(asked), time.perf_counter() - began, report
    finally:
        event.remove(engine, "before_cursor_execute", note)


def test_the_number_of_questions_grows_with_thousands_never_with_leads(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await company(here, 10)
            few, _, _ = await _asked(here)
            await company(here, 980, salt="b")
            many, _, report = await _asked(here)
            assert few == many
            assert report.basis.leads > 300
            await company(here, 1_500, salt="c")
            more, _, _ = await _asked(here)
            assert more - many <= 2 * 8

    run(exercise())


def test_ten_thousand_leads_are_read_in_time(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await company(here, 10_000, days=300)
            await _asked(here)
            asked, took, report = await _asked(here)
            fewer, soon, _ = await _asked(here, again=True)
            print(f"leakage: 10,000 leads, {asked} questions, {took:.2f} s, again {soon:.2f} s")
            assert report.headline.state == "money"
            assert fewer < 10 and soon < took / 2
            assert took < 10  # a busy test machine; under 2 s is meant

    run(exercise())


def test_a_list_opened_after_the_report_agrees_with_it_and_sees_what_was_written_since(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await company(here, 300)
            here.as_admin()

            async def waiting() -> dict[str, int]:
                report = (await here.client.get(REPORT)).json()
                return {row["key"]: row["leads"] for row in report["act_now"]}

            async def listed(key: str) -> list[str]:
                page = await here.client.get(f"{LEADS}?key={key}&group=now")
                return [row["lead_id"] for row in page.json()["leads"]]

            before = await waiting()
            key, count = next((key, count) for key, count in before.items() if 0 < count <= 40)
            leads = await listed(key)
            assert len(leads) == count
            # Somebody closes the first of them: the next look knows.
            closed = await here.move(leads[0], "lost", reason="price")
            assert closed.status_code == 200, closed.text
            assert (await waiting()).get(key, 0) == count - 1
            assert leads[0] not in await listed(key)

            # And what its sales were worth, corrected.
            async def sales() -> int:
                return sum(path.amount or 0 for path in (await kept(here)).loaded.paths)

            sold = await sales()
            async with here.setup.engine.connect() as connection:
                find = (
                    "SELECT id FROM lead_desk_leads WHERE tenant_id = :t AND stage = 'won' LIMIT 1"
                )
                lead = (await connection.execute(text(find), {"t": here.tenant_id})).scalar_one()
            corrected = await here.client.put(
                f"{BASE}/leads/{lead}/deal-amount",
                json={"command_id": str(uuid4()), "amount": 41_000},
                headers=WRITE,
            )
            assert corrected.status_code == 200, corrected.text
            assert await sales() == sold + 1_000

    run(exercise())


# ----- what one look holds, and what several share --------------------------------------


@pytest.fixture
def readings(monkeypatch: pytest.MonkeyPatch) -> list[UUID]:
    """The company of every reading of the leads, in order."""
    begun: list[UUID] = []
    load = read.load

    async def counted(desk: Any, now: Any) -> read.Loaded:
        begun.append(desk.tenant_id)
        return await load(desk, now)

    monkeypatch.setattr(read, "load", counted)
    return begun


class Judging:
    """The leads are judged only once the test says so."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.begun, self.go_on = threading.Event(), threading.Event()
        work = service._work

        def held(*given: Any) -> Any:
            self.begun.set()
            assert self.go_on.wait(30)
            return work(*given)

        monkeypatch.setattr(service, "_work", held)

    async def has_begun(self) -> None:
        assert await asyncio.to_thread(self.begun.wait, 30)


async def _role(here: World, role: str) -> None:
    async with here.setup.engine.begin() as connection:
        await connection.execute(
            text("UPDATE memberships SET role = :role WHERE person_id = :person"),
            {"role": role, "person": here.setup.state.person_id},
        )


def test_while_the_leads_are_judged_nothing_is_held_and_others_wait_for_the_same_reading(
    postgres_harness: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    readings: list[UUID],
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await company(here, 60)
            here.as_admin()
            whole = (await here.client.get(REPORT)).json()
            service.forget(here.tenant_id)
            readings.clear()
            judging = Judging(monkeypatch)
            looks = [asyncio.create_task(here.client.get(REPORT))]
            await judging.has_begun()
            looks += [
                asyncio.create_task(here.client.get(address))
                for address in (REPORT, f"{LEADS}?key=late_first_call")
            ]
            async with asyncio.timeout(5):
                # The others have come and wait: nobody holds a connection meanwhile, and the
                # same person's own changes go through at once.
                await asyncio.sleep(1)
                assert here.setup.engine.pool.checkedout() == 0
                assert not any(look.done() for look in looks)
                async with here.setup.engine.begin() as connection:
                    await connection.execute(
                        text("SELECT id FROM persons WHERE id = :person FOR UPDATE NOWAIT"),
                        {"person": here.setup.state.person_id},
                    )
            judging.go_on.set()
            first, second, page = await asyncio.gather(*looks)
            assert readings == [here.tenant_id]
            assert page.status_code == 200, page.text
            for look in (first, second):
                assert look.status_code == 200, look.text
                assert {**look.json(), "now": None} == {**whole, "now": None}

    run(exercise())


def test_who_may_no_longer_see_the_team_is_told_nothing_after_waiting(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await company(here, 20)
            here.as_admin()
            for address in (REPORT, f"{LEADS}?key=late_first_call"):
                service.forget(here.tenant_id)
                with monkeypatch.context() as patched:
                    judging = Judging(patched)
                    looks = [asyncio.create_task(here.client.get(address)) for _ in range(2)]
                    await judging.has_begun()
                    await _role(here, "member")
                    judging.go_on.set()
                    told = await asyncio.gather(*looks)
                assert [look.status_code for look in told] == [403, 403]
                await _role(here, "admin")
                assert (await here.client.get(address)).status_code == 200

    run(exercise())


def test_an_answer_that_takes_too_long_says_so_and_the_next_one_comes(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await company(here, 20)
            here.as_admin()

            def busy(answer: Any) -> None:
                assert answer.status_code == 503, answer.text
                assert answer.json()["detail"] == BUSY
                assert "no-store" in answer.headers["cache-control"]

            addresses = (REPORT, f"{LEADS}?key=late_first_call")
            with monkeypatch.context() as patched:
                patched.setattr(service, "BUDGET", 1.0)
                judging = Judging(patched)
                for answer in await asyncio.gather(*map(here.client.get, addresses)):
                    busy(answer)
                judging.go_on.set()
            # A lock somebody else holds on the leads is not waited for without end either.
            async with here.setup.engine.begin() as connection:
                await connection.execute(text("LOCK TABLE lead_desk_leads"))
                for answer in await asyncio.gather(*map(here.client.get, addresses)):
                    busy(answer)
            for address in addresses:
                assert (await here.client.get(address)).status_code == 200

    run(exercise())


def test_the_next_page_goes_on_from_the_first_without_words_taken_back(
    postgres_harness: Any, tmp_path: Path, readings: list[UUID]
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            asked = NOW - 60 * DAY
            facts: dict[str, UUID] = {}
            async with written(here) as desk:
                for number in range(46):
                    at = asked + number * timedelta(minutes=1)
                    lead = await desk.lead(f"Fictional {number}", at, stage="follow_up")
                    submission, recording = await desk.recording(lead, at + DAY)
                    facts[str(lead)] = await desk.said(
                        recording,
                        submission,
                        lead,
                        "friction.objection",
                        {"text": "Too dear", "kind": "price", "resolved": False},
                        "Too dear",
                    )
            here.as_admin()
            span = f"period=custom&start={(asked - DAY).date()}&end={(asked + DAY).date()}"

            async def page(after: int) -> dict[str, Any]:
                answer = await here.client.get(f"{LEADS}?key=objection_price&{span}&after={after}")
                assert answer.status_code == 200, answer.text
                body: dict[str, Any] = answer.json()
                return body

            async def change(statement: str, **values: Any) -> None:
                async with here.setup.engine.begin() as connection:
                    await connection.execute(text(statement), values)

            first = await page(0)
            assert (first["total"], first["next"], len(readings)) == (46, 40, 1)
            assert {row["quote"] for row in first["leads"]} == {"Too dear"}
            rest = (await page(40))["leads"]
            assert len(rest) == 6 and all(row["quote"] and row["submission_id"] for row in rest)

            # A new lead comes, words are refused, erased and marked, and one lead is in the Bin.
            refused, erased, private, binned, *kept_ = (row["lead_id"] for row in rest)
            async with written(here) as desk:
                await desk.lead("Fictional New", NOW)
                line = await desk.db.scalar(
                    text("SELECT id FROM lead_desk_events WHERE lead_id = :lead AND kind = 'call'"),
                    {"lead": private},
                )
                marks = {"private_call": str(line), "private": True}
                await desk.line(UUID(private), "edited", NOW, desk.seller, **marks)
            await change(
                "INSERT INTO call_object_decisions (id, tenant_id, object_id, recording_id,"
                " decision, actor, person_id, lead_written, created_at) SELECT :id, tenant_id, id,"
                " recording_id, 'rejected', 'person', :person, false, now() FROM call_objects"
                " WHERE id = :fact",
                id=uuid4(),
                fact=facts[refused],
                person=here.seller.person_id,
            )
            await change(
                "UPDATE call_objects SET erased_at = now(), value = NULL, display = NULL,"
                " evidence = NULL WHERE id = :fact",
                fact=facts[erased],
            )
            await change(
                "UPDATE lead_desk_leads SET binned_at = now() WHERE id = :lead", lead=binned
            )
            again = await page(40)
            assert (again["total"], len(readings)) == (46, 1)
            # Told of the same leads as before, only without those four.
            assert again["leads"] == [row for row in rest if row["lead_id"] in kept_]

            # The first page is of this moment again, and so is every page once the rules changed.
            assert (await page(0))["total"] == 42 and len(readings) == 2
            settings = (await here.client.get(SETTINGS)).json()
            saved = await here.client.put(
                SETTINGS,
                json={"expected_revision": settings["revision"], "quiet_days": 9},
                headers=WRITE,
            )
            assert saved.status_code == 200, saved.text
            assert (await page(40))["total"] == 42 and len(readings) == 3

    run(exercise())
