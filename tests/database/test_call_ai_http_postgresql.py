"""AI on calls through the HTTP API on PostgreSQL (owner, 21 Oct 2026).

Only an organisation's owners and admins change levels; every member can read them.
A seller on Data only uploads a call: it stops after its transcript, says why, releases
its minutes and offers no retry. An admin's "Get full report" records the upgrade and
prepares a fresh plan; accepted, it reuses the saved transcript (one transcription in
all), finishes the report and delivers the call's minutes once. Fictional people and
the synthetic local providers only.
"""

from __future__ import annotations

import hashlib
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import select, update

from ac_platform.admin_actions import runner
from ac_platform.admin_actions.core import ActionError, Caller
from ac_platform.audit.models import AuditEvent
from ac_platform.call_ai import policy as call_ai_policy
from ac_platform.call_ai import store
from ac_platform.call_ai.http import install_call_ai_http
from ac_platform.call_ai.models import CallAiDecision, CallAiSettings
from ac_platform.conversation_intelligence.acquisition_models import (
    ConversationReportMinuteEvent,
)
from ac_platform.conversation_intelligence.inference_worker import ConversationInferenceWorker
from ac_platform.conversation_intelligence.models import (
    ConversationInferenceTask,
    ConversationProcessingPlan,
)
from ac_platform.conversation_intelligence.processing_plan import ProcessingPlanScheduler
from ac_platform.conversation_intelligence.speaker_map_models import (
    ConversationSpeakerMapRevision,
)
from ac_platform.http.routes import RouteContext
from ac_platform.outbox.repository import RetryPolicy
from ac_platform.tenancy.models import Membership
from tests.database.test_conversation_account_library_postgresql import _session
from tests.database.test_conversation_failure_observation_postgresql import (
    seed_measured_fixture,
)
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_conversation_reporting_pipeline_postgresql import ReportingBroker
from tests.database.test_conversation_submission_http_postgresql import (
    ORIGIN,
    PREFIX,
    _make_due,
    _setup,
    _upload_for_read_test,
)
from tests.database.test_conversation_worker_postgresql import _reconcile, _wav_one_second_48k
from tests.database.test_lead_desk_postgresql import _organisation
from tests.unit.conversation_intelligence.test_acquisition_source import ValidationFixtureRuntime
from tests.unit.conversation_intelligence.test_alignment import _signal

WRITE = {"Origin": ORIGIN, "Content-Type": "application/json"}
BASE = "/v1/sales-xray/call-ai"


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


def _admin_key(
    setup: Any, scopes: frozenset[str] = frozenset({"team:read", "org:manage"})
) -> Caller:
    """The organisation's admin's own API key, as the admin actions see it."""
    return Caller(
        person_id=setup.state.person_id,
        tier="org_admin",
        channel="cli",
        tenant_id=setup.state.tenant_id,
        key_prefix="sxk_test_abcd",
        scopes=scopes,
    )


def _install(setup: Any) -> None:
    # As the Lead Desk tests do: this harness's own workspace is not the learner one.
    settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
    install_call_ai_http(setup.app, RouteContext(settings, setup.require_actor, setup.sessions))


def test_only_owners_and_admins_change_levels_and_every_save_is_audited(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)  # the signed-in person is an admin here
            _install(setup)
            tenant = setup.state.tenant_id
            seller = await seed(setup.engine, tenant_id=tenant, role="member")
            seller_token = await _session(setup, seller)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:

                def as_(token: str) -> None:
                    client.cookies.clear()
                    client.cookies.set(setup.settings.session_cookie_name, token)

                as_(seller_token)
                seen = await client.get(BASE)
                assert seen.status_code == 200, seen.text
                assert seen.headers["cache-control"] == "private, no-store"
                body = seen.json()
                assert (body["revision"], body["default"], body["people"]) == (None, "full", [])
                assert body["can_edit"] is False
                assert body["you"] == {"level": "full", "source": "organisation"}
                assert [level["id"] for level in body["levels"]] == [
                    "off",
                    "data_only",
                    "auto",
                    "full",
                ]
                refused = await client.put(
                    BASE + "/default",
                    json={"expected_revision": None, "level": "off"},
                    headers=WRITE,
                )
                assert refused.status_code == 403
                refused = await client.put(
                    f"{BASE}/people/{seller.person_id}",
                    json={"expected_revision": None, "level": "full"},
                    headers=WRITE,
                )
                assert refused.status_code == 403

                as_(setup.token)
                # Writes come only from the Sales Xray page itself.
                elsewhere = await client.put(
                    BASE + "/default",
                    json={"expected_revision": None, "level": "data_only"},
                    headers={"Origin": "https://elsewhere.example.test"},
                )
                assert elsewhere.status_code == 403
                saved = await client.put(
                    BASE + "/default",
                    json={"expected_revision": None, "level": "data_only"},
                    headers=WRITE,
                )
                assert saved.status_code == 200, saved.text
                assert (saved.json()["revision"], saved.json()["default"]) == (1, "data_only")
                assert saved.json()["can_edit"] is True
                person = await client.put(
                    f"{BASE}/people/{seller.person_id}",
                    json={"expected_revision": 1, "level": "off"},
                    headers=WRITE,
                )
                assert person.status_code == 200, person.text
                assert person.json()["revision"] == 2
                assert person.json()["people"] == [
                    {
                        "person_id": str(seller.person_id),
                        "name": "Synthetic Worker Owner",
                        "level": "off",
                    }
                ]
                stale = await client.put(
                    BASE + "/default",
                    json={"expected_revision": 1, "level": "full"},
                    headers=WRITE,
                )
                assert stale.status_code == 409
                stranger = await client.put(
                    f"{BASE}/people/{uuid4()}",
                    json={"expected_revision": 2, "level": "off"},
                    headers=WRITE,
                )
                assert stranger.status_code == 404
                bad = await client.put(
                    BASE + "/default",
                    json={"expected_revision": 2, "level": "cheap"},
                    headers=WRITE,
                )
                assert bad.status_code == 422

                as_(seller_token)
                mine = (await client.get(BASE)).json()
                assert mine["you"] == {"level": "off", "source": "person"}

                as_(setup.token)
                cleared = await client.put(
                    f"{BASE}/people/{seller.person_id}",
                    json={"expected_revision": 2, "level": None},
                    headers=WRITE,
                )
                assert cleared.status_code == 200, cleared.text
                assert (cleared.json()["revision"], cleared.json()["people"]) == (3, [])

            async with setup.sessions() as db:
                revisions = (
                    await db.scalars(
                        select(CallAiSettings.revision)
                        .where(CallAiSettings.tenant_id == tenant)
                        .order_by(CallAiSettings.revision)
                    )
                ).all()
                assert list(revisions) == [1, 2, 3]
                events = (
                    await db.scalars(
                        select(AuditEvent)
                        .where(AuditEvent.action.like("sales_xray.call_ai.%"))
                        .order_by(AuditEvent.sequence_no)
                    )
                ).all()
                assert [event.action for event in events] == [
                    "sales_xray.call_ai.default_changed",
                    "sales_xray.call_ai.person_changed",
                    "sales_xray.call_ai.person_changed",
                ]
                assert all(event.actor_person_id == setup.state.person_id for event in events)
                assert events[1].payload["before"]["people"] == {}
                assert events[1].payload["after"]["people"] == {str(seller.person_id): "off"}
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_owners_and_admins_choose_what_short_calls_get_and_levels_keep_it(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """Owner, 11 Dec 2026: a short call with real dialogue gets its full report by default;
    the organisation may hold short calls instead. Owners and admins only, a new revision
    and an audit event per save, and saving a level keeps the choice."""

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)  # the signed-in person is an admin here
            _install(setup)
            tenant = setup.state.tenant_id
            seller = await seed(setup.engine, tenant_id=tenant, role="member")
            seller_token = await _session(setup, seller)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:

                def as_(token: str) -> None:
                    client.cookies.clear()
                    client.cookies.set(setup.settings.session_cookie_name, token)

                as_(seller_token)
                body = (await client.get(BASE)).json()
                assert body["short_calls"] == "report"
                assert [choice["id"] for choice in body["short_call_choices"]] == [
                    "report",
                    "hold",
                ]
                refused = await client.put(
                    BASE + "/short-calls",
                    json={"expected_revision": None, "short_calls": "hold"},
                    headers=WRITE,
                )
                assert refused.status_code == 403

                as_(setup.token)
                held = await client.put(
                    BASE + "/short-calls",
                    json={"expected_revision": None, "short_calls": "hold"},
                    headers=WRITE,
                )
                assert held.status_code == 200, held.text
                assert (held.json()["revision"], held.json()["short_calls"]) == (1, "hold")
                bad = await client.put(
                    BASE + "/short-calls",
                    json={"expected_revision": 1, "short_calls": "sometimes"},
                    headers=WRITE,
                )
                assert bad.status_code == 422
                level = await client.put(
                    BASE + "/default",
                    json={"expected_revision": 1, "level": "data_only"},
                    headers=WRITE,
                )
                assert level.status_code == 200, level.text
                assert (level.json()["default"], level.json()["short_calls"]) == (
                    "data_only",
                    "hold",
                )
                person = await client.put(
                    f"{BASE}/people/{seller.person_id}",
                    json={"expected_revision": 2, "level": "full"},
                    headers=WRITE,
                )
                assert person.json()["short_calls"] == "hold"
                back = await client.put(
                    BASE + "/short-calls",
                    json={"expected_revision": 3, "short_calls": "report"},
                    headers=WRITE,
                )
                assert (back.json()["revision"], back.json()["short_calls"]) == (4, "report")

            async with setup.sessions() as db:
                events = (
                    await db.scalars(
                        select(AuditEvent)
                        .where(AuditEvent.action == "sales_xray.call_ai.short_calls_changed")
                        .order_by(AuditEvent.sequence_no)
                    )
                ).all()
                assert [event.payload["short_calls"] for event in events] == ["hold", "report"]
                assert "short_calls" not in events[0].payload["before"]
                assert events[0].payload["after"]["short_calls"] == "hold"
        finally:
            await setup.engine.dispose()

    run(exercise())


@pytest.mark.parametrize("why", ["data_only", "short_call", "held_dialogue"])
def test_a_stopped_call_keeps_its_transcript_and_an_admin_gets_its_full_report(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, why: str
) -> None:
    """Data only (the seller's level) and a short call (owner, 21 Oct 2026: under a minute
    or no conversation, in every organisation) stop after the transcript the same way. With
    the organisation's short calls on hold (Dipak, 20 Dec 2026), a call under a minute where
    both sides talk stops there too, and Get full report still gives its report."""
    monkeypatch.setattr(RetryPolicy, "delay_for_attempt", lambda *a, **k: timedelta(microseconds=1))
    if why != "data_only":
        # The test environment keeps the rule off for its fixture calls; this test turns it on.
        monkeypatch.setattr(call_ai_policy, "SHORT_RULE_OFF", frozenset())
    if why == "held_dialogue":
        # The fixture's 1-second transcript, read as a short call with real dialogue.
        monkeypatch.setattr(call_ai_policy, "short_call_reason", lambda transcript: "short_call")
        monkeypatch.setattr(call_ai_policy, "two_way_dialogue", lambda transcript: True)
    seller_level = "data_only" if why == "data_only" else "full"
    code, reason = {
        "data_only": ("ai_data_only", "level"),
        "short_call": ("ai_no_conversation", "no_conversation"),
        "held_dialogue": ("ai_short_call", "short_call"),
    }[why]

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path, gemini=True)
        setup.native.validate_source = ValidationFixtureRuntime().validate_source
        try:
            await _organisation(setup)
            tenant = setup.state.tenant_id
            seller = await seed(setup.engine, tenant_id=tenant, role="member")
            seller_token = await _session(setup, seller)
            async with setup.sessions() as db, db.begin():
                db.add(
                    CallAiSettings(
                        id=uuid4(),
                        tenant_id=tenant,
                        revision=1,
                        config={
                            "default": "full",
                            "people": {str(seller.person_id): seller_level},
                        },
                        created_by_person_id=setup.state.person_id,
                        created_at=datetime.now(UTC),
                    )
                )
            if why == "held_dialogue":
                # Set as sx-ship will: the admin action, run by the organisation's admin key.
                runner.LIMITS.reset()
                async with setup.sessions() as db, db.begin():
                    held = await runner.run(
                        db,
                        _admin_key(setup),
                        "calls.set_short_calls",
                        {"short_calls": "hold"},
                        apply=True,
                        reason="Fictional request: no report under a minute",
                        request_id="hold-short-calls",
                    )
                assert held["after"]["short_calls"] == "hold"
            broker = ReportingBroker(_wav_one_second_48k())
            worker = ConversationInferenceWorker(
                setup.sessions, setup.runtime.storage, broker, authority=setup.authority
            )
            scheduler = ProcessingPlanScheduler(setup.sessions, setup.authority)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:

                def as_(token: str) -> None:
                    client.cookies.clear()
                    client.cookies.set(setup.settings.session_cookie_name, token)

                async def accept(plan: dict[str, Any], key: str) -> httpx.Response:
                    return await client.post(
                        path + "/plan",
                        json={
                            "plan_id": plan["id"],
                            "plan_fingerprint": plan["plan_fingerprint"],
                            "privacy_revision": plan["privacy_revision"],
                            "accepted": True,
                        },
                        headers={"Origin": ORIGIN, "Idempotency-Key": key},
                    )

                async def drive(plan_id: UUID, until: str) -> None:
                    for _ in range(10):
                        await worker.run_once()
                        await _make_due(setup, plan_id)
                        await scheduler.step()
                        async with setup.sessions() as db:
                            row = await db.get(ConversationProcessingPlan, plan_id)
                            assert row is not None
                            if row.state == until:
                                return
                    raise AssertionError(f"The plan never reached {until}.")

                as_(seller_token)
                path, submission = await _upload_for_read_test(setup, client)
                await _reconcile(setup.sessions, setup.state)
                recording_id = UUID((await client.get(path)).json()["recording_id"])
                await seed_measured_fixture(
                    setup.sessions,
                    SimpleNamespace(recording_id=recording_id),
                    signal_payload=_signal(
                        source_sha256=hashlib.sha256(_wav_one_second_48k()).hexdigest()
                    ),
                )
                quoted = await client.post(
                    path + "/plan/quote", headers={"Origin": ORIGIN, "Idempotency-Key": "seller"}
                )
                assert quoted.status_code == 201, quoted.text
                first = quoted.json()
                assert (await accept(first, "seller:accept")).status_code == 202
                await drive(UUID(first["id"]), "held")

                stopped = (await client.get(path)).json()
                assert stopped["failure_code"] == code
                assert (stopped["run_state"], stopped["minute_state"]) == ("failed", "released")
                assert stopped["retry_available"] is False
                listed = (await client.get(f"{PREFIX}/submissions?include_report=true")).json()[
                    "submissions"
                ]
                assert stopped["report"] == next(
                    row["report"] for row in listed if row["submission_id"] == str(submission)
                )
                assert stopped["report"] == {
                    "id": str(submission),
                    "state": "none" if why == "data_only" else "short",
                    "eta_s": None,
                }
                assert stopped["ai_skip"] == {
                    "level": seller_level,
                    "reason": reason,
                    "stopped_before": "C4",
                    "can_upgrade": False,
                }
                # The transcript was made (one request); no facts or coaching.
                assert broker.calls == 1
                assert stopped["partial_results"]["transcript"] is not None
                # The seller can't upgrade their own call: only owners and admins can.
                mine = await client.post(
                    path + "/full-report", headers={"Origin": ORIGIN, "Idempotency-Key": "s-1"}
                )
                assert mine.status_code == 403

                as_(setup.token)
                seen = (await client.get(path)).json()
                assert seen["ai_skip"]["can_upgrade"] is True
                if why == "short_call":
                    # The 1 s fixture is no conversation: a full report, a new plan, its
                    # acceptance and a retry are refused before any work, every time
                    # (orchestrator, 11 Dec 2026); the read above is unchanged.
                    words = "This call has no conversation to report on."
                    for _ in range(2):
                        refused = await client.post(
                            path + "/full-report",
                            headers={"Origin": ORIGIN, "Idempotency-Key": "admin-full"},
                        )
                        assert refused.status_code == 409, refused.text
                        assert refused.json()["detail"] == words
                    quote = await client.post(
                        path + "/plan/quote",
                        headers={"Origin": ORIGIN, "Idempotency-Key": "admin-quote"},
                    )
                    assert (quote.status_code, quote.json()["detail"]) == (409, words)
                    again = await accept(first, "admin:accept")
                    assert (again.status_code, again.json()["detail"]) == (409, words)
                    as_(seller_token)
                    retried = await client.post(
                        path + "/retry", headers={"Origin": ORIGIN, "Idempotency-Key": "s-retry"}
                    )
                    assert (retried.status_code, retried.json()["detail"]) == (409, words)
                    assert broker.calls == 1
                    async with setup.sessions() as db:
                        plans = (
                            await db.scalars(
                                select(ConversationProcessingPlan.state).where(
                                    ConversationProcessingPlan.recording_id == recording_id
                                )
                            )
                        ).all()
                        assert list(plans) == ["held"]
                        decisions = (
                            await db.scalars(
                                select(CallAiDecision.decision).where(
                                    CallAiDecision.recording_id == recording_id
                                )
                            )
                        ).all()
                        assert list(decisions) == ["skipped"]
                        assert (
                            await db.scalar(
                                select(AuditEvent).where(
                                    AuditEvent.action == "sales_xray.call_ai.full_report"
                                )
                            )
                        ) is None
                    return
                prepared, again = [
                    await client.post(
                        path + "/full-report",
                        headers={"Origin": ORIGIN, "Idempotency-Key": "admin-full"},
                    )
                    for _ in range(2)
                ]
                assert prepared.status_code == again.status_code == 201, prepared.text
                fresh = prepared.json()
                assert fresh["id"] == again.json()["id"] != first["id"]
                assert fresh["state"] == "quoted" and not fresh["accepted"]
                assert (await accept(fresh, "admin-full:accept")).status_code == 202
                await drive(UUID(fresh["id"]), "completed")

                as_(seller_token)
                done = (await client.get(path)).json()
                assert (done["run_state"], done["minute_state"]) == ("done", "delivered")
                assert done["ai_skip"] is None
                assert (await client.get(path + "/report")).status_code == 200
                # One transcription in all: the full report reused the saved transcript.
                assert broker.calls == 3
                # Nothing left to upgrade.
                as_(setup.token)
                late = await client.post(
                    path + "/full-report", headers={"Origin": ORIGIN, "Idempotency-Key": "late"}
                )
                assert late.status_code == 409

            async with setup.sessions() as db:
                stages = (
                    await db.scalars(
                        select(ConversationInferenceTask.stage)
                        .where(ConversationInferenceTask.recording_id == recording_id)
                        .order_by(ConversationInferenceTask.created_at)
                    )
                ).all()
                assert list(stages) == ["C2", "C4", "C5"]
                decisions = (
                    await db.scalars(
                        select(CallAiDecision)
                        .where(CallAiDecision.recording_id == recording_id)
                        .order_by(CallAiDecision.created_at)
                    )
                ).all()
                assert [(row.decision, row.level, row.stage, row.reason) for row in decisions] == [
                    ("skipped", seller_level, "C4", reason),
                    ("upgraded", seller_level, None, None),
                ]
                assert decisions[0].person_id == seller.person_id
                assert decisions[1].actor_person_id == setup.state.person_id
                kinds = (
                    await db.scalars(
                        select(ConversationReportMinuteEvent.kind).order_by(
                            ConversationReportMinuteEvent.revision
                        )
                    )
                ).all()
                assert list(kinds)[-1] == "delivered" and "released" in kinds
                audited = await db.scalar(
                    select(AuditEvent).where(AuditEvent.action == "sales_xray.call_ai.full_report")
                )
                assert audited is not None
                assert audited.resource_id == str(submission)
                assert audited.payload["call_owner_person_id"] == str(seller.person_id)
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_a_member_cannot_upgrade_a_call(postgres_harness: Any, tmp_path: Path) -> None:
    """A removed admin loses "Get full report" at once (current role, never cached)."""

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            async with setup.sessions() as db, db.begin():
                await db.execute(
                    update(Membership)
                    .where(Membership.person_id == setup.state.person_id)
                    .values(role="member")
                )
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                path, _ = await _upload_for_read_test(setup, client)
                refused = await client.post(
                    path + "/full-report", headers={"Origin": ORIGIN, "Idempotency-Key": "m-1"}
                )
                assert refused.status_code == 403
        finally:
            await setup.engine.dispose()

    run(exercise())


@pytest.mark.parametrize("in_parts", [False, True])
def test_a_full_call_labels_its_speakers_before_the_report(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, in_parts: bool
) -> None:
    """Owner, 11 Dec 2026 ("Get the speaker right"): when the call's speakers can be told
    apart without asking (``speaker_auto``), the plan saves the call's first speaker
    revision for its owner before C5, marked automatic and audited as the system, and the
    speaker map then reads confirmed, so the report's speakers card does not ask. A call
    transcribed in parts is never labelled (its voices across parts are joined on words):
    nothing is saved and the card still asks."""
    from ac_platform.conversation_intelligence import speaker_auto

    monkeypatch.setattr(RetryPolicy, "delay_for_attempt", lambda *a, **k: timedelta(microseconds=1))
    monkeypatch.setattr(speaker_auto, "joined_from_parts", lambda transcript: in_parts)
    asked: list[tuple[Any, Any, bool, bool]] = []

    def labelled(
        predicted: Any, model_roles: Any, *, own_call: bool, joined_parts: bool = False
    ) -> tuple[list[dict[str, Any]], str] | None:
        asked.append((predicted, model_roles, own_call, joined_parts))
        if joined_parts:
            return None
        ids = sorted(str(row["speaker_id"]) for row in predicted["speakers"])
        return [
            {"speaker_id": key, "role": "you" if at == 0 else "other", "source": "auto"}
            for at, key in enumerate(ids)
        ], "strong_cue"

    monkeypatch.setattr(speaker_auto, "auto_decisions", labelled)

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path, gemini=True)
        setup.native.validate_source = ValidationFixtureRuntime().validate_source
        try:
            await _organisation(setup)
            tenant = setup.state.tenant_id
            seller = await seed(setup.engine, tenant_id=tenant, role="member")
            seller_token = await _session(setup, seller)
            broker = ReportingBroker(_wav_one_second_48k())
            worker = ConversationInferenceWorker(
                setup.sessions, setup.runtime.storage, broker, authority=setup.authority
            )
            scheduler = ProcessingPlanScheduler(setup.sessions, setup.authority)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, seller_token)
                path, _ = await _upload_for_read_test(setup, client)
                await _reconcile(setup.sessions, setup.state)
                recording_id = UUID((await client.get(path)).json()["recording_id"])
                await seed_measured_fixture(
                    setup.sessions,
                    SimpleNamespace(recording_id=recording_id),
                    signal_payload=_signal(
                        source_sha256=hashlib.sha256(_wav_one_second_48k()).hexdigest()
                    ),
                )
                quoted = await client.post(
                    path + "/plan/quote", headers={"Origin": ORIGIN, "Idempotency-Key": "auto"}
                )
                assert quoted.status_code == 201, quoted.text
                plan = quoted.json()
                accepted = await client.post(
                    path + "/plan",
                    json={
                        "plan_id": plan["id"],
                        "plan_fingerprint": plan["plan_fingerprint"],
                        "privacy_revision": plan["privacy_revision"],
                        "accepted": True,
                    },
                    headers={"Origin": ORIGIN, "Idempotency-Key": "auto:accept"},
                )
                assert accepted.status_code == 202, accepted.text
                plan_id = UUID(plan["id"])
                for _ in range(10):
                    await worker.run_once()
                    await _make_due(setup, plan_id)
                    await scheduler.step()
                    async with setup.sessions() as db:
                        row = await db.get(ConversationProcessingPlan, plan_id)
                        assert row is not None
                        if row.state == "completed":
                            break
                else:
                    raise AssertionError("The plan never completed.")
                # Asked once, before the report: the synthetic route is not one pass (no
                # read to compare with) and a web upload is not the seller's own capture.
                assert len(asked) == 1
                assert asked[0][1] is None and asked[0][2] is False
                assert asked[0][3] is in_parts
                assert (await client.get(path + "/report")).status_code == 200
                mapped = await client.get(path + "/speaker-map")
                assert mapped.status_code == 200, mapped.text
                body = mapped.json()
                if in_parts:
                    assert body["status"] != "confirmed" and body["user_revision"] == 0
                    async with setup.sessions() as db:
                        assert not (await db.scalars(select(ConversationSpeakerMapRevision))).all()
                        assert not (
                            await db.scalars(
                                select(AuditEvent).where(
                                    AuditEvent.action == "conversation.speaker_map_auto_labelled"
                                )
                            )
                        ).all()
                    return
                assert body["status"] == "confirmed"
                assert body["user_revision"] == 1
                assert all(row["role_source"] == "confirmed" for row in body["speakers"])

            async with setup.sessions() as db:
                revisions = (await db.scalars(select(ConversationSpeakerMapRevision))).all()
                assert [(row.revision, row.actor_person_id) for row in revisions] == [
                    (1, seller.person_id)
                ]
                assert {speaker["source"] for speaker in revisions[0].speakers} == {"auto"}
                events = (
                    await db.scalars(
                        select(AuditEvent).where(
                            AuditEvent.action == "conversation.speaker_map_auto_labelled"
                        )
                    )
                ).all()
                assert [(event.actor_type, event.actor_person_id) for event in events] == [
                    ("system", None)
                ]
                assert events[0].payload == {"new_revision": 1, "basis": "strong_cue"}
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_the_admin_actions_read_and_set_short_calls_as_the_app_does(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """Dipak, 20 Dec 2026: no report for calls under a minute, set for one organisation by
    its own owner's or admin's key, or by the platform. ``calls.set_short_calls`` saves as
    PUT /short-calls does (a new revision and the same audit event), adds the admin run's
    own audit row, replays a repeated request, does nothing when nothing changes, and is
    undone once; the app reads what it set."""
    reason = "Fictional request: no report under a minute"

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)  # the signed-in person is an admin here
            _install(setup)
            runner.LIMITS.reset()
            tenant, admin = setup.state.tenant_id, setup.state.person_id
            key = _admin_key(setup)
            async with setup.sessions() as db, db.begin():
                seen = await runner.run(db, key, "calls.read_call_ai", {})
                assert seen["result"] == {
                    "revision": None,
                    "default": "full",
                    "people": {},
                    "short_calls": "report",
                }
                # A key without org:manage reads but cannot set, and no key reaches
                # another organisation.
                reader = _admin_key(setup, frozenset({"team:read"}))
                with pytest.raises(ActionError) as refused:
                    await runner.run(db, reader, "calls.set_short_calls", {"short_calls": "hold"})
                assert refused.value.code == "unknown_action"
                with pytest.raises(ActionError) as other:
                    await runner.run(
                        db,
                        key,
                        "calls.set_short_calls",
                        {"tenant_id": str(uuid4()), "short_calls": "hold"},
                    )
                assert other.value.code == "other_organisation"
                with pytest.raises(ActionError) as unknown:
                    await runner.run(db, key, "calls.set_short_calls", {"short_calls": "never"})
                assert unknown.value.code == "invalid_input"
                # A dry run shows the change and makes none.
                dry = await runner.run(db, key, "calls.set_short_calls", {"short_calls": "hold"})
                assert (dry["dry_run"], dry["would_change"]) == (True, True)
                assert (dry["before"]["short_calls"], dry["after"]["short_calls"]) == (
                    "report",
                    "hold",
                )
            async with setup.sessions() as db:
                assert await db.scalar(select(CallAiSettings.id)) is None
            async with setup.sessions() as db, db.begin():
                applied = await runner.run(
                    db,
                    key,
                    "calls.set_short_calls",
                    {"short_calls": "hold"},
                    apply=True,
                    reason=reason,
                    request_id="short-calls-1",
                )
            assert applied["applied"] is True
            assert (applied["after"]["revision"], applied["after"]["short_calls"]) == (1, "hold")
            assert applied["undo"] == {
                "action": "calls.set_short_calls",
                "input": {"tenant_id": str(tenant), "short_calls": "report"},
            }
            async with setup.sessions() as db, db.begin():
                again = await runner.run(
                    db,
                    key,
                    "calls.set_short_calls",
                    {"short_calls": "hold"},
                    apply=True,
                    reason=reason,
                    request_id="short-calls-1",
                )
                assert again["replayed"] is True
                same = await runner.run(
                    db,
                    key,
                    "calls.set_short_calls",
                    {"short_calls": "hold"},
                    apply=True,
                    reason=reason,
                    request_id="short-calls-2",
                )
                assert (same["applied"], same["undo"]) == (False, None)
                # The platform reaches the organisation by its id.
                operator = Caller(person_id=admin, tier="operator", channel="api")
                read = await runner.run(
                    db, operator, "calls.read_call_ai", {"tenant_id": str(tenant)}
                )
                assert (read["result"]["revision"], read["result"]["short_calls"]) == (1, "hold")
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                body = (await client.get(BASE)).json()
                assert (body["revision"], body["short_calls"]) == (1, "hold")
            async with setup.sessions() as db, db.begin():
                undone = await runner.run(
                    db,
                    key,
                    "admin.undo",
                    {"run_id": applied["run_id"]},
                    apply=True,
                    reason=reason,
                    request_id="undo-1",
                )
                assert (undone["after"]["revision"], undone["after"]["short_calls"]) == (
                    2,
                    "report",
                )
                # A run is undone once: asking again replays that answer.
                twice = await runner.run(
                    db,
                    key,
                    "admin.undo",
                    {"run_id": applied["run_id"]},
                    apply=True,
                    reason=reason,
                    request_id="undo-2",
                )
                assert twice["replayed"] is True
                assert (await store.read(db, tenant)).revision == 2
            async with setup.sessions() as db:
                changed = (
                    await db.scalars(
                        select(AuditEvent)
                        .where(AuditEvent.action == "sales_xray.call_ai.short_calls_changed")
                        .order_by(AuditEvent.sequence_no)
                    )
                ).all()
                assert [event.payload["short_calls"] for event in changed] == ["hold", "report"]
                assert all(event.actor_person_id == admin for event in changed)
                assert "short_calls" not in changed[0].payload["before"]
                assert changed[0].payload["after"]["short_calls"] == "hold"
                runs = (
                    await db.scalars(
                        select(AuditEvent)
                        .where(AuditEvent.action == runner.APPLIED)
                        .order_by(AuditEvent.sequence_no)
                    )
                ).all()
                assert [event.payload["action"] for event in runs] == [
                    "calls.set_short_calls",
                    "calls.set_short_calls",
                    "admin.undo",
                ]
                assert runs[0].payload["channel"] == "cli"
                assert runs[0].payload["tenant_id"] == str(tenant)
        finally:
            await setup.engine.dispose()

    run(exercise())
