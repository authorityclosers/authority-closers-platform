"""Coaching scores: half price, started at once, several together, asked again when busy.

Intercepted HTTPS with a fictional key; no database and no real provider."""

from __future__ import annotations

import asyncio
import contextlib
import time
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace
from typing import Any
from uuid import UUID

import httpx
import pytest

from ac_platform.conversation_intelligence import (
    brain4_queue,
    brain4_shadow,
    gemini_tiers,
)
from ac_platform.conversation_intelligence import (
    pointer_review_cli as runner,
)
from ac_platform.conversation_intelligence.admin_pricing import tokens_inr

NOW = datetime(2026, 12, 22, 9, 0, tzinfo=UTC)
ANSWER = {
    "candidates": [{"content": {"parts": [{"text": "{}"}]}}],
    "usageMetadata": {"promptTokenCount": 5_000, "candidatesTokenCount": 1_500},
}


@pytest.fixture
def gemini(monkeypatch: pytest.MonkeyPatch) -> Any:
    """Answers in order, one a request; the tiers asked for are kept."""
    monkeypatch.setenv("GEMINI_API_KEY", "fictional-key")
    monkeypatch.delenv("AC_AI_HUB_EXECUTION", raising=False)

    def ask(*answers: Any) -> tuple[dict[str, Any] | str, list[str]]:
        left, tiers = list(answers), []

        def post(url: str, **options: Any) -> httpx.Response:
            tiers.append(options["json"].get("service_tier", "standard"))
            answer = left.pop(0)
            if isinstance(answer, Exception):
                raise answer
            return httpx.Response(answer, json=ANSWER if answer == 200 else {"error": {}})

        monkeypatch.setattr(httpx, "post", post)
        try:
            return runner._call_gemini({}, flex=True, feature="brain4_shadow"), tiers
        except runner._ProviderFailure as failure:
            return failure.outcome, tiers

    return ask


def test_scores_come_from_the_half_price_tier(gemini: Any) -> None:
    answer, tiers = gemini(200)
    assert tiers == ["flex"]
    model = brain4_shadow.answered_by(answer["usageMetadata"])
    assert model == "gemini-3.8-flash:flex"
    half = tokens_inr("gemini", model, 40_000, 10_000, at=NOW)
    full = tokens_inr("gemini", brain4_shadow.MODEL_ID, 40_000, 10_000, at=NOW)
    assert half * 2 == full == Decimal("6.75")


@pytest.mark.parametrize("status", [429, 500, 502, 503, 400, 404])
def test_a_flex_that_takes_no_request_goes_once_on_standard_and_is_priced_at_standard(
    gemini: Any, status: int
) -> None:
    answer, tiers = gemini(status, 200)
    assert tiers == ["flex", "standard"]
    usage = answer["usageMetadata"]
    assert usage[gemini_tiers.FLEX_USAGE] == usage[gemini_tiers.FALLBACK_USAGE] == 1
    assert brain4_shadow.answered_by(usage) == brain4_shadow.MODEL_ID


@pytest.mark.parametrize(
    ("answer", "outcome"),
    [
        (httpx.ReadTimeout("slow"), "timeout"),
        (httpx.RemoteProtocolError("closed"), "transport_error"),
        (504, "provider_http_504"),
    ],
)
def test_a_request_gemini_may_have_received_is_sent_once(
    gemini: Any, answer: Any, outcome: str
) -> None:
    assert gemini(answer) == (outcome, ["flex"])


def test_a_request_that_standard_does_not_take_either_ends_there(gemini: Any) -> None:
    assert gemini(400, 400) == ("provider_http_400", ["flex", "standard"])


def _job(attempts: int, queued_at: datetime = NOW) -> Any:
    return SimpleNamespace(attempts=attempts, queued_at=queued_at)


def test_a_busy_provider_is_asked_again_for_a_day_and_a_bad_answer_four_times() -> None:
    waits = [brain4_queue.retry_at(_job(n), "provider_http_503", NOW) for n in (1, 2, 4, 9)]
    assert waits == [NOW + timedelta(minutes=m) for m in (2, 4, 16, 30)]
    yesterday = NOW - timedelta(hours=23, minutes=45)
    assert brain4_queue.retry_at(_job(9, yesterday), "provider_http_503", NOW) is None
    # An answer that could not be used was paid for: four at most.
    bad = [brain4_queue.retry_at(_job(n), "parse_failed", NOW) for n in (1, 3, 4)]
    assert bad == [NOW + timedelta(minutes=2), NOW + timedelta(minutes=8), None]


KEYS = [(UUID(int=n), f"revision-{n}") for n in range(1, 8)]


class _Session:
    async def run_sync(self, read: Any) -> Any:
        return read(SimpleNamespace(connection=lambda: None))


def _sessions() -> Any:
    return contextlib.nullcontext(_Session())


def test_due_calls_are_read_four_at_a_time(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(brain4_queue, "due", lambda *_: list(KEYS))
    under_way, most = 0, 0

    async def read_one(_sessions: Any, key: Any, **_options: Any) -> dict[str, Any]:
        nonlocal under_way, most
        if key == KEYS[0]:
            return {"skipped": "already_saved"}
        under_way += 1
        most = max(most, under_way)
        await asyncio.sleep(0.01)
        under_way -= 1
        return {"attempt": str(key[0]), "outcome": "saved"}

    monkeypatch.setattr(brain4_shadow, "read_one", read_one)
    lines = asyncio.run(brain4_shadow.run(_sessions, environment="development"))
    # Four requests a pass; a call that was already read takes no place.
    assert sum("attempt" in line for line in lines) == brain4_shadow.PER_PASS == 4
    assert most == 3


def test_one_calls_own_error_does_not_drop_the_answers_of_the_others(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(brain4_queue, "due", lambda *_: list(KEYS[:4]))
    saved = []

    async def read_one(_sessions: Any, key: Any, **_options: Any) -> dict[str, Any]:
        if key == KEYS[0]:
            raise RuntimeError("fictional")
        await asyncio.sleep(0.01)
        saved.append(key)
        return {"attempt": str(key[0]), "outcome": "saved"}

    monkeypatch.setattr(brain4_shadow, "read_one", read_one)
    lines = asyncio.run(brain4_shadow.run(_sessions, environment="development"))
    assert saved == KEYS[1:4]
    assert lines[0] == {"brain4_shadow": "error", "type": "RuntimeError"}


def test_a_watch_that_ends_early_still_saves_the_answers_under_way(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(runner, "WATCH_EVERY_SECONDS", 0.01)
    looks = iter([[KEYS[0]], ConnectionError("fictional")])

    def due(*_: Any) -> list[Any]:
        found = next(looks)
        if isinstance(found, Exception):
            raise found
        return found

    monkeypatch.setattr(brain4_queue, "due", due)
    finished = []

    async def shadow(_sessions: Any, _environment: str, **_options: Any) -> None:
        await asyncio.sleep(0.1)
        finished.append(True)

    monkeypatch.setattr(runner, "_brain4_shadow", shadow)
    with pytest.raises(ConnectionError):
        asyncio.run(runner._brain4_watch(_sessions, "development", 5))
    assert finished == [True]


def test_a_report_saved_between_two_passes_is_read_at_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(runner, "WATCH_EVERY_SECONDS", 0.01)
    looks = iter([[], [], [KEYS[0]], [KEYS[1]]])
    monkeypatch.setattr(brain4_queue, "due", lambda *_: next(looks, []))
    started, finished = [], []

    async def shadow(_sessions: Any, environment: str, **options: Any) -> None:
        assert (environment, options) == ("development", {"storage_root": None})
        started.append(len(finished))
        await asyncio.sleep(0.3)  # longer than the watch itself: it still finishes
        finished.append(True)

    monkeypatch.setattr(runner, "_brain4_shadow", shadow)
    asyncio.run(runner._brain4_watch(_sessions, "development", 0.2, storage_root=None))
    assert started == [0, 0]  # the second did not wait for the first
    assert finished == [True, True]


@pytest.mark.parametrize(("longer", "reads"), [(5, 2), (0, 1)])
def test_a_report_saved_while_a_slow_answer_keeps_the_pass_open_is_read_at_once(
    monkeypatch: pytest.MonkeyPatch, longer: float, reads: int
) -> None:
    monkeypatch.setattr(runner, "WATCH_EVERY_SECONDS", 0.01)
    monkeypatch.setattr(runner, "WATCH_LONGER_SECONDS", longer)
    started: list[float] = []
    begun = time.monotonic()

    def due(*_: Any) -> list[Any]:
        if not started:
            return [KEYS[0]]
        # The second report is saved after the pass's own time, during the slow answer.
        return [KEYS[1]] if len(started) == 1 and time.monotonic() - begun > 0.2 else []

    monkeypatch.setattr(brain4_queue, "due", due)

    async def shadow(*_: Any, **__: Any) -> None:
        started.append(time.monotonic() - begun)
        await asyncio.sleep(0.5 if len(started) == 1 else 0)

    monkeypatch.setattr(runner, "_brain4_shadow", shadow)
    asyncio.run(runner._brain4_watch(_sessions, "development", 0.1))
    assert len(started) == reads
    assert all(0.2 < at < 0.5 for at in started[1:])  # beside the slow one, not after it
    assert time.monotonic() - begun < 2  # with nothing under way the pass ends


def test_only_the_timer_run_keeps_watching() -> None:
    common = ["--service-config", "a", "--database-url-file", "b"]
    since = ["--recent-hours", "48", "--not-before", "2026-12-22T00:00:00+00:00"]
    assert runner._arguments([*common, *since]).watch_seconds == runner.WATCH_SECONDS < 120
    with pytest.raises(SystemExit):
        runner._arguments([*common, *since, "--watch-seconds", "601"])
