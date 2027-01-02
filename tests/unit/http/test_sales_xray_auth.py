"""Standalone Sales XRay host admission and canonical Academy authentication."""

from __future__ import annotations

import base64
import hashlib
import html
import re
from dataclasses import replace
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from urllib.parse import parse_qs, urlsplit
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError

import ac_platform.http.auth as auth_module
from ac_platform.application.settings import Settings
from ac_platform.http.auth import RequestOriginDenied
from ac_platform.http.auth_transactions import (
    AuthTransaction,
    AuthTransactionCodec,
    SalesXrayAppHandoffCodec,
)
from ac_platform.http.conversation import install_conversation_http
from ac_platform.http.problem import register_problem_handlers
from ac_platform.identity.application import ResolvedActorContext
from ac_platform.identity.services import (
    ProviderAuthorizationType,
    ProviderConsentVersionConflictError,
    SessionRevokedError,
)
from ac_platform.kernel.authz import ActorContext
from tests.unit.application.test_settings import _deployment_values
from tests.unit.http import test_auth_routes as auth_routes_test_module
from tests.unit.http.test_auth_routes import (
    DEPLOYMENT_OAUTH_COOKIE,
    DEPLOYMENT_SESSION_COOKIE,
    SECOND_VALID_SESSION_TOKEN,
    VALID_SESSION_TOKEN,
    _CallbackIdentityApplication,
    _client,
    _IdentityApplication,
    _LearnerProvisioningApplication,
    _RecordingProvider,
    _RejectedProvider,
    _request_with_host_and_origin,
    _settings,
    _staging_settings,
    _SuccessfulProvider,
    _UnavailableProvider,
)

SALES_STAGING_ORIGIN = "https://salesxray-staging.authorityclosers.com"
SALES_PRODUCTION_ORIGIN = "https://salesxray.authorityclosers.com"
SALES_STAGING_HOST = "salesxray-staging.authorityclosers.com"


class _CompletionIdentityApplication(_CallbackIdentityApplication):
    async def company_context(
        self, resolved: ResolvedActorContext, *, excluded: set[UUID | None]
    ) -> ResolvedActorContext:
        assert resolved.actor.tenant_id is None
        return resolved

    async def resolve_actor(self, token: str) -> ResolvedActorContext:
        session_id = (
            UUID("22222222-2222-4222-8222-222222222222")
            if token == VALID_SESSION_TOKEN
            else UUID("33333333-3333-4333-8333-333333333333")
        )
        return ResolvedActorContext(
            actor=ActorContext(
                person_id=UUID("11111111-1111-4111-8111-111111111111"),
                session_id=session_id,
                tenant_id=None,
            ),
            membership_role=None,
            person_revision=1,
            session_revision=1,
        )


class _ConsentConflictIdentityApplication(_IdentityApplication):
    async def register_verified_provider(self, *_args: Any, **_kwargs: Any) -> Any:
        raise ProviderConsentVersionConflictError("consent projection changed")


_COMPANIES_ONLY = True


@pytest.fixture(autouse=True, params=[False, True], ids=["all_workspaces", "companies"])
def _replace_identity_application(
    monkeypatch: pytest.MonkeyPatch, request: pytest.FixtureRequest
) -> None:
    """Keep these route tests on the same disposable identity adapter as auth route tests."""

    monkeypatch.setitem(globals(), "_COMPANIES_ONLY", request.param)
    monkeypatch.setattr(auth_module, "AsyncIdentityApplication", _IdentityApplication)
    monkeypatch.setattr(
        auth_module,
        "AsyncLearnerProvisioningApplication",
        _LearnerProvisioningApplication,
    )

    async def personal_only(
        _database: Any,
        _person_id: UUID,
        *,
        settings: Settings,
        exclude_session_id: UUID | None = None,
    ) -> UUID | None:
        # These fakes model a learner whose only workspace is Personal; which
        # workspace a real sign-in opens is tested on a database in
        # test_sales_xray_home.py.
        return (
            APP_TENANT_ID
            if settings.sales_xray_companies_only
            else settings.public_learner_tenant_id
        )

    monkeypatch.setattr(auth_module, "sales_xray_home", personal_only)


def _sales_staging_settings() -> Settings:
    values = _deployment_values("staging")
    values.update(
        {
            "sales_xray_app_url": SALES_STAGING_ORIGIN,
            "sales_xray_companies_only": _COMPANIES_ONLY,
            "learner_consent_version": "staging-test-document-v1",
            "public_learner_tenant_id": "22222222-2222-4222-8222-222222222222",
            "operations_tenant_id": "33333333-3333-4333-8333-333333333333",
        }
    )
    return Settings(environment="staging", _env_file=None, **values)  # type: ignore[arg-type]


def _workspace_client(settings: Settings) -> TestClient:
    application = FastAPI()
    register_problem_handlers(application)
    install_conversation_http(application, settings=settings)
    return TestClient(application)


def _sales_start(
    client: TestClient,
    *,
    return_path: str | None = None,
) -> tuple[Any, str]:
    return_path = return_path or f"/auth/complete?flow={uuid4()}"
    response = client.get(
        "/v1/auth/google/start",
        params={
            "action": "authenticate",
            "surface": "sales_xray",
            "return_path": return_path,
        },
        headers={"host": SALES_STAGING_HOST},
        follow_redirects=False,
    )
    settings = _sales_staging_settings()
    transaction = AuthTransactionCodec(settings.oauth_transaction_secret.get_secret_value()).decode(
        response.cookies[DEPLOYMENT_OAUTH_COOKIE]
    )
    return response, transaction


def _completion_flow_id(transaction: AuthTransaction) -> UUID:
    return UUID(parse_qs(urlsplit(transaction.return_path).query)["flow"][0])


def _complete_google_callback(
    client: TestClient,
    transaction: AuthTransaction,
    encoded: str,
) -> Any:
    return client.get(
        "/v1/auth/google/callback",
        params={"state": transaction.state, "code": "google-authorization-code"},
        headers={
            "host": SALES_STAGING_HOST,
            "cookie": f"{DEPLOYMENT_OAUTH_COOKIE}={encoded}",
        },
        follow_redirects=False,
    )


class _PhotoProvider(_SuccessfulProvider):
    def __init__(self, picture_url: str) -> None:
        super().__init__()
        self.picture_url = picture_url

    async def exchange_code(self, *args: Any, **kwargs: Any) -> Any:
        assertion = await super().exchange_code(*args, **kwargs)
        return replace(assertion, picture_url=self.picture_url)


@pytest.mark.parametrize(
    ("environment", "expected_origin"),
    [
        ("staging", SALES_STAGING_ORIGIN),
        ("production", SALES_PRODUCTION_ORIGIN),
    ],
)
def test_deployment_accepts_only_the_reviewed_sales_xray_origin(
    environment: str,
    expected_origin: str,
) -> None:
    values = _deployment_values(environment)
    values["sales_xray_app_url"] = expected_origin

    settings = Settings(environment=environment, _env_file=None, **values)  # type: ignore[arg-type]

    assert str(settings.sales_xray_app_url).rstrip("/") == expected_origin
    assert settings.sales_xray_app_url.host in settings.allowed_hosts
    assert expected_origin in settings.allowed_origins


@pytest.mark.parametrize(
    "value",
    [
        "http://salesxray-staging.authorityclosers.com",
        "https://salesxray.authorityclosers.com",
        "https://salesxray-staging.authorityclosers.com/v1",
        "https://salesxray-staging.authorityclosers.com?surface=learner",
        "https://salesxray-staging.authorityclosers.com#home",
        "https://user@salesxray-staging.authorityclosers.com",
        "https://user:password@salesxray-staging.authorityclosers.com",
        "https://salesxray-staging.authorityclosers.com:443",
        " https://salesxray-staging.authorityclosers.com",
    ],
)
def test_staging_rejects_unreviewed_sales_xray_origin(value: str) -> None:
    values = _deployment_values("staging")
    values["sales_xray_app_url"] = value

    with pytest.raises(ValidationError):
        Settings(environment="staging", _env_file=None, **values)  # type: ignore[arg-type]


def test_sales_xray_origin_is_optional_and_only_trusted_when_configured() -> None:
    unconfigured = Settings(_env_file=None)

    assert unconfigured.sales_xray_app_url is None
    assert SALES_STAGING_HOST not in unconfigured.allowed_hosts
    assert SALES_STAGING_ORIGIN not in unconfigured.allowed_origins

    configured = _sales_staging_settings()
    assert SALES_STAGING_HOST in configured.allowed_hosts
    assert SALES_STAGING_ORIGIN in configured.allowed_origins


@pytest.mark.parametrize(
    "existing_field", ["public_app_url", "admin_app_url", "coach_app_url", "api_url"]
)
def test_sales_xray_host_must_be_distinct_from_existing_surfaces(existing_field: str) -> None:
    base = _settings()
    values = base.model_dump()
    values["sales_xray_app_url"] = str(getattr(base, existing_field))

    with pytest.raises(ValidationError):
        Settings(_env_file=None, **values)


def test_sales_xray_google_start_issues_an_existing_account_transaction_for_its_host() -> None:
    settings = _sales_staging_settings()
    client = _client(settings=settings, provider=_RecordingProvider())

    response = client.get(
        "/v1/auth/google/start",
        params={
            "action": "authenticate",
            "surface": "sales_xray",
            "return_path": f"/auth/complete?flow={uuid4()}",
        },
        headers={"host": SALES_STAGING_HOST},
        follow_redirects=False,
    )

    assert response.status_code == 303
    transaction = AuthTransactionCodec(settings.oauth_transaction_secret.get_secret_value()).decode(
        response.cookies[DEPLOYMENT_OAUTH_COOKIE]
    )
    assert transaction.surface == "sales_xray"
    assert transaction.authorization_type is ProviderAuthorizationType.AUTHENTICATE
    provider_query = parse_qs(urlsplit(response.headers["location"]).query)
    assert provider_query["redirect_uri"] == [f"{SALES_STAGING_ORIGIN}/v1/auth/google/callback"]
    assert all(
        attribute in cookie.lower()
        for cookie in response.headers.get_list("set-cookie")
        if cookie.lower().startswith(
            (DEPLOYMENT_OAUTH_COOKIE.lower(), "__host-ac_oauth_transaction.")
        )
        for attribute in ("secure", "httponly", "samesite=lax", "path=/")
    )
    assert all(
        "domain=" not in cookie.lower()
        for cookie in response.headers.get_list("set-cookie")
        if cookie.lower().startswith(
            (DEPLOYMENT_OAUTH_COOKIE.lower(), "__host-ac_oauth_transaction.")
        )
    )


class _TrackingIdentityApplication(_IdentityApplication):
    begin_calls = 0

    async def begin_provider_authorization(self, *args: Any, **kwargs: Any) -> Any:
        type(self).begin_calls += 1
        return await super().begin_provider_authorization(*args, **kwargs)


def test_sales_xray_google_start_rejects_link_before_state_creation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _TrackingIdentityApplication.begin_calls = 0
    monkeypatch.setattr(auth_module, "AsyncIdentityApplication", _TrackingIdentityApplication)
    client = _client(settings=_sales_staging_settings(), provider=_RecordingProvider())

    response = client.get(
        "/v1/auth/google/start",
        params={"action": "link", "surface": "sales_xray"},
        headers={"host": SALES_STAGING_HOST},
        follow_redirects=False,
    )

    assert response.status_code == 400
    assert response.json()["code"] == "invalid_auth_transaction"
    assert "location" not in response.headers
    assert not response.headers.get_list("set-cookie")
    assert _TrackingIdentityApplication.begin_calls == 0


@pytest.mark.parametrize("action", ["register", "authenticate"])
def test_sales_google_consent_aware_entry_registers_in_the_same_academy(
    action: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    provider = _SuccessfulProvider()
    settings = _sales_staging_settings()
    _IdentityApplication.reset_registered_provider_calls()
    selected = []

    async def select_tenant(_identity, token, tenant_id):
        selected.append((token, tenant_id))

    monkeypatch.setattr(_IdentityApplication, "select_tenant", select_tenant)

    async def append_audit(_repository, **_kwargs):
        return None

    monkeypatch.setattr(auth_module.AuditRepository, "append", append_audit)
    client = _client(settings=settings, provider=provider)
    started = client.get(
        "/v1/auth/google/start",
        params={
            "action": action,
            "surface": "sales_xray",
            "consent": "true",
            "age_attested": "true",
            "consent_version": settings.learner_consent_version,
            "return_path": f"/auth/complete?flow={uuid4()}",
        },
        headers={"host": SALES_STAGING_HOST},
        follow_redirects=False,
    )
    assert started.status_code == 303
    encoded = started.cookies[DEPLOYMENT_OAUTH_COOKIE]
    transaction = AuthTransactionCodec(settings.oauth_transaction_secret.get_secret_value()).decode(
        encoded
    )
    assert transaction.authorization_type is ProviderAuthorizationType.REGISTER
    assert transaction.consent_version == settings.learner_consent_version
    assert transaction.age_attested is True
    callback = client.get(
        "/v1/auth/google/callback",
        params={"state": transaction.state, "code": "google-authorization-code"},
        headers={"host": SALES_STAGING_HOST, "cookie": f"{DEPLOYMENT_OAUTH_COOKIE}={encoded}"},
        follow_redirects=False,
    )
    assert callback.status_code == 303
    assert callback.headers["location"] == (
        SALES_STAGING_ORIGIN
        + f"/auth/complete?flow={_completion_flow_id(transaction)}&auth_result=success"
    )
    assert selected == [
        (
            VALID_SESSION_TOKEN,
            APP_TENANT_ID if _COMPANIES_ONLY else settings.public_learner_tenant_id,
        )
    ]
    assert len(_IdentityApplication.registered_provider_calls) == 1
    assert _IdentityApplication.registered_provider_calls[0]["allow_consent_supersession"] is True
    assert callback.cookies[DEPLOYMENT_SESSION_COOKIE] == VALID_SESSION_TOKEN
    assert provider.redirect_uris == [SALES_STAGING_ORIGIN + "/v1/auth/google/callback"]


def test_google_photo_is_fetched_after_sign_in_and_same_source_is_not_fetched_twice(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(auth_module, "AsyncIdentityApplication", _CallbackIdentityApplication)
    picture_url = "https://lh3.googleusercontent.com/a/fictional=s96-c"
    provider = _PhotoProvider(picture_url)
    client = _client(settings=_sales_staging_settings(), provider=provider)
    saved_sources: set[str] = set()
    fetched: list[str] = []
    callback_databases: list[Any] = []
    save_databases: list[Any] = []

    async def record_claims(database: Any, *_args: Any, **_kwargs: Any) -> None:
        callback_databases.append(database)

    async def needs_fetch(_database: Any, _person_id: UUID, source_sha256: str) -> bool:
        return source_sha256 not in saved_sources

    async def fetch(url: str) -> bytes:
        fetched.append(url)
        return b"fictional-sanitized-jpeg"

    async def save_photo(
        database: Any,
        _person_id: UUID,
        *,
        source_sha256: str,
        **_kwargs: Any,
    ) -> bool:
        save_databases.append(database)
        saved_sources.add(source_sha256)
        return True

    monkeypatch.setattr(auth_module, "record_google_profile_claims", record_claims)
    monkeypatch.setattr(auth_module, "google_profile_photo_needs_fetch", needs_fetch)
    monkeypatch.setattr(auth_module, "fetch_google_profile_photo", fetch)
    monkeypatch.setattr(auth_module, "save_google_profile_photo", save_photo)

    for _ in range(2):
        started, transaction = _sales_start(client)
        callback = _complete_google_callback(
            client,
            transaction,
            started.cookies[DEPLOYMENT_OAUTH_COOKIE],
        )
        assert callback.status_code == 303
        assert "auth_result=success" in callback.headers["location"]

    assert fetched == [picture_url]
    assert len(callback_databases) == 2
    assert len(save_databases) == 1
    assert save_databases[0] is not callback_databases[0]


def test_absent_google_photo_clears_and_failed_fetch_does_not_block_sign_in(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(auth_module, "AsyncIdentityApplication", _CallbackIdentityApplication)
    clear_calls: list[tuple[Any, UUID]] = []

    async def clear_photo(database: Any, person_id: UUID) -> bool:
        clear_calls.append((database, person_id))
        return True

    monkeypatch.setattr(auth_module, "clear_google_profile_photo", clear_photo)
    client = _client(settings=_sales_staging_settings(), provider=_SuccessfulProvider())
    started, transaction = _sales_start(client)
    absent_picture = _complete_google_callback(
        client,
        transaction,
        started.cookies[DEPLOYMENT_OAUTH_COOKIE],
    )
    assert absent_picture.status_code == 303
    assert "auth_result=success" in absent_picture.headers["location"]
    assert len(clear_calls) == 1

    failed_fetch_client = _client(
        settings=_sales_staging_settings(),
        provider=_PhotoProvider("https://lh3.googleusercontent.com/a/failed=s96-c"),
    )

    async def needs_fetch(_database: Any, _person_id: UUID, _source_sha256: str) -> bool:
        return True

    async def failed_fetch(_url: str) -> None:
        return None

    saved: list[UUID] = []

    async def save_photo(_database: Any, person_id: UUID, **_kwargs: Any) -> bool:
        saved.append(person_id)
        return True

    monkeypatch.setattr(auth_module, "google_profile_photo_needs_fetch", needs_fetch)
    monkeypatch.setattr(auth_module, "fetch_google_profile_photo", failed_fetch)
    monkeypatch.setattr(auth_module, "save_google_profile_photo", save_photo)
    started, transaction = _sales_start(failed_fetch_client)
    failed_fetch = _complete_google_callback(
        failed_fetch_client,
        transaction,
        started.cookies[DEPLOYMENT_OAUTH_COOKIE],
    )
    assert failed_fetch.status_code == 303
    assert "auth_result=success" in failed_fetch.headers["location"]
    assert saved == []


def test_google_photo_source_check_error_uses_a_savepoint_and_does_not_block_sign_in(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(auth_module, "AsyncIdentityApplication", _CallbackIdentityApplication)

    class SavepointTrackingDatabase:
        def __init__(self) -> None:
            self.nested_count = 0
            self.active_nested = 0

        async def __aenter__(self) -> SavepointTrackingDatabase:
            return self

        async def __aexit__(self, *_args: Any) -> None:
            return None

        def begin(self) -> SavepointTrackingDatabase:
            return self

        def begin_nested(self) -> SavepointTrackingDatabase.NestedContext:
            self.nested_count += 1
            return self.NestedContext(self)

        class NestedContext:
            def __init__(self, database: SavepointTrackingDatabase) -> None:
                self.database = database

            async def __aenter__(self) -> SavepointTrackingDatabase:
                self.database.active_nested += 1
                return self.database

            async def __aexit__(self, *_args: Any) -> None:
                self.database.active_nested -= 1

        async def scalar(self, _statement: object) -> object | None:
            return None

        def add(self, _instance: object) -> None:
            return None

        async def flush(self) -> None:
            return None

    database = SavepointTrackingDatabase()
    monkeypatch.setattr(auth_routes_test_module, "_sessions", lambda: database)

    async def record_claims(_database: Any, *_args: Any, **_kwargs: Any) -> None:
        return None

    active_nested_at_query: list[int] = []

    async def query_fails(_database: Any, _person_id: UUID, _source_sha256: str) -> bool:
        active_nested_at_query.append(database.active_nested)
        raise RuntimeError("fictional photo source query failure")

    monkeypatch.setattr(auth_module, "record_google_profile_claims", record_claims)
    monkeypatch.setattr(auth_module, "google_profile_photo_needs_fetch", query_fails)
    client = _client(
        settings=_sales_staging_settings(),
        provider=_PhotoProvider("https://lh3.googleusercontent.com/a/query-failure=s96-c"),
    )
    started, transaction = _sales_start(client)

    callback = _complete_google_callback(
        client,
        transaction,
        started.cookies[DEPLOYMENT_OAUTH_COOKIE],
    )

    assert callback.status_code == 303
    assert "auth_result=success" in callback.headers["location"]
    assert active_nested_at_query == [1]


@pytest.mark.parametrize("consent", [None, "false"])
def test_sales_google_registration_requires_current_consent(consent) -> None:
    client = _client(settings=_sales_staging_settings(), provider=_RecordingProvider())
    response = client.get(
        "/v1/auth/google/start",
        params={
            "action": "register",
            "surface": "sales_xray",
            **({"consent": consent} if consent else {}),
        },
        headers={"host": SALES_STAGING_HOST},
        follow_redirects=False,
    )
    assert response.status_code == 400
    assert response.json()["code"] == "learner_consent_required"
    assert not response.headers.get_list("set-cookie")


def test_sales_xray_partial_checkbox_cannot_upgrade_or_create_full_learner_consent() -> None:
    settings = _sales_staging_settings()
    client = _client(settings=settings, provider=_RecordingProvider())

    response = client.get(
        "/v1/auth/google/start",
        params={
            "action": "authenticate",
            "surface": "sales_xray",
            "consent": "true",
            "consent_version": settings.learner_consent_version,
            "return_path": f"/auth/complete?flow={uuid4()}",
        },
        headers={"host": SALES_STAGING_HOST},
        follow_redirects=False,
    )

    assert response.status_code == 303
    transaction = AuthTransactionCodec(settings.oauth_transaction_secret.get_secret_value()).decode(
        response.cookies[DEPLOYMENT_OAUTH_COOKIE]
    )
    assert transaction.authorization_type is ProviderAuthorizationType.AUTHENTICATE
    assert transaction.consent_version is None
    assert transaction.age_attested is False


def test_sales_xray_registration_rejects_old_partial_consent_form() -> None:
    settings = _sales_staging_settings()
    client = _client(settings=settings, provider=_RecordingProvider())

    response = client.get(
        "/v1/auth/google/start",
        params={
            "action": "register",
            "surface": "sales_xray",
            "consent": "true",
            "consent_version": settings.learner_consent_version,
        },
        headers={"host": SALES_STAGING_HOST},
        follow_redirects=False,
    )

    assert response.status_code == 400
    assert response.json()["code"] == "learner_consent_required"
    assert not response.headers.get_list("set-cookie")


@pytest.mark.parametrize("version", [None, "superseded-version"])
def test_sales_google_registration_rejects_missing_or_superseded_version(version) -> None:
    client = _client(settings=_sales_staging_settings(), provider=_RecordingProvider())
    response = client.get(
        "/v1/auth/google/start",
        params={
            "action": "register",
            "surface": "sales_xray",
            "consent": "true",
            **({"consent_version": version} if version else {}),
        },
        headers={"host": SALES_STAGING_HOST},
        follow_redirects=False,
    )
    assert response.status_code == 400
    assert not response.headers.get_list("set-cookie")


def test_sales_google_callback_rejects_unsigned_full_ack_before_exchange():
    settings = _sales_staging_settings()
    provider = _SuccessfulProvider()
    transaction = AuthTransaction.issue(
        ProviderAuthorizationType.REGISTER,
        surface="sales_xray",
        return_path=f"/auth/complete?flow={uuid4()}",
        consent_version="staging-test-document-v1",
    )
    encoded = AuthTransactionCodec(settings.oauth_transaction_secret.get_secret_value()).encode(
        transaction
    )
    client = _client(settings=settings, provider=provider)
    callback = client.get(
        "/v1/auth/google/callback",
        params={"state": transaction.state, "code": "must-not-exchange"},
        headers={"host": SALES_STAGING_HOST, "cookie": f"{DEPLOYMENT_OAUTH_COOKIE}={encoded}"},
        follow_redirects=False,
    )
    assert callback.status_code == 303
    assert callback.headers["location"] == (
        SALES_STAGING_ORIGIN
        + f"/auth/complete?flow={_completion_flow_id(transaction)}&auth_result=failed"
    )
    assert provider.redirect_uris == []
    assert DEPLOYMENT_SESSION_COOKIE not in callback.cookies


def test_sales_google_callback_rechecks_full_acknowledgement_version_before_exchange():
    settings = _sales_staging_settings()
    provider = _SuccessfulProvider()
    transaction = AuthTransaction.issue(
        ProviderAuthorizationType.REGISTER,
        surface="sales_xray",
        return_path=f"/auth/complete?flow={uuid4()}",
        consent_version="superseded-version",
        age_attested=True,
    )
    encoded = AuthTransactionCodec(settings.oauth_transaction_secret.get_secret_value()).encode(
        transaction
    )
    client = _client(settings=settings, provider=provider)

    callback = client.get(
        "/v1/auth/google/callback",
        params={"state": transaction.state, "code": "must-not-exchange"},
        headers={"host": SALES_STAGING_HOST, "cookie": f"{DEPLOYMENT_OAUTH_COOKIE}={encoded}"},
        follow_redirects=False,
    )

    assert callback.status_code == 303
    assert callback.headers["location"] == (
        SALES_STAGING_ORIGIN
        + f"/auth/complete?flow={_completion_flow_id(transaction)}&auth_result=review_terms"
    )
    assert provider.redirect_uris == []
    assert DEPLOYMENT_SESSION_COOKIE not in callback.cookies


@pytest.mark.parametrize(
    ("callback_host", "callback_state"),
    [
        ("staging.authorityclosers.com", None),
        (SALES_STAGING_HOST, "s" * 32),
    ],
)
def test_sales_xray_google_callback_rejects_cross_surface_host_or_state(
    callback_host: str,
    callback_state: str | None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(auth_module, "AsyncIdentityApplication", _CallbackIdentityApplication)
    provider = _SuccessfulProvider()
    settings = _sales_staging_settings()
    client = _client(settings=settings, provider=provider)
    started, transaction = _sales_start(client)
    encoded = started.cookies[DEPLOYMENT_OAUTH_COOKIE]

    response = client.get(
        "/v1/auth/google/callback",
        params={
            "state": callback_state or transaction.state,
            "code": "google-authorization-code",
        },
        headers={
            "host": callback_host,
            "cookie": f"{DEPLOYMENT_OAUTH_COOKIE}={encoded}",
        },
        follow_redirects=False,
    )

    if callback_host == SALES_STAGING_HOST:
        assert response.status_code == 303
        assert response.headers["location"] == (
            SALES_STAGING_ORIGIN
            + f"/auth/complete?flow={_completion_flow_id(transaction)}&auth_result=failed"
        )
    else:
        assert response.status_code == 400
        assert "location" not in response.headers
    assert provider.redirect_uris == []


def test_sales_xray_google_callback_redirects_to_its_host_and_sets_host_only_session(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(auth_module, "AsyncIdentityApplication", _CallbackIdentityApplication)
    provider = _SuccessfulProvider()
    settings = _sales_staging_settings()
    client = _client(settings=settings, provider=provider)
    started, transaction = _sales_start(client)
    encoded = started.cookies[DEPLOYMENT_OAUTH_COOKIE]

    response = client.get(
        "/v1/auth/google/callback",
        params={"state": transaction.state, "code": "google-authorization-code"},
        headers={
            "host": SALES_STAGING_HOST,
            "cookie": f"{DEPLOYMENT_OAUTH_COOKIE}={encoded}",
        },
        follow_redirects=False,
    )

    assert response.status_code == 303
    assert response.headers["location"] == (
        f"{SALES_STAGING_ORIGIN}/auth/complete?flow={_completion_flow_id(transaction)}"
        "&auth_result=success"
    )
    assert provider.redirect_uris == [f"{SALES_STAGING_ORIGIN}/v1/auth/google/callback"]
    session_cookie = next(
        value.lower()
        for value in response.headers.get_list("set-cookie")
        if value.lower().startswith(f"{DEPLOYMENT_SESSION_COOKIE.lower()}=")
    )
    assert f"{DEPLOYMENT_SESSION_COOKIE.lower()}={VALID_SESSION_TOKEN}" in session_cookie
    assert all(
        attribute in session_cookie
        for attribute in ("secure", "httponly", "samesite=lax", "path=/")
    )
    assert "domain=" not in session_cookie
    completion_cookie = next(
        value.lower()
        for value in response.headers.get_list("set-cookie")
        if value.lower().startswith(f"{auth_module.SALES_XRAY_COMPLETION_COOKIE_NAME.lower()}=")
    )
    assert all(
        attribute in completion_cookie
        for attribute in ("secure", "httponly", "samesite=lax", "path=/", "max-age=180")
    )
    assert "domain=" not in completion_cookie


def test_sales_xray_completion_requires_the_matching_callback_flow_and_current_session(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(auth_module, "AsyncIdentityApplication", _CompletionIdentityApplication)
    client = _client(settings=_sales_staging_settings(), provider=_SuccessfulProvider())
    started, transaction = _sales_start(client)
    encoded = started.cookies[DEPLOYMENT_OAUTH_COOKIE]
    callback = client.get(
        "/v1/auth/google/callback",
        params={"state": transaction.state, "code": "google-authorization-code"},
        headers={"host": SALES_STAGING_HOST, "cookie": f"{DEPLOYMENT_OAUTH_COOKIE}={encoded}"},
        follow_redirects=False,
    )
    assert callback.status_code == 303
    receipt_cookie = callback.cookies[auth_module.SALES_XRAY_COMPLETION_COOKIE_NAME]
    matching_cookie_header = (
        f"{DEPLOYMENT_SESSION_COOKIE}={VALID_SESSION_TOKEN}; "
        f"{auth_module.SALES_XRAY_COMPLETION_COOKIE_NAME}={receipt_cookie}"
    )

    matched = client.post(
        "/v1/auth/google/completion",
        json={"flow_id": str(_completion_flow_id(transaction))},
        headers={
            "host": SALES_STAGING_HOST,
            "origin": SALES_STAGING_ORIGIN,
            "cookie": matching_cookie_header,
        },
    )
    other_flow = client.post(
        "/v1/auth/google/completion",
        json={"flow_id": str(uuid4())},
        headers={
            "host": SALES_STAGING_HOST,
            "origin": SALES_STAGING_ORIGIN,
            "cookie": matching_cookie_header,
        },
    )
    other_session = client.post(
        "/v1/auth/google/completion",
        json={"flow_id": str(_completion_flow_id(transaction))},
        headers={
            "host": SALES_STAGING_HOST,
            "origin": SALES_STAGING_ORIGIN,
            "cookie": (
                f"{DEPLOYMENT_SESSION_COOKIE}={SECOND_VALID_SESSION_TOKEN}; "
                f"{auth_module.SALES_XRAY_COMPLETION_COOKIE_NAME}={receipt_cookie}"
            ),
        },
    )

    assert matched.status_code == 200
    assert matched.json() == {"matched": True}
    assert matched.headers["cache-control"] == "private, no-store"
    assert other_flow.json() == {"matched": False}
    assert other_session.json() == {"matched": False}


def test_sales_xray_completion_rejects_missing_or_duplicated_receipt_cookie(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(auth_module, "AsyncIdentityApplication", _CompletionIdentityApplication)
    client = _client(settings=_sales_staging_settings(), provider=_SuccessfulProvider())
    flow_id = uuid4()
    headers = {
        "host": SALES_STAGING_HOST,
        "origin": SALES_STAGING_ORIGIN,
        "cookie": f"{DEPLOYMENT_SESSION_COOKIE}={VALID_SESSION_TOKEN}",
    }

    missing = client.post(
        "/v1/auth/google/completion",
        json={"flow_id": str(flow_id)},
        headers=headers,
    )
    duplicated = client.post(
        "/v1/auth/google/completion",
        json={"flow_id": str(flow_id)},
        headers={
            **headers,
            "cookie": (
                f"{DEPLOYMENT_SESSION_COOKIE}={VALID_SESSION_TOKEN}; "
                f"{auth_module.SALES_XRAY_COMPLETION_COOKIE_NAME}=not-a-receipt; "
                f"{auth_module.SALES_XRAY_COMPLETION_COOKIE_NAME}=not-a-receipt"
            ),
        },
    )

    assert missing.status_code == 200
    assert missing.json() == {"matched": False}
    assert duplicated.status_code == 200
    assert duplicated.json() == {"matched": False}


def test_sales_xray_callback_keeps_account_specific_consent_conflicts_generic(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = _sales_staging_settings()
    monkeypatch.setattr(
        auth_module, "AsyncIdentityApplication", _ConsentConflictIdentityApplication
    )
    transaction = AuthTransaction.issue(
        ProviderAuthorizationType.REGISTER,
        surface="sales_xray",
        return_path=f"/auth/complete?flow={uuid4()}",
        consent_version=settings.learner_consent_version,
        age_attested=True,
    )
    encoded = AuthTransactionCodec(settings.oauth_transaction_secret.get_secret_value()).encode(
        transaction
    )
    client = _client(settings=settings, provider=_SuccessfulProvider())
    callback = client.get(
        "/v1/auth/google/callback",
        params={"state": transaction.state, "code": "google-authorization-code"},
        headers={"host": SALES_STAGING_HOST, "cookie": f"{DEPLOYMENT_OAUTH_COOKIE}={encoded}"},
        follow_redirects=False,
    )

    assert callback.status_code == 303
    assert callback.headers["location"] == (
        SALES_STAGING_ORIGIN
        + f"/auth/complete?flow={_completion_flow_id(transaction)}&auth_result=failed"
    )
    assert DEPLOYMENT_SESSION_COOKIE not in callback.cookies
    assert auth_module.SALES_XRAY_COMPLETION_COOKIE_NAME not in callback.cookies


@pytest.mark.parametrize(
    ("audit_required", "provisioning_required"),
    [(True, True), (False, False)],
)
@pytest.mark.parametrize("device", ["Android", "iPhone", "browser"])
def test_email_login_audits_only_full_consent_that_establishes_eligibility(
    monkeypatch: pytest.MonkeyPatch,
    device: str,
    audit_required: bool,
    provisioning_required: bool,
) -> None:
    settings = _sales_staging_settings()
    consented_at = datetime.now(UTC)
    person = SimpleNamespace(
        id=UUID("11111111-1111-4111-8111-111111111111"),
        email="learner@example.test",
        first_name="Learner",
        display_name=None,
        consent_version=settings.learner_consent_version,
        consented_at=consented_at,
        email_verified_at=consented_at,
    )
    verified = SimpleNamespace(
        person=person,
        account_created=provisioning_required,
        learner_provisioning_required=provisioning_required,
        consent_audit_required=audit_required,
        previous_consent_version="older-version" if audit_required else None,
        previous_consented_at=consented_at if audit_required else None,
    )
    appended: list[dict[str, Any]] = []

    phone = device != "browser"
    issued = []

    class _EmailAuditIdentityApplication(_IdentityApplication):
        async def issue_company_session(self, person_id, scope, **kwargs):
            assert phone and person_id == person.id
            assert scope.email == person.email and kwargs["tenant_id"] is None
            issued.append(scope.platform)
            return SimpleNamespace(token=VALID_SESSION_TOKEN, metadata=SimpleNamespace(id=uuid4()))

        async def issue_authenticated_session(self, person_id: UUID, **_kwargs: Any) -> Any:
            assert not phone and person_id == person.id
            return SimpleNamespace(
                token=VALID_SESSION_TOKEN,
                metadata=SimpleNamespace(id=UUID("22222222-2222-4222-8222-222222222222")),
            )

    class _EmailService:
        def __init__(self, *_args: Any, **_kwargs: Any) -> None:
            pass

        async def verify(self, **kwargs: Any) -> Any:
            assert kwargs["required_consent_version"] == settings.learner_consent_version
            return verified

    async def profile(_database: Any, *, person_id: UUID) -> Any:
        assert person_id == person.id
        return SimpleNamespace(profile_complete=False)

    async def append_audit(_repository: Any, **kwargs: Any) -> None:
        appended.append(kwargs)

    monkeypatch.setattr(auth_module, "AsyncIdentityApplication", _EmailAuditIdentityApplication)
    monkeypatch.setattr(auth_module, "EmailLoginCodeService", _EmailService)
    monkeypatch.setattr(auth_module, "get_sales_xray_profile", profile)
    monkeypatch.setattr(auth_module.AuditRepository, "append", append_audit)
    if phone:
        from ac_platform.http import auth_company

        async def no_companies(*args, **kwargs):
            return frozenset()

        async def unexpected(*args, **kwargs):
            pytest.fail("Company entry must not create, join or select a workspace.")

        monkeypatch.setattr(auth_company, "eligible_companies", no_companies)
        monkeypatch.setattr(auth_module, "join_at_sign_in_best_effort", unexpected)
        monkeypatch.setattr(auth_module.AsyncLearnerProvisioningApplication, "ensure", unexpected)
        monkeypatch.setattr(_EmailAuditIdentityApplication, "select_tenant", unexpected)
    response = _client(settings=settings, provider=_SuccessfulProvider()).post(
        "/v1/auth/email-code/verify",
        headers={
            "host": SALES_STAGING_HOST,
            "origin": SALES_STAGING_ORIGIN,
            "user-agent": device + " SalesXrayApp/1 SalesXrayCompany/1" if phone else "Mozilla/5.0",
        },
        json={"email": "learner@example.test", "code": "123456", "surface": "sales_xray"},
    )

    assert response.status_code == 200
    assert issued == (["ios" if device == "iPhone" else "android"] if phone else [])
    assert response.json()["profile_complete"] is False
    if audit_required:
        assert len(appended) == 1
        assert appended[0]["payload"] == {
            "consent_version": settings.learner_consent_version,
            "previous_consent_version": "older-version",
            "previous_consented_at": consented_at.isoformat(),
            "explicit_acceptance": True,
            "age_attestation": "18_plus_learner_declaration",
            "accepted_via": "email_otp",
            "terms_path": "/terms",
            "privacy_path": "/privacy",
        }
        assert appended[0]["now"] == consented_at
    else:
        assert appended == []


@pytest.mark.parametrize(
    ("provider_factory", "expected_result"),
    [
        (_RejectedProvider, "failed"),
        (_UnavailableProvider, "unavailable"),
    ],
)
def test_sales_xray_google_callback_returns_only_bounded_provider_result(
    provider_factory,
    expected_result: str,
) -> None:
    settings = _sales_staging_settings()
    client = _client(settings=settings, provider=provider_factory())
    started, transaction = _sales_start(client)
    encoded = started.cookies[DEPLOYMENT_OAUTH_COOKIE]

    response = client.get(
        "/v1/auth/google/callback",
        params={"state": transaction.state, "code": "google-authorization-code"},
        headers={"host": SALES_STAGING_HOST, "cookie": f"{DEPLOYMENT_OAUTH_COOKIE}={encoded}"},
        follow_redirects=False,
    )

    assert response.status_code == 303
    assert response.headers["location"] == (
        f"{SALES_STAGING_ORIGIN}/auth/complete?flow={_completion_flow_id(transaction)}"
        f"&auth_result={expected_result}"
    )
    assert DEPLOYMENT_SESSION_COOKIE not in response.cookies
    assert any(
        header.lower().startswith(f'{DEPLOYMENT_OAUTH_COOKIE.lower()}=""')
        for header in response.headers.get_list("set-cookie")
    )


def test_sales_xray_duplicate_callback_state_fails_without_clearing_other_tab_cookies() -> None:
    client = _client(settings=_sales_staging_settings(), provider=_SuccessfulProvider())
    started, transaction = _sales_start(client)
    encoded = started.cookies[DEPLOYMENT_OAUTH_COOKIE]

    response = client.get(
        "/v1/auth/google/callback",
        params=[
            ("state", transaction.state),
            ("state", "s" * 43),
            ("code", "google-authorization-code"),
        ],
        headers={"host": SALES_STAGING_HOST, "cookie": f"{DEPLOYMENT_OAUTH_COOKIE}={encoded}"},
        follow_redirects=False,
    )

    assert response.status_code == 303
    assert response.headers["location"] == (
        SALES_STAGING_ORIGIN + "/auth/complete?auth_result=failed"
    )
    assert all(
        not header.lower().startswith(
            (DEPLOYMENT_OAUTH_COOKIE.lower(), "__host-ac_oauth_transaction.")
        )
        for header in response.headers.get_list("set-cookie")
    )


@pytest.mark.parametrize(
    ("host", "origin"),
    [
        (SALES_STAGING_HOST, "https://staging.authorityclosers.com"),
        ("staging.authorityclosers.com", SALES_STAGING_ORIGIN),
        (SALES_STAGING_HOST, "https://unknown.example.test"),
    ],
)
def test_sales_xray_cookie_mutation_rejects_cross_surface_or_unknown_origin(
    host: str,
    origin: str,
) -> None:
    client = _client(settings=_sales_staging_settings())

    response = client.post(
        "/v1/auth/logout",
        headers={"host": host, "origin": origin},
    )

    assert response.status_code == 403
    assert response.json()["code"] == "request_origin_denied"


def test_sales_xray_cookie_mutation_accepts_its_own_origin() -> None:
    client = _client(settings=_sales_staging_settings())

    response = client.post(
        "/v1/auth/logout",
        headers={"host": SALES_STAGING_HOST, "origin": SALES_STAGING_ORIGIN},
    )

    assert response.status_code == 204
    assert f'{DEPLOYMENT_SESSION_COOKIE}=""' in response.headers["set-cookie"]


def test_sales_xray_workspace_uses_configured_host_for_sign_in() -> None:
    response = _workspace_client(_sales_staging_settings()).get(
        "/v1/conversation/workspace",
        headers={"host": SALES_STAGING_HOST},
    )

    assert response.status_code == 200
    assert response.json()["sign_in_url"] == f"{SALES_STAGING_ORIGIN}/login"


def test_workspace_keeps_existing_learner_sign_in_when_sales_host_is_unconfigured() -> None:
    settings = _staging_settings()
    response = _workspace_client(settings).get("/v1/conversation/workspace")

    assert response.status_code == 200
    assert response.json()["sign_in_url"] == (
        "https://staging.authorityclosers.com/login?next=/sales-xray"
    )


STUDIO_ORIGIN = "https://salesxray-dev.authorityclosers.com"


def test_staging_sales_xray_host_accepts_the_owner_ui_studio_origin() -> None:
    client = _client(settings=_sales_staging_settings())

    response = client.post(
        "/v1/auth/logout",
        headers={"host": SALES_STAGING_HOST, "origin": STUDIO_ORIGIN},
    )

    assert response.status_code == 204


@pytest.mark.parametrize(
    "host",
    [
        "staging.authorityclosers.com",
        "admin-staging.authorityclosers.com",
        "api-staging.authorityclosers.com",
    ],
)
def test_studio_origin_is_refused_off_the_sales_xray_host(host: str) -> None:
    with pytest.raises(RequestOriginDenied):
        auth_module.require_safe_origin(
            _request_with_host_and_origin(host=host, origin=STUDIO_ORIGIN),
            _sales_staging_settings(),
        )


def test_production_trusts_no_studio_origin_and_cors_is_unchanged() -> None:
    values = _deployment_values("production")
    values["sales_xray_app_url"] = SALES_PRODUCTION_ORIGIN
    production = Settings(environment="production", _env_file=None, **values)  # type: ignore[arg-type]
    staging = _sales_staging_settings()

    assert production.sales_xray_studio_origin is None
    assert staging.sales_xray_studio_origin == STUDIO_ORIGIN
    assert STUDIO_ORIGIN not in staging.allowed_origins
    with pytest.raises(RequestOriginDenied):
        auth_module.require_safe_origin(
            _request_with_host_and_origin(
                host="salesxray.authorityclosers.com", origin=STUDIO_ORIGIN
            ),
            production,
        )


def test_studio_origin_needs_a_configured_sales_xray_host() -> None:
    values = _deployment_values("staging")
    staging_without_sales = Settings(environment="staging", _env_file=None, **values)  # type: ignore[arg-type]

    assert staging_without_sales.sales_xray_studio_origin is None


def test_same_surface_origin_helper_accepts_sales_xray_and_rejects_learner_bridge() -> None:
    settings = _sales_staging_settings()
    auth_module.require_safe_origin(
        _request_with_host_and_origin(
            host=SALES_STAGING_HOST,
            origin=SALES_STAGING_ORIGIN,
        ),
        settings,
    )

    with pytest.raises(RequestOriginDenied):
        auth_module.require_safe_origin(
            _request_with_host_and_origin(
                host=SALES_STAGING_HOST,
                origin="https://staging.authorityclosers.com",
            ),
            settings,
        )


# --- Sales Xray Android app: Google sign-in in a Custom Tab, handed back once ---------

APP_VERIFIER = "app-verifier-held-only-by-the-sales-xray-app-0123456789"
APP_CHALLENGE = (
    base64.urlsafe_b64encode(hashlib.sha256(APP_VERIFIER.encode("ascii")).digest())
    .rstrip(b"=")
    .decode("ascii")
)
APP_USER_AGENT = "Mozilla/5.0 (Linux; Android 13; wv) Chrome/141 Mobile SalesXrayApp/0.2.9"
APP_PERSON_ID = UUID("11111111-1111-4111-8111-111111111111")
APP_HANDOFF_SESSION_ID = UUID("22222222-2222-4222-8222-222222222222")
APP_NEW_SESSION_ID = UUID("44444444-4444-4444-8444-444444444444")
APP_TENANT_ID = UUID("55555555-5555-4555-8555-555555555555")


class _AppExchangeIdentityApplication(_CallbackIdentityApplication):
    revoked: list[tuple[str, UUID, str | None]] = []
    issued: list[dict[str, object]] = []
    selected: list[tuple[str, UUID]] = []

    @classmethod
    def reset(cls) -> None:
        cls.revoked, cls.issued, cls.selected = [], [], []

    async def resolve_actor(self, token: str) -> ResolvedActorContext:
        if any(token == revoked_token for revoked_token, _, _ in type(self).revoked):
            raise SessionRevokedError("session was revoked")
        return ResolvedActorContext(
            actor=ActorContext(
                person_id=APP_PERSON_ID,
                session_id=APP_HANDOFF_SESSION_ID,
                tenant_id=APP_TENANT_ID,
            ),
            membership_role=None,
            person_revision=1,
            session_revision=1,
        )

    async def revoke_self(
        self, token: str, session_id: UUID, *, reason: str | None = None
    ) -> object:
        type(self).revoked.append((token, session_id, reason))
        return object()

    async def issue_authenticated_session(
        self,
        person_id: UUID,
        *,
        user_agent: str | None = None,
        ip_address: str | None = None,
        auto_select_tenant: bool = True,
    ) -> SimpleNamespace:
        assert auto_select_tenant is not _COMPANIES_ONLY
        type(self).issued.append({"person_id": person_id, "user_agent": user_agent})
        return SimpleNamespace(
            token=SECOND_VALID_SESSION_TOKEN,
            metadata=SimpleNamespace(id=APP_NEW_SESSION_ID),
        )

    async def company_context(
        self, resolved: ResolvedActorContext, *, excluded: set[UUID | None]
    ) -> ResolvedActorContext:
        assert APP_TENANT_ID not in excluded
        return resolved

    async def select_tenant(self, token: str, tenant_id: UUID) -> object:
        type(self).selected.append((token, tenant_id))
        return object()


def _app_start(
    client: TestClient, *, challenge: str = APP_CHALLENGE, platform: str | None = None
) -> tuple[Any, Any]:
    response = client.get(
        "/v1/auth/google/start",
        params={
            "action": "authenticate",
            "surface": "sales_xray",
            "return_path": f"/auth/complete?flow={uuid4()}",
            "app_challenge": challenge,
            **({"company_app": platform} if platform else {}),
        },
        headers={"host": SALES_STAGING_HOST},
        follow_redirects=False,
    )
    settings = _sales_staging_settings()
    transaction = AuthTransactionCodec(settings.oauth_transaction_secret.get_secret_value()).decode(
        response.cookies[DEPLOYMENT_OAUTH_COOKIE]
    )
    return response, transaction


def _app_return_target(body: str) -> str:
    match = re.search(r'content="0;url=([^"]+)"', body)
    assert match is not None
    target = html.unescape(match.group(1))
    assert f'href="{match.group(1)}"' in body
    return target


def _app_code(client: TestClient, platform: str | None = None) -> tuple[str, AuthTransaction]:
    started, transaction = _app_start(client, platform=platform)
    callback = _complete_google_callback(
        client, transaction, started.cookies[DEPLOYMENT_OAUTH_COOKIE]
    )
    fragment = parse_qs(urlsplit(_app_return_target(callback.text)).fragment)
    return fragment["code"][0], transaction


def _exchange(
    client: TestClient,
    body: str,
    *,
    user_agent: str = APP_USER_AGENT,
    fetch_site: str | None = "none",
) -> Any:
    headers = {
        "host": SALES_STAGING_HOST,
        "content-type": "application/x-www-form-urlencoded",
        "user-agent": user_agent,
    }
    if fetch_site is not None:
        headers["sec-fetch-site"] = fetch_site
    return client.post(
        "/v1/auth/google/app-exchange",
        content=body,
        headers=headers,
        follow_redirects=False,
    )


def _session_cookies(response: Any) -> list[str]:
    return [
        value
        for value in response.headers.get_list("set-cookie")
        if value.startswith(f"{DEPLOYMENT_SESSION_COOKIE}=")
    ]


def test_sales_xray_app_start_binds_its_challenge_and_other_surfaces_refuse_it() -> None:
    client = _client(settings=_sales_staging_settings(), provider=_SuccessfulProvider())

    started, transaction = _app_start(client)
    learner = client.get(
        "/v1/auth/google/start",
        params={"action": "authenticate", "app_challenge": APP_CHALLENGE},
        headers={"host": "staging.authorityclosers.com"},
        follow_redirects=False,
    )
    malformed = client.get(
        "/v1/auth/google/start",
        params={
            "action": "authenticate",
            "surface": "sales_xray",
            "return_path": f"/auth/complete?flow={uuid4()}",
            "app_challenge": APP_CHALLENGE[:-1] + "+",
        },
        headers={"host": SALES_STAGING_HOST},
        follow_redirects=False,
    )

    assert started.status_code == 303
    assert transaction.app_challenge == APP_CHALLENGE
    assert learner.status_code == 400
    assert learner.json()["code"] == "invalid_auth_transaction"
    assert DEPLOYMENT_OAUTH_COOKIE not in learner.cookies
    assert malformed.status_code == 422


def test_sales_xray_app_callback_hands_a_sealed_code_to_the_app_not_the_browser(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(auth_module, "AsyncIdentityApplication", _CallbackIdentityApplication)
    settings = _sales_staging_settings()
    client = _client(settings=settings, provider=_SuccessfulProvider())
    started, transaction = _app_start(client)

    callback = _complete_google_callback(
        client, transaction, started.cookies[DEPLOYMENT_OAUTH_COOKIE]
    )

    assert callback.status_code == 200
    assert "location" not in callback.headers
    assert callback.headers["cache-control"] == "no-store"
    assert callback.headers["referrer-policy"] == "no-referrer"
    assert _session_cookies(callback) == []
    assert VALID_SESSION_TOKEN not in callback.text
    target = urlsplit(_app_return_target(callback.text))
    assert f"{target.scheme}:{target.path}" == auth_module.SALES_XRAY_APP_RETURN_URI
    fragment = parse_qs(target.fragment)
    assert set(fragment) == {"code"}
    handoff = SalesXrayAppHandoffCodec(settings.oauth_transaction_secret.get_secret_value()).decode(
        fragment["code"][0]
    )
    assert handoff.session_token == VALID_SESSION_TOKEN
    assert handoff.session_id == APP_HANDOFF_SESSION_ID
    assert handoff.flow_id == _completion_flow_id(transaction)
    assert handoff.app_challenge == APP_CHALLENGE


def test_sales_xray_app_callback_reports_a_cancelled_google_sign_in_to_the_app() -> None:
    client = _client(settings=_sales_staging_settings(), provider=_SuccessfulProvider())
    started, transaction = _app_start(client)

    callback = client.get(
        "/v1/auth/google/callback",
        params={"state": transaction.state, "error": "access_denied"},
        headers={
            "host": SALES_STAGING_HOST,
            "cookie": f"{DEPLOYMENT_OAUTH_COOKIE}={started.cookies[DEPLOYMENT_OAUTH_COOKIE]}",
        },
        follow_redirects=False,
    )

    assert callback.status_code == 200
    fragment = parse_qs(urlsplit(_app_return_target(callback.text)).fragment)
    assert fragment == {
        "result": ["failed"],
        "flow": [str(_completion_flow_id(transaction))],
    }


def test_sales_xray_app_exchange_sets_a_fresh_session_and_revokes_the_sealed_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(auth_module, "AsyncIdentityApplication", _AppExchangeIdentityApplication)
    _AppExchangeIdentityApplication.reset()
    client = _client(settings=_sales_staging_settings(), provider=_SuccessfulProvider())
    code, transaction = _app_code(client)
    flow_id = _completion_flow_id(transaction)

    exchanged = _exchange(client, f"code={code}&verifier={APP_VERIFIER}")
    replayed = _exchange(client, f"code={code}&verifier={APP_VERIFIER}")

    assert exchanged.status_code == 303
    assert exchanged.headers["location"] == (
        f"{SALES_STAGING_ORIGIN}/auth/complete?flow={flow_id}&auth_result=success"
    )
    session_cookie = _session_cookies(exchanged)
    assert len(session_cookie) == 1
    assert session_cookie[0].startswith(
        f"{DEPLOYMENT_SESSION_COOKIE}={SECOND_VALID_SESSION_TOKEN};"
    )
    receipt = exchanged.cookies[auth_module.SALES_XRAY_COMPLETION_COOKIE_NAME]
    assert receipt
    assert _AppExchangeIdentityApplication.revoked == [
        (VALID_SESSION_TOKEN, APP_HANDOFF_SESSION_ID, "Handed to the Sales XRay app")
    ]
    assert _AppExchangeIdentityApplication.issued == [
        {"person_id": APP_PERSON_ID, "user_agent": APP_USER_AGENT}
    ]
    # The apps fresh session gets the browser sessions workspace (the browser
    # session chose its own at the callback).
    assert [
        chosen
        for chosen in _AppExchangeIdentityApplication.selected
        if chosen[0] == SECOND_VALID_SESSION_TOKEN
    ] == [(SECOND_VALID_SESSION_TOKEN, APP_TENANT_ID)]
    # The same code a second time finds its session revoked: it works only once.
    assert replayed.status_code == 303
    assert replayed.headers["location"].endswith(f"flow={flow_id}&auth_result=failed")
    assert _session_cookies(replayed) == []


@pytest.mark.parametrize(
    ("body", "user_agent", "fetch_site"),
    [
        ("code={code}&verifier=" + APP_VERIFIER + "x", APP_USER_AGENT, "none"),
        ("code={code}&verifier=" + APP_VERIFIER, APP_USER_AGENT, "cross-site"),
        ("code={code}&verifier=" + APP_VERIFIER, APP_USER_AGENT, "same-site"),
        ("code={code}&verifier=" + APP_VERIFIER, "Mozilla/5.0 Chrome/141", "none"),
        (
            "code={code}&verifier=" + APP_VERIFIER + "&verifier=" + APP_VERIFIER,
            APP_USER_AGENT,
            None,
        ),
        ("code=not-a-code&verifier=" + APP_VERIFIER, APP_USER_AGENT, "none"),
        ("verifier=" + APP_VERIFIER, APP_USER_AGENT, "none"),
    ],
)
def test_sales_xray_app_exchange_refuses_anything_but_the_app_with_its_verifier(
    monkeypatch: pytest.MonkeyPatch,
    body: str,
    user_agent: str,
    fetch_site: str | None,
) -> None:
    monkeypatch.setattr(auth_module, "AsyncIdentityApplication", _AppExchangeIdentityApplication)
    _AppExchangeIdentityApplication.reset()
    client = _client(settings=_sales_staging_settings(), provider=_SuccessfulProvider())
    code, _transaction = _app_code(client)

    refused = _exchange(
        client, body.format(code=code), user_agent=user_agent, fetch_site=fetch_site
    )

    assert refused.status_code == 303
    assert refused.headers["location"].endswith("auth_result=failed")
    assert _session_cookies(refused) == []
    assert _AppExchangeIdentityApplication.revoked == []
    assert _AppExchangeIdentityApplication.issued == []


def test_sales_xray_app_exchange_is_only_on_the_sales_xray_host() -> None:
    client = _client(settings=_sales_staging_settings(), provider=_SuccessfulProvider())

    response = client.post(
        "/v1/auth/google/app-exchange",
        content=f"code=x&verifier={APP_VERIFIER}",
        headers={
            "host": "staging.authorityclosers.com",
            "content-type": "application/x-www-form-urlencoded",
            "user-agent": APP_USER_AGENT,
        },
        follow_redirects=False,
    )

    assert response.status_code >= 400
    assert _session_cookies(response) == []


# salesxray.in beside the old address (owner, 2 Nov 2026). Both stay signed-in surfaces of
# their own: host-only cookies never cross between them, so each sign-in ends where it began.
SALES_NEW_ORIGIN = "https://app.salesxray.in"


def _sales_production_settings(canonical: str = SALES_PRODUCTION_ORIGIN) -> Settings:
    values = _deployment_values("production")
    values.update(
        {
            "sales_xray_app_url": canonical,
            "learner_consent_version": "production-test-document-v1",
            "public_learner_tenant_id": "22222222-2222-4222-8222-222222222222",
            "operations_tenant_id": "33333333-3333-4333-8333-333333333333",
        }
    )
    return Settings(environment="production", _env_file=None, **values)  # type: ignore[arg-type]


@pytest.mark.parametrize("canonical", [SALES_PRODUCTION_ORIGIN, SALES_NEW_ORIGIN])
@pytest.mark.parametrize("origin", [SALES_PRODUCTION_ORIGIN, SALES_NEW_ORIGIN])
def test_google_sign_in_ends_on_the_sales_xray_address_it_started_on(
    origin: str, canonical: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(auth_module, "AsyncIdentityApplication", _CallbackIdentityApplication)
    provider = _SuccessfulProvider()
    settings = _sales_production_settings(canonical)
    client = _client(settings=settings, provider=provider)
    host = urlsplit(origin).hostname
    started = client.get(
        "/v1/auth/google/start",
        params={
            "action": "authenticate",
            "surface": "sales_xray",
            "return_path": f"/auth/complete?flow={uuid4()}",
        },
        headers={"host": host},
        follow_redirects=False,
    )
    assert started.status_code == 303
    provider_query = parse_qs(urlsplit(started.headers["location"]).query)
    assert provider_query["redirect_uri"] == [f"{origin}/v1/auth/google/callback"]
    encoded = started.cookies[DEPLOYMENT_OAUTH_COOKIE]
    transaction = AuthTransactionCodec(settings.oauth_transaction_secret.get_secret_value()).decode(
        encoded
    )

    callback = client.get(
        "/v1/auth/google/callback",
        params={"state": transaction.state, "code": "google-authorization-code"},
        headers={"host": host, "cookie": f"{DEPLOYMENT_OAUTH_COOKIE}={encoded}"},
        follow_redirects=False,
    )

    assert callback.status_code == 303
    assert callback.headers["location"] == (
        f"{origin}/auth/complete?flow={_completion_flow_id(transaction)}&auth_result=success"
    )
    assert provider.redirect_uris == [f"{origin}/v1/auth/google/callback"]
    session_cookie = next(
        value.lower()
        for value in callback.headers.get_list("set-cookie")
        if value.lower().startswith(f"{DEPLOYMENT_SESSION_COOKIE.lower()}=")
    )
    assert "domain=" not in session_cookie
    for attribute in ("secure", "httponly", "path=/", "samesite=lax"):
        assert attribute in session_cookie


def test_nobody_starts_a_sales_xray_sign_in_on_the_api_only_host() -> None:
    settings = _sales_production_settings()
    client = _client(settings=settings, provider=_RecordingProvider())

    response = client.get(
        "/v1/auth/google/start",
        params={
            "action": "authenticate",
            "surface": "sales_xray",
            "return_path": f"/auth/complete?flow={uuid4()}",
        },
        headers={"host": "api.salesxray.in"},
        follow_redirects=False,
    )

    assert response.status_code == 400
    assert DEPLOYMENT_OAUTH_COOKIE not in response.cookies


class _ConnectIdentityApplication(_CompletionIdentityApplication):
    async def connect_provider_for_session(
        self, token: str, transaction_id: UUID, assertion: Any, *, pkce_verifier: str
    ) -> tuple[SimpleNamespace, bool]:
        del token, transaction_id, assertion, pkce_verifier
        return SimpleNamespace(person_id=UUID("11111111-1111-4111-8111-111111111111")), False


def test_google_photo_is_fetched_when_google_is_added_to_an_account(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Settings -> Connect -> Google (owner, 10 Dec 2026: Google photos were never
    picked up): the photo is copied after the answer, as on a sign-in."""
    monkeypatch.setattr(auth_module, "AsyncIdentityApplication", _ConnectIdentityApplication)
    picture_url = "https://lh3.googleusercontent.com/a/fictional-link=s96-c"
    client = _client(settings=_sales_staging_settings(), provider=_PhotoProvider(picture_url))
    fetched: list[str] = []
    saved: list[str] = []

    async def record_claims(*_args: Any, **_kwargs: Any) -> None:
        return None

    async def needs_fetch(_database: Any, _person_id: UUID, _source_sha256: str) -> bool:
        return True

    async def fetch(url: str) -> bytes:
        fetched.append(url)
        return b"fictional-sanitized-jpeg"

    async def save_photo(
        _database: Any, _person_id: UUID, *, source_sha256: str, **_k: Any
    ) -> bool:
        saved.append(source_sha256)
        return True

    monkeypatch.setattr(auth_module, "record_google_profile_claims", record_claims)
    monkeypatch.setattr(auth_module, "google_profile_photo_needs_fetch", needs_fetch)
    monkeypatch.setattr(auth_module, "fetch_google_profile_photo", fetch)
    monkeypatch.setattr(auth_module, "save_google_profile_photo", save_photo)

    async def fresh(*_args: Any) -> bool:
        return True

    monkeypatch.setattr(auth_module, "session_is_fresh", fresh)
    flow = uuid4()
    started = client.get(
        "/v1/auth/google/start",
        params={
            "action": "link",
            "surface": "sales_xray",
            "return_path": f"/auth/complete?flow={flow}",
        },
        headers={
            "host": SALES_STAGING_HOST,
            "cookie": f"{DEPLOYMENT_SESSION_COOKIE}={VALID_SESSION_TOKEN}",
        },
        follow_redirects=False,
    )
    assert started.status_code == 303, started.headers.get("location")
    assert DEPLOYMENT_OAUTH_COOKIE in started.cookies, started.headers.get("location")
    encoded = started.cookies[DEPLOYMENT_OAUTH_COOKIE]
    transaction = AuthTransactionCodec(
        _sales_staging_settings().oauth_transaction_secret.get_secret_value()
    ).decode(encoded)
    assert transaction.authorization_type is ProviderAuthorizationType.LINK
    callback = client.get(
        "/v1/auth/google/callback",
        params={"state": transaction.state, "code": "google-authorization-code"},
        headers={
            "host": SALES_STAGING_HOST,
            "cookie": (
                f"{DEPLOYMENT_OAUTH_COOKIE}={encoded}; "
                f"{DEPLOYMENT_SESSION_COOKIE}={VALID_SESSION_TOKEN}"
            ),
        },
        follow_redirects=False,
    )
    assert callback.status_code == 303, callback.text
    assert "auth_result=linked" in callback.headers["location"]
    assert fetched == [picture_url]
    assert len(saved) == 1


@pytest.mark.parametrize(("device", "platform"), [("Android", "android"), ("iPhone", "ios")])
@pytest.mark.parametrize("member", [False, True])
def test_company_app_exchange_uses_the_verified_provider_identity_once(
    monkeypatch: pytest.MonkeyPatch, device: str, platform: str, member: bool
) -> None:
    from ac_platform.http import auth_company
    from ac_platform.identity.services import CompanyScope

    observed: list[CompanyScope] = []

    class CompanyIdentity(_AppExchangeIdentityApplication):
        async def issue_company_session(
            self, person_id: UUID, scope: CompanyScope, *, tenant_id: UUID | None, **_kwargs: Any
        ) -> SimpleNamespace:
            assert person_id == APP_PERSON_ID
            assert tenant_id == (APP_TENANT_ID if member else None)
            observed.append(scope)
            return SimpleNamespace(
                token=SECOND_VALID_SESSION_TOKEN, metadata=SimpleNamespace(id=APP_NEW_SESSION_ID)
            )

    async def eligible_companies(
        _db: Any, person_id: UUID, scope: CompanyScope, _settings: Settings
    ) -> frozenset[UUID]:
        assert person_id == APP_PERSON_ID
        assert scope.platform == platform
        assert scope.email and scope.login_id is None
        return frozenset({APP_TENANT_ID}) if member else frozenset()

    async def no_home(*_args: Any, **_kwargs: Any) -> None:
        return None

    async def no_join(*_args: Any, **_kwargs: Any) -> None:
        pytest.fail("A marked phone must not join a company by email.")

    monkeypatch.setattr(auth_module, "join_at_sign_in_best_effort", no_join)
    monkeypatch.setattr(auth_module, "sales_xray_home", no_home)
    monkeypatch.setattr(auth_module, "AsyncIdentityApplication", CompanyIdentity)
    monkeypatch.setattr(auth_company, "eligible_companies", eligible_companies)
    CompanyIdentity.reset()
    settings = _sales_staging_settings()
    settings.sales_xray_companies_only = _COMPANIES_ONLY
    client = _client(settings=settings, provider=_SuccessfulProvider())
    code, transaction = _app_code(client, platform)
    assert transaction.company_platform == platform
    agent = f"{device} SalesXrayApp/3 SalesXrayCompany/1"
    body = f"code={code}&verifier={APP_VERIFIER}"
    first = _exchange(client, body, user_agent=agent)
    assert first.headers["location"].endswith("auth_result=success")
    assert len(_session_cookies(first)) == 1
    again = _exchange(client, body, user_agent=agent)
    assert again.headers["location"].endswith("auth_result=failed")
    assert not _session_cookies(again)
    assert len(observed) == 1
    assert not CompanyIdentity.issued
    assert not CompanyIdentity.selected
