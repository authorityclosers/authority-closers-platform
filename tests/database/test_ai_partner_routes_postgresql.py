"""Actual partner extraction/enqueue: fictional reports, real DB, mocked HTTP."""

from __future__ import annotations

import asyncio
import json
from dataclasses import asdict
from datetime import timedelta
from decimal import Decimal
from typing import Any
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from ac_platform.ai_spend import ledger as spend
from ac_platform.audit.models import AuditEvent
from ac_platform.audit.service import verify_audit_chain
from ac_platform.conversation_intelligence.models import (
    ConversationCheckpoint,
    ConversationPermission,
    ConversationReportDraft,
)
from ac_platform.conversation_intelligence.speaker_map_models import ConversationSpeakerMapRevision
from ac_platform.identity.models import Person
from ac_platform.integrations.models import IntegrationSecret
from ac_platform.partner_events import cli, delivery, pipeline
from ac_platform.partner_events.models import PartnerQuoteFacts, PartnerWebhookEndpoint
from ac_platform.partner_events.quote_facts import load_profile
from ac_platform.provider_hub import partner_facts as hub
from ac_platform.provider_hub import text_worker
from ac_platform.provider_hub.adapters import BASES, HttpAdapter
from ac_platform.provider_hub.storage import ROUTES
from tests.database.test_ai_route_plans_postgresql import KEY, setup
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_reports_postgresql import _build_fixture
from tests.database.test_partner_events_postgresql import (
    PROFILE,
    Clock,
    _draft,
    _register,
    _submission,
    answer,
)


@pytest.fixture
def postgres_harness() -> Any:
    yield from _postgres_harness.__wrapped__()  # type: ignore[attr-defined]


@pytest.fixture
def report_fixture(postgres_harness: Any, tmp_path: Any) -> Any:
    return asyncio.run(_build_fixture(postgres_harness, tmp_path))


async def prepare(engine: Any, fixture: Any, *, kinds: tuple[str, ...] = ("openai",)) -> Any:
    case = setup(engine, feature="partner_quote_facts", kinds=kinds)
    db = create_async_engine(engine.url)
    sessions = async_sessionmaker(db, expire_on_commit=False)
    clock = Clock()
    draft = await _draft(sessions, fixture)
    await _submission(sessions, fixture, draft)
    await _register(sessions, draft.tenant_id, draft.created_at - timedelta(minutes=1))
    async with sessions() as session:
        (candidate,) = await pipeline.candidates(session, now=clock(), recent_hours=72, limit=10)
    profile = load_profile(PROFILE)
    with engine.connect() as connection:
        endpoint_sha = hub.digest(list(hub.endpoint(connection, candidate)))
    approval = hub.Approval.model_validate(
        {
            "schema_version": "ac.ai.partner_facts_routes/1",
            "release_id": "a" * 40,
            "operations_tenant_id": str(case.tenant),
            "environment": "staging",
            "approval_ref": "fictional-partner-review/1",
            "expires_at_epoch": int(clock().timestamp()) + 3600,
            "usd_to_inr": "90",
            "max_input_bytes": 100000,
            "max_output_tokens": profile.max_output_tokens,
            "scopes": [
                {
                    "tenant_id": str(candidate.tenant_id),
                    "endpoint_id": str(candidate.endpoint_id),
                    "endpoint_sha256": endpoint_sha,
                    "profile_sha256": hub.digest(asdict(profile)),
                    "destinations": [
                        {
                            "connection_id": str(identifier),
                            "provider": "custom" if kind == "openai_compatible" else kind,
                            "kind": kind,
                            "base_url": BASES.get(kind, "https://custom.example/v1"),
                            "model": "chosen-model",
                            "max_cost_usd": "0.05",
                            "input_rate": "2",
                            "output_rate": "8",
                        }
                        for identifier, kind in zip(case.identifiers, kinds, strict=True)
                    ],
                }
            ],
        }
    )
    routes = hub.Runtime(
        engine,
        approval=lambda: approval,
        approval_sha256="b" * 64,
        open_key=case.open_key,
        clock=clock,
    )
    return case, sessions, db, candidate, approval, routes, clock


def canonical(case: Any, now: Any) -> list[Any]:
    with case.engine.connect() as db:
        return [
            row
            for row in spend.read(db, now - timedelta(hours=1))
            if row.feature == "partner_quote_facts"
        ]


def mock_child(monkeypatch: Any, case: Any, candidate: Any, handler: Any) -> list[Any]:
    calls: list[Any] = []
    real = HttpAdapter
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
        assert set(document) == {"connection", "request"}
        assert document["connection"]["key"] == KEY
        assert (
            not {"AC_DATABASE_URL", "AC_INTEGRATIONS_SEAL_KEY", "GEMINI_API_KEY"}
            & options["environment"].keys()
        )
        with case.engine.connect() as db:
            events = db.execute(
                select(AuditEvent.__table__).where(
                    AuditEvent.tenant_id == candidate.tenant_id,
                    AuditEvent.action == hub.RESERVED,
                )
            ).all()
            assert len(events) == 1
            rows = [
                row
                for row in spend.read(db, events[0].occurred_at - timedelta(seconds=1))
                if row.feature == "partner_quote_facts"
            ]
            assert sum(row.inr for row in rows) == Decimal("4.5") * len(case.identifiers)
            assert rows[0].provider == "reserved"
        calls.append(document)
        return text_worker.child(payload)

    monkeypatch.setattr(text_worker, "_run_subprocess", process)
    return calls


def response(connection: Any, request: httpx.Request, *, usage: bool = True) -> httpx.Response:
    body = json.loads(request.content)
    if connection.kind == "gemini":
        user = body["contents"][0]["parts"][0]["text"]
    else:
        user = next(item["content"] for item in body["messages"] if item["role"] == "user")
    value = answer({"contents": [{"parts": [{"text": user}]}]})
    text = value["candidates"][0]["content"]["parts"][0]["text"]
    if connection.kind == "gemini":
        result = value
        if not usage:
            result.pop("usageMetadata")
    elif connection.kind == "anthropic":
        result = {"content": [{"type": "text", "text": text}]}
        if usage:
            result["usage"] = {"input_tokens": 900, "output_tokens": 120}
    else:
        result = {"choices": [{"message": {"content": text}, "finish_reason": "stop"}]}
        if usage:
            result["usage"] = {"prompt_tokens": 900, "completion_tokens": 120}
    return httpx.Response(200, json=result)


async def extract(
    sessions: Any, candidate: Any, routes: Any, clock: Any, *, apply: bool = True
) -> Any:
    def forbidden(body: Any) -> Any:
        raise AssertionError("native provider must never execute")

    return await pipeline.extract(
        sessions,
        candidate,
        apply=apply,
        daily_cap=50,
        call_provider=forbidden,
        clock=clock,
        routes=routes,
    )


@pytest.mark.parametrize("kind", ["openai", "anthropic", "gemini", "xai", "openai_compatible"])
def test_real_extraction_enqueues_validated_facts_with_actual_destination(
    postgres_harness: Any,
    report_fixture: Any,
    monkeypatch: Any,
    caplog: Any,
    kind: str,
) -> None:
    async def exercise() -> None:
        case, sessions, db, candidate, approval, routes, clock = await prepare(
            postgres_harness, report_fixture, kinds=(kind,)
        )
        calls = mock_child(monkeypatch, case, candidate, response)
        try:
            result, line = await extract(sessions, candidate, routes, clock)
            assert result is not None and result.status == "complete"
            assert line["facts_outcome"] == "saved" and line["facts_dropped"] == 1
            queued = await pipeline.enqueue(
                sessions, candidate, result, app_url="https://fictional.example", clock=clock
            )
            assert queued["revision"] == 1 and queued["extraction"] == "complete"
            reused, detail = await extract(sessions, candidate, routes, clock)
            assert detail == {"facts": "saved"} and reused == result and len(calls) == 1
            (row,) = canonical(case, clock())
            assert row.provider == ("custom" if kind == "openai_compatible" else kind)
            assert row.model == "chosen-model" and row.requests == 1
            assert (row.input_tokens, row.output_tokens, row.inr) == (900, 120, Decimal("0.2484"))
            async with sessions() as session:
                assert await verify_audit_chain(session, candidate.tenant_id)
                stored = await session.scalar(select(PartnerQuoteFacts))
                assert stored.model_id == "chosen-model"
                events = (
                    await session.scalars(
                        select(AuditEvent).where(AuditEvent.tenant_id == candidate.tenant_id)
                    )
                ).all()
                assert KEY not in json.dumps([event.payload for event in events], default=str)
            assert KEY not in json.dumps(line) + json.dumps(queued) + caplog.text
        finally:
            await db.dispose()

    asyncio.run(exercise())


@pytest.mark.parametrize("failure", ["fallback", "timeout", "unknown_usage", "parse", "oversized"])
def test_failures_keep_canonical_spend_without_double_counting(
    postgres_harness: Any,
    report_fixture: Any,
    monkeypatch: Any,
    failure: str,
) -> None:
    async def exercise() -> None:
        kinds = ("openai", "anthropic") if failure == "fallback" else ("openai",)
        case, sessions, db, candidate, approval, routes, clock = await prepare(
            postgres_harness, report_fixture, kinds=kinds
        )

        def handler(connection: Any, request: httpx.Request) -> httpx.Response:
            if failure == "fallback" and connection.kind == "openai":
                return httpx.Response(503)
            if failure == "timeout":
                raise httpx.ReadTimeout("fictional")
            document = response(connection, request, usage=failure != "unknown_usage").json()
            if failure == "parse":
                document["choices"][0]["message"]["content"] = "invalid json"
            if failure == "oversized":
                document["usage"]["prompt_tokens"] = 10**12
            return httpx.Response(200, json=document)

        calls = mock_child(monkeypatch, case, candidate, handler)
        try:
            result, line = await extract(sessions, candidate, routes, clock)
            assert len(calls) == len(kinds)
            rows = canonical(case, clock())
            assert all(row.provider != "gemini" for row in rows)
            assert sum(row.requests for row in rows) == len(kinds)
            if failure == "fallback":
                assert result.status == "complete" and len(rows) == 2
                assert sum(row.inr for row in rows) == Decimal("4.7484")
            elif failure in {"timeout", "unknown_usage"}:
                assert rows[0].inr == Decimal("4.5")
            elif failure == "parse":
                assert result is None and rows[0].inr == Decimal("0.2484")
                assert line["facts_outcome"] == "parse_failed"
            else:
                assert result is None and rows[0].input_tokens == 10**12 and rows[0].inr > 4.5
        finally:
            await db.dispose()

    asyncio.run(exercise())


@pytest.mark.parametrize(
    "change", ["endpoint", "permission", "scope", "price", "expiry", "missing_route", "retired"]
)
def test_refused_routes_never_start_paid_work(
    postgres_harness: Any,
    report_fixture: Any,
    change: str,
) -> None:
    async def exercise() -> None:
        case, sessions, db, candidate, approval, routes, clock = await prepare(
            postgres_harness, report_fixture
        )

        def forbidden(*args: Any) -> Any:
            raise AssertionError("no credential or HTTP allowed")

        routes.open_key = forbidden
        try:
            if change in {"endpoint", "permission", "retired", "missing_route", "price"}:
                async with sessions() as session, session.begin():
                    if change == "endpoint":
                        await session.execute(
                            update(PartnerWebhookEndpoint).values(reason="changed")
                        )
                    elif change == "permission":
                        await session.execute(
                            update(ConversationPermission).values(revoked_at=clock())
                        )
                    elif change == "retired":
                        await session.execute(
                            update(IntegrationSecret).values(
                                retired_at=clock(), retired_by="fictional-test"
                            )
                        )
                    else:
                        await session.execute(
                            update(ROUTES).values(
                                targets=[]
                                if change == "missing_route"
                                else [
                                    {
                                        "connection_id": str(case.identifiers[0]),
                                        "model": "chosen-model",
                                        "input_rate": "200",
                                    }
                                ]
                            )
                        )
            elif change == "expiry":
                routes.approval = lambda: approval.model_copy(
                    update={"expires_at_epoch": int(clock().timestamp()) - 1}
                )
            else:
                routes.approval = lambda: approval.model_copy(update={"scopes": []})
            try:
                result, line = await extract(sessions, candidate, routes, clock)
                assert result is None and "facts_wait" in line
            except hub.Failure:
                assert change == "permission"
            assert not case.rows() and canonical(case, clock()) == []
        finally:
            await db.dispose()

    asyncio.run(exercise())


@pytest.mark.parametrize(
    "change", ["endpoint", "transcript", "erasure", "checkpoint", "speaker", "uploader", "consent"]
)
def test_changes_during_http_retain_spend_and_discard_content(
    postgres_harness: Any,
    report_fixture: Any,
    monkeypatch: Any,
    change: str,
) -> None:
    async def exercise() -> None:
        case, sessions, db, candidate, approval, routes, clock = await prepare(
            postgres_harness, report_fixture
        )

        def handler(connection: Any, request: httpx.Request) -> httpx.Response:
            with case.engine.begin() as sync:
                if change == "endpoint":
                    sync.execute(update(PartnerWebhookEndpoint).values(reason="changed"))
                elif change == "checkpoint":
                    # This imported-report fixture has no C2 checkpoint. Append
                    # newly retained C2 text, rather than pretending an empty
                    # UPDATE changed it. Its arrival must invalidate the snapshot.
                    sync.execute(
                        insert(ConversationCheckpoint).values(
                            id=uuid4(),
                            tenant_id=candidate.tenant_id,
                            person_id=report_fixture.prepared.state.person_id,
                            recording_id=candidate.recording_id,
                            cache_key=uuid4().hex * 2,
                            manifest_sha256="a" * 64,
                            payload_sha256="b" * 64,
                            stage="C2",
                            feature_blob_id=None,
                            manifest={},
                            payload={"revision": candidate.transcript_revision, "segments": []},
                            created_at=clock(),
                            erased_at=None,
                        )
                    )
                elif change == "speaker":
                    sync.execute(
                        insert(ConversationSpeakerMapRevision).values(
                            id=uuid4(),
                            tenant_id=candidate.tenant_id,
                            submission_id=candidate.submission_id,
                            revision=1,
                            transcript_revision=candidate.transcript_revision,
                            speakers=[],
                            actor_person_id=report_fixture.prepared.state.person_id,
                            created_at=clock(),
                        )
                    )
                elif change == "consent":
                    sync.execute(
                        update(ConversationPermission)
                        .where(ConversationPermission.tenant_id == candidate.tenant_id)
                        .values(permission_reference="changed-fictional-consent")
                    )
                elif change == "uploader":
                    sync.execute(
                        update(Person)
                        .where(Person.id == report_fixture.prepared.state.person_id)
                        .values(display_name="Changed fictional speaker")
                    )
                elif change == "erasure":
                    sync.execute(
                        update(ConversationReportDraft)
                        .where(ConversationReportDraft.id == candidate.draft_id)
                        .values(
                            erased_at=clock(), transcript=None, payload=None, evidence_receipt=None
                        )
                    )
                else:
                    # Reports are immutable. A changed transcript arrives as a new
                    # report; the current-source admission must reject the old one.
                    row = sync.execute(
                        select(ConversationReportDraft.__table__).where(
                            ConversationReportDraft.id == candidate.draft_id
                        )
                    ).one()
                    values = dict(row._mapping)
                    values.update(
                        id=uuid4(),
                        report_sha256=uuid4().hex * 2,
                        created_at=clock() + timedelta(microseconds=1),
                    )
                    sync.execute(insert(ConversationReportDraft).values(**values))
            return response(connection, request)

        mock_child(monkeypatch, case, candidate, handler)
        try:
            result, line = await extract(sessions, candidate, routes, clock)
            assert result is None and line["facts_outcome"] == "refused_route_source_changed"
            assert canonical(case, clock())[0].inr == Decimal("0.2484")
            async with sessions() as session:
                saved = await session.scalar(select(PartnerQuoteFacts))
                assert saved.status == "failed" and saved.payload is None
        finally:
            await db.dispose()

    asyncio.run(exercise())


def test_interruption_keeps_full_reserve_and_prevents_immediate_replay(
    postgres_harness: Any,
    report_fixture: Any,
    monkeypatch: Any,
) -> None:
    async def exercise() -> None:
        case, sessions, db, candidate, approval, routes, clock = await prepare(
            postgres_harness, report_fixture
        )

        def crash(*args: Any, **kwargs: Any) -> Any:
            raise RuntimeError("fictional parent interruption")

        monkeypatch.setattr(hub.plans, "execute", crash)
        try:
            with pytest.raises(RuntimeError, match="fictional parent interruption"):
                await extract(sessions, candidate, routes, clock)
            (row,) = canonical(case, clock())
            assert row.provider == "reserved" and row.inr == Decimal("4.5")
            result, line = await extract(sessions, candidate, routes, clock)
            assert result is None and line == {"facts_wait": "in_flight"}
        finally:
            await db.dispose()

    asyncio.run(exercise())


def test_real_runner_routes_without_native_key_deliveries_or_alerts(
    postgres_harness: Any,
    report_fixture: Any,
    monkeypatch: Any,
) -> None:
    async def exercise() -> None:
        case, sessions, db, candidate, approval, routes, clock = await prepare(
            postgres_harness, report_fixture
        )
        mock_child(monkeypatch, case, candidate, response)

        def forbidden(*args: Any, **kwargs: Any) -> Any:
            raise AssertionError("delivery/native provider must stay separate")

        monkeypatch.delenv("GEMINI_API_KEY", raising=False)
        monkeypatch.setattr(cli, "_call_gemini_for", forbidden)
        monkeypatch.setattr(delivery, "notify_owner", forbidden)
        monkeypatch.setattr(delivery, "http_client", forbidden)
        args = cli._arguments(
            [
                "--service-config",
                "fictional",
                "--database-url-file",
                "fictional",
                "run",
                "--apply",
                "--seconds",
                "1",
            ]
        )
        try:
            assert (
                await cli._run(
                    sessions,
                    db,
                    args,
                    environment="staging",
                    app_url="https://fictional.example",
                    call_provider=None,
                    client=None,
                    clock=clock,
                    routes=routes,
                )
                == 0
            )
            assert canonical(case, clock())[0].provider == "openai"
        finally:
            await db.dispose()

    asyncio.run(exercise())


@pytest.mark.parametrize("change", ["budget", "fallback_approval", "dry_run"])
def test_full_chain_is_approved_and_reserved_before_any_claim(
    postgres_harness: Any,
    report_fixture: Any,
    change: str,
) -> None:
    async def exercise() -> None:
        case, sessions, db, candidate, approval, routes, clock = await prepare(
            postgres_harness, report_fixture, kinds=("openai", "anthropic")
        )

        def forbidden(*args: Any) -> Any:
            raise AssertionError("no credential or HTTP before whole-chain approval")

        routes.open_key = forbidden
        scope = approval.scopes[0]
        if change == "budget":
            scope = scope.model_copy(
                update={
                    "destinations": [
                        item.model_copy(update={"max_cost_usd": Decimal(".25")})
                        for item in scope.destinations
                    ]
                }
            )
        elif change == "fallback_approval":
            scope = scope.model_copy(update={"destinations": scope.destinations[:1]})
        routes.approval = lambda: approval.model_copy(update={"scopes": [scope]})
        try:
            result, line = await extract(
                sessions, candidate, routes, clock, apply=change != "dry_run"
            )
            assert result is None
            assert (
                line.get("facts_wait")
                == ("route_budget" if change == "budget" else "route_refused")
                or change == "dry_run"
                and line["facts"] == "would_extract"
            )
            assert not case.rows() and canonical(case, clock()) == []
        finally:
            await db.dispose()

    asyncio.run(exercise())


def test_each_fallback_rechecks_current_destination_before_opening_its_key(
    postgres_harness: Any,
    report_fixture: Any,
    monkeypatch: Any,
) -> None:
    async def exercise() -> None:
        case, sessions, db, candidate, approval, routes, clock = await prepare(
            postgres_harness, report_fixture, kinds=("openai", "anthropic")
        )

        def handler(connection: Any, request: httpx.Request) -> httpx.Response:
            with case.engine.begin() as database:
                database.execute(
                    update(IntegrationSecret)
                    .where(IntegrationSecret.id == case.identifiers[1])
                    .values(retired_at=clock(), retired_by="fictional-test")
                )
            return httpx.Response(503)

        calls = mock_child(monkeypatch, case, candidate, handler)
        try:
            result, line = await extract(sessions, candidate, routes, clock)
            assert result is None and line["facts_outcome"] == "route_failed" and len(calls) == 1
            (row,) = canonical(case, clock())
            assert row.provider == "openai" and row.inr == Decimal("4.5")
        finally:
            await db.dispose()

    asyncio.run(exercise())


@pytest.mark.parametrize("field", ["submission", "created_at"])
def test_candidate_must_match_the_canonical_report_and_guest_source(
    postgres_harness: Any,
    report_fixture: Any,
    field: str,
) -> None:
    from dataclasses import replace

    async def exercise() -> None:
        case, sessions, db, candidate, approval, routes, clock = await prepare(
            postgres_harness, report_fixture
        )
        forged = replace(
            candidate,
            **(
                {"submission_id": uuid4()}
                if field == "submission"
                else {"created_at": candidate.created_at + timedelta(seconds=1)}
            ),
        )
        try:
            with pytest.raises(hub.Failure, match="route_source_unavailable"):
                await extract(sessions, forged, routes, clock)
            assert not case.rows() and canonical(case, clock()) == []
        finally:
            await db.dispose()

    asyncio.run(exercise())
