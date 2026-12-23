"""Usage metrics export (19 Oct 2026): the collector's SQL on the real schema.

A synthetic Scribe call runs through the real inference worker with a local fake
broker and leaves the open hold every provider call leaves. The export then runs
the way ac-metrics-collect runs it: one statement in a read-only transaction.
Disposable loopback PostgreSQL; no provider credentials or network calls.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select, text

from ac_platform.audit.service import AuditRepository
from ac_platform.call_ai.policy import FAILURE_CODES
from ac_platform.conversation_intelligence import auto_start
from ac_platform.conversation_intelligence.brain4_models import ConversationBrain4Job
from ac_platform.conversation_intelligence.cost_metrics import SCHEMA, parse_export, price
from ac_platform.conversation_intelligence.models import (
    ConversationProcessingPlan,
    ConversationRecording,
)
from ac_platform.conversation_intelligence.processing_plan import (
    BUDGET_WAIT_CODE,
    NEEDS_ACCEPTANCE_CODE,
)
from ac_platform.usage_people.pseudonyms import ensure_key, names_for, pseudonym
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_worker_postgresql import (  # type: ignore[attr-defined]
    _postgres_harness,
)
from tests.database.test_provider_hold_settlement_postgresql import _uncertain_hold

EXPORT_SQL = Path(__file__).resolve().parents[2] / "infra" / "metrics" / "usage-metrics-export.sql"


@pytest.fixture
def postgres_harness() -> Any:
    yield from _postgres_harness.__wrapped__()  # type: ignore[attr-defined]


async def _export_now(engine: Any) -> dict[str, Any]:
    async with engine.connect() as connection, connection.begin():
        await connection.exec_driver_sql("SET TRANSACTION READ ONLY")
        await connection.exec_driver_sql("SET LOCAL ac.metrics_environment = 'staging'")
        await connection.exec_driver_sql("SET LOCAL ac.metrics_days = '30'")
        result = await connection.exec_driver_sql(EXPORT_SQL.read_text(encoding="utf-8"))
        raw = result.scalar_one()
    return raw if isinstance(raw, dict) else json.loads(raw)


def test_export_reads_a_real_step_and_its_open_hold_read_only(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        engine, _sessions, prepared, reservation_id = await _uncertain_hold(
            postgres_harness, tmp_path, max_cost_paise=2_000
        )

        try:
            # Before this environment has a pseudonym key: no person, and never a name.
            before = await _export_now(engine)
            assert [call["person"] for call in before["calls"]] == [None]
            assert all(set(row) == {"id", "kind"} for row in before["companies"])
            now = datetime.now(UTC)
            async with engine.begin() as connection:
                inner, outer = await connection.run_sync(lambda sync: ensure_key(sync, now))
                person_id = (
                    await connection.execute(
                        select(ConversationRecording.person_id).where(
                            ConversationRecording.id == prepared.recording_id
                        )
                    )
                ).scalar_one()
            document = await _export_now(engine)
            async with engine.begin() as connection:
                named = await connection.run_sync(
                    lambda sync: names_for(sync, [document["calls"][0]["person"]], now)
                )
        finally:
            await engine.dispose()
        # The export's SQL HMAC is the app's: Admin can name this environment's people.
        expected = pseudonym(inner, outer, person_id)
        assert document["calls"][0]["person"] == expected
        assert list(named) == [expected] and all(named.values())
        assert str(person_id) not in json.dumps(document)
        assert document["schema"] == SCHEMA and document["environment"] == "staging"
        assert document["window_days"] == 30
        assert document["ai_work"] == []  # every paid AI feature is read; none ran here

        export = parse_export("staging", document)
        call_id = str(prepared.recording_id)
        assert [call.id for call in export.calls] == [call_id]
        assert export.calls[0].kind == "real" and export.calls[0].audio_ms > 0
        (step,) = [step for step in export.steps if step.stage == "C2"]
        assert (step.call, step.provider, step.model, step.status) == (
            call_id,
            "elevenlabs",
            "scribe_v2",
            "succeeded",
        )
        assert step.paise == price("elevenlabs", "scribe_v2", None, step.audio_ms) > 0
        (hold,) = [row for row in document["holds"] if row["state"] == "uncertain"]
        assert hold["ref"] == "provider-cost-reconciliation" and hold["held_paise"] == 2_000
        assert reservation_id  # the same hold the settlement test settles
        written = json.dumps(document)
        assert prepared.data.hex()[:32] not in written  # no audio, only numbers and labels

    run(exercise())


def test_export_counts_the_calls_that_never_got_an_analysis(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """The audio check failed for good, or the start by itself was refused for good."""

    async def exercise() -> None:
        engine, sessions, prepared, _ = await _uncertain_hold(
            postgres_harness, tmp_path, max_cost_paise=2_000
        )
        now = datetime.now(UTC)

        async def failed() -> int:
            found = (await _export_now(engine))["call_trouble"]
            assert (found["stuck"], found["no_scores"]) == (0, 0)
            return int(found["failed"])

        async def audio_check(status: str, ended: datetime | None = None) -> None:
            async with engine.begin() as connection:
                changed = await connection.execute(
                    text(
                        "UPDATE jobs SET status = :status, dead_lettered_at = :ended,"
                        " last_error = 'conversation_local_phase_failed'"
                        " WHERE kind = 'conversation.inspect_local.v1'"
                    ),
                    {"status": status, "ended": ended},
                )
                assert changed.rowcount == 1

        async def waiting(reason: str, **values: Any) -> None:
            async with sessions() as db, db.begin():
                await AuditRepository(db).append(
                    tenant_id=prepared.state.tenant_id,
                    actor_person_id=prepared.state.person_id,
                    session_id=prepared.state.session_id,
                    action=auto_start.WAITING,
                    resource_type="conversation_recording",
                    resource_id=prepared.recording_id,
                    payload={"submission_id": str(uuid4()), "reason": reason, **values},
                )

        try:
            assert await failed() == 0
            await audio_check("dead_letter", now)
            assert await failed() == 1
            await audio_check("dead_letter", now - timedelta(days=2))
            assert await failed() == 0
            await audio_check("succeeded")
            assert await failed() == 0

            # Refused for the moment, it is tried again by itself; after the last time not.
            await waiting("ConversationConflict", again_at=now.isoformat(timespec="seconds"))
            assert await failed() == 0
            await waiting("ConversationConflict")
            assert await failed() == 1
            for reason in sorted(auto_start.FOR_A_PERSON):
                await waiting(reason)
                assert await failed() == 0, reason
            await waiting("ConversationConflict")
            assert await failed() == 1

            # Its person started it: the plan says how it goes from here.
            async with sessions() as db, db.begin():
                db.add(
                    ConversationProcessingPlan(
                        id=uuid4(),
                        tenant_id=prepared.state.tenant_id,
                        person_id=prepared.state.person_id,
                        session_id=prepared.state.session_id,
                        recording_id=prepared.recording_id,
                        generation=1,
                        manifest={},
                        plan_sha256="a" * 64,
                        state="quoted",
                        expires_at=now + timedelta(hours=20),
                        next_check_at=now,
                        progress={},
                        created_at=now,
                    )
                )
            assert await failed() == 0
        finally:
            await engine.dispose()

    run(exercise())


def test_export_counts_the_calls_whose_audio_check_nobody_takes(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """A worker that stands still: the call has no plan and no failure, only a job left lying."""

    async def exercise() -> None:
        engine, _, _, _ = await _uncertain_hold(postgres_harness, tmp_path, max_cost_paise=2_000)
        now = datetime.now(UTC)

        async def stuck_when(status: str, due: datetime) -> int:
            async with engine.begin() as connection:
                changed = await connection.execute(
                    text(
                        "UPDATE jobs SET status = :status, available_at = :due"
                        " WHERE kind = 'conversation.inspect_local.v1'"
                    ),
                    {"status": status, "due": due},
                )
                assert changed.rowcount == 1
            found = (await _export_now(engine))["call_trouble"]
            assert (found["failed"], found["no_scores"]) == (0, 0)
            return int(found["stuck"])

        try:
            assert await stuck_when("queued", now - timedelta(minutes=15)) == 0
            assert await stuck_when("queued", now - timedelta(minutes=25)) == 1
            assert await stuck_when("retry_wait", now - timedelta(minutes=25)) == 1
            assert await stuck_when("retry_wait", now + timedelta(minutes=5)) == 0
            assert await stuck_when("succeeded", now - timedelta(minutes=25)) == 0
        finally:
            await engine.dispose()

    run(exercise())


def test_export_counts_the_calls_that_need_a_look(postgres_harness: Any, tmp_path: Path) -> None:
    """What ac-budget-alerts tells the owner: counts of calls, never which ones."""

    async def exercise() -> None:
        engine, sessions, prepared, _ = await _uncertain_hold(
            postgres_harness, tmp_path, max_cost_paise=2_000
        )
        now = datetime.now(UTC)
        first, second = uuid4(), uuid4()

        def plan(identifier: UUID, state: str, **values: Any) -> ConversationProcessingPlan:
            return ConversationProcessingPlan(
                id=identifier,
                tenant_id=prepared.state.tenant_id,
                person_id=prepared.state.person_id,
                session_id=prepared.state.session_id,
                recording_id=prepared.recording_id,
                generation=1,
                manifest={},
                plan_sha256="a" * 64,
                state=state,
                expires_at=now + timedelta(hours=20),
                next_check_at=now,
                **values,
            )

        async def counts() -> tuple[int, int, int]:
            found = (await _export_now(engine))["call_trouble"]
            assert set(found) == {"failed", "stuck", "no_scores"}
            return found["failed"], found["stuck"], found["no_scores"]

        async def held_with(identifier: UUID, code: str) -> None:
            async with sessions() as db, db.begin():
                row = await db.get(ConversationProcessingPlan, identifier)
                row.progress = {"failure_code": code}

        try:
            assert await counts() == (0, 0, 0)
            async with sessions() as db, db.begin():
                accepted = await db.scalar(
                    text(
                        "INSERT INTO conversation_commands (id, tenant_id, person_id, key, action,"
                        " intent_sha256, result_id, audit_event_id, created_at)"
                        " SELECT gen_random_uuid(), tenant_id, person_id, 'accepted-earlier',"
                        " action, intent_sha256, result_id, audit_event_id,"
                        " now() - interval '30 minutes' FROM conversation_commands LIMIT 1"
                        " RETURNING id"
                    )
                )
                db.add(
                    plan(
                        first,
                        "held",
                        progress={"failure_code": "stage_failed"},
                        created_at=now - timedelta(hours=2),
                    )
                )
            assert await counts() == (1, 0, 0)
            # Held on purpose, or waiting for its person's tap: nothing is wrong.
            for code in (*FAILURE_CODES, NEEDS_ACCEPTANCE_CODE, "account_profile_required"):
                await held_with(first, code)
                assert await counts() == (0, 0, 0), code
            await held_with(first, "stage_uncertain")
            assert await counts() == (1, 0, 0)

            # Started again: the first plan is over, and the second runs for too long.
            async with sessions() as db, db.begin():
                db.add(
                    plan(
                        second,
                        "active",
                        progress={},
                        acceptance_command_id=accepted,
                        created_at=now - timedelta(minutes=30),
                    )
                )
            assert await counts() == (0, 1, 0)
            await held_with(second, BUDGET_WAIT_CODE)
            assert await counts() == (0, 0, 0)
            assert (await _export_now(engine))["waiting_calls"] == 1

            async with sessions() as db, db.begin():
                db.add(
                    ConversationBrain4Job(
                        recording_id=prepared.recording_id,
                        transcript_revision="r1",
                        trigger="auto",
                        state="retrying",
                        attempts=4,
                        queued_at=now - timedelta(hours=1),
                        reason="provider_http_503",
                    )
                )
            assert await counts() == (0, 0, 1)

            async def job_is(**values: Any) -> None:
                async with sessions() as db, db.begin():
                    job = await db.get(ConversationBrain4Job, (prepared.recording_id, "r1"))
                    for name, value in values.items():
                        setattr(job, name, value)

            # A release check's own call, or one that may no longer be read, waits on purpose.
            for reason in ("excluded_from_provider", "permission_inactive", "account_inactive"):
                await job_is(reason=reason)
                assert await counts() == (0, 0, 0), reason
            await job_is(reason="dispatch_unknown")
            assert await counts() == (0, 0, 1)
            await job_is(state="saved")
            assert await counts() == (0, 0, 0)

            # A database without the scores' queue yet still exports, with none waiting.
            await job_is(state="retrying")
            assert await counts() == (0, 0, 1)
            async with engine.begin() as connection:
                await connection.exec_driver_sql(
                    "ALTER TABLE conversation_brain4_jobs RENAME TO brain4_jobs_elsewhere"
                )
            assert await counts() == (0, 0, 0)
        finally:
            await engine.dispose()

    run(exercise())
