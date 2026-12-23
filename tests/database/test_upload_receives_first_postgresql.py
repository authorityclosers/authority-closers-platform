"""A recording is received whole before the storage lock is taken (22 Dec 2026), over HTTP on
disposable PostgreSQL: while a slow phone sends, AI steps start and other uploads arrive. Uploads
hold that lock together with AI steps, so a call is kept while others are analysed."""

from __future__ import annotations

import asyncio
import json
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import func, select, text

from ac_platform.conversation_intelligence import gemini_audio, inference_worker
from ac_platform.conversation_intelligence.acquisition_models import ConversationAcquisitionUsage
from ac_platform.conversation_intelligence.acquisition_processing import AcquisitionProcessing
from ac_platform.conversation_intelligence.models import (
    ConversationInferenceTask,
    ConversationRecording,
)
from ac_platform.conversation_intelligence.worker import _FencedExecutor
from ac_platform.http import conversation_submissions
from tests.database.test_auto_analysis_consent_postgresql import (
    _install,
    _seller_with_consent,
    _standing_call,
    _starter,
)
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_reporting_pipeline_postgresql import ReportingBroker
from tests.database.test_conversation_submission_http_postgresql import (
    ORIGIN,
    PREFIX,
    _headers,
    _setup,
    _sign_in,
    _wav_one_second_48k,
)
from tests.database.test_lead_desk_postgresql import _organisation
from tests.database.test_waiting_person_postgresql import ListeningBroker
from tests.unit.conversation_intelligence.test_acquisition_source import ValidationFixtureRuntime


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


@asynccontextmanager
async def ai_step_running(root: Path) -> AsyncIterator[None]:
    """An AI step holds the storage as the worker does, from start to end of the block. What is
    in the block has to finish beside it: the step ends by itself only after 20 seconds."""
    started, over = asyncio.Event(), asyncio.Event()

    async def step() -> None:
        async with _FencedExecutor(root, exclusive=False):
            started.set()
            with suppress(TimeoutError):
                await asyncio.wait_for(over.wait(), 20)

    running = asyncio.create_task(step())
    try:
        await started.wait()
        yield
        assert not running.done(), "the upload waited for the AI step to end"
    finally:
        over.set()
        await running


def test_calls_are_kept_while_an_ai_step_runs(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        measuring, most = 0, 0
        inspect = setup.native.inspect

        def one_at_a_time(*args: Any, **options: Any) -> Any:
            nonlocal measuring, most
            measuring += 1
            most = max(most, measuring)
            try:
                return inspect(*args, **options)
            finally:
                measuring -= 1

        setup.native.inspect = one_at_a_time
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                _sign_in(setup, client)
                data = _wav_one_second_48k()
                headers = {**await _headers(client, data), "Content-Length": str(len(data))}
                async with ai_step_running(setup.runtime.storage.root):
                    answers = await asyncio.gather(
                        *(
                            asyncio.create_task(
                                client.put(
                                    f"{PREFIX}/submissions/{uuid4()}/source",
                                    content=data,
                                    headers=headers,
                                )
                            )
                            for _ in range(3)
                        )
                    )
                assert [answer.status_code for answer in answers] == [202] * 3, answers[0].text
                assert most == 1  # the audio helper is asked for one check at a time
                async with setup.sessions() as db:
                    assert await db.scalar(select(func.count(ConversationRecording.id))) == 3
        finally:
            await setup.engine.dispose()

    run(exercise())


async def _send(
    client: httpx.AsyncClient, submission: Any, consent: str = "accepted"
) -> httpx.Response:
    data = _wav_one_second_48k()
    headers = {
        **await _headers(client, data),
        "Content-Length": str(len(data)),
        "X-Upload-Consent": consent,
    }
    path = f"{PREFIX}/submissions/{submission}/source"
    return await client.put(path, content=data, headers=headers)


@pytest.mark.parametrize(
    "moment",
    [
        "lock_execution_control",  # the step starts: its accounts are taken, its request is next
        "request",  # its request is out
        "settle_on_receipt",  # its answer is saved: accounts taken, log entry next
    ],
)
def test_a_seller_sends_a_call_beside_each_part_of_their_other_calls_ai_step(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, moment: str
) -> None:
    """The worker's own AI step for one call, and the same seller's next call arriving in the
    middle of it: both go through, and neither ends the other."""
    monkeypatch.setattr(gemini_audio, "speech_mp3", lambda _audio, **_: b"ID3-synthetic-speech")
    monkeypatch.setattr(gemini_audio, "speech_ms", lambda _speech: 1_000)
    monkeypatch.setattr(gemini_audio, "sound_ms", lambda *_: 0)
    words = {"segments": [{"speaker": "A", "start": "00:00", "end": "00:01", "text": "Hello"}]}
    answer = {
        "candidates": [
            {"content": {"parts": [{"text": json.dumps(words)}]}, "finishReason": "STOP"}
        ],
        "usageMetadata": {"promptTokenCount": 64, "candidatesTokenCount": 32},
    }

    async def exercise() -> None:
        setup = await _setup(
            postgres_harness,
            tmp_path,
            gemini=True,
            asr_provider="gemini",
            funded=True,
            asr_cost_paise=300,
        )
        setup.native.validate_source = ValidationFixtureRuntime().validate_source
        reached, go_on = asyncio.Event(), asyncio.Event()

        async def pause() -> None:
            reached.set()
            await asyncio.wait_for(go_on.wait(), 20)

        class Broker(ListeningBroker):
            async def execute(self, *args: Any, **options: Any) -> Any:
                if moment == "request":
                    await pause()
                return await super().execute(*args, **options)

        if moment != "request":
            as_it_is = getattr(inference_worker, moment)

            async def paused(*args: Any, **options: Any) -> Any:
                await pause()
                return await as_it_is(*args, **options)

            monkeypatch.setattr(inference_worker, moment, paused)
        worker = inference_worker.ConversationInferenceWorker(
            setup.sessions,
            setup.runtime.storage,
            cast(Any, Broker(lambda _: httpx.Response(200, json=answer))),
            authority=setup.authority,
        )

        async def one_waits() -> None:
            waiting = text("SELECT count(*) FROM pg_locks WHERE NOT granted")
            async with setup.sessions() as db:
                for _ in range(1_000):
                    if await db.scalar(waiting):
                        return
                    await asyncio.sleep(0.02)
            raise AssertionError("the next call never reached the rows this step holds")

        step: asyncio.Task[bool] | None = None
        try:
            await _organisation(setup)
            _install(setup)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                await _seller_with_consent(setup, client)
                path, recording_id = await _standing_call(setup, client)
                assert await _starter(setup).tick(now=setup.clock[0]) == ["started"]
                step = asyncio.create_task(worker.run_once())
                await asyncio.wait_for(reached.wait(), 20)
                next_call = asyncio.create_task(_send(client, uuid4()))
                sends = [next_call]
                if moment == "request":
                    # The first call's own file again: it waits, and holds up no other call.
                    first = path.rsplit("/", 1)[1]
                    sends.insert(0, asyncio.create_task(_send(client, first, "standing")))
                    async with asyncio.timeout(20):
                        assert (await next_call).status_code == 202
                        sends.append(asyncio.create_task(_send(client, uuid4())))
                        assert (await sends[-1]).status_code == 202
                    assert not sends[0].done() and not step.done()
                else:
                    await one_waits()  # the next call is at the rows this step holds
                go_on.set()
                async with asyncio.timeout(20):
                    assert await step
                    sent = [(await each).status_code for each in sends]
                assert sent == [202] * len(sends)
            async with setup.sessions() as db:
                heard = await db.scalar(
                    select(ConversationInferenceTask.state).where(
                        ConversationInferenceTask.recording_id == recording_id,
                        ConversationInferenceTask.stage == "C2",
                    )
                )
                assert heard == "completed"
                calls = await db.scalar(select(func.count(ConversationRecording.id)))
                assert calls == (3 if moment == "request" else 2)
        finally:
            go_on.set()
            if step is not None:
                await asyncio.gather(step, return_exceptions=True)
            await setup.engine.dispose()

    run(exercise())


def test_a_slow_upload_holds_up_neither_the_ai_nor_another_upload(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                _sign_in(setup, client)
                data = _wav_one_second_48k()
                headers = {**await _headers(client, data), "Content-Length": str(len(data))}
                scratch = setup.runtime.scratch.root
                seen: dict[str, Any] = {}

                async def slowly() -> AsyncIterator[bytes]:
                    yield data[:1000]
                    async with asyncio.timeout(20):
                        # An AI step starts: it needs the lock an upload keeps files under.
                        async with _FencedExecutor(setup.runtime.storage.root, exclusive=False):
                            seen["ai"] = True
                        # Its own task, as every request has on the server.
                        other = await asyncio.create_task(
                            client.put(
                                f"{PREFIX}/submissions/{uuid4()}/source",
                                content=data,
                                headers=headers,
                            )
                        )
                        seen["other"] = other.status_code
                    yield data[1000:]

                slow = await client.put(
                    f"{PREFIX}/submissions/{uuid4()}/source", content=slowly(), headers=headers
                )
                assert slow.status_code == 202, slow.text
                assert seen == {"ai": True, "other": 202}
                # Nothing of either file is left in the scratch folder.
                assert not [name for name in os.listdir(scratch) if name.startswith("work-")]
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_the_same_recording_sent_twice_at_once_is_kept_once(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """A phone that tries again while its first try still arrives: both get the same call,
    with one recording and the minutes taken once."""

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                _sign_in(setup, client)
                data = _wav_one_second_48k()
                headers = {**await _headers(client, data), "Content-Length": str(len(data))}
                address = f"{PREFIX}/submissions/{uuid4()}/source"
                both = asyncio.Barrier(2)

                async def sent() -> AsyncIterator[bytes]:
                    yield data[:1000]
                    async with asyncio.timeout(20):
                        await both.wait()
                    yield data[1000:]

                first, second = await asyncio.gather(
                    *(
                        asyncio.create_task(client.put(address, content=sent(), headers=headers))
                        for _ in range(2)
                    )
                )
                assert (first.status_code, second.status_code) == (202, 202), second.text
                assert first.json()["submission_id"] == second.json()["submission_id"]
                async with setup.sessions() as db:
                    assert await db.scalar(select(func.count(ConversationRecording.id))) == 1
                    kept = select(func.count()).select_from(ConversationAcquisitionUsage)
                    assert await db.scalar(kept) == 1
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_the_second_copy_of_a_call_waits_for_that_calls_ai_step_alone(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two copies of one call: the second comes to the storage before the first is kept, and goes
    on when that call's AI step runs. It waits there, and the seller's next call is kept."""

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path, gemini=True)
        setup.native.validate_source = ValidationFixtureRuntime().validate_source
        there, go_on = asyncio.Event(), asyncio.Event()
        asked, answer = asyncio.Event(), asyncio.Event()

        @asynccontextmanager
        async def fence(root: Path, *, exclusive: bool = True) -> AsyncIterator[Any]:
            if root == setup.runtime.storage.root and not there.is_set():
                there.set()
                await asyncio.wait_for(go_on.wait(), 60)
            async with _FencedExecutor(root, exclusive=exclusive) as turn:
                yield turn

        class Broker(ReportingBroker):
            async def execute(self, *args: Any, **options: Any) -> Any:
                asked.set()
                await asyncio.wait_for(answer.wait(), 60)
                return await super().execute(*args, **options)

        worker = inference_worker.ConversationInferenceWorker(
            setup.sessions,
            setup.runtime.storage,
            cast(Any, Broker(_wav_one_second_48k())),
            authority=setup.authority,
        )
        step: asyncio.Task[bool] | None = None
        try:
            await _organisation(setup)
            _install(setup)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                await _seller_with_consent(setup, client)
                submission = uuid4()
                monkeypatch.setattr(conversation_submissions, "_FencedExecutor", fence)
                second = asyncio.create_task(_send(client, submission, "standing"))
                await asyncio.wait_for(there.wait(), 20)
                await _standing_call(setup, client, submission=submission)
                assert await _starter(setup).tick(now=setup.clock[0]) == ["started"]
                step = asyncio.create_task(worker.run_once())
                await asyncio.wait_for(asked.wait(), 20)
                go_on.set()
                async with asyncio.timeout(20):
                    assert (await asyncio.create_task(_send(client, uuid4()))).status_code == 202
                assert not second.done() and not step.done()
                answer.set()
                async with asyncio.timeout(20):
                    assert await step
                    assert (await second).status_code == 202
            async with setup.sessions() as db:
                assert await db.scalar(select(func.count(ConversationRecording.id))) == 2
        finally:
            go_on.set()
            answer.set()
            if step is not None:
                await asyncio.gather(step, return_exceptions=True)
            await setup.engine.dispose()

    run(exercise())


def test_an_upload_the_database_undoes_is_kept_by_a_second_try(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """PostgreSQL undoes one of two transactions that wait for each other. When that is the
    upload, the file that was received is kept by one more try, and the phone reads 202."""

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        held, crossing = asyncio.Event(), asyncio.Event()
        tries = 0
        enqueue = AcquisitionProcessing.enqueue

        async def crossed(self: Any, *args: Any) -> dict[str, Any]:
            nonlocal tries
            tries += 1
            if tries == 1:
                await self.database.execute(select(func.pg_advisory_xact_lock(2)))
                crossing.set()
                await self.database.execute(select(func.pg_advisory_xact_lock(1)))
            return await enqueue(self, *args)

        async def other() -> None:
            async with setup.sessions() as db, db.begin():
                await db.execute(select(func.pg_advisory_xact_lock(1)))
                held.set()
                await asyncio.wait_for(crossing.wait(), 20)
                await asyncio.sleep(0.3)  # The one that waits first is the one that is undone.
                await db.execute(select(func.pg_advisory_xact_lock(2)))

        monkeypatch.setattr(AcquisitionProcessing, "enqueue", crossed)
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                _sign_in(setup, client)
                beside = asyncio.create_task(other())
                await held.wait()
                async with asyncio.timeout(30):
                    sent = await asyncio.create_task(_send(client, uuid4()))
                    await beside
            assert (sent.status_code, tries) == (202, 2), sent.text
            async with setup.sessions() as db:
                assert await db.scalar(select(func.count(ConversationRecording.id))) == 1
                assert await db.scalar(select(func.count(ConversationAcquisitionUsage.id))) == 1
        finally:
            await setup.engine.dispose()

    run(exercise())
