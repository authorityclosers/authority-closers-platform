"""Practice on PostgreSQL: the weekly test, given lessons, the team's training, a role play's
score and what was heard in calls. Fictional people, calls and buyers; the AI is a stand-in.
"""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import func, select, update

from ac_platform.ask_dipak import (
    coaching,
    library,
    practice_store,
    role_play,
    store,
    training,
    weekly_test,
)
from ac_platform.ask_dipak.models import AskDipakConversation, SalesXrayAskDipakLibraryVersion
from ac_platform.ask_dipak.practice_http import install_ask_dipak_practice_http
from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.models import LeadTask
from ac_platform.practice.models import PracticeAttempt, PracticeResponse
from ac_platform.product_updates.models import Notification
from ac_platform.provider_hub import features
from ac_platform.provider_hub.storage import ATTEMPTS
from ac_platform.tenancy.models import Membership, Organisation
from tests.database.test_ai_release2_features_postgresql import MASTER, adapter, configured
from tests.database.test_coaching_postgresql import draft_for
from tests.database.test_coaching_postgresql import install as install_coaching
from tests.database.test_conversation_account_library_postgresql import _session
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_prospect_store_postgresql import direct_call

BASE = "/v1/sales-xray/ask-dipak/practice"
WRITE = {"Origin": ORIGIN}


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


class World:
    """One workspace, its people and a signed-in client for each."""

    def __init__(self, setup: Any, settings: Any) -> None:
        self.setup, self.settings = setup, settings
        self.tenant: UUID = setup.state.tenant_id

    def client(self, token: str) -> httpx.AsyncClient:
        client = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=self.setup.app), base_url=ORIGIN, headers=WRITE
        )
        client.cookies.set(self.settings.session_cookie_name, token)
        return client

    async def join(
        self, role: str, *, tenant: UUID | None = None
    ) -> tuple[UUID, httpx.AsyncClient]:
        state = await seed(self.setup.engine, tenant_id=self.tenant, role=role)
        return state.person_id, self.client(await _session(self.setup, state))

    async def pin(self, person: UUID, *codes: str) -> None:
        async with self.setup.sessions() as db, db.begin():
            for code in codes:
                await store.set_item(
                    db,
                    person_id=person,
                    tenant_id=self.tenant,
                    question_id=code,
                    item="mission",
                    on=True,
                    now=datetime.now(UTC),
                )
                await coaching.set_active(
                    db,
                    person_id=person,
                    tenant_id=self.tenant,
                    question_id=code,
                    on=True,
                    now=datetime.now(UTC),
                )


async def world(harness: Any, tmp_path: Path, **changes: Any) -> World:
    setup = await _setup(harness, tmp_path)
    settings = setup.settings.model_copy(
        update={"public_learner_tenant_id": uuid4(), "environment": "staging", **changes}
    )
    async with setup.sessions() as db, db.begin():
        db.add(
            Organisation(
                tenant_id=setup.state.tenant_id,
                created_by_person_id=setup.state.person_id,
                creation_command_id=uuid4(),
                domain_verification_token=uuid4().hex + uuid4().hex,
            )
        )
    install_ask_dipak_practice_http(
        setup.app, RouteContext(settings, setup.require_actor, setup.sessions)
    )
    return World(setup, settings)


def test_the_weekly_test_is_one_a_week_marked_at_once_and_only_the_sellers_own(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        here = await world(postgres_harness, tmp_path)
        try:
            seller, priya = await here.join("member")
            _, ravi = await here.join("member")
            _, viewer = await here.join("viewer")
            await here.pin(seller, "PB03", "OB03", "CL01")

            assert (await priya.get(f"{BASE}/test")).json() == {"test": None}
            assert (await viewer.post(f"{BASE}/test")).status_code == 403
            other_site = await priya.post(f"{BASE}/test", headers={"Origin": "https://evil.test"})
            assert other_site.status_code == 403

            # Two phones start it in the same moment: one test.
            both = await asyncio.gather(*(priya.post(f"{BASE}/test") for _ in range(2)))
            assert [one.status_code for one in both] == [200, 200], both[0].text
            first, second = (one.json()["test"] for one in both)
            assert first == second and first["total"] == 5 and first["state"] == "open"
            asked = [row["lesson_id"] for row in first["questions"]]
            assert {"PB03", "OB03", "CL01"} == set(asked[:3])
            assert all(row["result"] is None for row in first["questions"])
            async with here.setup.sessions() as db:
                assert await db.scalar(select(func.count()).select_from(PracticeAttempt)) == 1
            assert (await ravi.get(f"{BASE}/test")).json() == {"test": None}
            not_started = await ravi.post(
                f"{BASE}/test/answers", json={"lesson_id": asked[0], "choice": "a"}
            )
            assert not_started.status_code == 409

            # Two answers to one question at once: the first counts and both say the same.
            pair = await asyncio.gather(
                *(
                    priya.post(f"{BASE}/test/answers", json={"lesson_id": asked[0], "choice": one})
                    for one in "ab"
                )
            )
            results = [one.json()["test"]["questions"][0]["result"] for one in pair]
            assert results[0] == results[1] and results[0]["reason"]
            assert "छोटा example" not in results[0]["reason"]
            wrong = await priya.post(
                f"{BASE}/test/answers",
                json={
                    "lesson_id": next(c for c in weekly_test.key() if c not in asked),
                    "choice": "a",
                },
            )
            assert wrong.status_code == 422
            # The rest, each with the answer that fits.
            async with here.setup.sessions() as db:
                attempt = await db.scalar(select(PracticeAttempt))
            assert attempt is not None
            for code in asked[1:]:
                fits = weekly_test.order(attempt.id, code).index(weekly_test.key()[code][0])
                done = await priya.post(
                    f"{BASE}/test/answers", json={"lesson_id": code, "choice": "abc"[fits]}
                )
            test = done.json()["test"]
            assert test["state"] == "done" and test["answered"] == 5
            assert test["right"] == 4 + int(results[0]["right"])
            # Finished is finished: neither a start nor an answer opens it again.
            assert (await priya.post(f"{BASE}/test")).json()["test"] == test
            again = await priya.post(
                f"{BASE}/test/answers", json={"lesson_id": asked[1], "choice": "a"}
            )
            assert again.json()["test"] == test
            mine = (await priya.get(BASE)).json()
            assert mine["test"]["right"] == test["right"] and mine["role_play_on"] is False
            assert [row["lesson_id"] for row in mine["pinned"]] == ["PB03", "OB03", "CL01"]
            async with here.setup.sessions() as db:
                rows = (await db.scalars(select(PracticeResponse))).all()
                assert len(rows) == 5 and {tuple(row.feedback) for row in rows} == {("right",)}
        finally:
            await here.setup.engine.dispose()

    run(exercise())


def test_lessons_brought_in_later_leave_a_started_test_as_it_was(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        here = await world(postgres_harness, tmp_path)
        try:
            _, priya = await here.join("member")
            begun = (await priya.post(f"{BASE}/test")).json()["test"]
            codes = [row["lesson_id"] for row in begun["questions"]]
            one = await priya.post(
                f"{BASE}/test/answers", json={"lesson_id": codes[0], "choice": "a"}
            )
            before = one.json()["test"]
            async with here.setup.sessions() as db, db.begin():
                lessons = {
                    code: {
                        **lesson,
                        "scenario": "Another situation.",
                        "cue": "Another word.",
                        "options": lesson["options"][::-1],
                    }
                    for code, lesson in (await library.served(db)).lessons.items()
                }
                db.add(
                    SalesXrayAskDipakLibraryVersion(
                        id=uuid4(),
                        content_sha256="f" * 64,
                        lessons=lessons,
                        source={},
                        lesson_count=len(lessons),
                        approved_by="test",
                        issue="test",
                        created_at=datetime.now(UTC),
                    )
                )
            async with here.setup.sessions() as db:
                served = (await library.served(db)).lessons[codes[0]]["scenario"]
                attempt = await db.scalar(select(PracticeAttempt))
            assert served == "Another situation." and attempt is not None
            assert (await priya.get(f"{BASE}/test")).json()["test"] == before
            for code in codes[1:]:
                fits = weekly_test.order(attempt.id, code).index(weekly_test.key()[code][0])
                done = await priya.post(
                    f"{BASE}/test/answers", json={"lesson_id": code, "choice": "abc"[fits]}
                )
            test = done.json()["test"]
            assert test["right"] == 4 + int(before["questions"][0]["result"]["right"])
            assert [row["situation"] for row in test["questions"]] == [
                row["situation"] for row in begun["questions"]
            ]
        finally:
            await here.setup.engine.dispose()

    run(exercise())


def test_a_new_week_brings_a_new_test_with_other_lessons(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        here = await world(postgres_harness, tmp_path)
        try:
            seller, _ = await here.join("member")
            now = datetime(2026, 12, 23, 9, 0, tzinfo=UTC)
            async with here.setup.sessions() as db, db.begin():
                one = await weekly_test.start(
                    db, tenant_id=here.tenant, person_id=seller, sources=[["PB03"]], now=now
                )
                two = await weekly_test.start(
                    db,
                    tenant_id=here.tenant,
                    person_id=seller,
                    sources=[["PB03"]],
                    now=now + timedelta(days=7),
                )
            first = {row["lesson_id"] for row in one["questions"]}
            second = {row["lesson_id"] for row in two["questions"]}
            assert one["week"] == "2026-12-21" and two["week"] == "2026-12-28"
            # Their pinned lesson comes again; none of the fillers does.
            assert first & second == {"PB03"}
        finally:
            await here.setup.engine.dispose()

    run(exercise())


def test_giving_a_lesson_with_a_day_and_the_training_page(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        here = await world(postgres_harness, tmp_path)
        try:
            seller, priya = await here.join("member")
            quiet, ravi = await here.join("member")
            boss, meera = await here.join("manager")
            _, viewer = await here.join("viewer")
            abroad = await seed(here.setup.engine, role="owner")
            async with here.setup.sessions() as db, db.begin():
                db.add(
                    Organisation(
                        tenant_id=abroad.tenant_id,
                        created_by_person_id=abroad.person_id,
                        creation_command_id=uuid4(),
                        domain_verification_token=uuid4().hex * 2,
                    )
                )
            outsider = here.client(await _session(here.setup, abroad))
            day = (datetime.now(practice_store.IST) + timedelta(days=2)).date().isoformat()

            def body(**changes: Any) -> dict[str, Any]:
                return {
                    "person_id": str(seller),
                    "lesson_id": "PB03",
                    "day": day,
                    "command_id": str(uuid4()),
                    **changes,
                }

            for client in (priya, ravi, viewer):
                assert (await client.post(f"{BASE}/give", json=body())).status_code == 403
            assert (await outsider.post(f"{BASE}/give", json=body())).status_code == 422
            for client in (priya, ravi):
                assert (await client.get(f"{BASE}/team")).status_code == 403
                assert (await client.get(f"{BASE}/team/{seller}")).status_code == 403
            assert (await outsider.get(f"{BASE}/team/{seller}")).status_code == 404

            # The same request twice at once gives it once.
            once = body()
            pair = await asyncio.gather(*(meera.post(f"{BASE}/give", json=once) for _ in range(2)))
            assert [one.status_code for one in pair] == [200, 200], pair[0].text
            given = pair[0].json()["given"]
            assert given == pair[1].json()["given"]
            assert given["lesson_id"] == "PB03" and given["day"] == day and not given["late"]
            assert (await meera.post(f"{BASE}/give", json=body())).status_code == 409
            past = (datetime.now(practice_store.IST) - timedelta(days=1)).date().isoformat()
            assert (await meera.post(f"{BASE}/give", json=body(day=past))).status_code == 422
            for code in ("OB03", "CL01"):
                assert (
                    await meera.post(f"{BASE}/give", json=body(lesson_id=code))
                ).status_code == 200
            full = await meera.post(f"{BASE}/give", json=body(lesson_id="NX02"))
            assert full.status_code == 409 and "3 lessons" in full.json()["detail"]

            async with here.setup.sessions() as db:
                bells = (
                    await db.scalars(select(Notification).where(Notification.person_id == seller))
                ).all()
                assert len(bells) == 3
                assert "/ask-dipak?lesson=PB03" in {bell.href for bell in bells}
                assert await db.scalar(select(func.count()).select_from(LeadTask)) == 3

            # On the seller's own page; only they say it is done, only a manager takes it back.
            mine = (await priya.get(BASE)).json()["given"]
            assert {row["lesson_id"] for row in mine} == {"PB03", "OB03", "CL01"}
            assert {row["by"] for row in mine} == {given["by"]} and given["by"]
            task = f"{BASE}/given/{given['task_id']}"
            once = {"command_id": str(uuid4())}
            assert (await ravi.post(f"{task}/done", json=once)).status_code == 404
            assert (await meera.post(f"{task}/done", json=once)).status_code == 404
            assert (await priya.post(f"{task}/take-back", json=once)).status_code == 404
            assert (await outsider.post(f"{task}/take-back", json=once)).status_code == 404
            assert (await priya.post(f"{task}/done", json=once)).status_code == 200
            assert (await priya.post(f"{task}/done", json=once)).status_code == 200
            other = next(row for row in mine if row["lesson_id"] == "OB03")
            back = await meera.post(f"{BASE}/given/{other['task_id']}/take-back", json=once)
            assert back.status_code == 200, back.text
            mine = (await priya.get(BASE)).json()["given"]
            assert {(row["lesson_id"], row["state"]) for row in mine} == {
                ("PB03", "done"),
                ("CL01", "open"),
            }

            # Late is said by the day, and comes first on the training page.
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(LeadTask)
                    .where(LeadTask.note == training.note_for("CL01"))
                    .values(starts_at=datetime.now(UTC) - timedelta(days=2))
                )
                await db.execute(
                    update(Membership)
                    .where(Membership.person_id == quiet)
                    .values(created_at=datetime.now(UTC) - timedelta(days=40))
                )
            page = (await meera.get(f"{BASE}/team")).json()
            assert page["can_give"] is True and page["missed_most"] is None
            rows = {row["person_id"]: row for row in page["people"]}
            assert rows[str(seller)]["help"] == "A given lesson is late"
            assert rows[str(quiet)]["help"] == "No practice yet"
            # Somebody who reads the page is not told to help themselves.
            assert str(boss) not in rows
            assert (await meera.get(f"{BASE}/team/{boss}")).status_code == 404
            rows = {
                row["person_id"]: row for row in (await viewer.get(f"{BASE}/team")).json()["people"]
            }
            assert rows[str(boss)]["help"] is None
            assert (await viewer.get(f"{BASE}/team")).json()["can_give"] is False
            one = (await meera.get(f"{BASE}/team/{seller}")).json()
            assert one["can_hear"] is False and len(one["given"]) == 2 and one["tests"] == []
        finally:
            await here.setup.engine.dispose()

    run(exercise())


SAID = (
    "I hear you. What are you comparing the price with?",
    "That makes sense. How many enquiries do you get in a week?",
    "It saves your team the follow up work every day.",
    "Shall we talk on Friday at 11 with your partner?",
)
MARKS = {
    "things": [
        {"id": name, "level": level, "line": line, "quote": quote}
        for name, level, line, quote in (
            ("listened", 2, "You answered the worry first.", "I hear you"),
            ("asked", 2, "You asked about their week.", "How many enquiries"),
            ("clear", 1, "Mostly short lines.", "It saves your team"),
            ("honest", 2, "No false promise.", "That makes sense"),
            ("next", 0, "No firm yes to the day.", ""),
        )
    ],
    "try_next": "Ask for a clear yes to the day.",
}


def talk(*said: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for at, text in enumerate((role_play.BUYERS[1].ask, *said)):
        out.append({"id": str(uuid4()), "role": "user", "text": text, "request_id": str(uuid4())})
        out.append(
            {
                "id": str(uuid4()),
                "role": "assistant",
                "text": f"Fictional buyer line {at}",
                "practice": True,
                "source": "ai",
                "language": "en",
            }
        )
    return out


def test_a_role_play_is_marked_once_from_the_sellers_own_words(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        here = await world(postgres_harness, tmp_path, external_side_effects_hold=False)
        # The AI's own workspace is another one than the seller's.
        operations = (await seed(here.setup.engine, role="owner")).tenant_id
        object.__setattr__(here.settings, "operations_tenant_id", operations)
        seen: list[Any] = []
        answers = [json.dumps(MARKS)]

        def runtime(_: Any) -> Any:
            return features.Runtime(
                postgres_harness,
                operations,
                "staging",
                lambda: MASTER,
                adapter=adapter("openai", seen, answer=answers[0]),
            )

        monkeypatch.setattr(features, "from_settings", runtime)
        try:
            seller, priya = await here.join("member")
            _, ravi = await here.join("member")
            _, meera = await here.join("manager")

            async def chat(*said: str, person: UUID = seller) -> str:
                async with here.setup.sessions() as db, db.begin():
                    now = datetime.now(UTC)
                    row = AskDipakConversation(
                        id=uuid4(),
                        tenant_id=here.tenant,
                        person_id=person,
                        title="Fictional role play",
                        messages=talk(*said),
                        created_at=now,
                        updated_at=now,
                    )
                    db.add(row)
                    return f"{BASE}/role-play/{row.id}"

            whole = await chat(*SAID)
            off = await priya.post(whole)
            assert off.status_code == 200, off.text
            assert off.json()["state"] == "off" and off.json()["score"] is None
            async with here.setup.sessions() as db, db.begin():
                await db.run_sync(lambda sync: configured(sync, operations, "ask_dipak", "openai"))
            assert (await priya.get(BASE)).json()["role_play_on"] is True

            short = (await priya.post(await chat(*SAID[:2]))).json()
            assert (short["state"], short["turns"], short["turns_needed"]) == ("too_short", 2, 4)
            assert short["score"] is None and seen == []
            assert (await ravi.post(whole)).status_code == 404
            assert (await meera.post(whole)).status_code == 404

            # Two phones ask at the same moment: one question to the AI, one score.
            pair = await asyncio.gather(*(priya.post(whole) for _ in range(2)))
            assert sorted(one.status_code for one in pair) in ([200, 200], [200, 409])
            scored = (await priya.post(whole)).json()
            assert scored["state"] == "scored" and scored["buyer"] == "Price"
            assert (scored["score"]["right"], scored["score"]["total"]) == (7, 10)
            assert len(seen) == 1
            sent = seen[0].content.decode()
            assert str(seller) not in sent and "example.test" not in sent

            async with here.setup.sessions() as db:
                rows = (await db.scalars(select(PracticeResponse))).all()
                assert [row.selections[0] for row in sorted(rows, key=lambda r: r.sequence)] == [
                    2,
                    2,
                    1,
                    2,
                    0,
                ]
                # No word of the talk leaves the seller's own chat.
                assert all(row.feedback == {} for row in rows)
                assert await db.scalar(select(func.count()).select_from(ATTEMPTS)) == 1
                kept = await db.scalar(
                    select(AskDipakConversation).where(
                        AskDipakConversation.id == UUID(whole.rsplit("/", 1)[1])
                    )
                )
                assert kept is not None and "_marking" not in kept.messages[-1]
                assert kept.messages[-1]["practice_score"]["right"] == 7

            # Marks that do not stand on the talk give no score, and it can be asked again.
            second = await chat(*SAID)
            invented = json.loads(json.dumps(MARKS))
            invented["things"][0]["quote"] = "We guarantee double sales"
            answers[0] = json.dumps(invented)
            assert (await priya.post(second)).json()["state"] == "later"
            answers[0] = json.dumps(MARKS)
            assert (await priya.post(second)).json()["state"] == "scored"

            # A talk that never gives a score stops costing after three tries, on every phone.
            third = await chat(*SAID)
            asked = len(seen)
            answers[0] = json.dumps(invented)
            for _ in range(3):
                assert (await priya.post(third)).json()["state"] == "later"
            stopped = await priya.post(third)
            assert stopped.status_code == 409 and "once more" in stopped.json()["detail"]
            assert len(seen) == asked + 3
            answers[0] = json.dumps(MARKS)

            # A manager sees the mark, never the talk.
            page = await meera.get(f"{BASE}/team/{seller}")
            assert [row["right"] for row in page.json()["role_play_marks"]] == [7, 7]
            assert "I hear you" not in page.text and "worry" not in page.text

            for _ in range(4):
                assert (await priya.post(await chat(*SAID))).json()["state"] == "scored"
            assert (await priya.post(await chat(*SAID))).status_code == 429
        finally:
            await here.setup.engine.dispose()

    run(exercise())


def test_heard_in_calls_is_read_from_the_finished_report(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        here = await world(postgres_harness, tmp_path)
        setup = here.setup
        install_coaching(setup, organisation=True)
        path = "/v1/me/coaching/heard"
        try:
            seller = setup.state.person_id
            mine = here.client(setup.token)
            await here.pin(seller, "IM01", "CL02", "CF01")
            before = (await mine.get(path)).json()
            assert before["calls_read"] == 0
            assert [row["state"] for row in before["lessons"]] == [
                "no_calls",
                "no_calls",
                "cannot_hear",
            ]

            call = await direct_call(setup)
            await draft_for(setup, call)
            answer = await mine.get(path)
            assert answer.status_code == 200, answer.text
            data = answer.json()
            assert data["calls_read"] == 1
            rows = {row["question_id"]: row for row in data["lessons"]}
            # This fictional report is an old one: it says where, but not how well.
            assert rows["IM01"]["state"] in {"heard", "no_moment"}
            assert rows["CL02"]["state"] == "no_moment"

            admin, boss = await here.join("admin")
            _, manager = await here.join("manager")
            _, peer = await here.join("member")
            theirs = await boss.get(f"{path}/{seller}")
            assert theirs.status_code == 200, theirs.text
            assert theirs.json()["calls_read"] == 1
            assert "buyer asks" not in theirs.text
            for client in (manager, peer):
                assert (await client.get(f"{path}/{seller}")).status_code == 403
            assert (await boss.get(f"{path}/{uuid4()}")).status_code == 404
            assert (await boss.get(path)).json()["calls_read"] == 0
            assert admin != seller
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_odd_input_and_people_who_left_change_nothing(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        here = await world(postgres_harness, tmp_path)
        try:
            seller, priya = await here.join("member")
            looker, _ = await here.join("viewer")
            gone, left = await here.join("member")
            owner, meera = await here.join("owner")
            stranger = (await seed(here.setup.engine, role="member")).person_id
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Membership)
                    .where(Membership.person_id == gone)
                    .values(status="inactive", ended_at=datetime.now(UTC))
                )
            today = datetime.now(practice_store.IST).date()
            good = {
                "person_id": str(seller),
                "lesson_id": "PB03",
                "day": today.isoformat(),
                "command_id": str(uuid4()),
            }
            for odd in (
                {"lesson_id": "pb03"},
                {"lesson_id": "ZZ99"},
                {"lesson_id": "PB03" * 5000},
                {"day": "2026-02-30"},
                {"day": (today + timedelta(days=61)).isoformat()},
                {"day": "9999-12-31"},
                {"person_id": "me"},
                {"person_id": str(uuid4())},
                {"person_id": str(looker)},
                {"person_id": str(gone)},
                {"person_id": str(stranger)},
                {"command_id": None},
                {"extra": 1},
            ):
                answer = await meera.post(f"{BASE}/give", json={**good, **odd})
                assert 400 <= answer.status_code < 500, (odd, answer.status_code)
            async with here.setup.sessions() as db:
                assert await db.scalar(select(func.count()).select_from(LeadTask)) == 0
            # Today is a day too, at any hour, and stays today.
            given = await meera.post(f"{BASE}/give", json=good)
            assert given.status_code == 200, given.text
            assert given.json()["given"]["day"] == today.isoformat()
            assert given.json()["given"]["late"] is False

            # An owner who sells has a test of their own, which nobody reads on the page.
            assert (await meera.post(f"{BASE}/test")).status_code == 200
            page = (await meera.get(f"{BASE}/team")).json()
            assert [row["person_id"] for row in page["people"]] == [str(seller)]

            asked = (await priya.post(f"{BASE}/test")).json()["test"]["questions"]
            for body in (
                {"lesson_id": asked[0]["lesson_id"], "choice": "d"},
                {"lesson_id": asked[0]["lesson_id"], "choice": ["a"]},
                {"lesson_id": "x" * 100_000, "choice": "a"},
                {},
                [],
            ):
                answer = await priya.post(f"{BASE}/test/answers", json=body)
                assert answer.status_code == 422
            assert (await priya.get(f"{BASE}/test")).json()["test"]["answered"] == 0
            assert (await priya.get(f"{BASE}?person_id={owner}")).status_code == 404
            assert (await priya.post(f"{BASE}/role-play/{uuid4()}")).status_code == 404
            for path in ("", "/test", "/team"):
                assert (await left.get(f"{BASE}{path}")).status_code in (401, 403, 409)
        finally:
            await here.setup.engine.dispose()

    run(exercise())


def test_where_only_claude_is_chosen_buyers_say_they_are_off(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        here = await world(postgres_harness, tmp_path, external_side_effects_hold=False)
        operations = (await seed(here.setup.engine, role="owner")).tenant_id
        object.__setattr__(here.settings, "operations_tenant_id", operations)
        seen: list[Any] = []

        def runtime(_: Any) -> Any:
            return features.Runtime(
                postgres_harness,
                operations,
                "staging",
                lambda: MASTER,
                adapter=adapter("anthropic", seen, answer=json.dumps(MARKS)),
            )

        monkeypatch.setattr(features, "from_settings", runtime)
        try:
            _, priya = await here.join("member")
            async with here.setup.sessions() as db, db.begin():
                await db.run_sync(
                    lambda sync: configured(sync, operations, "ask_dipak", "anthropic")
                )
            assert (await priya.get(BASE)).json()["role_play_on"] is False
            assert not seen
        finally:
            await here.setup.engine.dispose()

    run(exercise())
