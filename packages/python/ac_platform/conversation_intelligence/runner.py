"""Inert serial runner for the dedicated conversation workers.

The runner owns no database, provider, settings, or launcher state.  A caller
injects the four already-scoped workers and explicitly awaits :meth:`run`.
Each complete cycle invokes retention, offline inspection, processing-plan
advancement, and inference in that order.  Stopping between cycles leaves no
accepted worker call abandoned; native cancellation drains the currently
owned call before propagating cancellation.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from contextlib import suppress
from dataclasses import dataclass
from datetime import timedelta
from threading import Lock
from typing import Any, Protocol

from ac_platform.application.heartbeat import Heartbeat
from ac_platform.outbox.policy import ReconciliationRequiredError

_MIN_DELAY = timedelta(milliseconds=10)
_MAX_DELAY = timedelta(minutes=15)
# Each provider consumer holds one database connection across its provider
# call and starts one bounded provider child; keep the ceiling small.
MAX_PROVIDER_CONSUMERS = 8
# After a failed local job the next one starts at once. Several failures without one job done
# in between point at the machine, not at a file: the pause then doubles up to the longest
# one here, so that the calls in the queue keep their tries.
_FAILED_PAUSE = timedelta(seconds=1)
_FAILED_PAUSE_MAX = timedelta(seconds=30)


class LocalJobFailed(RuntimeError):
    """One inspection or erasure job failed, and its own record already says so.

    The job keeps its attempts and its waiting time; the worker goes on with the next one.
    """


class ConversationRetentionStep(Protocol):
    async def step(self) -> bool:
        """Run one bounded retention scheduling step."""


class ConversationOfflineRunOnce(Protocol):
    async def run_once(self) -> bool:
        """Run one bounded local inspection or erasure job; ``LocalJobFailed`` once a job's
        failure is committed."""


class ConversationPlanStep(Protocol):
    async def step(self) -> bool:
        """Run one bounded processing-plan scheduling step."""


class ConversationInferenceRunOnce(Protocol):
    async def run_once(self) -> bool:
        """Run one bounded provider-stage job."""


@dataclass(frozen=True, slots=True)
class ConversationWorkerRunnerSummary:
    """Content-free counters for one explicit runner invocation."""

    cycles: int = 0
    work_cycles: int = 0
    idle_cycles: int = 0
    retention_work: int = 0
    offline_work: int = 0
    plan_work: int = 0
    inference_work: int = 0
    recovery_holds: int = 0

    def append(
        self,
        outcomes: tuple[bool, bool, bool, bool],
    ) -> ConversationWorkerRunnerSummary:
        retention, offline, plan, inference = outcomes
        worked = any(outcomes)
        return ConversationWorkerRunnerSummary(
            cycles=self.cycles + 1,
            work_cycles=self.work_cycles + int(worked),
            idle_cycles=self.idle_cycles + int(not worked),
            retention_work=self.retention_work + int(retention),
            offline_work=self.offline_work + int(offline),
            plan_work=self.plan_work + int(plan),
            inference_work=self.inference_work + int(inference),
            recovery_holds=self.recovery_holds,
        )

    def append_recovery_hold(self) -> ConversationWorkerRunnerSummary:
        """Count a recovery-gated cycle without fabricating worker progress."""

        return ConversationWorkerRunnerSummary(
            cycles=self.cycles,
            work_cycles=self.work_cycles,
            idle_cycles=self.idle_cycles,
            retention_work=self.retention_work,
            offline_work=self.offline_work,
            plan_work=self.plan_work,
            inference_work=self.inference_work,
            recovery_holds=self.recovery_holds + 1,
        )


class ConversationWorkerRunner:
    """Serially poll the four dedicated conversation worker boundaries."""

    def __init__(
        self,
        retention: ConversationRetentionStep,
        offline_worker: ConversationOfflineRunOnce,
        plan_scheduler: ConversationPlanStep,
        inference_worker: ConversationInferenceRunOnce,
        *,
        idle_min: timedelta = timedelta(milliseconds=250),
        idle_max: timedelta = timedelta(seconds=5),
        recovery_backoff: timedelta = timedelta(seconds=10),
        wakeups: tuple[asyncio.Event, asyncio.Event] | None = None,
    ) -> None:
        if (
            not isinstance(idle_min, timedelta)
            or not isinstance(idle_max, timedelta)
            or not isinstance(recovery_backoff, timedelta)
            or not _MIN_DELAY <= idle_min <= idle_max <= _MAX_DELAY
            or not _MIN_DELAY <= recovery_backoff <= _MAX_DELAY
        ):
            raise ValueError("Conversation worker runner delays must be bounded and ordered")
        for name, component, method_name in (
            ("retention", retention, "step"),
            ("offline worker", offline_worker, "run_once"),
            ("plan scheduler", plan_scheduler, "step"),
            ("inference worker", inference_worker, "run_once"),
        ):
            if not callable(getattr(component, method_name, None)):
                raise TypeError(f"Conversation worker runner requires a dedicated {name}")
        self.retention = retention
        self.offline_worker = offline_worker
        self.plan_scheduler = plan_scheduler
        self.inference_worker = inference_worker
        self.idle_min = idle_min
        self.idle_max = idle_max
        self.recovery_backoff = recovery_backoff
        self.wakeups = wakeups
        self._admission = Lock()

    async def run(self, stop: asyncio.Event) -> ConversationWorkerRunnerSummary:
        """Poll complete serial cycles until an explicit stop is requested."""

        if not isinstance(stop, asyncio.Event):
            raise TypeError("Conversation worker runner stop must be an asyncio.Event")
        if not self._admission.acquire(blocking=False):
            raise RuntimeError("Conversation worker runner is already active")
        summary = ConversationWorkerRunnerSummary()
        idle = self.idle_min
        try:
            while not stop.is_set():
                try:
                    outcomes = await self._run_cycle(stop)
                except ReconciliationRequiredError:
                    summary = summary.append_recovery_hold()
                    if stop.is_set():
                        break
                    await self._wait_for_stop(stop, self.recovery_backoff)
                    idle = self.idle_min
                    continue
                summary = summary.append(outcomes)
                if stop.is_set():
                    break
                if any(outcomes):
                    idle = self.idle_min
                else:
                    await self._wait_for_stop(stop, idle)
                    idle = min(idle * 2, self.idle_max)
            return summary
        finally:
            self._admission.release()

    async def _run_cycle(self, stop: asyncio.Event) -> tuple[bool, bool, bool, bool]:
        """Run serial components, checking stop before each new admission."""

        retention = await self._owned_call(self.retention.step, "retention")
        if stop.is_set():
            return retention, False, False, False
        offline = await self._owned_call(self.offline_worker.run_once, "offline worker")
        if stop.is_set():
            return retention, offline, False, False
        plan = await self._owned_call(self.plan_scheduler.step, "plan scheduler")
        if stop.is_set():
            return retention, offline, plan, False
        inference = await self._owned_call(self.inference_worker.run_once, "inference worker")
        return retention, offline, plan, inference

    async def _owned_call(self, call: Callable[[], Awaitable[bool]], name: str) -> bool:
        async def invoke() -> bool:
            result = await call()
            if type(result) is not bool:
                raise TypeError(f"Conversation {name} returned an invalid result")
            return result

        owned = asyncio.create_task(invoke(), name=f"conversation-worker-runner-{name}")
        try:
            return await asyncio.shield(owned)
        except asyncio.CancelledError:
            while not owned.done():
                try:
                    await asyncio.shield(owned)
                except asyncio.CancelledError:
                    continue
                except BaseException:
                    break
            if owned.done() and not owned.cancelled():
                with suppress(BaseException):
                    owned.exception()
            raise

    @staticmethod
    async def _wait_for_stop(stop: asyncio.Event, delay: timedelta) -> None:
        with suppress(TimeoutError):
            await asyncio.wait_for(stop.wait(), timeout=delay.total_seconds())


class PipelinedConversationWorkerRunner(ConversationWorkerRunner):
    """One local worker and N provider workers, with committed-work handoffs.

    Local decoding cannot occupy a provider consumer. Each consumer stays
    serial; ``provider_consumers`` (default 1) runs that many provider
    consumers side by side, so N provider stages wait on their providers at
    once while native CPU work stays single. Claims are ``SKIP LOCKED`` leases,
    so two consumers never take the same job, and the existing workers still
    own their claims, transactions and dispatch fences.
    """

    def __init__(
        self,
        *args: Any,
        provider_consumers: int = 1,
        heartbeat: Heartbeat | None = None,
        **kwargs: Any,
    ) -> None:
        super().__init__(*args, **kwargs)
        if (
            type(provider_consumers) is not int
            or not 1 <= provider_consumers <= MAX_PROVIDER_CONSUMERS
        ):
            raise ValueError(
                f"Conversation provider consumers must be 1 to {MAX_PROVIDER_CONSUMERS}"
            )
        self.provider_consumers = provider_consumers
        self.heartbeat = heartbeat

    async def _marked_call(self, part: str, call: Callable[[], Awaitable[bool]], name: str) -> bool:
        """An owned call the heartbeat knows of: which part of the worker, since when."""
        if self.heartbeat is None:
            return await self._owned_call(call, name)
        self.heartbeat.begin(part, name.replace(" ", "_"))
        try:
            return await self._owned_call(call, name)
        finally:
            self.heartbeat.end(part)

    async def run(self, stop: asyncio.Event) -> ConversationWorkerRunnerSummary:
        if not isinstance(stop, asyncio.Event):
            raise TypeError("Conversation worker runner stop must be an asyncio.Event")
        if not self._admission.acquire(blocking=False):
            raise RuntimeError("Conversation worker runner is already active")
        summary = ConversationWorkerRunnerSummary()
        local_wake, wake = self.wakeups or (asyncio.Event(), asyncio.Event())
        halted = asyncio.Event()

        async def consume(part: str, *, local: bool) -> None:
            nonlocal summary
            idle = self.idle_min
            pause = timedelta(0)
            try:
                while not stop.is_set() and not halted.is_set():
                    # Clear before checking durable work: a completion
                    # arriving during a scan must survive into the wait.
                    (local_wake if local else wake).clear()
                    failed = False
                    try:
                        if local:
                            retention = await self._marked_call(
                                part, self.retention.step, "retention"
                            )
                            offline = False
                            if not stop.is_set() and not halted.is_set():
                                try:
                                    offline = await self._marked_call(
                                        part, self.offline_worker.run_once, "offline worker"
                                    )
                                except LocalJobFailed:
                                    # One call's own failure; any other error ends the worker.
                                    failed = True
                            outcomes = (retention, offline, False, False)
                        else:
                            plan = await self._marked_call(
                                part, self.plan_scheduler.step, "plan scheduler"
                            )
                            inference = False
                            if not stop.is_set() and not halted.is_set():
                                inference = await self._marked_call(
                                    part, self.inference_worker.run_once, "inference worker"
                                )
                            outcomes = (False, False, plan, inference)
                    except ReconciliationRequiredError:
                        summary = summary.append_recovery_hold()
                        await self._wait_for_stop(stop, self.recovery_backoff)
                        idle = self.idle_min
                        continue
                    summary = summary.append(outcomes)
                    if failed:
                        idle = self.idle_min
                        if pause:
                            await self._wait_for_handoff(stop, halted, None, pause)
                        pause = min(max(_FAILED_PAUSE, pause * 2), _FAILED_PAUSE_MAX)
                        continue
                    if outcomes[1]:
                        pause = timedelta(0)
                    if any(outcomes):
                        idle = self.idle_min
                        if local:
                            # run_once returned only after its transaction
                            # committed; the coordinator can now enqueue C2.
                            wake.set()
                        continue
                    await self._wait_for_handoff(stop, halted, local_wake if local else wake, idle)
                    idle = min(idle * 2, self.idle_max)
            finally:
                # Stop sibling admissions on an unexpected error. TaskGroup
                # cancels it; _owned_call drains the accepted child first.
                halted.set()
                wake.set()

        try:
            if stop.is_set():
                return summary
            # Retention/recovery admission runs before either consumer starts.
            while not stop.is_set():
                try:
                    retention = await self._marked_call("start", self.retention.step, "retention")
                except ReconciliationRequiredError:
                    summary = summary.append_recovery_hold()
                    await self._wait_for_stop(stop, self.recovery_backoff)
                    continue
                summary = summary.append((retention, False, False, False))
                break
            if stop.is_set():
                return summary
            async with asyncio.TaskGroup() as group:
                for index in range(self.provider_consumers):
                    group.create_task(
                        consume(f"provider-{index}", local=False),
                        name=f"conversation-provider-consumer-{index}",
                    )
                group.create_task(consume("local", local=True), name="conversation-local-consumer")
            return summary
        finally:
            self._admission.release()

    @staticmethod
    async def _wait_for_handoff(
        stop: asyncio.Event,
        halted: asyncio.Event,
        wake: asyncio.Event | None,
        delay: timedelta,
    ) -> None:
        waits = [asyncio.create_task(event.wait()) for event in (stop, halted, wake) if event]
        try:
            await asyncio.wait(
                waits, timeout=delay.total_seconds(), return_when=asyncio.FIRST_COMPLETED
            )
        finally:
            for task in waits:
                task.cancel()
            await asyncio.gather(*waits, return_exceptions=True)


__all__ = [
    "MAX_PROVIDER_CONSUMERS",
    "ConversationInferenceRunOnce",
    "ConversationOfflineRunOnce",
    "ConversationPlanStep",
    "ConversationRetentionStep",
    "ConversationWorkerRunner",
    "ConversationWorkerRunnerSummary",
    "LocalJobFailed",
    "PipelinedConversationWorkerRunner",
]
