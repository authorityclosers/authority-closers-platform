"""Uploads, starts and paid AI answers of one company at the same moment.

Each takes the budget and the minutes before it writes to the company's log, so they pass each
other and every one of them ends well. PostgreSQL, fictional sellers, one second of synthetic
audio and a broker that sends nothing.
"""

from __future__ import annotations

import asyncio
import hashlib
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from uuid import UUID

import httpx
import pytest
from sqlalchemy import select, text, update

from ac_platform.conversation_intelligence import speaker_auto
from ac_platform.conversation_intelligence.inference_worker import ConversationInferenceWorker
from ac_platform.conversation_intelligence.models import (
    ConversationInferenceTask,
    ConversationProcessingPlan,
)
from ac_platform.conversation_intelligence.processing_plan import (
    ConversationProcessingPlans,
    ProcessingPlanScheduler,
)
from ac_platform.conversation_intelligence.reporting_pipeline import ReportingPipeline
from ac_platform.outbox.models import Job
from ac_platform.outbox.repository import RetryPolicy
from tests.database.test_auto_analysis_consent_postgresql import (
    _another_recording,
    _install,
    _seller_with_consent,
    _standing_call,
    _starter,
)
from tests.database.test_conversation_failure_observation_postgresql import seed_measured_fixture
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_reporting_pipeline_postgresql import ReportingBroker
from tests.database.test_conversation_submission_http_postgresql import (
    ORIGIN,
    _make_due,
    _setup,
    _upload_for_read_test,
)
from tests.database.test_conversation_worker_postgresql import _reconcile, _wav_one_second_48k
from tests.database.test_lead_desk_postgresql import _organisation
from tests.unit.conversation_intelligence.test_acquisition_source import ValidationFixtureRuntime
from tests.unit.conversation_intelligence.test_alignment import _signal


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


class Stop:
    """Holds the first call of one method until it may go on; ``after``: with its work done."""

    def __init__(
        self,
        monkeypatch: pytest.MonkeyPatch,
        owner: type,
        name: str,
        *,
        armed: bool = True,
        after: bool = False,
    ) -> None:
        self.armed, self.reached, self.go_on = armed, asyncio.Event(), asyncio.Event()
        real = getattr(owner, name)

        async def held(this: Any, *args: Any, **options: Any) -> Any:
            done = await real(this, *args, **options) if after else None
            if self.armed and not self.reached.is_set():
                self.reached.set()
                await asyncio.wait_for(self.go_on.wait(), 60)
            return done if after else await real(this, *args, **options)

        monkeypatch.setattr(owner, name, held)


@pytest.fixture(autouse=True)
def at_once_and_labelled(monkeypatch: pytest.MonkeyPatch) -> None:
    """No pause between the steps, and speakers that can be named by themselves."""
    monkeypatch.setattr(RetryPolicy, "delay_for_attempt", lambda *a, **k: timedelta(microseconds=1))
    monkeypatch.setattr(speaker_auto, "joined_from_parts", lambda transcript: False)

    def labelled(predicted: Any, model_roles: Any, **_: Any) -> Any:
        speakers = sorted(str(row["speaker_id"]) for row in predicted["speakers"])
        return [
            {"speaker_id": speaker, "role": "other" if at else "you", "source": "auto"}
            for at, speaker in enumerate(speakers)
        ], "strong_cue"

    monkeypatch.setattr(speaker_auto, "auto_decisions", labelled)


@asynccontextmanager
async def _two_sellers(
    postgres_harness: Any, tmp_path: Path
) -> AsyncIterator[tuple[Any, httpx.AsyncClient, httpx.AsyncClient]]:
    setup = await _setup(postgres_harness, tmp_path, gemini=True)
    setup.native.validate_source = ValidationFixtureRuntime().validate_source
    try:
        await _organisation(setup)
        _install(setup)
        transport = httpx.ASGITransport(app=setup.app, raise_app_exceptions=False)
        async with (
            httpx.AsyncClient(transport=transport, base_url=ORIGIN) as seller,
            httpx.AsyncClient(transport=transport, base_url=ORIGIN) as colleague,
        ):
            await _seller_with_consent(setup, seller)
            await _seller_with_consent(setup, colleague)
            yield setup, seller, colleague
    finally:
        await setup.engine.dispose()


class Calls:
    """One company's calls and the two workers that take them forward."""

    def __init__(self, setup: Any) -> None:
        self.setup = setup
        self.worker = ConversationInferenceWorker(
            setup.sessions,
            setup.runtime.storage,
            cast(Any, ReportingBroker(_wav_one_second_48k())),
            authority=setup.authority,
        )
        self.scheduler = ProcessingPlanScheduler(setup.sessions, setup.authority)

    async def quoted(self, client: httpx.AsyncClient) -> tuple[str, dict[str, Any], UUID]:
        """A call whose audio check is done, with its plan shown to the seller."""
        path, _ = await _upload_for_read_test(self.setup, client)
        await _reconcile(self.setup.sessions, self.setup.state)
        recording_id = UUID((await client.get(path)).json()["recording_id"])
        await seed_measured_fixture(
            self.setup.sessions,
            SimpleNamespace(recording_id=recording_id),
            signal_payload=_signal(source_sha256=hashlib.sha256(_wav_one_second_48k()).hexdigest()),
        )
        plan = await client.post(
            path + "/plan/quote", headers={"Origin": ORIGIN, "Idempotency-Key": "auto"}
        )
        return path, plan.json(), recording_id

    async def tap(
        self, client: httpx.AsyncClient, path: str, plan: dict[str, Any]
    ) -> httpx.Response:
        return await client.post(
            path + "/plan",
            json={
                "plan_id": plan["id"],
                "plan_fingerprint": plan["plan_fingerprint"],
                "privacy_revision": plan["privacy_revision"],
                "accepted": True,
            },
            headers={"Origin": ORIGIN, "Idempotency-Key": "auto:accept"},
        )

    async def coordinate(self, plan: dict[str, Any]) -> bool:
        await _make_due(self.setup, UUID(plan["id"]))
        return await self.scheduler.step()

    async def later(self, plan: dict[str, Any]) -> None:
        async with self.setup.sessions() as db, db.begin():
            await db.execute(
                update(ConversationProcessingPlan)
                .where(ConversationProcessingPlan.id == UUID(plan["id"]))
                .values(next_check_at=datetime.now(UTC) + timedelta(hours=1))
            )

    async def stage(self, plan: dict[str, Any]) -> str | None:
        async with self.setup.sessions() as db:
            row = await db.get(ConversationProcessingPlan, UUID(plan["id"]))
            assert row is not None
            return cast(str | None, row.progress.get("current_stage"))

    async def to_its_facts(self, plan: dict[str, Any]) -> None:
        """Words and facts are saved; the report is not queued yet."""
        await self.worker.run_once()
        for _ in range(6):
            if await self.stage(plan) == "C4":
                break
            await self.coordinate(plan)
        assert await self.stage(plan) == "C4"
        await self.worker.run_once()
        await self.later(plan)

    async def until(self, stop: Stop, plan: dict[str, Any]) -> asyncio.Task[bool]:
        """Step after step until one of them stands at ``stop``."""
        steps: tuple[Callable[[], Awaitable[bool]], ...] = (
            self.worker.run_once,
            lambda: self.coordinate(plan),
        )
        for _ in range(10):
            for each in steps:
                step = asyncio.ensure_future(each())
                there = asyncio.ensure_future(stop.reached.wait())
                await asyncio.wait({step, there}, return_when=asyncio.FIRST_COMPLETED)
                if stop.reached.is_set():
                    return cast("asyncio.Task[bool]", step)
                there.cancel()
                await step
        raise AssertionError("the call never came that far")

    async def meet(self, *ready: Callable[[], bool]) -> None:
        """Until somebody waits for a lock another one holds, or one of ``ready`` is true."""
        async with self.setup.sessions() as db:
            for _ in range(1_000):
                if any(each() for each in ready) or await db.scalar(
                    text("SELECT count(*) FROM pg_locks WHERE NOT granted")
                ):
                    return
                await asyncio.sleep(0.02)
        raise AssertionError("the two never met")

    async def report_is_saved(self, recording_id: UUID) -> None:
        async with self.setup.sessions() as db:
            task = await db.scalar(
                select(ConversationInferenceTask).where(
                    ConversationInferenceTask.recording_id == recording_id,
                    ConversationInferenceTask.stage == "C5",
                )
            )
            assert task is not None and task.state == "completed"
            job = await db.get(Job, task.job_id)
            assert job is not None and job.status == "succeeded"


async def _both(*tasks: asyncio.Future[Any]) -> list[Any]:
    async with asyncio.timeout(60):
        return list(await asyncio.gather(*tasks, return_exceptions=True))


def test_a_call_arrives_while_a_colleagues_report_is_queued(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        # The speakers are labelled, with an entry in the log; the report is reserved next.
        labels = Stop(monkeypatch, ConversationProcessingPlans, "_speaker_roles_for_c5")
        async with _two_sellers(postgres_harness, tmp_path) as (setup, seller, colleague):
            calls = Calls(setup)
            path, plan, _ = await calls.quoted(seller)
            assert (await calls.tap(seller, path, plan)).status_code == 202
            step = await calls.until(labels, plan)
            sent = asyncio.ensure_future(_upload_for_read_test(setup, colleague))
            await calls.meet(sent.done)
            labels.go_on.set()
            uploaded, queued = await _both(sent, step)
            assert not isinstance(uploaded, BaseException), uploaded
            assert queued is True
            assert await calls.stage(plan) == "C5"

    run(exercise())


@pytest.mark.parametrize("start", ["with a tap", "by itself"])
def test_an_analysis_starts_while_a_colleagues_report_is_saved(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, start: str
) -> None:
    async def exercise() -> None:
        saving = Stop(monkeypatch, ReportingPipeline, "finish")
        # The start is in the log; its first step is reserved next.
        started = Stop(monkeypatch, ConversationProcessingPlans, "advance", armed=False)
        async with _two_sellers(postgres_harness, tmp_path) as (setup, seller, colleague):
            calls = Calls(setup)
            path, plan, recording_id = await calls.quoted(seller)
            if start == "with a tap":
                other_path, other_plan, _ = await calls.quoted(colleague)
            else:
                await _standing_call(setup, colleague, audio=_another_recording())
            assert (await calls.tap(seller, path, plan)).status_code == 202
            step = await calls.until(saving, plan)
            started.armed = True
            begun: asyncio.Future[Any] = asyncio.ensure_future(
                calls.tap(colleague, other_path, other_plan)
                if start == "with a tap"
                else _starter(setup).tick(now=setup.clock[0])
            )
            await calls.meet(started.reached.is_set)
            saving.go_on.set()
            if started.reached.is_set():
                await calls.meet(step.done)
            started.go_on.set()
            answer, saved = await _both(begun, step)
            assert getattr(answer, "status_code", answer) in (202, ["started"]), answer
            assert saved is True
            await calls.report_is_saved(recording_id)

    run(exercise())


def test_a_report_is_queued_while_a_colleagues_report_is_saved(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        saving = Stop(monkeypatch, ReportingPipeline, "finish")
        labels = Stop(
            monkeypatch, ConversationProcessingPlans, "_speaker_roles_for_c5", armed=False
        )
        async with _two_sellers(postgres_harness, tmp_path) as (setup, seller, colleague):
            calls = Calls(setup)
            path, plan, _ = await calls.quoted(seller)
            other_path, other_plan, other_recording = await calls.quoted(colleague)
            assert (await calls.tap(seller, path, plan)).status_code == 202
            await calls.later(plan)
            await calls.to_its_facts(plan)
            assert (await calls.tap(colleague, other_path, other_plan)).status_code == 202
            step = await calls.until(saving, other_plan)
            labels.armed = True
            queued = asyncio.ensure_future(calls.coordinate(plan))
            await calls.meet(labels.reached.is_set)
            saving.go_on.set()
            if labels.reached.is_set():
                await calls.meet(step.done)
            labels.go_on.set()
            saved, went_on = await _both(step, queued)
            assert saved is True and went_on is True, (saved, went_on)
            await calls.report_is_saved(other_recording)
            assert await calls.stage(plan) == "C5"

    run(exercise())
