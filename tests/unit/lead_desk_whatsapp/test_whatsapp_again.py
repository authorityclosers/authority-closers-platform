"""Statuses of unknown messages: one queue, few looks, and never more than so many ids."""

from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime

import pytest

from ac_platform.lead_desk.whatsapp import again, cloud

AT = datetime(2026, 3, 12, 5, 30, tzinfo=UTC)


def _told(wamid: str, status: str = "delivered") -> cloud.Status:
    return cloud.Status("700000001", wamid, status, AT)


async def _over(queue: again.Again) -> None:
    for _ in range(300):
        if not queue._waiting:
            return
        await asyncio.sleep(0.01)
    raise AssertionError("it never ends")


def test_five_thousand_at_once_are_a_few_looks_one_after_the_other(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setattr(again, "LOOK_AGAIN", (0.05, 0.05))
    looks: list[int] = []
    busy = [0, 0]

    async def look(statuses: list[cloud.Status]) -> set[str]:
        busy[0] += 1
        busy[1] = max(busy)
        looks.append(len(statuses))
        await asyncio.sleep(0.01)
        busy[0] -= 1
        return set()

    async def story() -> None:
        queue = again.Again(look)
        for low in range(0, 5000, 10):
            queue.add([_told(f"wamid.{one}") for one in range(low, low + 10)])
            assert len(queue._waiting) <= again.MOST
        assert looks == [] and "wamid.4999" in queue._waiting and "wamid.0" not in queue._waiting
        await _over(queue)

    with caplog.at_level(logging.WARNING):
        asyncio.run(story())
    assert looks == [again.MOST, again.MOST] and busy[1] == 1
    lines = [line.getMessage() for line in caplog.records if line.name == again.__name__]
    assert len(lines) == 1 and "4500" in lines[0] and "wamid" not in lines[0]


def test_what_is_found_is_done_and_a_failed_look_counts_as_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(again, "LOOK_AGAIN", (0.02, 0.02))
    looks: list[list[tuple[str, str]]] = []

    async def look(statuses: list[cloud.Status]) -> set[str]:
        looks.append([(one.wamid, one.status) for one in statuses])
        if len(looks) == 3:
            raise RuntimeError("no database")
        return {"a"}

    async def story() -> None:
        queue = again.Again(look)
        queue.add([])
        assert queue._task is None
        queue.add([_told("a"), _told("a"), _told("b"), _told("a", "read")])
        await _over(queue)
        both = [("a", "delivered"), ("a", "read"), ("b", "delivered")]
        assert looks == [both, [("b", "delivered")]]
        # It starts again for what comes later.
        queue.add([_told("c")])
        await _over(queue)
        assert looks[2:] == [[("c", "delivered")]] * 2

    asyncio.run(story())
