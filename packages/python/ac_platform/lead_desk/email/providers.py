"""Microsoft Graph first, Gmail second, and a separate Resend marketing stream.

Adapters never retry sends. A lost response is an uncertain delivery, not a
failure a worker can blindly retry. Resend deduplicates for only 24 hours; the
durable dispatcher must fence retries beyond that window. Graph/Gmail do not
offer that guarantee. A 202 is acceptance, never proof of delivery.

OAuth state is opaque. The caller must persist its SHA-256, the PKCE verifier,
tenant/person/session/provider, expiry and consumed status transactionally before
opening the authorization URL; this module does not claim to implement callbacks.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import secrets
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Literal
from urllib.parse import urlencode, urlsplit
from uuid import UUID

import httpx
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from ac_platform.lead_desk.connectors.meta import token_key
from ac_platform.lead_desk.email.content import Outgoing, address, attachment_payload, render

Provider = Literal["microsoft", "google"]
MICROSOFT_AUTH = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize"
MICROSOFT_EXCHANGE = "https://login.microsoftonline.com/common/oauth2/v2.0/token"
GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_EXCHANGE = "https://oauth2.googleapis.com/token"
GRAPH = "https://graph.microsoft.com/v1.0"
GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me"
RESEND = "https://api.resend.com/emails"
SCOPES: dict[Provider, str] = {
    "microsoft": "offline_access User.Read Mail.Read Mail.Send",
    "google": "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly",
}
MAX_RESPONSE_BYTES = 1024 * 1024


class ProviderError(ValueError):
    """A safe provider failure, with no response text, URL, token or recipient."""

    def __init__(self, code: str, *, retryable: bool = False) -> None:
        self.code, self.retryable = code, retryable
        words = {
            "reconnect": "Connect this mailbox again.",
            "throttled": "The email provider is busy. The message has not been accepted.",
            "rejected": "The email provider did not accept this request.",
            "invalid_response": "The email provider returned an unexpected response.",
            "unavailable": "Email is being set up for this provider.",
            "uncertain": "Delivery is unconfirmed. Check the mailbox before sending again.",
            "invalid_state": "Start connecting this mailbox again.",
        }
        super().__init__(words.get(code, "The email provider could not complete this request."))


class DeliveryUncertain(ProviderError):
    def __init__(self) -> None:
        super().__init__("uncertain")


def _b64(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")


def _unb64(value: str) -> bytes:
    return base64.b64decode(value + "=" * (-len(value) % 4), altchars=b"-_", validate=True)


@dataclass(frozen=True, slots=True)
class App:
    provider: Provider
    client_id: str
    client_secret: str = field(repr=False)
    token_key: bytes = field(repr=False)


def app(provider: Provider, env: Mapping[str, str] | None = None) -> App | None:
    env = os.environ if env is None else env
    if provider not in SCOPES:
        return None
    prefix = "AC_EMAIL_MICROSOFT" if provider == "microsoft" else "AC_EMAIL_GOOGLE"
    client, secret = (
        env.get(prefix + "_CLIENT_ID", "").strip(),
        env.get(prefix + "_CLIENT_SECRET", "").strip(),
    )
    key = token_key(env.get("AC_LEAD_DESK_TOKEN_KEY", ""))
    # Restricted read scopes require Google's review. A client id alone must not
    # advertise a production-ready Gmail connection.
    if provider == "google" and env.get("AC_EMAIL_GOOGLE_REVIEWED") != "1":
        return None
    return App(provider, client, secret, key) if client and secret and key else None


def callback_url(origin: str, provider: Provider) -> str:
    try:
        parsed = urlsplit(origin)
        port = parsed.port
    except ValueError:
        raise ProviderError("unavailable") from None
    if (
        provider not in SCOPES
        or parsed.scheme != "https"
        or not parsed.hostname
        or parsed.username
        or parsed.password
        or port not in {None, 443}
        or parsed.query
        or parsed.fragment
        or parsed.path not in {"", "/"}
    ):
        raise ProviderError("unavailable")
    return origin.rstrip("/") + f"/v1/lead-desk/email/oauth/{provider}/callback"


@dataclass(frozen=True, slots=True)
class Authorization:
    state: str = field(repr=False)
    verifier: str = field(repr=False)

    @property
    def digest(self) -> str:
        return hashlib.sha256(self.state.encode("ascii")).hexdigest()


def authorization() -> Authorization:
    return Authorization(secrets.token_urlsafe(32), secrets.token_urlsafe(48))


def authorize_url(cfg: App, redirect_uri: str, auth: Authorization) -> str:
    # Validate against the same canonical callback path used for code exchange.
    parsed = urlsplit(redirect_uri)
    origin = f"{parsed.scheme}://{parsed.netloc}"
    if callback_url(origin, cfg.provider) != redirect_uri:
        raise ProviderError("unavailable")
    if not 43 <= len(auth.verifier) <= 128 or not 43 <= len(auth.state) <= 128:
        raise ProviderError("invalid_state")
    values = {
        "client_id": cfg.client_id,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": SCOPES[cfg.provider],
        "state": auth.state,
        "code_challenge": _b64(hashlib.sha256(auth.verifier.encode("ascii")).digest()),
        "code_challenge_method": "S256",
    }
    if cfg.provider == "google":
        values.update(access_type="offline", prompt="consent")
    else:
        values["response_mode"] = "query"
    return (
        (MICROSOFT_AUTH if cfg.provider == "microsoft" else GOOGLE_AUTH) + "?" + urlencode(values)
    )


def seal(cfg: App, value: str, *, tenant_id: UUID, person_id: UUID, kind: str) -> str:
    if kind not in {"access", "refresh", "pkce"} or not value or len(value) > 32_768:
        raise ProviderError("reconnect")
    nonce = secrets.token_bytes(12)
    bound = f"email:v1:{cfg.provider}:{tenant_id}:{person_id}:{kind}".encode("ascii")
    return _b64(nonce + AESGCM(cfg.token_key).encrypt(nonce, value.encode("utf-8"), bound))


def unseal(cfg: App, box: str, *, tenant_id: UUID, person_id: UUID, kind: str) -> str:
    if kind not in {"access", "refresh", "pkce"} or len(box) > 65_536:
        raise ProviderError("reconnect")
    bound = f"email:v1:{cfg.provider}:{tenant_id}:{person_id}:{kind}".encode("ascii")
    try:
        raw = _unb64(box)
        return AESGCM(cfg.token_key).decrypt(raw[:12], raw[12:], bound).decode("utf-8")
    except Exception:  # noqa: BLE001 - corrupt or moved boxes always require reconnect
        raise ProviderError("reconnect") from None


@dataclass(frozen=True, slots=True)
class Tokens:
    access: str = field(repr=False)
    refresh: str | None = field(repr=False)
    expires_in: int
    scopes: frozenset[str]


@dataclass(frozen=True, slots=True)
class Accepted:
    """Provider acceptance, never an assertion about recipient delivery."""

    provider_id: str | None
    internet_message_id: str
    thread_id: str | None = None
    status: Literal["accepted"] = "accepted"


class Mailbox:
    def __init__(self, cfg: App, client: httpx.AsyncClient) -> None:
        self.cfg, self.client = cfg, client

    async def _request(
        self,
        method: str,
        url: str,
        *,
        sending: bool = False,
        expected_status: int | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        # Fixed URLs only, constructed inside this module. No response-controlled
        # redirect or pagination URL can carry bearer credentials off provider.
        try:
            async with self.client.stream(
                method, url, follow_redirects=False, timeout=30, **kwargs
            ) as response:
                status = response.status_code
                if status in {401, 403}:
                    raise ProviderError("reconnect")
                if status == 429:
                    raise ProviderError("throttled", retryable=True)
                if sending and (status >= 500 or status == 408):
                    raise DeliveryUncertain()
                if not 200 <= status < 300:
                    raise ProviderError("rejected")
                if expected_status is not None and status != expected_status:
                    if sending:
                        raise DeliveryUncertain()
                    raise ProviderError("invalid_response")
                body = bytearray()
                async for chunk in response.aiter_bytes(chunk_size=65_536):
                    if len(body) + len(chunk) > MAX_RESPONSE_BYTES:
                        if sending:
                            raise DeliveryUncertain()
                        raise ProviderError("invalid_response")
                    body.extend(chunk)
                if not body and status in {202, 204}:
                    return {}
                try:
                    result = json.loads(body)
                except (ValueError, UnicodeDecodeError):
                    if sending:
                        raise DeliveryUncertain() from None
                    raise ProviderError("invalid_response") from None
                if not isinstance(result, dict):
                    if sending:
                        raise DeliveryUncertain()
                    raise ProviderError("invalid_response")
                return result
        except (httpx.TransportError, httpx.InvalidURL):
            if sending:
                raise DeliveryUncertain() from None
            raise ProviderError("rejected") from None

    async def exchange(self, *, code: str, redirect_uri: str, verifier: str) -> Tokens:
        parsed = urlsplit(redirect_uri)
        if callback_url(f"{parsed.scheme}://{parsed.netloc}", self.cfg.provider) != redirect_uri:
            raise ProviderError("unavailable")
        if not code or len(code) > 16_384 or not 43 <= len(verifier) <= 128:
            raise ProviderError("invalid_state")
        tokens = await self._tokens(
            {
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": redirect_uri,
                "code_verifier": verifier,
            }
        )
        if tokens.refresh is None:
            raise ProviderError("reconnect")
        return tokens

    async def refresh(self, refresh_token: str) -> Tokens:
        if not refresh_token or len(refresh_token) > 32_768:
            raise ProviderError("reconnect")
        return await self._tokens({"grant_type": "refresh_token", "refresh_token": refresh_token})

    async def _tokens(self, data: dict[str, str]) -> Tokens:
        data = {**data, "client_id": self.cfg.client_id, "client_secret": self.cfg.client_secret}
        result = await self._request(
            "POST",
            MICROSOFT_EXCHANGE if self.cfg.provider == "microsoft" else GOOGLE_EXCHANGE,
            expected_status=200,
            data=data,
        )
        access, refresh, expires = (
            result.get("access_token"),
            result.get("refresh_token"),
            result.get("expires_in"),
        )
        raw_scopes = result.get("scope")
        if (
            not isinstance(access, str)
            or not 1 <= len(access) <= 32_768
            or (
                refresh is not None
                and (not isinstance(refresh, str) or not 1 <= len(refresh) <= 32_768)
            )
            or isinstance(expires, bool)
            or not isinstance(expires, int)
            or not 60 <= expires <= 86_400
            or str(result.get("token_type", "")).casefold() != "bearer"
            or not isinstance(raw_scopes, str)
        ):
            raise ProviderError("reconnect")
        scopes = frozenset(raw_scopes.split())
        required = set(SCOPES[self.cfg.provider].split()) - {"offline_access"}
        if not required.issubset(scopes):
            raise ProviderError("reconnect")
        return Tokens(access, refresh, expires, scopes)

    async def identity(self, access_token: str) -> str:
        url = (
            GRAPH + "/me?$select=mail,userPrincipalName"
            if self.cfg.provider == "microsoft"
            else GMAIL + "/profile"
        )
        result = await self._request(
            "GET", url, expected_status=200, headers={"Authorization": "Bearer " + access_token}
        )
        raw = (
            result.get("mail") or result.get("userPrincipalName")
            if self.cfg.provider == "microsoft"
            else result.get("emailAddress")
        )
        if not isinstance(raw, str):
            raise ProviderError("invalid_response")
        try:
            return address(raw)
        except ValueError:
            raise ProviderError("invalid_response") from None

    async def send(self, access_token: str, email: Outgoing, *, at: datetime) -> Accepted:
        headers = {"Authorization": "Bearer " + access_token}
        mime = email.mime(at=at)
        if self.cfg.provider == "microsoft":
            headers["Content-Type"] = "text/plain"
            await self._request(
                "POST",
                GRAPH + "/me/sendMail",
                sending=True,
                expected_status=202,
                headers=headers,
                content=base64.b64encode(mime),
            )
            return Accepted(None, email.internet_message_id)
        result = await self._request(
            "POST",
            GMAIL + "/messages/send",
            sending=True,
            expected_status=200,
            headers=headers,
            json={"raw": _b64(mime)},
        )
        sid, thread = result.get("id"), result.get("threadId")
        if (
            not isinstance(sid, str)
            or not re.fullmatch(r"[A-Za-z0-9_-]{1,512}", sid)
            or not isinstance(thread, str)
            or not re.fullmatch(r"[A-Za-z0-9_-]{1,512}", thread)
        ):
            raise DeliveryUncertain()
        return Accepted(sid, email.internet_message_id, thread)


@dataclass(frozen=True, slots=True)
class BulkApp:
    api_key: str = field(repr=False)
    sender: str


REQUIRED_WEBHOOK_EVENTS = frozenset({"email.bounced", "email.complained"})


def webhook_key(env: Mapping[str, str] | None = None) -> bytes | None:
    env = os.environ if env is None else env
    secret = env.get("AC_EMAIL_RESEND_WEBHOOK_SECRET", "")
    if not secret.startswith("whsec_") or len(secret) > 512:
        return None
    try:
        key = base64.b64decode(secret[6:], validate=True)
    except ValueError:
        return None
    return key if len(key) >= 16 else None


def bulk_app(env: Mapping[str, str] | None = None) -> BulkApp | None:
    env = os.environ if env is None else env
    key, sender = (
        env.get("AC_RESEND_API_KEY", "").strip(),
        env.get("AC_EMAIL_BULK_FROM", "").strip(),
    )
    try:
        sender = address(sender)
    except ValueError:
        return None
    if (
        not key
        # Default-off pending the shared-account limiter and reviewed plan limits.
        # This flag is an activation boundary, never a quota or spend allowance.
        or env.get("AC_EMAIL_BULK_ENABLED") != "1"
        or webhook_key(env) is None
        or not REQUIRED_WEBHOOK_EVENTS.issubset(
            {event.strip() for event in env.get("AC_EMAIL_RESEND_WEBHOOK_EVENTS", "").split(",")}
        )
        or not 1 <= len(env.get("AC_EMAIL_RESEND_WEBHOOK_SETUP_EVIDENCE", "").strip()) <= 512
        or sender.rsplit("@", 1)[1] != "mail.salesxray.in"
        or env.get("AC_EMAIL_BULK_DOMAIN_VERIFIED") != "1"
    ):
        return None
    return BulkApp(key, sender)


async def send_bulk(
    cfg: BulkApp,
    client: httpx.AsyncClient,
    email: Outgoing,
    *,
    reply_to: str,
    unsubscribe_url: str,
    tenant_id: UUID,
) -> Accepted:
    """One recipient per send; caller must prove opt-in and suppression eligibility.

    The URL must be AC's server-minted opaque unsubscribe capability. This
    transport validates its shape; token authentication belongs to the endpoint.
    No test-send path, pixel or arbitrary sender override is accepted here.
    """
    if (
        address(email.sender) != address(cfg.sender)
        or cfg.sender.rsplit("@", 1)[1].lower() != "mail.salesxray.in"
        or email.cc
        or email.bcc
    ):
        raise ProviderError("unavailable")
    try:
        parsed = urlsplit(unsubscribe_url)
        port = parsed.port
    except ValueError:
        raise ProviderError("unavailable") from None
    if (
        parsed.scheme != "https"
        or parsed.hostname
        not in {
            "app.salesxray.in",
            "salesxray.authorityclosers.com",
            "app-staging.salesxray.in",
            "salesxray-staging.authorityclosers.com",
        }
        or port not in {None, 443}
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
        or not re.fullmatch(r"/v1/lead-desk/email/unsubscribe/[A-Za-z0-9_-]{32,512}", parsed.path)
        or any(ord(c) < 33 or ord(c) == 127 for c in unsubscribe_url)
    ):
        raise ProviderError("unavailable")
    safe = render(email.rendered.subject, email.rendered.html, {})
    footer = f'<p><a href="{unsubscribe_url}">Unsubscribe</a></p>'
    # Reuse the same bounded HTTP/error semantics, without changing the existing
    # transactional adapter or its approved-template-only contract.
    transport = Mailbox(App("microsoft", "", "", b""), client)
    result = await transport._request(
        "POST",
        RESEND,
        sending=True,
        headers={
            "Authorization": "Bearer " + cfg.api_key,
            "Idempotency-Key": f"crm-email/{tenant_id}/{email.id}",
        },
        json={
            "from": cfg.sender,
            "tags": [
                {"name": "sx_email_id", "value": str(email.id)},
                {"name": "sx_tenant_id", "value": str(tenant_id)},
            ],
            "to": [address(email.to)],
            "reply_to": address(reply_to),
            "subject": safe.subject,
            "html": safe.html + footer,
            "text": safe.text + "\n\nUnsubscribe: " + unsubscribe_url,
            "headers": {
                "List-Unsubscribe": f"<{unsubscribe_url}>",
                "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
                "Message-ID": email.internet_message_id,
            },
            "attachments": [attachment_payload(a) for a in email.attachments],
        },
    )
    sid = result.get("id")
    if not isinstance(sid, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,512}", sid):
        raise DeliveryUncertain()
    return Accepted(sid, email.internet_message_id)
