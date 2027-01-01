from __future__ import annotations

import json
import re
from collections.abc import Awaitable, Callable, Iterable, MutableMapping
from typing import Any

from starlette.types import Message, Receive, Scope, Send

from ac_platform.http.request_context import REQUEST_ID_PATTERN

MAX_REQUEST_BODY_BYTES = 1 * 1024 * 1024
MAX_NATIVE_SIGN_IN_DIAGNOSTIC_BYTES = 256
MAX_TELEMETRY_BODY_BYTES = 64 * 1024
MAX_MEDIA_CAPTION_BYTES = 25 * 1024 * 1024
MAX_MEDIA_WEBHOOK_BYTES = 512 * 1024
# A bug report with a picture of the screen (base64, at most 4 MB of image) and a
# voice note (at most 1.5 MB of audio).
MAX_BUG_REPORT_BYTES = 8 * 1024 * 1024
# A file that follows an advanced bug report: a short screen recording at most (0149).
MAX_BUG_FILE_BYTES = 21 * 1024 * 1024
# A person's own banner picture, animated or still (identity/person_banners.py).
MAX_BANNER_BYTES = 5 * 1024 * 1024
# A file for WhatsApp, 16 MB at most by WhatsApp's own rule (lead_desk/whatsapp/media.py and
# chatfile.py say how big each kind may be).
MAX_WHATSAPP_FILE_BYTES = 16 * 1024 * 1024
# An organisation's logo and a person's photo, before they are cut to size.
MAX_LOGO_BODY_BYTES = 2 * 1024 * 1024
MAX_DECLARED_BODY_BYTES = MAX_MEDIA_CAPTION_BYTES
# Many leads at once through the API (integrations/lead_imports.py): 10,000 rows of JSON.
MAX_LEAD_IMPORT_BYTES = 4 * 1024 * 1024
# The one paper of a company number's set-up: 5 MB of file as base64 in JSON
# (lead_desk/telephony/http.py, PaperCommand).
MAX_NUMBER_PAPER_BYTES = 7_250_000
# A message of a company's own Razorpay (lead_desk/razorpay/http.py).
MAX_COMPANY_PAYMENT_BYTES = 256 * 1024
# A price list as a file, and a product's picture (lead_desk/products/http.py).
MAX_PRICE_LIST_BYTES = 2 * 1024 * 1024
MAX_PRODUCT_PICTURE_BYTES = 12 * 1024 * 1024
MAX_PROBLEM_INSTANCE_LENGTH = 512
SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})

_DRAFT_PATH = re.compile(r"^/v1/activities/[^/]+/draft$")
_EVIDENCE_PATH = re.compile(r"^/v1/activities/[^/]+/evidence$")
_WEBHOOK_PATH = re.compile(r"^/internal/v1/providers/[^/]+/webhooks$")
_MEDIA_CAPTION_PATH = re.compile(r"^/v1/media/[^/]+/captions$")
_TELEMETRY_PATH = re.compile(r"^/v1/(?:telemetry/events|telemetry/batch|analytics/events/batch)$")
_UUID = r"[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}"
_STUDIO_VIDEO_BYTES_PATH = re.compile(
    rf"/v1/admin/studio/programs/{_UUID}/video-uploads/{_UUID}/bytes"
)
_FILESYSTEM_AVATAR_BYTES_PATH = re.compile(r"/v1/media/filesystem-avatar-upload/.{1,512}")
_CONVERSATION_BYTES_PATH = re.compile(rf"/v1/conversation/recordings/{_UUID}/source")
_ACQUISITION_BYTES_PATH = re.compile(rf"/v1/conversation/acquisition/submissions/{_UUID}/source")
_SYNTHETIC_BYTES_PATH = re.compile(
    r"/v1/conversation/acquisition/imports/sandbox/calls/syn-[A-Za-z0-9][A-Za-z0-9._:-]{0,150}/source"
)
_CONVERSATION_DRAFT_IMPORT_PATH = re.compile(rf"/v1/admin/conversation/runs/{_UUID}/draft")
_BUG_FILE_PATH = re.compile(rf"/v1/bug-reports/{_UUID}/files")
# A CSV of leads sent to its one-time address (integrations/import_uploads.py).
_LEAD_IMPORT_UPLOAD_PATH = re.compile(r"/v1/api/leads/imports/upload/[A-Za-z0-9_.-]{1,4096}")
# A recording an authorised app sends for a person (POST /v1/api/calls, calls:write).
_APP_CALL_UPLOAD_PATH = re.compile(r"/v1/api/calls")
# A seller's call an organisation's key sends (PUT, recordings:write; recordings_api.py),
# under the same byte cap as the app's own upload.
_API_RECORDING_BYTES_PATH = re.compile(rf"/v1/api/recordings/{_UUID}/source")
# One file for the organisation's WhatsApp shelf, or for one chat.
_WHATSAPP_FILE_PATH = re.compile(rf"/v1/lead-desk/(?:whatsapp/media|leads/{_UUID}/whatsapp/file)")

_COMPANY_PAYMENT_PATH = re.compile(r"/v1/lead-desk/razorpay/[0-9a-fA-F-]{32,36}/webhook")
_PRODUCT_PICTURE_PATH = re.compile(r"/v1/lead-desk/products/[^/]{1,64}/(?:covers/)?picture")


def request_body_limit(scope: Scope) -> int:
    path = scope.get("path", "")
    if path == "/v1/auth/native/diagnostic":
        return MAX_NATIVE_SIGN_IN_DIAGNOSTIC_BYTES
    if path == "/v1/admin/conversation/providers":
        return 64 * 1024
    if _CONVERSATION_DRAFT_IMPORT_PATH.fullmatch(path):
        return 4 * 1024 * 1024
    if _TELEMETRY_PATH.fullmatch(path):
        return MAX_TELEMETRY_BODY_BYTES
    if _DRAFT_PATH.fullmatch(path):
        return 64 * 1024
    if _EVIDENCE_PATH.fullmatch(path):
        return 256 * 1024
    if _WEBHOOK_PATH.fullmatch(path):
        return MAX_MEDIA_WEBHOOK_BYTES
    if _MEDIA_CAPTION_PATH.fullmatch(path):
        return MAX_MEDIA_CAPTION_BYTES
    if path == "/v1/me/sales-xray-profile/banner":
        return MAX_BANNER_BYTES
    if path in ("/v1/organisation/settings/logo", "/v1/me/sales-xray-profile/photo"):
        return MAX_LOGO_BODY_BYTES
    if _WHATSAPP_FILE_PATH.fullmatch(path):
        return MAX_WHATSAPP_FILE_BYTES
    if path == "/v1/bug-reports":
        return MAX_BUG_REPORT_BYTES
    if path == "/v1/api/leads/imports" or _LEAD_IMPORT_UPLOAD_PATH.fullmatch(path):
        return MAX_LEAD_IMPORT_BYTES
    if _BUG_FILE_PATH.fullmatch(path):
        return MAX_BUG_FILE_BYTES
    if path == "/v1/lead-desk/calling/number/paper":
        return MAX_NUMBER_PAPER_BYTES
    if _COMPANY_PAYMENT_PATH.fullmatch(path):
        return MAX_COMPANY_PAYMENT_BYTES
    if path == "/v1/lead-desk/products/list/check":
        return MAX_PRICE_LIST_BYTES
    if _PRODUCT_PICTURE_PATH.fullmatch(path):
        return MAX_PRODUCT_PICTURE_BYTES
    return MAX_REQUEST_BODY_BYTES


def _header_values(scope: Scope, name: bytes) -> Iterable[bytes]:
    return (value for key, value in scope.get("headers", []) if key.lower() == name)


def _declared_length(scope: Scope) -> int | None:
    lengths: list[int] = []
    for value in _header_values(scope, b"content-length"):
        normalized = value.strip()
        if not normalized or not all(48 <= digit <= 57 for digit in normalized):
            continue
        significant = normalized.lstrip(b"0") or b"0"
        limit_digits = str(MAX_DECLARED_BODY_BYTES).encode("ascii")
        if len(significant) > len(limit_digits):
            lengths.append(MAX_DECLARED_BODY_BYTES + 1)
        else:
            lengths.append(int(significant))
    return max(lengths, default=None)


def _request_id(scope: Scope) -> str:
    state = scope.get("state")
    if isinstance(state, MutableMapping):
        request_id = state.get("request_id")
        if isinstance(request_id, str):
            return request_id
    for value in _header_values(scope, b"x-request-id"):
        candidate = value.decode("latin-1")
        if REQUEST_ID_PATTERN.fullmatch(candidate):
            return candidate
    return "unavailable"


def _too_large_payload(scope: Scope) -> dict[str, Any]:
    instance = scope.get("path", "/")
    return {
        "type": "https://authorityclosers.com/problems/request-body-too-large",
        "title": "Request body too large",
        "status": 413,
        "detail": "The request body exceeds the permitted size.",
        "instance": instance[:MAX_PROBLEM_INSTANCE_LENGTH],
        "code": "request_body_too_large",
        "request_id": _request_id(scope),
    }


async def _send_too_large(scope: Scope, send: Send) -> None:
    body = json.dumps(_too_large_payload(scope), separators=(",", ":")).encode("utf-8")
    headers = [
        (b"content-type", b"application/problem+json"),
        (b"content-length", str(len(body)).encode("ascii")),
    ]
    await send({"type": "http.response.start", "status": 413, "headers": headers})
    await send({"type": "http.response.body", "body": body})


class RequestBodyLimitMiddleware:
    """Reject oversized request bodies before Starlette/FastAPI parses them."""

    def __init__(
        self,
        app: Callable[[Scope, Receive, Send], Awaitable[None]],
        *,
        local_avatar_upload_enabled: bool = False,
        filesystem_avatar_upload_enabled: bool = False,
        studio_video_upload_max_bytes: int | None = None,
        conversation_upload_max_bytes: int | None = None,
        acquisition_upload_max_bytes: int | None = None,
    ) -> None:
        self.app = app
        self.local_avatar_upload_enabled = local_avatar_upload_enabled is True
        self.filesystem_avatar_upload_enabled = filesystem_avatar_upload_enabled is True
        if studio_video_upload_max_bytes is not None and (
            type(studio_video_upload_max_bytes) is not int
            or not 1 <= studio_video_upload_max_bytes <= 8 * 1024**3
        ):
            raise ValueError("The explicitly enabled Studio video byte limit is invalid.")
        self.studio_video_upload_max_bytes = studio_video_upload_max_bytes
        if conversation_upload_max_bytes is not None and (
            type(conversation_upload_max_bytes) is not int
            or not 1 <= conversation_upload_max_bytes <= 128 * 1024**2
        ):
            raise ValueError("The explicitly enabled conversation byte limit is invalid.")
        self.conversation_upload_max_bytes = conversation_upload_max_bytes
        if acquisition_upload_max_bytes is not None and (
            type(acquisition_upload_max_bytes) is not int
            or not 1 <= acquisition_upload_max_bytes <= 128 * 1024**2
        ):
            raise ValueError("The explicitly enabled acquisition byte limit is invalid.")
        self.acquisition_upload_max_bytes = acquisition_upload_max_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope.get("type") != "http" or scope.get("method", "").upper() in SAFE_METHODS:
            await self.app(scope, receive, send)
            return

        upload_limit = (
            self.conversation_upload_max_bytes
            if _CONVERSATION_BYTES_PATH.fullmatch(scope.get("path", ""))
            else self.acquisition_upload_max_bytes
            if (
                _ACQUISITION_BYTES_PATH.fullmatch(scope.get("path", ""))
                or _SYNTHETIC_BYTES_PATH.fullmatch(scope.get("path", ""))
                or _API_RECORDING_BYTES_PATH.fullmatch(scope.get("path", ""))
            )
            else None
        )
        if (
            upload_limit is None
            and scope.get("method") == "POST"
            and _APP_CALL_UPLOAD_PATH.fullmatch(scope.get("path", ""))
        ):
            upload_limit = self.acquisition_upload_max_bytes or 100_000_000
            lengths = tuple(_header_values(scope, b"content-length"))
            if (
                len(lengths) != 1
                or re.fullmatch(rb"[1-9][0-9]{0,8}", lengths[0]) is None
                or int(lengths[0]) > upload_limit
                or tuple(_header_values(scope, b"transfer-encoding"))
            ):
                await _send_too_large(scope, send)
                return
            await self.app(scope, receive, send)
            return
        if upload_limit is not None and scope.get("method") == "PUT":
            lengths = tuple(_header_values(scope, b"content-length"))
            if (
                len(lengths) != 1
                or re.fullmatch(rb"[1-9][0-9]{0,8}", lengths[0]) is None
                or int(lengths[0]) > upload_limit
                or tuple(_header_values(scope, b"transfer-encoding"))
            ):
                await _send_too_large(scope, send)
                return
            await self.app(scope, receive, send)
            return

        if (
            self.studio_video_upload_max_bytes is not None
            and scope.get("method") == "PUT"
            and _STUDIO_VIDEO_BYTES_PATH.fullmatch(scope.get("path", ""))
        ):
            lengths = tuple(_header_values(scope, b"content-length"))
            if (
                len(lengths) != 1
                or re.fullmatch(rb"[1-9][0-9]{0,10}", lengths[0]) is None
                or int(lengths[0]) > self.studio_video_upload_max_bytes
                or tuple(_header_values(scope, b"transfer-encoding"))
            ):
                await _send_too_large(scope, send)
                return
            # The explicitly composed byte route authenticates before receiving
            # data, bounds every frame/total/deadline, and writes off-loop. Never
            # gather a lecture into this middleware's generic JSON body buffer.
            await self.app(scope, receive, send)
            return

        limit = request_body_limit(scope)
        if (
            self.local_avatar_upload_enabled
            and scope.get("method") == "PUT"
            and scope.get("path", "").startswith("/v1/media/local-avatar-upload/")
        ):
            limit = 5 * 1024 * 1024
        if (
            self.filesystem_avatar_upload_enabled
            and scope.get("method") == "PUT"
            and _FILESYSTEM_AVATAR_BYTES_PATH.fullmatch(scope.get("path", ""))
        ):
            limit = 5 * 1024 * 1024
        if (_declared_length(scope) or 0) > limit:
            await _send_too_large(scope, send)
            return

        body_buffer = bytearray()
        disconnected = False
        received = 0
        while True:
            message = await receive()
            if message.get("type") == "http.request":
                chunk = message.get("body", b"")
                received += len(chunk)
                if received > limit:
                    await _send_too_large(scope, send)
                    return
                body_buffer.extend(chunk)
                if not message.get("more_body", False):
                    break
            elif message.get("type") == "http.disconnect":
                disconnected = True
                break
            else:
                raise RuntimeError(f"Unexpected ASGI request message: {message.get('type')!r}")

        body = bytes(body_buffer)
        del body_buffer
        replayed_body = False
        replayed_disconnect = False

        async def replay_receive() -> Message:
            nonlocal replayed_body, replayed_disconnect
            if not replayed_body and (body or not disconnected):
                replayed_body = True
                return {
                    "type": "http.request",
                    "body": body,
                    "more_body": disconnected,
                }
            if disconnected and not replayed_disconnect:
                replayed_disconnect = True
                return {"type": "http.disconnect"}
            return await receive()

        await self.app(scope, replay_receive, send)
