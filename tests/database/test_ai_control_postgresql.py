"""Real throwaway PostgreSQL, synthetic adapter: control auth, sealing, revisions, ledger."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import insert, select, update

from ac_platform.audit.models import AuditEvent
from ac_platform.conversation_intelligence.application import ConversationDenied
from ac_platform.identity.models import Session
from ac_platform.integrations.models import IntegrationSecret
from ac_platform.provider_hub.adapters import Answer, Failure, Usage
from ac_platform.provider_hub.control import Control
from ac_platform.provider_hub.keys import ProviderKeys
from ac_platform.provider_hub.storage import ATTEMPTS
from tests.database.test_conversation_reviews_postgresql import ReviewCase, run
from tests.database.test_conversation_reviews_postgresql import postgres_harness as postgres_harness
from tests.database.test_conversation_reviews_postgresql import review_case as review_case
from tests.database.test_provider_keys_postgresql import FIRST, PLATFORM, _settings_for


class Fake:
    def __init__(self, connection: Any) -> None:
        self.connection = connection

    def models(self) -> list[str]:
        return ["test-model"]

    def chat(self, request: Any) -> Answer:
        return Answer("OK", [], Usage(4, 2))


async def exercise(case: ReviewCase) -> None:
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
        "feature": "lead_desk_ai",
        "expected_revision": 0,
        "targets": [{"connection_id": saved["id"], "model": "test-model"}],
    }
    assert (await change("route", route))["revision"] == 1
    with pytest.raises(Failure, match="route_conflict"):
        await change("route", route)
    with pytest.raises(Failure, match="route_target_invalid"):
        await change("route", {**route, "expected_revision": 1, "targets": [*route["targets"]] * 2})
    for feature in ("call_facts", "call_report", "call_transcription", "ask_dipak"):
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
    assert view["usage"][0]["unknown_cost"] == 1
    assert view["execution"] == "pending_feature_plan_integration"
    assert next(f for f in view["features"] if f["id"] == "lead_desk_ai")["revision"] == 1
    await change("remove", {"provider": "openai"})
    with pytest.raises(Failure, match="route_target_invalid"):
        await change("route", {**route, "expected_revision": 1})


def test_control_account_can_test_save_route_and_disable_without_secret_output(
    review_case: ReviewCase,
) -> None:
    run(exercise(review_case))
