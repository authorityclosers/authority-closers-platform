"""The sign-in code's answers when an address's codes or a sender's tries are used up
(http/auth.py). The counting itself: tests/unit/identity/test_email_code_limits.py."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

import ac_platform.http.auth as auth_module
from ac_platform.identity.email_login import EMAIL_LOGIN_ATTEMPT_LIMIT
from tests.unit.http.test_auth_routes import _client

ORIGIN = {"origin": "https://app.authorityclosers.test"}
CONSENT = "staging-test-document-v1"


class _Codes:
    """Every code is wrong; the addresses in ``used_up_for`` get no further email."""

    used_up_for: dict[str, str] = {}
    counted: list[bool] = []

    def __init__(self, _database: object, *, first_wrong: Any = None, **_: object) -> None:
        self.first_wrong = first_wrong
        self.used_up: str | None = None

    async def begin(self, *, email: str, **_: object) -> None:
        self.used_up = self.used_up_for.get(email)

    async def verify(self, **_: object) -> Any:
        self.counted.append(self.first_wrong("this hour"))
        return SimpleNamespace(person=None)


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setattr(_Codes, "used_up_for", {})
    monkeypatch.setattr(_Codes, "counted", [])
    monkeypatch.setattr(auth_module, "EmailLoginCodeService", _Codes)
    return _client()


def _type(client: TestClient, email: str, ip: str) -> Any:
    return TestClient(client.app, client=(ip, 50000)).post(
        "/v1/auth/email-code/verify",
        json={"email": email, "code": "123456", "surface": "learner"},
        headers=ORIGIN,
    )


def test_each_sender_has_their_own_tries(client: TestClient) -> None:
    answers = [
        _type(client, "asha@example.test", "203.0.113.5").status_code
        for _ in range(EMAIL_LOGIN_ATTEMPT_LIMIT)
    ]
    assert answers == [400] * EMAIL_LOGIN_ATTEMPT_LIMIT
    # The code counts this sender once, however often they try.
    assert _Codes.counted == [True] + [False] * (EMAIL_LOGIN_ATTEMPT_LIMIT - 1)
    # However the address is typed, it is the same one.
    refused = _type(client, "  ASHA@example.test ", "203.0.113.5")
    assert refused.status_code == 429
    assert refused.json()["code"] == "email_code_tries_used_up"
    assert "Choose another way to sign in" in refused.json()["detail"]
    # Somebody else at the same address, and the same sender for another address, still may.
    assert _type(client, "asha@example.test", "203.0.113.6").status_code == 400
    assert _type(client, "ben@example.test", "203.0.113.5").status_code == 400


@pytest.mark.parametrize(
    ("used_up", "code", "words"),
    [
        ("sent", "email_codes_used_up", "Use the newest one"),
        ("tries", "email_code_tries_used_up", "try again in an hour"),
    ],
)
def test_a_request_says_when_the_hours_codes_are_used_up(
    client: TestClient, used_up: str, code: str, words: str
) -> None:
    def ask(email: str) -> Any:
        return client.post(
            "/v1/auth/email-code/request",
            json={
                "email": email,
                "consent": True,
                "age_attested": True,
                "consent_version": CONSENT,
                "surface": "learner",
            },
            headers=ORIGIN,
        )

    assert ask("asha@example.test").status_code == 202
    _Codes.used_up_for["asha@example.test"] = used_up
    refused = ask("asha@example.test")
    assert refused.status_code == 429
    assert refused.json()["code"] == code
    assert words in refused.json()["detail"]
    assert ask("ben@example.test").status_code == 202
