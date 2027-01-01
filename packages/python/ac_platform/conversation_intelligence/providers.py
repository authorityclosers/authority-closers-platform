"""Bounded provider transports. Only the separate broker injects credentials.

No environment reads, redirects, purchases or content/error logging.
The caller supplies a freshly authorized, durable in-flight reservation.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field, replace
from typing import Any, cast

import httpx

from ac_platform.conversation_intelligence import gemini_audio, gemini_tiers
from ac_platform.conversation_intelligence.admin_pricing import estimate_provider_usage
from ac_platform.conversation_intelligence.checkpoints import canonical
from ac_platform.conversation_intelligence.entitlements import Reservation
from ac_platform.conversation_intelligence.gemini_tasks import is_one_pass_body
from ac_platform.conversation_intelligence.limits import MAX_AUDIO_BYTES as MAX_AUDIO_BYTES
from ac_platform.conversation_intelligence.openai_tasks import (
    OPENAI_TASK_MODELS,
    OpenAITaskError,
    openai_prompt_view,
)
from ac_platform.conversation_intelligence.provider_failure_observation import (
    MAX_ERROR_RESPONSE_BODY_BYTES,
    MAX_RETRY_AFTER_SECONDS,
    RETRYABLE_HTTP_STATUSES,
    ProviderFailureObservation,
)
from ac_platform.one_pass.markers import MAX_COMPLETION_TOKENS as ONE_PASS_MAX_COMPLETION_TOKENS
from ac_platform.one_pass.markers import is_one_pass
from ac_platform.provider_hub.adapters import BASES
from ac_platform.provider_hub.speech import MODELS as SPEECH_MODELS
from ac_platform.provider_hub.speech import native_speech

MAX_JSON_BYTES = 4 * 1024 * 1024
# OpenAI's Flex tier may queue: ten minutes, then the default tier (luna-route-spec).
OPENAI_FLEX_WINDOW_SECONDS = 600
MAX_STREAM_SECONDS = 180
# A text request the provider plainly refuses (busy, overloaded, its own error) is sent
# again after these waits, or after the provider's own Retry-After when that is longer.
# Any request whose connection never opened is sent again after them too.
REFUSED_STATUSES = frozenset({429, 500, 503})
REFUSAL_WAITS_SECONDS = (2, 10)
MAX_REFUSAL_WAIT_SECONDS = 60
# The longest a text request may take with everything sent again: the whole Flex window and
# then standard's own time, inside the broker's limit for one provider call (800 seconds).
TEXT_REQUEST_SECONDS = OPENAI_FLEX_WINDOW_SECONDS + MAX_STREAM_SECONDS
_CONNECTION_FAILED_BEFORE_SEND = "provider_connection_failed_before_send"
# The request left and no whole answer came back: the provider may have done the work.
_NO_ANSWER = frozenset({"provider_execution_deadline", "provider_transport_or_response_failed"})
_PROVIDER_REQUEST_ID = re.compile(r"^[!-~]{1,128}$", re.ASCII)
_RETRY_AFTER_SECONDS = re.compile(r"^[0-9]{1,5}$", re.ASCII)
_GEMINI_RETRY_DELAY = re.compile(r"[0-9]{1,5}(?:\.[0-9]{1,9})?s", re.ASCII)


class ProviderError(ValueError):
    """Stable failure code and optional sanitized observation; never remote text."""

    def __init__(
        self,
        code: str,
        *,
        failure_observation: ProviderFailureObservation | None = None,
    ) -> None:
        super().__init__(code)
        self.failure_observation = failure_observation

    diagnostic: str | None = None
    diagnostic_markers: tuple[str, ...] = ()
    # How many times half the price of its audio a hearing without an answer may still cost.
    half_prices: int = 0


@dataclass(frozen=True)
class ProviderResult:
    provider: str
    model: str
    request_id: str | None
    response_sha256: str
    raw_json: bytes = field(repr=False)
    data: dict[str, Any] = field(repr=False)
    usage: dict[str, int] = field(default_factory=dict)
    input_sha256: str = ""


def _provider_request_id_sha256(headers: httpx.Headers) -> str | None:
    values = [
        value
        for name in ("request-id", "x-request-id", "dg-request-id", "x-dg-request-id")
        for value in headers.get_list(name)
    ]
    if len(values) != 1 or _PROVIDER_REQUEST_ID.fullmatch(values[0]) is None:
        return None
    return hashlib.sha256(values[0].encode("ascii")).hexdigest()


def _safe_retry_after(headers: httpx.Headers) -> int | None:
    value = headers.get("retry-after")
    if value is None or _RETRY_AFTER_SECONDS.fullmatch(value) is None:
        return None
    seconds = int(value)
    return seconds if seconds <= MAX_RETRY_AFTER_SECONDS else None


def _gemini_retry_after(raw_error: bytearray, status: int) -> int | None:
    """Read only a bounded Google RPC RetryInfo duration from a complete error."""
    try:
        body = json.loads(raw_error)
    except (ValueError, RecursionError):
        return None
    error = body.get("error") if isinstance(body, dict) else None
    if not isinstance(error, dict) or error.get("code") != status:
        return None
    details = error.get("details")
    if not isinstance(details, list):
        return None
    delay = None
    for detail in details:
        if (
            not isinstance(detail, dict)
            or detail.get("@type") != "type.googleapis.com/google.rpc.RetryInfo"
        ):
            continue
        value = detail.get("retryDelay")
        if isinstance(value, str) and _GEMINI_RETRY_DELAY.fullmatch(value):
            seconds = math.ceil(float(value[:-1]))
            if seconds <= MAX_RETRY_AFTER_SECONDS:
                delay = seconds if delay is None else max(delay, seconds)
    return delay


class BoundedProviders:
    def __init__(
        self,
        *,
        credentials: dict[str, str],
        authorize: Callable[[Reservation], None],
        transport: httpx.BaseTransport | None = None,
        clock: Callable[[], float] = time.time,
        monotonic: Callable[[], float] = time.monotonic,
    ) -> None:
        self._credentials = dict(credentials)
        self._authorize = authorize
        self._transport = transport
        self._clock = clock
        self._monotonic = monotonic

    def _admit(self, reservation: Reservation, provider: str, operation: str, data: bytes) -> None:
        q = reservation.quote
        now = self._clock()
        if (
            reservation.state != "in_flight"
            or not reservation.attempt_id
            or q.provider_id != provider
            or q.operation != operation
            or q.expires_at_epoch <= now
            or q.created_at_epoch > now
            or reservation.permission.expires_at_epoch <= now
            or hashlib.sha256(data).hexdigest() != q.input_sha256
            or not self._credentials.get(provider)
        ):
            raise ProviderError("provider_dispatch_not_authorized")
        self._authorize(reservation)

    def _post(
        self,
        provider: str,
        model: str,
        url: str,
        *,
        reservation: Reservation,
        headers: dict[str, str],
        json_body: dict[str, Any] | None = None,
        audio: bytes | None = None,
        input_sha256: str = "",
        params: dict[str, str] | None = None,
        binary_audio: bool = False,
        audio_content_type: str = "application/octet-stream",
        audio_fields: dict[str, str] | None = None,
        deadline_seconds: int = MAX_STREAM_SECONDS,
        deadline: float | None = None,
    ) -> ProviderResult:
        extensions: dict[str, Any] | None = None
        if deadline is None:
            deadline = self._monotonic() + deadline_seconds
        else:
            limits = {"connect": 15, "write": 60, "pool": 5, "read": deadline_seconds}
            timeouts: dict[str, float] = {}

            def set_remaining_time(event: str, info: dict[str, Any]) -> None:
                if event.endswith(".started") and not event.endswith("closed.started"):
                    remaining = deadline - self._monotonic()
                    if remaining <= 0:
                        raise ProviderError("provider_execution_deadline")
                    timeouts.update(
                        (phase, min(limit, remaining)) for phase, limit in limits.items()
                    )
                    # TCP and TLS take their timeout from the trace arguments,
                    # which may have been prepared before the preceding phase.
                    if "timeout" in info:
                        info["timeout"] = timeouts["connect"]

            set_remaining_time("request.started", {})
            # httpcore reads the timeout extension at each HTTP phase. Update it
            # after connect/write so they cannot borrow time from the next wave.
            extensions = {"timeout": timeouts, "trace": set_remaining_time}
        gemini_audio_request = (
            provider == "gemini" and reservation.quote.operation == gemini_audio.OPERATION
        )
        observed_failure: ProviderError | None = None
        try:
            with (
                httpx.Client(
                    timeout=httpx.Timeout(deadline_seconds, connect=15, write=60, pool=5),
                    follow_redirects=False,
                    trust_env=False,
                    transport=self._transport,
                ) as client,
                client.stream(
                    "POST",
                    url,
                    headers=headers,
                    params=params,
                    extensions=extensions,
                    json=json_body,
                    data=audio_fields if audio is not None and not binary_audio else None,
                    content=audio if audio is not None and binary_audio else None,
                    files=(
                        {"file": ("recording.audio", audio, audio_content_type)}
                        if audio is not None and not binary_audio
                        else None
                    ),
                ) as response,
            ):
                response_arrived_late = self._monotonic() > deadline
                if response_arrived_late and response.status_code == 200:
                    raise ProviderError("provider_execution_deadline")
                if response.status_code != 200:
                    status_code = response.status_code
                    failure = ProviderError(f"provider_http_{status_code}")
                    # Classify a bounded error without retaining or surfacing its
                    # free text: authentication errors can echo credential values.
                    raw_error = bytearray()
                    response_body_complete = not response_arrived_late
                    if response_arrived_late:
                        response_body_complete = False
                    else:
                        try:
                            for block in response.iter_bytes(None if extensions else 4096):
                                if self._monotonic() > deadline:
                                    response_body_complete = False
                                    break
                                remaining = MAX_ERROR_RESPONSE_BODY_BYTES + 1 - len(raw_error)
                                raw_error.extend(block[:remaining])
                                if len(raw_error) > MAX_ERROR_RESPONSE_BODY_BYTES:
                                    response_body_complete = False
                                    break
                        except Exception:
                            # The status line is still a direct provider observation;
                            # a body-stream error only makes body completeness unknown.
                            response_body_complete = False
                    if len(raw_error) > MAX_ERROR_RESPONSE_BODY_BYTES:
                        del raw_error[MAX_ERROR_RESPONSE_BODY_BYTES:]
                    lowered = bytes(raw_error).lower()
                    # Emit only fixed vocabulary, never remote text. This keeps
                    # otherwise generic schema rejections diagnosable without
                    # retaining a provider message that could echo a secret.
                    failure.diagnostic_markers = tuple(
                        marker
                        for marker in (
                            "invalid_argument",
                            "bad_request",
                            "invalid",
                            "unknown",
                            "field",
                            "name",
                            "required",
                            "type",
                            "null",
                            "object",
                            "array",
                            "property",
                            "properties",
                            "anyof",
                            "reference",
                            "unsupported",
                            "not supported",
                            "must",
                            "empty",
                            "value",
                            "constraint",
                            "complexity",
                            "too many",
                            "states",
                            "nesting",
                            "schema",
                            "responsejsonschema",
                            "responseformat",
                            "maxoutputtokens",
                            "thinking",
                            "tokens",
                            "minimum",
                            "maximum",
                            "model",
                            "parameter",
                            "format",
                            "json",
                            "payload",
                            "size",
                            "limit",
                            "api key",
                            "expired",
                            "permission",
                            "resource",
                            "quota",
                            "billing",
                        )
                        if marker.encode("ascii") in lowered
                    )
                    diagnostic_text = lowered
                    if provider == "gemini" and status_code == 429:
                        # Quota errors include generic billing help beside the actual error.
                        diagnostic_text = lowered.replace(
                            b"check your plan and billing details", b""
                        )
                    for needle, category in (
                        (b"api_key_service_blocked", "key_service_restriction"),
                        (b"api_key_invalid", "key_invalid"),
                        (b"service_disabled", "service_disabled"),
                        (b"billing", "billing_configuration"),
                        (b"location", "location_restriction"),
                        (b"leaked", "credential_reported_exposed"),
                        (b"permission_denied", "permission_denied"),
                        (b"not_found", "model_or_endpoint_unavailable"),
                        (b"too many states", "structured_schema_complexity"),
                        (b"nesting depth", "structured_schema_depth"),
                        (b"null is not supported", "structured_schema_null"),
                        (b"schema", "structured_schema_rejected"),
                    ):
                        if needle in diagnostic_text:
                            failure.diagnostic = category
                            break
                    retry_after = _safe_retry_after(response.headers)
                    if (
                        provider == "gemini"
                        and response_body_complete
                        and status_code in RETRYABLE_HTTP_STATUSES
                    ):
                        rpc_delay = _gemini_retry_after(raw_error, status_code)
                        if rpc_delay is not None:
                            retry_after = max(retry_after or 0, rpc_delay)
                    response_body_sha256 = (
                        hashlib.sha256(raw_error).hexdigest() if response_body_complete else None
                    )
                    if not reservation.attempt_id:
                        raise ProviderError("provider_dispatch_not_authorized")
                    observation = ProviderFailureObservation(
                        reservation_id=reservation.reservation_id,
                        attempt_id=reservation.attempt_id,
                        quote_fingerprint=reservation.quote.fingerprint,
                        provider=provider,
                        model=model,
                        operation=reservation.quote.operation,
                        input_sha256=input_sha256,
                        http_status=status_code,
                        response_body_complete=response_body_complete,
                        response_body_observed_bytes=len(raw_error),
                        response_body_sha256=response_body_sha256,
                        provider_request_id_sha256=_provider_request_id_sha256(response.headers),
                        retry_after_seconds=retry_after,
                        diagnostic_category=failure.diagnostic,
                    )
                    failure.failure_observation = observation
                    observed_failure = failure
                    raise failure
                raw = bytearray()
                for block in response.iter_bytes(None if extensions else 65536):
                    if self._monotonic() > deadline:
                        raise ProviderError("provider_execution_deadline")
                    if len(raw) + len(block) > MAX_JSON_BYTES:
                        raise ProviderError("provider_response_too_large")
                    raw.extend(block)
                payload = json.loads(raw)
                if not isinstance(payload, dict):
                    raise ProviderError("provider_response_invalid")
                request_id = next(
                    (
                        response.headers.get(name)
                        for name in (
                            "request-id",
                            "x-request-id",
                            "dg-request-id",
                            "x-dg-request-id",
                        )
                        if response.headers.get(name) is not None
                    ),
                    None,
                )
                if request_id is not None and (
                    len(request_id) > 128 or not all(c.isalnum() or c in "-_:" for c in request_id)
                ):
                    request_id = None
                usage: dict[str, int] = {}
                native_usage = payload.get("usageMetadata", payload.get("usage", {}))
                if provider == "openai":
                    usage = _openai_usage(native_usage)
                elif isinstance(native_usage, dict):
                    for key in (
                        "promptTokenCount",
                        "candidatesTokenCount",
                        "thoughtsTokenCount",
                        "cachedContentTokenCount",
                        "totalTokenCount",
                        "prompt_tokens",
                        "completion_tokens",
                        "total_tokens",
                    ):
                        value = native_usage.get(key)
                        if type(value) is int and value >= 0:
                            usage[key] = value
                return ProviderResult(
                    provider,
                    model,
                    request_id,
                    hashlib.sha256(raw).hexdigest(),
                    bytes(raw),
                    payload,
                    usage,
                    input_sha256,
                )
        except Exception as error:
            if observed_failure is not None and error is not observed_failure:
                # Stream or client teardown can fail after a refusal was observed.
                raise observed_failure from None
            if isinstance(error, ProviderError):
                raise
            if (gemini_audio_request or json_body is not None) and isinstance(
                error, (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout)
            ):
                raise ProviderError(_CONNECTION_FAILED_BEFORE_SEND) from None
            raise ProviderError("provider_transport_or_response_failed") from None

    def _refusal_wait(
        self,
        error: ProviderError,
        reservation: Reservation,
        least: int,
        latest: float = math.inf,
    ) -> int | None:
        """Seconds to wait before sending a request that did no work again, or None.

        Only two outcomes prove that: the connection never opened, or the provider's own
        complete error answer. A lost connection, a cut answer or a gateway's timeout may
        hide finished work, so those are never sent again here: one request is paid once.
        Nothing is sent again after ``latest`` or once the grant has run out.
        """
        observed = error.failure_observation
        if observed is None:
            wait = least if str(error) == _CONNECTION_FAILED_BEFORE_SEND else None
        elif (
            observed.response_body_complete
            and observed.http_status in REFUSED_STATUSES
            and observed.diagnostic_category is None
        ):
            wait = max(least, observed.retry_after_seconds or 0)
        else:
            wait = None
        expires_at = min(
            reservation.quote.expires_at_epoch, reservation.permission.expires_at_epoch, latest
        )
        if wait is None or wait > MAX_REFUSAL_WAIT_SECONDS or self._clock() + wait >= expires_at:
            return None
        return wait

    def _post_text(
        self,
        provider: str,
        model: str,
        url: str,
        *,
        reservation: Reservation,
        headers: dict[str, str],
        json_body: dict[str, Any],
        input_sha256: str,
        deadline_seconds: int = MAX_STREAM_SECONDS,
        latest: float = math.inf,
    ) -> ProviderResult:
        """Send one text request; a request that was refused or never left is sent again."""
        for least in (*REFUSAL_WAITS_SECONDS, None):
            try:
                return self._post(
                    provider,
                    model,
                    url,
                    reservation=reservation,
                    headers=headers,
                    json_body=json_body,
                    input_sha256=input_sha256,
                    deadline_seconds=deadline_seconds,
                )
            except ProviderError as error:
                wait = (
                    None if least is None else self._refusal_wait(error, reservation, least, latest)
                )
                if wait is None:
                    raise
                time.sleep(wait)
        raise ProviderError("provider_transport_or_response_failed")

    def transcribe(
        self,
        reservation: Reservation,
        audio: bytes,
        *,
        split_audio: bool = False,
        person_waits: bool = False,
        broker_deadline: float | None = None,
    ) -> ProviderResult:
        if type(audio) is not bytes or not 0 < len(audio) <= MAX_AUDIO_BYTES:
            raise ProviderError("provider_audio_or_model_invalid")
        if reservation.quote.input_sha256 != reservation.quote.source.source_sha256:
            raise ProviderError("provider_source_binding_mismatch")
        provider, model = reservation.quote.provider_id, reservation.quote.provider_model
        if provider in SPEECH_MODELS and model in SPEECH_MODELS[provider]:
            options = native_speech(provider, model)
            self._admit(reservation, provider, options.operation, audio)
            return self._post(
                provider,
                model,
                BASES[provider] + options.suffix,
                reservation=reservation,
                headers=(
                    {"xi-api-key": self._credentials[provider]}
                    if provider == "elevenlabs"
                    else {
                        "Authorization": "Token " + self._credentials[provider],
                        "Content-Type": "application/octet-stream",
                    }
                ),
                audio=audio,
                input_sha256=reservation.quote.input_sha256,
                params=options.params or None,
                binary_audio=options.binary,
                audio_fields=options.fields or None,
            )
        if provider == "gemini" and model in gemini_audio.MODELS:
            self._admit(reservation, provider, gemini_audio.OPERATION, audio)
            return self._gemini_audio(
                reservation,
                model,
                audio,
                split_audio=split_audio,
                person_waits=person_waits,
                broker_deadline=broker_deadline,
            )
        raise ProviderError("provider_model_not_supported")

    def _gemini_audio(
        self,
        reservation: Reservation,
        model: str,
        audio: bytes,
        *,
        split_audio: bool,
        person_waits: bool,
        broker_deadline: float | None,
    ) -> ProviderResult:
        """Transcribe one admitted source with bounded subdivision and one receipt. On a Flex
        route, a call somebody waits for is heard on standard, within standard's own time."""
        ceiling = math.inf if broker_deadline is None else broker_deadline
        flex_route = gemini_tiers.is_flex(model)
        # Until one request of this call gets no answer there: the rest goes on standard.
        on_flex = flex_route and not person_waits
        asked_ms = 0
        lost_ms = 0  # as gemini_audio.UNANSWERED_AUDIO_MS counts it

        def transcode_timeout() -> float:
            seconds = ceiling - self._monotonic()
            if seconds <= 0:
                raise ProviderError("provider_execution_deadline")
            return min(seconds, gemini_audio.TRANSCODE_SECONDS)

        try:
            speech = (
                gemini_audio.speech_mp3(audio)
                if broker_deadline is None
                else gemini_audio.speech_mp3(audio, timeout=transcode_timeout())
            )
            plan = gemini_audio.plan_parts(gemini_audio.speech_ms(speech))
        except gemini_audio.GeminiAudioError as error:
            raise ProviderError(str(error)) from None

        if split_audio:
            plan = gemini_audio.retry_parts(plan)

        def deadline(seconds: int) -> float:
            queue = gemini_tiers.FLEX_WINDOW_SECONDS if on_flex else 0
            return min(ceiling, self._monotonic() + seconds + queue)

        def covered(audio_ms: int, unanswered_ms: int) -> bool:
            """Whether the call's ceiling covers this much audio, all of it on standard. A later
            attempt (``split_audio``) can't see what the one before it cost."""
            if split_audio:
                return False
            usage = {
                gemini_audio.REQUEST_AUDIO_MS: audio_ms,
                gemini_audio.STANDARD_AUDIO_MS: audio_ms,
                gemini_audio.UNANSWERED_AUDIO_MS: lost_ms + unanswered_ms,
            }
            paise = estimate_provider_usage("gemini", model, usage, planning=True)["paise"]
            return type(paise) is int and paise <= reservation.quote.max_cost_paise

        def may_go_twice(round_ms: int) -> bool:
            """Whether a request of this round that gets no answer on Flex goes once more on
            standard: only while the call's ceiling covers the whole round sent both ways."""
            return on_flex and covered(asked_ms, round_ms)

        def with_duration(result: ProviderResult, duration: int) -> ProviderResult:
            standard = not result.usage.get(gemini_tiers.FLEX_USAGE) or result.usage.get(
                gemini_tiers.FALLBACK_USAGE
            )
            return replace(
                result,
                usage={
                    **result.usage,
                    gemini_audio.REQUEST_AUDIO_MS: duration,
                    gemini_audio.STANDARD_AUDIO_MS: duration if standard else 0,
                },
            )

        def wave(
            intervals: list[tuple[int, int]], *, recovery: bool, again: bool = False
        ) -> tuple[dict[int, ProviderResult], dict[int, ProviderError]] | None:
            """The answers and the failures of these pieces of audio, by position; None when a
            recovery has no time left."""
            nonlocal asked_ms, on_flex
            if recovery and ceiling - self._monotonic() < gemini_audio.MIN_SPLIT_SECONDS:
                return None
            pieces = []
            try:
                for offset, length in intervals:
                    pieces.append(
                        gemini_audio.cut(speech, offset, length)
                        if broker_deadline is None
                        else gemini_audio.cut(speech, offset, length, timeout=transcode_timeout())
                    )
            except (gemini_audio.GeminiAudioError, ProviderError) as error:
                if recovery:
                    return None
                raise ProviderError(str(error)) from None
            if recovery and ceiling - self._monotonic() < gemini_audio.MIN_SPLIT_SECONDS:
                return None
            wave_deadline = deadline(gemini_audio.WAVE_SECONDS)
            round_ms = sum(length for _, length in intervals)
            asked_ms += round_ms
            twice = may_go_twice(round_ms)
            with ThreadPoolExecutor(
                max_workers=min(len(pieces), gemini_audio.PARALLEL), thread_name_prefix="c2-gemini"
            ) as pool:
                futures = [
                    pool.submit(
                        self._gemini_request,
                        reservation,
                        model,
                        piece,
                        deadline=wave_deadline,
                        on_flex=on_flex,
                        resend_audio_ms=length if twice else 0,
                    )
                    for piece, (_, length) in zip(pieces, intervals, strict=True)
                ]
                answered: dict[int, ProviderResult] = {}
                failures: dict[int, ProviderError] = {}
                for position, future in enumerate(futures):
                    try:
                        answered[position] = with_duration(future.result(), intervals[position][1])
                    except ProviderError as error:
                        failures[position] = error
            if any(
                gemini_audio.UNANSWERED_AUDIO_MS in new.usage for new in answered.values()
            ) or any(error.half_prices for error in failures.values()):
                on_flex = False
            if failures and answered and not again:
                # The answers there are stay. Parts that were all refused, or never left, go
                # once more while the step has time to hear them.
                latest = self._clock() + ceiling - self._monotonic()
                latest -= gemini_audio.MIN_SPLIT_SECONDS
                waits = [
                    self._refusal_wait(error, reservation, REFUSAL_WAITS_SECONDS[-1], latest)
                    for error in failures.values()
                ]
                if None not in waits:
                    time.sleep(max(wait or 0 for wait in waits))
                    left = list(failures)
                    try:
                        more = wave([intervals[at] for at in left], recovery=recovery, again=True)
                    except ProviderError as error:
                        more = {}, dict.fromkeys(range(len(left)), error)
                    if more is not None:
                        answered.update((left[at], new) for at, new in more[0].items())
                        failures = {
                            left[at]: max(
                                failures[left[at]], error, key=_gemini_part_failure_priority
                            )
                            for at, error in more[1].items()
                        }
            return answered, failures

        def send(
            intervals: list[tuple[int, int]], *, recovery: bool
        ) -> list[ProviderResult] | None:
            """Every piece's answer: the call can't go on without them, or, in a recovery, keeps
            what it had where they were refused."""
            outcome = wave(intervals, recovery=recovery)
            if outcome is None:
                return None
            answered, failures = outcome
            if failures:
                failure = max(failures.values(), key=_gemini_part_failure_priority)
                never_left = str(failure) == _CONNECTION_FAILED_BEFORE_SEND
                if not recovery or (failure.failure_observation is None and not never_left):
                    raise failure
                # Preserve the original MAX_TOKENS response and any returned sibling usage.
                discarded.extend((intervals[at][0], new) for at, new in answered.items())
                return None
            return [answered[position] for position in range(len(intervals))]

        def hear_extra(intervals: list[tuple[int, int]]) -> list[ProviderResult | None]:
            """What was heard in audio the call can do without, asked once while its ceiling and
            its time allow. None stands for a piece without a readable answer: the call goes on
            as it is, and audio that got no answer counts as possibly charged."""
            nonlocal lost_ms
            if not intervals or not covered(asked_ms + sum(ms for _, ms in intervals), 0):
                return [None] * len(intervals)
            answered, failures = wave(intervals, recovery=True) or ({}, {})
            lost_ms += sum(intervals[at][1] * error.half_prices for at, error in failures.items())
            usable: list[ProviderResult | None] = []
            for at, (offset, _) in enumerate(intervals):
                answer = answered.get(at)
                if answer is not None and not gemini_audio.readable(answer.data):
                    discarded.append((offset, answer))
                    answer = None
                usable.append(answer)
            return usable

        discarded: list[tuple[int, ProviderResult]] = []

        def paid(used: list[ProviderResult]) -> dict[str, int]:
            """The usage of these answers and of all else that was asked for on the way."""
            usage: dict[str, int] = {}
            for result in [*used, *(other for _, other in discarded)]:
                for key, value in result.usage.items():
                    usage[key] = usage.get(key, 0) + value
            if lost_ms:
                lost = gemini_audio.UNANSWERED_AUDIO_MS
                usage[lost] = usage.get(lost, 0) + lost_ms
            return usage

        def with_discarded(result: ProviderResult) -> ProviderResult:
            return replace(result, usage=paid([result]))

        results: list[ProviderResult] | None
        if len(plan) == 1:
            asked_ms = plan[0][1]
            single = self._gemini_request(
                reservation,
                model,
                speech,
                deadline=deadline(gemini_audio.DEADLINE_SECONDS),
                on_flex=on_flex,
                resend_audio_ms=asked_ms if may_go_twice(asked_ms) else 0,
            )
            if gemini_audio.UNANSWERED_AUDIO_MS in single.usage:
                on_flex = False
            split = gemini_audio.split_part(*plan[0])
            original = with_duration(single, plan[0][1])
            if not gemini_audio.hit_token_limit(single.data) or len(split) == 1:
                if not (
                    gemini_audio.unheard_ends(plan, [single.data])
                    or gemini_audio.unheard_middles(plan, [single.data])
                ):
                    # On the Flex route the receipt says which rate the audio went at.
                    return original if flex_route else single
                results = [original]
            else:
                results = send(split, recovery=True)
                if results is None:
                    # The original MAX_TOKENS envelope is still the validator input.
                    return with_discarded(original)
                discarded.append((0, original))
                plan = split
        else:
            results = send(plan, recovery=False)
            assert results is not None

        subdivisions = [
            gemini_audio.split_part(*part) if gemini_audio.hit_token_limit(result.data) else [part]
            for part, result in zip(plan, results, strict=True)
        ]
        children = [part for split in subdivisions if len(split) > 1 for part in split]
        if children and len(plan) + len(children) // 2 <= gemini_audio.MAX_PARTS:
            recovered = send(children, recovery=True)
            if recovered is not None:
                replacements = iter(recovered)
                final_plan: list[tuple[int, int]] = []
                final_results: list[ProviderResult] = []
                for split, result in zip(subdivisions, results, strict=True):
                    final_plan.extend(split)
                    if len(split) == 1:
                        final_results.append(result)
                    else:
                        discarded.append((split[0][0], result))
                        final_results.extend(next(replacements) for _ in split)
                plan, results = final_plan, final_results

        plan, heard = list(plan), list(results)
        # A part without a single word is heard again as an extra: its call goes on without it.
        wordless = [
            (offset, offset + length)
            for (offset, length), result in zip(plan, heard, strict=True)
            if gemini_audio.wordless(result.data)
        ]
        silent: set[int] = set()

        def has_sound(stretch: tuple[int, int, int]) -> bool:
            _, start, until = stretch
            return gemini_audio.sound_ms(speech, start, until - start) >= gemini_audio.TAIL_SOUND_MS

        def unheard(*, extra: bool) -> list[tuple[int, int, int]]:
            """The parts whose words stop early although there is sound: ``extra`` for what a
            part without a single word was made of, else the others."""

            def is_extra(index: int) -> bool:
                offset, length = plan[index]
                return any(a <= offset and offset + length <= b for a, b in wordless)

            return [
                end
                for end in gemini_audio.unheard_ends(plan, [result.data for result in heard])
                if is_extra(end[0]) == extra and end[1] not in silent and has_sound(end)
            ]

        def hear_again(
            ends: list[tuple[int, int, int]],
        ) -> list[tuple[int, int, list[tuple[tuple[int, int], ProviderResult]]]]:
            """These wordless ends with the pieces heard for them, the last one first."""
            room = gemini_audio.MAX_PARTS - len(plan)
            asked = [
                gemini_audio.again_parts(plan[index], start, room=count < room)
                for count, (index, start, _) in enumerate(ends)
            ]
            answers = send([piece for pieces in asked for piece in pieces], recovery=False)
            assert answers is not None
            left = iter(answers)
            return [
                (index, start, [(piece, next(left)) for piece in pieces])
                for (index, start, _), pieces in zip(ends, asked, strict=True)
            ][::-1]

        def adds_words(
            index: int, again: list[tuple[tuple[int, int], ProviderResult]], start: int
        ) -> bool:
            said = [(offset, answer.data) for (offset, _), answer in again]
            return gemini_audio.adds_words(heard[index].data, said, start_ms=start)

        def join(
            index: int, start: int, again: list[tuple[tuple[int, int], ProviderResult]]
        ) -> None:
            """The new pieces take the place of the part, or of its end from ``start`` on."""
            offset, _ = plan[index]
            pieces = list(again)
            if pieces[0][0][0] != offset:
                pieces.insert(0, ((offset, start - offset), heard[index]))
            elif all(answer is not heard[index] for _, answer in pieces):
                discarded.append((offset, heard[index]))
            plan[index : index + 1] = [piece for piece, _ in pieces]
            heard[index : index + 1] = [answer for _, answer in pieces]
            if len(plan) > gemini_audio.MAX_PARTS:
                raise ProviderError(gemini_audio.TRANSCRIPT_INCOMPLETE)

        for rounds_left in reversed(range(gemini_audio.TAIL_ROUNDS + 1)):
            # Half a call is never the whole transcript: an end with sound in it and no
            # words is heard again, alone. A silent one is left as it is.
            ends = unheard(extra=False)
            if not ends:
                break
            if not rounds_left:
                raise ProviderError(gemini_audio.TRANSCRIPT_INCOMPLETE)
            for index, start, again in hear_again(ends):
                # Music or noise can make an answer repeat one line up to its limit. It says
                # nothing about words, so a first answer that ended by itself stays.
                repeats = any(gemini_audio.hit_token_limit(answer.data) for _, answer in again)
                if repeats and gemini_audio.stopped_early(heard[index].data):
                    raise ProviderError(gemini_audio.TRANSCRIPT_INCOMPLETE)
                if not adds_words(index, again, start):
                    discarded.extend((offset, answer) for (offset, _), answer in again)
                    silent.add(start)
                elif repeats:
                    raise ProviderError(gemini_audio.TRANSCRIPT_INCOMPLETE)
                else:
                    join(index, start, again)

        for _ in range(gemini_audio.TAIL_ROUNDS):
            # A part without a single word is heard again in halves, and what is still
            # wordless in them once more. A piece without a readable answer stays wordless.
            ends = unheard(extra=True)[: gemini_audio.MAX_PARTS - len(plan)]
            if not ends:
                break
            asked = [gemini_audio.again_parts(plan[at], start, room=True) for at, start, _ in ends]
            answers = iter(hear_extra([piece for pieces in asked for piece in pieces]))
            pairs = [[(piece, next(answers)) for piece in pieces] for pieces in asked]
            for (index, start, _), found in reversed(list(zip(ends, pairs, strict=True))):
                readable = [(piece, answer) for piece, answer in found if answer is not None]
                if not adds_words(index, readable, start):
                    discarded.extend((offset, answer) for (offset, _), answer in readable)
                    silent.add(start)
                    continue
                join(index, start, [(piece, answer or heard[index]) for piece, answer in found])
                silent.update(
                    gemini_audio.own_audio(plan, index + at)[0]
                    for at, (_, answer) in enumerate(found)
                    if answer is None
                )

        overlaps: list[int] = []
        preceding_end = gemini_audio.OVERLAP_MS
        for offset, length in plan:
            overlaps.append(max(0, preceding_end - offset))
            preceding_end = offset + length

        # A minute or more with sound and without words before a turn is heard once more too.
        # Only words that were missing there are taken: the first answer stays as it is.
        gaps: list[tuple[dict[str, Any], ProviderResult]] = []
        if all(gemini_audio.readable(result.data) for result in heard):
            rows = gemini_audio.stitched_rows(
                [
                    (offset, gemini_audio.answer_of(result.data))
                    for (offset, _), result in zip(plan, heard, strict=True)
                ],
                overlaps=overlaps,
            )
            turns = len(rows)
            middles: dict[int, list[tuple[int, int]]] = {}
            for middle in gemini_audio.unheard_middles(plan, [result.data for result in heard]):
                if has_sound(middle):
                    middles.setdefault(middle[0], []).append(middle[1:])
            asked = [
                gemini_audio.again_parts(plan[index], stretches[0][0], room=True)
                for index, stretches in middles.items()
            ]
            answers = iter(hear_extra([piece for pieces in asked for piece in pieces]))
            for (index, stretches), pieces in zip(middles.items(), asked, strict=True):
                for at, piece in enumerate(pieces):
                    answer = next(answers)
                    if answer is None:
                        continue
                    since, until = gemini_audio.own_audio(pieces, at)
                    gap: dict[str, Any] = {
                        "offset_ms": piece[0],
                        "stretches": [
                            [max(start, since), min(end, until)]
                            for start, end in stretches
                            if gemini_audio.adds_words(
                                heard[index].data,
                                [(piece[0], answer.data)],
                                start_ms=max(start, since),
                                until_ms=min(end, until),
                            )
                        ],
                        "response": answer.data,
                    }
                    filled = gemini_audio.with_gaps(rows, [*(known for known, _ in gaps), gap])
                    if len(filled) > turns:
                        turns = len(filled)
                        gaps.append((gap, answer))
                    else:
                        discarded.append((piece[0], answer))

        def envelope() -> dict[str, Any]:
            parts: list[dict[str, Any]] = []
            for (offset, _), overlap, result in zip(plan, overlaps, heard, strict=True):
                part = {"offset_ms": offset, "response": result.data}
                if overlap != gemini_audio.OVERLAP_MS:
                    part["overlap_ms"] = overlap
                parts.append(part)
            data: dict[str, Any] = {"schema": gemini_audio.PARTS_SCHEMA, "parts": parts}
            if gaps:
                data["gaps"] = [gap for gap, _ in gaps]
            if discarded:
                data["discarded"] = [
                    {
                        "offset_ms": offset,
                        "response_sha256": result.response_sha256,
                        "usage": result.usage,
                    }
                    for offset, result in discarded
                ]
            return data

        if gaps and len(canonical(envelope())) > MAX_JSON_BYTES:
            discarded.extend((gap["offset_ms"], answer) for gap, answer in gaps)
            gaps.clear()
        if len(heard) == 1 and not gaps:
            return with_discarded(heard[0])
        raw = canonical(envelope())
        if len(raw) > MAX_JSON_BYTES:
            raise ProviderError("provider_response_too_large")
        return ProviderResult(
            "gemini",
            model,
            heard[0].request_id,
            hashlib.sha256(raw).hexdigest(),
            raw,
            json.loads(raw),
            paid([*heard, *(answer for _, answer in gaps)]),
            reservation.quote.input_sha256,
        )

    def _gemini_request(
        self,
        reservation: Reservation,
        model: str,
        speech: bytes,
        *,
        deadline: float,
        on_flex: bool = True,
        resend_audio_ms: int = 0,
    ) -> ProviderResult:
        """Run generateContent for one piece of speech MP3."""
        key = self._credentials.get("gemini", "")
        uploaded: str | None = None
        try:
            if self._monotonic() >= deadline - 1:
                raise ProviderError("provider_execution_deadline")
            if len(speech) <= gemini_audio.INLINE_AUDIO_BYTES:
                part = gemini_audio.audio_part(speech)
            else:
                uri, uploaded = self._gemini_upload(key, speech)
                part = gemini_audio.audio_part(speech, file_uri=uri)
            return self._gemini_post(
                reservation,
                model,
                gemini_audio.URL.format(model=gemini_tiers.base_model(model)),
                {"x-goog-api-key": key},
                gemini_audio.request_body(
                    part,
                    fmt=gemini_audio.format_of(reservation.quote.recipe_revision),
                    audio_ms=gemini_audio.speech_ms(speech),
                ),
                deadline_seconds=gemini_audio.DEADLINE_SECONDS,
                deadline=deadline,
                worth_flex=on_flex
                and gemini_audio.speech_ms(speech) >= gemini_tiers.FLEX_MIN_AUDIO_MS,
                resend_audio_ms=resend_audio_ms,
            )
        finally:
            if uploaded is not None:
                self._gemini_delete(key, uploaded)

    def _gemini_post(
        self,
        reservation: Reservation,
        model: str,
        url: str,
        headers: dict[str, str],
        body: dict[str, Any],
        *,
        deadline_seconds: int,
        deadline: float,
        worth_flex: bool = True,
        resend_audio_ms: int = 0,
    ) -> ProviderResult:
        """Send one piece of audio to Gemini and allow one bounded retry of a refused piece, or
        of one that got no answer on Flex where the caller allows it (``resend_audio_ms``, its
        length). A piece whose connection never opened was not sent yet: it goes again first."""
        expires_at = min(
            reservation.quote.expires_at_epoch, reservation.permission.expires_at_epoch
        )

        def flex_window() -> int:
            # Both sends of such a piece end by the same deadline: standard keeps its own time.
            if not resend_audio_ms:
                return gemini_tiers.FLEX_WINDOW_SECONDS
            left = deadline - self._monotonic() - gemini_audio.WAVE_SECONDS
            return min(gemini_tiers.FLEX_WINDOW_SECONDS, int(left))

        def goes_on_flex() -> bool:
            return (
                gemini_tiers.is_flex(model)
                and worth_flex
                and flex_window() >= gemini_tiers.FLEX_LEAST_SECONDS
            )

        def time_after(delay: int) -> bool:
            return self._monotonic() + delay < deadline - 1 and self._clock() + delay < expires_at

        def post(*, flex: bool) -> ProviderResult:
            timeout = flex_window() if flex else deadline_seconds
            try:
                return self._post(
                    "gemini",
                    model,
                    url,
                    reservation=reservation,
                    headers=headers,
                    json_body={**body, "service_tier": "flex"} if flex else body,
                    input_sha256=reservation.quote.input_sha256,
                    deadline_seconds=timeout,
                    deadline=min(deadline, self._monotonic() + timeout),
                )
            except ProviderError as error:
                never_left = str(error) == _CONNECTION_FAILED_BEFORE_SEND
                if error.failure_observation is None and not never_left:
                    error.half_prices = 1 if flex else 2
                raise

        flex = goes_on_flex()
        no_answer = False

        def first() -> ProviderResult:
            nonlocal flex
            for wait in REFUSAL_WAITS_SECONDS:
                try:
                    return post(flex=flex)
                except ProviderError as error:
                    if str(error) != _CONNECTION_FAILED_BEFORE_SEND or not time_after(wait):
                        raise
                time.sleep(wait)
                flex = goes_on_flex()
            return post(flex=flex)

        try:
            result = first()
        except ProviderError as error:
            observed = error.failure_observation
            no_answer = flex and resend_audio_ms > 0 and str(error) in _NO_ANSWER
            if not (
                no_answer
                or (
                    observed is not None
                    and observed.http_status in RETRYABLE_HTTP_STATUSES
                    and observed.diagnostic_category is None
                )
            ):
                raise
            delay = max(
                gemini_audio.PART_RETRY_BACKOFF_SECONDS,
                0 if observed is None else observed.retry_after_seconds or 0,
            )
            if not time_after(delay):
                raise
            time.sleep(delay)
            if not time_after(0):
                raise
            try:
                result = post(flex=False)
            except ProviderError as retry_error:
                if no_answer or str(retry_error) == _CONNECTION_FAILED_BEFORE_SEND:
                    # What became of a request without an answer stays unknown, whatever
                    # became of this one; and where this one never reached Gemini, the
                    # first refusal still applies.
                    error.half_prices += retry_error.half_prices
                    raise error from None
                raise
            if flex:
                lost = {gemini_audio.UNANSWERED_AUDIO_MS: resend_audio_ms} if no_answer else {}
                result = replace(
                    result,
                    usage={
                        **result.usage,
                        gemini_tiers.FLEX_USAGE: 1,
                        gemini_tiers.FALLBACK_USAGE: 1,
                        **lost,
                    },
                )
        else:
            if flex:
                result = replace(result, usage={**result.usage, gemini_tiers.FLEX_USAGE: 1})
        return result

    def _gemini_client(self) -> httpx.Client:
        return httpx.Client(
            timeout=httpx.Timeout(300, connect=15, write=300, pool=5),
            follow_redirects=False,
            trust_env=False,
            transport=self._transport,
        )

    def _gemini_upload(self, key: str, speech: bytes) -> tuple[str, str]:
        """The Files API's resumable upload; (uri, name). Content-free failures."""
        try:
            with self._gemini_client() as client:
                start = client.post(
                    gemini_audio.UPLOAD_URL,
                    headers={
                        "x-goog-api-key": key,
                        "X-Goog-Upload-Protocol": "resumable",
                        "X-Goog-Upload-Command": "start",
                        "X-Goog-Upload-Header-Content-Length": str(len(speech)),
                        "X-Goog-Upload-Header-Content-Type": "audio/mpeg",
                    },
                    json={"file": {"display_name": "call-audio"}},
                )
                target = start.headers.get("x-goog-upload-url") or ""
                if start.status_code != 200 or not target.startswith(gemini_audio.UPLOAD_URL):
                    raise ProviderError("gemini_audio_upload_failed")
                done = client.post(
                    target,
                    headers={
                        "X-Goog-Upload-Offset": "0",
                        "X-Goog-Upload-Command": "upload, finalize",
                    },
                    content=speech,
                )
                if done.status_code != 200:
                    raise ProviderError("gemini_audio_upload_failed")
                info = done.json().get("file") or {}
                for _ in range(60):
                    if info.get("state") in (None, "ACTIVE"):
                        break
                    if info.get("state") == "FAILED":
                        raise ProviderError("gemini_audio_upload_failed")
                    time.sleep(2)
                    info = client.get(
                        gemini_audio.FILES_URL + str(info["name"]),
                        headers={"x-goog-api-key": key},
                    ).json()
                else:
                    raise ProviderError("gemini_audio_upload_failed")
                uri, name = str(info["uri"]), str(info["name"])
        except ProviderError:
            raise
        except Exception:
            raise ProviderError("gemini_audio_upload_failed") from None
        if not uri.startswith(gemini_audio.FILES_URL) or not name.startswith("files/"):
            raise ProviderError("gemini_audio_upload_failed")
        return uri, name

    def _gemini_delete(self, key: str, name: str) -> None:
        """Best effort: the uploaded audio is removed at once (Google also expires it)."""
        try:
            with self._gemini_client() as client:
                client.delete(gemini_audio.FILES_URL + name, headers={"x-goog-api-key": key})
        except Exception:  # noqa: BLE001 - deletion is best effort; Google expires it in 48 h
            return

    def generate(
        self, reservation: Reservation, body: dict[str, Any], *, person_waits: bool = False
    ) -> ProviderResult:
        """One text request. On a Flex route a call somebody waits for goes at normal speed at
        once: the same request, without the queue."""
        encoded = canonical(body)
        body = json.loads(encoded)
        if not isinstance(body, dict):
            raise ProviderError("provider_payload_invalid")
        if len(encoded) > 512 * 1024:
            raise ProviderError("provider_prompt_too_large")
        provider, model = reservation.quote.provider_id, reservation.quote.provider_model
        if provider == "gemini" and (
            model
            in {
                "gemini-2.5-flash",
                "gemini-2.5-pro",
                "gemini-3.8-flash",
                "gemini-3.1-pro-preview",
            }
            or model == gemini_tiers.flex("gemini-3.8-flash")
        ):
            config = body.get("generationConfig", {})
            maximum = config.get("maxOutputTokens") if isinstance(config, dict) else None
            # The one-pass C4 request answers up to 20,000 (one_pass.markers); every
            # other text request stays inside 8,192.
            limit = ONE_PASS_MAX_COMPLETION_TOKENS if is_one_pass_body(body) else 8192
            if type(maximum) is not int or not 1 <= maximum <= limit:
                raise ProviderError("provider_output_budget_required")
            api_model = gemini_tiers.base_model(model)
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{api_model}:generateContent"
            headers = {"x-goog-api-key": self._credentials.get("gemini", "")}
        elif provider == "groq" and model in {"openai/gpt-oss-120b", "llama-3.3-70b-versatile"}:
            maximum = body.get("max_completion_tokens")
            if body.get("model") != model or type(maximum) is not int or not 1 <= maximum <= 8192:
                raise ProviderError("provider_output_budget_required")
            url = "https://api.groq.com/openai/v1/chat/completions"
            headers = {"Authorization": "Bearer " + self._credentials.get("groq", "")}
        elif provider == "openai" and model in OPENAI_TASK_MODELS:
            maximum = body.get("max_output_tokens")
            # The one-pass C4 request (Luna) answers up to 20,000; coaching up to 8,000.
            one_pass = is_one_pass(body.get("instructions"))
            limit = ONE_PASS_MAX_COMPLETION_TOKENS if one_pass else 8_000
            if type(maximum) is not int or not 256 <= maximum <= limit:
                raise ProviderError("provider_output_budget_required")
            try:
                openai_prompt_view(
                    body, model=model, maximum=maximum, task="facts" if one_pass else "coaching"
                )
            except OpenAITaskError:
                raise ProviderError("provider_payload_invalid") from None
            url = "https://api.openai.com/v1/responses"
            headers = {"Authorization": "Bearer " + self._credentials.get("openai", "")}
        else:
            raise ProviderError("provider_model_not_supported")
        self._admit(reservation, provider, "extract_context_evidence", encoded)
        flex_route = gemini_tiers.is_flex(model)
        if flex_route and not person_waits:
            window = (
                OPENAI_FLEX_WINDOW_SECONDS
                if provider == "openai"
                else gemini_tiers.FLEX_WINDOW_SECONDS
            )
            return self._flex_text(reservation, provider, model, url, headers, body, window)
        result = self._post_text(
            provider,
            model,
            url,
            reservation=reservation,
            headers=headers,
            json_body=body,
            input_sha256=reservation.quote.input_sha256,
        )
        if flex_route:
            # Answered, and billed, at normal speed; Flex was never asked.
            result = replace(result, usage={**result.usage, gemini_tiers.FALLBACK_USAGE: 1})
        return result

    def _flex_text(
        self,
        reservation: Reservation,
        provider: str,
        model: str,
        url: str,
        headers: dict[str, str],
        body: dict[str, Any],
        window: int,
    ) -> ProviderResult:
        """A text request on a Flex route: the same request with ``service_tier: flex`` for up
        to ``window`` seconds (OpenAI's is ten minutes, luna-route-spec, 21 Oct 2026), then,
        after a busy, lost or too-slow answer or a connection that never opened, on the
        default tier like any other text request. The receipt says Flex was asked and
        whether it fell back (billed at the default rate)."""
        latest = self._clock() + TEXT_REQUEST_SECONDS - MAX_STREAM_SECONDS
        try:
            result = self._post(
                provider,
                model,
                url,
                reservation=reservation,
                headers=headers,
                json_body={**body, "service_tier": "flex"},
                input_sha256=reservation.quote.input_sha256,
                deadline_seconds=window,
            )
            return replace(result, usage={**result.usage, gemini_tiers.FLEX_USAGE: 1})
        except ProviderError as error:
            code = str(error)
            if code != _CONNECTION_FAILED_BEFORE_SEND and not _flex_retryable(code):
                raise
        result = self._post_text(
            provider,
            model,
            url,
            reservation=reservation,
            headers=headers,
            json_body=body,
            input_sha256=reservation.quote.input_sha256,
            latest=latest,
        )
        return replace(
            result,
            usage={**result.usage, gemini_tiers.FLEX_USAGE: 1, gemini_tiers.FALLBACK_USAGE: 1},
        )


def _gemini_part_failure_priority(error: ProviderError) -> tuple[int, int]:
    """A refusal cannot clear an unresolved sibling's delivery."""
    observed = error.failure_observation
    if observed is None:
        # Pre-send connection failures do not invalidate a sibling's refusal.
        return (-1 if str(error) == _CONNECTION_FAILED_BEFORE_SEND else 2, 0)
    if (
        not observed.response_body_complete
        or observed.http_status not in RETRYABLE_HTTP_STATUSES
        or observed.diagnostic_category is not None
    ):
        return (1, 0)
    return (0, observed.retry_after_seconds or 0)


def _flex_retryable(code: str) -> bool:
    """A Flex answer worth one more try on standard: busy, lost or too slow."""
    if code in _NO_ANSWER:
        return True
    prefix = "provider_http_"
    return (
        code.startswith(prefix)
        and code[len(prefix) :].isdigit()
        and int(code[len(prefix) :]) in gemini_tiers.FLEX_RETRY_STATUSES
    )


def _openai_usage(value: object) -> dict[str, int]:
    """Preserve complete typed usage, otherwise mark usage unknown without losing raw receipt."""

    if not isinstance(value, dict):
        return {}
    input_details = value.get("input_tokens_details")
    output_details = value.get("output_tokens_details")
    counters = {
        "input_tokens": value.get("input_tokens"),
        "output_tokens": value.get("output_tokens"),
        "total_tokens": value.get("total_tokens"),
        "cached_tokens": input_details.get("cached_tokens")
        if isinstance(input_details, dict)
        else None,
        "cache_write_tokens": (
            input_details.get("cache_write_tokens") if isinstance(input_details, dict) else None
        ),
        "reasoning_tokens": (
            output_details.get("reasoning_tokens") if isinstance(output_details, dict) else None
        ),
    }
    validated: dict[str, int] = {}
    for key, counter in counters.items():
        if type(counter) is not int or not 0 <= counter <= 1_000_000_000:
            return {}
        validated[key] = counter
    input_tokens = validated["input_tokens"]
    output_tokens = validated["output_tokens"]
    if (
        validated["total_tokens"] != input_tokens + output_tokens
        or validated["cached_tokens"] + validated["cache_write_tokens"] > input_tokens
        or validated["reasoning_tokens"] > output_tokens
    ):
        return {}
    return validated


def scribe_transcript(
    result: ProviderResult, *, duration_ms: int, source_sha256: str
) -> dict[str, Any]:
    """Preserve native text/word order; provider time is not certified PCM time."""
    if (
        result.provider != "elevenlabs"
        or result.input_sha256 != source_sha256
        or not isinstance(result.data.get("text"), str)
    ):
        raise ProviderError("scribe_transcript_invalid")
    words = result.data.get("words")
    if not isinstance(words, list) or len(words) > 50000:
        raise ProviderError("scribe_words_invalid")
    segments: list[dict[str, Any]] = []
    last_start = -1.0
    furthest_end = -1.0
    overlap_observed = False
    for word in words:
        if not isinstance(word, dict) or not isinstance(word.get("text"), str):
            raise ProviderError("scribe_word_invalid")
        native_start, native_end = word.get("start"), word.get("end")
        if type(native_start) not in {int, float} or type(native_end) not in {int, float}:
            raise ProviderError("scribe_timing_invalid")
        start, end = float(cast(float, native_start)), float(cast(float, native_end))
        if (
            not math.isfinite(start)
            or not math.isfinite(end)
            or start < 0
            or end < start
            or end * 1000 > duration_ms + 1000
            or start < last_start
        ):
            raise ProviderError("scribe_timing_invalid")
        last_start = start
        overlap_observed = overlap_observed or start < furthest_end
        furthest_end = max(furthest_end, end)
        if not word["text"].strip() or start == end:
            continue
        speaker = word.get("speaker_id")
        if speaker is None:
            speaker = "unattributed"
        if not isinstance(speaker, str) or len(speaker) > 100:
            raise ProviderError("scribe_speaker_invalid")
        if (
            segments
            and segments[-1]["speaker_id"] == speaker
            and start * 1000 - segments[-1]["end_ms"] <= 1500
            and len(segments[-1]["text"]) < 700
        ):
            segments[-1]["text"] += " " + word["text"]
            segments[-1]["end_ms"] = max(segments[-1]["end_ms"], round(end * 1000))
        else:
            segments.append(
                {
                    "id": f"s{len(segments) + 1}",
                    "speaker_id": speaker,
                    "start_ms": round(start * 1000),
                    "end_ms": round(end * 1000),
                    "text": word["text"],
                }
            )
    return {
        "source_sha256": source_sha256,
        "revision": result.response_sha256,
        "raw_text": result.data["text"],
        "raw_response_sha256": result.response_sha256,
        "timebase_id": "elevenlabs-scribe-native-seconds",
        "alignment_to_audioatlas": "unverified",
        "speaker_identity": "unverified_provider_labels",
        "overlap_observed": overlap_observed,
        "segments": segments,
    }


def deepgram_transcript(
    result: ProviderResult, *, duration_ms: int, source_sha256: str
) -> dict[str, Any]:
    """Normalize Deepgram's channel/word response without asserting identity."""
    if result.provider != "deepgram" or result.input_sha256 != source_sha256:
        raise ProviderError("deepgram_transcript_invalid")
    results = result.data.get("results")
    if not isinstance(results, dict):
        raise ProviderError("deepgram_transcript_invalid")
    channels = results.get("channels")
    if not isinstance(channels, list) or len(channels) != 1:
        raise ProviderError("deepgram_channels_invalid")
    channel = channels[0]
    if not isinstance(channel, dict):
        raise ProviderError("deepgram_channel_invalid")
    alternatives = channel.get("alternatives")
    if not isinstance(alternatives, list) or not alternatives:
        raise ProviderError("deepgram_alternatives_invalid")
    alternative = alternatives[0]
    if not isinstance(alternative, dict) or not isinstance(alternative.get("transcript"), str):
        raise ProviderError("deepgram_transcript_invalid")
    words = alternative.get("words")
    if not isinstance(words, list) or len(words) > 50000:
        raise ProviderError("deepgram_words_invalid")
    validated_words: list[tuple[dict[str, Any], str, float, float]] = []
    for word in words:
        if not isinstance(word, dict):
            raise ProviderError("deepgram_word_invalid")
        text = word.get("punctuated_word", word.get("word"))
        if not isinstance(text, str):
            raise ProviderError("deepgram_word_invalid")
        native_start, native_end = word.get("start"), word.get("end")
        if type(native_start) not in {int, float} or type(native_end) not in {int, float}:
            raise ProviderError("deepgram_timing_invalid")
        start, end = float(cast(float, native_start)), float(cast(float, native_end))
        if (
            not math.isfinite(start)
            or not math.isfinite(end)
            or start < 0
            or end < start
            or end * 1000 > duration_ms + 1000
        ):
            raise ProviderError("deepgram_timing_invalid")
        validated_words.append((word, text, start, end))

    # Deepgram can return a small out-of-order timestamp while all individual
    # word bounds remain valid. Keep the raw provider response untouched and
    # derive a stable chronological playback view from the validated words.
    validated_words.sort(key=lambda item: (item[2], item[3]))

    segments: list[dict[str, Any]] = []
    furthest_end = -1.0
    overlap_observed = False
    for word, text, start, end in validated_words:
        overlap_observed = overlap_observed or start < furthest_end
        furthest_end = max(furthest_end, end)
        if not text.strip() or start == end:
            continue
        speaker_value = word.get("speaker")
        if speaker_value is None:
            speaker = "unattributed"
        elif type(speaker_value) is int and speaker_value >= 0:
            speaker = f"speaker_{speaker_value}"
        else:
            raise ProviderError("deepgram_speaker_invalid")
        if (
            segments
            and segments[-1]["speaker_id"] == speaker
            and start * 1000 - segments[-1]["end_ms"] <= 1500
            and len(segments[-1]["text"]) < 700
        ):
            segments[-1]["text"] += " " + text
            segments[-1]["end_ms"] = max(segments[-1]["end_ms"], round(end * 1000))
        else:
            segments.append(
                {
                    "id": f"s{len(segments) + 1}",
                    "speaker_id": speaker,
                    "start_ms": round(start * 1000),
                    "end_ms": round(end * 1000),
                    "text": text,
                }
            )
    return {
        "source_sha256": source_sha256,
        "revision": result.response_sha256,
        "raw_text": alternative["transcript"],
        "raw_response_sha256": result.response_sha256,
        "timebase_id": "deepgram-native-seconds",
        "alignment_to_audioatlas": "unverified",
        "speaker_identity": "unverified_provider_labels",
        "overlap_observed": overlap_observed,
        "segments": segments,
    }
