"""Native sign-in diagnostics and callback responses, with no external services."""

from __future__ import annotations

from typing import cast
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import AnyHttpUrl
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from structlog.testing import capture_logs

import ac_platform.http.auth as auth_module
from ac_platform.http.auth import install_identity_http
from ac_platform.http.auth_transactions import AuthTransaction
from ac_platform.http.identity_provider import IdentityProviderRejected
from ac_platform.http.problem import register_problem_handlers
from ac_platform.http.rate_limits import InMemoryTokenBucketLimiter, RateLimitMiddleware
from ac_platform.http.request_limits import (
    MAX_NATIVE_SIGN_IN_DIAGNOSTIC_BYTES,
    RequestBodyLimitMiddleware,
)
from ac_platform.identity.services import VerifiedProviderAssertion
from tests.unit.http.test_auth_routes import (
    _IdentityApplication,
    _sessions,
    _settings,
    _SuccessfulProvider,
)
from tests.unit.http.test_sales_xray_auth import _CompletionIdentityApplication

ORIGIN = "https://127.0.0.1:3016"
PROVIDER_REPLY = "example-native-token"
REJECTED_REPLY = "rejected-native-token"
DIAGNOSTIC_PATH = "/v1/auth/native/diagnostic"
DIAGNOSTIC = {
    "provider": "google",
    "stage": "sheet",
    "code": "unavailable",
    "app_version": "1.0.194",
}


class _NativeProvider(_SuccessfulProvider):
    async def verify_native_token(
        self, token: str, transaction: AuthTransaction, *, callback_state: str
    ) -> VerifiedProviderAssertion:
        assert transaction.state == callback_state
        if token == REJECTED_REPLY:
            raise IdentityProviderRejected("rejected by the local provider double")
        assert token == PROVIDER_REPLY
        return await self.exchange_code(
            "google-authorization-code",
            transaction,
            callback_state=callback_state,
            redirect_uri=ORIGIN,
        )


@pytest.fixture
def app() -> FastAPI:
    application = FastAPI()
    register_problem_handlers(application)
    install_identity_http(
        application,
        settings=_settings().model_copy(update={"sales_xray_app_url": AnyHttpUrl(ORIGIN)}),
        sessions=cast(async_sessionmaker[AsyncSession], _sessions),
        provider=_NativeProvider(),
    )
    application.add_middleware(RequestBodyLimitMiddleware)
    application.add_middleware(
        RateLimitMiddleware, limiter=InMemoryTokenBucketLimiter(clock=lambda: 0.0)
    )
    return application


def _client(app: FastAPI, ip: str = "127.0.0.1") -> TestClient:
    return TestClient(
        app, base_url=ORIGIN, headers={"origin": ORIGIN}, client=(ip, 50000), follow_redirects=False
    )


@pytest.mark.parametrize(
    "payload",
    [
        DIAGNOSTIC,
        {**DIAGNOSTIC, "provider": "facebook", "stage": "start", "code": "failed"},
        {**DIAGNOSTIC, "stage": "finish", "code": "timeout", "app_version": "unknown"},
        {**DIAGNOSTIC, "code": "cancelled"},
        {**DIAGNOSTIC, "code": "no_account"},
        {**DIAGNOSTIC, "code": "no_phone_app"},
    ],
)
def test_diagnostic_logs_only_allowlisted_fields_without_a_session(
    app: FastAPI, payload: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    def fail_database_access(*_args: object, **_kwargs: object) -> None:
        pytest.fail("A native sign-in diagnostic opened an identity transaction")

    monkeypatch.setattr(auth_module, "AsyncIdentityApplication", fail_database_access)
    with capture_logs() as logs:
        response = _client(app).post(
            DIAGNOSTIC_PATH,
            json=payload,
            headers={"user-agent": "Example Phone", "x-request-id": "sample-request"},
        )
    assert response.status_code == 204
    assert not response.content
    assert "set-cookie" not in response.headers
    assert logs == [{"event": "native_sign_in_diagnostic", "log_level": "info", **payload}]


@pytest.mark.parametrize(
    "payload",
    [
        {**DIAGNOSTIC, "provider": "apple"},
        {**DIAGNOSTIC, "stage": "callback"},
        {**DIAGNOSTIC, "code": "success"},
        {**DIAGNOSTIC, "app_version": "person@example.test"},
        {**DIAGNOSTIC, "app_version": "1.0.194\nextra"},
        {**DIAGNOSTIC, "app_version": 194},
        {**DIAGNOSTIC, "token": "unexpected"},
        {"provider": "google", "stage": "sheet", "code": "timeout"},
        [],
    ],
)
def test_diagnostic_rejects_junk_without_logging_it(app: FastAPI, payload: object) -> None:
    with capture_logs() as logs:
        response = _client(app).post(DIAGNOSTIC_PATH, json=payload)
    assert response.status_code == 422
    assert logs == []


def test_diagnostic_caps_request_bytes(app: FastAPI) -> None:
    body = b" " * MAX_NATIVE_SIGN_IN_DIAGNOSTIC_BYTES + b"{}"
    client = _client(app)
    headers = {"content-type": "application/json"}
    with capture_logs() as logs:
        assert client.post(DIAGNOSTIC_PATH, content=body, headers=headers).status_code == 413
        assert (
            client.post(DIAGNOSTIC_PATH, content=iter([body]), headers=headers).status_code == 413
        )
    assert logs == []


def test_diagnostic_rate_limit_is_per_ip(app: FastAPI) -> None:
    client = _client(app)
    with capture_logs() as logs:
        for _ in range(30):
            assert client.post(DIAGNOSTIC_PATH, json=DIAGNOSTIC).status_code == 204
        limited = client.post(
            DIAGNOSTIC_PATH, json=DIAGNOSTIC, headers={"cf-connecting-ip": "127.0.0.2"}
        )
        assert limited.status_code == 429
        assert int(limited.headers["retry-after"]) > 0
        assert _client(app, "127.0.0.2").post(DIAGNOSTIC_PATH, json=DIAGNOSTIC).status_code == 204
    assert len(logs) == 31


def test_native_finish_json_sets_a_session_and_its_flow_receipt(
    app: FastAPI, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(auth_module, "AsyncIdentityApplication", _CompletionIdentityApplication)
    monkeypatch.setattr(auth_module, "sales_xray_home", AsyncMock(return_value=None))
    client = _client(app)
    flow = uuid4()
    start = client.post(
        "/v1/auth/google/native/start",
        json={"action": "authenticate", "return_path": f"/auth/complete?flow={flow}"},
    )
    assert start.status_code == 200
    finish = client.post(
        "/v1/auth/google/native/finish",
        headers={"accept": "application/json"},
        data={"state": start.json()["state"], "token": PROVIDER_REPLY},
    )
    assert finish.status_code == 200
    assert finish.json() == {
        "completion_url": f"{ORIGIN}/auth/complete?flow={flow}&auth_result=success"
    }
    receipt = client.post("/v1/auth/google/completion", json={"flow_id": str(flow)})
    assert receipt.status_code == 200
    assert receipt.json() == {"matched": True}


@pytest.mark.parametrize("accept", ["application/json", "text/html"])
def test_native_finish_preserves_the_result_and_cookie_cleanup(
    app: FastAPI, monkeypatch: pytest.MonkeyPatch, accept: str
) -> None:
    monkeypatch.setattr(auth_module, "AsyncIdentityApplication", _IdentityApplication)
    client = _client(app)
    flow = uuid4()
    start = client.post(
        "/v1/auth/google/native/start",
        json={"action": "authenticate", "return_path": f"/auth/complete?flow={flow}"},
    )
    assert start.status_code == 200
    response = client.post(
        "/v1/auth/google/native/finish",
        headers={"accept": accept},
        data={"state": start.json()["state"], "token": REJECTED_REPLY},
    )
    completion = f"{ORIGIN}/auth/complete?flow={flow}&auth_result=failed"
    if accept == "application/json":
        assert response.status_code == 200
        assert response.json() == {"completion_url": completion}
        assert "location" not in response.headers
    else:
        assert response.status_code == 303
        assert response.headers["location"] == completion
    assert response.headers["cache-control"] == "no-store"
    cleared = response.headers.get_list("set-cookie")
    assert len(cleared) >= 2
    assert all("Max-Age=0" in cookie for cookie in cleared)
