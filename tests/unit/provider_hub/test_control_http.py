"""HTTP validation must never echo a malformed credential or provider error."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi import APIRouter, Depends, FastAPI

from ac_platform.provider_hub import control_http
from ac_platform.provider_hub.adapters import Failure


@pytest.mark.asyncio
async def test_credential_validation_and_logs_do_not_echo_input(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    secret = "fictional-credential-must-never-appear"  # noqa: S105 - synthetic sentinel
    app, router = FastAPI(), APIRouter()

    async def auth() -> Any:
        return SimpleNamespace(database=None, resolved=SimpleNamespace(actor=None))

    async def admit(*args: Any) -> None:
        pass

    class Fake:
        def __init__(self, keys: Any) -> None:
            pass

        async def change(self, actor: Any, action: str, body: Any) -> Any:
            raise Failure("provider_http_401")

    monkeypatch.setattr(control_http, "Control", Fake)
    monkeypatch.setattr(control_http, "ProviderKeys", lambda *a: None)
    control_http.install(router, None, Depends(auth), admit, lambda _: None)
    app.include_router(router)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://test"
    ) as client:
        for content in [
            secret,
            '["' + secret + '"]',
            '{"key":"' + secret + '"}',
            '{"key":' + ('"' + secret + '"') * 4000 + "}",
        ]:
            response = await client.post("/v1/admin/providers/control/test", content=content)
            assert response.status_code in (413, 422)
            assert secret not in response.text
    assert secret not in caplog.text
