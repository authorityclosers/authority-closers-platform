"""Release 2 real feature journeys through the hub; HTTP and all data are synthetic."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import insert, select, update
from sqlalchemy.orm import sessionmaker

from ac_platform.ai_spend import ledger
from ac_platform.ask_dipak import library
from ac_platform.call_data import engine
from ac_platform.call_data.models import CallDataRun
from ac_platform.call_data.runner import process_call
from ac_platform.integrations import sealed
from ac_platform.integrations.models import IntegrationSecret
from ac_platform.lead_desk.ai_replies import companies
from ac_platform.provider_hub import envelope, features, mentor
from ac_platform.provider_hub.adapters import BASES, Failure, HttpAdapter
from ac_platform.provider_hub.storage import ATTEMPTS, ROUTES
from tests.database.test_call_data_postgresql import ANSWER, FakeModel, _call
from tests.database.test_call_data_postgresql import postgres_harness as postgres_harness

MASTER = sealed.SealKey(b"r" * 32, "c" * 16)
KEY = "fictional-release2-provider-secret"  # noqa: S105 - sentinel, not a credential


def configured(
    db: Any, tenant: UUID, feature: str, kind: str, *, model: str = "chosen-model"
) -> UUID:
    identifier = uuid4()
    db.execute(
        insert(IntegrationSecret).values(
            id=identifier,
            tenant_id=tenant,
            purpose="provider_key",
            seal_key_id=MASTER.key_id,
            hint=KEY[-4:],
            sealed=envelope.seal(
                MASTER, secret_id=identifier, tenant_id=tenant, environment="staging", value=KEY
            ),
            created_at=datetime.now(UTC),
            meta={
                "provider": "custom" if kind == "openai_compatible" else kind,
                "kind": kind,
                "base_url": BASES.get(kind, "https://custom.example/v1"),
                "tested": True,
                "environment": "staging",
                "models": [model],
            },
        )
    )
    db.execute(
        insert(ROUTES).values(
            id=uuid4(),
            tenant_id=tenant,
            environment="staging",
            feature=feature,
            revision=1,
            targets=[{"connection_id": str(identifier), "model": model}],
            created_at=datetime.now(UTC),
        )
    )
    return identifier


def adapter(
    kind: str, seen: list[Any], *, answer: Any = ANSWER, status: int = 200, mutate: Any = None
) -> Any:
    def handle(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if mutate:
            mutate()
        assert KEY not in str(request.url)
        body = json.loads(request.content)
        schema = (
            body.get("generationConfig", {}).get("responseJsonSchema")
            if kind == "gemini"
            else body.get("output_config", {}).get("format", {}).get("schema")
            if kind == "anthropic"
            else body.get("response_format", {}).get("json_schema", {}).get("schema")
        )
        if schema:

            def strict(value: Any) -> None:
                if isinstance(value, list):
                    for item in value:
                        strict(item)
                elif isinstance(value, dict):
                    if value.get("type") == "object":
                        assert value["additionalProperties"] is False
                        assert set(value["required"]) == set(value["properties"])
                    for item in value.values():
                        strict(item)

            strict(schema)
        text = answer if isinstance(answer, str) else json.dumps(answer)
        if kind == "gemini":
            payload = {
                "candidates": [{"content": {"parts": [{"text": text}]}}],
                "usageMetadata": {"promptTokenCount": 12, "candidatesTokenCount": 5},
            }
        elif kind == "anthropic":
            payload = {
                "content": [{"type": "text", "text": text}],
                "usage": {"input_tokens": 12, "output_tokens": 5},
            }
        else:
            payload = {
                "choices": [{"message": {"content": text}}],
                "usage": {"prompt_tokens": 12, "completion_tokens": 5},
            }
        return httpx.Response(status, json=payload)

    return lambda c: HttpAdapter(
        c, transport=httpx.MockTransport(handle), resolve=lambda _: "93.184.216.34"
    )


def process(db: Any, seeded: Any, runtime: Any) -> tuple[Any, FakeModel]:
    sessions = sessionmaker(db, expire_on_commit=False)
    with db.connect() as connection:
        call = engine.candidates(
            connection,
            not_before=datetime.now(UTC) - timedelta(hours=1),
            hours=48,
            limit=5,
            recording_id=seeded["recording_id"],
        )[0]
        settings, _ = engine.read_settings(connection)
    call.submission_id = seeded["submission_id"]
    fake = FakeModel()
    line = process_call(
        sessions,
        call,
        settings=settings,
        apply=True,
        trigger="operator",
        created_by="test:release2",
        model_client=fake,
        test_sources=set(),
        hub=runtime,
    )
    return line, fake


@pytest.mark.parametrize("kind", ["anthropic", "openai", "gemini", "xai", "openai_compatible"])
def test_real_call_analysis_selects_before_start_and_records_actual_destination(
    postgres_harness: Any,
    kind: str,
    caplog: pytest.LogCaptureFixture,
) -> None:
    seeded = _call(postgres_harness)
    tenant = seeded["owner"].tenant_id
    with postgres_harness.begin() as db:
        configured(db, tenant, "call_data.fast", kind)
    seen: list[Any] = []
    runtime = features.Runtime(
        postgres_harness, tenant, "staging", lambda: MASTER, adapter=adapter(kind, seen)
    )
    line, fake = process(postgres_harness, seeded, runtime)
    assert line["outcome"] == "succeeded", line
    assert fake.calls == 0 and len(seen) == 1
    with postgres_harness.connect() as db:
        rows = db.execute(
            select(CallDataRun)
            .where(CallDataRun.recording_id == seeded["recording_id"])
            .order_by(CallDataRun.created_at)
        ).all()
        attempts = db.execute(select(ATTEMPTS)).all()
        spend = [
            r
            for r in ledger.read(db, datetime.now(UTC) - timedelta(hours=1))
            if r.feature == "call_data_fast"
        ]
    assert [row.state for row in rows] == ["running", "succeeded"]
    expected = "custom" if kind == "openai_compatible" else kind
    assert all(row.provider == expected and row.model_id == "chosen-model" for row in rows)
    assert len(attempts) == 1 and attempts[0].outcome == "succeeded"
    assert attempts[0].input_tokens == 12 and attempts[0].cost_usd is None
    assert rows[-1].cost_inr == rows[0].cost_inr > 0  # unknown price retains hold
    assert sum(r.inr for r in spend) == rows[-1].cost_inr
    assert KEY not in str(line) + str(rows) + str(attempts) + caplog.text


def test_unset_call_analysis_uses_exact_legacy_model_without_opening_master(
    postgres_harness: Any,
) -> None:
    seeded = _call(postgres_harness)
    runtime = features.Runtime(
        postgres_harness,
        seeded["owner"].tenant_id,
        "staging",
        lambda: pytest.fail("default must not open master"),
        adapter=lambda _: pytest.fail("default must not dispatch hub"),
    )
    line, fake = process(postgres_harness, seeded, runtime)
    assert line["outcome"] == "succeeded" and fake.calls == 1


@pytest.mark.parametrize("failure", ["retired", "timeout", "invalid", "reflection"])
def test_call_analysis_fails_closed_and_retains_unknown_paid_hold(
    postgres_harness: Any,
    failure: str,
) -> None:
    seeded = _call(postgres_harness)
    tenant = seeded["owner"].tenant_id
    with postgres_harness.begin() as db:
        identifier = configured(db, tenant, "call_data.fast", "openai")
        if failure == "retired":
            db.execute(
                update(IntegrationSecret)
                .where(IntegrationSecret.id == identifier)
                .values(
                    retired_at=datetime.now(UTC),
                    retired_by=f"settings:person:{seeded['owner'].person_id}",
                )
            )
    seen: list[Any] = []
    selected = adapter("openai", seen, answer=KEY if failure == "reflection" else "invalid JSON")
    if failure == "timeout":

        def selected(connection: Any) -> Any:
            class Timeout:
                def chat(self, request: Any) -> Any:
                    raise Failure("provider_timeout_uncertain")

            return Timeout()

    runtime = features.Runtime(
        postgres_harness, tenant, "staging", lambda: MASTER, adapter=selected
    )
    line, fake = process(postgres_harness, seeded, runtime)
    assert fake.calls == 0
    with postgres_harness.connect() as db:
        rows = db.execute(
            select(CallDataRun)
            .where(CallDataRun.recording_id == seeded["recording_id"])
            .order_by(CallDataRun.created_at)
        ).all()
    if failure == "retired":
        assert "skipped" in line and rows == [] and seen == []
    else:
        assert line["outcome"].startswith("failed:")
        assert rows[-1].cost_inr == rows[0].cost_inr > 0


@pytest.mark.parametrize("kind", ["anthropic", "openai", "gemini", "xai", "openai_compatible"])
def test_real_mentor_reply_uses_same_hub_and_only_seller_visible_lesson(
    postgres_harness: Any,
    kind: str,
    caplog: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Ask Dipak speaks only through companies the privacy page names: name them all here.
    monkeypatch.setattr(companies, "ASK_DIPAK_ON_THE_PRIVACY_PAGE", ("gemini", "anthropic"))
    seeded = _call(postgres_harness)
    tenant, person = seeded["owner"].tenant_id, seeded["owner"].person_id
    with postgres_harness.begin() as db:
        configured(db, tenant, "ask_dipak", kind)
    seen: list[Any] = []
    runtime = features.Runtime(
        postgres_harness,
        tenant,
        "staging",
        lambda: MASTER,
        adapter=adapter(kind, seen, answer="Practise the supplied next-call mission."),
    )
    lesson = {**library.bundled().lessons["PB03"], "lock": "private-lock-must-not-leave"}
    result = mentor.reply(
        runtime,
        tenant=tenant,
        person=person,
        question="How can I practise?",
        lessons={"PB03": lesson},
        version=library.bundled().version,
        history=[{"role": "user", "text": "SYNTHETIC_THREAD_PARTNER_FRIDAY"}],
    )
    assert result and result["draft"] is True and result["lesson_ids"] == ["PB03"]
    assert len(seen) == 1 and b"private-lock-must-not-leave" not in seen[0].content
    assert b"SYNTHETIC_THREAD_PARTNER_FRIDAY" in seen[0].content
    with postgres_harness.connect() as db:
        rows = db.execute(select(ATTEMPTS).where(ATTEMPTS.c.feature == "ask_dipak")).all()
        spending = [
            r
            for r in ledger.read(db, datetime.now(UTC) - timedelta(hours=1))
            if r.feature == "ask_dipak"
        ]
    assert len(rows) == 1 and rows[0].model == "chosen-model"
    assert len(spending) == 1 and spending[0].requests == 1 and spending[0].inr > 0
    assert KEY not in str(result) + str(rows) + caplog.text


def test_unset_mentor_is_retrieval_only_and_sends_no_network(postgres_harness: Any) -> None:
    seeded = _call(postgres_harness)
    tenant, person = seeded["owner"].tenant_id, seeded["owner"].person_id
    runtime = features.Runtime(
        postgres_harness,
        tenant,
        "staging",
        lambda: pytest.fail("default must not open master"),
        adapter=lambda _: pytest.fail("default must not call provider"),
    )
    assert (
        mentor.reply(
            runtime,
            tenant=tenant,
            person=person,
            question="Synthetic",
            lessons={"PB03": library.bundled().lessons["PB03"]},
            version=library.bundled().version,
        )
        is None
    )


def test_mentor_memory_is_bound_to_admission_and_cannot_swap_after_planning(
    postgres_harness: Any,
) -> None:
    seeded = _call(postgres_harness)
    tenant, person = seeded["owner"].tenant_id, seeded["owner"].person_id
    with postgres_harness.begin() as db:
        configured(db, tenant, "ask_dipak", "openai")
    runtime = features.Runtime(
        postgres_harness, tenant, "staging", lambda: pytest.fail("no key for mismatched memory")
    )
    prepared = []
    for situation in ("partner decides Friday", "budget approved Monday"):
        with postgres_harness.begin() as db:
            result = mentor.prepare(
                runtime,
                db,
                tenant=tenant,
                person=person,
                question="What if they defer again?",
                lessons={"PB03": library.bundled().lessons["PB03"]},
                version=library.bundled().version,
                history=[{"role": "user", "text": situation}],
            )
            assert result is not None
            prepared.append(result)
    first, second = prepared
    assert first[0][0].source != second[0][0].source
    assert first[0][0].request_sha256 != second[0][0].request_sha256
    with pytest.raises(Failure, match="route_plan_mismatch"):
        runtime.execute(first[0], second[1])
    with postgres_harness.connect() as db:
        assert db.execute(select(ATTEMPTS)).first() is None


def test_mentor_unknown_usage_keeps_hold_and_prevents_second_dispatch(
    postgres_harness: Any,
) -> None:
    seeded = _call(postgres_harness)
    tenant, person = seeded["owner"].tenant_id, seeded["owner"].person_id
    with postgres_harness.begin() as db:
        configured(db, tenant, "ask_dipak", "openai")
        from ac_platform.ai_spend.models import AiSpendSettings
        from ac_platform.ai_spend.policy import defaults

        config = defaults("staging")
        config["daily_cap_inr"] = 10
        db.execute(
            insert(AiSpendSettings).values(
                id=uuid4(),
                revision=1,
                config=config,
                created_at=datetime.now(UTC),
                created_by_person_id=person,
            )
        )

    seen: list[Any] = []
    runtime = features.Runtime(
        postgres_harness,
        tenant,
        "staging",
        lambda: MASTER,
        adapter=adapter("openai", seen, answer="Synthetic draft"),
    )
    command = dict(
        tenant=tenant,
        person=person,
        question="How can I practise?",
        lessons={"PB03": library.bundled().lessons["PB03"]},
        version=library.bundled().version,
    )
    assert mentor.reply(runtime, **command)
    with pytest.raises(Failure, match="feature_spend_unavailable"):
        mentor.reply(runtime, **command)
    with postgres_harness.connect() as db:
        row = db.execute(select(ATTEMPTS)).one()
        totals = ledger.totals(ledger.read(db, datetime.now(UTC) - timedelta(hours=24)))
    assert row.cost_usd is None and row.reserved_cost_usd > 0
    assert totals.by_feature["ask_dipak"] == 10 and len(seen) == 1


@pytest.mark.parametrize("change", ["route", "retire", "budget", "library"])
def test_mentor_rechecks_before_dispatch_without_opening_key(
    postgres_harness: Any,
    change: str,
) -> None:
    from ac_platform.ai_spend.models import AiSpendSettings
    from ac_platform.ai_spend.policy import defaults

    seeded = _call(postgres_harness)
    tenant, person = seeded["owner"].tenant_id, seeded["owner"].person_id
    with postgres_harness.begin() as db:
        identifier = configured(db, tenant, "ask_dipak", "openai")
    runtime = features.Runtime(
        postgres_harness, tenant, "staging", lambda: pytest.fail("no key before authority recheck")
    )
    with postgres_harness.begin() as db:
        prepared = mentor.prepare(
            runtime,
            db,
            tenant=tenant,
            person=person,
            question="Synthetic",
            lessons={"PB03": library.bundled().lessons["PB03"]},
            version=library.bundled().version,
        )
    assert prepared is not None
    plan, request = prepared
    with postgres_harness.begin() as db:
        if change == "route":
            db.execute(
                insert(ROUTES).values(
                    id=uuid4(),
                    tenant_id=tenant,
                    environment="staging",
                    feature="ask_dipak",
                    revision=2,
                    targets=[],
                    created_at=datetime.now(UTC),
                )
            )
        elif change == "retire":
            db.execute(
                update(IntegrationSecret)
                .where(IntegrationSecret.id == identifier)
                .values(retired_at=datetime.now(UTC), retired_by=f"settings:person:{person}")
            )
        elif change == "budget":
            config = defaults("staging")
            config["daily_cap_inr"] = 0
            db.execute(
                insert(AiSpendSettings).values(
                    id=uuid4(),
                    revision=1,
                    config=config,
                    created_at=datetime.now(UTC),
                    created_by_person_id=person,
                )
            )
        else:
            from ac_platform.ask_dipak.models import SalesXrayAskDipakLibraryVersion as Version

            db.execute(
                insert(Version).values(
                    id=uuid4(),
                    content_sha256="f" * 64,
                    lessons={},
                    source={},
                    lesson_count=150,
                    approved_by="Test Owner",
                    issue="TEST-RELEASE2",
                    created_at=datetime.now(UTC),
                )
            )
    with pytest.raises(Failure):
        runtime.execute(plan, request)
    with postgres_harness.connect() as db:
        assert not db.execute(select(ATTEMPTS)).all()


def test_two_mentor_plans_cannot_both_spend_the_same_headroom(postgres_harness: Any) -> None:
    seeded = _call(postgres_harness)
    tenant, person = seeded["owner"].tenant_id, seeded["owner"].person_id
    with postgres_harness.begin() as db:
        configured(db, tenant, "ask_dipak", "openai")
        from ac_platform.ai_spend.models import AiSpendSettings
        from ac_platform.ai_spend.policy import defaults

        config = defaults("staging")
        config["daily_cap_inr"] = 10
        db.execute(
            insert(AiSpendSettings).values(
                id=uuid4(),
                revision=1,
                config=config,
                created_at=datetime.now(UTC),
                created_by_person_id=person,
            )
        )

    seen: list[Any] = []
    runtime = features.Runtime(
        postgres_harness,
        tenant,
        "staging",
        lambda: MASTER,
        adapter=adapter("openai", seen, answer="Synthetic draft"),
    )
    ready = []
    for _ in range(2):
        with postgres_harness.begin() as db:
            ready.append(
                mentor.prepare(
                    runtime,
                    db,
                    tenant=tenant,
                    person=person,
                    question="Synthetic",
                    lessons={"PB03": library.bundled().lessons["PB03"]},
                    version=library.bundled().version,
                )
            )
    assert all(ready)
    runtime.execute(*ready[0])
    with pytest.raises(Failure, match="feature_spend_unavailable"):
        runtime.execute(*ready[1])
    assert len(seen) == 1


def test_mentor_http_auth_origin_optional_route_and_labelled_draft(
    postgres_harness: Any,
    tmp_path: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from ac_platform.ask_dipak.coaching_http import install_ask_dipak_coaching_http
    from ac_platform.http.routes import RouteContext
    from tests.database.test_conversation_postgresql import run
    from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        tenant = setup.state.tenant_id
        settings = setup.settings.model_copy(
            update={
                "operations_tenant_id": tenant,
                "environment": "staging",
                "external_side_effects_hold": False,
            }
        )
        seen: list[Any] = []
        runtime = features.Runtime(
            postgres_harness,
            tenant,
            "staging",
            lambda: MASTER,
            adapter=adapter("openai", seen, answer="Synthetic AI draft"),
        )
        monkeypatch.setattr(features, "from_settings", lambda _: runtime)
        install_ask_dipak_coaching_http(
            setup.app, RouteContext(settings, setup.require_actor, setup.sessions)
        )
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as http:
                assert (await http.get("/v1/sales-xray/ask-dipak/mentor")).status_code == 401
                http.cookies.set(settings.session_cookie_name, setup.token)
                assert (await http.get("/v1/sales-xray/ask-dipak/mentor")).json() == {
                    "enabled": False
                }
                body = {"question": "How can I practise?", "lesson_id": "PB03"}
                assert (
                    await http.post("/v1/sales-xray/ask-dipak/mentor", json=body)
                ).status_code == 403
                async with setup.sessions() as db, db.begin():
                    await db.run_sync(lambda sync: configured(sync, tenant, "ask_dipak", "openai"))
                status = await http.get("/v1/sales-xray/ask-dipak/mentor")
                assert status.json() == {"enabled": True}
                assert "no-store" in status.headers["cache-control"]
                result = await http.post(
                    "/v1/sales-xray/ask-dipak/mentor", json=body, headers={"Origin": ORIGIN}
                )
                assert result.status_code == 200, result.text
                assert result.json() == {
                    "enabled": True,
                    "answer": "Synthetic AI draft",
                    "draft": True,
                    "lesson_ids": ["PB03"],
                }
                assert KEY not in result.text and len(seen) == 1
                wrong_host = await http.get(
                    "/v1/sales-xray/ask-dipak/mentor", headers={"Host": "other.example"}
                )
                assert wrong_host.status_code in {401, 404}
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_known_model_mentor_settles_estimate_and_releases_reservation(
    postgres_harness: Any,
) -> None:
    seeded = _call(postgres_harness)
    tenant, person = seeded["owner"].tenant_id, seeded["owner"].person_id
    with postgres_harness.begin() as db:
        configured(db, tenant, "ask_dipak", "gemini", model="gemini-3.8-flash")
    seen: list[Any] = []
    runtime = features.Runtime(
        postgres_harness,
        tenant,
        "staging",
        lambda: MASTER,
        adapter=adapter("gemini", seen, answer="Synthetic draft"),
    )
    for _ in range(2):
        assert mentor.reply(
            runtime,
            tenant=tenant,
            person=person,
            question="Synthetic",
            lessons={"PB03": library.bundled().lessons["PB03"]},
            version=library.bundled().version,
        )
    with postgres_harness.connect() as db:
        rows = db.execute(select(ATTEMPTS)).all()
        totals = ledger.totals(ledger.read(db, datetime.now(UTC) - timedelta(hours=24)))
    assert len(rows) == 2 and len(seen) == 2
    assert all(
        row.cost_usd is not None and 0 < row.cost_usd < row.reserved_cost_usd for row in rows
    )
    assert 0 < totals.by_feature["ask_dipak"] < 2


def test_call_analysis_oversized_usage_cannot_overflow_legacy_display_columns(
    postgres_harness: Any,
) -> None:
    from ac_platform.provider_hub.adapters import Answer, Usage

    seeded = _call(postgres_harness)
    tenant = seeded["owner"].tenant_id
    with postgres_harness.begin() as db:
        configured(db, tenant, "call_data.fast", "openai")

    class Oversized:
        def __init__(self, _: Any) -> None:
            pass

        def chat(self, _: Any) -> Answer:
            return Answer(json.dumps(ANSWER), [], Usage(10**12, 10**12))

    runtime = features.Runtime(
        postgres_harness, tenant, "staging", lambda: MASTER, adapter=Oversized
    )
    line, fake = process(postgres_harness, seeded, runtime)
    assert line["outcome"] == "failed:route_output_bound_exceeded" and fake.calls == 0
    with postgres_harness.connect() as db:
        row = db.execute(select(ATTEMPTS)).one()
        runs = db.execute(
            select(CallDataRun).where(CallDataRun.recording_id == seeded["recording_id"])
        ).all()
    assert row.input_tokens == row.output_tokens == 10**12
    assert len(runs) == 2 and runs[-1].input_tokens is None and runs[-1].output_tokens is None
    assert runs[-1].cost_inr > 0


def test_mentor_rate_limit_is_checked_before_key_open_or_http(postgres_harness: Any) -> None:
    seeded = _call(postgres_harness)
    tenant, person = seeded["owner"].tenant_id, seeded["owner"].person_id
    with postgres_harness.begin() as db:
        identifier = configured(db, tenant, "ask_dipak", "openai")
        for _ in range(20):
            db.execute(
                insert(ATTEMPTS).values(
                    id=uuid4(),
                    tenant_id=tenant,
                    environment="staging",
                    feature="ask_dipak",
                    connection_id=identifier,
                    model="chosen-model",
                    route_revision=1,
                    started_at=datetime.now(UTC),
                    outcome="succeeded",
                    cost_usd=0,
                )
            )
    runtime = features.Runtime(
        postgres_harness, tenant, "staging", lambda: pytest.fail("rate limit before key")
    )
    with pytest.raises(Failure, match="feature_rate_limited"):
        mentor.reply(
            runtime,
            tenant=tenant,
            person=person,
            question="Synthetic",
            lessons={"PB03": library.bundled().lessons["PB03"]},
            version=library.bundled().version,
        )
