from __future__ import annotations

from functools import partial

import httpx
import pytest

from ac_platform.application.settings import Settings
from ac_platform.ask_dipak import r2_media


async def test_private_r2_reads_only_the_account_endpoint(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("R2_ENDPOINT", f"https://{'0' * 32}.r2.cloudflarestorage.com")
    monkeypatch.setenv("R2_OBJECT_BUCKET", "private-test")
    monkeypatch.setenv("R2_ACCESS_KEY_ID", "test-key")
    monkeypatch.setenv("R2_SECRET_ACCESS_KEY", "test-secret")
    settings = Settings(_env_file=None)
    assert settings.r2_object_bucket == "private-test"
    assert settings.r2_access_key_id.get_secret_value() == "test-key"
    assert settings.r2_secret_access_key.get_secret_value() == "test-secret"
    assert "test-secret" not in repr(settings)

    seen: list[httpx.Request] = []

    def redirect(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(307, headers={"Location": "https://example.test/private"})

    monkeypatch.setattr(
        r2_media, "AsyncClient", partial(httpx.AsyncClient, transport=httpx.MockTransport(redirect))
    )
    key = "ask-dipak/synthetic/clip.mp4"
    response = await r2_media.deliver(settings, key, method="GET", byte_range=None)
    assert response.status_code == 502 and "location" not in response.headers
    assert len(seen) == 1

    settings.r2_endpoint += "@example.test"
    response = await r2_media.deliver(settings, key, method="GET", byte_range=None)
    assert response.status_code == 503
    assert len(seen) == 1
