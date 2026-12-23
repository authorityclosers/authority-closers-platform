"""Real migrated PostgreSQL: private history, safe origin, retry/concurrency and erasure."""

from __future__ import annotations

import asyncio
import importlib.util
import json
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

import httpx
import pytest

from ac_platform.ask_dipak.chat_http import install_ask_dipak_chat_http
from ac_platform.http.routes import RouteContext
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup

BASE = "/v1/sales-xray/ask-dipak/conversations"
WRITE = {"Origin": ORIGIN}


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


def migration_module():
    path = (
        Path(__file__).parents[2]
        / "db/migrations/versions/20261203_0169_ask_dipak_conversations.py"
    )
    spec = importlib.util.spec_from_file_location("ask_dipak_chat_migration", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_migration_is_additive_and_refuses_to_destroy_history():
    from scripts.ci.migration_schema_gate import check_operations
    from scripts.ops.migration_safety import classify_source

    module = migration_module()
    path = Path(module.__file__)
    assert module.down_revision == "20261202_0168"
    check_operations([classify_source(path.read_text(), str(path))], set())
    from types import SimpleNamespace

    module.op = SimpleNamespace(
        execute=lambda statement: None,
        get_bind=lambda: SimpleNamespace(scalar=lambda statement: True),
    )
    with pytest.raises(RuntimeError, match="forward recovery"):
        module.downgrade()


def test_chat_history_retry_private_scope_and_no_key_fallback(postgres_harness, tmp_path):
    async def exercise():
        setup = await _setup(postgres_harness, tmp_path)
        setup.settings.external_side_effects_hold = False
        (tmp_path / "stranger").mkdir()
        stranger = await _setup(postgres_harness, tmp_path / "stranger")
        for item in (setup, stranger):
            install_ask_dipak_chat_http(
                item.app, RouteContext(item.settings, item.require_actor, item.sessions)
            )
        try:
            async with (
                httpx.AsyncClient(
                    transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
                ) as client,
                httpx.AsyncClient(
                    transport=httpx.ASGITransport(app=stranger.app), base_url=ORIGIN
                ) as other,
            ):
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                other.cookies.set(stranger.settings.session_cookie_name, stranger.token)
                thread = str(uuid4())
                path = f"{BASE}/{thread}/messages"
                request = {"request_id": str(uuid4()), "text": "customer says price is high"}
                denied = await client.post(
                    path, json=request, headers={"Origin": "https://evil.example.test"}
                )
                assert denied.status_code == 403
                assert (await client.get(BASE)).json() == {"conversations": []}
                answers = await asyncio.gather(
                    *(client.post(path, json=request, headers=WRITE) for _ in range(2))
                )
                assert [a.status_code for a in answers] == [200, 200]
                first = answers[0].json()
                assert first == answers[1].json()
                assert len(first["messages"]) == 2
                assert first["messages"][-1]["source"] == "diagnosis"
                assert answers[0].headers["cache-control"] == "private, no-store"
                option = first["messages"][-1]["suggestions"][0]
                followup = {
                    "request_id": str(uuid4()),
                    "text": option["text"],
                    "suggestion_id": option["id"],
                    "after": first["messages"][-1]["id"],
                }
                reply = await client.post(path, json=followup, headers=WRITE)
                assert reply.status_code == 200, reply.text
                body = reply.json()
                assert len(body["messages"]) == 4
                assert body["messages"][-1]["lesson_id"] == "PB04"
                assert (await client.get(f"{BASE}/{thread}")).json() == body
                # Saving keeps the exact rendered text; no send/provider call is involved.
                message = body["messages"][-1]
                save_path = f"{BASE}/{thread}/messages/{message['id']}/saved"
                assert (
                    await other.put(save_path, json={"saved": True}, headers=WRITE)
                ).status_code == 404
                assert (await client.put(save_path, json={"saved": True})).status_code == 403
                saved = await client.put(save_path, json={"saved": True}, headers=WRITE)
                assert saved.status_code == 200
                assert saved.json()["messages"][-1] == {**message, "saved": True}
                assert saved.json()["saved_answers"] == 1
                again = await client.put(save_path, json={"saved": True}, headers=WRITE)
                assert again.json() == saved.json()
                assert (await client.get(BASE)).json()["conversations"][0]["saved_answers"] == 1
                restored = await client.put(save_path, json={"saved": False}, headers=WRITE)
                assert restored.json()["messages"][-1]["text"] == message["text"]
                assert restored.json()["saved_answers"] == 0
                stale = await client.post(
                    path, json={**followup, "request_id": str(uuid4())}, headers=WRITE
                )
                assert stale.status_code == 409
                listed = (await client.get(BASE)).json()["conversations"]
                assert len(listed) == 1 and "messages" not in listed[0]
                for method, suffix, payload in [
                    ("GET", "", None),
                    ("POST", "/messages", request),
                    ("PATCH", "", {"title": "Stolen"}),
                    ("DELETE", "", None),
                ]:
                    response = await other.request(
                        method, f"{BASE}/{thread}{suffix}", json=payload, headers=WRITE
                    )
                    assert response.status_code == 404
                assert (await other.get(BASE)).json() == {"conversations": []}
                renamed = await client.patch(
                    f"{BASE}/{thread}", json={"title": "My price question"}, headers=WRITE
                )
                assert renamed.json()["title"] == "My price question"
                fallback = await client.post(
                    f"{BASE}/{uuid4()}/messages",
                    json={
                        "request_id": str(uuid4()),
                        "text": "A completely unusual sales situation about lunar exports",
                    },
                    headers=WRITE,
                )
                assert fallback.status_code == 200, fallback.text
                answer = fallback.json()["messages"][-1]
                assert answer["source"] == "fallback"
                assert "related approved lesson" in answer["text"]
                assert "needs_ai" not in answer and "retrieved" not in answer
                assert (await client.delete(f"{BASE}/{thread}", headers=WRITE)).json() == {
                    "deleted": True
                }
                assert (await client.get(f"{BASE}/{thread}")).status_code == 404
                assert (await client.get(f"{BASE}?unknown=1")).status_code == 404
        finally:
            await setup.engine.dispose()
            await stranger.engine.dispose()

    run(exercise())


def test_generated_guidance_uses_existing_hub_and_is_labelled_and_saved(
    postgres_harness, tmp_path, monkeypatch
):
    from types import SimpleNamespace

    from ac_platform.provider_hub import features, mentor

    calls = []
    monkeypatch.setattr(
        features, "latest", lambda *args: SimpleNamespace(targets=["fictional-route"])
    )
    monkeypatch.setattr(features, "from_settings", lambda settings: object())
    monkeypatch.setattr(
        mentor, "prepare", lambda *args, **kwargs: ((object(), lambda *a: None), object())
    )

    def fake_reply(runtime, **kwargs):
        calls.append(kwargs)
        return {
            "answer": (
                "If the buyer's concern is value, clarify their priority first. "
                "What matters most to them?"
            ),
            "draft": True,
        }

    monkeypatch.setattr(mentor, "reply", fake_reply)

    async def exercise():
        setup = await _setup(postgres_harness, tmp_path)
        setup.settings.external_side_effects_hold = False
        install_ask_dipak_chat_http(
            setup.app, RouteContext(setup.settings, setup.require_actor, setup.sessions)
        )
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                thread = str(uuid4())
                request = {
                    "request_id": str(uuid4()),
                    "text": "Our competitor is 5 lakh cheaper. What should I say?",
                }
                response = await client.post(
                    f"{BASE}/{thread}/messages", json=request, headers=WRITE
                )
                assert response.status_code == 200, response.text
                answer = response.json()["messages"][-1]
                assert answer["source"] == "ai"
                assert answer["label"] == "Dipak (AI) · Sample guidance"
                assert len(calls) == 1
                assert calls[0]["tenant"] == setup.state.tenant_id
                assert calls[0]["person"] == setup.state.person_id
                assert set(answer["lesson_ids"]) == set(calls[0]["lessons"])
                assert calls[0]["history"] == []
                assert (await client.get(f"{BASE}/{thread}")).json() == response.json()
                assert (
                    await client.post(f"{BASE}/{thread}/messages", json=request, headers=WRITE)
                ).json() == response.json()
                assert len(calls) == 1
                followup = {
                    "request_id": str(uuid4()),
                    "text": "And what if he says the same next week?",
                    "after": answer["id"],
                }
                following = await client.post(
                    f"{BASE}/{thread}/messages", json=followup, headers=WRITE
                )
                assert following.status_code == 200
                assert len(calls) == 2
                assert calls[1]["history"] == response.json()["messages"]
                assert calls[1]["history"][0]["text"] == request["text"]
                assert calls[1]["history"][1]["text"] == answer["text"]
                assert (
                    await client.post(f"{BASE}/{thread}/messages", json=followup, headers=WRITE)
                ).json() == following.json()
                assert len(calls) == 2, "retry must reuse saved answer, not dispatch again"
                # Another thread owned by the same seller must start with no memory.
                fresh = await client.post(f"{BASE}/{uuid4()}/messages", json=request, headers=WRITE)
                assert fresh.status_code == 200
                assert len(calls) == 3 and calls[2]["history"] == []
                # A second person's account cannot send against or read this context.
                (tmp_path / "stranger").mkdir()
                stranger = await _setup(postgres_harness, tmp_path / "stranger")
                install_ask_dipak_chat_http(
                    stranger.app,
                    RouteContext(stranger.settings, stranger.require_actor, stranger.sessions),
                )
                try:
                    async with httpx.AsyncClient(
                        transport=httpx.ASGITransport(app=stranger.app), base_url=ORIGIN
                    ) as other:
                        other.cookies.set(stranger.settings.session_cookie_name, stranger.token)
                        assert (await other.get(f"{BASE}/{thread}")).status_code == 404
                        assert (
                            await other.post(
                                f"{BASE}/{thread}/messages", json=followup, headers=WRITE
                            )
                        ).status_code == 404
                        assert len(calls) == 3, "unauthorized memory must never reach provider"
                finally:
                    await stranger.engine.dispose()
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_server_processes_share_one_count_of_questions(postgres_harness, tmp_path, monkeypatch):
    """Two apps over one database stop at one limit, and a slow AI answer is one question."""
    from datetime import UTC, datetime, timedelta
    from types import SimpleNamespace

    from fastapi import FastAPI
    from sqlalchemy import select

    from ac_platform.ask_dipak.models import AskDipakConversation
    from ac_platform.http.question_limits import (
        PERSON_MINUTE,
        QuestionLimits,
        kept_questions,
        limited,
    )
    from ac_platform.provider_hub import features, mentor

    monkeypatch.setattr(
        features, "latest", lambda *args: SimpleNamespace(targets=["fictional-route"])
    )
    monkeypatch.setattr(features, "from_settings", lambda settings: object())
    monkeypatch.setattr(
        mentor, "prepare", lambda *args, **kwargs: ((object(), lambda *a: None), object())
    )
    monkeypatch.setattr(
        mentor,
        "reply",
        lambda *args, **kwargs: {"answer": "What matters most to them?", "draft": True},
    )

    def process(item):
        app = FastAPI()
        counted = limited(item.require_actor, QuestionLimits(kept=kept_questions))
        install_ask_dipak_chat_http(app, RouteContext(item.settings, counted, item.sessions))
        client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=ORIGIN)
        client.cookies.set(item.settings.session_cookie_name, item.token)
        return client

    async def ask(client):
        return await client.post(
            f"{BASE}/{uuid4()}/messages",
            json={"request_id": str(uuid4()), "text": "Our competitor is cheaper. What now?"},
            headers=WRITE,
        )

    async def exercise():
        setup = await _setup(postgres_harness, tmp_path)
        (tmp_path / "other").mkdir()
        other = await _setup(postgres_harness, tmp_path / "other")
        for item in (setup, other):
            item.settings.external_side_effects_hold = False
        try:
            async with process(setup) as one, process(setup) as two, process(other) as company:
                for number in range(PERSON_MINUTE.capacity):
                    answer = await ask(two if number % 2 else one)
                    assert answer.status_code == 200, answer.text
                    assert answer.json()["messages"][-1]["source"] == "ai"
                for client in (one, two):
                    refused = await ask(client)
                    assert refused.status_code == 429, refused.text
                    assert 1 <= int(refused.headers["retry-after"]) <= 60
                assert (await ask(company)).status_code == 200
            async with setup.sessions() as db:
                now = datetime.now(UTC)
                tenant, person = setup.state.tenant_id, setup.state.person_id

                async def kept(who, since=now - timedelta(hours=1)):
                    return await kept_questions(db, tenant_id=tenant, person_id=who, since=since)

                everybody = await kept(None)
                assert len(everybody) == PERSON_MINUTE.capacity
                assert {who for who, _ in everybody} == {person}
                assert all(now - timedelta(hours=1) < when <= now for _, when in everybody)
                assert sorted(await kept(person)) == sorted(everybody)
                assert await kept(uuid4()) == []
                assert await kept(None, since=now) == []
                chats = list(
                    await db.scalars(
                        select(AskDipakConversation.id).where(
                            AskDipakConversation.tenant_id == tenant
                        )
                    )
                )
                assert len(chats) == PERSON_MINUTE.capacity
        finally:
            await setup.engine.dispose()
            await other.engine.dispose()

    run(exercise())


def test_empty_schema_roundtrip_rehearses_without_erasing_history(postgres_harness):
    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from sqlalchemy import inspect

    module = migration_module()
    with postgres_harness.begin() as connection:
        module.op = Operations(MigrationContext.configure(connection))
        module.downgrade()
        assert "sales_xray_ask_dipak_conversations" not in inspect(connection).get_table_names()
        module.upgrade()
        assert "sales_xray_ask_dipak_conversations" in inspect(connection).get_table_names()
        columns = {
            column["name"]
            for column in inspect(connection).get_columns("sales_xray_ask_dipak_conversations")
        }
        assert {"tenant_id", "person_id", "messages", "title", "updated_at"} <= columns


def test_provider_wait_releases_locks_commits_acceptance_and_never_resurrects_deleted_chat(
    postgres_harness,
    tmp_path,
    monkeypatch,
):
    from threading import Event
    from types import SimpleNamespace

    from ac_platform.provider_hub import features, mentor

    entered, release = Event(), Event()
    calls = []
    monkeypatch.setattr(features, "latest", lambda *args: SimpleNamespace(targets=["synthetic"]))
    monkeypatch.setattr(features, "from_settings", lambda settings: object())
    monkeypatch.setattr(
        mentor, "prepare", lambda *args, **kwargs: ((object(), lambda *a: None), object())
    )

    def blocked(runtime, **kwargs):
        calls.append(kwargs)
        entered.set()
        assert release.wait(10), "synthetic provider was not released"
        return {"answer": "Synthetic late answer", "draft": True}

    monkeypatch.setattr(mentor, "reply", blocked)

    async def exercise():
        setup = await _setup(postgres_harness, tmp_path)
        setup.settings.external_side_effects_hold = False
        install_ask_dipak_chat_http(
            setup.app, RouteContext(setup.settings, setup.require_actor, setup.sessions)
        )
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                thread = str(uuid4())
                path = f"{BASE}/{thread}/messages"
                command = {
                    "request_id": str(uuid4()),
                    "text": "A novel situation selling handmade orbital exports",
                }
                pending = asyncio.create_task(client.post(path, json=command, headers=WRITE))
                try:
                    assert await asyncio.to_thread(entered.wait, 5)
                    saved = await asyncio.wait_for(client.get(f"{BASE}/{thread}"), 3)
                    assert saved.status_code == 200 and saved.json()["pending"] is True
                    assert len(saved.json()["messages"]) == 1
                    assert "_pending" not in saved.text
                    retry = await asyncio.wait_for(
                        client.post(path, json=command, headers=WRITE), 3
                    )
                    assert retry.status_code == 200 and retry.json() == saved.json()
                    assert len(calls) == 1
                    busy = await asyncio.wait_for(
                        client.post(
                            path, json={**command, "request_id": str(uuid4())}, headers=WRITE
                        ),
                        3,
                    )
                    assert busy.status_code == 409
                    # Another conversation for this seller is also free to answer.
                    independent = await asyncio.wait_for(
                        client.post(
                            f"{BASE}/{uuid4()}/messages",
                            json={
                                "request_id": str(uuid4()),
                                # An exact lesson title stays on the stored lesson with AI on,
                                # so this chat never waits on the held provider.
                                "text": "PB03",
                            },
                            headers=WRITE,
                        ),
                        3,
                    )
                    assert independent.status_code == 200
                    deleted = await asyncio.wait_for(
                        client.delete(f"{BASE}/{thread}", headers=WRITE), 3
                    )
                    assert deleted.status_code == 200
                finally:
                    release.set()
                response = await asyncio.wait_for(pending, 5)
                assert response.status_code == 404
                assert (await client.get(f"{BASE}/{thread}")).status_code == 404
                assert len(calls) == 1
        finally:
            release.set()
            await setup.engine.dispose()

    run(exercise())


def test_cap_refusal_returns_stored_lesson_without_error_or_provider(
    postgres_harness,
    tmp_path,
    monkeypatch,
):
    from types import SimpleNamespace

    from ac_platform.provider_hub import features, mentor
    from ac_platform.provider_hub.adapters import Failure

    monkeypatch.setattr(features, "latest", lambda *args: SimpleNamespace(targets=["synthetic"]))
    monkeypatch.setattr(features, "from_settings", lambda settings: object())

    def refuse(*args, **kwargs):
        raise Failure("feature_daily_cap")

    monkeypatch.setattr(mentor, "prepare", refuse)
    monkeypatch.setattr(
        mentor, "reply", lambda *args, **kwargs: pytest.fail("cap must stop dispatch")
    )

    async def exercise():
        setup = await _setup(postgres_harness, tmp_path)
        setup.settings.external_side_effects_hold = False
        install_ask_dipak_chat_http(
            setup.app, RouteContext(setup.settings, setup.require_actor, setup.sessions)
        )
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                response = await client.post(
                    f"{BASE}/{uuid4()}/messages",
                    json={
                        "request_id": str(uuid4()),
                        "text": "A novel situation selling handmade orbital exports",
                    },
                    headers=WRITE,
                )
                assert response.status_code == 200, response.text
                assert response.json()["pending"] is False
                answer = response.json()["messages"][-1]
                assert answer["source"] == "fallback"
                assert answer["text"].startswith(
                    "Detailed AI answers are paused for today; here's Dipak's lesson"
                )
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_interrupted_pending_turn_recovers_stored_fallback_after_240s_without_redispatch(
    postgres_harness, tmp_path, monkeypatch
):
    from datetime import UTC, datetime, timedelta
    from types import SimpleNamespace

    from ac_platform.ask_dipak import chat_http
    from ac_platform.provider_hub import features, mentor

    calls = []
    monkeypatch.setattr(features, "latest", lambda *args: SimpleNamespace(targets=["synthetic"]))
    monkeypatch.setattr(features, "from_settings", lambda settings: object())
    monkeypatch.setattr(
        mentor, "prepare", lambda *args, **kwargs: ((object(), lambda *a: None), object())
    )

    def interrupted(runtime, **kwargs):
        calls.append(kwargs)
        raise RuntimeError("Synthetic worker interruption after committed acceptance")

    monkeypatch.setattr(mentor, "reply", interrupted)

    async def exercise():
        setup = await _setup(postgres_harness, tmp_path)
        setup.settings.external_side_effects_hold = False
        install_ask_dipak_chat_http(
            setup.app, RouteContext(setup.settings, setup.require_actor, setup.sessions)
        )
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                path = f"{BASE}/{uuid4()}"
                command = {
                    "request_id": str(uuid4()),
                    "text": "A novel situation selling handmade orbital exports",
                }
                with pytest.raises(RuntimeError, match="Synthetic worker interruption"):
                    await client.post(path + "/messages", json=command, headers=WRITE)
                accepted = (await client.get(path)).json()
                assert accepted["pending"] is True and len(accepted["messages"]) == 1
                assert (
                    await client.post(path + "/messages", json=command, headers=WRITE)
                ).json() == accepted
                future = datetime.now(UTC) + timedelta(seconds=241)

                class RecoveredClock(datetime):
                    @classmethod
                    def now(cls, tz=None):
                        return future

                monkeypatch.setattr(chat_http, "datetime", RecoveredClock)
                recovered = (await client.get(path)).json()
                assert recovered["pending"] is False and len(recovered["messages"]) == 2
                assert recovered["messages"][0]["request_id"] == command["request_id"]
                assert recovered["messages"][1]["source"] == "fallback"
                assert "_pending" not in str(recovered)
                saved = await client.put(
                    path + f"/messages/{recovered['messages'][1]['id']}/saved",
                    json={"saved": True},
                    headers=WRITE,
                )
                assert saved.status_code == 200
                assert saved.json()["messages"][1] == {
                    **recovered["messages"][1],
                    "saved": True,
                }
                assert saved.json()["saved_answers"] == 1
                recovered = saved.json()
                assert (
                    await client.post(path + "/messages", json=command, headers=WRITE)
                ).json() == recovered
                assert len(calls) == 1
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_saved_history_filters_before_limit_and_preserves_owner_scope(postgres_harness, tmp_path):
    from datetime import UTC, datetime, timedelta

    from ac_platform.ask_dipak.models import AskDipakConversation

    async def exercise():
        setup = await _setup(postgres_harness, tmp_path)
        setup.settings.external_side_effects_hold = False
        install_ask_dipak_chat_http(
            setup.app, RouteContext(setup.settings, setup.require_actor, setup.sessions)
        )
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                # Save an answer in a thread older than all 101 recent threads.
                thread = str(uuid4())
                response = await client.post(
                    f"{BASE}/{thread}/messages",
                    json={"request_id": str(uuid4()), "text": "PB03"},
                    headers=WRITE,
                )
                assert response.status_code == 200
                original = response.json()
                message = original["messages"][-1]
                async with setup.sessions() as db, db.begin():
                    now = datetime.now(UTC) + timedelta(days=1)
                    db.add_all(
                        [
                            AskDipakConversation(
                                id=uuid4(),
                                tenant_id=setup.state.tenant_id,
                                person_id=setup.state.person_id,
                                title=f"Recent question {index}",
                                messages=[],
                                created_at=now,
                                updated_at=now,
                            )
                            for index in range(101)
                        ]
                    )
                recent = (await client.get(BASE)).json()["conversations"]
                assert len(recent) == 100 and thread not in {item["id"] for item in recent}
                assert (await client.get(f"{BASE}/saved")).json() == {"conversations": []}
                path = f"{BASE}/{thread}/messages/{message['id']}/saved"
                saved = await client.put(path, json={"saved": True}, headers=WRITE)
                assert saved.status_code == 200
                listed = await client.get(f"{BASE}/saved")
                assert listed.status_code == 200
                assert listed.headers["cache-control"] == "private, no-store"
                assert [item["id"] for item in listed.json()["conversations"]] == [thread]
                assert "messages" not in listed.json()["conversations"][0]
                assert saved.json()["messages"][-1] == {**message, "saved": True}
                assert saved.json()["updated_at"] == original["updated_at"]
                # Privacy and unknown-query rejection match the regular history API.
                (tmp_path / "stranger").mkdir()
                stranger = await _setup(postgres_harness, tmp_path / "stranger")
                try:
                    install_ask_dipak_chat_http(
                        stranger.app,
                        RouteContext(stranger.settings, stranger.require_actor, stranger.sessions),
                    )
                    async with httpx.AsyncClient(
                        transport=httpx.ASGITransport(app=stranger.app), base_url=ORIGIN
                    ) as other:
                        other.cookies.set(stranger.settings.session_cookie_name, stranger.token)
                        assert (await other.get(f"{BASE}/saved")).json() == {"conversations": []}
                finally:
                    await stranger.engine.dispose()
                assert (await client.get(f"{BASE}/saved?unknown=1")).status_code == 404
                await client.put(path, json={"saved": False}, headers=WRITE)
                assert (await client.get(f"{BASE}/saved")).json() == {"conversations": []}
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_practice_routes_resumed_seller_keyword_replies_to_provider(
    postgres_harness, tmp_path, monkeypatch
):
    from types import SimpleNamespace

    from ac_platform.provider_hub import features, mentor

    calls = []
    monkeypatch.setattr(features, "latest", lambda *args: SimpleNamespace(targets=["fake-route"]))
    monkeypatch.setattr(features, "from_settings", lambda settings: object())
    monkeypatch.setattr(
        mentor, "prepare", lambda *args, **kwargs: ((object(), lambda *a: None), object())
    )

    def fake_reply(runtime, **kwargs):
        calls.append(kwargs)
        return {"answer": "Fictional buyer: Why would a discount solve my concern?", "draft": True}

    monkeypatch.setattr(mentor, "reply", fake_reply)

    async def exercise():
        setup = await _setup(postgres_harness, tmp_path)
        setup.settings.external_side_effects_hold = False
        install_ask_dipak_chat_http(
            setup.app, RouteContext(setup.settings, setup.require_actor, setup.sessions)
        )
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                thread = str(uuid4())
                path = f"{BASE}/{thread}/messages"
                first = await client.post(
                    path, json={"request_id": str(uuid4()), "text": "PB03"}, headers=WRITE
                )
                assert first.status_code == 200
                practice = await client.post(
                    path,
                    json={
                        "request_id": str(uuid4()),
                        "text": (
                            "Practise this with me. Play a fictional buyer, one turn at a time."
                        ),
                        "after": first.json()["messages"][-1]["id"],
                    },
                    headers=WRITE,
                )
                assert practice.status_code == 200, practice.text
                assert len(calls) == 1
                assert practice.json()["messages"][-1]["practice"] is True
                # Resume from the DB rather than keeping planner state in memory.
                resumed = (await client.get(f"{BASE}/{thread}")).json()
                followup = {
                    "request_id": str(uuid4()),
                    "text": "I can offer a discount",
                    "after": resumed["messages"][-1]["id"],
                }
                response = await client.post(path, json=followup, headers=WRITE)
                assert response.status_code == 200, response.text
                answer = response.json()["messages"][-1]
                assert len(calls) == 2 and answer["source"] == "ai"
                assert answer["practice"] is True and answer["lesson_id"] == "PB03"
                assert "fictional buyer" in calls[-1]["question"]
                assert "I can offer a discount" in calls[-1]["question"]
                assert calls[-1]["history"] == resumed["messages"]
                assert "PB03" in calls[-1]["lessons"]
                assert (
                    await client.post(path, json=followup, headers=WRITE)
                ).json() == response.json()
                assert len(calls) == 2
                stopped = await client.post(
                    path,
                    json={
                        "request_id": str(uuid4()),
                        "text": "End practice",
                        "after": answer["id"],
                    },
                    headers=WRITE,
                )
                assert stopped.status_code == 200
                assert not stopped.json()["messages"][-1].get("practice")
                call_count = len(calls)
                ordinary = await client.post(
                    path,
                    json={
                        "request_id": str(uuid4()),
                        "text": "I can offer a discount",
                        "after": stopped.json()["messages"][-1]["id"],
                    },
                    headers=WRITE,
                )
                assert ordinary.status_code == 200
                # With AI on, an ordinary question after practice goes to the model,
                # grounded in the discount lesson first (owner, 12 Dec 2026).
                assert ordinary.json()["messages"][-1]["lesson_id"] == "PB05"
                assert len(calls) == call_count + 1
                assert "fictional buyer" not in calls[-1]["question"]
                assert next(iter(calls[-1]["lessons"])) == "PB05"
        finally:
            await setup.engine.dispose()

    run(exercise())


@pytest.mark.parametrize("delete_after_preview", [False, True])
def test_gemini_preview_reaches_asgi_before_completion_and_is_never_saved(
    postgres_harness, tmp_path, monkeypatch, delete_after_preview
):
    from threading import Event

    from ac_platform.provider_hub import mentor

    release = Event()
    calls = 0
    preview_text = "Ask what the customer compared your pricing with."
    final_text = preview_text + " Then clarify the budget before discussing changes."

    monkeypatch.setattr(mentor, "runtime_for", lambda _: object())
    monkeypatch.setattr(
        mentor, "prepare", lambda *args, **kwargs: ((object(), lambda *a: None), object())
    )

    def provider(runtime, *, preview, **kwargs):
        nonlocal calls
        calls += 1
        preview(preview_text)
        assert release.wait(10), "test did not unblock the synthetic provider"
        return {"answer": final_text, "draft": True}

    monkeypatch.setattr(mentor, "reply", provider)

    async def exercise():
        setup = await _setup(postgres_harness, tmp_path)
        setup.settings.external_side_effects_hold = False
        setup.settings.ask_dipak_gemini_enabled = True
        install_ask_dipak_chat_http(
            setup.app, RouteContext(setup.settings, setup.require_actor, setup.sessions)
        )
        first = asyncio.Event()

        async def capture(scope, receive, send):
            async def capture_send(message):
                body = message.get("body", b"")
                if b'"type": "preview"' in body:
                    assert preview_text.encode() in body
                    first.set()
                await send(message)

            await setup.app(scope, receive, capture_send)

        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=capture), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                thread = f"{BASE}/{uuid4()}"
                command = {
                    "request_id": str(uuid4()),
                    "text": "How should I handle a new competitor?",
                }
                response_task = asyncio.create_task(
                    client.post(
                        thread + "/messages",
                        json=command,
                        headers={**WRITE, "Accept": "text/event-stream"},
                    )
                )
                try:
                    await asyncio.wait_for(first.wait(), 5)
                    assert not response_task.done()
                    pending = await client.get(thread)
                    assert pending.json()["pending"] is True
                    assert preview_text not in pending.text
                    retry = await client.post(thread + "/messages", json=command, headers=WRITE)
                    assert retry.json() == pending.json()
                    if delete_after_preview:
                        assert (await client.delete(thread, headers=WRITE)).status_code == 200
                finally:
                    release.set()

                response = await asyncio.wait_for(response_task, 5)
                assert response.headers["content-type"].startswith("text/event-stream")
                assert response.headers["cache-control"] == "private, no-store, no-transform"
                frames = [json.loads(line[6:]) for line in response.text.splitlines() if line]
                assert frames[0] == {"type": "preview", "text": preview_text}
                visible = await client.get(thread)
                if delete_after_preview:
                    assert frames[1]["type"] == "error" and frames[1]["status"] == 404
                    assert visible.status_code == 404
                else:
                    assert frames[1] == {"type": "final", "conversation": visible.json()}
                    assert frames[1]["conversation"]["messages"][-1]["text"] == final_text
                assert len(frames) == 2 and calls == 1
        finally:
            release.set()
            await setup.engine.dispose()

    run(exercise())
