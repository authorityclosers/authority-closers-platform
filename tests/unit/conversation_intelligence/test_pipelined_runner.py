"""Concurrency and shutdown proof without native/provider/DB execution."""

from __future__ import annotations

import asyncio
import logging
from datetime import timedelta

import pytest

from ac_platform.application.heartbeat import Heartbeat
from ac_platform.conversation_intelligence.runner import (
    MAX_PROVIDER_CONSUMERS,
    LocalJobFailed,
    PipelinedConversationWorkerRunner,
)

from .test_runner import _FakeComponent


def runner(
    log: list[str],
    offline: _FakeComponent,
    inference: _FakeComponent,
    plan: _FakeComponent | None = None,
) -> PipelinedConversationWorkerRunner:
    return PipelinedConversationWorkerRunner(
        _FakeComponent("retention", log),
        offline,
        plan or _FakeComponent("plan", log),
        inference,
        idle_min=timedelta(seconds=5),
        idle_max=timedelta(seconds=5),
    )


@pytest.mark.asyncio
async def test_provider_progresses_while_another_call_is_in_c1() -> None:
    log: list[str] = []
    stop = asyncio.Event()
    offline = _FakeComponent("offline", log, True, block=True)
    inference = _FakeComponent("inference", log, True, block=True)
    consumer = runner(log, offline, inference)
    task = asyncio.create_task(consumer.run(stop))
    await asyncio.wait_for(offline.started.wait(), 1)
    await asyncio.wait_for(inference.started.wait(), 1)
    assert not offline.release.is_set()
    stop.set()
    inference.release.set()
    offline.release.set()
    summary = await asyncio.wait_for(task, 1)
    assert summary.offline_work == summary.inference_work == 1
    assert offline.calls == inference.calls == 1


@pytest.mark.asyncio
async def test_c1_commit_wakes_idle_pipeline_without_poll_delay() -> None:
    log: list[str] = []
    stop = asyncio.Event()
    offline = _FakeComponent("offline", log, True, block=True)
    plan = _FakeComponent("plan", log)
    inference = _FakeComponent("inference", log)
    consumer = runner(log, offline, inference, plan)
    task = asyncio.create_task(consumer.run(stop))
    await asyncio.wait_for(offline.started.wait(), 1)
    await asyncio.wait_for(inference.started.wait(), 1)
    # The next plan scan can proceed only after C1 returns (commits).
    plan.on_call = stop.set
    offline.block = False
    offline.release.set()
    summary = await asyncio.wait_for(task, 1)
    assert summary.offline_work == 1
    assert plan.calls >= 2


@pytest.mark.asyncio
@pytest.mark.parametrize("local", [True, False], ids=["local", "provider"])
async def test_commit_during_empty_scan_wakes_worker_without_idle_delay(local: bool) -> None:
    log: list[str] = []
    stop = asyncio.Event()
    committed = asyncio.Event()
    scanned = asyncio.Event()
    release = asyncio.Event()
    wakeups = (asyncio.Event(), asyncio.Event())

    class QueueScan(_FakeComponent):
        async def run_once(self) -> bool:
            self.calls += 1
            self.log.append(self.label)
            # A durable queue read can finish before another transaction
            # commits, while run_once is still returning its empty result.
            available = committed.is_set()
            if self.calls == 1:
                assert not available
                scanned.set()
                await release.wait()
            if available:
                stop.set()
            return available

    queue = QueueScan("queued", log)
    consumer = PipelinedConversationWorkerRunner(
        _FakeComponent("retention", log),
        queue if local else _FakeComponent("offline", log),
        _FakeComponent("plan", log),
        _FakeComponent("inference", log) if local else queue,
        idle_min=timedelta(seconds=5),
        idle_max=timedelta(seconds=5),
        wakeups=wakeups,
    )
    task = asyncio.create_task(consumer.run(stop))
    try:
        await asyncio.wait_for(scanned.wait(), 1)
        committed.set()
        # This models the external LISTEN hint, not the local worker's
        # own successful C1 return. A lost hint would incur the 5 s wait.
        wakeups[0 if local else 1].set()
        release.set()
        summary = await asyncio.wait_for(asyncio.shield(task), 1)
        assert queue.calls == 2
        assert summary.offline_work == int(local)
        assert summary.inference_work == int(not local)
    finally:
        stop.set()
        release.set()
        await asyncio.wait_for(task, 1)


@pytest.mark.asyncio
async def test_failure_drains_sibling_and_prevents_more_admission() -> None:
    log: list[str] = []
    offline = _FakeComponent("offline", log, block=True)

    class Failing(_FakeComponent):
        async def run_once(self) -> bool:
            await offline.started.wait()
            raise RuntimeError("synthetic failure")

    consumer = runner(log, offline, Failing("inference", log))
    task = asyncio.create_task(consumer.run(asyncio.Event()))
    await asyncio.wait_for(offline.started.wait(), 1)
    await asyncio.sleep(0.01)
    assert not task.done()
    with pytest.raises(RuntimeError, match="already active"):
        await consumer.run(asyncio.Event())
    offline.release.set()
    with pytest.raises(ExceptionGroup) as raised:
        await asyncio.wait_for(task, 1)
    assert any(str(error) == "synthetic failure" for error in raised.value.exceptions)
    assert offline.calls == 1


@pytest.mark.asyncio
async def test_one_failed_local_job_leaves_the_next_call_and_the_ai_steps_running() -> None:
    log: list[str] = []
    stop = asyncio.Event()
    inference = _FakeComponent("inference", log, True, block=True)

    class Local(_FakeComponent):
        async def run_once(self) -> bool:
            if self.calls == 2:  # the failed file and the good one after it are both done
                stop.set()
                inference.release.set()
            return await super().run_once()

    offline = Local("offline", log, LocalJobFailed("synthetic unreadable file"), True)
    asyncio.get_running_loop().call_later(0.5, inference.release.set)
    # No pause and no five-second idle wait: the next call starts at once.
    summary = await asyncio.wait_for(runner(log, offline, inference).run(stop), 2)
    assert offline.calls == 3 and inference.calls == 1
    assert summary.offline_work == summary.inference_work == 1


@pytest.mark.asyncio
async def test_failures_in_a_row_wait_longer_until_a_job_succeeds(monkeypatch) -> None:
    log: list[str] = []
    stop = asyncio.Event()
    broken = LocalJobFailed("synthetic unavailable helper")
    offline = _FakeComponent("offline", log, *[broken] * 8, True, broken, broken)
    waits: list[float] = []

    async def note(_stop, _halted, wake, delay) -> None:
        if wake is None:
            waits.append(delay.total_seconds())
        elif offline.calls > 11:
            stop.set()
        await asyncio.sleep(0)

    monkeypatch.setattr(PipelinedConversationWorkerRunner, "_wait_for_handoff", staticmethod(note))
    consumer = runner(log, offline, _FakeComponent("inference", log))
    summary = await asyncio.wait_for(consumer.run(stop), 5)
    assert waits == [1, 2, 4, 8, 16, 30, 30, 1]
    assert summary.offline_work == 1


@pytest.mark.asyncio
async def test_an_unknown_local_error_still_ends_the_worker() -> None:
    log: list[str] = []
    offline = _FakeComponent("offline", log, RuntimeError("synthetic failure"), True)
    consumer = runner(log, offline, _FakeComponent("inference", log))
    with pytest.raises(ExceptionGroup) as raised:
        await asyncio.wait_for(consumer.run(asyncio.Event()), 1)
    assert [str(error) for error in raised.value.exceptions] == ["synthetic failure"]
    assert offline.calls == 1


@pytest.mark.asyncio
async def test_cancel_drains_both_accepted_workers_and_cleans_waiters() -> None:
    log: list[str] = []
    offline = _FakeComponent("offline", log, block=True)
    inference = _FakeComponent("inference", log, block=True)
    consumer = runner(log, offline, inference)
    task = asyncio.create_task(consumer.run(asyncio.Event()))
    await asyncio.wait_for(offline.started.wait(), 1)
    await asyncio.wait_for(inference.started.wait(), 1)
    task.cancel()
    await asyncio.sleep(0.01)
    assert not task.done()
    offline.release.set()
    inference.release.set()
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(task, 1)
    assert offline.calls == inference.calls == 1


@pytest.mark.asyncio
async def test_provider_consumers_wait_on_providers_side_by_side() -> None:
    log: list[str] = []
    stop = asyncio.Event()
    in_flight = 0
    all_in = asyncio.Event()
    release = asyncio.Event()

    class Provider(_FakeComponent):
        async def run_once(self) -> bool:
            nonlocal in_flight
            self.calls += 1
            in_flight += 1
            if in_flight == 3:
                all_in.set()
            await release.wait()
            stop.set()
            return True

    inference = Provider("inference", log)
    consumer = PipelinedConversationWorkerRunner(
        _FakeComponent("retention", log),
        _FakeComponent("offline", log),
        _FakeComponent("plan", log),
        inference,
        idle_min=timedelta(seconds=5),
        idle_max=timedelta(seconds=5),
        provider_consumers=3,
    )
    task = asyncio.create_task(consumer.run(stop))
    # Three provider stages are in flight at once; none waits for another.
    await asyncio.wait_for(all_in.wait(), 1)
    release.set()
    summary = await asyncio.wait_for(task, 1)
    assert inference.calls == 3
    assert summary.inference_work == 3


@pytest.mark.parametrize("value", [0, MAX_PROVIDER_CONSUMERS + 1, True, 2.0, "2"])
def test_provider_consumers_are_bounded(value: object) -> None:
    log: list[str] = []
    with pytest.raises(ValueError, match="provider consumers"):
        PipelinedConversationWorkerRunner(
            _FakeComponent("retention", log),
            _FakeComponent("offline", log),
            _FakeComponent("plan", log),
            _FakeComponent("inference", log),
            provider_consumers=value,  # type: ignore[arg-type]
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("part", ["local", "provider-0"])
async def test_a_hung_step_ends_the_heartbeat_and_a_long_one_does_not(tmp_path, part) -> None:
    now = 0.0
    beat = tmp_path / "beat"
    heartbeat = Heartbeat(beat, clock=lambda: now)
    log: list[str] = []
    stop = asyncio.Event()
    offline = _FakeComponent("offline", log, True, block=part == "local")
    inference = _FakeComponent("inference", log, True, block=part != "local")
    busy = offline if part == "local" else inference
    consumer = PipelinedConversationWorkerRunner(
        _FakeComponent("retention", log),
        offline,
        _FakeComponent("plan", log),
        inference,
        idle_min=timedelta(milliseconds=10),
        idle_max=timedelta(milliseconds=10),
        heartbeat=heartbeat,
    )
    task = asyncio.create_task(consumer.run(stop))
    await asyncio.wait_for(busy.started.wait(), 1)
    # The slowest honest step is a provider call with its fallback: 860 seconds.
    now = 900.0
    assert heartbeat.beat() and beat.exists()
    # The other part goes on all the while, and still the hung step shows.
    now = 3700.0
    await asyncio.sleep(0.05)
    assert not heartbeat.beat()
    stop.set()
    busy.block = False
    busy.release.set()
    await asyncio.wait_for(task, 1)
    assert heartbeat.beat()  # nothing runs any more, so nothing is late


@pytest.mark.asyncio
async def test_an_idle_worker_writes_no_line_and_keeps_its_heartbeat(tmp_path, caplog) -> None:
    now = 0.0
    log: list[str] = []
    stop = asyncio.Event()
    inference = _FakeComponent("inference", log)
    inference.on_call = lambda: stop.set() if inference.calls > 20 else None
    heartbeat = Heartbeat(tmp_path / "beat", clock=lambda: now)
    consumer = PipelinedConversationWorkerRunner(
        _FakeComponent("retention", log),
        _FakeComponent("offline", log),
        _FakeComponent("plan", log),
        inference,
        idle_min=timedelta(milliseconds=10),
        idle_max=timedelta(milliseconds=10),
        heartbeat=heartbeat,
    )
    with caplog.at_level(logging.DEBUG, logger="ac_platform"):
        task = asyncio.create_task(consumer.run(stop))
        await asyncio.sleep(0.05)
        now = 1_000_000.0  # days without a call
        assert heartbeat.beat()
        await asyncio.wait_for(task, 5)
    assert [record for record in caplog.records if record.name.startswith("ac_platform")] == []
