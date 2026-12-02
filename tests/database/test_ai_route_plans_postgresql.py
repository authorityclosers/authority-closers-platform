"""Real route/key/attempt storage and mocked HTTP; no feature activation implied."""

from __future__ import annotations

import json
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import event, insert, select, update

from ac_platform.integrations import sealed
from ac_platform.integrations.models import IntegrationSecret
from ac_platform.provider_hub import envelope, plans
from ac_platform.provider_hub.adapters import (
    BASES,
    Connection,
    Failure,
    HttpAdapter,
    Request,
)
from ac_platform.provider_hub.plans import Candidate, Grant, Plan, Source
from ac_platform.provider_hub.storage import ATTEMPTS, ROUTES
from ac_platform.tenancy.models import Tenant
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness

NOW = datetime(2026, 12, 2, tzinfo=UTC)
KEY = "fictional-route-only-credential"  # noqa: S105 - synthetic fixture
MASTER = sealed.SealKey(b"m" * 32, "0" * 16)
FEATURES = (
    "call_facts",
    "call_report",
    "pointer_review",
    "brain4_shadow",
    "call_data.fast",
    "call_data.deep",
    "lead_desk_ai",
    "partner_quote_facts",
)


@pytest.fixture
def postgres_harness() -> Any:
    yield from _postgres_harness.__wrapped__()  # type: ignore[attr-defined]


@dataclass
class Case:
    engine: Any
    tenant: UUID
    source: Source
    request: Request
    identifiers: list[UUID]
    grant: Grant

    def authorize(self, database: Any, source: Source, candidate: Candidate) -> Grant:
        assert source == self.source
        assert candidate.connection_id in self.identifiers
        return self.grant

    def resolve(self, **changes: Any) -> Plan:
        with self.engine.begin() as database:
            result = plans.resolve(
                database,
                operations_tenant_id=self.tenant,
                environment="staging",
                source=self.source,
                request=self.request,
                authorize=self.authorize,
                now=NOW,
                **changes,
            )
        assert result is not None
        return result

    def open_key(self, row: Any, environment: str) -> str:
        assert row.id in self.identifiers
        return envelope.unseal(MASTER, row, environment).decode()

    def rows(self) -> list[Any]:
        with self.engine.connect() as database:
            return list(database.execute(select(ATTEMPTS).order_by(ATTEMPTS.c.started_at)).all())


def setup(
    engine: Any, *, feature: str = "lead_desk_ai", kinds: tuple[str, ...] = ("openai",)
) -> Case:
    tenant, data_tenant = uuid4(), uuid4()
    identifiers = [uuid4() for _ in kinds]
    case = Case(
        engine,
        tenant,
        Source(data_tenant, feature, "a" * 64),
        Request("old-native-model", [{"role": "user", "content": "synthetic only"}], max_tokens=20),
        identifiers,
        Grant(
            "b" * 64,
            int((NOW + timedelta(hours=1)).timestamp()),
            10000,
            20,
            Decimal(1),
            Decimal(2),
            Decimal(8),
        ),
    )
    with engine.begin() as database:
        for identifier in (tenant, data_tenant):
            database.execute(
                insert(Tenant).values(id=identifier, slug=str(identifier), name="Synthetic")
            )
        for identifier, kind in zip(identifiers, kinds, strict=True):
            database.execute(
                insert(IntegrationSecret).values(
                    id=identifier,
                    tenant_id=tenant,
                    purpose="provider_key",
                    sealed=envelope.seal(
                        MASTER,
                        secret_id=identifier,
                        tenant_id=tenant,
                        environment="staging",
                        value=KEY,
                    ),
                    seal_key_id=MASTER.key_id,
                    hint=KEY[-4:],
                    created_at=NOW,
                    meta={
                        "provider": "custom" if kind == "openai_compatible" else kind,
                        "kind": kind,
                        "base_url": BASES.get(kind, "https://custom.example/v1"),
                        "models": ["chosen-model"],
                        "tested": True,
                        "environment": "staging",
                    },
                )
            )
        database.execute(
            insert(ROUTES).values(
                id=uuid4(),
                tenant_id=tenant,
                environment="staging",
                feature=feature,
                revision=1,
                targets=[
                    {"connection_id": str(identifier), "model": "chosen-model"}
                    for identifier in identifiers
                ],
                created_at=NOW,
            )
        )
    return case


def response(kind: str) -> dict[str, Any]:
    if kind == "gemini":
        return {
            "candidates": [{"content": {"parts": [{"text": '{"ok":true}'}]}}],
            "usageMetadata": {"promptTokenCount": 100, "candidatesTokenCount": 10},
        }
    if kind == "anthropic":
        return {
            "content": [{"type": "text", "text": '{"ok":true}'}],
            "usage": {"input_tokens": 100, "output_tokens": 10},
        }
    return {
        "choices": [{"message": {"content": '{"ok":true}'}, "finish_reason": "stop"}],
        "usage": {"prompt_tokens": 100, "completion_tokens": 10},
    }


def execute(case: Case, plan: Plan, handler: Any, **changes: Any) -> plans.Receipt:
    options = {
        "source": case.source,
        "authorize": case.authorize,
        "open_key": case.open_key,
        "clock": lambda: NOW,
        "adapter": lambda connection: HttpAdapter(
            connection,
            transport=httpx.MockTransport(lambda request: handler(connection, request)),
            resolve=lambda host: "8.8.8.8",
        ),
        **changes,
    }
    return plans.execute(case.engine, plan, case.request, **options)


@pytest.mark.parametrize("kind", ["openai", "gemini", "anthropic", "xai", "openai_compatible"])
@pytest.mark.parametrize("feature", FEATURES)
def test_approved_changed_destination_has_actual_model_price_and_attempt_receipt(
    postgres_harness: Any,
    feature: str,
    kind: str,
    caplog: Any,
) -> None:
    case = setup(postgres_harness, feature=feature, kinds=(kind,))
    plan = case.resolve()
    assert plan.ceiling_usd == 1 and not case.rows()
    calls = []

    def handler(connection: Connection, request: httpx.Request) -> httpx.Response:
        calls.append(request)
        assert case.rows()[0].outcome == "started"  # durable before HTTP
        payload = json.loads(request.content)
        assert payload.get("model", "chosen-model") == "chosen-model"
        return httpx.Response(200, json=response(kind))

    receipt = execute(case, plan, handler)
    assert len(calls) == 1
    assert receipt.actual.provider == ("custom" if kind == "openai_compatible" else kind)
    assert receipt.actual.model == "chosen-model"
    assert receipt.cost_usd == Decimal("0.00028")
    assert json.loads(receipt.answer.text) == {"ok": True}
    row = case.rows()[0]
    assert row.connection_id == receipt.actual.connection_id == case.identifiers[0]
    assert row.model == "chosen-model" and row.route_revision == 1
    assert row.outcome == "succeeded" and row.cost_usd == receipt.cost_usd
    assert KEY not in repr(plan) + repr(receipt) + caplog.text
    assert "synthetic only" not in repr(plan) + repr(receipt) + caplog.text


def test_fallback_is_approved_before_admission_and_never_selects_new_route(
    postgres_harness: Any,
) -> None:
    case = setup(postgres_harness, kinds=("openai", "anthropic"))
    approved = []

    def authorize(database: Any, source: Source, candidate: Candidate) -> Grant:
        approved.append(candidate.connection_id)
        return case.authorize(database, source, candidate)

    with case.engine.begin() as database:
        plan = plans.resolve(
            database,
            operations_tenant_id=case.tenant,
            environment="staging",
            source=case.source,
            request=case.request,
            authorize=authorize,
            now=NOW,
        )
        database.execute(
            insert(ROUTES).values(
                id=uuid4(),
                tenant_id=case.tenant,
                environment="staging",
                feature=case.source.feature,
                revision=2,
                targets=[],
                created_at=NOW,
            )
        )
    assert plan is not None
    assert approved == case.identifiers and plan.ceiling_usd == 2
    calls = []

    def handler(connection: Connection, request: httpx.Request) -> httpx.Response:
        calls.append(connection.kind)
        return (
            httpx.Response(429, json={})
            if connection.kind == "openai"
            else httpx.Response(200, json=response(connection.kind))
        )

    receipt = execute(case, plan, handler)
    assert calls == ["openai", "anthropic"]
    assert receipt.actual.connection_id == case.identifiers[1]
    assert receipt.cost_usd is None  # rejection without billing usage is unknown
    assert [a.outcome for a in receipt.attempts] == ["provider_http_429", "succeeded"]
    assert {row.route_revision for row in case.rows()} == {1}


@pytest.mark.parametrize(
    "change", ["retired", "model", "environment", "kind", "ciphertext", "authority", "expired"]
)
def test_dispatch_rechecks_exact_source_approval_and_credential_before_opening_key(
    postgres_harness: Any,
    change: str,
) -> None:
    case = setup(postgres_harness)
    plan = case.resolve()
    if change == "authority":
        case.grant = replace(case.grant, authority_sha256="c" * 64)
    elif change != "expired":
        with case.engine.begin() as database:
            if change == "retired":
                values: dict[str, Any] = {"retired_at": NOW, "retired_by": "synthetic"}
            elif change == "ciphertext":
                values = {"sealed": "changed-ciphertext"}
            else:
                meta = dict(
                    database.scalar(
                        select(IntegrationSecret.meta).where(
                            IntegrationSecret.id == case.identifiers[0]
                        )
                    )
                )
                meta[{"model": "models", "environment": "environment", "kind": "kind"}[change]] = (
                    []
                    if change == "model"
                    else "production"
                    if change == "environment"
                    else "gemini"
                )
                values = {"meta": meta}
            database.execute(
                update(IntegrationSecret)
                .where(IntegrationSecret.id == case.identifiers[0])
                .values(**values)
            )
    with pytest.raises(plans.ExecutionFailure):
        execute(
            case,
            plan,
            lambda *args: pytest.fail("must not dispatch"),
            open_key=lambda *args: pytest.fail("must not decrypt"),
            clock=(lambda: NOW + timedelta(days=1)) if change == "expired" else lambda: NOW,
        )
    assert not case.rows()


@pytest.mark.parametrize("change", ["source", "tenant", "feature", "messages", "tokens", "schema"])
def test_bound_request_cannot_be_reused_for_another_source_or_operation(
    postgres_harness: Any,
    change: str,
) -> None:
    case = setup(postgres_harness)
    plan = case.resolve()
    source = case.source
    if change in {"source", "tenant", "feature"}:
        source = replace(
            source,
            **{
                "source": {"source_sha256": "d" * 64},
                "tenant": {"tenant_id": uuid4()},
                "feature": {"feature": "call_data.deep"},
            }[change],
        )
    else:
        case.request = replace(
            case.request,
            **{
                "messages": {"messages": [{"role": "user", "content": "changed"}]},
                "tokens": {"max_tokens": 19},
                "schema": {"schema": {"type": "object"}},
            }[change],
        )
    with pytest.raises(Failure, match="route_plan_mismatch"):
        execute(case, plan, lambda *args: pytest.fail("must not dispatch"), source=source)
    assert not case.rows()


@pytest.mark.parametrize("mode", ["unknown", "denied_fallback", "price", "scope", "bounds"])
def test_unapproved_or_mispriced_draft_fails_before_paid_admission(
    postgres_harness: Any,
    mode: str,
) -> None:
    case = setup(postgres_harness, kinds=("openai", "anthropic"))
    with case.engine.begin() as database:
        if mode == "unknown":
            database.execute(update(IntegrationSecret).values(retired_at=NOW, retired_by="fixture"))
        elif mode == "scope":
            database.execute(update(IntegrationSecret).values(tenant_id=case.source.tenant_id))
        elif mode == "price":
            database.execute(
                update(ROUTES).values(
                    targets=[
                        {
                            "connection_id": str(case.identifiers[0]),
                            "model": "chosen-model",
                            "input_rate": "0",
                        }
                    ]
                )
            )
    if mode == "bounds":
        case.grant = replace(case.grant, max_output_tokens=1)

    def authorize(database: Any, source: Source, candidate: Candidate) -> Grant:
        if mode == "denied_fallback" and candidate.connection_id == case.identifiers[1]:
            raise Failure("source_destination_not_approved")
        return case.authorize(database, source, candidate)

    with case.engine.begin() as database, pytest.raises(Failure):
        plans.resolve(
            database,
            operations_tenant_id=case.tenant,
            environment="staging",
            source=case.source,
            request=case.request,
            authorize=authorize,
            now=NOW,
        )
    assert not case.rows()


@pytest.mark.parametrize("status", [401, 500, 302, 429])
def test_only_explicit_retryable_rejections_can_use_a_preapproved_fallback(
    postgres_harness: Any,
    status: int,
) -> None:
    case = setup(postgres_harness, kinds=("openai", "anthropic"))
    calls = []

    def handler(connection: Connection, request: httpx.Request) -> httpx.Response:
        calls.append(connection.kind)
        return httpx.Response(
            status if connection.kind == "openai" else 200,
            json={} if connection.kind == "openai" else response(connection.kind),
        )

    if status == 429:
        execute(case, case.resolve(), handler)
        assert len(calls) == 2
    else:
        with pytest.raises(plans.ExecutionFailure):
            execute(case, case.resolve(), handler)
        assert len(calls) == 1
    assert all(row.finished_at is not None for row in case.rows())


def test_timeout_records_uncertain_attempt_without_running_fallback(postgres_harness: Any) -> None:
    case = setup(postgres_harness, kinds=("openai", "anthropic"))

    def handler(connection: Connection, request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout(KEY)

    with pytest.raises(plans.ExecutionFailure) as caught:
        execute(case, case.resolve(), handler)
    assert len(caught.value.attempts) == len(case.rows()) == 1
    assert caught.value.attempts[0].cost_usd is None
    assert KEY not in str(caught.value)


@pytest.mark.parametrize("reflection", ["text", "encoded_json", "encoded_tool", "finish", "loader"])
def test_secret_reflections_and_loader_errors_stay_out_of_receipts_and_logs(
    postgres_harness: Any,
    reflection: str,
    caplog: Any,
) -> None:
    case = setup(postgres_harness)

    def handler(connection: Connection, request: httpx.Request) -> httpx.Response:
        data = response("openai")
        choice = data["choices"][0]
        encoded = "".join("\\u" + format(ord(char), "04x") for char in KEY)
        if reflection == "finish":
            choice["finish_reason"] = KEY
        elif reflection == "encoded_tool":
            choice["message"]["tool_calls"] = [
                {
                    "type": "function",
                    "function": {"name": "synthetic", "arguments": '{"value":"' + encoded + '"}'},
                }
            ]
        else:
            choice["message"]["content"] = (
                '{"value":"' + encoded + '"}' if reflection == "encoded_json" else KEY
            )
        return httpx.Response(200, json=data)

    def loader(row: Any, environment: str) -> str:
        if reflection == "loader":
            raise ValueError(KEY)
        return case.open_key(row, environment)

    with pytest.raises(plans.ExecutionFailure) as caught:
        execute(case, case.resolve(), handler, open_key=loader)
    assert len(caught.value.attempts) == 1
    assert KEY not in str(caught.value) + repr(caught.value.attempts) + caplog.text + str(
        case.rows()
    )


@pytest.mark.parametrize("phase", ["begin", "finish"])
def test_ledger_failure_prevents_unrecorded_dispatch_or_fallback(
    postgres_harness: Any,
    phase: str,
) -> None:
    case = setup(postgres_harness, kinds=("openai", "anthropic"))
    plan = case.resolve()
    calls = []

    def fail_write(
        connection: Any,
        cursor: Any,
        statement: str,
        parameters: Any,
        context: Any,
        executemany: Any,
    ) -> None:
        prefix = (
            "INSERT INTO ai_provider_attempts"
            if phase == "begin"
            else "UPDATE ai_provider_attempts"
        )
        if statement.startswith(prefix):
            raise ValueError(KEY)

    def handler(connection: Connection, request: httpx.Request) -> httpx.Response:
        calls.append(connection.kind)
        return httpx.Response(429, json={})

    event.listen(case.engine, "before_cursor_execute", fail_write)
    try:
        with pytest.raises(plans.ExecutionFailure) as caught:
            execute(case, plan, handler)
    finally:
        event.remove(case.engine, "before_cursor_execute", fail_write)
    assert len(calls) == (0 if phase == "begin" else 1)
    assert KEY not in str(caught.value) + repr(caught.value.attempts)
    assert len(case.rows()) == len(calls)
    if calls:
        assert case.rows()[0].outcome == "started" and case.rows()[0].finished_at is None


def test_actual_cost_bound_failure_keeps_usage_and_does_not_try_another_provider(
    postgres_harness: Any,
) -> None:
    case = setup(postgres_harness, kinds=("openai", "anthropic"))
    case.grant = replace(case.grant, max_cost_usd=Decimal("0.00001"))
    with pytest.raises(plans.ExecutionFailure, match="route_cost_bound_exceeded") as caught:
        execute(
            case,
            case.resolve(),
            lambda connection, request: httpx.Response(200, json=response(connection.kind)),
        )
    assert len(caught.value.attempts) == 1
    row = case.rows()[0]
    assert row.cost_usd == Decimal("0.00028") and row.input_tokens == 100
    assert caught.value.attempts[0].cost_usd == row.cost_usd


def test_replaying_accepted_plan_cannot_send_another_paid_request(postgres_harness: Any) -> None:
    case = setup(postgres_harness)
    plan = case.resolve()
    receipt = execute(
        case, plan, lambda connection, request: httpx.Response(200, json=response(connection.kind))
    )
    with pytest.raises(plans.ExecutionFailure, match="route_dispatch_unavailable"):
        execute(
            case,
            plan,
            lambda *args: pytest.fail("accepted plan already dispatched"),
            open_key=lambda *args: pytest.fail("must not reopen dispatched key"),
        )
    assert len(case.rows()) == 1 and case.rows()[0].id == receipt.attempts[0].id


def test_output_bound_failure_preserves_actual_usage_without_fallback(
    postgres_harness: Any,
) -> None:
    case = setup(postgres_harness, kinds=("openai", "anthropic"))

    def handler(connection: Connection, request: httpx.Request) -> httpx.Response:
        data = response("openai")
        data["usage"]["completion_tokens"] = 30
        return httpx.Response(200, json=data)

    with pytest.raises(plans.ExecutionFailure, match="route_output_bound_exceeded") as caught:
        execute(case, case.resolve(), handler)
    assert len(case.rows()) == len(caught.value.attempts) == 1
    assert case.rows()[0].output_tokens == 30


def test_fallback_retired_after_primary_rejection_is_not_replaced_by_latest_key(
    postgres_harness: Any,
) -> None:
    case = setup(postgres_harness, kinds=("openai", "anthropic"))
    opened = []

    def loader(row: Any, environment: str) -> str:
        opened.append(row.id)
        return case.open_key(row, environment)

    def handler(connection: Connection, request: httpx.Request) -> httpx.Response:
        with case.engine.begin() as database:
            database.execute(
                update(IntegrationSecret)
                .where(IntegrationSecret.id == case.identifiers[1])
                .values(retired_at=NOW, retired_by="fixture")
            )
        return httpx.Response(429, json={})

    with pytest.raises(plans.ExecutionFailure) as caught:
        execute(case, case.resolve(), handler, open_key=loader)
    assert opened == [case.identifiers[0]]
    assert len(caught.value.attempts) == len(case.rows()) == 1


def test_no_route_and_explicit_empty_revision_keep_legacy_default(
    postgres_harness: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    case = setup(postgres_harness)
    monkeypatch.setattr(
        envelope, "unseal", lambda *args: pytest.fail("planning must not open keys")
    )
    plan = case.resolve()
    assert plan.source == case.source
    with case.engine.begin() as database:
        database.execute(
            insert(ROUTES).values(
                id=uuid4(),
                tenant_id=case.tenant,
                environment="staging",
                feature=case.source.feature,
                revision=2,
                targets=[],
                created_at=NOW,
            )
        )
        for tenant, environment in (
            (case.tenant, "staging"),
            (uuid4(), "staging"),
            (case.tenant, "production"),
        ):
            assert (
                plans.resolve(
                    database,
                    operations_tenant_id=tenant,
                    environment=environment,
                    source=case.source,
                    request=case.request,
                    authorize=lambda *args: pytest.fail("unconfigured route must keep default"),
                    now=NOW,
                )
                is None
            )
    assert not case.rows()


@pytest.mark.parametrize(
    "feature,operation,kind",
    [
        ("one_pass.transcription", "gemini_native", "gemini"),
        ("one_pass.analysis", "gemini_native", "gemini"),
        ("call_transcription", "speech", "deepgram"),
    ],
)
def test_native_plans_require_a_native_executor_without_opening_keys_or_recording_paid_attempts(
    postgres_harness: Any,
    feature: str,
    operation: Any,
    kind: str,
) -> None:
    case = setup(postgres_harness, kinds=(kind,))
    case.source = Source(case.source.tenant_id, feature, case.source.source_sha256, operation)
    with case.engine.begin() as database:
        database.execute(update(ROUTES).values(feature=feature))
    plan = case.resolve()
    with pytest.raises(Failure, match="route_requires_native_executor"):
        execute(
            case,
            plan,
            lambda *args: pytest.fail("native contract must not be translated"),
            open_key=lambda *args: pytest.fail("must not open a key"),
        )
    assert not case.rows()
