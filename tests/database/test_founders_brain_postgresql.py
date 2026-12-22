"""Real migrated PostgreSQL: Founders Brain v0 is off by default, the owner's answers are
kept as versioned company knowledge with their dates, and in Ask Dipak the founder's answer to
that very question is the reply, with Dipak's short tip or the way to his lesson under it."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import select, update

from ac_platform.ask_dipak import founders_brain
from ac_platform.ask_dipak.chat_http import install_ask_dipak_chat_http
from ac_platform.ask_dipak.founders_brain_http import install_founders_brain_http
from ac_platform.http.routes import RouteContext
from ac_platform.knowledge.models import KnowledgeSource, KnowledgeSourceVersion
from ac_platform.tenancy.models import Membership
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup

BRAIN = "/v1/sales-xray/founders-brain"
CHEAPER = "customer says another company is cheaper"
CHAT = "/v1/sales-xray/ask-dipak/conversations"
WRITE = {"Origin": ORIGIN}


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


def test_founders_brain_off_by_default_then_answers_first(postgres_harness, tmp_path):
    async def exercise():
        setup = await _setup(postgres_harness, tmp_path)
        ctx = RouteContext(setup.settings, setup.require_actor, setup.sessions)
        install_founders_brain_http(setup.app, ctx)
        install_ask_dipak_chat_http(setup.app, ctx)
        tenant, person = setup.state.tenant_id, setup.state.person_id
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
        ) as client:
            client.cookies.set(setup.settings.session_cookie_name, setup.token)

            # Off for every workspace: nothing shows, nothing can be written, chat unchanged.
            assert (await client.get(BRAIN)).json() == {"enabled": False}
            put = await client.put(f"{BRAIN}/answers/q118", json={"text": "x"}, headers=WRITE)
            assert put.status_code == 404

            async with setup.sessions() as db, db.begin():
                await founders_brain.set_enabled(db, tenant, True, None)
            # A learner may read that it is on, but not teach it.
            state = (await client.get(BRAIN)).json()
            assert state["enabled"] is True and state["can_edit"] is False
            assert state["answered"] == 0 and state["total"] == 171
            assert state["next"] == "q001" and state["questions"][0]["day"] == 1
            refused = await client.put(
                f"{BRAIN}/answers/q118", json={"text": "Show value."}, headers=WRITE
            )
            assert refused.status_code == 403

            async with setup.sessions() as db, db.begin():
                await db.execute(
                    update(Membership)
                    .where(Membership.tenant_id == tenant, Membership.person_id == person)
                    .values(role="owner")
                )
            answer = (
                "Show the cost of the problem first, then the price. Never discount on call one."
            )
            saved = await client.put(f"{BRAIN}/answers/q118", json={"text": answer}, headers=WRITE)
            assert saved.status_code == 200, saved.text
            body = saved.json()
            assert body["can_edit"] is True and body["answered"] == 1
            first = next(q for q in body["questions"] if q["id"] == "q118")
            assert first["answer"] == answer
            # Each answer says since when; an open question has no date.
            given = datetime.fromisoformat(first["answered_at"])
            assert abs(datetime.now(UTC) - given) < timedelta(minutes=5)
            assert first["edited"] is False
            assert body["questions"][0]["answered_at"] is None
            assert body["questions"][0]["edited"] is False

            # Skipping puts a question aside: the interview picks up at the next open one,
            # and comes back to skipped ones only when the rest are answered.
            skipped = await client.put(f"{BRAIN}/skips/q001", headers=WRITE)
            assert skipped.status_code == 200, skipped.text
            assert skipped.json()["next"] == "q002"
            assert skipped.json()["questions"][0]["skipped"] is True
            assert (await client.put(f"{BRAIN}/skips/nope", headers=WRITE)).status_code == 404

            # Editing keeps history: version 2 supersedes version 1, never a rewrite.
            again = await client.put(
                f"{BRAIN}/answers/q118",
                json={"text": answer + " Ask for the decision."},
                headers=WRITE,
            )
            assert again.status_code == 200, again.text
            changed = next(q for q in again.json()["questions"] if q["id"] == "q118")
            assert changed["edited"] is True
            assert datetime.fromisoformat(changed["answered_at"]) >= given
            async with setup.sessions() as db:
                versions = (
                    await db.execute(
                        select(KnowledgeSourceVersion.version_no, KnowledgeSourceVersion.status)
                        .join(
                            KnowledgeSource, KnowledgeSource.id == KnowledgeSourceVersion.source_id
                        )
                        .where(
                            KnowledgeSource.tenant_id == tenant,
                            KnowledgeSource.source_key == "founders-brain:q118",
                        )
                        .order_by(KnowledgeSourceVersion.version_no)
                    )
                ).all()
            assert [tuple(v) for v in versions] == [(1, "superseded"), (2, "active")]

            # A seller's question that fits: the founder's answer is the reply, with the
            # question it answers. On prices only the way to the lesson stands under it.
            thread = str(uuid4())
            reply = await client.post(
                f"{CHAT}/{thread}/messages",
                json={"request_id": str(uuid4()), "text": CHEAPER},
                headers=WRITE,
            )
            assert reply.status_code == 200, reply.text
            messages = reply.json()["messages"]
            assert [m["role"] for m in messages] == ["user", "assistant", "assistant"]
            assert messages[1]["source"] == "founder"
            assert messages[1]["label"] == "Founder's answer"
            assert messages[1]["text"].startswith("Show the cost of the problem first")
            assert messages[1]["founder_question"] == founders_brain.BY_ID["q118"].text
            assert messages[2]["source"] == "approved" and messages[2]["tip"] is True
            # Never an empty card: one short line of the app's own.
            assert messages[2]["text"] == founders_brain.GO_BY_FOUNDER["en"]
            assert messages[2]["way_only"] is True
            assert messages[2]["translated"] is False and messages[2]["lesson_id"]
            assert messages[2]["suggestions"]

            # "More from Dipak" gives his whole lesson on that same question.
            more = {"request_id": str(uuid4()), "text": "More from Dipak", "more": True}
            full = await client.post(
                f"{CHAT}/{thread}/messages",
                json={**more, "after": messages[2]["id"]},
                headers=WRITE,
            )
            assert full.status_code == 200, full.text
            told = full.json()["messages"][3:]
            assert [m["source"] for m in told[1:]] and told[0]["text"] == "More from Dipak"
            assert len(told) == 2 and told[1]["source"] != "founder"
            assert "tip" not in told[1] and len(told[1]["text"]) > 40
            # Only the latest reply can be asked for more, and only a founder's.
            late = await client.post(
                f"{CHAT}/{thread}/messages",
                json={**more, "request_id": str(uuid4()), "after": told[1]["id"]},
                headers=WRITE,
            )
            assert late.status_code == 409

            # Outside prices and products his lesson's first sentences stand as a tip.
            assert founders_brain.BY_ID["q128"].day == 6
            for question_id, text in (
                ("q128", "Send it within two hours, with one clear next step."),
                ("q001", "Sound confident: say our name first, then ask one question."),
                ("q119", "Ask what they still want to check, then agree a day to talk."),
            ):
                put = await client.put(
                    f"{BRAIN}/answers/{question_id}", json={"text": text}, headers=WRITE
                )
                assert put.status_code == 200, put.text

            async def ask(text: str, chat: str | None = None, **more: Any) -> list[dict[str, Any]]:
                sent = await client.post(
                    f"{CHAT}/{chat or uuid4()}/messages",
                    json={"request_id": str(uuid4()), "text": text, **more},
                    headers=WRITE,
                )
                assert sent.status_code == 200, sent.text
                return list(sent.json()["messages"])

            founder, tip = (await ask("When should I send the first follow-up?"))[1:]
            assert founder["source"] == "founder" and founder["founder_question_id"] == "q128"
            assert tip["tip"] is True and tip["lesson_id"]
            assert tip["text"] and len(tip["text"]) < 400
            assert tip["text"] != founders_brain.GO_BY_FOUNDER["en"] and "way_only" not in tip

            # An answer that only touches on the question: a note above Dipak's full answer.
            note, full = (await ask("How do I sound confident on the first call?"))[1:]
            assert note["source"] == "founder" and note["founder_question_id"] == "q001"
            assert full["source"] == "approved" and full["lesson_id"] == "CF01"
            assert "tip" not in full and len(full["text"]) > 40

            # A loose match, or one word, gets Dipak alone.
            for loose in (
                "What should I do when the customer suddenly becomes silent?",
                "yes",
                "name",
            ):
                assert [m["source"] == "founder" for m in (await ask(loose))[1:]] == [False]

            # A lesson named by its title is that lesson, and so is one picked under a reply.
            title = "What should I say when a customer says, 'I'll think about it'?"
            assert (await ask("Customer says he will think about it"))[1]["source"] == "founder"
            named = await ask(title)
            assert [m.get("lesson_id") for m in named[1:]] == ["OB03"]
            chat = str(uuid4())
            offered = (await ask("OB05", chat))[-1]
            choice = next(s for s in offered["suggestions"] if s["id"] == "OB03")
            picked = await ask(
                choice["text"], chat, suggestion_id=choice["id"], after=offered["id"]
            )
            assert [m.get("lesson_id") for m in picked[3:]] == ["OB03"]
            assert picked[-1]["source"] == "approved" and "tip" not in picked[-1]

            # Practising, the reply is the buyer's alone.
            practice = await client.post(
                f"{CHAT}/{uuid4()}/messages",
                json={
                    "request_id": str(uuid4()),
                    "text": "Practise with me: customer says another company is cheaper",
                },
                headers=WRITE,
            )
            played = practice.json()["messages"]
            assert len(played) == 2 and played[1]["source"] != "founder"

            # Off again: the same question gets exactly what it got before the brain.
            async with setup.sessions() as db, db.begin():
                await founders_brain.set_enabled(db, tenant, False, None)
            other = await client.post(
                f"{CHAT}/{uuid4()}/messages",
                json={"request_id": str(uuid4()), "text": CHEAPER},
                headers=WRITE,
            )
            assert [m["role"] for m in other.json()["messages"]] == ["user", "assistant"]

    run(exercise())


def test_with_ai_on_only_the_same_question_stands_without_it(
    postgres_harness, tmp_path, monkeypatch
):
    from ac_platform.provider_hub import features, mentor

    asked: list[str] = []
    monkeypatch.setattr(features, "latest", lambda *args: SimpleNamespace(targets=["example"]))
    monkeypatch.setattr(features, "from_settings", lambda settings: object())
    monkeypatch.setattr(
        mentor, "prepare", lambda *args, **kwargs: ((object(), lambda *a: None), object())
    )

    def reply(runtime: Any, **kwargs: Any) -> dict[str, Any]:
        asked.append(kwargs["question"])
        return {"answer": "Speak slowly, then ask one open question.", "draft": True}

    monkeypatch.setattr(mentor, "reply", reply)

    async def exercise():
        setup = await _setup(postgres_harness, tmp_path)
        setup.settings.external_side_effects_hold = False
        install_ask_dipak_chat_http(
            setup.app, RouteContext(setup.settings, setup.require_actor, setup.sessions)
        )
        tenant = setup.state.tenant_id
        async with setup.sessions() as db, db.begin():
            await founders_brain.set_enabled(db, tenant, True, None)
            for question_id, text in (
                ("q001", "Sound confident: say our name first, then ask one question."),
                ("q118", "Show the cost of the problem first, then the price."),
            ):
                assert await founders_brain.save(db, tenant, question_id, text)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
        ) as client:
            client.cookies.set(setup.settings.session_cookie_name, setup.token)

            async def ask(text: str) -> list[str]:
                thread = f"{CHAT}/{uuid4()}"
                sent = await client.post(
                    f"{thread}/messages",
                    json={"request_id": str(uuid4()), "text": text},
                    headers=WRITE,
                )
                assert sent.status_code == 200, sent.text
                # What was kept is what was shown.
                assert (await client.get(thread)).json() == sent.json()
                return [m["source"] for m in sent.json()["messages"][1:]]

            assert await ask(CHEAPER) == ["founder", "approved"] and asked == []
            # A note above the full answer, which is written as for any question.
            assert await ask("How do I sound confident on the first call?") == ["founder", "ai"]
            assert len(asked) == 1
            assert await ask("How do I calm an angry customer down?") == ["ai"]
            assert len(asked) == 2

    run(exercise())


def test_of_two_answers_that_fit_alike_the_newest_stands(postgres_harness, tmp_path):
    async def exercise():
        setup = await _setup(postgres_harness, tmp_path)
        tenant = setup.state.tenant_id

        async def save(question_id: str, text: str) -> str | None:
            async with setup.sessions() as db, db.begin():
                await founders_brain.set_enabled(db, tenant, True, None)
                assert await founders_brain.save(db, tenant, question_id, text)
            async with setup.sessions() as db:
                found = await founders_brain.answer_for(db, tenant, "Is the price still valid?")
            assert found is None or found["alone"] is True
            return found["question_id"] if found else None

        # "How long will the price on my quote stay valid?" and "How can I check that the
        # price or offer I'm quoting is still valid today?" fit it equally well.
        assert await save("q106", "Seven days from the day it is sent.") == "q106"
        assert await save("q164", "Look at the shared price sheet first.") == "q164"
        assert await save("q106", "Ten days from the day it is sent.") == "q106"

    run(exercise())
