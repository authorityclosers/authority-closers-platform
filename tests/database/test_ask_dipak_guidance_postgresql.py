"""Real private chat persistence with a fake provider; never sends a model request."""

from types import SimpleNamespace
from typing import Any, cast
from uuid import uuid4

import httpx
import pytest

from ac_platform.ask_dipak.chat_http import install_ask_dipak_chat_http
from ac_platform.http.routes import RouteContext
from tests.database.test_ask_dipak_chat_postgresql import BASE, WRITE
from tests.database.test_ask_dipak_chat_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.unit.ask_dipak.test_chat_guidance_intent import (
    QUESTIONS,
    QUOTED_CONTEXTS,
    SUFFIX_NEGATIONS,
)


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


@pytest.mark.parametrize(
    "item,active",
    [pytest.param(item, False, id=item["id"]) for item in QUESTIONS + QUOTED_CONTEXTS]
    + [
        pytest.param(item, active, id=f"{item['id']}-{'resumed' if active else 'fresh'}")
        for item in SUFFIX_NEGATIONS
        for active in (False, True)
    ],
)
def test_guidance_preserves_exact_question_through_provider_and_private_reload(
    postgres_harness, tmp_path, monkeypatch, item, active
):
    from ac_platform.provider_hub import features, mentor

    prepared, replied = [], []
    monkeypatch.setattr(features, "latest", lambda *args: SimpleNamespace(targets=["fake-route"]))
    monkeypatch.setattr(features, "from_settings", lambda settings: object())

    def prepare(*args, **kwargs):
        prepared.append(kwargs)
        return ((object(), lambda *a: None), object())

    def reply(runtime, **kwargs):
        replied.append(kwargs)
        return {
            "answer": "Ask one neutral question; do not assume an unprovided fact.",
            "draft": True,
        }

    monkeypatch.setattr(mentor, "prepare", prepare)
    monkeypatch.setattr(mentor, "reply", reply)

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
                after = None
                if active:
                    first = await client.post(
                        f"{BASE}/{thread}/messages",
                        json={"request_id": str(uuid4()), "text": "Play a fictional buyer"},
                        headers=WRITE,
                    )
                    assert first.status_code == 200, first.text
                    assert first.json()["messages"][-1]["practice"]
                    after = first.json()["messages"][-1]["id"]
                response = await client.post(
                    f"{BASE}/{thread}/messages",
                    json={
                        "request_id": str(uuid4()),
                        "text": item["text"],
                        "language": item["language"],
                        "after": after,
                    },
                    headers=WRITE,
                )
                assert response.status_code == 200, response.text
                body = response.json()
                answer = body["messages"][-1]
                assert answer["source"] == "ai"
                assert answer["label"] == "Dipak (AI) · Sample guidance"
                assert answer["language"] == item["language"]
                assert not answer.get("practice")
                assert len(prepared) == len(replied) == (2 if active else 1)
                for call in (prepared[-1], replied[-1]):
                    assert call["question"] == f"Reply in {item['language']}. {item['text']}"
                    assert call["tenant"] == setup.state.tenant_id
                    assert call["person"] == setup.state.person_id
                    assert len(call["history"]) == (2 if active else 0)
                    assert set(call["lessons"]) == set(answer["lesson_ids"])
                resumed = await client.get(f"{BASE}/{thread}")
                assert resumed.status_code == 200 and resumed.json() == body
                assert not resumed.json()["messages"][-1].get("practice")
                # A private reload must not make the incorrect buyer marker sticky.
                followup = "Write one more neutral seller follow-up without inventing facts."
                continued = await client.post(
                    f"{BASE}/{thread}/messages",
                    json={
                        "request_id": str(uuid4()),
                        "text": followup,
                        "language": item["language"],
                        "after": answer["id"],
                    },
                    headers=WRITE,
                )
                assert continued.status_code == 200, continued.text
                assert not continued.json()["messages"][-1].get("practice")
                assert len(prepared) == len(replied) == (3 if active else 2)
                for call in (prepared[-1], replied[-1]):
                    assert call["question"] == f"Reply in {item['language']}. {followup}"
        finally:
            await setup.engine.dispose()

    run(exercise())
