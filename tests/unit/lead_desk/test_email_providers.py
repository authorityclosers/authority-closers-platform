from __future__ import annotations

import base64
import hashlib
import json
from dataclasses import replace
from datetime import UTC, datetime
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import httpx
import pytest

from ac_platform.lead_desk.email.content import Outgoing, render
from ac_platform.lead_desk.email.providers import (
    GMAIL,
    GRAPH,
    MAX_RESPONSE_BYTES,
    MICROSOFT_EXCHANGE,
    SCOPES,
    App,
    BulkApp,
    DeliveryUncertain,
    Mailbox,
    Provider,
    ProviderError,
    app,
    authorization,
    authorize_url,
    bulk_app,
    callback_url,
    seal,
    send_bulk,
    unseal,
)
from ac_platform.lead_desk.email.threading import KnownSend, Reply, match


def _cfg(provider: Provider = "microsoft") -> App:
    return App(provider, "fictional-client", "fictional-client-secret", b"x" * 32)


def _mail(sender: str = "sender@example.com") -> Outgoing:
    return Outgoing(uuid4(), sender, "lead@example.com", render("Hello", "<p>Welcome</p>", {}))


def test_configuration_requires_keys_and_gmail_review_without_exposing_values() -> None:
    env = {
        "AC_EMAIL_MICROSOFT_CLIENT_ID": "fictional-client",
        "AC_EMAIL_MICROSOFT_CLIENT_SECRET": "fictional-client-secret",
        "AC_LEAD_DESK_TOKEN_KEY": base64.urlsafe_b64encode(b"x" * 32).decode(),
    }
    cfg = app("microsoft", env)
    assert (
        cfg is not None
        and "fictional-client-secret" not in repr(cfg)
        and "xxxxxxxx" not in repr(cfg)
    )
    for key in env:
        assert app("microsoft", {k: v for k, v in env.items() if k != key}) is None
    assert app("microsoft", {**env, "AC_LEAD_DESK_TOKEN_KEY": "not-valid"}) is None
    env.update(
        AC_EMAIL_GOOGLE_CLIENT_ID="fictional-google",
        AC_EMAIL_GOOGLE_CLIENT_SECRET=str(uuid4()),
    )
    assert app("google", env) is None
    assert app("google", {**env, "AC_EMAIL_GOOGLE_REVIEWED": "1"}) is not None


@pytest.mark.parametrize("provider", ["microsoft", "google"])
def test_oauth_uses_opaque_random_state_and_pkce(provider: Provider) -> None:
    cfg = _cfg(provider)
    auth = authorization()
    other = authorization()
    redirect = callback_url("https://app.salesxray.in", provider)
    parsed = urlsplit(authorize_url(cfg, redirect, auth))
    values = parse_qs(parsed.query)
    assert parsed.scheme == "https" and parsed.hostname in {
        "accounts.google.com",
        "login.microsoftonline.com",
    }
    assert values["state"] == [auth.state]
    assert values["code_challenge_method"] == ["S256"]
    assert values["code_challenge"] == [
        base64.urlsafe_b64encode(hashlib.sha256(auth.verifier.encode()).digest())
        .decode()
        .rstrip("=")
    ]
    assert values["redirect_uri"] == [redirect]
    assert "client_secret" not in values and auth.verifier not in parsed.query
    assert auth.state != other.state and auth.verifier != other.verifier
    assert auth.state not in repr(auth) and auth.verifier not in repr(auth)
    assert auth.digest == hashlib.sha256(auth.state.encode()).hexdigest()


@pytest.mark.parametrize(
    "origin",
    [
        "http://app.salesxray.in",
        "https://app.salesxray.in/?redirect=evil",
        "https://user:pass@app.salesxray.in",
        "https://app.salesxray.in/#evil",
        "https://app.salesxray.in/path",
        "https://[broken",
        "https://app.salesxray.in:bad",
        "https://app.salesxray.in:444",
    ],
)
def test_callback_is_a_fixed_https_origin_not_an_open_redirect(origin: str) -> None:
    with pytest.raises(ProviderError):
        callback_url(origin, "microsoft")


def test_code_exchange_refuses_different_callback_path() -> None:
    with pytest.raises(ProviderError):
        authorize_url(_cfg(), "https://app.salesxray.in/other", authorization())


def test_tokens_cannot_be_moved_between_tenant_person_provider_or_kind() -> None:
    cfg, tenant, person = _cfg(), uuid4(), uuid4()
    box = seal(cfg, "fictional-refresh", tenant_id=tenant, person_id=person, kind="refresh")
    assert "fictional-refresh" not in box
    assert box != seal(cfg, "fictional-refresh", tenant_id=tenant, person_id=person, kind="refresh")
    assert (
        unseal(cfg, box, tenant_id=tenant, person_id=person, kind="refresh") == "fictional-refresh"
    )
    for other_cfg, other_tenant, other_person, kind in [
        (cfg, uuid4(), person, "refresh"),
        (cfg, tenant, uuid4(), "refresh"),
        (replace(cfg, provider="google"), tenant, person, "refresh"),
        (cfg, tenant, person, "access"),
        (replace(cfg, token_key=b"y" * 32), tenant, person, "refresh"),
    ]:
        with pytest.raises(ProviderError, match="Connect this mailbox again"):
            unseal(other_cfg, box, tenant_id=other_tenant, person_id=other_person, kind=kind)
    with pytest.raises(ProviderError):
        unseal(cfg, box[:12], tenant_id=tenant, person_id=person, kind="refresh")


async def test_token_exchange_and_rotation_validate_actual_grants() -> None:
    requests = []

    def endpoint(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(
            200,
            json={
                "access_token": "fictional-access",
                "refresh_token": "fictional-rotated",
                "expires_in": 3600,
                "token_type": "Bearer",
                "scope": SCOPES["microsoft"],
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(endpoint)) as client:
        mailbox = Mailbox(_cfg(), client)
        auth = authorization()
        tokens = await mailbox.exchange(
            code="fictional-code",
            redirect_uri=callback_url("https://app.salesxray.in", "microsoft"),
            verifier=auth.verifier,
        )
        rotated = await mailbox.refresh("fictional-refresh")
    assert tokens.refresh == rotated.refresh == "fictional-rotated"
    assert "fictional-access" not in repr(tokens) and "fictional-rotated" not in repr(tokens)
    assert str(requests[0].url) == MICROSOFT_EXCHANGE
    posted = parse_qs(requests[0].content.decode())
    assert posted["code_verifier"] == [auth.verifier]
    assert parse_qs(requests[1].content.decode())["grant_type"] == ["refresh_token"]


async def test_first_connection_requires_a_refresh_token() -> None:
    payload = {
        "access_token": "fictional-access",
        "expires_in": 3600,
        "token_type": "Bearer",
        "scope": SCOPES["microsoft"],
    }
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _: httpx.Response(200, json=payload))
    ) as client:
        mailbox = Mailbox(_cfg(), client)
        with pytest.raises(ProviderError, match="Connect this mailbox again"):
            await mailbox.exchange(
                code="fictional-code",
                redirect_uri=callback_url("https://app.salesxray.in", "microsoft"),
                verifier=authorization().verifier,
            )
        # A refresh response may legitimately omit a new refresh token. The
        # eventual persistence service must preserve the previous sealed token.
        assert (await mailbox.refresh("fictional-refresh")).refresh is None


@pytest.mark.parametrize(
    "changes",
    [
        {"scope": "User.Read"},
        {"token_type": "Basic"},
        {"expires_in": True},
        {"expires_in": -1},
        {"expires_in": "3600"},
        {"access_token": ""},
        {"refresh_token": {}},
        {"scope": None},
    ],
)
async def test_incomplete_or_malformed_grants_never_connect(changes: dict[str, object]) -> None:
    payload = {
        "access_token": "fictional-access",
        "refresh_token": "fictional-refresh",
        "expires_in": 3600,
        "token_type": "Bearer",
        "scope": SCOPES["microsoft"],
        **changes,
    }
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _: httpx.Response(200, json=payload))
    ) as client:
        with pytest.raises(ProviderError, match="Connect this mailbox again"):
            await Mailbox(_cfg(), client).refresh("fictional-refresh")


@pytest.mark.parametrize(
    "provider,email_field", [("microsoft", "mail"), ("google", "emailAddress")]
)
async def test_mailbox_identity_comes_from_authenticated_provider(
    provider: Provider, email_field: str
) -> None:
    def endpoint(request: httpx.Request) -> httpx.Response:
        assert request.headers["authorization"] == "Bearer fictional-access"
        return httpx.Response(200, json={email_field: "Mailbox@EXAMPLE.COM"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(endpoint)) as client:
        assert (
            await Mailbox(_cfg(provider), client).identity("fictional-access")
            == "Mailbox@example.com"
        )


async def test_graph_mime_send_reports_acceptance_without_inventing_provider_id() -> None:
    requests = []
    email = _mail()

    def endpoint(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        assert request.url == GRAPH + "/me/sendMail"
        assert request.headers["content-type"] == "text/plain"
        assert email.internet_message_id.encode() in base64.b64decode(request.content)
        return httpx.Response(202)

    async with httpx.AsyncClient(transport=httpx.MockTransport(endpoint)) as client:
        receipt = await Mailbox(_cfg(), client).send(
            "fictional-access", email, at=datetime.now(UTC)
        )
    assert receipt.status == "accepted" and receipt.provider_id is None
    assert len(requests) == 1


async def test_gmail_send_returns_actual_provider_thread_without_following_urls() -> None:
    email = _mail()

    def endpoint(request: httpx.Request) -> httpx.Response:
        assert request.url == GMAIL + "/messages/send"
        raw = json.loads(request.content)["raw"]
        assert email.internet_message_id.encode() in base64.urlsafe_b64decode(
            raw + "=" * (-len(raw) % 4)
        )
        return httpx.Response(200, json={"id": "fictional-message", "threadId": "fictional-thread"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(endpoint)) as client:
        receipt = await Mailbox(_cfg("google"), client).send(
            "fictional-access", email, at=datetime.now(UTC)
        )
    assert receipt.thread_id == "fictional-thread" and receipt.status == "accepted"


@pytest.mark.parametrize(
    "status,code,retryable",
    [
        (401, "reconnect", False),
        (403, "reconnect", False),
        (429, "throttled", True),
        (400, "rejected", False),
        (302, "rejected", False),
        (500, "uncertain", False),
        (503, "uncertain", False),
        (408, "uncertain", False),
        (204, "uncertain", False),
    ],
)
async def test_provider_errors_are_safe_and_never_retry_sends(
    status: int, code: str, retryable: bool
) -> None:
    count = 0

    def endpoint(_: httpx.Request) -> httpx.Response:
        nonlocal count
        count += 1
        return httpx.Response(
            status,
            json={"error": "fictional-secret-must-not-escape"},
            headers={"Location": "https://untrusted.example"},
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(endpoint)) as client:
        with pytest.raises(ProviderError) as caught:
            await Mailbox(_cfg(), client).send("fictional-access", _mail(), at=datetime.now(UTC))
    assert caught.value.code == code and caught.value.retryable == retryable
    assert "fictional-secret" not in str(caught.value) and count == 1


async def test_network_loss_after_send_is_uncertain_and_has_no_automatic_retry() -> None:
    count = 0

    def endpoint(request: httpx.Request) -> httpx.Response:
        nonlocal count
        count += 1
        raise httpx.ReadTimeout("fictional-secret-and-recipient", request=request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(endpoint)) as client:
        with pytest.raises(DeliveryUncertain) as caught:
            await Mailbox(_cfg(), client).send("fictional-access", _mail(), at=datetime.now(UTC))
    assert count == 1 and "fictional-secret" not in str(caught.value)


@pytest.mark.parametrize(
    "body", [b"not json", b"[]", b'{"id":"missing-thread"}', b"x" * (MAX_RESPONSE_BYTES + 1)]
)
async def test_malformed_success_after_gmail_send_requires_reconciliation(body: bytes) -> None:
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _: httpx.Response(200, content=body))
    ) as client:
        with pytest.raises(DeliveryUncertain):
            await Mailbox(_cfg("google"), client).send(
                "fictional-access", _mail(), at=datetime.now(UTC)
            )


def test_bulk_config_never_reuses_transactional_from_identity() -> None:
    env = {
        "AC_RESEND_API_KEY": "fictional-resend",
        "AC_EMAIL_BULK_FROM": "sales@mail.salesxray.in",
        "AC_EMAIL_BULK_DOMAIN_VERIFIED": "1",
        "AC_EMAIL_BULK_ENABLED": "1",
        "AC_EMAIL_RESEND_WEBHOOK_SECRET": "whsec_" + base64.b64encode(b"s" * 32).decode(),
        "AC_EMAIL_RESEND_WEBHOOK_EVENTS": "email.bounced,email.complained",
        "AC_EMAIL_RESEND_WEBHOOK_SETUP_EVIDENCE": "fictional-setup-review",
    }
    cfg = bulk_app(env)
    assert cfg is not None and "fictional-resend" not in repr(cfg)
    for key in env:
        assert bulk_app({k: v for k, v in env.items() if k != key}) is None
    assert bulk_app({**env, "AC_EMAIL_BULK_FROM": "sales@updates.authorityclosers.com"}) is None


@pytest.mark.parametrize(
    "host",
    [
        "app.salesxray.in",
        "salesxray.authorityclosers.com",
        "app-staging.salesxray.in",
        "salesxray-staging.authorityclosers.com",
    ],
)
async def test_resend_sends_one_recipient_with_scoped_idempotency_and_one_click_opt_out(
    host: str,
) -> None:
    email, tenant = _mail("sales@mail.salesxray.in"), uuid4()
    token = "a" * 43
    url = "https://" + host + "/v1/lead-desk/email/unsubscribe/" + token

    def endpoint(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "https://api.resend.com/emails"
        assert request.headers["Idempotency-Key"] == f"crm-email/{tenant}/{email.id}"
        data = json.loads(request.content)
        assert data["to"] == ["lead@example.com"]
        assert data["headers"]["List-Unsubscribe-Post"] == "List-Unsubscribe=One-Click"
        assert url in data["html"] and "<img" not in data["html"]
        assert data["reply_to"] == "reply@example.com"
        return httpx.Response(200, json={"id": "fictional-resend-message"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(endpoint)) as client:
        receipt = await send_bulk(
            BulkApp("fictional-resend", email.sender),
            client,
            email,
            reply_to="reply@example.com",
            unsubscribe_url=url,
            tenant_id=tenant,
        )
    assert receipt.provider_id == "fictional-resend-message" and receipt.status == "accepted"


@pytest.mark.parametrize(
    "url",
    [
        "https://evil.example/v1/lead-desk/email/unsubscribe/" + "a" * 43,
        "https://app.salesxray.in/v1/lead-desk/email/unsubscribe/" + 'a"onclick="x' * 5,
        "http://app.salesxray.in/v1/lead-desk/email/unsubscribe/" + "a" * 43,
        "https://app.salesxray.in:bad/v1/lead-desk/email/unsubscribe/" + "a" * 43,
        "https://app.salesxray.in/v1/lead-desk/email/unsubscribe/short",
    ],
)
async def test_invalid_unsubscribe_capability_cannot_reach_provider(url: str) -> None:
    def endpoint(_: httpx.Request) -> httpx.Response:
        pytest.fail("invalid campaign must not reach a provider")

    async with httpx.AsyncClient(transport=httpx.MockTransport(endpoint)) as client:
        with pytest.raises(ProviderError):
            await send_bulk(
                BulkApp("fictional-resend", "sales@mail.salesxray.in"),
                client,
                _mail("sales@mail.salesxray.in"),
                reply_to="reply@example.com",
                unsubscribe_url=url,
                tenant_id=uuid4(),
            )


def test_reply_matching_requires_verified_lineage_and_refuses_ambiguity() -> None:
    tenant, mailbox, lead = uuid4(), uuid4(), uuid4()
    sent = KnownSend(tenant, mailbox, lead, "lead@example.com", "<our-send@mail.salesxray.in>")
    reply = Reply(
        tenant,
        mailbox,
        "provider-message",
        "lead@example.com",
        in_reply_to=sent.internet_message_id,
    )
    assert match(reply, [sent]) == lead
    assert (
        match(replace(reply, in_reply_to="", references=sent.internet_message_id), [sent]) == lead
    )
    for changed in [
        replace(reply, tenant_id=uuid4()),
        replace(reply, mailbox_id=uuid4()),
        replace(reply, sender="other@example.com"),
        replace(reply, in_reply_to="<unrelated@example.com>"),
        replace(reply, in_reply_to=""),
        replace(reply, in_reply_to=sent.internet_message_id + "\r\nmalicious"),
        replace(reply, provider_id=""),
    ]:
        assert match(changed, [sent]) is None
    assert match(reply, [sent, replace(sent, lead_id=uuid4())]) is None
    assert match(reply, [sent, replace(sent, tenant_id=uuid4(), lead_id=uuid4())]) == lead


@pytest.mark.parametrize("secret", ["", "invalid", "whsec_%%%", "whsec_eA==", "whsec_" + "s" * 600])
def test_bulk_readiness_requires_the_same_valid_key_as_signature_verification(secret: str) -> None:
    env = {
        "AC_RESEND_API_KEY": "fictional-resend",
        "AC_EMAIL_BULK_FROM": "sales@mail.salesxray.in",
        "AC_EMAIL_BULK_DOMAIN_VERIFIED": "1",
        "AC_EMAIL_BULK_ENABLED": "1",
        "AC_EMAIL_RESEND_WEBHOOK_SECRET": secret,
        "AC_EMAIL_RESEND_WEBHOOK_EVENTS": "email.bounced,email.complained",
        "AC_EMAIL_RESEND_WEBHOOK_SETUP_EVIDENCE": "fictional-setup-review",
    }
    assert bulk_app(env) is None
