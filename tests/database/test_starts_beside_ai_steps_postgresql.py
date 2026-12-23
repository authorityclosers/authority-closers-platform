"""A seller's taps while the AI is at work on their other calls.

A start and an AI step take the call's owner first and the accounts after it, so neither waits
for the other in the opposite order. A tap on a second copy of a recording passes the first copy
by while that one is being transcribed: it is answered at once, and no other start waits for it.
PostgreSQL, fictional sellers, one second of synthetic audio and a broker that sends nothing.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from pathlib import Path
from typing import Any, cast

import pytest
from sqlalchemy import text

from ac_platform.conversation_intelligence.inference_worker import ConversationInferenceWorker
from tests.database import test_accounts_before_log_postgresql as accounts_tests
from tests.database import test_conversation_submission_http_postgresql as http_tests
from tests.database.test_accounts_before_log_postgresql import (
    Calls,
    Stop,
    _both,
    _two_sellers,
    at_once_and_labelled,
    postgres_harness,
)
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_reporting_pipeline_postgresql import ReportingBroker
from tests.database.test_conversation_worker_postgresql import _wav_one_second_48k

__all__ = ["at_once_and_labelled", "postgres_harness"]


class AnySound(ReportingBroker):
    """Takes any recording; ``first_waits``: the first transcription takes as long as the test
    says."""

    def __init__(self, *, first_waits: bool = False) -> None:
        super().__init__(_wav_one_second_48k())
        self.first_waits = first_waits
        self.asked, self.answer = asyncio.Event(), asyncio.Event()

    async def execute(self, reservation: Any, payload: bytes, **options: Any) -> Any:
        if reservation.quote.provider_id == "elevenlabs":
            self.data = payload
        if self.first_waits:
            self.first_waits = False
            self.asked.set()
            await asyncio.wait_for(self.answer.wait(), 60)
            self.data = payload
        return await super().execute(reservation, payload, **options)


def _other_recordings(monkeypatch: pytest.MonkeyPatch) -> Callable[[], None]:
    """Each call after ``turn()`` has a recording of its own: as long, with other bytes."""
    made: dict[str, Any] = {"at": 0, "sound": _wav_one_second_48k()}

    def sound(duration_ms: int = 1_000) -> bytes:
        return cast(bytes, made["sound"])

    def turn() -> None:
        made["at"] += 1
        plain = bytearray(_wav_one_second_48k())
        plain[-2:] = made["at"].to_bytes(2, "little")
        made["sound"] = bytes(plain)

    for module in (accounts_tests, http_tests):
        monkeypatch.setattr(module, "_wav_one_second_48k", sound)
    return turn


async def _lost(setup: Any) -> int:
    async with setup.sessions() as db:
        found = await db.scalar(
            text(
                "SELECT count(*) FROM conversation_inference_tasks t JOIN jobs j ON j.id = t.job_id"
                " WHERE j.status = 'dead_letter' OR t.state = 'failed'"
            )
        )
        return int(found or 0)


def test_a_tap_and_the_first_step_of_the_sellers_other_call(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        turn = _other_recordings(monkeypatch)
        # The step has checked its quote, and so holds the accounts; the provider comes next.
        begins = Stop(monkeypatch, ConversationInferenceWorker, "_scope", armed=False, after=True)
        async with _two_sellers(postgres_harness, tmp_path) as (setup, seller, _):
            calls = Calls(setup)
            calls.worker.broker = cast(Any, AnySound())
            path, plan, _ = await calls.quoted(seller)
            turn()
            other_path, other_plan, _ = await calls.quoted(seller)
            assert (await calls.tap(seller, path, plan)).status_code == 202
            begins.armed = True
            step = asyncio.ensure_future(calls.worker.run_once())
            await asyncio.wait_for(begins.reached.wait(), 20)
            tap = asyncio.ensure_future(calls.tap(seller, other_path, other_plan))
            await calls.meet(tap.done)
            begins.go_on.set()
            told, did = await _both(tap, step)
            assert getattr(told, "status_code", told) == 202, told
            assert did is True
            assert await _lost(setup) == 0

    run(exercise())


@pytest.mark.parametrize("copies", [False, True], ids=["other recordings", "two copies of each"])
def test_a_seller_taps_many_calls_while_the_ai_works(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, copies: bool
) -> None:
    async def exercise() -> None:
        turn = _other_recordings(monkeypatch)
        async with _two_sellers(postgres_harness, tmp_path) as (setup, seller, _):
            calls, at_work = Calls(setup), True
            calls.worker.broker = cast(Any, AnySound())
            shown = []
            for at in range(6):
                shown.append(await calls.quoted(seller))
                if not copies or at % 2:
                    turn()

            async def works() -> None:
                while at_work:
                    if not await calls.worker.run_once():
                        await asyncio.sleep(0.005)

            going = [asyncio.ensure_future(works()) for _ in range(2)]
            told = [
                getattr(answer, "status_code", answer)
                for at in range(0, len(shown), 2)
                for answer in await _both(
                    *(
                        asyncio.ensure_future(calls.tap(seller, path, plan))
                        for path, plan, _ in shown[at : at + 2]
                    )
                )
            ]
            assert told == [202] * len(shown)
            await asyncio.sleep(1)
            at_work = False
            assert await _both(*going) == [None, None]
            assert await _lost(setup) == 0

    run(exercise())


def test_a_tap_on_a_second_copy_while_the_first_is_transcribed(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with _two_sellers(postgres_harness, tmp_path) as (setup, seller, colleague):
            calls, broker = Calls(setup), AnySound(first_waits=True)
            calls.worker.broker = cast(Any, broker)
            path, plan, _ = await calls.quoted(seller)
            copy_path, copy_plan, _ = await calls.quoted(seller)
            other_path, other_plan, _ = await calls.quoted(colleague)
            assert (await calls.tap(seller, path, plan)).status_code == 202
            first = asyncio.ensure_future(calls.worker.run_once())
            await asyncio.wait_for(broker.asked.wait(), 30)
            # The first transcription has no answer yet: the copy's start is answered all the
            # same, and so is a colleague's right behind it.
            async with asyncio.timeout(8):
                told = await _both(
                    asyncio.ensure_future(calls.tap(seller, copy_path, copy_plan)),
                    asyncio.ensure_future(calls.tap(colleague, other_path, other_plan)),
                )
            assert [getattr(answer, "status_code", answer) for answer in told] == [202, 202]
            assert not first.done()
            broker.answer.set()
            assert await _both(first) == [True]
            assert await _lost(setup) == 0

    run(exercise())
