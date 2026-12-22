"""A recording is received whole before the storage lock is taken (22 Dec 2026), over HTTP on
disposable PostgreSQL: while a slow phone sends, AI steps start and other uploads arrive."""

from __future__ import annotations

import asyncio
import os
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

import httpx
import pytest

from ac_platform.conversation_intelligence.worker import _FencedExecutor
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import (
    ORIGIN,
    PREFIX,
    _headers,
    _setup,
    _sign_in,
    _wav_one_second_48k,
)


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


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
