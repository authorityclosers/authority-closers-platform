"""Real throwaway PostgreSQL, synthetic adapter: control auth, sealing, revisions, ledger."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import insert, select, update

from ac_platform.audit.models import AuditEvent
from ac_platform.conversation_intelligence.application import ConversationDenied
from ac_platform.identity.models import Session
from ac_platform.integrations.models import IntegrationSecret
from ac_platform.provider_hub.adapters import Answer, Failure, Usage
from ac_platform.provider_hub.control import Control
from ac_platform.provider_hub.keys import ProviderKeys
from ac_platform.provider_hub.speech import MODELS, SpeechAdapter
from ac_platform.provider_hub.storage import ATTEMPTS
from tests.database.test_conversation_reviews_postgresql import ReviewCase, run
from tests.database.test_conversation_reviews_postgresql import postgres_harness as postgres_harness
from tests.database.test_conversation_reviews_postgresql import review_case as review_case
from tests.database.test_provider_keys_postgresql import FIRST, PLATFORM
from tests.database.test_provider_keys_postgresql import _settings_for as _base_settings_for


def _settings_for(case: ReviewCase) -> Any:
    return _base_settings_for(case).model_copy(update={"environment": "staging"})


class Fake:
    def __init__(self, connection: Any) -> None:
        self.connection = connection

    def models(self) -> list[str]:
        return ["test-model"]

    def chat(self, request: Any) -> Answer:
        return Answer("OK", [], Usage(4, 2))


async def exercise(case: ReviewCase, engine: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    async with case.sessions() as db, db.begin():
        await db.execute(
            update(Session)
            .where(Session.id == case.admin_actor.session_id)
            .values(created_at=datetime.now(UTC))
        )

    async def change(action: str, body: dict[str, Any], actor: Any = None) -> Any:
        async with case.sessions() as db, db.begin():
            service = Control(ProviderKeys(db, _settings_for(case), environ=PLATFORM))
            return await service.change(actor or case.admin_actor, action, body, adapter=Fake)

    body = {
        "provider": "openai",
        "kind": "openai",
        "key": FIRST,
        "model": "test-model",
        "models": ["test-model"],
    }
    with pytest.raises(Failure, match="test_required"):
        await change("save", {**body, "receipt": "invalid"})
    assert (await change("discover", body))["models"] == ["test-model"]
    tested = await change("test", body)
    body["receipt"] = tested["receipt"]
    for changed in ({"key": "a-different-fictional-key"}, {"model": "other-model"}):
        with pytest.raises(Failure, match="test_required"):
            await change("save", {**body, **changed})
    saved = await change("save", body)
    assert FIRST not in str(saved) and saved["hint"] == FIRST[-4:]
    with pytest.raises(ConversationDenied):
        await change("save", body, case.foreign_actor)
    route = {
        "feature": "call_data.fast",
        "expected_revision": 0,
        "targets": [{"connection_id": saved["id"], "model": "test-model"}],
    }
    from ac_platform.integrations import sealed
    from ac_platform.provider_hub import features

    class FeatureFake(Fake):
        def chat(self, request: Any) -> Answer:
            return Answer('{"facts":[]}' if request.schema else "Synthetic draft", [], Usage(4, 2))

    runtime = features.Runtime(
        engine,
        case.operations_tenant_id,
        _settings_for(case).environment,
        lambda: sealed.load_key(PLATFORM),
        adapter=FeatureFake,
    )
    monkeypatch.setattr(features, "from_settings", lambda _: runtime)
    with pytest.raises(Failure, match="save_route_before_test"):
        await change("feature_test", {"feature": "call_data.fast", "expected_revision": 0})
    assert (await change("route", route))["revision"] == 1
    feature_test = await change(
        "feature_test", {"feature": "call_data.fast", "expected_revision": 1}
    )
    assert feature_test["ok"] is True and feature_test["model"] == "test-model"
    assert FIRST not in str(feature_test)
    assert (await change("route", {**route, "feature": "ask_dipak"}))["revision"] == 1
    draft_test = await change("feature_test", {"feature": "ask_dipak", "expected_revision": 1})
    assert draft_test["ok"] is True and FIRST not in str(draft_test)
    with pytest.raises(Failure, match="save_route_before_test"):
        await change("feature_test", {"feature": "call_data.fast", "expected_revision": 2})
    with pytest.raises(Failure, match="feature_uses_default"):
        await change("feature_test", {"feature": "call_report", "expected_revision": 1})
    with pytest.raises(Failure, match="route_conflict"):
        await change("route", route)
    with pytest.raises(Failure, match="route_invalid"):
        await change("route", {**route, "expected_revision": 1, "targets": [*route["targets"]] * 2})
    for feature in ("call_facts", "call_report", "call_transcription", "lead_desk_ai"):
        with pytest.raises(Failure, match="route_requires_feature_activation"):
            await change("route", {**route, "feature": feature})
    async with case.sessions() as db, db.begin():
        await db.execute(
            insert(ATTEMPTS).values(
                id=uuid4(),
                tenant_id=case.operations_tenant_id,
                environment=_settings_for(case).environment,
                feature="lead_desk_ai",
                connection_id=UUID(saved["id"]),
                model="test-model",
                route_revision=1,
                started_at=datetime.now(UTC),
                outcome="succeeded",
                input_tokens=4,
                output_tokens=2,
            )
        )
    async with case.sessions() as db, db.begin():
        view = await Control(ProviderKeys(db, _settings_for(case), environ=PLATFORM)).view(
            case.admin_actor
        )
        events = (
            await db.scalars(select(AuditEvent).where(AuditEvent.action.like("admin.ai.%")))
        ).all()
        row = await db.get(IntegrationSecret, UUID(saved["id"]))
    assert FIRST not in str(view) and all(FIRST not in str(e.payload) for e in events)
    assert row is not None and row.sealed.startswith("v2.") and FIRST not in row.sealed
    assert all(row["unknown_cost"] == 1 for row in view["usage"])
    assert view["execution"] == "two_feature_preferences"
    assert {f["id"] for f in view["features"] if f["selectable"]} == {"ask_dipak", "call_data.fast"}
    assert next(f for f in view["features"] if f["id"] == "call_data.fast")["revision"] == 1
    await change("remove", {"provider": "openai"})
    async with case.sessions() as db, db.begin():
        retired_view = await Control(ProviderKeys(db, _settings_for(case), environ=PLATFORM)).view(
            case.admin_actor
        )
    assert all(row["provider"] == "openai" for row in retired_view["usage"])
    assert FIRST not in str(retired_view)
    with pytest.raises(Failure, match="route_target_invalid"):
        await change("route", {**route, "expected_revision": 1})


def test_control_account_can_test_save_route_and_disable_without_secret_output(
    review_case: ReviewCase,
    postgres_harness: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    run(exercise(review_case, postgres_harness, monkeypatch))


@pytest.mark.parametrize("provider", MODELS)
def test_control_speech_probe_save_receipt_and_safe_projection(
    review_case: ReviewCase,
    provider: str,
    caplog: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def speech_exercise() -> None:
        case = review_case
        model = next(iter(MODELS[provider]))
        seen = []

        def handle(request: httpx.Request) -> httpx.Response:
            seen.append(request)
            assert FIRST not in str(request.url)
            return httpx.Response(
                200,
                json={"text": ""}
                if provider == "elevenlabs"
                else {"results": {"channels": [{"alternatives": [{"transcript": ""}]}]}},
            )

        def adapter(connection: Any) -> SpeechAdapter:
            return SpeechAdapter(
                connection, transport=httpx.MockTransport(handle), resolve=lambda _: "93.184.216.34"
            )

        monkeypatch.setattr("ac_platform.provider_hub.control.SpeechAdapter", adapter)

        async with case.sessions() as db, db.begin():
            await db.execute(
                update(Session)
                .where(Session.id == case.admin_actor.session_id)
                .values(created_at=datetime.now(UTC))
            )

        async def change(action: str, body: dict[str, Any]) -> Any:
            async with case.sessions() as db, db.begin():
                return await Control(
                    ProviderKeys(db, _settings_for(case), environ=PLATFORM)
                ).change(case.admin_actor, action, body)

        body = {"provider": provider, "kind": provider, "key": FIRST, "model": model}
        with pytest.raises(Failure, match="test_required"):
            await change("save", {**body, "receipt": "invalid"})
        with pytest.raises(Failure, match="provider_speech_model_unsupported"):
            await change("test", {**body, "model": "unsupported-speech-model"})
        tested = await change("test", body)
        assert tested["ok"] is True
        assert tested["input_tokens"] is None and tested["output_tokens"] is None
        saved = await change("save", {**body, "receipt": tested["receipt"]})
        with pytest.raises(Failure, match="test_required"):
            await change(
                "save", {**body, "receipt": tested["receipt"], "key": "changed-synthetic-key"}
            )
        async with case.sessions() as db, db.begin():
            view = await Control(ProviderKeys(db, _settings_for(case), environ=PLATFORM)).view(
                case.admin_actor
            )
        revision = next(f["revision"] for f in view["features"] if f["id"] == "call_data.fast")
        with pytest.raises(Failure, match="route_requires_native_audio"):
            await change(
                "route",
                {
                    "feature": "call_data.fast",
                    "expected_revision": revision,
                    "targets": [{"connection_id": saved["id"], "model": model}],
                },
            )
        async with case.sessions() as db, db.begin():
            service = Control(ProviderKeys(db, _settings_for(case), environ=PLATFORM))
            view = await service.view(case.admin_actor)
            row = await db.get(IntegrationSecret, UUID(saved["id"]))
            events = (
                await db.scalars(select(AuditEvent).where(AuditEvent.action.like("admin.ai.%")))
            ).all()
        assert row is not None and row.sealed.startswith("v2.")
        assert row.meta["models"] == [model] and row.meta["tested"] is True
        assert (
            FIRST
            not in str(view)
            + str(saved)
            + str(tested)
            + str([e.payload for e in events])
            + caplog.text
        )
        assert len(seen) == 1
        await change("remove", {"provider": provider})

    run(speech_exercise())
