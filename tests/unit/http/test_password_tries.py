"""Wrong passwords are counted per account as well as per address (http/auth.py)."""

from __future__ import annotations

from typing import Any

import pytest

import ac_platform.http.auth as auth_module
from ac_platform.http.auth import PASSWORD_TRIES
from ac_platform.http.rate_limits import WrongTries
from ac_platform.identity.password_auth import (
    EmailVerificationRequired,
    InvalidPasswordCredentials,
)
from tests.unit.http.test_auth_routes import _client


class _Passwords:
    """The right password belongs to an account that still has to confirm its email."""

    def __init__(self, _database: object, *, token_secret: str) -> None:
        del token_secret

    async def authenticate(self, *, email: str, password: str) -> Any:
        if password == "the right one":  # noqa: S105 - a made-up word
            raise EmailVerificationRequired("email verification is required")
        raise InvalidPasswordCredentials("email or password is not valid")


def test_an_account_takes_only_so_many_wrong_passwords(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(auth_module, "PasswordIdentityService", _Passwords)
    client = _client()

    def sign_in(email: str, password: str = "a guess") -> Any:  # noqa: S107
        return client.post(
            "/v1/auth/password/login",
            json={"email": email, "password": password},
            headers={"origin": "https://app.authorityclosers.test"},
        )

    # The right password clears the count: nobody waits for a typo or two.
    for _ in range(PASSWORD_TRIES - 1):
        assert sign_in("asha@example.test").status_code == 401
    assert sign_in("asha@example.test", "the right one").status_code == 403

    answers = [sign_in("asha@example.test").status_code for _ in range(PASSWORD_TRIES)]
    assert answers == [401] * PASSWORD_TRIES
    # However the address is typed, it is the same account.
    refused = sign_in("  ASHA@example.test ")
    assert refused.status_code == 429
    assert refused.json()["code"] == "rate_limited"
    assert "Sign in with an email code" in refused.json()["detail"]
    # Someone else signs in as before.
    assert sign_in("ben@example.test").status_code == 401


def test_the_count_ends_with_its_window_and_keeps_only_so_many_names() -> None:
    now = [0.0]
    tries = WrongTries(most=3, seconds=60, names=2, clock=lambda: now[0])
    assert [tries.begin("a") for _ in range(3)] == [0, 0, 0]
    now[0] = 20.0
    assert tries.begin("a") == 40
    now[0] = 60.0
    assert tries.begin("a") == 0
    tries.begin("b")
    tries.begin("c")
    assert list(tries._tries) == ["b", "c"]


def test_a_name_with_no_tries_left_is_known_without_counting_one() -> None:
    now = [0.0]
    tries = WrongTries(most=2, seconds=60, clock=lambda: now[0])
    assert [tries.wait("a") for _ in range(5)] == [0] * 5
    tries.begin("a")
    tries.begin("a")
    now[0] = 45.0
    assert tries.wait("a") == 15 and tries.wait("b") == 0
    now[0] = 60.0
    assert tries.wait("a") == 0
