from __future__ import annotations

from functools import partial

import httpx
import pytest

from ac_platform.application.settings import Settings
from ac_platform.ask_dipak import r2_media


async def test_private_r2_reads_only_the_account_endpoint(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(
        "AC_ASK_DIPAK_MEDIA_R2_ENDPOINT", f"https://{'0' * 32}.r2.cloudflarestorage.com"
    )
    monkeypatch.setenv("AC_ASK_DIPAK_MEDIA_R2_BUCKET", "private-test")
    monkeypatch.setenv("AC_ASK_DIPAK_MEDIA_R2_ACCESS_KEY_ID", "test-key")
    monkeypatch.setenv("AC_ASK_DIPAK_MEDIA_R2_SECRET_ACCESS_KEY", "test-secret")
    settings = Settings(_env_file=None)
    assert settings.ask_dipak_media_r2_bucket == "private-test"
    assert settings.ask_dipak_media_r2_access_key_id.get_secret_value() == "test-key"
    assert settings.ask_dipak_media_r2_secret_access_key.get_secret_value() == "test-secret"
    assert r2_media.configured(settings)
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

    settings.ask_dipak_media_r2_endpoint += "@example.test"
    response = await r2_media.deliver(settings, key, method="GET", byte_range=None)
    assert response.status_code == 503
    assert len(seen) == 1
