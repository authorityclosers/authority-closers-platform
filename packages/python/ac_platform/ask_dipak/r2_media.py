"""Server-to-server reads from the private Ask Dipak prefix in Cloudflare R2."""

from __future__ import annotations

import hashlib
import hmac
import re
from contextlib import AsyncExitStack
from datetime import UTC, datetime
from pathlib import PurePosixPath

import anyio
from fastapi import Response
from httpx import AsyncClient, HTTPError
from httpx import Response as UpstreamResponse
from starlette.responses import StreamingResponse
from starlette.types import Receive, Scope, Send

from ac_platform.application.settings import Settings

ROUTE = "/media"
BASE_PATH = f"/v1/sales-xray/ask-dipak{ROUTE}"
PRIVATE_MEDIA = {
    "Cache-Control": "private, no-store",
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
}
_CONTENT_TYPES = {
    ".mp4": "video/mp4",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
}
_KEY = re.compile(r"ask-dipak/[A-Za-z0-9_~.-]+(?:/[A-Za-z0-9_~.-]+)*")
_ENDPOINT = re.compile(r"https://([a-f0-9]{32}(?:\.eu|\.fedramp)?\.r2\.cloudflarestorage\.com)/?")
_BUCKET = re.compile(r"[a-z0-9][a-z0-9-]{1,61}[a-z0-9]")
_RANGE = re.compile(r"bytes=([0-9]{0,20})-([0-9]{0,20})", re.IGNORECASE)
_CONTENT_RANGE = re.compile(r"bytes [0-9]+-[0-9]+/[0-9]+")
_UNSATISFIABLE_RANGE = re.compile(r"bytes \*/[0-9]+")
_EMPTY_SHA256 = hashlib.sha256(b"").hexdigest()


def configured(settings: Settings) -> bool:
    """All four Ask Dipak media credentials are present and well formed."""
    return bool(
        _ENDPOINT.fullmatch(settings.ask_dipak_media_r2_endpoint)
        and _BUCKET.fullmatch(settings.ask_dipak_media_r2_bucket)
        and settings.ask_dipak_media_r2_access_key_id.get_secret_value()
        and settings.ask_dipak_media_r2_secret_access_key.get_secret_value()
    )


def is_clip_key(key: str) -> bool:
    return (
        len(key) <= 300
        and _KEY.fullmatch(key) is not None
        and ".." not in key
        and "." not in key.split("/")
        and PurePosixPath(key).suffix.lower() in _CONTENT_TYPES
    )


def _signed_headers(
    method: str,
    host: str,
    path: str,
    byte_range: str | None,
    access_key: str,
    secret: str,
    now: datetime,
) -> dict[str, str]:
    timestamp = now.strftime("%Y%m%dT%H%M%SZ")
    day = timestamp[:8]
    scope = f"{day}/auto/s3/aws4_request"
    headers = {"host": host, "x-amz-content-sha256": _EMPTY_SHA256, "x-amz-date": timestamp}
    if byte_range is not None:
        headers["range"] = byte_range
    names = sorted(headers)
    signed = ";".join(names)
    canonical_headers = "".join(f"{name}:{headers[name]}\n" for name in names)
    canonical = f"{method}\n{path}\n\n{canonical_headers}\n{signed}\n{_EMPTY_SHA256}"
    digest = hashlib.sha256(canonical.encode()).hexdigest()
    message = f"AWS4-HMAC-SHA256\n{timestamp}\n{scope}\n{digest}"
    key = f"AWS4{secret}".encode()
    for component in (day, "auto", "s3", "aws4_request"):
        key = hmac.digest(key, component.encode(), "sha256")
    signature = hmac.digest(key, message.encode(), "sha256").hex()
    headers["authorization"] = (
        f"AWS4-HMAC-SHA256 Credential={access_key}/{scope},"
        f"SignedHeaders={signed},Signature={signature}"
    )
    headers["accept-encoding"] = "identity"
    return headers


class _ObjectStream(StreamingResponse):
    def __init__(
        self, upstream: UpstreamResponse, resources: AsyncExitStack, headers: dict[str, str]
    ) -> None:
        super().__init__(upstream.aiter_raw(), status_code=upstream.status_code, headers=headers)
        self.resources = resources

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            with anyio.CancelScope(shield=True):
                await self.resources.aclose()


async def deliver(settings: Settings, key: str, *, method: str, byte_range: str | None) -> Response:
    content_type = _CONTENT_TYPES[PurePosixPath(key).suffix.lower()]
    headers = {**PRIVATE_MEDIA, "Content-Type": content_type}
    if content_type != "video/mp4" or method != "GET":
        byte_range = None
    if content_type == "video/mp4":
        headers["Accept-Ranges"] = "bytes"
    if byte_range is not None:
        match = _RANGE.fullmatch(byte_range.strip())
        if not match or not any(match.groups()):
            return Response(status_code=416, headers=headers)
        start, end = match.groups()
        if end and (int(end) < int(start) if start else int(end) == 0):
            return Response(status_code=416, headers=headers)
        byte_range = f"bytes={start}-{end}"

    if not configured(settings):
        return Response(status_code=503, headers=PRIVATE_MEDIA)
    endpoint = _ENDPOINT.fullmatch(settings.ask_dipak_media_r2_endpoint)
    assert endpoint is not None
    bucket = settings.ask_dipak_media_r2_bucket
    access_key = settings.ask_dipak_media_r2_access_key_id.get_secret_value()
    secret = settings.ask_dipak_media_r2_secret_access_key.get_secret_value()
    host = endpoint[1]
    path = f"/{bucket}/{key}"
    signed = _signed_headers(method, host, path, byte_range, access_key, secret, datetime.now(UTC))

    resources = AsyncExitStack()
    try:
        client = await resources.enter_async_context(
            AsyncClient(trust_env=False, follow_redirects=False)
        )
        upstream = await client.send(
            client.build_request(method, f"https://{host}{path}", headers=signed), stream=True
        )
        resources.push_async_callback(upstream.aclose)
        status = upstream.status_code
        if status == 404:
            return Response(status_code=status, headers=PRIVATE_MEDIA)
        content_range = upstream.headers.get("content-range", "")
        if status == 416 and byte_range is not None:
            if _UNSATISFIABLE_RANGE.fullmatch(content_range):
                headers["Content-Range"] = content_range
            return Response(status_code=status, headers=headers)
        length = upstream.headers.get("content-length", "")
        if (
            status != (206 if byte_range is not None else 200)
            or not re.fullmatch(r"[0-9]+", length)
            or (status == 206 and not _CONTENT_RANGE.fullmatch(content_range))
            or upstream.headers.get("content-encoding", "identity") != "identity"
        ):
            return Response(status_code=502, headers=PRIVATE_MEDIA)
        headers["Content-Length"] = length
        if status == 206:
            headers["Content-Range"] = content_range
        if method == "HEAD":
            return Response(headers=headers)
        return _ObjectStream(upstream, resources.pop_all(), headers)
    except HTTPError:
        return Response(status_code=502, headers=PRIVATE_MEDIA)
    finally:
        with anyio.CancelScope(shield=True):
            await resources.aclose()
