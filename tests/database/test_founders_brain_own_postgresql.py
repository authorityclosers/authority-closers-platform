"""Real migrated PostgreSQL: owner-only answers reach the owner and admins and nobody else, on
every road an answer travels; the company's own questions beside the interview's; and the
import of a prepared file. Made-up people and answers only."""

from __future__ import annotations

import importlib.util
import json
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest
from sqlalchemy import Engine, func, select, update

from ac_platform.ask_dipak import founders_brain, founders_brain_notice
from ac_platform.ask_dipak.chat_http import install_ask_dipak_chat_http
from ac_platform.ask_dipak.founders_brain_http import install_founders_brain_http
from ac_platform.ask_dipak.founders_brain_import import app_id
from ac_platform.audit.models import AuditEvent
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.intelligence.contracts import IntelligencePurpose
from ac_platform.knowledge.contracts import KnowledgeAccessContext, KnowledgeQuery
from ac_platform.knowledge.models import KnowledgeSource, KnowledgeSourceVersion
from ac_platform.knowledge.repository import PostgresKnowledgeRepository
from ac_platform.product_updates.models import Notification
from ac_platform.tenancy.models import Membership, Tenant
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import ROOT, WRITE, World, world

BRAIN = "/v1/sales-xray/founders-brain"
CHAT = "/v1/sales-xray/ask-dipak/conversations"
CHEAPER = "customer says another company is cheaper"
PRIVATE = "Fictional floor zebra seventeen percent"
OPEN = "Fictional open answer: show the value first"


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def install(here: World) -> None:
    ctx = RouteContext(here.setup.settings, here.setup.require_actor, here.setup.sessions)
    install_founders_brain_http(here.setup.app, ctx)
    install_ask_dipak_chat_http(here.setup.app, ctx)


async def turn_on(here: World) -> None:
    async with here.setup.sessions() as db, db.begin():
        await founders_brain.set_enabled(db, here.tenant_id, True, None)


async def role(here: World, person: Any, value: str) -> None:
    async with here.setup.sessions() as db, db.begin():
        await db.execute(
            update(Membership)
            .where(Membership.tenant_id == here.tenant_id, Membership.person_id == person)
            .values(role=value)
        )


async def ok(answer: Any) -> Any:
    response = await answer
    assert response.status_code == 200, response.text
    return response.json()


async def ask(here: World, text: str, chat: str | None = None, **more: Any) -> Any:
    return await ok(
        here.client.post(
            f"{CHAT}/{chat or uuid4()}/messages",
            json={"request_id": str(uuid4()), "text": text, **more},
            headers=WRITE,
        )
    )


def test_an_owner_only_answer_is_nowhere_for_the_team(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            await turn_on(here)
            here.as_seller()
            nothing_yet = await ok(here.client.get(BRAIN))
            silent = [m.get("source") for m in (await ask(here, CHEAPER))["messages"]]

            here.as_admin()
            put = await ok(
                here.client.put(
                    f"{BRAIN}/answers/q118",
                    json={"text": PRIVATE, "owner_only": True},
                    headers=WRITE,
                )
            )
            assert put["owner_only"] == ["q118"] and put["answered"] == 1
            private = await ok(
                here.client.post(
                    f"{BRAIN}/own",
                    json={
                        "question": "What margin do we keep on the course?",
                        "answer": PRIVATE,
                        "topic": "Zebra money",
                        "owner_only": True,
                    },
                    headers=WRITE,
                )
            )
            assert private["owner_only"] is True and private["topic"] == "Zebra money"
            state = await ok(here.client.get(BRAIN))
            assert state["counts"] == {"answered": 1, "total": 171, "own": 1, "owner_only": 2}
            assert state["own"] == [private] and state["can_edit"] is True

            # The owner is answered with it, marked.
            mine = (await ask(here, CHEAPER))["messages"][1]
            assert mine["text"] == PRIVATE and mine["owner_only"] is True
            assert founders_brain.OWNER_ONLY_LABEL in mine["label"]
            margin = (await ask(here, "course ka margin kya hai"))["messages"][1]
            assert margin["text"] == PRIVATE and margin["founder_kind"] == "own"
            hits = (await ok(here.client.get(f"{BRAIN}/search", params={"q": "margin"})))["hits"]
            assert [hit["id"] for hit in hits] == [private["id"]] and hits[0]["owner_only"]

            # Everyone else reads exactly what stood there before it was written.
            here.as_seller()
            for value in ("member", "manager", "viewer"):
                await role(here, here.seller.person_id, value)
                assert await ok(here.client.get(BRAIN)) == nothing_yet
                for words in ("margin", "zebra", "another company cheaper", "zebra money"):
                    found = await ok(here.client.get(f"{BRAIN}/search", params={"q": words}))
                    assert found == {"hits": []}
            await role(here, here.seller.person_id, "manager")
            for text in (CHEAPER, "course ka margin kya hai"):
                reply = await ask(here, text)
                assert "founder" not in [m.get("source") for m in reply["messages"]]
                assert "zebra" not in json.dumps(reply).lower()
            again = [m.get("source") for m in (await ask(here, CHEAPER))["messages"]]
            assert again == silent
            for refused in (
                here.client.post(
                    f"{BRAIN}/own", json={"question": "x", "answer": "y"}, headers=WRITE
                ),
                here.client.put(
                    f"{BRAIN}/own/{private['id']}", json={"answer": "y"}, headers=WRITE
                ),
                here.client.post(f"{BRAIN}/own/{private['id']}/archive", headers=WRITE),
                here.client.post(f"{BRAIN}/own/nope/archive", headers=WRITE),
            ):
                assert (await refused).status_code == 403

            # No news of it, and the general knowledge search never meets it.
            async with here.setup.sessions() as db, db.begin():
                later = datetime.now(UTC) + timedelta(hours=2)
                assert await founders_brain_notice.collect(db, later) == []
                assert not await db.scalar(
                    select(func.count())
                    .select_from(Notification)
                    .where(Notification.dedupe_key.startswith(founders_brain_notice.DEDUPE))
                    .where(Notification.tenant_id == here.tenant_id)
                )

            async def searched(words: str) -> list[str]:
                async with here.setup.sessions() as db:
                    found = await PostgresKnowledgeRepository(db).search(
                        KnowledgeQuery(
                            access=KnowledgeAccessContext(
                                tenant_id=here.tenant_id,
                                purpose=IntelligencePurpose.SUPPORT_ASSISTANCE,
                            ),
                            question=words,
                        )
                    )
                return [chunk.passage for chunk in found.chunks]

            assert await searched("zebra") == []
            # Not even its name in the store says what it is about.
            async with here.setup.sessions() as db:
                titles = await db.scalars(
                    select(KnowledgeSource.title).where(
                        KnowledgeSource.tenant_id == here.tenant_id,
                        KnowledgeSource.source_kind == founders_brain.OWN_KIND,
                    )
                )
                assert set(titles) == {"A question of the company's own"}

            # Opened to the team, it is theirs; saving words alone leaves who may see it.
            here.as_admin()
            kept = await ok(
                here.client.put(
                    f"{BRAIN}/answers/q118", json={"text": PRIVATE + "!"}, headers=WRITE
                )
            )
            assert kept["owner_only"] == ["q118"]
            opened = await ok(
                here.client.put(
                    f"{BRAIN}/answers/q118",
                    json={"text": OPEN, "owner_only": False},
                    headers=WRITE,
                )
            )
            assert opened["owner_only"] == []
            assert await searched("value") and not await searched("zebra")
            here.as_seller()
            chat = str(uuid4())
            told = await ask(here, CHEAPER, chat)
            assert told["messages"][1]["text"] == OPEN
            assert (await ok(here.client.get(BRAIN)))["counts"]["answered"] == 1

            # Made owner-only again: gone from a seller's old chat too, and from the news
            # that was still waiting to be told.
            here.as_admin()
            await ok(
                here.client.put(
                    f"{BRAIN}/answers/q118",
                    json={"text": OPEN, "owner_only": True},
                    headers=WRITE,
                )
            )
            async with here.setup.sessions() as db, db.begin():
                assert await founders_brain_notice.collect(db, later) == []
            here.as_seller()
            old = await ok(here.client.get(f"{CHAT}/{chat}"))
            assert OPEN not in json.dumps(old)
            assert old["messages"][1]["text"] == founders_brain.NOT_SHOWN["en"]
            assert "founder_question" not in old["messages"][1]
            assert old["messages"][-1]["id"] == told["messages"][-1]["id"]

            # An admin who is one no more loses what the chat told them.
            here.as_admin()
            admins = str(uuid4())
            assert (await ask(here, CHEAPER, admins))["messages"][1]["text"] == OPEN
            await role(here, here.setup.state.person_id, "manager")
            assert OPEN not in json.dumps(await ok(here.client.get(f"{CHAT}/{admins}")))

    run(exercise())


def test_the_companys_own_questions_are_kept_changed_and_put_away(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            here.as_admin()
            words = {"question": "What are the fees?", "answer": "Ninety beads.", "topic": "Fees"}
            off = await here.client.post(f"{BRAIN}/own", json=words, headers=WRITE)
            assert off.status_code == 404
            assert await ok(here.client.get(f"{BRAIN}/search", params={"q": "fees"})) == {
                "hits": []
            }
            await turn_on(here)
            for bad in (
                {**words, "topic": "x" * 61},
                {**words, "answer": "  "},
                {**words, "question": ""},
                {**words, "extra": 1},
            ):
                refused = await here.client.post(f"{BRAIN}/own", json=bad, headers=WRITE)
                assert refused.status_code == 422
            made = await ok(here.client.post(f"{BRAIN}/own", json=words, headers=WRITE))
            assert set(made) == {"id", "topic", "question", "answer", "owner_only", "updated_at"}
            assert made["owner_only"] is False

            here.as_seller()
            state = await ok(here.client.get(BRAIN))
            assert state["own"] == [made] and state["can_edit"] is False
            assert state["counts"] == {"answered": 0, "total": 171, "own": 1, "owner_only": 0}
            for asked in ("fees kitni hai", "फीस कितनी है?", "फी किती आहे"):
                reply = (await ask(here, asked))["messages"]
                assert reply[1]["text"] == "Ninety beads." and "closest" not in reply[1]
                assert reply[1]["founder_question"] == "What are the fees?"
                assert reply[1]["founder_question_id"] == made["id"]
            hits = (await ok(here.client.get(f"{BRAIN}/search", params={"q": "fee"})))["hits"]
            assert hits == [
                {
                    "id": made["id"],
                    "kind": "own",
                    "topic": "Fees",
                    "question": "What are the fees?",
                    "answer": "Ninety beads.",
                    "owner_only": False,
                }
            ]
            # The team hears of it, by its topic.
            async with here.setup.sessions() as db, db.begin():
                await founders_brain_notice.collect(db, datetime.now(UTC) + timedelta(hours=2))
                line = await db.scalar(
                    select(Notification.body).where(
                        Notification.person_id == here.seller.person_id,
                        Notification.dedupe_key.startswith(founders_brain_notice.DEDUPE),
                    )
                )
            assert line is not None and line.endswith("answered 1 question\nFees")

            here.as_admin()
            path = f"{BRAIN}/own/{made['id']}"
            changed = await ok(
                here.client.put(path, json={"answer": "Eighty beads."}, headers=WRITE)
            )
            assert changed["question"] == made["question"] and changed["topic"] == "Fees"
            assert changed["answer"] == "Eighty beads."
            same = await ok(here.client.put(path, json={"answer": "Eighty beads."}, headers=WRITE))
            assert same == changed
            assert (await ok(here.client.post(f"{path}/archive", headers=WRITE)))["archived"]
            gone = await here.client.put(path, json={"answer": "x"}, headers=WRITE)
            assert gone.status_code == 404
            assert (await ok(here.client.get(BRAIN)))["own"] == []
            assert (await here.client.post(f"{path}/archive", headers=WRITE)).status_code == 404
            here.as_seller()
            assert "founder" not in [
                m.get("source") for m in (await ask(here, "fees kitni hai"))["messages"]
            ]
            # Kept, never deleted.
            async with here.setup.sessions() as db:
                versions = await db.execute(
                    select(KnowledgeSourceVersion.version_no, KnowledgeSourceVersion.status)
                    .join(KnowledgeSource, KnowledgeSource.id == KnowledgeSourceVersion.source_id)
                    .where(KnowledgeSource.source_key == f"founders-brain-own:{made['id']}")
                    .order_by(KnowledgeSourceVersion.version_no)
                )
                assert [tuple(v) for v in versions] == [(1, "superseded"), (2, "withdrawn")]

    run(exercise())


def test_an_owner_only_answer_never_goes_to_the_ai(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from ac_platform.provider_hub import features, mentor

    sent: list[str] = []
    monkeypatch.setattr(features, "latest", lambda *args: SimpleNamespace(targets=["example"]))
    monkeypatch.setattr(features, "from_settings", lambda settings: object())

    def prepare(*args: Any, **kwargs: Any) -> Any:
        sent.append(json.dumps([kwargs["question"], kwargs["history"]]))
        return (object(), lambda *a: None), object()

    def reply(runtime: Any, **kwargs: Any) -> dict[str, Any]:
        sent.append(json.dumps([kwargs["question"], kwargs["history"]]))
        return {"answer": "Speak slowly, then ask one open question.", "draft": True}

    monkeypatch.setattr(mentor, "prepare", prepare)
    monkeypatch.setattr(mentor, "reply", reply)

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.setup.settings.external_side_effects_hold = False
            install(here)
            await turn_on(here)
            here.as_admin()
            for owner_only in (True, False):
                async with here.setup.sessions() as db, db.begin():
                    assert await founders_brain.save(
                        db, here.tenant_id, "q118", PRIVATE, owner_only=owner_only
                    )
                sent.clear()
                chat = str(uuid4())
                first = await ask(here, CHEAPER, chat)
                assert first["messages"][1]["text"] == PRIVATE and sent == []
                await ask(
                    here,
                    "How do I calm an angry customer down?",
                    chat,
                    after=first["messages"][-1]["id"],
                )
                assert len(sent) == 2
                assert [PRIVATE in words for words in sent] == [not owner_only] * 2

    run(exercise())


def test_what_the_ai_wrote_from_an_answer_goes_with_it(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from ac_platform.provider_hub import features, mentor

    sent: list[str] = []
    monkeypatch.setattr(features, "latest", lambda *args: SimpleNamespace(targets=["example"]))
    monkeypatch.setattr(features, "from_settings", lambda settings: object())

    def prepare(*args: Any, **kwargs: Any) -> Any:
        sent.append(json.dumps(kwargs["history"]))
        return (object(), lambda *a: None), object()

    def reply(runtime: Any, **kwargs: Any) -> dict[str, Any]:
        return {"answer": f"As your founder says: {PRIVATE}", "draft": True}

    monkeypatch.setattr(mentor, "prepare", prepare)
    monkeypatch.setattr(mentor, "reply", reply)

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.setup.settings.external_side_effects_hold = False
            install(here)
            await turn_on(here)
            async with here.setup.sessions() as db, db.begin():
                assert await founders_brain.save(db, here.tenant_id, "q118", PRIVATE)
            here.as_seller()
            chat = str(uuid4())
            first = await ask(here, CHEAPER, chat)
            angry = "How do I calm an angry customer down?"
            second = await ask(here, angry, chat, after=first["messages"][-1]["id"])
            assert second["messages"][-1]["source"] == "ai"
            assert json.dumps(second).count(PRIVATE) == 2

            async with here.setup.sessions() as db, db.begin():
                assert await founders_brain.save(
                    db, here.tenant_id, "q118", PRIVATE, owner_only=True
                )
            old = await ok(here.client.get(f"{CHAT}/{chat}"))
            assert PRIVATE not in json.dumps(old)
            assert [m["id"] for m in old["messages"]] == [m["id"] for m in second["messages"]]
            # Nor on the other roads a chat is read by: its new name, a saved reply, a next turn.
            last = old["messages"][-1]["id"]
            for road in (
                here.client.patch(f"{CHAT}/{chat}", json={"title": "Mine"}, headers=WRITE),
                here.client.put(
                    f"{CHAT}/{chat}/messages/{last}/saved", json={"saved": True}, headers=WRITE
                ),
                here.client.get(CHAT),
                here.client.get(f"{CHAT}/saved"),
            ):
                assert PRIVATE not in json.dumps(await ok(road))
            sent.clear()
            await ask(here, "And if the customer shouts again?", chat, after=last)
            assert sent and all(PRIVATE not in words for words in sent)

    run(exercise())


def test_nothing_tells_that_an_answer_was_once_owner_only(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            await turn_on(here)

            async def edited(question_id: str) -> bool:
                state = await ok(here.client.get(BRAIN))
                return next(bool(q["edited"]) for q in state["questions"] if q["id"] == question_id)

            async with here.setup.sessions() as db, db.begin():
                await founders_brain.save(db, here.tenant_id, "q001", PRIVATE, owner_only=True)
            async with here.setup.sessions() as db, db.begin():
                await founders_brain.save(db, here.tenant_id, "q001", OPEN, owner_only=False)
            here.as_seller()
            assert await edited("q001") is False
            here.as_admin()
            assert await edited("q001") is True
            async with here.setup.sessions() as db, db.begin():
                await founders_brain.save(db, here.tenant_id, "q001", OPEN + "!")
            here.as_seller()
            assert await edited("q001") is True

            # The news names only who wrote what the team may read.
            now, admin = datetime.now(UTC), here.setup.state.person_id
            async with here.setup.sessions() as db, db.begin():
                await founders_brain.save(db, here.tenant_id, "q002", OPEN)
                await founders_brain_notice.note(db, here.tenant_id, "q002", admin, now)
                await founders_brain_notice.note(
                    db, here.tenant_id, "q001", here.seller.person_id, now
                )
            async with here.setup.sessions() as db, db.begin():
                await founders_brain.save(db, here.tenant_id, "q002", OPEN, owner_only=True)
            async with here.setup.sessions() as db, db.begin():
                await founders_brain_notice.collect(db, now + timedelta(hours=2))
                lines = (
                    await db.execute(
                        select(Notification.person_id, Notification.body).where(
                            Notification.tenant_id == here.tenant_id,
                            Notification.dedupe_key.startswith(founders_brain_notice.DEDUPE),
                        )
                    )
                ).all()
            assert here.seller.person_id not in {person for person, _ in lines}
            assert lines and all(" more answered" not in body for _, body in lines)
            assert all("answered 1 question\n" in body for _, body in lines)

    run(exercise())


def test_another_companys_answers_never_cross(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            await turn_on(here)
            other = uuid4()
            async with here.setup.sessions() as db, db.begin():
                db.add(Tenant(id=other, slug=f"made-up-{other.hex[:12]}", name="Made-up Two"))
                await db.flush()
                await founders_brain.set_enabled(db, other, True, None)
                await founders_brain.save(db, other, "q118", PRIVATE)
                for own_id, closed in (("a", False), ("b", True)):
                    await founders_brain.save_own(
                        db,
                        other,
                        own_id,
                        question="What are the zebra fees?",
                        answer=PRIVATE,
                        topic="Zebra",
                        owner_only=closed,
                    )
                assert await founders_brain.answer_for(db, other, "zebra fees") is not None
                assert await founders_brain.private_ids(db, here.tenant_id) == set()
            for sign_in in (here.as_admin, here.as_seller):
                sign_in()
                state = await ok(here.client.get(BRAIN))
                assert state["own"] == [] and state["counts"]["answered"] == 0
                found = await ok(here.client.get(f"{BRAIN}/search", params={"q": "zebra fees"}))
                assert found == {"hits": []}
                for text in ("What are the zebra fees?", CHEAPER):
                    assert PRIVATE not in json.dumps(await ask(here, text))
            here.as_admin()
            for road in (
                here.client.put(f"{BRAIN}/own/a", json={"answer": "x"}, headers=WRITE),
                here.client.post(f"{BRAIN}/own/a/archive", headers=WRITE),
            ):
                assert (await road).status_code == 404

    run(exercise())


def _admin() -> Any:
    spec = importlib.util.spec_from_file_location(
        "admin_cli_brain", Path(ROOT) / "scripts/data-changes/admin.py"
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_a_prepared_file_comes_in_once_and_prints_counts_only(
    postgres_harness: Any, tmp_path: Path
) -> None:
    tool = _admin()

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            operator = here.setup.state.person_id
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Person)
                    .where(Person.id == operator)
                    .values(email_verified_at=datetime(2026, 11, 20, tzinfo=UTC))
                )
            settings = here.setup.settings.model_copy(
                update={"operations_tenant_id": uuid4(), "public_learner_tenant_id": uuid4()}
            )
            file = tmp_path / "brain.json"

            def write(*items: dict[str, Any]) -> None:
                file.write_text(json.dumps(list(items), ensure_ascii=False), encoding="utf-8")

            async def cli(*argv: str, issue: str = "first") -> Any:
                given = ["founders-brain", *argv, "--tenant", str(here.tenant_id)]
                given += ["--environment", "development", "--actor-person-id", str(operator)]
                given += ["--approver", "owner-chat", "--issue", issue]
                return await tool.execute(here.setup.sessions, settings, tool.parse(given))

            assert (await cli("on", "--apply"))["after"] == {"founders_brain": True}
            fees = {
                "id": "faq-1",
                "topic": "Fees",
                "question": "फीस कितनी है?",
                "answer": "Ninety zebra beads.",
                "language": "hi",
                "source": "made-up sheet",
                "owner_only": False,
            }
            margin = {
                "id": "faq-2",
                "question": "What margin do we keep?",
                "answer": "Seventeen zebra beads.",
                "owner_only": True,
            }
            write(fees, margin)
            load = ("import", "--file", str(file))

            dry = await cli(*load, "--dry-run")
            assert dry["mode"] == "dry_run" and dry["rolled_back"] is True
            numbers = {
                "items": 2,
                "owner_only_in_file": 1,
                "new": 2,
                "changed": 0,
                "unchanged": 0,
                "left_edited_in_app": 0,
                "left_put_away": 0,
            }
            assert dry["counts"] == numbers
            here.as_admin()
            assert (await ok(here.client.get(BRAIN)))["own"] == []

            done = await cli(*load, "--apply")
            assert done["status"] == "applied" and done["counts"] == numbers
            assert (await cli(*load, "--apply"))["status"] == "replayed"
            same = await cli(*load, "--apply", issue="second")
            assert same["status"] == "unchanged" and same["counts"]["unchanged"] == 2
            async with here.setup.sessions() as db:
                audits = await db.scalars(
                    select(AuditEvent.payload).where(AuditEvent.action == tool.ACTION)
                )
                written = json.dumps([dry, done, same, *audits], default=str).lower()
            assert "zebra" not in written and "margin" not in written

            assert (await ok(here.client.get(BRAIN)))["counts"]["own"] == 2
            here.as_seller()
            seen = (await ok(here.client.get(BRAIN)))["own"]
            assert [item["question"] for item in seen] == [fees["question"]]
            # The file's own ids stay with the operator: a gap in them would tell a tale.
            assert "faq" not in json.dumps(seen)
            first, second = (app_id(here.tenant_id, item) for item in ("faq-1", "faq-2"))
            assert seen[0]["id"] == first
            assert (await ask(here, "fees kitni hai"))["messages"][1]["text"] == fees["answer"]

            # What the founder changed or put away in the app stays his.
            here.as_admin()
            await ok(
                here.client.put(f"{BRAIN}/own/{first}", json={"answer": "Mine now."}, headers=WRITE)
            )
            # A file that forgets to say it never opens a private answer.
            forgets = {key: value for key, value in margin.items() if key != "owner_only"}
            write({**fees, "answer": "Newer beads."}, {**forgets, "answer": "Newer beads."})
            third = await cli(*load, "--apply", issue="third")
            assert third["counts"]["changed"] == 1
            assert third["counts"]["left_edited_in_app"] == 1
            closed = (await ok(here.client.get(BRAIN)))["counts"]["owner_only"]
            assert closed == 1
            await ok(here.client.post(f"{BRAIN}/own/{second}/archive", headers=WRITE))
            write(margin)
            fourth = await cli(*load, "--apply", issue="fourth")
            assert fourth["status"] == "unchanged" and fourth["counts"]["left_put_away"] == 1
            assert [i["answer"] for i in (await ok(here.client.get(BRAIN)))["own"]] == ["Mine now."]

            # One bad item refuses the whole file, by its place and never its words.
            for bad in ({**margin, "owner_only": "yes"}, {**margin, "id": "q118"}, fees):
                write(fees, bad)
                with pytest.raises(tool.OrganisationCommandError) as refused:
                    await cli(*load, "--apply", issue="fifth")
                assert str(refused.value).startswith("item 2: ")
                assert "zebra" not in str(refused.value)
            assert (await cli("off", "--apply"))["after"] == {"founders_brain": False}

    run(exercise())
