"""Real migrated PostgreSQL: Founders Brain v0 is off by default, the owner's answers are
kept as versioned company knowledge, and Ask Dipak puts the founder's answer first."""

from __future__ import annotations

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
            assert next(q for q in body["questions"] if q["id"] == "q118")["answer"] == answer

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

            # A seller's question that fits: the founder's answer first, then Dipak's.
            thread = str(uuid4())
            reply = await client.post(
                f"{CHAT}/{thread}/messages",
                json={"request_id": str(uuid4()), "text": "customer says another company is cheaper"},
                headers=WRITE,
            )
            assert reply.status_code == 200, reply.text
            messages = reply.json()["messages"]
            assert [m["role"] for m in messages] == ["user", "assistant", "assistant"]
            assert messages[1]["source"] == "founder"
            assert messages[1]["label"] == "Founder's answer"
            assert messages[1]["text"].startswith("Show the cost of the problem first")
            assert messages[2]["source"] != "founder"

            # Off again: the same question gets exactly what it got before the brain.
            async with setup.sessions() as db, db.begin():
                await founders_brain.set_enabled(db, tenant, False, None)
            other = await client.post(
                f"{CHAT}/{uuid4()}/messages",
                json={"request_id": str(uuid4()), "text": "customer says another company is cheaper"},
                headers=WRITE,
            )
            assert [m["role"] for m in other.json()["messages"]] == ["user", "assistant"]

    run(exercise())
