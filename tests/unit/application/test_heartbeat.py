"""The file a container's health check reads: young while the worker gets on (23 Dec 2026)."""

from __future__ import annotations

import asyncio
import logging
import os
import time
from datetime import timedelta
from pathlib import Path

import pytest

from ac_platform.application.heartbeat import STEP_LIMIT, Heartbeat

LOGGER = "ac_platform.application.heartbeat"


class _Clock:
    def __init__(self) -> None:
        self.now = 1_000.0

    def __call__(self) -> float:
        return self.now


def _age(path: Path) -> None:
    os.utime(path, (1, 1))


def _young(path: Path) -> bool:
    return path.stat().st_mtime > 1


def test_a_long_step_beats_until_its_limit_and_again_once_it_ends(tmp_path, caplog) -> None:
    clock = _Clock()
    path = tmp_path / "beat"
    heartbeat = Heartbeat(path, clock=clock)
    heartbeat.begin("provider-0", "inference_worker")
    # A provider call with its fallback may take 860 s, reading a call's sound 750 s.
    clock.now += 900
    assert heartbeat.beat() and path.exists()
    _age(path)
    clock.now += STEP_LIMIT.total_seconds()
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        assert not heartbeat.beat() and not heartbeat.beat()
    assert not _young(path)
    # Told once, with names and seconds only.
    assert caplog.messages == [
        "worker_step_overdue part=provider-0 step=inference_worker seconds=4500"
    ]
    heartbeat.end("provider-0")
    assert heartbeat.beat() and _young(path)


def test_one_part_that_hangs_counts_while_the_others_get_on(tmp_path) -> None:
    clock = _Clock()
    path = tmp_path / "beat"
    heartbeat = Heartbeat(path, clock=clock)
    heartbeat.begin("local", "offline_worker")
    for _ in range(9):
        clock.now += 450
        heartbeat.begin("provider-0", "plan_scheduler")
    assert not heartbeat.beat() and not path.exists()
    # The next step of the same part starts its own time.
    heartbeat.begin("local", "retention")
    assert heartbeat.beat() and path.exists()


def test_a_file_that_cannot_be_written_never_stops_the_work(tmp_path, caplog) -> None:
    heartbeat = Heartbeat(tmp_path / "missing" / "beat")
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        assert heartbeat.beat() and heartbeat.beat()
    assert caplog.messages == ["worker_heartbeat_not_written error=FileNotFoundError"]


@pytest.mark.asyncio
async def test_the_first_beat_comes_at_once_and_a_process_that_stands_still_has_none(
    tmp_path,
) -> None:
    path = tmp_path / "beat"
    task = asyncio.create_task(Heartbeat(path, every=timedelta(milliseconds=20)).run())
    await asyncio.sleep(0)
    assert path.exists()
    _age(path)
    time.sleep(0.1)  # noqa: ASYNC251 - the loop itself is held, so nothing beats
    assert not _young(path)
    await asyncio.sleep(0.2)
    assert _young(path)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
