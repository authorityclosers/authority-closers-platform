from __future__ import annotations

import pytest
from pydantic import AnyHttpUrl, ValidationError

from ac_platform.application.settings import Settings


def test_invoice_seller_settings_defaults_and_environment_prefix(monkeypatch):
    monkeypatch.delenv("AC_BILLING_INVOICE_PREFIX", raising=False)
    assert Settings(_env_file=None).billing_invoice_prefix == "EA"
    monkeypatch.setenv("AC_BILLING_INVOICE_PREFIX", "T1")
    settings = Settings(_env_file=None)
    assert (
        settings.billing_seller_legal_name == "Vikriya Solutions LLP (trading as Estate Autopilots)"
    )
    assert settings.billing_invoice_prefix == "T1"
    assert not any(
        (
            settings.billing_seller_gstin,
            settings.billing_seller_registered_address,
            settings.billing_seller_state_code,
            settings.billing_seller_sac,
        )
    )


@pytest.mark.parametrize("prefix", ["", "ABC", "ea", "E/", "E-", " EA", "EA\n"])
def test_invoice_prefix_rejects_values_that_break_the_number_limit(prefix):
    with pytest.raises(ValidationError, match="billing_invoice_prefix"):
        Settings(_env_file=None, billing_invoice_prefix=prefix)


def test_blank_optional_public_learner_tenant_is_unconfigured() -> None:
    settings = Settings(public_learner_tenant_id="", operations_tenant_id="")

    assert settings.public_learner_tenant_id is None
    assert settings.operations_tenant_id is None


def test_sales_xray_upload_budget_is_configurable_and_bounded() -> None:
    settings = Settings(_env_file=None, sales_xray_upload_response_budget_seconds=600)

    assert settings.sales_xray_upload_response_budget_seconds == 600
    for invalid in (89, 3601):
        with pytest.raises(ValidationError, match="AC_SALES_XRAY_UPLOAD_RESPONSE_BUDGET_SECONDS"):
            Settings(_env_file=None, sales_xray_upload_response_budget_seconds=invalid)


def test_public_learner_and_operations_tenants_must_be_distinct() -> None:
    tenant_id = "10000000-0000-4000-8000-000000000001"

    with pytest.raises(ValidationError, match="must identify different tenants"):
        Settings(
            public_learner_tenant_id=tenant_id,
            operations_tenant_id=tenant_id,
        )


def test_public_learner_tenant_requires_an_operations_tenant() -> None:
    with pytest.raises(ValidationError, match="AC_OPERATIONS_TENANT_ID is required"):
        Settings(
            public_learner_tenant_id="10000000-0000-4000-8000-000000000001",
            operations_tenant_id=None,
        )


def _production_values() -> dict[str, str]:
    return {
        "release_id": "1" * 40,
        "database_url": (
            "postgresql+psycopg://ac_runtime:runtime-production-password@postgres/ac_platform"
        ),
        "database_migrator_url": (
            "postgresql+psycopg://ac_migrator:migrator-production-password@postgres/ac_platform"
        ),
        "public_app_url": "https://app.authorityclosers.com",
        "admin_app_url": "https://admin.authorityclosers.com",
        "coach_app_url": "https://coach.authorityclosers.com",
        "api_url": "https://api.authorityclosers.com",
        "internal_api_host": "api.production.ac.internal.invalid",
        "session_cookie_name": "__Host-ac_session",
        "oauth_transaction_cookie_name": "__Host-ac_oauth_transaction",
        "session_token_pepper": "production-session-pepper-that-is-long-enough",
        "oauth_transaction_secret": "production-oauth-secret-that-is-also-long-enough",
        "email_challenge_secret": "production-email-challenge-secret-that-is-long-enough",
        "google_oauth_client_id": "123.apps.googleusercontent.com",
        "google_oauth_client_secret": "production-google-client-secret",
        "trusted_proxy_addresses": "172.18.0.2",
        "operations_tenant_id": "10000000-0000-4000-8000-000000000001",
    }


def _staging_values() -> dict[str, str]:
    values = _production_values()
    values.update(
        {
            "public_app_url": "https://staging.authorityclosers.com",
            "admin_app_url": "https://admin-staging.authorityclosers.com",
            "coach_app_url": "https://coach-staging.authorityclosers.com",
            "api_url": "https://api-staging.authorityclosers.com",
            "internal_api_host": "api.staging.ac.internal.invalid",
        }
    )
    return values


@pytest.mark.parametrize("environment", ["local", "test", "development", "staging"])
def test_fake_billing_accepts_nonproduction_environments(environment: str) -> None:
    from ac_platform.billing.compose import compose_billing

    values = _staging_values() if environment == "staging" else {}
    settings = Settings(
        _env_file=None,
        environment=environment,
        **(
            values
            | {
                "billing_enabled": True,
                "public_learner_tenant_id": "10000000-0000-4000-8000-000000000002",
                "operations_tenant_id": "10000000-0000-4000-8000-000000000001",
                "sales_xray_app_url": "https://salesxray-staging.authorityclosers.com",
                "billing_fake_provider_signing_key": "fictional-test-signing-key",
            }
        ),
    )
    app = compose_billing(settings)
    assert app is not None and app.service.providers.names == ("fake",)
    # A plain-http (local) API URL is unreachable from a browser: the test payment page
    # then lives on the Sales Xray origin, which serves /v1 on dev.
    expected = settings.api_url if environment == "staging" else settings.sales_xray_app_url
    assert app.service.fake_checkout_base_url == str(expected).rstrip("/")


@pytest.mark.parametrize("enabled", [False, True])
def test_production_refuses_fake_signing_key_even_when_billing_disabled(enabled: bool) -> None:
    with pytest.raises(ValidationError, match="fake payment provider is forbidden in production"):
        Settings(
            _env_file=None,
            environment="production",
            **(
                _production_values()
                | {
                    "billing_enabled": enabled,
                    "billing_fake_provider_signing_key": "fictional-test-signing-key",
                }
            ),
        )


_DEPLOYMENT_ORIGINS = {
    "staging": {
        "public_app_url": "https://staging.authorityclosers.com",
        "admin_app_url": "https://admin-staging.authorityclosers.com",
        "coach_app_url": "https://coach-staging.authorityclosers.com",
        "api_url": "https://api-staging.authorityclosers.com",
    },
    "production": {
        "public_app_url": "https://app.authorityclosers.com",
        "admin_app_url": "https://admin.authorityclosers.com",
        "coach_app_url": "https://coach.authorityclosers.com",
        "api_url": "https://api.authorityclosers.com",
    },
}
_DEPLOYMENT_URL_ENV_FIELDS = {
    "public_app_url": "AC_PUBLIC_APP_URL",
    "admin_app_url": "AC_ADMIN_APP_URL",
    "coach_app_url": "AC_COACH_APP_URL",
    "api_url": "AC_API_URL",
}


def _deployment_values(environment: str) -> dict[str, str]:
    return _staging_values() if environment == "staging" else _production_values()


def _invalid_origin_values(origin: str) -> list[tuple[str, str]]:
    return [
        ("trailing-query-delimiter", f"{origin}?"),
        ("trailing-fragment-delimiter", f"{origin}#"),
        ("trailing-colon", f"{origin}:"),
        ("default-port", f"{origin}:443"),
        ("alternate-port", f"{origin}:8443"),
        ("username", origin.replace("https://", "https://user@", 1)),
        ("password", origin.replace("https://", "https://user:password@", 1)),
        ("query", f"{origin}?surface=learner"),
        ("fragment", f"{origin}#home"),
        ("non-root-path", f"{origin}/v1"),
        ("wrong-scheme", origin.replace("https://", "http://", 1)),
        ("wrong-host", origin.replace(".authorityclosers.com", ".example.com")),
        ("leading-whitespace", f" {origin}"),
        ("trailing-whitespace", f"{origin} "),
    ]


@pytest.mark.parametrize(
    "overrides, expected_field",
    [
        ({}, "AC_SESSION_TOKEN_PEPPER"),
        (
            {"session_token_pepper": "production-session-pepper-that-is-long-enough"},
            "AC_OAUTH_TRANSACTION_SECRET",
        ),
        (
            {
                "session_token_pepper": "production-session-pepper-that-is-long-enough",
                "oauth_transaction_secret": "production-oauth-secret-that-is-also-long-enough",
            },
            "AC_EMAIL_CHALLENGE_SECRET",
        ),
    ],
)
def test_production_rejects_local_identity_material(
    overrides: dict[str, str], expected_field: str
) -> None:
    values = {
        **_production_values(),
        "session_token_pepper": "local-session-token-pepper-change-before-production",
        "oauth_transaction_secret": "local-oauth-transaction-secret-change-before-production",
        "email_challenge_secret": "local-email-challenge-secret-change-before-production",
        **overrides,
    }
    with pytest.raises(ValidationError, match=expected_field):
        Settings(environment="production", **values)  # type: ignore[arg-type]


def test_production_accepts_independent_non_default_identity_material() -> None:
    settings = Settings(environment="production", **_production_values())  # type: ignore[arg-type]

    assert settings.secure_cookies is True
    assert settings.session_cookie_name == "__Host-ac_session"
    assert settings.oauth_transaction_cookie_name == "__Host-ac_oauth_transaction"
    assert settings.internal_api_host == "api.production.ac.internal.invalid"
    assert settings.operations_tenant_id is not None
    assert settings.session_token_pepper.get_secret_value() != (
        settings.oauth_transaction_secret.get_secret_value()
    )
    assert (
        len(
            {
                settings.session_token_pepper.get_secret_value(),
                settings.oauth_transaction_secret.get_secret_value(),
                settings.email_challenge_secret.get_secret_value(),
            }
        )
        == 3
    )


def test_production_runtime_does_not_require_migration_credential(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("AC_DATABASE_MIGRATOR_URL", raising=False)
    values = _production_values()
    del values["database_migrator_url"]

    settings = Settings(environment="production", _env_file=None, **values)  # type: ignore[arg-type]

    assert settings.database_migrator_url is None


def test_deployment_requires_an_exact_operations_control_tenant_before_release() -> None:
    values = _production_values()
    del values["operations_tenant_id"]
    values["external_side_effects_hold"] = False

    with pytest.raises(ValidationError, match="AC_OPERATIONS_TENANT_ID"):
        Settings(environment="production", _env_file=None, **values)  # type: ignore[arg-type]


def test_deployment_allows_empty_control_tenant_only_while_side_effects_are_held() -> None:
    values = _production_values()
    del values["operations_tenant_id"]

    settings = Settings(environment="production", _env_file=None, **values)  # type: ignore[arg-type]

    assert settings.external_side_effects_hold is True
    assert settings.operations_tenant_id is None


def test_staging_is_production_shaped_but_uses_isolated_origins() -> None:
    settings = Settings(environment="staging", **_staging_values())  # type: ignore[arg-type]

    assert settings.secure_cookies is True
    assert set(settings.allowed_hosts) == {
        "admin-staging.authorityclosers.com",
        "coach-staging.authorityclosers.com",
        "api.staging.ac.internal.invalid",
        "api-staging.authorityclosers.com",
        "staging.authorityclosers.com",
    }

    invalid = {**_staging_values(), "public_app_url": "https://app.authorityclosers.com"}
    with pytest.raises(ValidationError, match="AC_PUBLIC_APP_URL"):
        Settings(environment="staging", **invalid)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    "environment, field, case, url",
    [
        (environment, field, case, url)
        for environment, origins in _DEPLOYMENT_ORIGINS.items()
        for field, origin in origins.items()
        for case, url in _invalid_origin_values(origin)
    ],
)
def test_deployment_rejects_non_canonical_raw_origins(
    environment: str,
    field: str,
    case: str,
    url: str,
) -> None:
    del case
    values = {**_deployment_values(environment), field: url}

    with pytest.raises(ValidationError, match=_DEPLOYMENT_URL_ENV_FIELDS[field]):
        Settings(
            environment=environment,  # type: ignore[arg-type]
            _env_file=None,
            **values,
        )


@pytest.mark.parametrize(
    "environment, field, origin, raw_suffix",
    [
        (environment, field, origin, raw_suffix)
        for environment, origins in _DEPLOYMENT_ORIGINS.items()
        for field, origin in origins.items()
        for raw_suffix in ("", ":443")
    ],
)
def test_deployment_rejects_preparsed_origins(
    environment: str,
    field: str,
    origin: str,
    raw_suffix: str,
) -> None:
    values: dict[str, object] = _deployment_values(environment)
    values[field] = AnyHttpUrl(f"{origin}{raw_suffix}")

    with pytest.raises(ValidationError, match=_DEPLOYMENT_URL_ENV_FIELDS[field]):
        Settings(
            environment=environment,  # type: ignore[arg-type]
            _env_file=None,
            **values,
        )


@pytest.mark.parametrize("environment", ["staging", "production"])
def test_deployment_accepts_canonical_origins_with_root_slashes(environment: str) -> None:
    values = _deployment_values(environment)
    for field in _DEPLOYMENT_URL_ENV_FIELDS:
        values[field] = f"{values[field]}/"

    settings = Settings(
        environment=environment,  # type: ignore[arg-type]
        _env_file=None,
        **values,
    )

    assert str(settings.public_app_url).endswith("/")
    assert str(settings.admin_app_url).endswith("/")
    assert str(settings.api_url).endswith("/")


@pytest.mark.parametrize(
    ("environment", "invalid_host"),
    [
        ("staging", "api.production.ac.internal.invalid"),
        ("staging", "api-staging.authorityclosers.com"),
        ("staging", " api.staging.ac.internal.invalid"),
        ("production", "api.staging.ac.internal.invalid"),
        ("production", "api.authorityclosers.com"),
        ("production", "api.production.ac.internal.invalid."),
    ],
)
def test_deployment_rejects_noncanonical_internal_api_host(
    environment: str,
    invalid_host: str,
) -> None:
    values = {
        **_deployment_values(environment),
        "internal_api_host": invalid_host,
    }

    with pytest.raises(ValidationError, match="AC_INTERNAL_API_HOST"):
        Settings(
            environment=environment,  # type: ignore[arg-type]
            _env_file=None,
            **values,
        )


@pytest.mark.parametrize(
    ("field", "invalid_name", "expected_error"),
    [
        ("session_cookie_name", "ac_session", "AC_SESSION_COOKIE_NAME"),
        ("session_cookie_name", "__Secure-ac_session", "AC_SESSION_COOKIE_NAME"),
        (
            "oauth_transaction_cookie_name",
            "ac_oauth_transaction",
            "AC_OAUTH_TRANSACTION_COOKIE_NAME",
        ),
        (
            "oauth_transaction_cookie_name",
            "__Host-ac_oauth_transaction ",
            "AC_OAUTH_TRANSACTION_COOKIE_NAME",
        ),
    ],
)
def test_deployment_requires_exact_host_only_cookie_names(
    field: str,
    invalid_name: str,
    expected_error: str,
) -> None:
    values = {**_production_values(), field: invalid_name}

    with pytest.raises(ValidationError, match=expected_error):
        Settings(environment="production", _env_file=None, **values)  # type: ignore[arg-type]


def test_test_environment_keeps_developer_cookie_names() -> None:
    settings = Settings(environment="test", _env_file=None)

    assert settings.session_cookie_name == "ac_session"
    assert settings.oauth_transaction_cookie_name == "ac_oauth_transaction"
    assert settings.secure_cookies is False


@pytest.mark.parametrize(
    "overrides",
    [
        {"google_oauth_client_id": "   ", "google_oauth_client_secret": "   "},
        {},
    ],
)
def test_deployment_requires_a_non_empty_google_oauth_pair(
    overrides: dict[str, str],
) -> None:
    values = {**_production_values(), **overrides}
    if not overrides:
        values.pop("google_oauth_client_id")
        values.pop("google_oauth_client_secret")

    with pytest.raises(ValidationError, match="AC_GOOGLE_OAUTH_CLIENT_ID"):
        Settings(environment="production", _env_file=None, **values)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    "field, invalid_value, expected_error",
    [
        ("release_id", "local-unreleased", "AC_RELEASE_ID"),
        (
            "database_url",
            "postgresql+psycopg://ac_runtime:local-runtime-only@localhost/ac_platform",
            "AC_DATABASE_URL",
        ),
        (
            "database_migrator_url",
            "postgresql+psycopg://ac_runtime:runtime-production-password@postgres/ac_platform",
            "AC_DATABASE_MIGRATOR_URL",
        ),
        ("public_app_url", "http://localhost:3000", "AC_PUBLIC_APP_URL"),
    ],
)
def test_production_rejects_local_release_database_and_origins(
    field: str, invalid_value: str, expected_error: str
) -> None:
    values = {**_production_values(), field: invalid_value}

    with pytest.raises(ValidationError, match=expected_error):
        Settings(environment="production", **values)  # type: ignore[arg-type]


def test_production_rejects_reused_identity_secret() -> None:
    values = _production_values()
    values["oauth_transaction_secret"] = values["session_token_pepper"]

    with pytest.raises(ValidationError, match="must be independent"):
        Settings(environment="production", **values)  # type: ignore[arg-type]


def test_production_rejects_email_challenge_secret_reused_as_session_pepper() -> None:
    values = _production_values()
    values["email_challenge_secret"] = values["session_token_pepper"]

    with pytest.raises(ValidationError, match="must be independent"):
        Settings(environment="production", **values)  # type: ignore[arg-type]


def test_google_oauth_credentials_are_all_or_nothing() -> None:
    with pytest.raises(ValidationError, match="must be set together"):
        Settings(
            environment="test",
            google_oauth_client_id="123.apps.googleusercontent.com",
        )


def test_google_oauth_web_client_pair_enables_provider_composition() -> None:
    settings = Settings(
        environment="test",
        google_oauth_client_id="123.apps.googleusercontent.com",
        google_oauth_client_secret="test-google-client-secret",  # noqa: S106
    )

    assert settings.google_oauth_configured is True


def test_resend_provider_requires_secret_and_sender_as_one_fail_closed_pair() -> None:
    with pytest.raises(ValidationError, match="AC_RESEND_API_KEY"):
        Settings(environment="test", email_provider="resend")
    with pytest.raises(ValidationError, match="AC_RESEND_FROM"):
        Settings(
            environment="test",
            email_provider="resend",
            resend_api_key="re_test_only_key",  # noqa: S106
        )

    settings = Settings(
        environment="test",
        email_provider="resend",
        resend_api_key="re_test_only_key",  # noqa: S106
        resend_from="Authority Closers <learn@authorityclosers.test>",
    )

    assert settings.resend_api_key is not None
    assert settings.resend_api_key.get_secret_value() == "re_test_only_key"


@pytest.mark.parametrize("environment", ["test", "development"])
def test_blank_google_oauth_values_remain_unconfigured(environment: str) -> None:
    settings = Settings(
        environment=environment,  # type: ignore[arg-type]
        google_oauth_client_id="   ",
        google_oauth_client_secret="   ",  # noqa: S106
    )

    assert settings.google_oauth_configured is False


def test_deployment_requires_exact_trusted_proxy_addresses() -> None:
    values = _production_values()
    values["trusted_proxy_addresses"] = ""
    with pytest.raises(ValidationError, match="AC_TRUSTED_PROXY_ADDRESSES"):
        Settings(environment="production", **values)  # type: ignore[arg-type]

    values["trusted_proxy_addresses"] = "172.18.0.0/16"
    with pytest.raises(ValidationError, match="comma-separated exact IPs"):
        Settings(environment="production", **values)  # type: ignore[arg-type]

    values["trusted_proxy_addresses"] = "9.9.9.9"
    with pytest.raises(ValidationError, match="private or loopback"):
        Settings(environment="production", **values)  # type: ignore[arg-type]


def test_trusted_proxy_addresses_are_normalized_and_deduplicated() -> None:
    values = _production_values()
    values["trusted_proxy_addresses"] = "172.18.0.2, 2001:db8::2,172.18.0.2"

    settings = Settings(environment="production", **values)  # type: ignore[arg-type]

    assert {str(value) for value in settings.rate_limit_trusted_proxy_addresses} == {
        "172.18.0.2",
        "2001:db8::2",
    }


# The customer domain (owner, 2 Nov 2026): salesxray.in beside the old address, which stays.
OLD_SALES_XRAY = "https://salesxray.authorityclosers.com"
NEW_SALES_XRAY = "https://app.salesxray.in"


def _production_sales_xray(origin: str) -> Settings:
    values = {**_production_values(), "sales_xray_app_url": origin}
    return Settings(environment="production", _env_file=None, **values)  # type: ignore[arg-type]


def test_production_sales_xray_answers_on_both_addresses_and_its_api_host() -> None:
    settings = _production_sales_xray(OLD_SALES_XRAY)

    assert settings.sales_xray_app_origins == {
        "salesxray.authorityclosers.com": OLD_SALES_XRAY,
        "app.salesxray.in": NEW_SALES_XRAY,
    }
    assert settings.sales_xray_hosts == {
        "salesxray.authorityclosers.com",
        "app.salesxray.in",
        "api.salesxray.in",
        "mcp.salesxray.in",
    }
    assert {"app.salesxray.in", "api.salesxray.in", "mcp.salesxray.in"} <= set(
        settings.allowed_hosts
    )
    assert "salesxray.in" not in settings.allowed_hosts
    assert {OLD_SALES_XRAY, NEW_SALES_XRAY} <= set(settings.allowed_origins)
    assert "https://api.salesxray.in" not in settings.allowed_origins
    assert "https://mcp.salesxray.in" not in settings.allowed_origins
    for host in settings.sales_xray_hosts:
        assert settings.is_sales_xray_host(host)
    for host in (None, "salesxray.in", "app.salesxray.in.example.com", "api.authorityclosers.com"):
        assert not settings.is_sales_xray_host(host)


def test_a_person_is_sent_back_to_the_address_they_are_on() -> None:
    settings = _production_sales_xray(OLD_SALES_XRAY)

    assert settings.sales_xray_origin_for("app.salesxray.in") == NEW_SALES_XRAY
    assert settings.sales_xray_origin_for("salesxray.authorityclosers.com") == OLD_SALES_XRAY
    # Nobody signs in on the API or MCP host: their family's app. Elsewhere: the canonical.
    assert settings.sales_xray_origin_for("api.salesxray.in") == NEW_SALES_XRAY
    assert settings.sales_xray_origin_for("mcp.salesxray.in") == NEW_SALES_XRAY
    assert settings.sales_xray_origin_for("evil.example.com") == OLD_SALES_XRAY
    assert settings.sales_xray_origin_for(None) == OLD_SALES_XRAY


def test_each_address_family_names_its_own_api_and_mcp_hosts() -> None:
    settings = _production_sales_xray(OLD_SALES_XRAY)

    for host in ("app.salesxray.in", "api.salesxray.in", "mcp.salesxray.in"):
        assert settings.sales_xray_origin_for(host, "api") == "https://api.salesxray.in"
        assert settings.sales_xray_origin_for(host, "mcp") == "https://mcp.salesxray.in"
        assert settings.sales_xray_host_origin(host) == f"https://{host}"
    # The old address serves its API and MCP itself, for the keys, connectors and website
    # lines already using it.
    for role in ("app", "api", "mcp"):
        assert settings.sales_xray_origin_for("salesxray.authorityclosers.com", role) == (
            OLD_SALES_XRAY
        )
        assert settings.sales_xray_origin_for(None, role) == OLD_SALES_XRAY
    assert settings.sales_xray_host_origin("salesxray.authorityclosers.com") == OLD_SALES_XRAY
    assert settings.sales_xray_host_origin("evil.example.com") == OLD_SALES_XRAY


def test_production_may_make_the_new_address_canonical_and_keep_the_old_one() -> None:
    settings = _production_sales_xray(f"{NEW_SALES_XRAY}/")

    assert list(settings.sales_xray_app_origins.values()) == [NEW_SALES_XRAY, OLD_SALES_XRAY]
    assert settings.sales_xray_origin_for(None) == NEW_SALES_XRAY
    assert settings.sales_xray_origin_for(None, "api") == "https://api.salesxray.in"
    assert settings.sales_xray_origin_for("salesxray.authorityclosers.com") == OLD_SALES_XRAY
    assert settings.is_sales_xray_host("api.salesxray.in")


@pytest.mark.parametrize(
    "origin",
    [
        "https://salesxray.in",
        "https://api.salesxray.in",
        "https://mcp.salesxray.in",
        "https://www.salesxray.in",
        "https://app.salesxray.com",
        "http://app.salesxray.in",
        "https://app.salesxray.in:8443",
    ],
)
def test_production_sales_xray_url_is_only_one_of_its_known_addresses(origin: str) -> None:
    with pytest.raises(ValidationError, match="AC_SALES_XRAY_APP_URL"):
        _production_sales_xray(origin)


def test_staging_keeps_only_its_own_sales_xray_address() -> None:
    values = {**_staging_values(), "sales_xray_app_url": NEW_SALES_XRAY}
    with pytest.raises(ValidationError, match="AC_SALES_XRAY_APP_URL"):
        Settings(environment="staging", _env_file=None, **values)  # type: ignore[arg-type]

    values["sales_xray_app_url"] = "https://salesxray-staging.authorityclosers.com"
    settings = Settings(environment="staging", _env_file=None, **values)  # type: ignore[arg-type]
    assert settings.sales_xray_hosts == {
        "salesxray-staging.authorityclosers.com",
        "app-staging.salesxray.in",
    }
    assert settings.sales_xray_origin_for("app.salesxray.in") == values["sales_xray_app_url"]


def test_local_sales_xray_has_no_other_addresses() -> None:
    settings = Settings(_env_file=None, sales_xray_app_url="http://127.0.0.1:3016")

    assert settings.sales_xray_hosts == {"127.0.0.1"}
    assert settings.sales_xray_origin_for("app.salesxray.in") == "http://127.0.0.1:3016"
    assert Settings(_env_file=None).sales_xray_hosts == frozenset()
    assert Settings(_env_file=None).sales_xray_origin_for("app.salesxray.in") is None


def test_trial_switch_instant_blank_is_none_and_v2_in_production_needs_one() -> None:
    """The free month (owner, 22 Nov 2026: "1 month + 3 hours"). The release compose passes
    the switch key through empty when a profile names none; production's v2 needs the
    instant, or everyone who started under v1 over a month ago would lose access at once."""
    blank = Settings(_env_file=None, sales_xray_trial_policy_switch_at="")  # type: ignore[arg-type]
    assert blank.sales_xray_trial_policy == "v1"
    assert blank.sales_xray_trial_policy_switch_at is None
    # Development and tests may run v2 without one.
    assert Settings(_env_file=None, sales_xray_trial_policy="v2").sales_xray_trial_policy == "v2"
    with pytest.raises(ValidationError, match="requires AC_SALES_XRAY_TRIAL_POLICY_SWITCH_AT"):
        Settings(
            _env_file=None,
            environment="production",
            sales_xray_trial_policy="v2",
            **_production_values(),  # type: ignore[arg-type]
        )
    switched = Settings(
        _env_file=None,
        environment="production",
        sales_xray_trial_policy="v2",
        sales_xray_trial_policy_switch_at="2026-11-25T06:30:00+00:00",  # type: ignore[arg-type]
        **_production_values(),  # type: ignore[arg-type]
    )
    assert switched.sales_xray_trial_policy_switch_at is not None
    assert switched.sales_xray_trial_policy_switch_at.isoformat() == "2026-11-25T06:30:00+00:00"


def test_trial_15_days_instant_is_optional_and_needs_v2_and_an_offset() -> None:
    """Owner, 25 Nov 2026: "fifteen days or three hours, no card, whichever ends". New
    trials are 15 days from this instant on; it means nothing without v2."""
    blank = Settings(_env_file=None, sales_xray_trial_15_days_from="")  # type: ignore[arg-type]
    assert blank.sales_xray_trial_15_days_from is None
    with pytest.raises(ValidationError, match="TRIAL_15_DAYS_FROM requires trial policy v2"):
        Settings(_env_file=None, sales_xray_trial_15_days_from="2026-11-26T06:30:00+00:00")  # type: ignore[arg-type]
    with pytest.raises(ValidationError, match="TRIAL_15_DAYS_FROM must carry a UTC offset"):
        Settings(
            _env_file=None,
            sales_xray_trial_policy="v2",
            sales_xray_trial_15_days_from="2026-11-26T06:30:00",  # type: ignore[arg-type]
        )
    fifteen = Settings(
        _env_file=None,
        environment="production",
        sales_xray_trial_policy="v2",
        sales_xray_trial_policy_switch_at="2026-11-23T06:00:00+00:00",  # type: ignore[arg-type]
        sales_xray_trial_15_days_from="2026-11-26T06:30:00+00:00",  # type: ignore[arg-type]
        **_production_values(),  # type: ignore[arg-type]
    )
    assert fifteen.sales_xray_trial_15_days_from is not None
    assert fifteen.sales_xray_trial_15_days_from.isoformat() == "2026-11-26T06:30:00+00:00"


@pytest.mark.parametrize("environment", ["staging", "production"])
def test_released_sales_xray_profile_emits_only_the_canonical_family(environment: str) -> None:
    from pathlib import Path

    root = Path(__file__).resolve().parents[3]
    profile = root / f"infra/application/environments/{environment}.env"
    origin = next(
        line.split("=", 1)[1]
        for line in profile.read_text().splitlines()
        if line.startswith("AC_SALES_XRAY_APP_URL=")
    )
    suffix = "-staging" if environment == "staging" else ""
    assert origin == f"https://app{suffix}.salesxray.in"
    values = {**_deployment_values(environment), "sales_xray_app_url": origin}
    settings = Settings(environment=environment, _env_file=None, **values)
    assert settings.sales_xray_origin_for(None) == origin
    assert settings.sales_xray_app_origins[f"app{suffix}.salesxray.in"] == origin
    assert origin in settings.allowed_origins
    assert settings.is_sales_xray_host(f"salesxray{suffix}.authorityclosers.com")
    assert not settings.is_sales_xray_host("app.salesxray.in.evil.example")
    assert not settings.is_sales_xray_host(
        "app.salesxray.in" if suffix else "app-staging.salesxray.in"
    )
