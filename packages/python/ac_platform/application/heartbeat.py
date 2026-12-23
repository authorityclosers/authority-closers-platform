"""A file whose age tells a container's health check that a worker still gets on with its work.

The beat writes the file every few seconds. It stops as soon as one part of the worker has
been busy with a single step for longer than that step's limit, or when the whole process
stands still. The check only informs: Docker restarts no container for it. A limit still sits
far above the slowest step, so that a long call never counts as a worker that hangs.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from time import monotonic

_LOGGER = logging.getLogger(__name__)
# The slowest step with a limit of its own is a provider call with its fallback (860 s), then
# the reading of a call's sound (750 s); both may first wait for an upload or a deletion.
STEP_LIMIT = timedelta(hours=1)


@dataclass(slots=True)
class _Step:
    name: str
    since: float
    limit: float
    told: bool = False


class Heartbeat:
    """The beat of one worker process; each part of the worker marks the step it begins."""

    def __init__(
        self,
        path: Path,
        *,
        every: timedelta = timedelta(seconds=15),
        clock: Callable[[], float] = monotonic,
    ) -> None:
        self.path, self.every, self._clock = path, every, clock
        self._steps: dict[str, _Step] = {}
        self._writable = True

    def begin(self, part: str, step: str, *, limit: timedelta = STEP_LIMIT) -> None:
        """``part`` begins ``step`` now, and with it has finished the one before."""
        self._steps[part] = _Step(step, self._clock(), limit.total_seconds())

    def end(self, part: str) -> None:
        """``part`` has no more work in this process."""
        self._steps.pop(part, None)

    def beat(self) -> bool:
        """Write the file, unless a step is over its limit; whether every part gets on."""
        now = self._clock()
        late = [(part, step) for part, step in self._steps.items() if now - step.since > step.limit]
        for part, step in late:
            if not step.told:
                step.told = True
                _LOGGER.warning(
                    "worker_step_overdue part=%s step=%s seconds=%d",
                    part,
                    step.name,
                    now - step.since,
                )
        if late:
            return False
        try:
            self.path.touch()
            self._writable = True
        except OSError as error:
            # The work goes on without its beat; one line says why the check turns red.
            if self._writable:
                _LOGGER.warning("worker_heartbeat_not_written error=%s", type(error).__name__)
            self._writable = False
        return True

    async def run(self) -> None:
        """Beat until cancelled, first at once: a release waits for the first healthy answer."""
        while True:
            self.beat()
            await asyncio.sleep(self.every.total_seconds())


__all__ = ["STEP_LIMIT", "Heartbeat"]
