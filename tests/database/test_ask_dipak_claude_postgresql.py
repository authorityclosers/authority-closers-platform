"""Ask Dipak on Claude through the real hub: the saved choice, the money caps and the
stronger model. HTTP, the key and every question are synthetic."""

from __future__ import annotations

import json
from datetime import timedelta
from decimal import Decimal
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import insert, select, update

from ac_platform.ask_dipak import library
from ac_platform.integrations.models import IntegrationSecret
from ac_platform.lead_desk.ai_replies import companies
from ac_platform.provider_hub import features, mentor, mentor_claude
from ac_platform.provider_hub.adapters import Failure, HttpAdapter
from ac_platform.provider_hub.storage import ATTEMPTS
from tests.database.test_ai_release2_features_postgresql import MASTER, configured
from tests.database.test_call_data_postgresql import _call
from tests.database.test_call_data_postgresql import postgres_harness as postgres_harness


@pytest.fixture(autouse=True)
def _named(monkeypatch: pytest.MonkeyPatch) -> None:
    """As it will be once the privacy page and the iPhone app name Anthropic for Ask Dipak."""
    monkeypatch.setattr(companies, "ASK_DIPAK_ON_THE_PRIVACY_PAGE", ("gemini", "anthropic"))


def claude(
    harness: Any, tenant: UUID, seen: list[dict[str, Any]], *, written: int = 0
) -> features.Runtime:
    def handle(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        return httpx.Response(
            200,
            json={
                "content": [{"type": "text", "text": "Ask what he compares it with, then wait."}],
                "stop_reason": "end_turn",
                "usage": {
                    "input_tokens": 1000,
                    "cache_read_input_tokens": 0 if written else 20000,
                    "cache_creation_input_tokens": written,
                    "output_tokens": 200,
                },
            },
        )

    return features.Runtime(
        harness,
        tenant,
        "staging",
        lambda: MASTER,
        adapter=lambda c: HttpAdapter(
            c, transport=httpx.MockTransport(handle), resolve=lambda _: "93.184.216.34"
        ),
    )


def ask(runtime: Any, tenant: UUID, person: UUID, question: str, **more: Any) -> Any:
    return mentor.reply(
        runtime,
        tenant=tenant,
        person=person,
        question=question,
        lessons={"PB03": library.bundled().lessons["PB03"]},
        version=library.bundled().version,
        **more,
    )


def picked(harness: Any, *, models: list[str]) -> tuple[UUID, UUID, UUID]:
    seeded = _call(harness)
    tenant, person = seeded["owner"].tenant_id, seeded["owner"].person_id
    with harness.begin() as db:
        key = configured(db, tenant, "ask_dipak", "anthropic", model=mentor_claude.HAIKU)
        meta = db.scalar(select(IntegrationSecret.meta).where(IntegrationSecret.id == key))
        db.execute(
            update(IntegrationSecret)
            .where(IntegrationSecret.id == key)
            .values(meta={**meta, "models": models})
        )
    return tenant, person, key


BOTH = [mentor_claude.HAIKU, mentor_claude.SONNET]


def rows(harness: Any) -> Any:
    with harness.connect() as db:
        return db.execute(
            select(ATTEMPTS)
            .where(ATTEMPTS.c.feature == "ask_dipak")
            .order_by(ATTEMPTS.c.started_at)
        ).all()


def test_haiku_answers_and_each_answer_has_its_cost(postgres_harness: Any) -> None:
    tenant, person, _ = picked(postgres_harness, models=BOTH)
    seen: list[dict[str, Any]] = []
    runtime = claude(postgres_harness, tenant, seen)
    done = ask(runtime, tenant, person, "He says it is too costly. What do I say?")
    assert done["answer"] == "Ask what he compares it with, then wait."
    assert seen[0]["model"] == mentor_claude.HAIKU and len(seen[0]["system"]) == 2
    # What is kept is far under the 100,000 tokens where the price goes up.
    assert len(json.dumps(seen[0], ensure_ascii=False)) < 120_000
    (row,) = rows(postgres_harness)
    # 1,000 fresh at 0.10, 20,000 kept at 0.01, 200 out at 0.50 dollars a million.
    assert (row.model, row.cost_usd) == (mentor_claude.HAIKU, Decimal("0.0004"))
    with postgres_harness.connect() as db:
        assert mentor_claude.spent_usd(db, tenant, "staging") == Decimal("0.0004")
        assert mentor_claude.spent_usd(db, tenant, "production") == 0


def test_a_hard_question_goes_to_sonnet_only_where_the_key_has_it(postgres_harness: Any) -> None:
    question = "Make me a 30-day plan for new leads"
    tenant, person, key = picked(postgres_harness, models=BOTH)
    seen: list[dict[str, Any]] = []
    ask(claude(postgres_harness, tenant, seen), tenant, person, question)
    with postgres_harness.begin() as db:
        meta = db.scalar(select(IntegrationSecret.meta).where(IntegrationSecret.id == key))
        db.execute(
            update(IntegrationSecret)
            .where(IntegrationSecret.id == key)
            .values(meta={**meta, "models": [mentor_claude.HAIKU]})
        )
    ask(claude(postgres_harness, tenant, seen), tenant, person, question)
    assert [body["model"] for body in seen] == [mentor_claude.SONNET, mentor_claude.HAIKU]
    assert [row.model for row in rows(postgres_harness)] == [
        mentor_claude.SONNET,
        mentor_claude.HAIKU,
    ]


def test_call_data_is_refused_before_anything_is_sent(postgres_harness: Any) -> None:
    tenant, person, _ = picked(postgres_harness, models=BOTH)
    seen: list[dict[str, Any]] = []
    runtime = claude(postgres_harness, tenant, seen)
    with pytest.raises(Failure, match="feature_call_data_stays"):
        ask(runtime, tenant, person, "How was my last call?")
    with pytest.raises(Failure, match="feature_call_data_stays"):
        ask(
            runtime,
            tenant,
            person,
            "And then?",
            history=[{"role": "user", "text": "Read my transcript"}],
        )
    assert not seen and not rows(postgres_harness)


def test_the_total_stops_claude_and_the_present_provider_is_asked_again(
    postgres_harness: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    tenant, person, _ = picked(postgres_harness, models=BOTH)
    seen: list[dict[str, Any]] = []
    runtime = claude(postgres_harness, tenant, seen)
    ask(runtime, tenant, person, "He says it is too costly. What do I say?")
    settings = SimpleNamespace(
        operations_tenant_id=tenant, environment="staging", ask_dipak_gemini_enabled=True
    )
    monkeypatch.setattr(features, "from_settings", lambda _: "claude")
    monkeypatch.setattr(mentor, "runtime_for", lambda _: "present")

    def who(question: str) -> Any:
        with postgres_harness.connect() as db:
            return mentor.choose(settings, db, question=question)

    assert who("Too costly?") == "claude" and who("How was my last call?") == "present"
    # One old answer of 10 dollars, months ago: the total has no month and no reset.
    (row,) = rows(postgres_harness)
    with postgres_harness.begin() as db:
        db.execute(
            insert(ATTEMPTS).values(
                **{
                    **row._mapping,
                    "id": uuid4(),
                    "started_at": row.started_at - timedelta(days=90),
                    "cost_usd": Decimal(10),
                }
            )
        )
    assert who("Too costly?") == "present"
    with pytest.raises(Failure, match="feature_total_cap"):
        ask(runtime, tenant, person, "And if he still says no?")
    assert len(seen) == 1
