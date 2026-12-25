"""Real queued lead replies through admission, isolated protocol and settlement.

Disposable PostgreSQL, synthetic business/messages and mocked provider HTTP only.
No direct model.complete shortcut: exercise the runner's actual thinking_pass.
"""

from __future__ import annotations

import asyncio
import json
from datetime import timedelta
from decimal import Decimal
from typing import Any
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from ac_platform.ai_spend import ledger
from ac_platform.audit.models import AuditEvent
from ac_platform.audit.service import verify_audit_chain
from ac_platform.integrations.models import IntegrationSecret
from ac_platform.lead_desk.ai_replies import admin_settings, cli, companies, rules
from ac_platform.lead_desk.models import (
    Lead,
    LeadAiReply,
    LeadAiSettings,
    LeadDeskSettings,
    LeadSocialAccount,
    LeadSocialMessage,
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
)
from ac_platform.provider_hub import lead_replies as hub
from ac_platform.provider_hub import text_worker
from ac_platform.provider_hub.adapters import BASES, HttpAdapter
from ac_platform.provider_hub.storage import ROUTES
from tests.database.test_ai_route_plans_postgresql import KEY, NOW, Case, response, setup
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.unit.lead_desk_ai_replies.businesses import HOMES


@pytest.fixture
def postgres_harness() -> Any:
    yield from _postgres_harness.__wrapped__()  # type: ignore[attr-defined]


@pytest.fixture(autouse=True)
def every_company_named(monkeypatch: pytest.MonkeyPatch) -> None:
    """These routes try every protocol; the privacy page's own list has its own tests."""
    monkeypatch.setattr(companies, "named", lambda company: True)


def prepare(
    engine: Any,
    kinds: tuple[str, ...] = ("openai",),
    *,
    cap: int = 100,
    sample: str = "Can I come for a site visit on Sunday?",
    age: int = 0,
) -> tuple[Case, Any, hub.Approval, hub.Runtime]:
    case = setup(engine, kinds=kinds)
    identifier = uuid4()
    config = {rules.KEY: rules.as_config(HOMES)}
    approval = hub.Approval.model_validate(
        {
            "schema_version": "ac.ai.lead_reply_routes/1",
            "release_id": "a" * 40,
            "operations_tenant_id": str(case.tenant),
            "environment": "staging",
            "approval_ref": "synthetic-review/1",
            "expires_at_epoch": int(NOW.timestamp()) + 3600,
            "usd_to_inr": "90",
            "max_input_bytes": 100000,
            "max_output_tokens": 100,
            "scopes": [
                {
                    "tenant_id": str(case.source.tenant_id),
                    "settings_revision": 1,
                    "organisation_settings_sha256": hub.digest(config),
                    "modes": ["try", "auto", "suggest"],
                    "channels": ["whatsapp"],
                    "destinations": [
                        {
                            "connection_id": str(connection),
                            "provider": "custom" if kind == "openai_compatible" else kind,
                            "kind": kind,
                            "base_url": BASES.get(kind, "https://custom.example/v1"),
                            "model": "chosen-model",
                            "max_cost_usd": "0.25",
                            "input_rate": "2",
                            "output_rate": "8",
                        }
                        for connection, kind in zip(case.identifiers, kinds, strict=True)
                    ],
                }
            ],
        }
    )
    with engine.begin() as database:
        database.execute(
            insert(LeadDeskSettings).values(
                tenant_id=case.source.tenant_id,
                revision=1,
                config=config,
                updated_by_person_id=None,
                updated_at=NOW,
            )
        )
        database.execute(
            insert(LeadAiSettings).values(
                id=uuid4(),
                revision=1,
                config={**admin_settings.DEFAULTS, "enabled": True, "cap_inr": cap},
                created_by_person_id=None,
                created_at=NOW,
            )
        )
        database.execute(
            insert(LeadAiReply).values(
                id=identifier,
                tenant_id=case.source.tenant_id,
                lead_id=None,
                channel="whatsapp",
                mode="try",
                sample=sample,
                outcome="queued",
                created_at=NOW - timedelta(days=age),
            )
        )
    runtime = hub.Runtime(
        engine,
        approval=lambda: approval,
        approval_sha256="b" * 64,
        open_key=case.open_key,
        clock=lambda: NOW,
    )
    return case, identifier, approval, runtime


def run(case: Case, runtime: hub.Runtime, *, twice: bool = False) -> list[dict[str, Any]]:
    async def exercise() -> list[dict[str, Any]]:
        engine = create_async_engine(case.engine.url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)

        def forbidden(config: Any) -> Any:
            raise AssertionError("native model factory must not run")

        try:
            lines = await cli.thinking_pass(sessions, forbidden, now=NOW, routes=runtime)
            if twice:
                assert await cli.thinking_pass(sessions, forbidden, now=NOW, routes=runtime) == []
            async with sessions() as db:
                assert await verify_audit_chain(db, case.source.tenant_id)
            return lines
        finally:
            await engine.dispose()

    return asyncio.run(exercise())


def get(case: Case, identifier: Any) -> Any:
    with case.engine.connect() as database:
        return database.execute(
            select(LeadAiReply.__table__).where(LeadAiReply.id == identifier)
        ).one()


def receipts(case: Case) -> list[Any]:
    with case.engine.connect() as database:
        return list(
            database.execute(
                select(AuditEvent.__table__)
                .where(AuditEvent.tenant_id == case.source.tenant_id)
                .order_by(AuditEvent.sequence_no)
            )
        )


def mock_child(monkeypatch: Any, case: Case, identifier: Any, handler: Any) -> list[Any]:
    real = HttpAdapter
    calls = []
    monkeypatch.setattr(
        text_worker,
        "HttpAdapter",
        lambda connection: real(
            connection,
            transport=httpx.MockTransport(lambda request: handler(connection, request)),
            resolve=lambda host: "8.8.8.8",
        ),
    )

    async def process(argv: Any, payload: bytes, **options: Any) -> bytes:
        document = json.loads(payload)
        calls.append(document)
        assert argv[-2:] == ("-m", text_worker.MODULE)
        assert not any(
            "KEY" in name or "DATABASE" in name or "HUB" in name for name in options["environment"]
        )
        assert set(document) == {"connection", "request"}
        assert document["connection"]["key"] == KEY
        reserved = get(case, identifier)
        assert reserved.usage_ref.startswith("hub:") and reserved.reason == "route_reserved"
        assert reserved.cost_inr == Decimal("22.5") * len(case.identifiers)
        assert receipts(case)[0].action == hub.RESERVED
        assert case.rows()[-1].outcome == "started"
        return text_worker.child(payload)

    monkeypatch.setattr(text_worker, "_run_subprocess", process)
    return calls


def answer(kind: str, *, known: bool = True, text: str | None = None) -> dict[str, Any]:
    data = response(kind)
    reply = text or json.dumps(
        {
            "reply": "Yes, site visits are open every day, 10am to 7pm.",
            "handoff": False,
            "reason": "ok",
        }
    )
    if kind == "gemini":
        data["candidates"][0]["content"]["parts"][0]["text"] = reply
        if not known:
            data.pop("usageMetadata")
    elif kind == "anthropic":
        data["content"][0]["text"] = reply
        if not known:
            data.pop("usage")
    else:
        data["choices"][0]["message"]["content"] = reply
        if not known:
            data.pop("usage")
    return data


@pytest.mark.parametrize("kind", ["openai", "anthropic", "gemini", "xai", "openai_compatible"])
def test_real_reply_queue_draft_and_actual_destination_settlement(
    postgres_harness: Any,
    monkeypatch: Any,
    caplog: Any,
    kind: str,
) -> None:
    case, identifier, approval, runtime = prepare(postgres_harness, (kind,))
    calls = mock_child(
        monkeypatch, case, identifier, lambda c, r: httpx.Response(200, json=answer(c.kind))
    )
    assert run(case, runtime, twice=True)[0]["outcome"] == "drafted"
    row = get(case, identifier)
    assert row.provider == ("custom" if kind == "openai_compatible" else kind)
    assert row.model == "chosen-model" and (row.input_tokens, row.output_tokens) == (100, 10)
    assert row.cost_inr == Decimal("0.0252") and row.settled_at == NOW
    assert len(calls) == 1 and calls[0]["request"]["schema"] is not None
    evidence = receipts(case)
    assert [r.action for r in evidence] == [hub.RESERVED, hub.SETTLED]
    assert evidence[0].payload["plan"]["targets"][0]["candidate"]["provider"] == row.provider
    assert evidence[1].payload["attempts"][0]["connection_id"] == str(case.identifiers[0])
    assert KEY not in json.dumps([r.payload for r in evidence]) + caplog.text + row.draft
    with case.engine.connect() as db:
        spend = [
            r for r in ledger.read(db, NOW - timedelta(hours=1)) if r.feature == "lead_desk_ai"
        ]
    assert len(spend) == 1 and spend[0].provider == row.provider and spend[0].requests == 1
    assert spend[0].inr == row.cost_inr


def test_an_approved_route_never_reaches_a_company_the_privacy_page_does_not_name(
    postgres_harness: Any,
    monkeypatch: Any,
) -> None:
    case, identifier, _, runtime = prepare(postgres_harness, ("anthropic",))
    calls = mock_child(
        monkeypatch, case, identifier, lambda c, r: httpx.Response(200, json=answer(c.kind))
    )
    monkeypatch.setattr(companies, "named", lambda company: company == "gemini")
    assert run(case, runtime)[0]["outcome"] != "drafted"
    row = get(case, identifier)
    assert calls == [] and row.draft is None and row.cost_inr is None


def test_fallback_reserves_both_and_attributes_each_actual_provider_once(
    postgres_harness: Any,
    monkeypatch: Any,
) -> None:
    case, identifier, approval, runtime = prepare(postgres_harness, ("anthropic", "openai"))

    def handler(connection: Any, request: Any) -> httpx.Response:
        if connection.kind == "anthropic":
            return httpx.Response(503, json={"do_not_retain": KEY})
        # A route edit after reservation cannot redirect a paid fallback.
        with case.engine.begin() as db:
            db.execute(
                insert(ROUTES).values(
                    id=uuid4(),
                    tenant_id=case.tenant,
                    environment="staging",
                    feature="lead_desk_ai",
                    revision=2,
                    targets=[],
                    created_at=NOW,
                )
            )
        return httpx.Response(200, json=answer(connection.kind))

    calls = mock_child(monkeypatch, case, identifier, handler)
    assert run(case, runtime)[0]["outcome"] == "drafted"
    row = get(case, identifier)
    assert len(calls) == 2 and row.provider == "openai" and row.cost_inr == Decimal("22.5252")
    entries = receipts(case)[1].payload["attempts"]
    assert [e["provider"] for e in entries] == ["anthropic", "openai"]
    assert entries[0]["cost_usd"] is None and entries[0]["cost_basis"] == "ceiling"
    with case.engine.connect() as db:
        spend = [
            r for r in ledger.read(db, NOW - timedelta(hours=1)) if r.feature == "lead_desk_ai"
        ]
    assert {r.provider for r in spend} == {"anthropic", "openai"}
    assert sum(r.inr for r in spend) == row.cost_inr and sum(r.requests for r in spend) == 2


@pytest.mark.parametrize(
    "change", ["destination", "tenant", "rules", "revision", "expired", "price"]
)
def test_unapproved_routes_refuse_before_reservation_key_or_http(
    postgres_harness: Any,
    change: str,
) -> None:
    case, identifier, approval, runtime = prepare(postgres_harness)
    body = approval.model_dump(mode="json")
    scope = body["scopes"][0]
    if change == "destination":
        scope["destinations"][0]["model"] = "other"
    elif change == "tenant":
        scope["tenant_id"] = str(uuid4())
    elif change == "rules":
        scope["organisation_settings_sha256"] = "0" * 64
    elif change == "revision":
        scope["settings_revision"] = 2
    elif change == "expired":
        body["expires_at_epoch"] = int(NOW.timestamp())
    else:
        with case.engine.begin() as db:
            db.execute(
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
    runtime.approval = lambda: hub.Approval.model_validate(body)
    runtime.open_key = lambda row, env: pytest.fail("must not open key")
    assert run(case, runtime)[0]["outcome"] == "failed"
    assert get(case, identifier).usage_ref is None and not case.rows() and not receipts(case)


@pytest.mark.parametrize("kind", ["feature", "daily", "monthly"])
def test_whole_fallback_ceiling_must_fit_budget_before_paid_start(
    postgres_harness: Any,
    kind: str,
) -> None:
    case, identifier, approval, runtime = prepare(
        postgres_harness, ("openai", "anthropic"), cap=30 if kind == "feature" else 100
    )
    if kind != "feature":
        from tests.database.test_ai_spend_postgresql import _save

        _save(case.engine, "staging", {kind + "_cap_inr": 30})
    assert run(case, runtime)[0]["outcome"] == "paused"
    assert get(case, identifier).usage_ref is None and not case.rows()


def test_old_waiting_request_counts_when_it_is_admitted_not_when_it_was_queued(
    postgres_harness: Any,
    monkeypatch: Any,
) -> None:
    case, identifier, approval, runtime = prepare(postgres_harness, age=5)
    mock_child(monkeypatch, case, identifier, lambda c, r: httpx.Response(200, json=answer(c.kind)))
    run(case, runtime)

    async def spent() -> Decimal:
        engine = create_async_engine(case.engine.url)
        try:
            async with async_sessionmaker(engine)() as db:
                return await admin_settings.spent(db, admin_settings.DEFAULTS, NOW)
        finally:
            await engine.dispose()

    assert asyncio.run(spent()) == Decimal("0.0252")
    with case.engine.connect() as db:
        assert sum(r.inr for r in ledger.read(db, NOW - timedelta(hours=1))) == Decimal("0.0252")


@pytest.mark.parametrize("failure", ["unknown_usage", "uncertain", "reflection", "output_bound"])
def test_failed_or_unknown_paid_usage_is_preserved_without_automatic_retry(
    postgres_harness: Any,
    monkeypatch: Any,
    failure: str,
) -> None:
    case, identifier, approval, runtime = prepare(postgres_harness, ("openai", "anthropic"))

    def handler(connection: Any, request: Any) -> httpx.Response:
        if failure == "uncertain":
            raise httpx.ReadTimeout("fictional transport")
        data = answer(
            connection.kind,
            known=failure != "unknown_usage",
            text=KEY if failure == "reflection" else None,
        )
        if failure == "output_bound":
            data["usage"]["completion_tokens"] = 101
        return httpx.Response(200, json=data)

    calls = mock_child(monkeypatch, case, identifier, handler)
    run(case, runtime, twice=True)
    row = get(case, identifier)
    assert len(calls) == 1
    assert row.outcome == ("drafted" if failure == "unknown_usage" else "failed")
    assert row.cost_inr > 0 and KEY not in (row.draft or "")
    entry = receipts(case)[1].payload["attempts"][0]
    if failure in {"uncertain", "unknown_usage"}:
        assert row.cost_inr == Decimal("22.5") and entry["cost_basis"] == "ceiling"
    else:
        assert row.input_tokens == 100 and row.output_tokens > 0


def test_restart_after_committed_reservation_keeps_budget_and_never_replays(
    postgres_harness: Any,
    monkeypatch: Any,
) -> None:
    case, identifier, approval, runtime = prepare(postgres_harness)

    class SimulatedCrash(BaseException):
        pass

    def interrupted(*args: Any, **kwargs: Any) -> Any:
        raise SimulatedCrash

    monkeypatch.setattr(hub.plans, "execute", interrupted)
    with pytest.raises(SimulatedCrash):
        run(case, runtime)
    row = get(case, identifier)
    assert row.cost_inr == Decimal("22.5") and row.usage_ref.startswith("hub:")

    async def recover() -> None:
        engine = create_async_engine(case.engine.url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db, db.begin():
                await runtime.recover(db, NOW)
            assert (await runtime.answer(sessions, identifier, now=NOW))["outcome"] == "failed"
        finally:
            await engine.dispose()

    asyncio.run(recover())
    assert run(case, runtime) == []
    assert get(case, identifier).cost_inr == Decimal("22.5") and not case.rows()
    assert len(receipts(case)) == 1
    with case.engine.connect() as db:
        pending = [
            r for r in ledger.read(db, NOW - timedelta(hours=1)) if r.feature == "lead_desk_ai"
        ]
    assert (
        len(pending) == 1
        and pending[0].provider == "reserved"
        and pending[0].inr == Decimal("22.5")
    )


@pytest.mark.parametrize(
    "sample,outcome",
    [("STOP", "opted_out"), ("Please call me, I want to talk to someone", "handoff")],
)
def test_existing_rules_still_decide_without_any_route_or_key(
    postgres_harness: Any,
    sample: str,
    outcome: str,
) -> None:
    case, identifier, approval, runtime = prepare(postgres_harness, sample=sample)
    runtime.approval = lambda: pytest.fail("rules need no paid plan")
    assert run(case, runtime)[0]["outcome"] == outcome
    assert not receipts(case) and not case.rows()


def conversation(
    case: Case,
    identifier: Any,
    approval: hub.Approval,
    runtime: hub.Runtime,
    *,
    mode: str,
    channel: str,
) -> tuple[Any, Any]:
    """Give the actual service.prepare path a synthetic lead and real message rows."""
    lead, message, account = uuid4(), uuid4(), uuid4()
    body = approval.model_dump(mode="json")
    body["scopes"][0]["channels"] = [channel]
    runtime.approval = lambda: hub.Approval.model_validate(body)
    with case.engine.begin() as db:
        db.execute(
            insert(Lead).values(
                id=lead,
                tenant_id=case.source.tenant_id,
                revision=1,
                source="meta",
                payload={},
                name="Fictional name excluded from AI",
                phone="919999000001",
                stage="new",
                attempts=0,
                calls=0,
                repeats=0,
                test_data=True,
                created_at=NOW,
                updated_at=NOW,
            )
        )
        if channel == "whatsapp":
            db.execute(
                insert(LeadWhatsAppNumber).values(
                    id=account,
                    tenant_id=case.source.tenant_id,
                    waba_id="10000001",
                    phone_number_id="10000002",
                    display_number="fictional",
                    token={},
                    status="active",
                    config={},
                    connected_by_person_id=uuid4(),
                    created_at=NOW,
                    updated_at=NOW,
                )
            )
            db.execute(
                insert(LeadWhatsAppMessage).values(
                    id=message,
                    tenant_id=case.source.tenant_id,
                    number_id=account,
                    lead_id=lead,
                    wa_id="919999000001",
                    direction="in",
                    kind="text",
                    body="Can I come for a site visit on Sunday?",
                    status="received",
                    created_at=NOW,
                )
            )
        else:
            db.execute(
                insert(LeadSocialAccount).values(
                    id=account,
                    tenant_id=case.source.tenant_id,
                    page_id="10000003",
                    page_name="fictional",
                    token={},
                    status="active",
                    config={},
                    connected_by_person_id=uuid4(),
                    created_at=NOW,
                    updated_at=NOW,
                )
            )
            db.execute(
                insert(LeadSocialMessage).values(
                    id=message,
                    tenant_id=case.source.tenant_id,
                    account_id=account,
                    lead_id=lead,
                    channel=channel,
                    user_id="10000004",
                    direction="in",
                    kind="text",
                    body="Can I come for a site visit on Sunday?",
                    status="received",
                    created_at=NOW,
                )
            )
        db.execute(
            update(LeadAiReply)
            .where(LeadAiReply.id == identifier)
            .values(
                mode=mode,
                channel=channel,
                lead_id=lead,
                message_id=message,
                sample=None,
            )
        )
    return lead, message


@pytest.mark.parametrize("mode", ["auto", "suggest"])
@pytest.mark.parametrize("channel", ["whatsapp", "messenger", "instagram"])
def test_real_conversation_drafts_keep_channel_rules_meta_name_exclusion_and_never_send(
    postgres_harness: Any,
    monkeypatch: Any,
    mode: str,
    channel: str,
) -> None:
    case, identifier, approval, runtime = prepare(postgres_harness)
    conversation(case, identifier, approval, runtime, mode=mode, channel=channel)
    calls = mock_child(
        monkeypatch, case, identifier, lambda c, r: httpx.Response(200, json=answer(c.kind))
    )
    assert run(case, runtime)[0]["outcome"] == "drafted"
    row = get(case, identifier)
    assert row.mode == mode and row.channel == channel and row.sent_message_id is None
    assert (row.settled_at is None) == (mode == "auto")
    assert "Fictional name excluded from AI" not in json.dumps(calls)


@pytest.mark.parametrize("change", ["source", "settings", "retired", "reservation", "approval"])
def test_dispatch_rechecks_current_source_settings_connection_and_canonical_reservation(
    postgres_harness: Any,
    monkeypatch: Any,
    change: str,
) -> None:
    case, identifier, approval, runtime = prepare(postgres_harness)
    execute = hub.plans.execute

    def changed(*args: Any, **kwargs: Any) -> Any:
        with case.engine.begin() as db:
            if change == "source":
                db.execute(
                    update(LeadAiReply)
                    .where(LeadAiReply.id == identifier)
                    .values(sample="Changed after reservation")
                )
            elif change == "settings":
                db.execute(
                    insert(LeadAiSettings).values(
                        id=uuid4(),
                        revision=2,
                        config={**admin_settings.DEFAULTS, "enabled": False},
                        created_at=NOW,
                    )
                )
            elif change == "retired":
                db.execute(update(IntegrationSecret).values(retired_at=NOW, retired_by="fixture"))
            elif change == "reservation":
                db.execute(
                    update(LeadAiReply).where(LeadAiReply.id == identifier).values(cost_inr=0)
                )
            else:

                def unavailable() -> Any:
                    raise hub.Failure("route_approval_unavailable")

                runtime.approval = unavailable
        return execute(*args, **kwargs)

    monkeypatch.setattr(hub.plans, "execute", changed)
    runtime.open_key = lambda row, env: pytest.fail("refused dispatch must never open a key")
    assert run(case, runtime)[0]["outcome"] == "failed"
    assert not case.rows() and get(case, identifier).cost_inr == 0


def test_erased_source_after_paid_response_keeps_usage_but_discards_draft(
    postgres_harness: Any,
    monkeypatch: Any,
) -> None:
    case, identifier, approval, runtime = prepare(postgres_harness)

    def handler(connection: Any, request: Any) -> httpx.Response:
        with case.engine.begin() as db:
            db.execute(
                update(LeadAiReply)
                .where(LeadAiReply.id == identifier)
                .values(erased_at=NOW, sample=None)
            )
        return httpx.Response(200, json=answer(connection.kind))

    mock_child(monkeypatch, case, identifier, handler)
    assert run(case, runtime)[0]["outcome"] == "failed"
    row = get(case, identifier)
    assert row.cost_inr == Decimal("0.0252") and row.input_tokens == 100 and row.draft is None


@pytest.mark.parametrize("tokens", [3_000_000_000, 1_000_000_000_000])
def test_oversized_provider_counters_cannot_overflow_legacy_columns_or_erase_actual_spend(
    postgres_harness: Any,
    monkeypatch: Any,
    tokens: int,
) -> None:
    case, identifier, approval, runtime = prepare(postgres_harness)

    def handler(connection: Any, request: Any) -> httpx.Response:
        body = answer(connection.kind)
        body["usage"]["prompt_tokens"] = tokens
        return httpx.Response(200, json=body)

    mock_child(monkeypatch, case, identifier, handler)
    assert run(case, runtime)[0]["outcome"] == "failed"
    row = get(case, identifier)
    expected = Decimal(tokens) * Decimal(2) / 1_000_000 * 90 + Decimal(".0072")
    assert row.input_tokens is None and row.draft is None
    assert receipts(case)[1].payload["attempts"][0]["input_tokens"] == tokens
    if expected > Decimal("99999999.9999"):
        assert row.cost_inr is None
    else:
        assert row.cost_inr == expected
    with case.engine.connect() as db:
        assert sum(r.inr for r in ledger.read(db, NOW - timedelta(hours=1))) == expected

    async def spent() -> Decimal:
        engine = create_async_engine(case.engine.url)
        try:
            async with async_sessionmaker(engine)() as db:
                return await admin_settings.spent(db, admin_settings.DEFAULTS, NOW)
        finally:
            await engine.dispose()

    assert asyncio.run(spent()) == expected
